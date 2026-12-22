import { ACTIVE_OFFICE_MODULE_KEYS } from '@qrew/contracts';
import { eq } from 'drizzle-orm';
import type { AppContainer } from '../composition/container.js';
import {
  type AuthenticatedIdentity,
  type AuthUserSummary,
  asSessionId,
} from '../modules/authn/index.js';
import { authUsers } from '../modules/authn/infrastructure/schema.js';
import {
  type AuthorizationDecision,
  asTenantId,
  PERMISSIONS,
  type TenantId,
} from '../modules/authz/index.js';
import type { OfficeEntity, TenantEntity } from '../modules/tenancy/domain/tenancy.js';

export const DEMO_PASSWORD = process.env.DEMO_USER_PASSWORD ?? 'QrewDemo#2026!';

export const DEMO_ACCOUNTS = {
  platform: {
    name: 'Platform Demo Operator',
    email: 'platform.demo@qrew.local',
    password: DEMO_PASSWORD,
  },
  platformAdmin: {
    name: 'Platform Support Admin',
    email: 'platform.admin.demo@qrew.local',
    password: DEMO_PASSWORD,
  },
  tenant: {
    name: 'Tenant Demo Owner',
    email: 'tenant.demo@qrew.local',
    password: DEMO_PASSWORD,
  },
  tenantAdmin: {
    name: 'Tenant Demo Admin',
    email: 'tenant.admin.demo@qrew.local',
    password: DEMO_PASSWORD,
  },
  betaTenant: {
    name: 'Beta Tenant Owner',
    email: 'tenant.beta.demo@qrew.local',
    password: DEMO_PASSWORD,
  },
  office: {
    name: 'Office Demo Manager',
    email: 'office.demo@qrew.local',
    password: DEMO_PASSWORD,
  },
  officeMember: {
    name: 'Dhaka Office Member',
    email: 'office.member.demo@qrew.local',
    password: DEMO_PASSWORD,
  },
  chattogramOffice: {
    name: 'Chattogram Office Manager',
    email: 'office.ctg.demo@qrew.local',
    password: DEMO_PASSWORD,
  },
  betaOffice: {
    name: 'Sylhet Office Manager',
    email: 'office.beta.demo@qrew.local',
    password: DEMO_PASSWORD,
  },
} as const;

export interface SeedDemoResult {
  readonly platformEmail: string;
  readonly platformAdminEmail: string;
  readonly tenantEmail: string;
  readonly tenantAdminEmail: string;
  readonly betaTenantEmail: string;
  readonly officeEmail: string;
  readonly officeMemberEmail: string;
  readonly chattogramOfficeEmail: string;
  readonly betaOfficeEmail: string;
  readonly tenantId: string;
  readonly betaTenantId: string;
  readonly dhakaOfficeId: string;
  readonly chattogramOfficeId: string;
  readonly sylhetOfficeId: string;
}

async function ensureVerifiedDemoUser(
  container: AppContainer,
  input: { readonly name: string; readonly email: string; readonly password: string },
): Promise<AuthUserSummary> {
  const existing = await container.userDirectory.findByEmail(input.email);
  if (existing) {
    if (!existing.emailVerified) {
      await container.db
        .update(authUsers)
        .set({ emailVerified: true, updatedAt: new Date() })
        .where(eq(authUsers.id, existing.id));
      return { ...existing, emailVerified: true };
    }
    return existing;
  }

  await container.auth.api.signUpEmail({
    body: {
      name: input.name,
      email: input.email,
      password: input.password,
    },
  });

  const created = await container.userDirectory.findByEmail(input.email);
  if (!created) {
    throw new Error(`Failed to provision demo user: ${input.email}`);
  }

  await container.db
    .update(authUsers)
    .set({ emailVerified: true, updatedAt: new Date() })
    .where(eq(authUsers.id, created.id));

  return { ...created, emailVerified: true };
}

function asVerifiedIdentity(user: AuthUserSummary): AuthenticatedIdentity {
  return {
    userId: user.id,
    sessionId: asSessionId(user.id),
    email: user.email,
    name: user.name,
    emailVerified: true,
    mfaEnabled: user.mfaEnabled,
  };
}

function makeTenantDecision(
  actorUserId: AuthUserSummary['id'],
  actorEmail: string,
  actorName: string,
  tenantId: TenantId,
): AuthorizationDecision<{ readonly kind: 'tenant'; readonly tenantId: TenantId }> {
  return {
    actorKind: 'universal_user',
    actorUserId,
    actorMembershipId: null,
    actorEmail,
    actorName,
    scope: { kind: 'tenant', tenantId },
    verifiedPermission: PERMISSIONS.OFFICE_CREATE,
    roleKey: 'tenant_owner',
    membershipId: null,
  };
}

