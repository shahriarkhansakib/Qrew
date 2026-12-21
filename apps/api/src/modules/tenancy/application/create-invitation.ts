import { createHash, randomBytes } from 'node:crypto';
import type { AuditLogPort } from '../../../shared/audit.js';
import type { EmailOutboundPort } from '../../../shared/email-port.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type {
  AuthorizationDecision,
  AuthzRepositoryPort,
  OfficeId,
  RoleWithPermissionsRecord,
  TenantId,
  TenantScopeMembershipLookupPort,
} from '../../authz/index.js';
import type { TenancyRepositoryPort, TenantInvitationEntity } from '../domain/tenancy.js';
import {
  assertActorCanDelegateOfficeRole,
  assertActorCanDelegateTenantRole,
  resolveEligibleOfficeRole,
  resolveEligibleTenantRole,
} from './role-validation.js';

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface InvitationSummary {
  readonly id: string;
  readonly tenantId: TenantId;
  readonly email: string;
  readonly roleId: string | null;
  readonly roleKey: string;
  readonly roleName: string;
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
    readonly roleId: string;
    readonly officeId?: OfficeId;
    readonly officeRoleId?: string;
  }): Promise<InvitationSummary> {
    const tenantId = input.decision.scope.tenantId;
    const normalizedEmail = input.email.trim().toLowerCase();

    await this.authzRepo.ensureSystemRolesSeeded();
    const tenantRole = await resolveEligibleTenantRole({
      authzRepo: this.authzRepo,
      tenantId,
      roleId: input.roleId,
    });

    if (tenantRole.key === 'tenant_owner') {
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

      let officeRoleId = input.officeRoleId;
      if (!officeRoleId) {
        const systemRoles = await this.authzRepo.ensureSystemRolesSeeded();
        officeRoleId = systemRoles.office_member;
      }
      officeRole = await resolveEligibleOfficeRole({
        authzRepo: this.authzRepo,
        tenantId,
        officeId: input.officeId,
        roleId: officeRoleId,
      });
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
      await assertActorCanDelegateTenantRole({
        ...actor,
        targetRole: await resolveEligibleTenantRole({
          authzRepo: this.authzRepo,
          tenantId,
          roleId: tenantRole.id,
          tx,
        }),
      });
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
        tx,
      );
      if (pending && pending.expiresAt.getTime() > Date.now()) {
        throw new ConflictError(
          'INVITATION_ALREADY_PENDING',
          `A pending invitation already exists for ${normalizedEmail}`,
        );
      }

      if (pending && pending.expiresAt.getTime() <= Date.now()) {
        await this.tenancyRepo.markInvitationRevoked({ tenantId, invitationId: pending.id }, tx);
      }

      const created = await this.tenancyRepo.insertInvitation(
        {
          tenantId,
          email: normalizedEmail,
          roleId: tenantRole.id,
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
            roleKey: tenantRole.key,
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
    await this.emailPort.sendEmail({
      to: normalizedEmail,
      subject: `You're invited to join ${tenant.name} on Qrew`,
      text: `You have been invited to join ${tenant.name}${officeText} as ${tenantRole.name}. Create your workspace account using this link: ${acceptUrl}`,
      html: `<p>You have been invited to join <strong>${tenant.name}</strong>${officeText} as <strong>${tenantRole.name}</strong>.</p><p><a href="${acceptUrl}">Create Account &amp; Accept Invitation</a></p>`,
    });

    return {
      id: invitation.id,
      tenantId: invitation.tenantId,
      email: invitation.email,
      roleId: invitation.roleId,
      roleKey: tenantRole.key,
      roleName: tenantRole.name,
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
}
