import { createHash, randomBytes } from 'node:crypto';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { PasswordHasherPort } from '../../authn/index.js';
import type { AuthzRepositoryPort, OfficeId, TenantId } from '../../authz/index.js';
import type { TenancyRepositoryPort } from '../domain/tenancy.js';
import { hasTenantLevelWorkspaceAccess } from './portal-redirect.js';

const MEMBER_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface AcceptInvitationResult {
  readonly invitationId: string;
  readonly tenantId: TenantId;
  readonly tenantName: string;
  readonly tenantSlug: string;
  readonly membershipId: string;
  readonly roleKey: string | null;
  readonly officeId: OfficeId | null;
  readonly officeAssignmentId: string | null;
  readonly accountType: 'universal' | 'tenant_local';
  readonly defaultRedirectPath: string;
}

export class AcceptTenantInvitationUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly authzRepo: AuthzRepositoryPort,
    private readonly passwordHasher: PasswordHasherPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  async execute(input: {
    readonly tenantSlug: string;
    readonly token: string;
    readonly name: string;
    readonly password: string;
  }): Promise<{
    readonly result: AcceptInvitationResult;
    readonly sessionToken: string;
    readonly expiresAt: Date;
  }> {
    const normalizedSlug = input.tenantSlug.trim().toLowerCase();
    const trimmedName = input.name.trim();
    const tokenHash = createHash('sha256').update(input.token.trim()).digest('hex');
    const passwordHash = await this.passwordHasher.hash(input.password);
    const rawSessionToken = randomBytes(32).toString('base64url');
    const sessionTokenHash = createHash('sha256').update(rawSessionToken).digest('hex');
    const expiresAt = new Date(Date.now() + MEMBER_SESSION_TTL_MS);

    const result = await this.unitOfWork.execute(async (tx) => {
      const tenant = await this.tenancyRepo.findTenantBySlug(normalizedSlug, tx);
      if (!tenant) {
        throw new NotFoundError('TENANT_NOT_FOUND', 'Workspace not found');
      }
      if (tenant.status !== 'active') {
        throw new ForbiddenError('TENANT_SUSPENDED', 'Target tenant is currently suspended');
      }

      const invitation = await this.tenancyRepo.findInvitationByTokenHash(tokenHash, tx);
      if (!invitation || invitation.tenantId !== tenant.id) {
        throw new NotFoundError('INVITATION_NOT_FOUND', 'Invitation token is invalid');
      }

      if (invitation.status !== 'pending') {
        throw new ConflictError(
          'INVITATION_UNAVAILABLE',
          `Invitation is already ${invitation.status}`,
        );
      }

      if (invitation.expiresAt.getTime() <= Date.now()) {
        throw new ConflictError('INVITATION_EXPIRED', 'Invitation has expired');
      }

      const role = invitation.roleId
        ? await this.authzRepo.findRoleById(invitation.roleId, tx)
        : null;
      if (invitation.roleId && !role) {
        throw new NotFoundError('ROLE_NOT_FOUND', 'Assigned role no longer exists');
      }
      if (role?.key === 'tenant_owner') {
        throw new ForbiddenError(
          'OWNER_INVITE_FORBIDDEN',
          'Owner role cannot be granted through tenant-local invitation',
        );
      }
      const officeRole = invitation.officeRoleId
        ? await this.authzRepo.findRoleById(invitation.officeRoleId, tx)
        : null;
      if (officeRole?.isSystem && officeRole.key === 'office_owner') {
        throw new ForbiddenError(
          'OWNER_ROLE_ASSIGNMENT_FORBIDDEN',
          'Office Owner role cannot be granted through invitation',
        );
      }

      const existingMembership = await this.tenancyRepo.findMembershipByTenantAndEmail(
        tenant.id,
        invitation.email,
        tx,
      );
      if (existingMembership) {
        throw new ConflictError(
          'MEMBER_ALREADY_EXISTS',
          'An account with this email already exists in this tenant',
        );
      }

      const now = new Date();
      const insertedMember = await this.tenancyRepo.insertMembership(
        {
          tenantId: tenant.id,
          userId: null,
          email: invitation.email,
          name: trimmedName,
          passwordHash,
          emailVerifiedAt: now,
          roleId: role?.id ?? null,
          status: 'active',
        },
        tx,
      );

      let officeAssignmentId: string | null = null;
      let assignedOfficeId: OfficeId | null = null;
      if (invitation.officeId) {
        const office = await this.tenancyRepo.findOfficeById(tenant.id, invitation.officeId, tx);
        if (office && office.status === 'active') {
          const assignment = await this.tenancyRepo.insertOfficeAssignment(
            {
              tenantId: tenant.id,
              officeId: office.id,
              membershipId: insertedMember.id,
              roleId: invitation.officeRoleId ?? null,
            },
            tx,
          );
          officeAssignmentId = assignment.id;
          assignedOfficeId = office.id;
        }
      }

      await this.tenancyRepo.markInvitationAccepted(
        {
          invitationId: invitation.id,
          acceptedByUserId: null,
          acceptedByMembershipId: insertedMember.id,
        },
        tx,
      );

      await this.tenancyRepo.insertMemberSession(
        {
          tenantId: tenant.id,
          membershipId: insertedMember.id,
          tokenHash: sessionTokenHash,
          expiresAt,
        },
        tx,
      );

      await this.auditLog.record(
        {
          actorUserId: null,
          tenantId: tenant.id,
          officeId: invitation.officeId,
          scopeType: 'tenant',
          action: 'invitation.accepted',
          targetType: 'tenant_invitation',
          targetId: invitation.id,
          metadata: {
            actorKind: 'tenant_member',
            actorMembershipId: insertedMember.id,
            actorEmail: insertedMember.email,
            actorName: insertedMember.name,
            membershipId: insertedMember.id,
            roleKey: role?.key ?? null,
            officeId: invitation.officeId,
            officeAssignmentId,
          },
        },
        tx,
      );

      const defaultRedirectPath =
        !hasTenantLevelWorkspaceAccess(role?.permissions ?? []) && assignedOfficeId
          ? `/t/${tenant.slug}/offices/${assignedOfficeId}`
          : `/t/${tenant.slug}/dashboard`;

      return {
        invitationId: invitation.id,
        tenantId: tenant.id,
        tenantName: tenant.name,
        tenantSlug: tenant.slug,
        membershipId: insertedMember.id,
        roleKey: role?.key ?? null,
        officeId: assignedOfficeId,
        officeAssignmentId,
        accountType: 'tenant_local' as const,
        defaultRedirectPath,
      };
    });

    return {
      result,
      sessionToken: rawSessionToken,
      expiresAt,
    };
  }
}