async function ensurePlatformDemoAssignment(
  container: AppContainer,
  user: AuthUserSummary,
  preferSuperAdmin: boolean,
): Promise<void> {
  const existing = await container.authzRepo.findPlatformAssignmentByUserId(user.id);
  if (!existing) {
    const hasTenants = await container.tenancyRepo.hasAnyTenantMembership(user.id);
    if (hasTenants) {
      return;
    }
    const superAdmin = await container.authzRepo.findActiveSuperAdmin();
    if (preferSuperAdmin && !superAdmin) {
      await container.bootstrapSuperAdmin.execute({ email: user.email });
    } else if (superAdmin) {
      await container.authzRepo.insertPlatformAssignment({
        userId: user.id,
        roleKey: 'platform_admin',
        grantedByUserId: superAdmin.userId,
      });
    }
    return;
  }

  if (existing.status !== 'active') {
    await container.authzRepo.updatePlatformAssignmentStatus({
      assignmentId: existing.id,
      status: 'active',
    });
  }
}

async function ensureUniversalTenantMembership(
  container: AppContainer,
  tenantId: TenantId,
  user: AuthUserSummary,
  roleId: string,
) {
  let membership = await container.tenancyRepo.findMembershipByTenantAndUser(tenantId, user.id);
  if (!membership) {
    return container.tenancyRepo.insertMembership({
      tenantId,
      userId: user.id,
      email: user.email,
      name: user.name,
      passwordHash: null,
      emailVerifiedAt: new Date(),
      roleId,
      status: 'active',
    });
  }

  if (membership.roleId !== roleId) {
    membership = await container.tenancyRepo.updateMembershipRole({
      tenantId,
      membershipId: membership.id,
      roleId,
    });
  }
  if (membership.status !== 'active') {
    membership = await container.tenancyRepo.updateMembershipStatus({
      tenantId,
      membershipId: membership.id,
      status: 'active',
    });
  }

  return membership;
}

async function ensureTenantLocalDemoMember(
  container: AppContainer,
  tenantId: TenantId,
  account: { readonly name: string; readonly email: string; readonly password: string },
  roleId: string,
) {
  const normalizedEmail = account.email.trim().toLowerCase();
  let membership = await container.tenancyRepo.findMembershipByTenantAndEmail(
    tenantId,
    normalizedEmail,
  );
  if (!membership) {
    const passwordHash = await container.passwordHasher.hash(account.password);
    return container.tenancyRepo.insertMembership({
      tenantId,
      userId: null,
      email: normalizedEmail,
      name: account.name,
      passwordHash,
      emailVerifiedAt: new Date(),
      roleId,
      status: 'active',
    });
  }

  if (membership.roleId !== roleId) {
    membership = await container.tenancyRepo.updateMembershipRole({
      tenantId,
      membershipId: membership.id,
      roleId,
    });
  }
  if (membership.status !== 'active') {
    membership = await container.tenancyRepo.updateMembershipStatus({
      tenantId,
      membershipId: membership.id,
      status: 'active',
    });
  }
  return membership;
}

async function ensureTenantWithOwner(
  container: AppContainer,
  owner: AuthUserSummary,
  ownerRoleId: string,
  input: { readonly name: string; readonly slug: string },
): Promise<TenantEntity> {
  const existing = await container.tenancyRepo.findTenantBySlug(input.slug);
  if (!existing) {
    const created = await container.createTenant.execute({
      identity: asVerifiedIdentity(owner),
      name: input.name,
      slug: input.slug,
    });
    return {
      id: created.id,
      name: created.name,
      slug: created.slug,
      status: created.status,
      createdAt: created.createdAt,
    };
  }

  await ensureUniversalTenantMembership(container, existing.id, owner, ownerRoleId);
  return existing;
}

async function ensureOffice(
  container: AppContainer,
  decision: AuthorizationDecision<{ readonly kind: 'tenant'; readonly tenantId: TenantId }>,
  tenantId: TenantId,
  input: { readonly name: string; readonly slug: string },
): Promise<OfficeEntity> {
  const existing = await container.tenancyRepo.findOfficeBySlug(tenantId, input.slug);
  if (existing) {
    return existing;
  }
  return container.createOffice.execute({
    decision,
    name: input.name,
    slug: input.slug,
  });
}

