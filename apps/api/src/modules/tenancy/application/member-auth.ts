import { createHash, randomBytes } from 'node:crypto';
import type { AuditLogPort } from '../../../shared/audit.js';
import type { BackgroundTasks } from '../../../shared/background-tasks.js';
import type { EmailOutboundPort } from '../../../shared/email-port.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} from '../../../shared/errors.js';
import type { TransactionContext, UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import {
  type AccountCredentials,
  type AccountCredentialsPort,
  asUserId,
  type PasswordHasherPort,
  type TwoFactorMethod,
  type UserId,
} from '../../authn/index.js';
import type {
  ActorPrincipal,
  AuthorizationEnginePort,
  AuthzRepositoryPort,
  OfficeId,
} from '../../authz/index.js';
import type {
  AttachedRoleRecord,
  TenancyRepositoryPort,
  TenantEntity,
  TenantMembershipRecord,
} from '../domain/tenancy.js';
import { hasTenantLevelWorkspaceAccess } from './portal-redirect.js';

const MEMBER_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;
/** Looked up when there is no linked account, so every sign-in attempt runs the same queries. */
const NO_ACCOUNT_ID = asUserId('00000000-0000-0000-0000-000000000000');

async function assertNotPlatformAdmin(
  authzRepo: AuthzRepositoryPort,
  userId: UserId,
  tx?: TransactionContext,
) {
  if (await authzRepo.findActivePlatformAssignment(userId, tx)) {
    throw new ForbiddenError(
      'PLATFORM_ADMIN_CUSTOMER_ACCESS_DENIED',
      'Platform administrators cannot access customer tenant workspaces',
    );
  }
}

/** Refusals that may only be told to someone who has already proven who they are. */
async function assertMaySignIn(
  authzRepo: AuthzRepositoryPort,
  tenant: TenantEntity,
  membership: TenantMembershipRecord,
  account: AccountCredentials | null,
): Promise<void> {
  if (membership.userId !== null) {
    await assertNotPlatformAdmin(authzRepo, membership.userId);
    if (!account?.emailVerified) {
      throw new ForbiddenError(
        'EMAIL_NOT_VERIFIED',
        'Verified email address is required for workspace access',
      );
    }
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
}

export interface MemberSignedIn {
  readonly sessionToken: string;
  readonly expiresAt: Date;
  readonly accessContext: TenantPortalAccessContext;
}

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

/** Opens the tenant-bound member session, for tenant-local members and linked accounts alike. */
export class StartMemberSessionUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly resolvePortalContext: ResolveTenantPortalAccessContextUseCase,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  async execute(tenant: TenantEntity, membership: TenantMembershipRecord): Promise<MemberSignedIn> {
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
          actorUserId: membership.userId,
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
          userId: membership.userId,
          email: membership.email,
          name: membership.name,
        },
      },
    });

    return { sessionToken: rawToken, expiresAt, accessContext };
  }
}

export type MemberLoginResult =
  | ({ readonly kind: 'signed_in' } & MemberSignedIn)
  | { readonly kind: 'two_factor_required'; readonly setCookie: string };

export class MemberLoginUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly authzRepo: AuthzRepositoryPort,
    private readonly accounts: AccountCredentialsPort,
    private readonly passwordHasher: PasswordHasherPort,
    private readonly startSession: StartMemberSessionUseCase,
  ) {}

  async execute(input: {
    readonly tenantSlug: string;
    readonly email: string;
    readonly password: string;
  }): Promise<MemberLoginResult> {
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
    const account = await this.accounts.findCredentials(membership?.userId ?? NO_ACCOUNT_ID);

    // A linked membership is checked against the account's one password, never its own copy.
    const storedHash = membership?.userId ? account?.passwordHash : membership?.passwordHash;
    const passwordValid = await this.passwordHasher.verifyOrDummy(input.password, storedHash);

    if (!membership || !passwordValid) {
      throw new UnauthorizedError('INVALID_CREDENTIALS', 'Invalid email or password');
    }

    await assertMaySignIn(this.authzRepo, tenant, membership, account);

    if (membership.userId !== null && account?.twoFactorEnabled) {
      const challenge = await this.accounts.startTwoFactorChallenge({
        email: account.email,
        password: input.password,
      });
      // Never a session without the code for an account that has two-factor on.
      if (!challenge) {
        throw new UnauthorizedError('INVALID_CREDENTIALS', 'Invalid email or password');
      }
      return { kind: 'two_factor_required', setCookie: challenge.setCookie };
    }

    return { kind: 'signed_in', ...(await this.startSession.execute(tenant, membership)) };
  }
}

export class VerifyMemberTwoFactorUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly authzRepo: AuthzRepositoryPort,
    private readonly accounts: AccountCredentialsPort,
    private readonly startSession: StartMemberSessionUseCase,
  ) {}

  async execute(input: {
    readonly tenantSlug: string;
    readonly headers: Headers;
    readonly code: string;
    readonly method: TwoFactorMethod;
  }): Promise<MemberSignedIn & { readonly setCookies: readonly string[] }> {
    const tenant = await this.tenancyRepo.findTenantBySlug(input.tenantSlug.trim().toLowerCase());
    if (!tenant) {
      throw new NotFoundError('TENANT_NOT_FOUND', 'Workspace not found');
    }

    const { userId, setCookies } = await this.accounts.completeTwoFactorChallenge({
      headers: input.headers,
      code: input.code,
      method: input.method,
    });
    // The challenge is not tied to a tenant, so membership in this one is checked here.
    const membership = await this.tenancyRepo.findMembershipByTenantAndUser(tenant.id, userId);
    if (!membership) {
      throw new UnauthorizedError('INVALID_CREDENTIALS', 'Invalid email or password');
    }

    const account = await this.accounts.findCredentials(userId);
    await assertMaySignIn(this.authzRepo, tenant, membership, account);

    return { ...(await this.startSession.execute(tenant, membership)), setCookies };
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

/**
 * Answers before it looks anything up. Everything that depends on the account, the mail included,
 * runs afterwards, so the answer can't tell whether the email belongs to someone.
 */
export class RequestMemberPasswordResetUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly authzRepo: AuthzRepositoryPort,
    private readonly accounts: AccountCredentialsPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly emailPort: EmailOutboundPort,
    private readonly webPublicOrigin: string,
    private readonly backgroundTasks: BackgroundTasks,
  ) {}

  execute(input: { readonly tenantSlug: string; readonly email: string }): {
    readonly accepted: true;
    readonly message: string;
  } {
    this.backgroundTasks.run('member_password_reset_email', () => this.sendLink(input));
    return {
      accepted: true,
      message:
        'If an eligible member account exists in this workspace, a password reset link has been sent.',
    };
  }

  private async sendLink(input: {
    readonly tenantSlug: string;
    readonly email: string;
  }): Promise<void> {
    const tenant = await this.tenancyRepo.findTenantBySlug(input.tenantSlug.trim().toLowerCase());
    if (tenant?.status !== 'active') {
      return;
    }

    const membership = await this.tenancyRepo.findMembershipByTenantAndEmail(
      tenant.id,
      input.email.trim().toLowerCase(),
    );
    if (membership?.status !== 'active') {
      return;
    }

    // A linked account gets the link at its own address, never at a membership's copy of it.
    let recipient = membership.email;
    if (membership.userId !== null) {
      const account = await this.accounts.findCredentials(membership.userId);
      if (!account || (await this.authzRepo.findActivePlatformAssignment(membership.userId))) {
        return;
      }
      recipient = account.email;
    } else if (!membership.passwordHash) {
      return;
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
      to: recipient,
      subject: `Reset your ${tenant.name} workspace password on Qrew`,
      text: `Reset your password for ${tenant.name} using this link: ${resetUrl}`,
      html: `<p>Reset your password for <strong>${tenant.name}</strong>:</p><p><a href="${resetUrl}">Reset Password</a></p>`,
    });
  }
}

export class ResetMemberPasswordUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly authzRepo: AuthzRepositoryPort,
    private readonly accounts: AccountCredentialsPort,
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
      if (!membership) {
        throw new NotFoundError('MEMBERSHIP_NOT_FOUND', 'Member account not found');
      }
      if (membership.status !== 'active') {
        throw new ForbiddenError(
          'MEMBERSHIP_INACTIVE',
          'Your membership in this workspace is suspended or revoked',
        );
      }

      // Changing the password first locks its row, so two links used at once take turns here.
      if (membership.userId !== null) {
        // One shared password: every session that was opened with the old one ends.
        await assertNotPlatformAdmin(this.authzRepo, membership.userId, tx);
        await this.accounts.setPassword(membership.userId, newPasswordHash, tx);
        await this.tenancyRepo.deleteMemberSessionsForUser(membership.userId, tx);
      } else {
        await this.tenancyRepo.updateMembershipPasswordHash(
          { tenantId: tenant.id, membershipId: membership.id, passwordHash: newPasswordHash },
          tx,
        );
        await this.tenancyRepo.deleteMemberSessionsForMembership(
          { tenantId: tenant.id, membershipId: membership.id },
          tx,
        );
      }

      if (!(await this.tenancyRepo.markMemberPasswordResetUsed(resetRecord.id, tx))) {
        throw new ConflictError(
          'RESET_TOKEN_USED',
          'This password reset link has already been used',
        );
      }
      // Every other link that is still open ends with this one.
      if (membership.userId !== null) {
        await this.tenancyRepo.expireMemberPasswordResetsForUser(membership.userId, tx);
      } else {
        await this.tenancyRepo.expireMemberPasswordResetsForMembership(
          { tenantId: tenant.id, membershipId: membership.id },
          tx,
        );
      }

      await this.auditLog.record(
        {
          actorUserId: membership.userId,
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
