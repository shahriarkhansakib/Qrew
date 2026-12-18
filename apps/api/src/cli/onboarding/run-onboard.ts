import { parseArgs } from 'node:util';
import type { AppContainer } from '../../composition/container.js';
import { DrizzleAuditRepository, DrizzleUnitOfWork } from '../../db/client.js';
import { withResetPasswordEmailFormatter } from '../../modules/authn/infrastructure/better-auth.js';
import { DrizzleFieldDefinitionRepository } from '../../modules/commerce/infrastructure/commerce-repository.js';
import { DrizzleOfficeSettingsRepository } from '../../modules/commerce/infrastructure/office-settings-repository.js';
import { DrizzleOfficeModuleRepository } from '../../modules/tenancy/infrastructure/office-module-repository.js';
import { ValidationError } from '../../shared/errors.js';
import {
  OnboardShopInputSchema,
  type OnboardShopResult,
  OnboardShopUseCase,
} from './onboard-shop.js';
import { buildOwnerSetupEmail } from './setup-email.js';
import { loadTemplate, type OnboardingTemplate } from './template.js';

export interface OnboardOutput extends OnboardShopResult {
  readonly setupEmail: 'sent' | 'failed' | 'not_needed';
  readonly plan?: {
    readonly modules: readonly string[];
    readonly roles: readonly string[];
    readonly fields: readonly string[];
    readonly currency: string;
  };
}

export interface RunOnboardDeps {
  readonly container: AppContainer;
  /** True when the last email could not be handed to the mail server. */
  readonly emailFailed: () => boolean;
  readonly templatesDir?: string;
}

const FLAGS = {
  'tenant-name': { type: 'string' },
  'tenant-slug': { type: 'string' },
  'office-name': { type: 'string' },
  'office-slug': { type: 'string' },
  currency: { type: 'string' },
  'owner-email': { type: 'string' },
  'owner-name': { type: 'string' },
  template: { type: 'string' },
  'dry-run': { type: 'boolean' },
} as const;

function parseFlags(argv: readonly string[]) {
  try {
    // Some pnpm versions pass the `--` separator through.
    const args = argv[0] === '--' ? argv.slice(1) : [...argv];
    return parseArgs({ args, options: FLAGS, strict: true }).values;
  } catch (error) {
    throw new ValidationError(error instanceof Error ? error.message : 'Invalid arguments');
  }
}

function planOf(template: OnboardingTemplate, currency: string) {
  return {
    currency,
    modules: template.modules,
    roles: template.roles.map((role) => role.key),
    fields: template.fields.map((field) => `${field.entity}.${field.key}`),
  };
}

export async function runOnboard(
  argv: readonly string[],
  deps: RunOnboardDeps,
): Promise<OnboardOutput> {
  const flags = parseFlags(argv);
  const input = OnboardShopInputSchema.safeParse({
    tenantName: flags['tenant-name'],
    tenantSlug: flags['tenant-slug'],
    officeName: flags['office-name'],
    officeSlug: flags['office-slug'],
    currency: flags.currency,
    ownerEmail: flags['owner-email'],
    ownerName: flags['owner-name'],
  });
  if (!input.success) {
    throw new ValidationError(
      'Invalid arguments',
      input.error.issues.map((issue) => ({
        field: `--${String(issue.path[0]).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`,
        message: issue.message,
        code: issue.code,
      })),
    );
  }
  if (!flags.template) {
    throw new ValidationError('Missing required argument: --template');
  }
  const template = await loadTemplate(flags.template, deps.templatesDir);
  const dryRun = flags['dry-run'] ?? false;

  const { container } = deps;
  const { db } = container;
  const onboard = new OnboardShopUseCase({
    tenancy: container.tenancyRepo,
    authz: container.authzRepo,
    users: container.userDirectory,
    passwordHasher: container.passwordHasher,
    modules: new DrizzleOfficeModuleRepository(db),
    fields: new DrizzleFieldDefinitionRepository(db),
    officeSettings: new DrizzleOfficeSettingsRepository(db),
    unitOfWork: new DrizzleUnitOfWork(db),
    auditLog: new DrizzleAuditRepository(db),
  });
  const result = await onboard.execute({ shop: input.data, template, dryRun });

  if (result.status === 'dry_run') {
    return { ...result, setupEmail: 'not_needed', plan: planOf(template, input.data.currency) };
  }
  if (result.status !== 'created' || result.ownerAccount !== 'new') {
    return { ...result, setupEmail: 'not_needed' };
  }

  return {
    ...result,
    setupEmail: await sendSetupEmail(input.data.ownerEmail, input.data.tenantName, deps),
  };
}

/** Runs after the commit: the shop stands even if mail is down, and "Forgot password" resends. */
async function sendSetupEmail(
  email: string,
  shopName: string,
  { container, emailFailed }: RunOnboardDeps,
): Promise<'sent' | 'failed'> {
  try {
    await withResetPasswordEmailFormatter(
      ({ url }) => buildOwnerSetupEmail(shopName, url),
      () =>
        container.auth.api.requestPasswordReset({
          body: { email, redirectTo: `${container.env.WEB_PUBLIC_ORIGIN}/reset-password` },
        }),
    );
  } catch (error) {
    container.logger.error({ err: error }, 'Owner setup email could not be requested');
    return 'failed';
  }
  return emailFailed() ? 'failed' : 'sent';
}
