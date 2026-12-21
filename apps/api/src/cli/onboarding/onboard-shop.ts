import { randomBytes } from 'node:crypto';
import { CreateTenantRequestSchema, CurrencyCodeSchema, SlugSchema } from '@qrew/contracts';
import { z } from 'zod';
import type {
  AuthUserLookupPort,
  AuthUserSummary,
  PasswordHasherPort,
} from '../../modules/authn/index.js';
import {
  type AuthzRepositoryPort,
  asOfficeId,
  asTenantId,
  type TenantId,
} from '../../modules/authz/index.js';
import type {
  FieldDefinitionRepositoryPort,
  OfficeSettingsRepositoryPort,
} from '../../modules/commerce/index.js';
import {
  type OfficeModuleRepositoryPort,
  RESERVED_TENANT_SLUGS,
  type TenancyRepositoryPort,
} from '../../modules/tenancy/index.js';
import type { AuditLogPort } from '../../shared/audit.js';
import { ConflictError, ValidationError } from '../../shared/errors.js';
import type { TransactionContext, UnitOfWorkPort } from '../../shared/unit-of-work.js';
import { type OnboardingTemplate, OnboardingTemplateSchema } from './template.js';

const NameSchema = CreateTenantRequestSchema.shape.name;

export const OnboardShopInputSchema = z.object({
  tenantName: NameSchema,
  tenantSlug: SlugSchema.refine(
    (slug) => !RESERVED_TENANT_SLUGS.has(slug),
    'This tenant slug is reserved',
  ),
  officeName: NameSchema,
  officeSlug: SlugSchema,
  currency: CurrencyCodeSchema,
  ownerEmail: z.string().trim().toLowerCase().pipe(z.email()),
  ownerName: NameSchema,
});

export type OnboardShopInput = z.infer<typeof OnboardShopInputSchema>;

export interface OnboardShopDeps {
  readonly tenancy: TenancyRepositoryPort;
  readonly authz: AuthzRepositoryPort;
  readonly users: AuthUserLookupPort;
  readonly passwordHasher: PasswordHasherPort;
  readonly modules: OfficeModuleRepositoryPort;
  readonly fields: FieldDefinitionRepositoryPort;
  readonly officeSettings: OfficeSettingsRepositoryPort;
  readonly unitOfWork: UnitOfWorkPort;
  readonly auditLog: AuditLogPort;
}

export interface OnboardShopResult {
  readonly status: 'created' | 'already_exists' | 'dry_run';
  readonly tenantSlug: string;
  readonly officeSlug: string;
  /** `new` accounts still need a password. */
  readonly ownerAccount: 'new' | 'existing';
}

/**
 * Creates a shop in one transaction. Everything from the template is copied into ordinary rows,
 * so the template is never read again.
 */
export class OnboardShopUseCase {
  constructor(private readonly deps: OnboardShopDeps) {}

  async execute(input: {
    readonly shop: OnboardShopInput;
    readonly template: OnboardingTemplate;
    readonly dryRun: boolean;
  }): Promise<OnboardShopResult> {
    const { shop, template, dryRun } = input;
    const validatedModules = OnboardingTemplateSchema.shape.modules.safeParse(template.modules);
    if (!validatedModules.success) {
      throw new ValidationError(
        'Invalid template modules',
        validatedModules.error.issues.map((issue) => ({
          field: ['modules', ...issue.path].join('.'),
          message: issue.message,
          code: issue.code,
        })),
      );
    }
    // Hashed outside the transaction. Nobody ever learns the password behind it.
    const passwordHash = await this.deps.passwordHasher.hash(randomBytes(48).toString('base64url'));

    return this.deps.unitOfWork.execute(async (tx) => {
      const result = { tenantSlug: shop.tenantSlug, officeSlug: shop.officeSlug };
      const user = await this.deps.users.findByEmail(shop.ownerEmail, tx);

      const tenant = await this.deps.tenancy.findTenantBySlug(shop.tenantSlug, tx);
      if (tenant) {
        await this.assertSameShop(tenant.id, user, shop, tx);
        return { ...result, status: 'already_exists', ownerAccount: 'existing' };
      }

      if (user) {
        await this.assertCanOwn(user, tx);
      }
      const ownerAccount = user ? 'existing' : 'new';
      if (dryRun) {
        return { ...result, status: 'dry_run', ownerAccount };
      }

      const owner =
        user ??
        (await this.deps.users.provisionVerifiedCredentialUser(
          { email: shop.ownerEmail, name: shop.ownerName, passwordHash },
          tx,
        ));
      await this.create(owner, ownerAccount, shop, template, tx);
      return { ...result, status: 'created', ownerAccount };
    });
  }

