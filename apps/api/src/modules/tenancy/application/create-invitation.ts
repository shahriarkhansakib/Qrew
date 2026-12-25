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
import {
  assertActorCanDelegateOfficeRole,
  assertActorCanDelegateTenantRole,
  assertNotBuiltInOwnerRole,
  resolveEligibleOfficeRole,
  resolveEligibleTenantRole,
} from './role-validation.js';

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface InvitationSummary {
  readonly id: string;
  readonly tenantId: TenantId;
  readonly email: string;
  readonly roleId: string | null;
  readonly roleKey: string | null;
  readonly roleName: string | null;
  readonly officeId: OfficeId | null;
  readonly officeName: string | null;
  readonly officeRoleId: string | null;
  readonly officeRoleKey: string | null;
  readonly status: TenantInvitationEntity['status'];
  readonly expiresAt: Date;
  readonly acceptedAt: Date | null;
  readonly revokedAt: Date | null;
  readonly createdAt: Date;
}

export class CreateInvitationUseCase {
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
      readonly kind: 'tenant';
      readonly tenantId: TenantId;
    }>;
    readonly email: string;
    readonly roleId?: string | null;
    readonly officeId?: OfficeId;
    readonly officeRoleId?: string | null;
  }): Promise<InvitationSummary> {
    const tenantId = input.decision.scope.tenantId;
    const normalizedEmail = input.email.trim().toLowerCase();

    await this.authzRepo.ensureSystemRolesSeeded();
    const tenantRole = input.roleId
      ? await resolveEligibleTenantRole({
          authzRepo: this.authzRepo,
          tenantId,
          roleId: input.roleId,
        })
      : null;

    if (tenantRole?.key === 'tenant_owner') {
      throw new ForbiddenError(
        'OWNER_INVITE_FORBIDDEN',
        'Cannot invite directly as Tenant Owner; invite as a member first and promote or transfer ownership',
      );
    }

    const tenant = await this.tenancyRepo.findTenantById(tenantId);
    if (tenant?.status !== 'active') {
      throw new NotFoundError('TENANT_NOT_FOUND', 'Active tenant not found');
    }

    let officeName: string | null = null;
    let officeRole: RoleWithPermissionsRecord | null = null;

    if (input.officeId) {
      const office = await this.tenancyRepo.findOfficeById(tenantId, input.officeId);
      if (office?.status !== 'active') {
        throw new NotFoundError('OFFICE_NOT_FOUND', 'Active office not found in this tenant');
      }
      officeName = office.name;

      if (input.officeRoleId) {
        officeRole = await resolveEligibleOfficeRole({
          authzRepo: this.authzRepo,
          tenantId,
          officeId: input.officeId,
          roleId: input.officeRoleId,
        });
        assertNotBuiltInOwnerRole(officeRole);
      }
    }

    const existingMember = await this.tenancyRepo.findMembershipByTenantAndEmail(
      tenantId,
      normalizedEmail,
    );
    if (existingMember) {
      throw new ConflictError(
        'MEMBER_ALREADY_EXISTS',
        'An account with this email already exists in this tenant. Reactivate or permanently delete the existing member before sending a new invitation.',
      );
    }

    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);

    const invitation = await this.unitOfWork.execute(async (tx) => {
      const actor = {
        authzRepo: this.authzRepo,
        membershipLookup: this.membershipLookup,
        actorUserId: input.decision.actorUserId,
        actorMembershipId: input.decision.actorMembershipId,
        actorRoleKey: input.decision.roleKey,
        tenantId,
        tx,
      };
      // Re-read the roles inside the transaction so the check sees their current permissions.
      if (tenantRole) {
        await assertActorCanDelegateTenantRole({
          ...actor,
          targetRole: await resolveEligibleTenantRole({
            authzRepo: this.authzRepo,
            tenantId,
            roleId: tenantRole.id,
            tx,
          }),
        });
      }
      if (input.officeId && officeRole) {
        await assertActorCanDelegateOfficeRole({
          ...actor,
          officeId: input.officeId,
          targetRole: await resolveEligibleOfficeRole({
            authzRepo: this.authzRepo,
            tenantId,
            officeId: input.officeId,
            roleId: officeRole.id,
            tx,
          }),
        });
      }

      const memberInTx = await this.tenancyRepo.findMembershipByTenantAndEmail(
        tenantId,
        normalizedEmail,
        tx,
      );
      if (memberInTx) {
        throw new ConflictError(
          'MEMBER_ALREADY_EXISTS',
          'An account with this email already exists in this tenant. Reactivate or permanently delete the existing member before sending a new invitation.',
        );
      }

      const pending = await this.tenancyRepo.findPendingInvitationByEmail(
        tenantId,
        normalizedEmail,
        tenantRole ? null : (input.officeId ?? null),
        tx,
      );
      if (pending && pending.expiresAt.getTime() > Date.now()) {
        throw invitationAlreadyPending();
      }

      if (pending && pending.expiresAt.getTime() <= Date.now()) {
        await this.tenancyRepo.markInvitationRevoked({ tenantId, invitationId: pending.id }, tx);
      }

      const created = await this.tenancyRepo.insertInvitation(
        {
          tenantId,
          email: normalizedEmail,
          roleId: tenantRole?.id ?? null,
          officeId: input.officeId ?? null,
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
          officeId: input.officeId ?? null,
          scopeType: 'tenant',
          action: 'invitation.created',
          targetType: 'tenant_invitation',
          targetId: created.id,
          metadata: {
            actorKind: input.decision.actorKind,
            actorMembershipId: input.decision.actorMembershipId,
            actorEmail: input.decision.actorEmail,
            actorName: input.decision.actorName,
            email: normalizedEmail,
            roleKey: tenantRole?.key ?? null,
            officeId: input.officeId ?? null,
            officeRoleKey: officeRole?.key ?? null,
          },
        },
        tx,
      );

      return created;
    });

    const acceptUrl = `${this.webPublicOrigin}/t/${encodeURIComponent(tenant.slug)}/invitations/accept?token=${encodeURIComponent(rawToken)}`;
    const officeText = officeName ? ` and the ${officeName} office` : '';
    const roleLabel = tenantRole?.name ?? officeRole?.name ?? 'Member';
    try {
      await this.emailPort.sendEmail({
        to: normalizedEmail,
        subject: `You're invited to join ${tenant.name} on Qrew`,
        text: `You have been invited to join ${tenant.name}${officeText} as ${roleLabel}. Create your workspace account using this link: ${acceptUrl}`,
        html: `<p>You have been invited to join <strong>${tenant.name}</strong>${officeText} as <strong>${roleLabel}</strong>.</p><p><a href="${acceptUrl}">Create Account &amp; Accept Invitation</a></p>`,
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
      roleId: invitation.roleId,
      roleKey: tenantRole?.key ?? null,
      roleName: tenantRole?.name ?? null,
      officeId: invitation.officeId,
      officeName,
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
    decision: AuthorizationDecision<{ readonly kind: 'tenant'; readonly tenantId: TenantId }>,
    invitation: TenantInvitationEntity,
  ): Promise<void> {
    const { tenantId } = invitation;
    await this.unitOfWork.execute(async (tx) => {
      const revoked = await this.tenancyRepo.markInvitationRevoked(
        { tenantId, invitationId: invitation.id },
        tx,
      );
      if (!revoked) {
        return;
      }
      await this.auditLog.record(
        {
          actorUserId: decision.actorUserId,
          tenantId,
          officeId: invitation.officeId,
          scopeType: 'tenant',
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
