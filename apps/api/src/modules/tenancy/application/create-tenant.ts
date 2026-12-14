import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, ForbiddenError, ValidationError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { AuthenticatedIdentity } from '../../authn/index.js';
import type { AuthzRepositoryPort } from '../../authz/index.js';
import type { TenancyRepositoryPort, TenantWithRole } from '../domain/tenancy.js';

export const RESERVED_TENANT_SLUGS = new Set([
  'www',
  'api',
  'app',
  'admin',
  'auth',
  'login',
  'register',
  'dashboard',
  'invitations',
  'mail',
  'smtp',
  't',
]);

export class CreateTenantUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly authzRepo: AuthzRepositoryPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
    private readonly selfServiceEnabled: boolean,
  ) {}

  async execute(input: {
    readonly identity: AuthenticatedIdentity;
    readonly name: string;
    readonly slug: string;
  }): Promise<TenantWithRole> {
    if (!this.selfServiceEnabled) {
      throw new ForbiddenError(
        'TENANT_SELF_SERVICE_DISABLED',
        'New workspaces are set up by Qrew; contact us to get one',
      );
    }

    if (!input.identity.emailVerified) {
      throw new ForbiddenError(
        'EMAIL_NOT_VERIFIED',
        'Verified email address is required to create a tenant',
      );
    }

    const platformAssignment = await this.authzRepo.findActivePlatformAssignment(
      input.identity.userId,
    );
    if (platformAssignment) {
      throw new ForbiddenError(
        'PLATFORM_ADMIN_CUSTOMER_ACCESS_DENIED',
        'Platform administrators cannot access customer tenant workspaces',
      );
    }

    const normalizedSlug = input.slug.trim().toLowerCase();
    if (RESERVED_TENANT_SLUGS.has(normalizedSlug)) {
      throw new ValidationError(`Tenant slug '${normalizedSlug}' is reserved`);
    }
    const trimmedName = input.name.trim();

    return this.unitOfWork.execute(async (tx) => {
      const existing = await this.tenancyRepo.findTenantBySlug(normalizedSlug, tx);
      if (existing) {
        throw new ConflictError(
          'TENANT_SLUG_TAKEN',
          `Tenant slug '${normalizedSlug}' already exists`,
        );
      }

      const systemRoles = await this.authzRepo.ensureSystemRolesSeeded(tx);
      const tenant = await this.tenancyRepo.insertTenant(
        { name: trimmedName, slug: normalizedSlug },
        tx,
      );

      const membership = await this.tenancyRepo.insertMembership(
        {
          tenantId: tenant.id,
          userId: input.identity.userId,
          email: input.identity.email,
          name: input.identity.name,
          passwordHash: null,
          emailVerifiedAt: new Date(),
          roleId: systemRoles.tenant_owner,
          status: 'active',
        },
        tx,
      );

      await this.auditLog.record(
        {
          actorUserId: input.identity.userId,
          tenantId: tenant.id,
          scopeType: 'tenant',
          action: 'tenant.created',
          targetType: 'tenant',
          targetId: tenant.id,
          metadata: {
            slug: tenant.slug,
            ownerMembershipId: membership.id,
          },
        },
        tx,
      );

      return {
        ...tenant,
        roleKey: 'tenant_owner',
        membershipStatus: 'active',
      };
    });
  }
}