  /** A re-run succeeds only for the same owner and office. It changes nothing. */
  private async assertSameShop(
    tenantId: TenantId,
    user: AuthUserSummary | null,
    shop: OnboardShopInput,
    tx: TransactionContext,
  ): Promise<void> {
    const { tenancy, authz } = this.deps;
    const membership = user
      ? await tenancy.findMembershipByTenantAndUser(tenantId, user.id, tx)
      : null;
    // Read only, so a dry run writes nothing.
    const role = membership?.roleId ? await authz.findRoleById(membership.roleId, tx) : null;
    if (role?.key !== 'tenant_owner') {
      throw new ConflictError(
        'TENANT_SLUG_TAKEN',
        `Tenant slug '${shop.tenantSlug}' is already used by another tenant`,
      );
    }
    if (!(await tenancy.findOfficeBySlug(tenantId, shop.officeSlug, tx))) {
      throw new ConflictError(
        'TENANT_SLUG_TAKEN',
        `Tenant '${shop.tenantSlug}' already exists without office '${shop.officeSlug}'; add offices in the app`,
      );
    }
  }

  private async assertCanOwn(user: AuthUserSummary, tx: TransactionContext): Promise<void> {
    // Anyone can sign up with an address they do not own and leave it unverified.
    if (!user.emailVerified) {
      throw new ConflictError(
        'EMAIL_NOT_VERIFIED',
        'An unverified account already uses the owner email; it must be verified first',
      );
    }
    if (await this.deps.authz.findActivePlatformAssignment(user.id, tx)) {
      throw new ValidationError('A platform administrator cannot own a customer tenant');
    }
  }

  private async create(
    owner: AuthUserSummary,
    ownerAccount: OnboardShopResult['ownerAccount'],
    shop: OnboardShopInput,
    template: OnboardingTemplate,
    tx: TransactionContext,
  ): Promise<void> {
    const { tenancy, authz, modules, fields, officeSettings } = this.deps;
    const systemRoles = await authz.ensureSystemRolesSeeded(tx);

    const tenant = await tenancy.insertTenant({ name: shop.tenantName, slug: shop.tenantSlug }, tx);
    const tenantId = asTenantId(tenant.id);
    const membership = await tenancy.insertMembership(
      {
        tenantId,
        userId: owner.id,
        email: owner.email,
        name: owner.name,
        passwordHash: null,
        emailVerifiedAt: new Date(),
        roleId: systemRoles.tenant_owner,
        status: 'active',
      },
      tx,
    );
    await this.audit(tenantId, null, 'tenant.created', 'tenant', tenantId, tx, {
      slug: tenant.slug,
      ownerMembershipId: membership.id,
      ownerUserId: owner.id,
      ownerAccount,
    });

    const office = await tenancy.insertOffice(
      { tenantId, name: shop.officeName, slug: shop.officeSlug },
      tx,
    );
    const officeId = asOfficeId(office.id);
    await tenancy.insertOfficeAssignment(
      {
        tenantId,
        officeId,
        membershipId: membership.id,
        roleId: systemRoles.office_owner,
      },
      tx,
    );
    const scope = { tenantId, officeId };
    await officeSettings.insert({ ...scope, currency: shop.currency }, tx);
    await this.audit(tenantId, officeId, 'office.created', 'office', officeId, tx, {
      slug: office.slug,
      currency: shop.currency,
    });

    for (const moduleKey of template.modules) {
      await modules.grantTenantModule({ tenantId, moduleKey, grantedBy: null }, tx);
      await this.audit(
        tenantId,
        null,
        'tenant.module.granted',
        'tenant_module_grant',
        moduleKey,
        tx,
      );
      await modules.grantOfficeModule({ ...scope, moduleKey, grantedBy: null }, tx);
      await this.audit(
        tenantId,
        officeId,
        'office.module.granted',
        'office_module_grant',
        moduleKey,
        tx,
      );
      await modules.enableModule({ ...scope, moduleKey, enabledBy: null }, tx);
      await this.audit(tenantId, officeId, 'office.module.enabled', 'office_module', moduleKey, tx);
    }

    for (const role of template.roles) {
      const created = await authz.insertCustomRole(
        {
          tenantId,
          officeId: role.scope === 'office' ? officeId : null,
          scopeType: role.scope,
          key: role.key,
          name: role.name,
          permissions: [...new Set(role.permissions)].sort(),
        },
        tx,
      );
      await this.audit(tenantId, created.officeId, 'role.created', 'role', created.id, tx, {
        key: created.key,
        permissions: created.permissions,
      });
    }

    for (const [sortOrder, field] of template.fields.entries()) {
      const { public: isPublic, ...definition } = field;
      const created = await fields.insert(
        { ...scope, ...definition, options: field.options ?? [], sortOrder, isPublic },
        tx,
      );
      await this.audit(
        tenantId,
        officeId,
        'office.custom_field.created',
        'field_definition',
        created.id,
        tx,
        { entity: created.entity, key: created.key },
      );
    }
  }

  private audit(
    tenantId: TenantId,
    officeId: string | null,
    action: string,
    targetType: string,
    targetId: string,
    tx: TransactionContext,
    metadata: Record<string, unknown> = {},
  ): Promise<void> {
    return this.deps.auditLog.record(
      {
        actorUserId: null,
        tenantId,
        officeId,
        scopeType: officeId ? 'office' : 'tenant',
        action,
        targetType,
        targetId,
        metadata: { actorKind: 'system', actorName: 'Onboarding CLI', ...metadata },
      },
      tx,
    );
  }
}