async function ensureTenantAdminRole(
  container: AppContainer,
  decision: AuthorizationDecision<{ readonly kind: 'tenant'; readonly tenantId: TenantId }>,
  tenantId: TenantId,
) {
  const existing = await container.authzRepo.findRoleByScopeKey({
    tenantId,
    officeId: null,
    scopeType: 'tenant',
    key: 'tenant-admin',
  });
  if (existing) {
    return existing;
  }
  return container.createCustomRole.execute({
    decision,
    key: 'tenant-admin',
    name: 'Tenant Admin',
    scopeType: 'tenant',
    permissions: [
      PERMISSIONS.TENANT_READ,
      PERMISSIONS.OFFICE_CREATE,
      PERMISSIONS.OFFICE_READ,
      PERMISSIONS.TENANT_MEMBER_READ,
      PERMISSIONS.TENANT_MEMBER_INVITE,
      PERMISSIONS.TENANT_MEMBER_ASSIGN_ROLE,
      PERMISSIONS.TENANT_ROLE_READ,
      PERMISSIONS.TENANT_ROLE_CREATE,
      PERMISSIONS.TENANT_ROLE_UPDATE,
      PERMISSIONS.SHARED_AUDIT_READ,
    ],
  });
}

/** Written directly: the Tenant Owner is not in the office, so cannot create its roles. */
async function ensureOfficeStaffRole(
  container: AppContainer,
  tenantId: TenantId,
  officeId: OfficeEntity['id'],
) {
  const existing = await container.authzRepo.findRoleByScopeKey({
    tenantId,
    officeId,
    scopeType: 'office',
    key: 'office-staff',
  });
  if (existing) {
    return existing;
  }
  return container.authzRepo.insertCustomRole({
    tenantId,
    key: 'office-staff',
    name: 'Office Staff',
    scopeType: 'office',
    officeId,
    permissions: [
      PERMISSIONS.OFFICE_PROFILE_READ,
      PERMISSIONS.OFFICE_COMMERCE_PRODUCT_READ,
      PERMISSIONS.OFFICE_COMMERCE_ORDER_READ,
      PERMISSIONS.OFFICE_CLIENT_READ,
      PERMISSIONS.OFFICE_COMMERCE_STOCK_READ,
    ],
  });
}

async function ensureOfficePortalRole(
  container: AppContainer,
  decision: AuthorizationDecision<{ readonly kind: 'tenant'; readonly tenantId: TenantId }>,
  tenantId: TenantId,
) {
  const existing = await container.authzRepo.findRoleByScopeKey({
    tenantId,
    officeId: null,
    scopeType: 'tenant',
    key: 'office-portal-user',
  });
  if (existing) {
    return existing;
  }
  return container.createCustomRole.execute({
    decision,
    key: 'office-portal-user',
    name: 'Office Portal User',
    scopeType: 'tenant',
    permissions: [PERMISSIONS.TENANT_READ],
  });
}

async function ensureOfficeAssignment(
  container: AppContainer,
  input: {
    readonly tenantId: TenantId;
    readonly officeId: OfficeEntity['id'];
    readonly membershipId: string;
    readonly roleId: string;
  },
): Promise<void> {
  const existing = await container.tenancyRepo.findOfficeAssignmentByOfficeAndMembership(
    input.tenantId,
    input.officeId,
    input.membershipId,
  );
  if (!existing) {
    await container.tenancyRepo.insertOfficeAssignment(input);
    return;
  }
  if (existing.status !== 'active' || existing.roleId !== input.roleId) {
    await container.tenancyRepo.updateOfficeAssignment({
      tenantId: input.tenantId,
      officeId: input.officeId,
      assignmentId: existing.id,
      roleId: input.roleId,
      status: 'active',
    });
  }
}

/** An office shows nothing until its modules are granted and enabled, so demo offices get all of them. */
async function ensureOfficeModules(
  container: AppContainer,
  tenantId: TenantId,
  officeId: OfficeEntity['id'],
): Promise<void> {
  const office = { tenantId, officeId };
  const { officeModuleRepo } = container;
  await officeModuleRepo.grantTenantModules(tenantId, ACTIVE_OFFICE_MODULE_KEYS, null);
  await officeModuleRepo.grantOfficeModules(office, ACTIVE_OFFICE_MODULE_KEYS, null);
  for (const moduleKey of ACTIVE_OFFICE_MODULE_KEYS) {
    await officeModuleRepo.enableModule({ ...office, moduleKey, enabledBy: null });
  }
}

