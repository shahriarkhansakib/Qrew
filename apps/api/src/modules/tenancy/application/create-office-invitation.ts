import { createHash, randomBytes } from 'node:crypto';
import type { AuditLogPort } from '../../../shared/audit.js';
import { describeFailure } from '../../../shared/background-tasks.js';
import type { EmailOutboundPort } from '../../../shared/email-port.js';
import { AppError, ConflictError, ForbiddenError, NotFoundError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type {
  AuthorizationDecision,
  AuthzRepositoryPort,
  OfficeId,
  RoleWithPermissionsRecord,
  TenantId,
  TenantScopeMembershipLookupPort,
} from '../../authz/index.js';
import {
  invitationAlreadyPending,
  type TenancyRepositoryPort,
  type TenantInvitationEntity,
} from '../domain/tenancy.js';
import type { InvitationSummary } from './create-invitation.js';
import {
  assertActorCanDelegateOfficeRole,
  assertNotBuiltInOwnerRole,
  resolveEligibleOfficeRole,
} from './role-validation.js';

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export class CreateOfficeInvitationUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly authzRepo: AuthzRepositoryPort,
    private readonly membershipLookup: TenantScopeMembershipLookupPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
    private readonly emailPort: EmailOutboundPort,
    private readonly webPublicOrigin: string,
  ) {}

  async execute(input: {
    readonly decision: AuthorizationDecision<{
      readonly kind: 'office';
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
    }>;
    readonly email: string;
    readonly roleId?: string | null;
  }): Promise<InvitationSummary> {
    const { tenantId, officeId } = input.decision.scope;
    const normalizedEmail = input.email.trim().toLowerCase();

    await this.authzRepo.ensureSystemRolesSeeded();

    const tenant = await this.tenancyRepo.findTenantById(tenantId);
    if (tenant?.status !== 'active') {
      throw new NotFoundError('TENANT_NOT_FOUND', 'Active tenant not found');
    }

    const office = await this.tenancyRepo.findOfficeById(tenantId, officeId);
    if (office?.status !== 'active') {
      throw new NotFoundError('OFFICE_NOT_FOUND', 'Active office not found in this tenant');
    }

    let officeRole: RoleWithPermissionsRecord | null = null;
    if (input.roleId) {
      officeRole = await resolveEligibleOfficeRole({
        authzRepo: this.authzRepo,
        tenantId,
        officeId,
        roleId: input.roleId,
      });
      assertNotBuiltInOwnerRole(officeRole);
    }

    const existingMember = await this.tenancyRepo.findMembershipByTenantAndEmail(
      tenantId,
      normalizedEmail,
    );
    if (existingMember) {
      if (existingMember.status !== 'active') {
        throw new ForbiddenError(
          'TENANT_MEMBERSHIP_INACTIVE',
          'An inactive membership with this email exists in this tenant',
        );
      }
      const existingAssignment = await this.tenancyRepo.findOfficeAssignmentByOfficeAndMembership(
        tenantId,
        officeId,
        existingMember.id,
      );
      if (existingAssignment?.status === 'active') {
        throw new ConflictError(
          'OFFICE_MEMBER_ALREADY_EXISTS',
          'This person is already a member of the office',
        );
      }
    }

    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);

    const invitation = await this.unitOfWork.execute(async (tx) => {
      // Locked before any invitation row, in the same order as accepting one.
      await this.tenancyRepo.lockTenantForUpdate(tenantId, tx);
      if (officeRole) {
        await assertActorCanDelegateOfficeRole({
          authzRepo: this.authzRepo,
          membershipLookup: this.membershipLookup,
          actorUserId: input.decision.actorUserId,
          actorMembershipId: input.decision.actorMembershipId,
          actorRoleKey: input.decision.roleKey,
          tenantId,
          officeId,
          targetRole: await resolveEligibleOfficeRole({
            authzRepo: this.authzRepo,
            tenantId,
            officeId,
            roleId: officeRole.id,
            tx,
          }),
          tx,
        });
      }

      const memberInTx = await this.tenancyRepo.findMembershipByTenantAndEmail(
        tenantId,
        normalizedEmail,
        tx,
      );
      if (memberInTx) {
        if (memberInTx.status !== 'active') {
          throw new ForbiddenError(
            'TENANT_MEMBERSHIP_INACTIVE',
            'An inactive membership with this email exists in this tenant',
          );
        }
        const assignmentInTx = await this.tenancyRepo.findOfficeAssignmentByOfficeAndMembership(
          tenantId,
          officeId,
          memberInTx.id,
          tx,
        );
        if (assignmentInTx?.status === 'active') {
          throw new ConflictError(
            'OFFICE_MEMBER_ALREADY_EXISTS',
            'This person is already a member of the office',
          );
        }
      }

      const pending = await this.tenancyRepo.findPendingInvitationByEmail(
        tenantId,
        normalizedEmail,
        officeId,
        tx,
      );
      if (pending && pending.expiresAt.getTime() > Date.now()) {
        throw invitationAlreadyPending();
      }

      if (pending && pending.expiresAt.getTime() <= Date.now()) {
        await this.tenancyRepo.markInvitationRevoked(
          { tenantId, officeId, invitationId: pending.id },
          tx,
        );
      }

      const created = await this.tenancyRepo.insertInvitation(
        {
          tenantId,
          email: normalizedEmail,
          roleId: null,
          officeId,
          officeRoleId: officeRole?.id ?? null,
          tokenHash,
          invitedByUserId: input.decision.actorUserId,
          invitedByMembershipId: input.decision.actorMembershipId,
          expiresAt,
        },
        tx,
      );

      await this.auditLog.record(
        {
          actorUserId: input.decision.actorUserId,
          tenantId,
          officeId,
          scopeType: 'office',
          action: 'invitation.created',
          targetType: 'tenant_invitation',
          targetId: created.id,
          metadata: {
            actorKind: input.decision.actorKind,
            actorMembershipId: input.decision.actorMembershipId,
            actorEmail: input.decision.actorEmail,
            actorName: input.decision.actorName,
            email: normalizedEmail,
            officeId,
            officeRoleKey: officeRole?.key ?? null,
          },
        },
        tx,
      );

      return created;
    });

    const acceptUrl = `${this.webPublicOrigin}/t/${encodeURIComponent(tenant.slug)}/invitations/accept?token=${encodeURIComponent(rawToken)}`;
    const roleLabel = officeRole?.name ?? 'Member';
    try {
      await this.emailPort.sendEmail({
        to: normalizedEmail,
        subject: `You're invited to join ${office.name} at ${tenant.name} on Qrew`,
        text: `You have been invited to join the ${office.name} office at ${tenant.name} as ${roleLabel}. Accept your invitation using this link: ${acceptUrl}`,
        html: `<p>You have been invited to join the <strong>${office.name}</strong> office at <strong>${tenant.name}</strong> as <strong>${roleLabel}</strong>.</p><p><a href="${acceptUrl}">Accept Invitation</a></p>`,
      });
    } catch (error) {
      let failure = describeFailure(error);
      let nextStep = 'Please try again.';
      try {
        await this.withdraw(input.decision, invitation);
      } catch (withdrawError) {
        failure += `; not withdrawn: ${describeFailure(withdrawError)}`;
        nextStep = 'Revoke the pending invitation, then send it again.';
      }
      throw new AppError({
        code: 'INVITATION_EMAIL_FAILED',
        message: `The invitation email could not be sent. ${nextStep}`,
        statusCode: 502,
        exposeMessage: true,
        cause: new Error(failure),
      });
    }

    return {
      id: invitation.id,
      tenantId: invitation.tenantId,
      email: invitation.email,
      roleId: null,
      roleKey: null,
      roleName: null,
      officeId: invitation.officeId,
      officeName: office.name,
      officeRoleId: invitation.officeRoleId,
      officeRoleKey: officeRole?.key ?? null,
      status: invitation.status,
      expiresAt: invitation.expiresAt,
      acceptedAt: invitation.acceptedAt,
      revokedAt: invitation.revokedAt,
      createdAt: invitation.createdAt,
    };
  }

  /**
   * Takes back an invitation whose mail failed, so the inviter can send it again. It is kept as
   * revoked: a mail that arrives after a timeout must not open a second way in.
   */
  private async withdraw(
    decision: AuthorizationDecision<{
      readonly kind: 'office';
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
    }>,
    invitation: TenantInvitationEntity,
  ): Promise<void> {
    const { tenantId, officeId } = decision.scope;
    await this.unitOfWork.execute(async (tx) => {
      const revoked = await this.tenancyRepo.markInvitationRevoked(
        { tenantId, officeId, invitationId: invitation.id },
        tx,
      );
      if (!revoked) {
        return;
      }
      await this.auditLog.record(
        {
          actorUserId: decision.actorUserId,
          tenantId,
          officeId,
          scopeType: 'office',
          action: 'invitation.revoked',
          targetType: 'tenant_invitation',
          targetId: invitation.id,
          metadata: {
            actorKind: decision.actorKind,
            actorMembershipId: decision.actorMembershipId,
            actorEmail: decision.actorEmail,
            actorName: decision.actorName,
            email: invitation.email,
            reason: 'email_failed',
          },
        },
        tx,
      );
    });
  }
}
