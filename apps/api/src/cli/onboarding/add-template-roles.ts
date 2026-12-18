import { parseArgs } from 'node:util';
import { SlugSchema } from '@qrew/contracts';
import type { AppContainer } from '../../composition/container.js';
import { DrizzleAuditRepository, DrizzleUnitOfWork, resolveDbExecutor } from '../../db/client.js';
import { asOfficeId, asTenantId, PERMISSIONS } from '../../modules/authz/index.js';
import { rolePermissions } from '../../modules/authz/infrastructure/schema.js';
import { NotFoundError, ValidationError } from '../../shared/errors.js';
import { generateId } from '../../shared/id.js';
import type { TransactionContext } from '../../shared/unit-of-work.js';
import { loadTemplate, type OnboardingTemplate } from './template.js';

export interface TemplateRoleChange {
  readonly key: string;
  readonly scope: 'tenant' | 'office';
  /** `has_extra_permissions`: the template role holds none, but the shop's role with that key does. */
  readonly change: 'created' | 'office_read_added' | 'unchanged' | 'has_extra_permissions';
}

export interface AddTemplateRolesResult {
  readonly dryRun: boolean;
  readonly tenantSlug: string;
  readonly officeSlug: string;
  readonly roles: readonly TemplateRoleChange[];
}

const FLAGS = {
  'tenant-slug': { type: 'string' },
  'office-slug': { type: 'string' },
  template: { type: 'string' },
  'dry-run': { type: 'boolean' },
} as const;

function parseFlags(argv: readonly string[]) {
  let values: ReturnType<typeof parseArgs<{ options: typeof FLAGS }>>['values'];
  try {
    // Some pnpm versions pass the `--` separator through.
    const args = argv[0] === '--' ? argv.slice(1) : [...argv];
    values = parseArgs({ args, options: FLAGS, strict: true }).values;
  } catch (error) {
    throw new ValidationError(error instanceof Error ? error.message : 'Invalid arguments');
  }
  const slug = (flag: 'tenant-slug' | 'office-slug') => {
    const parsed = SlugSchema.safeParse(values[flag]);
    if (!parsed.success) {
      throw new ValidationError(`Missing or invalid argument: --${flag}`);
    }
    return parsed.data;
  };
  if (!values.template) {
    throw new ValidationError('Missing required argument: --template');
  }
  return {
    tenantSlug: slug('tenant-slug'),
    officeSlug: slug('office-slug'),
    template: values.template,
    dryRun: values['dry-run'] ?? false,
  };
}

/**
 * Brings one office of an existing shop up to its template's roles, in one transaction.
 * It creates missing roles and adds `office.profile.read` to template office roles that lack it.
 * It changes no other permission, so the shop's own edits to a role stay.
 */
export async function runAddTemplateRoles(
  argv: readonly string[],
  deps: { readonly container: AppContainer; readonly templatesDir?: string },
): Promise<AddTemplateRolesResult> {
  const input = parseFlags(argv);
  const template: OnboardingTemplate = await loadTemplate(input.template, deps.templatesDir);
  const { tenancyRepo, authzRepo, db } = deps.container;
  const auditLog = new DrizzleAuditRepository(db);

  return new DrizzleUnitOfWork(db).execute(async (tx: TransactionContext) => {
    const tenant = await tenancyRepo.findTenantBySlug(input.tenantSlug, tx);
    if (!tenant) {
      throw new NotFoundError('TENANT_NOT_FOUND', `No tenant has the slug '${input.tenantSlug}'`);
    }
    const tenantId = asTenantId(tenant.id);
    const office = await tenancyRepo.findOfficeBySlug(tenantId, input.officeSlug, tx);
    if (office?.status !== 'active') {
      throw new NotFoundError(
        'OFFICE_NOT_FOUND',
        `Tenant '${input.tenantSlug}' has no active office '${input.officeSlug}'`,
      );
    }

    const roles: TemplateRoleChange[] = [];
    for (const role of template.roles) {
      const officeId = role.scope === 'office' ? asOfficeId(office.id) : null;
      const existing = await authzRepo.findRoleByScopeKey(
        { tenantId, officeId, scopeType: role.scope, key: role.key },
        tx,
      );
      const needsOfficeRead =
        existing !== null &&
        role.scope === 'office' &&
        role.permissions.includes(PERMISSIONS.OFFICE_PROFILE_READ) &&
        !existing.permissions.includes(PERMISSIONS.OFFICE_PROFILE_READ);
      // Inviting someone as `staff` must not hand out rights the shop once gave that key.
      const overreaches =
        existing !== null && role.permissions.length === 0 && existing.permissions.length > 0;
      const change = !existing
        ? 'created'
        : needsOfficeRead
          ? 'office_read_added'
          : overreaches
            ? 'has_extra_permissions'
            : 'unchanged';
      roles.push({ key: role.key, scope: role.scope, change });
      if (input.dryRun || (change !== 'created' && change !== 'office_read_added')) {
        continue;
      }

      let roleId = existing?.id;
      if (roleId) {
        // Adds the one row: rewriting the set would undo a permission change made meanwhile.
        await resolveDbExecutor(db, tx)
          .insert(rolePermissions)
          .values({ id: generateId(), roleId, permission: PERMISSIONS.OFFICE_PROFILE_READ })
          .onConflictDoNothing();
      } else {
        const created = await authzRepo.insertCustomRole(
          {
            tenantId,
            officeId,
            scopeType: role.scope,
            key: role.key,
            name: role.name,
            permissions: role.permissions,
          },
          tx,
        );
        roleId = created.id;
      }
      await auditLog.record(
        {
          actorUserId: null,
          tenantId,
          officeId,
          scopeType: role.scope,
          action: existing ? 'role.updated' : 'role.created',
          targetType: 'role',
          targetId: roleId,
          metadata: {
            actorKind: 'system',
            actorName: 'Template roles CLI',
            key: role.key,
            ...(existing
              ? {
                  previousPermissions: existing.permissions,
                  newPermissions: [...existing.permissions, PERMISSIONS.OFFICE_PROFILE_READ].sort(),
                }
              : { permissions: role.permissions }),
          },
        },
        tx,
      );
    }

    return {
      dryRun: input.dryRun,
      tenantSlug: input.tenantSlug,
      officeSlug: input.officeSlug,
      roles,
    };
  });
}
