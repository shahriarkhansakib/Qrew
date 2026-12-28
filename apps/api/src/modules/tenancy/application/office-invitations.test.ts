import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AuditLogPort } from '../../../shared/audit.js';
import type { EmailOutboundPort } from '../../../shared/email-port.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../../../shared/errors.js';
import type { TransactionContext, UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { PasswordHasherPort } from '../../authn/index.js';
import { asUserId } from '../../authn/index.js';
import {
  type AuthorizationDecision,
  type AuthzRepositoryPort,
  asOfficeId,
  asTenantId,
  type OfficeId,
  PERMISSIONS,
  type RoleWithPermissionsRecord,
  type TenantId,
  type TenantScopeMembershipLookupPort,
} from '../../authz/index.js';
import type {
  OfficeAssignmentRecord,
  TenancyRepositoryPort,
  TenantInvitationEntity,
  TenantMembershipRecord,
} from '../domain/tenancy.js';
import { AcceptTenantInvitationUseCase } from './accept-invitation.js';
import { CreateOfficeInvitationUseCase } from './create-office-invitation.js';
import { ListOfficeInvitationsUseCase } from './list-office-invitations.js';
import { PreviewTenantInvitationUseCase } from './preview-tenant-invitation.js';
import { RevokeOfficeInvitationUseCase } from './revoke-office-invitation.js';

const TENANT_ID = asTenantId('01900000-0000-7000-8000-000000000001');
const OFFICE_A = asOfficeId('01900000-0000-7000-8000-000000000011');
const OFFICE_B = asOfficeId('01900000-0000-7000-8000-000000000012');
const ACTOR_USER_ID = asUserId('01900000-0000-7000-8000-000000000099');
const ACTOR_MEM_ID = '01900000-0000-7000-8000-000000000098';

const OFFICE_OWNER_ROLE: RoleWithPermissionsRecord = {
  id: '01900000-0000-7000-8000-000000000101',
  tenantId: null,
  officeId: null,
  key: 'office_owner',
  name: 'Office Owner',
  scopeType: 'office',
  isSystem: true,
  permissions: [PERMISSIONS.OFFICE_MEMBER_ADD, PERMISSIONS.OFFICE_MEMBER_READ],
  createdAt: new Date(),
};

const OFFICE_A_STAFF_ROLE: RoleWithPermissionsRecord = {
  id: '01900000-0000-7000-8000-000000000102',
  tenantId: TENANT_ID,
  officeId: OFFICE_A,
  key: 'office_a_staff',
  name: 'Office A Staff',
  scopeType: 'office',
  isSystem: false,
  permissions: [PERMISSIONS.OFFICE_MEMBER_READ],
  createdAt: new Date(),
};

const OFFICE_A_ADMIN_ROLE: RoleWithPermissionsRecord = {
  id: '01900000-0000-7000-8000-000000000103',
  tenantId: TENANT_ID,
  officeId: OFFICE_A,
  key: 'office_a_admin',
  name: 'Office A Admin',
  scopeType: 'office',
  isSystem: false,
  permissions: [
    PERMISSIONS.OFFICE_MEMBER_READ,
    PERMISSIONS.OFFICE_MEMBER_ADD,
    PERMISSIONS.OFFICE_ROLE_CREATE,
  ],
  createdAt: new Date(),
};

const OFFICE_B_STAFF_ROLE: RoleWithPermissionsRecord = {
  id: '01900000-0000-7000-8000-000000000104',
  tenantId: TENANT_ID,
  officeId: OFFICE_B,
  key: 'office_b_staff',
  name: 'Office B Staff',
  scopeType: 'office',
  isSystem: false,
  permissions: [PERMISSIONS.OFFICE_MEMBER_READ],
  createdAt: new Date(),
};

const TENANT_CUSTOM_ROLE: RoleWithPermissionsRecord = {
  id: '01900000-0000-7000-8000-000000000105',
  tenantId: TENANT_ID,
  officeId: null,
  key: 'tenant_viewer',
  name: 'Tenant Viewer',
  scopeType: 'tenant',
  isSystem: false,
  permissions: [PERMISSIONS.OFFICE_READ],
  createdAt: new Date(),
};

const existingMember: TenantMembershipRecord = {
  id: 'mem-existing',
  tenantId: TENANT_ID,
  userId: null,
  email: 'existing@alpha.test',
  name: 'Existing Member',
  passwordHash: 'original-hash',
  emailVerifiedAt: new Date(),
  roleId: TENANT_CUSTOM_ROLE.id,
  status: 'active',
  createdAt: new Date(),
};

const TENANT_INVITATION_TOKEN = 'tenant-invitation-token';

/** Sent by the tenant: a tenant role, and an office on top. */
const tenantInvitation: TenantInvitationEntity = {
  id: 'inv-tenant',
  tenantId: TENANT_ID,
  email: existingMember.email,
  roleId: TENANT_CUSTOM_ROLE.id,
  officeId: OFFICE_A,
  officeRoleId: null,
  tokenHash: createHash('sha256').update(TENANT_INVITATION_TOKEN).digest('hex'),
  status: 'pending',
  invitedByUserId: ACTOR_USER_ID,
  invitedByMembershipId: ACTOR_MEM_ID,
  acceptedByUserId: null,
  acceptedByMembershipId: null,
  expiresAt: new Date(Date.now() + 60_000),
  acceptedAt: null,
  revokedAt: null,
  createdAt: new Date(),
};

function makeDecision(
  officeId: OfficeId,
  roleKey = 'office_owner',
): AuthorizationDecision<{
  readonly kind: 'office';
  readonly tenantId: TenantId;
  readonly officeId: OfficeId;
}> {
  return {
    actorKind: 'universal_user',
    actorUserId: ACTOR_USER_ID,
    actorMembershipId: ACTOR_MEM_ID,
    actorEmail: 'owner@alpha.test',
    actorName: 'Owner',
    scope: { kind: 'office', tenantId: TENANT_ID, officeId },
    roleKey,
    verifiedPermission: PERMISSIONS.OFFICE_MEMBER_ADD,
    membershipId: ACTOR_MEM_ID,
  };
}

function makeHarness() {
  const invitations: TenantInvitationEntity[] = [];
  const memberships: TenantMembershipRecord[] = [];
  const assignments: OfficeAssignmentRecord[] = [];
  const sessions: Array<{ membershipId: string }> = [];
  const audits: Array<{ action: string; scopeType: string; officeId: OfficeId | null }> = [];
  const emails: Array<{ to: string; text: string }> = [];
  const calls: string[] = [];

  const roles = new Map<string, RoleWithPermissionsRecord>(
    [
      OFFICE_OWNER_ROLE,
      OFFICE_A_STAFF_ROLE,
      OFFICE_A_ADMIN_ROLE,
      OFFICE_B_STAFF_ROLE,
      TENANT_CUSTOM_ROLE,
    ].map((r) => [r.id, r]),
  );

  let seq = 1;
  const nextId = () => `01900000-0000-7000-8000-${String(seq++).padStart(12, '0')}`;

  const tenancyRepo = {
    findTenantById: vi.fn(async (id: TenantId) =>
      id === TENANT_ID
        ? {
            id: TENANT_ID,
            name: 'Alpha',
            slug: 'alpha',
            status: 'active' as const,
            createdAt: new Date(),
          }
        : null,
    ),
    findTenantBySlug: vi.fn(async (slug: string) =>
      slug === 'alpha'
        ? {
            id: TENANT_ID,
            name: 'Alpha',
            slug: 'alpha',
            status: 'active' as const,
            createdAt: new Date(),
          }
        : null,
    ),
    lockTenantForUpdate: vi.fn(async (id: TenantId) => {
      calls.push('lock tenant');
      return { id, name: 'Alpha', slug: 'alpha', status: 'active' as const, createdAt: new Date() };
    }),
    findOfficeById: vi.fn(async (tenantId: TenantId, officeId: OfficeId) => {
      if (tenantId !== TENANT_ID) return null;
      if (officeId === OFFICE_A) {
        return {
          id: OFFICE_A,
          tenantId,
          name: 'Office A',
          slug: 'office-a',
          status: 'active' as const,
          createdAt: new Date(),
        };
      }
      if (officeId === OFFICE_B) {
        return {
          id: OFFICE_B,
          tenantId,
          name: 'Office B',
          slug: 'office-b',
          status: 'active' as const,
          createdAt: new Date(),
        };
      }
      return null;
    }),
    findMembershipByTenantAndEmail: vi.fn(
      async (tenantId: TenantId, email: string) =>
        memberships.find((m) => m.tenantId === tenantId && m.email === email) ?? null,
    ),
    insertMembership: vi.fn(
      async (input: Parameters<TenancyRepositoryPort['insertMembership']>[0]) => {
        const record: TenantMembershipRecord = {
          id: nextId(),
          tenantId: input.tenantId,
          userId: input.userId,
          email: input.email,
          name: input.name,
          passwordHash: input.passwordHash ?? null,
          emailVerifiedAt: input.emailVerifiedAt ?? null,
          roleId: input.roleId,
          status: input.status ?? 'active',
          createdAt: new Date(),
        };
        memberships.push(record);
        return record;
      },
    ),
    findOfficeAssignmentByOfficeAndMembership: vi.fn(
      async (tenantId: TenantId, officeId: OfficeId, membershipId: string) =>
        assignments.find(
          (a) =>
            a.tenantId === tenantId && a.officeId === officeId && a.membershipId === membershipId,
        ) ?? null,
    ),
    listAdditionalRolesForOfficeAssignments: vi.fn(async () => new Map()),
    detachOfficeAssignmentCustomRole: vi.fn(async () => false),
    insertOfficeAssignment: vi.fn(
      async (input: Parameters<TenancyRepositoryPort['insertOfficeAssignment']>[0]) => {
        const existingIdx = assignments.findIndex(
          (a) =>
            a.tenantId === input.tenantId &&
            a.officeId === input.officeId &&
            a.membershipId === input.membershipId,
        );
        const rec: OfficeAssignmentRecord = {
          id: existingIdx >= 0 ? assignments[existingIdx]!.id : nextId(),
          tenantId: input.tenantId,
          officeId: input.officeId,
          membershipId: input.membershipId,
          roleId: input.roleId,
          status: 'active',
          isOwner: false,
          createdAt: new Date(),
        };
        if (existingIdx >= 0) assignments[existingIdx] = rec;
        else assignments.push(rec);
        return rec;
      },
    ),
    findPendingInvitationByEmail: vi.fn(
      async (tenantId: TenantId, email: string, officeId?: OfficeId | null) =>
        invitations.find(
          (inv) =>
            inv.tenantId === tenantId &&
            inv.email === email &&
            inv.status === 'pending' &&
            (officeId == null ? inv.officeId === null : inv.officeId === officeId),
        ) ?? null,
    ),
    findInvitationByTokenHash: vi.fn(async (tokenHash: string) => {
      calls.push('read invitation');
      return invitations.find((i) => i.tokenHash === tokenHash) ?? null;
    }),
    findInvitationById: vi.fn(
      async (tenantId: TenantId, id: string) =>
        invitations.find((i) => i.tenantId === tenantId && i.id === id) ?? null,
    ),
    listInvitationsByOffice: vi.fn(async (tenantId: TenantId, officeId: OfficeId) =>
      invitations.filter(
        (i) => i.tenantId === tenantId && i.officeId === officeId && i.roleId === null,
      ),
    ),
    insertInvitation: vi.fn(
      async (input: Parameters<TenancyRepositoryPort['insertInvitation']>[0]) => {
        const rec: TenantInvitationEntity = {
          id: nextId(),
          tenantId: input.tenantId,
          email: input.email,
          roleId: input.roleId,
          officeId: input.officeId,
          officeRoleId: input.officeRoleId,
          tokenHash: input.tokenHash,
          status: 'pending',
          invitedByUserId: input.invitedByUserId,
          invitedByMembershipId: input.invitedByMembershipId,
          acceptedByUserId: null,
          acceptedByMembershipId: null,
          expiresAt: input.expiresAt,
          acceptedAt: null,
          revokedAt: null,
          createdAt: new Date(),
        };
        invitations.push(rec);
        return rec;
      },
    ),
    markInvitationAccepted: vi.fn(
      async (input: Parameters<TenancyRepositoryPort['markInvitationAccepted']>[0]) => {
        const idx = invitations.findIndex((i) => i.id === input.invitationId);
        const updated: TenantInvitationEntity = {
          ...invitations[idx]!,
          status: 'accepted',
          acceptedByUserId: input.acceptedByUserId,
          acceptedByMembershipId: input.acceptedByMembershipId,
          acceptedAt: new Date(),
        };
        invitations[idx] = updated;
        return updated;
      },
    ),
    markInvitationRevoked: vi.fn(
      async (input: Parameters<TenancyRepositoryPort['markInvitationRevoked']>[0]) => {
        const idx = invitations.findIndex(
          (i) =>
            i.tenantId === input.tenantId &&
            i.id === input.invitationId &&
            i.status === 'pending' &&
            (!input.officeId || i.officeId === input.officeId),
        );
        if (idx < 0) return null;
        const updated: TenantInvitationEntity = {
          ...invitations[idx]!,
          status: 'revoked',
          revokedAt: new Date(),
        };
        invitations[idx] = updated;
        return updated;
      },
    ),
    insertMemberSession: vi.fn(async (input: { membershipId: string }) => {
      sessions.push({ membershipId: input.membershipId });
      return {
        id: nextId(),
        ...input,
        tenantId: TENANT_ID,
        tokenHash: 'h',
        expiresAt: new Date(),
        createdAt: new Date(),
      };
    }),
  } as unknown as TenancyRepositoryPort;

  const authzRepo = {
    ensureSystemRolesSeeded: vi.fn(async () => ({
      tenant_owner: 'to',
      office_owner: OFFICE_OWNER_ROLE.id,
    })),
    findRoleById: vi.fn(async (id: string) => roles.get(id) ?? null),
    listRolesForTenant: vi.fn(async () => [...roles.values()]),
    findRolesWithPermissionsByIds: vi.fn(async (ids: readonly string[]) => {
      const m = new Map<string, RoleWithPermissionsRecord>();
      for (const id of ids) {
        const r = roles.get(id);
        if (r) m.set(id, r);
      }
      return m;
    }),
  } as unknown as AuthzRepositoryPort;

  const membershipLookup = {
    findActiveOfficeAccessByMembership: vi.fn(async () => ({
      membershipId: ACTOR_MEM_ID,
      officeRoleId: OFFICE_A_STAFF_ROLE.id,
      officeAdditionalRoleIds: [],
    })),
  } as unknown as TenantScopeMembershipLookupPort;

  const unitOfWork: UnitOfWorkPort = {
    execute: async <T>(fn: (tx: TransactionContext) => Promise<T>) => fn({} as TransactionContext),
    executeWithAdvisoryLock: async <T>(
      _lockKey: number,
      fn: (tx: TransactionContext) => Promise<T>,
    ) => fn({} as TransactionContext),
  };

  const auditLog = {
    record: vi.fn(
      async (entry: { action: string; scopeType: string; officeId?: OfficeId | null }) => {
        audits.push({
          action: entry.action,
          scopeType: entry.scopeType,
          officeId: entry.officeId ?? null,
        });
      },
    ),
  } as unknown as AuditLogPort;

  const emailPort: EmailOutboundPort = {
    sendEmail: vi.fn(async (msg) => {
      emails.push({ to: msg.to, text: msg.text });
    }),
  };

  const passwordHasher: PasswordHasherPort = {
    hash: vi.fn(async (pw: string) => `hashed:${pw}`),
    verify: vi.fn(async () => true),
    verifyOrDummy: vi.fn(async () => true),
  };

  const createUseCase = new CreateOfficeInvitationUseCase(
    tenancyRepo,
    authzRepo,
    membershipLookup,
    unitOfWork,
    auditLog,
    emailPort,
    'http://localhost:3000',
  );
  const listUseCase = new ListOfficeInvitationsUseCase(tenancyRepo, authzRepo);
  const revokeUseCase = new RevokeOfficeInvitationUseCase(tenancyRepo, unitOfWork, auditLog);
  const previewUseCase = new PreviewTenantInvitationUseCase(tenancyRepo, authzRepo);
  const acceptUseCase = new AcceptTenantInvitationUseCase(
    tenancyRepo,
    authzRepo,
    passwordHasher,
    unitOfWork,
    auditLog,
  );

  return {
    invitations,
    memberships,
    assignments,
    sessions,
    audits,
    emails,
    calls,
    emailPort,
    createUseCase,
    listUseCase,
    revokeUseCase,
    previewUseCase,
    acceptUseCase,
  };
}

function tokenFromEmail(text: string): string {
  const match = text.match(/token=([^\s&]+)/);
  return decodeURIComponent(match![1]!);
}

describe('Office invitations unit tests', () => {
  describe('happy paths', () => {
    it('creates, previews, and accepts an office invitation for a new user with no tenant role', async () => {
      const h = makeHarness();
      const created = await h.createUseCase.execute({
        decision: makeDecision(OFFICE_A),
        email: 'NewUser@Alpha.test',
        roleId: OFFICE_A_STAFF_ROLE.id,
      });

      expect(created.email).toBe('newuser@alpha.test');
      expect(created.roleId).toBeNull();
      expect(created.officeId).toBe(OFFICE_A);
      expect(created.officeRoleId).toBe(OFFICE_A_STAFF_ROLE.id);
      expect(created.officeRoleKey).toBe('office_a_staff');

      const token = tokenFromEmail(h.emails[0]!.text);
      const preview = await h.previewUseCase.execute({ tenantSlug: 'alpha', token });
      expect(preview.roleName).toBe('Office A Staff');
      expect(preview.officeName).toBe('Office A');

      const accepted = await h.acceptUseCase.execute({
        tenantSlug: 'alpha',
        token,
        name: 'New User',
        password: 'StrongPassword#2026!',
      });

      expect(accepted.sessionToken).toBeTruthy();
      expect(accepted.result.roleKey).toBeNull();
      expect(accepted.result.officeId).toBe(OFFICE_A);
      expect(accepted.result.defaultRedirectPath).toBe(`/t/alpha/offices/${OFFICE_A}`);
      expect(h.memberships[0]!.roleId).toBeNull();
      expect(h.assignments[0]!.roleId).toBe(OFFICE_A_STAFF_ROLE.id);
    });

    it('lists and revokes only invitations belonging to that office', async () => {
      const h = makeHarness();
      const invA = await h.createUseCase.execute({
        decision: makeDecision(OFFICE_A),
        email: 'a@alpha.test',
      });
      await h.createUseCase.execute({
        decision: makeDecision(OFFICE_B),
        email: 'b@alpha.test',
      });

      const listA = await h.listUseCase.execute(makeDecision(OFFICE_A));
      expect(listA).toHaveLength(1);
      expect(listA[0]!.id).toBe(invA.id);

      const revoked = await h.revokeUseCase.execute({
        decision: makeDecision(OFFICE_A),
        invitationId: invA.id,
      });
      expect(revoked.status).toBe('revoked');
    });
  });

  describe('edge cases', () => {
    it('reuses an existing active tenant membership without altering its tenant role or credentials', async () => {
      const h = makeHarness();
      h.memberships.push(existingMember);

      await h.createUseCase.execute({
        decision: makeDecision(OFFICE_A),
        email: 'existing@alpha.test',
        roleId: OFFICE_A_STAFF_ROLE.id,
      });
      const token = tokenFromEmail(h.emails[0]!.text);

      const accepted = await h.acceptUseCase.execute({
        tenantSlug: 'alpha',
        token,
      });

      expect(accepted.sessionToken).toBeNull();
      expect(accepted.result.membershipId).toBe('mem-existing');
      expect(accepted.result.roleKey).toBe('tenant_viewer');
      expect(h.memberships[0]!.roleId).toBe(TENANT_CUSTOM_ROLE.id);
      expect(h.memberships[0]!.passwordHash).toBe('original-hash');
      expect(h.sessions).toHaveLength(0);
    });

    it('locks the tenant before it reads the invitation, so it waits for an ownership change', async () => {
      const h = makeHarness();
      await h.createUseCase.execute({ decision: makeDecision(OFFICE_A), email: 'new@alpha.test' });
      h.calls.length = 0;

      await h.acceptUseCase.execute({
        tenantSlug: 'alpha',
        token: tokenFromEmail(h.emails[0]!.text),
        name: 'New Person',
        password: 'StrongPassword#2026!',
      });

      expect(h.calls).toEqual(['lock tenant', 'read invitation']);
    });

    it('withdraws the pending invitation when sending email fails', async () => {
      const h = makeHarness();
      vi.mocked(h.emailPort.sendEmail).mockRejectedValueOnce(new Error('SMTP down'));

      await expect(
        h.createUseCase.execute({
          decision: makeDecision(OFFICE_A),
          email: 'retry@alpha.test',
        }),
      ).rejects.toMatchObject({ code: 'INVITATION_EMAIL_FAILED', statusCode: 502 });

      expect(h.invitations[0]!.status).toBe('revoked');
      expect(
        h.audits.some((a) => a.action === 'invitation.revoked' && a.scopeType === 'office'),
      ).toBe(true);
    });
  });

  describe('error cases', () => {
    it('refuses inviting as office_owner or with a role from another office', async () => {
      const h = makeHarness();
      await expect(
        h.createUseCase.execute({
          decision: makeDecision(OFFICE_A),
          email: 'x@alpha.test',
          roleId: OFFICE_OWNER_ROLE.id,
        }),
      ).rejects.toBeInstanceOf(ForbiddenError);

      await expect(
        h.createUseCase.execute({
          decision: makeDecision(OFFICE_A),
          email: 'x@alpha.test',
          roleId: OFFICE_B_STAFF_ROLE.id,
        }),
      ).rejects.toMatchObject({ code: 'CROSS_OFFICE_ROLE_DENIED' });
    });

    it('refuses inviting with a role above the inviter permissions', async () => {
      const h = makeHarness();
      await expect(
        h.createUseCase.execute({
          decision: makeDecision(OFFICE_A, 'office_a_staff'),
          email: 'x@alpha.test',
          roleId: OFFICE_A_ADMIN_ROLE.id,
        }),
      ).rejects.toMatchObject({ code: 'DELEGATION_LIMIT_EXCEEDED' });
    });

    it('refuses revoking another office invitation and refuses accepting without name/password for new user', async () => {
      const h = makeHarness();
      const invB = await h.createUseCase.execute({
        decision: makeDecision(OFFICE_B),
        email: 'b@alpha.test',
      });

      await expect(
        h.revokeUseCase.execute({
          decision: makeDecision(OFFICE_A),
          invitationId: invB.id,
        }),
      ).rejects.toBeInstanceOf(NotFoundError);

      const token = tokenFromEmail(h.emails[0]!.text);
      await expect(
        h.acceptUseCase.execute({
          tenantSlug: 'alpha',
          token,
        }),
      ).rejects.toBeInstanceOf(ValidationError);
    });

    it('refuses a tenant invitation that names the office: no revoke, and no accept by an existing member', async () => {
      const h = makeHarness();
      h.memberships.push(existingMember);
      h.invitations.push(tenantInvitation);

      await expect(
        h.revokeUseCase.execute({
          decision: makeDecision(OFFICE_A),
          invitationId: tenantInvitation.id,
        }),
      ).rejects.toMatchObject({ code: 'INVITATION_NOT_FOUND', statusCode: 404 });
      await expect(
        h.acceptUseCase.execute({ tenantSlug: 'alpha', token: TENANT_INVITATION_TOKEN }),
      ).rejects.toMatchObject({ code: 'MEMBER_ALREADY_EXISTS', statusCode: 409 });

      expect(h.invitations[0]!.status).toBe('pending');
      expect(h.assignments).toHaveLength(0);
    });

    it('refuses expired or already accepted invitations', async () => {
      const h = makeHarness();
      h.invitations.push({
        id: 'inv-expired',
        tenantId: TENANT_ID,
        email: 'exp@alpha.test',
        roleId: null,
        officeId: OFFICE_A,
        officeRoleId: null,
        tokenHash: createHash('sha256').update('expired-token-123456').digest('hex'),
        status: 'pending',
        invitedByUserId: ACTOR_USER_ID,
        invitedByMembershipId: ACTOR_MEM_ID,
        acceptedByUserId: null,
        acceptedByMembershipId: null,
        expiresAt: new Date(Date.now() - 1000),
        acceptedAt: null,
        revokedAt: null,
        createdAt: new Date(),
      });

      await expect(
        h.acceptUseCase.execute({
          tenantSlug: 'alpha',
          token: 'expired-token-123456',
          name: 'Exp User',
          password: 'StrongPassword#2026!',
        }),
      ).rejects.toBeInstanceOf(ConflictError);
    });
  });
});
