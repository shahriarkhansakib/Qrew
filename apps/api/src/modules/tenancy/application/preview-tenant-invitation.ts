import { createHash } from 'node:crypto';
import { NotFoundError } from '../../../shared/errors.js';
import type { AuthzRepositoryPort, TenantId } from '../../authz/index.js';
import type { TenancyRepositoryPort, TenantInvitationEntity } from '../domain/tenancy.js';

export interface InvitationPreview {
  readonly tenantId: TenantId;
  readonly tenantName: string;
  readonly tenantSlug: string;
  readonly email: string;
  readonly roleName: string;
  readonly officeName: string | null;
  readonly status: TenantInvitationEntity['status'];
  readonly expiresAt: Date;
}

export class PreviewTenantInvitationUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly authzRepo: AuthzRepositoryPort,
  ) {}

  async execute(input: {
    readonly tenantSlug: string;
    readonly token: string;
  }): Promise<InvitationPreview> {
    const tenant = await this.tenancyRepo.findTenantBySlug(input.tenantSlug.trim().toLowerCase());
    if (tenant?.status !== 'active') {
      throw new NotFoundError('TENANT_NOT_FOUND', 'Workspace not found');
    }

    const tokenHash = createHash('sha256').update(input.token.trim()).digest('hex');
    const invitation = await this.tenancyRepo.findInvitationByTokenHash(tokenHash);
    if (!invitation || invitation.tenantId !== tenant.id) {
      throw new NotFoundError('INVITATION_NOT_FOUND', 'Invitation token is invalid');
    }

    const [role, officeRole, office] = await Promise.all([
      invitation.roleId ? this.authzRepo.findRoleById(invitation.roleId) : Promise.resolve(null),
      invitation.officeRoleId
        ? this.authzRepo.findRoleById(invitation.officeRoleId)
        : Promise.resolve(null),
      invitation.officeId
        ? this.tenancyRepo.findOfficeById(tenant.id, invitation.officeId)
        : Promise.resolve(null),
    ]);

    const status =
      invitation.status === 'pending' && invitation.expiresAt.getTime() <= Date.now()
        ? 'expired'
        : invitation.status;

    return {
      tenantId: tenant.id,
      tenantName: tenant.name,
      tenantSlug: tenant.slug,
      email: invitation.email,
      roleName: role?.name ?? officeRole?.name ?? 'Member',
      officeName: office?.name ?? null,
      status,
      expiresAt: invitation.expiresAt,
    };
  }
}