export async function seedDemoAccounts(container: AppContainer): Promise<SeedDemoResult> {
  if (container.env.NODE_ENV === 'production') {
    throw new Error('Refusing to seed demo credentials when NODE_ENV=production');
  }

  const systemRoles = await container.authzRepo.ensureSystemRolesSeeded();

  // Layer 1: Platform-level demo credentials (super_admin + platform_admin)
  const platformUser = await ensureVerifiedDemoUser(container, DEMO_ACCOUNTS.platform);
  await ensurePlatformDemoAssignment(container, platformUser, true);

  const platformAdminUser = await ensureVerifiedDemoUser(container, DEMO_ACCOUNTS.platformAdmin);
  await ensurePlatformDemoAssignment(container, platformAdminUser, false);

  // Layer 2: Universal Tenant Owners (Acme Global & Beta Ventures) + Tenant-Local Admin
  const tenantUser = await ensureVerifiedDemoUser(container, DEMO_ACCOUNTS.tenant);
  const acmeTenant = await ensureTenantWithOwner(container, tenantUser, systemRoles.tenant_owner, {
    name: 'Acme Global',
    slug: 'acme-global',
  });
  const acmeDecision = makeTenantDecision(
    tenantUser.id,
    tenantUser.email,
    tenantUser.name,
    asTenantId(acmeTenant.id),
  );

  const dhakaOffice = await ensureOffice(container, acmeDecision, acmeTenant.id, {
    name: 'Dhaka HQ',
    slug: 'dhaka-hq',
  });
  const chattogramOffice = await ensureOffice(container, acmeDecision, acmeTenant.id, {
    name: 'Chattogram Hub',
    slug: 'chattogram-hub',
  });

  const tenantAdminRole = await ensureTenantAdminRole(container, acmeDecision, acmeTenant.id);
  await ensureTenantLocalDemoMember(
    container,
    acmeTenant.id,
    DEMO_ACCOUNTS.tenantAdmin,
    tenantAdminRole.id,
  );

  const betaTenantUser = await ensureVerifiedDemoUser(container, DEMO_ACCOUNTS.betaTenant);
  const betaTenant = await ensureTenantWithOwner(
    container,
    betaTenantUser,
    systemRoles.tenant_owner,
    {
      name: 'Beta Ventures',
      slug: 'beta-ventures',
    },
  );
  const betaDecision = makeTenantDecision(
    betaTenantUser.id,
    betaTenantUser.email,
    betaTenantUser.name,
    asTenantId(betaTenant.id),
  );
  const sylhetOffice = await ensureOffice(container, betaDecision, betaTenant.id, {
    name: 'Sylhet Branch',
    slug: 'sylhet-branch',
  });
  await ensureOfficeModules(container, acmeTenant.id, dhakaOffice.id);
  await ensureOfficeModules(container, acmeTenant.id, chattogramOffice.id);
  await ensureOfficeModules(container, betaTenant.id, sylhetOffice.id);

  // Layer 3: Tenant-Local Office Members (no universal user rows created!)
  const acmePortalRole = await ensureOfficePortalRole(container, acmeDecision, acmeTenant.id);
  const betaPortalRole = await ensureOfficePortalRole(container, betaDecision, betaTenant.id);
  const dhakaStaffRole = await ensureOfficeStaffRole(container, acmeTenant.id, dhakaOffice.id);

  const officeUsers = [
    {
      account: DEMO_ACCOUNTS.office,
      tenantId: acmeTenant.id,
      portalRoleId: acmePortalRole.id,
      officeId: dhakaOffice.id,
      officeRoleId: systemRoles.office_owner,
    },
    {
      account: DEMO_ACCOUNTS.officeMember,
      tenantId: acmeTenant.id,
      portalRoleId: acmePortalRole.id,
      officeId: dhakaOffice.id,
      officeRoleId: dhakaStaffRole.id,
    },
    {
      account: DEMO_ACCOUNTS.chattogramOffice,
      tenantId: acmeTenant.id,
      portalRoleId: acmePortalRole.id,
      officeId: chattogramOffice.id,
      officeRoleId: systemRoles.office_owner,
    },
    {
      account: DEMO_ACCOUNTS.betaOffice,
      tenantId: betaTenant.id,
      portalRoleId: betaPortalRole.id,
      officeId: sylhetOffice.id,
      officeRoleId: systemRoles.office_owner,
    },
  ] as const;

  for (const spec of officeUsers) {
    const membership = await ensureTenantLocalDemoMember(
      container,
      spec.tenantId,
      spec.account,
      spec.portalRoleId,
    );
    await ensureOfficeAssignment(container, {
      tenantId: spec.tenantId,
      officeId: spec.officeId,
      membershipId: membership.id,
      roleId: spec.officeRoleId,
    });
  }

  return {
    platformEmail: platformUser.email,
    platformAdminEmail: platformAdminUser.email,
    tenantEmail: tenantUser.email,
    tenantAdminEmail: DEMO_ACCOUNTS.tenantAdmin.email,
    betaTenantEmail: betaTenantUser.email,
    officeEmail: DEMO_ACCOUNTS.office.email,
    officeMemberEmail: DEMO_ACCOUNTS.officeMember.email,
    chattogramOfficeEmail: DEMO_ACCOUNTS.chattogramOffice.email,
    betaOfficeEmail: DEMO_ACCOUNTS.betaOffice.email,
    tenantId: acmeTenant.id,
    betaTenantId: betaTenant.id,
    dhakaOfficeId: dhakaOffice.id,
    chattogramOfficeId: chattogramOffice.id,
    sylhetOfficeId: sylhetOffice.id,
  };
}
