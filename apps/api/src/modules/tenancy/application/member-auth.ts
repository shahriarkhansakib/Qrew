import { createHash, randomBytes } from 'node:crypto';
import type { AuditLogPort } from '../../../shared/audit.js';
import type { EmailOutboundPort } from '../../../shared/email-port.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { PasswordHasherPort } from '../../authn/index.js';
import type {
  ActorPrincipal,
  AuthorizationEnginePort,
  AuthzRepositoryPort,
  OfficeId,
} from '../../authz/index.js';
import type { AttachedRoleRecord, TenancyRepositoryPort, TenantEntity } from '../domain/tenancy.js';
import { hasTenantLevelWorkspaceAccess } from './portal-redirect.js';

const MEMBER_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;

export interface TenantPortalAccessContext {
  readonly actorKind: 'universal_user' | 'tenant_member';
  readonly canReturnToUniversalHub: boolean;
  readonly tenant: TenantEntity & {
    readonly roleKey: string | null;
    readonly membershipStatus: 'active' | 'suspended' | 'revoked';
  };
  readonly membership: {
    readonly id: string;
    readonly userId: string | null;
    readonly email: string;
    readonly name: string;
    readonly accountType: 'universal' | 'tenant_local';
    readonly roleId: string | null;
    readonly roleKey: string | null;
    readonly roleName: string | null;
    readonly customRoles: readonly AttachedRoleRecord[];
    readonly permissions: readonly string[];
  };
  readonly entryScope: 'tenant' | 'office';
  readonly defaultOfficeId: OfficeId | null;
  readonly defaultRedirectPath: string;
}

export class GetTenantPortalSummaryUseCase {
  constructor(private readonly tenancyRepo: TenancyRepositoryPort) {}

  async execute(tenantSlug: string): Promise<TenantEntity> {
    const tenant = await this.tenancyRepo.findTenantBySlug(tenantSlug.trim().toLowerCase());
    if (!tenant) {
      throw new NotFoundError('TENANT_NOT_FOUND', 'Workspace not found');
    }
    return tenant;
  }
}

export class ResolveTenantPortalAccessContextUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly authzRepo: AuthzRepositoryPort,
    private readonly authorizationEngine: AuthorizationEnginePort,
  ) {}

  async execute(input: {
    readonly tenantSlug: string;
    readonly actor: ActorPrincipal;
  }): Promise<TenantPortalAccessContext> {
    const tenant = await this.tenancyRepo.findTenantBySlug(input.tenantSlug.trim().toLowerCase());
    if (!tenant) {
      throw new NotFoundError('TENANT_NOT_FOUND', 'Workspace not found');
    }
    if (tenant.status !== 'active') {
      throw new ForbiddenError('TENANT_SUSPENDED', 'Workspace is currently suspended');
    }

    let membership = null;
    if (input.actor.kind === 'tenant_member') {
      if (input.actor.member.tenantId !== tenant.id) {
        throw new ForbiddenError('FORBIDDEN', 'You do not have active access to this workspace');
      }
      membership = await this.tenancyRepo.findMembershipById(
        tenant.id,
        input.actor.member.membershipId,
      );
    } else {
      if (!input.actor.identity.emailVerified) {
        throw new ForbiddenError(
          'EMAIL_NOT_VERIFIED',
          'Verified email address is required for workspace access',
        );
      }
      await this.authorizationEngine.assertCustomerPrincipal(input.actor.identity);
      membership = await this.tenancyRepo.findMembershipByTenantAndUser(
        tenant.id,
        input.actor.identity.userId,
      );
    }

    if (!membership) {
      throw new ForbiddenError('FORBIDDEN', 'You do not have active access to this workspace');
    }

    if (membership.status !== 'active') {
      throw new ForbiddenError('FORBIDDEN', 'You do not have active access to this workspace');
    }

    const [allRoles, bindings] = await Promise.all([
      this.authzRepo.listRolesForTenant(tenant.id),
      this.tenancyRepo.listMembershipScopeBindings(membership.id, tenant.id),
    ]);

    const rolesById = new Map(allRoles.map((r) => [r.id, r]));
    const role = membership.roleId ? rolesById.get(membership.roleId) : null;
    if (membership.roleId && !role) {
      throw new ForbiddenError('FORBIDDEN', 'Assigned role is no longer available');
    }

    const additionalRoleIds = bindings[0]?.tenantAdditionalRoleIds ?? [];
    const customRoles = additionalRoleIds
      .map((id) => rolesById.get(id))
      .filter((r): r is NonNullable<typeof r> => Boolean(r));
    const combinedPermissions = [
      ...new Set([...(role?.permissions ?? []), ...customRoles.flatMap((r) => r.permissions)]),
    ].sort();

    const activeOfficeIds = bindings[0]?.activeOfficeIds ?? [];
    const defaultOfficeId = activeOfficeIds[0] ?? null;
    const isTenantLevel = hasTenantLevelWorkspaceAccess(combinedPermissions) || !defaultOfficeId;
    const entryScope = isTenantLevel ? ('tenant' as const) : ('office' as const);
    const defaultRedirectPath =
      entryScope === 'office' && defaultOfficeId
        ? `/t/${tenant.slug}/offices/${defaultOfficeId}`
        : `/t/${tenant.slug}/dashboard`;

    return {
      actorKind: input.actor.kind,
      canReturnToUniversalHub: input.actor.kind === 'universal_user',
      tenant: {
        ...tenant,
        roleKey: role?.key ?? null,
        membershipStatus: membership.status,
      },
      membership: {
        id: membership.id,
        userId: membership.userId,
        email: membership.email,
        name: membership.name,
        accountType: membership.userId ? 'universal' : 'tenant_local',
        roleId: role?.id ?? null,
        roleKey: role?.key ?? null,
        roleName: role?.name ?? null,
        customRoles: customRoles.map((r) => ({
          id: r.id,
          key: r.key,
          name: r.name,
          scopeType: r.scopeType === 'office' ? 'office' : 'tenant',
          officeId: r.officeId,
        })),
        permissions: combinedPermissions,
      },
      entryScope,
      defaultOfficeId: entryScope === 'office' ? defaultOfficeId : null,
      defaultRedirectPath,
    };
  }
}

