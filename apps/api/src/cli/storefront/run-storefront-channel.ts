import { parseArgs } from 'node:util';
import { SlugSchema, UuidV7Schema } from '@qrew/contracts';
import type { AppContainer } from '../../composition/container.js';
import { asOfficeId, asTenantId } from '../../modules/authz/index.js';
import type { StorefrontChannelRecord } from '../../modules/commerce/index.js';
import { NotFoundError, ValidationError } from '../../shared/errors.js';

const COMMANDS = [
  'create',
  'list',
  'add-origin',
  'remove-origin',
  'rotate-key',
  'disable',
  'enable',
] as const;

const FLAGS = {
  'tenant-slug': { type: 'string' },
  'office-slug': { type: 'string' },
  name: { type: 'string' },
  origin: { type: 'string', multiple: true },
  id: { type: 'string' },
  'dry-run': { type: 'boolean' },
} as const;

type Values = ReturnType<typeof parseArgs<{ options: typeof FLAGS }>>['values'];

export interface StorefrontChannelResult {
  readonly command: (typeof COMMANDS)[number];
  readonly dryRun?: boolean;
  readonly channels: readonly ChannelSummary[];
}

export interface ChannelSummary {
  readonly id: string;
  readonly name: string;
  readonly tenantId: string;
  readonly officeId: string;
  readonly publishableKey: string;
  readonly allowedOrigins: readonly string[];
  readonly status: string;
}

function summary(channel: StorefrontChannelRecord): ChannelSummary {
  const { id, name, tenantId, officeId, publishableKey, allowedOrigins, status } = channel;
  return { id, name, tenantId, officeId, publishableKey, allowedOrigins, status };
}

function parse(argv: readonly string[]) {
  // Some pnpm versions pass the `--` separator through.
  const args = argv[0] === '--' ? argv.slice(1) : [...argv];
  const command = COMMANDS.find((candidate) => candidate === args[0]);
  if (!command) {
    throw new ValidationError(`Expected one of: ${COMMANDS.join(', ')}`);
  }
  let values: Values;
  try {
    values = parseArgs({ args: args.slice(1), options: FLAGS, strict: true }).values;
  } catch (error) {
    throw new ValidationError(error instanceof Error ? error.message : 'Invalid arguments');
  }
  return { command, values };
}

function slug(values: Values, flag: 'tenant-slug' | 'office-slug'): string {
  const parsed = SlugSchema.safeParse(values[flag]);
  if (!parsed.success) {
    throw new ValidationError(`Missing or invalid argument: --${flag}`);
  }
  return parsed.data;
}

function channelId(values: Values): string {
  const parsed = UuidV7Schema.safeParse(values.id);
  if (!parsed.success) {
    throw new ValidationError('Missing or invalid argument: --id (see `list`)');
  }
  return parsed.data;
}

function oneOrigin(values: Values): string {
  const [origin, ...others] = values.origin ?? [];
  if (!origin || others.length > 0) {
    throw new ValidationError('Expected exactly one --origin');
  }
  return origin;
}

async function findOffice(container: AppContainer, values: Values) {
  const tenantSlug = slug(values, 'tenant-slug');
  const officeSlug = slug(values, 'office-slug');
  const tenant = await container.tenancyRepo.findTenantBySlug(tenantSlug);
  if (!tenant) {
    throw new NotFoundError('TENANT_NOT_FOUND', `No tenant has the slug '${tenantSlug}'`);
  }
  const tenantId = asTenantId(tenant.id);
  const office = await container.tenancyRepo.findOfficeBySlug(tenantId, officeSlug);
  if (office?.status !== 'active') {
    throw new NotFoundError(
      'OFFICE_NOT_FOUND',
      `Tenant '${tenantSlug}' has no active office '${officeSlug}'`,
    );
  }
  return { tenantId, officeId: asOfficeId(office.id) };
}

export async function runStorefrontChannel(
  argv: readonly string[],
  deps: { readonly container: AppContainer },
): Promise<StorefrontChannelResult> {
  const { command, values } = parse(argv);
  const channels = deps.container.manageStorefrontChannels;

  switch (command) {
    case 'list':
      return { command, channels: (await channels.list()).map(summary) };
    case 'create': {
      const dryRun = values['dry-run'] ?? false;
      const created = await channels.create({
        office: await findOffice(deps.container, values),
        name: values.name ?? '',
        origins: values.origin ?? [],
        dryRun,
      });
      return { command, dryRun, channels: created ? [summary(created)] : [] };
    }
    default: {
      if (values['dry-run']) {
        throw new ValidationError('--dry-run is only for `create`');
      }
      const id = channelId(values);
      const channel =
        command === 'add-origin'
          ? await channels.addOrigin(id, oneOrigin(values))
          : command === 'remove-origin'
            ? await channels.removeOrigin(id, oneOrigin(values))
            : command === 'rotate-key'
              ? await channels.rotateKey(id)
              : command === 'disable'
                ? await channels.disable(id)
                : await channels.enable(id);
      return { command, channels: [summary(channel)] };
    }
  }
}