export class MemberLoginUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly passwordHasher: PasswordHasherPort,
    private readonly resolvePortalContext: ResolveTenantPortalAccessContextUseCase,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  async execute(input: {
    readonly tenantSlug: string;
    readonly email: string;
    readonly password: string;
  }): Promise<{
    readonly sessionToken: string;
    readonly expiresAt: Date;
    readonly accessContext: TenantPortalAccessContext;
  }> {
    const normalizedSlug = input.tenantSlug.trim().toLowerCase();
    const normalizedEmail = input.email.trim().toLowerCase();

    const tenant = await this.tenancyRepo.findTenantBySlug(normalizedSlug);
    if (!tenant) {
      await this.passwordHasher.verifyOrDummy(input.password, null);
      throw new NotFoundError('TENANT_NOT_FOUND', 'Workspace not found');
    }

    const membership = await this.tenancyRepo.findMembershipByTenantAndEmail(
      tenant.id,
      normalizedEmail,
    );

    const passwordValid = await this.passwordHasher.verifyOrDummy(
      input.password,
      membership && membership.userId === null ? membership.passwordHash : null,
    );

    if (!membership || membership.userId !== null || !passwordValid) {
      throw new UnauthorizedError('INVALID_CREDENTIALS', 'Invalid email or password');
    }

    if (tenant.status !== 'active') {
      throw new ForbiddenError('TENANT_SUSPENDED', 'This workspace is currently suspended');
    }

    if (membership.status !== 'active') {
      throw new ForbiddenError(
        'MEMBERSHIP_INACTIVE',
        'Your membership in this workspace is suspended or revoked',
      );
    }

    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + MEMBER_SESSION_TTL_MS);

    await this.unitOfWork.execute(async (tx) => {
      await this.tenancyRepo.insertMemberSession(
        {
          tenantId: tenant.id,
          membershipId: membership.id,
          tokenHash,
          expiresAt,
        },
        tx,
      );

      await this.auditLog.record(
        {
          actorUserId: null,
          tenantId: tenant.id,
          scopeType: 'tenant',
          action: 'member.signed_in',
          targetType: 'tenant_membership',
          targetId: membership.id,
          metadata: {
            actorKind: 'tenant_member',
            actorMembershipId: membership.id,
            actorEmail: membership.email,
            actorName: membership.name,
          },
        },
        tx,
      );
    });

    const accessContext = await this.resolvePortalContext.execute({
      tenantSlug: tenant.slug,
      actor: {
        kind: 'tenant_member',
        member: {
          membershipId: membership.id,
          tenantId: tenant.id,
          email: membership.email,
          name: membership.name,
        },
      },
    });

    return {
      sessionToken: rawToken,
      expiresAt,
      accessContext,
    };
  }
}

export class MemberLogoutUseCase {
  constructor(private readonly tenancyRepo: TenancyRepositoryPort) {}

  async execute(rawSessionToken: string | null): Promise<void> {
    if (!rawSessionToken) {
      return;
    }
    const tokenHash = createHash('sha256').update(rawSessionToken).digest('hex');
    await this.tenancyRepo.deleteMemberSessionByTokenHash(tokenHash);
  }
}

export class RequestMemberPasswordResetUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly emailPort: EmailOutboundPort,
    private readonly webPublicOrigin: string,
  ) {}

  async execute(input: {
    readonly tenantSlug: string;
    readonly email: string;
  }): Promise<{ readonly accepted: true; readonly message: string }> {
    const genericResponse = {
      accepted: true as const,
      message:
        'If an eligible member account exists in this workspace, a password reset link has been sent.',
    };

    const tenant = await this.tenancyRepo.findTenantBySlug(input.tenantSlug.trim().toLowerCase());
    if (tenant?.status !== 'active') {
      return genericResponse;
    }

    const membership = await this.tenancyRepo.findMembershipByTenantAndEmail(
      tenant.id,
      input.email.trim().toLowerCase(),
    );
    if (!membership) {
      return genericResponse;
    }

    if (membership.status !== 'active' || membership.userId !== null || !membership.passwordHash) {
      return genericResponse;
    }

    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MS);

    await this.unitOfWork.execute(async (tx) => {
      await this.tenancyRepo.insertMemberPasswordReset(
        {
          tenantId: tenant.id,
          membershipId: membership.id,
          tokenHash,
          expiresAt,
        },
        tx,
      );
    });

    const resetUrl = `${this.webPublicOrigin}/t/${encodeURIComponent(tenant.slug)}/reset-password?token=${encodeURIComponent(rawToken)}`;
    await this.emailPort.sendEmail({
      to: membership.email,
      subject: `Reset your ${tenant.name} workspace password on Qrew`,
      text: `Reset your password for ${tenant.name} using this link: ${resetUrl}`,
      html: `<p>Reset your password for <strong>${tenant.name}</strong>:</p><p><a href="${resetUrl}">Reset Password</a></p>`,
    });

    return genericResponse;
  }
}

export class ResetMemberPasswordUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly passwordHasher: PasswordHasherPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  async execute(input: {
    readonly tenantSlug: string;
    readonly token: string;
    readonly password: string;
  }): Promise<{ readonly reset: true }> {
    const normalizedSlug = input.tenantSlug.trim().toLowerCase();
    const tokenHash = createHash('sha256').update(input.token.trim()).digest('hex');
    const newPasswordHash = await this.passwordHasher.hash(input.password);

    await this.unitOfWork.execute(async (tx) => {
      const tenant = await this.tenancyRepo.findTenantBySlug(normalizedSlug, tx);
      if (tenant?.status !== 'active') {
        throw new NotFoundError('TENANT_NOT_FOUND', 'Active workspace not found');
      }

      const resetRecord = await this.tenancyRepo.findMemberPasswordResetByTokenHash(tokenHash, tx);
      if (!resetRecord || resetRecord.tenantId !== tenant.id) {
        throw new NotFoundError('RESET_TOKEN_INVALID', 'Password reset token is invalid');
      }
      if (resetRecord.usedAt) {
        throw new ConflictError(
          'RESET_TOKEN_USED',
          'This password reset link has already been used',
        );
      }
      if (resetRecord.expiresAt.getTime() <= Date.now()) {
        throw new ConflictError('RESET_TOKEN_EXPIRED', 'This password reset link has expired');
      }

      const membership = await this.tenancyRepo.findMembershipById(
        tenant.id,
        resetRecord.membershipId,
        tx,
      );
      if (!membership || membership.userId !== null) {
        throw new NotFoundError('MEMBERSHIP_NOT_FOUND', 'Tenant-local member account not found');
      }
      if (membership.status !== 'active') {
        throw new ForbiddenError(
          'MEMBERSHIP_INACTIVE',
          'Your membership in this workspace is suspended or revoked',
        );
      }

      await this.tenancyRepo.updateMembershipPasswordHash(
        {
          tenantId: tenant.id,
          membershipId: membership.id,
          passwordHash: newPasswordHash,
        },
        tx,
      );
      await this.tenancyRepo.markMemberPasswordResetUsed(resetRecord.id, tx);
      await this.tenancyRepo.deleteMemberSessionsForMembership(
        { tenantId: tenant.id, membershipId: membership.id },
        tx,
      );

      await this.auditLog.record(
        {
          actorUserId: null,
          tenantId: tenant.id,
          scopeType: 'tenant',
          action: 'member.password_reset',
          targetType: 'tenant_membership',
          targetId: membership.id,
          metadata: {
            actorKind: 'tenant_member',
            actorMembershipId: membership.id,
            actorEmail: membership.email,
            actorName: membership.name,
          },
        },
        tx,
      );
    });

    return { reset: true };
  }
}
