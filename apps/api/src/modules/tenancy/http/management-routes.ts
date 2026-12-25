import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  ApiErrorSchema,
  AssignCustomRoleRequestSchema,
  AssignOfficeMemberRequestSchema,
  AttachedRoleDtoSchema,
  CreateInvitationRequestSchema,
  CreateOfficeInvitationRequestSchema,
  OfficeAssignmentDtoSchema,
  TenantInvitationDtoSchema,
  TenantMemberDtoSchema,
  TransferTenantOwnershipRequestSchema,
  TransferTenantOwnershipResponseDtoSchema,
  UpdateMemberRoleRequestSchema,
  UpdateMemberStatusRequestSchema,
  UpdateOfficeAssignmentRequestSchema,
  UuidV7Schema,
} from '@qrew/contracts';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import {
  type ActorSessionResolverPort,
  type AuthorizationDecision,
  type AuthorizationEnginePort,
  type AuthzEnvVariables,
  asOfficeId,
  asTenantId,
  createAuthorizeActorMiddleware,
  type OfficeId,
  PERMISSIONS,
  type TenantId,
} from '../../authz/index.js';
import type { AssignOfficeMemberUseCase } from '../application/assign-office-member.js';
import type {
  CreateInvitationUseCase,
  InvitationSummary,
} from '../application/create-invitation.js';
import type { CreateOfficeInvitationUseCase } from '../application/create-office-invitation.js';
import type { DeleteMemberPermanentlyUseCase } from '../application/delete-member-permanently.js';
import type { ListInvitationsUseCase } from '../application/list-invitations.js';
import type { ListOfficeInvitationsUseCase } from '../application/list-office-invitations.js';
import type { ListOfficeMembersUseCase } from '../application/list-office-members.js';
import type {
  ListTenantMembersUseCase,
  OfficeAssignmentSummary,
} from '../application/list-tenant-members.js';
import type {
  AttachMemberCustomRoleUseCase,
  AttachOfficeMemberCustomRoleUseCase,
  DetachMemberCustomRoleUseCase,
  DetachOfficeMemberCustomRoleUseCase,
} from '../application/manage-member-custom-roles.js';
import type { RevokeInvitationUseCase } from '../application/revoke-invitation.js';
import type { RevokeOfficeInvitationUseCase } from '../application/revoke-office-invitation.js';
import type { TransferTenantOwnershipUseCase } from '../application/transfer-tenant-ownership.js';
import type { UpdateMemberRoleUseCase } from '../application/update-member-role.js';
import type { UpdateMemberStatusUseCase } from '../application/update-member-status.js';
import type { UpdateOfficeAssignmentUseCase } from '../application/update-office-assignment.js';

const TenantParamsSchema = z.object({ tenantId: UuidV7Schema });
const InvitationParamsSchema = z.object({ tenantId: UuidV7Schema, invitationId: UuidV7Schema });
const MembershipParamsSchema = z.object({ tenantId: UuidV7Schema, membershipId: UuidV7Schema });
const MembershipCustomRoleParamsSchema = z.object({
  tenantId: UuidV7Schema,
  membershipId: UuidV7Schema,
  roleId: UuidV7Schema,
});
const OfficeParamsSchema = z.object({ tenantId: UuidV7Schema, officeId: UuidV7Schema });
const OfficeInvitationParamsSchema = z.object({
  tenantId: UuidV7Schema,
  officeId: UuidV7Schema,
  invitationId: UuidV7Schema,
});
const OfficeAssignmentParamsSchema = z.object({
  tenantId: UuidV7Schema,
  officeId: UuidV7Schema,
  assignmentId: UuidV7Schema,
});
const OfficeAssignmentCustomRoleParamsSchema = z.object({
  tenantId: UuidV7Schema,
  officeId: UuidV7Schema,
  assignmentId: UuidV7Schema,
  roleId: UuidV7Schema,
});

function toInvitationDto(inv: InvitationSummary) {
  return {
    id: inv.id,
    tenantId: inv.tenantId,
    email: inv.email,
    roleId: inv.roleId,
    roleKey: inv.roleKey,
    roleName: inv.roleName,
    officeId: inv.officeId,
    officeName: inv.officeName,
    officeRoleId: inv.officeRoleId,
    officeRoleKey: inv.officeRoleKey,
    status: inv.status,
    expiresAt: inv.expiresAt.toISOString(),
    acceptedAt: inv.acceptedAt ? inv.acceptedAt.toISOString() : null,
    revokedAt: inv.revokedAt ? inv.revokedAt.toISOString() : null,
    createdAt: inv.createdAt.toISOString(),
  };
}

function toOfficeAssignmentDto(item: OfficeAssignmentSummary) {
  return {
    id: item.id,
    tenantId: item.tenantId,
    officeId: item.officeId,
    officeName: item.officeName,
    officeSlug: item.officeSlug,
    membershipId: item.membershipId,
    userId: item.userId,
    userName: item.userName,
    userEmail: item.userEmail,
    roleId: item.roleId,
    roleKey: item.roleKey,
    roleName: item.roleName,
    customRoles: [...item.customRoles],
    status: item.status,
    createdAt: item.createdAt.toISOString(),
  };
}

const createInvitationRoute = createRoute({
  method: 'post',
  path: '/api/v1/tenants/{tenantId}/invitations',
  tags: ['Invitations'],
  summary: 'Invite a user by email to join a tenant (and optionally an office)',
  request: {
    params: TenantParamsSchema,
    body: { content: { 'application/json': { schema: CreateInvitationRequestSchema } } },
  },
  responses: {
    201: {
      content: { 'application/json': { schema: TenantInvitationDtoSchema } },
      description: 'Created',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Conflict' },
    502: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'The email could not be sent; the invitation was withdrawn, so send it again',
    },
  },
});

const listInvitationsRoute = createRoute({
  method: 'get',
  path: '/api/v1/tenants/{tenantId}/invitations',
  tags: ['Invitations'],
  summary: 'List invitations for a tenant',
  request: { params: TenantParamsSchema },
  responses: {
    200: {
      content: { 'application/json': { schema: z.array(TenantInvitationDtoSchema) } },
      description: 'OK',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
  },
});

const revokeInvitationRoute = createRoute({
  method: 'delete',
  path: '/api/v1/tenants/{tenantId}/invitations/{invitationId}',
  tags: ['Invitations'],
  summary: 'Revoke a pending tenant invitation',
  request: { params: InvitationParamsSchema },
  responses: {
    200: {
      content: {
        'application/json': {
          schema: z.object({ id: UuidV7Schema, status: z.literal('revoked') }),
        },
      },
      description: 'Revoked',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Conflict' },
  },
});

const deleteMemberPermanentlyRoute = createRoute({
  method: 'delete',
  path: '/api/v1/tenants/{tenantId}/members/{membershipId}',
  tags: ['Memberships'],
  summary: 'Permanently delete a non-owner member from a tenant, allowing future re-invitation',
  request: { params: MembershipParamsSchema },
  responses: {
    200: {
      content: {
        'application/json': {
          schema: z.object({
            id: UuidV7Schema,
            email: z.string().email(),
            deleted: z.literal(true),
          }),
        },
      },
      description: 'Member permanently deleted',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Conflict' },
  },
});

const listTenantMembersRoute = createRoute({
  method: 'get',
  path: '/api/v1/tenants/{tenantId}/members',
  tags: ['Memberships'],
  summary: 'List tenant members and their office assignments',
  request: { params: TenantParamsSchema },
  responses: {
    200: {
      content: { 'application/json': { schema: z.array(TenantMemberDtoSchema) } },
      description: 'OK',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
  },
});

const updateMemberRoleRoute = createRoute({
  method: 'patch',
  path: '/api/v1/tenants/{tenantId}/members/{membershipId}/role',
  tags: ['Memberships'],
  summary: 'Update a tenant member role (enforces last-owner protection)',
  request: {
    params: MembershipParamsSchema,
    body: { content: { 'application/json': { schema: UpdateMemberRoleRequestSchema } } },
  },
  responses: {
    200: {
      content: {
        'application/json': {
          schema: z.object({
            id: UuidV7Schema,
            roleId: UuidV7Schema.nullable(),
            roleKey: z.string().nullable(),
          }),
        },
      },
      description: 'Updated',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Conflict' },
  },
});

const updateMemberStatusRoute = createRoute({
  method: 'patch',
  path: '/api/v1/tenants/{tenantId}/members/{membershipId}/status',
  tags: ['Memberships'],
  summary: 'Suspend, revoke, or reactivate a tenant membership (preserves login session)',
  request: {
    params: MembershipParamsSchema,
    body: { content: { 'application/json': { schema: UpdateMemberStatusRequestSchema } } },
  },
  responses: {
    200: {
      content: {
        'application/json': {
          schema: z.object({
            id: UuidV7Schema,
            status: z.enum(['active', 'suspended', 'revoked']),
          }),
        },
      },
      description: 'Updated',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Conflict' },
  },
});

const transferOwnershipRoute = createRoute({
  method: 'post',
  path: '/api/v1/tenants/{tenantId}/ownership/transfer',
  tags: ['Memberships'],
  summary:
    'Transfer Tenant Owner role to another active member atomically (promotes tenant-local member to universal user)',
  request: {
    params: TenantParamsSchema,
    body: { content: { 'application/json': { schema: TransferTenantOwnershipRequestSchema } } },
  },
  responses: {
    200: {
      content: {
        'application/json': {
          schema: TransferTenantOwnershipResponseDtoSchema,
        },
      },
      description: 'Transferred',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Conflict' },
  },
});

const listOfficeMembersRoute = createRoute({
  method: 'get',
  path: '/api/v1/tenants/{tenantId}/offices/{officeId}/members',
  tags: ['Offices'],
  summary: 'List members assigned to an office',
  request: { params: OfficeParamsSchema },
  responses: {
    200: {
      content: { 'application/json': { schema: z.array(OfficeAssignmentDtoSchema) } },
      description: 'OK',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

const assignOfficeMemberRoute = createRoute({
  method: 'post',
  path: '/api/v1/tenants/{tenantId}/offices/{officeId}/members',
  tags: ['Offices'],
  summary: 'Assign an active tenant member to an office with an office role',
  request: {
    params: OfficeParamsSchema,
    body: { content: { 'application/json': { schema: AssignOfficeMemberRequestSchema } } },
  },
  responses: {
    201: {
      content: { 'application/json': { schema: OfficeAssignmentDtoSchema } },
      description: 'Assigned',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

const updateOfficeAssignmentRoute = createRoute({
  method: 'patch',
  path: '/api/v1/tenants/{tenantId}/offices/{officeId}/members/{assignmentId}',
  tags: ['Offices'],
  summary: 'Update an office member role or revoke/reactivate office assignment',
  request: {
    params: OfficeAssignmentParamsSchema,
    body: { content: { 'application/json': { schema: UpdateOfficeAssignmentRequestSchema } } },
  },
  responses: {
    200: {
      content: { 'application/json': { schema: OfficeAssignmentDtoSchema } },
      description: 'Updated',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

const attachMemberCustomRoleRoute = createRoute({
  method: 'post',
  path: '/api/v1/tenants/{tenantId}/members/{membershipId}/custom-roles',
  tags: ['Memberships'],
  summary: 'Attach an additional custom tenant role to a member without replacing their base role',
  request: {
    params: MembershipParamsSchema,
    body: { content: { 'application/json': { schema: AssignCustomRoleRequestSchema } } },
  },
  responses: {
    200: {
      content: {
        'application/json': {
          schema: z.object({
            membershipId: UuidV7Schema,
            customRoles: z.array(AttachedRoleDtoSchema),
          }),
        },
      },
      description: 'Attached',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    422: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Validation error',
    },
  },
});

const detachMemberCustomRoleRoute = createRoute({
  method: 'delete',
  path: '/api/v1/tenants/{tenantId}/members/{membershipId}/custom-roles/{roleId}',
  tags: ['Memberships'],
  summary: 'Remove an additional custom tenant role from a member',
  request: { params: MembershipCustomRoleParamsSchema },
  responses: {
    200: {
      content: {
        'application/json': {
          schema: z.object({
            membershipId: UuidV7Schema,
            customRoles: z.array(AttachedRoleDtoSchema),
          }),
        },
      },
      description: 'Removed',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

const attachOfficeCustomRoleRoute = createRoute({
  method: 'post',
  path: '/api/v1/tenants/{tenantId}/offices/{officeId}/members/{assignmentId}/custom-roles',
  tags: ['Offices'],
  summary: 'Attach an additional custom office role to an office assignment',
  request: {
    params: OfficeAssignmentParamsSchema,
    body: { content: { 'application/json': { schema: AssignCustomRoleRequestSchema } } },
  },
  responses: {
    200: {
      content: {
        'application/json': {
          schema: z.object({
            assignmentId: UuidV7Schema,
            customRoles: z.array(AttachedRoleDtoSchema),
          }),
        },
      },
      description: 'Attached',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    422: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Validation error',
    },
  },
});

const detachOfficeCustomRoleRoute = createRoute({
  method: 'delete',
  path: '/api/v1/tenants/{tenantId}/offices/{officeId}/members/{assignmentId}/custom-roles/{roleId}',
  tags: ['Offices'],
  summary: 'Remove an additional custom office role from an office assignment',
  request: { params: OfficeAssignmentCustomRoleParamsSchema },
  responses: {
    200: {
      content: {
        'application/json': {
          schema: z.object({
            assignmentId: UuidV7Schema,
            customRoles: z.array(AttachedRoleDtoSchema),
          }),
        },
      },
      description: 'Removed',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export interface TenancyManagementRouterDeps {
  readonly actorSessionResolver: ActorSessionResolverPort;
  readonly authorizationEngine: AuthorizationEnginePort;
  readonly createInvitation: CreateInvitationUseCase;
  readonly listInvitations: ListInvitationsUseCase;
  readonly revokeInvitation: RevokeInvitationUseCase;
  readonly createOfficeInvitation: CreateOfficeInvitationUseCase;
  readonly listOfficeInvitations: ListOfficeInvitationsUseCase;
  readonly revokeOfficeInvitation: RevokeOfficeInvitationUseCase;
  readonly listTenantMembers: ListTenantMembersUseCase;
  readonly updateMemberRole: UpdateMemberRoleUseCase;
  readonly updateMemberStatus: UpdateMemberStatusUseCase;
  readonly deleteMemberPermanently: DeleteMemberPermanentlyUseCase;
  readonly attachMemberCustomRole: AttachMemberCustomRoleUseCase;
  readonly detachMemberCustomRole: DetachMemberCustomRoleUseCase;
  readonly transferOwnership: TransferTenantOwnershipUseCase;
  readonly assignOfficeMember: AssignOfficeMemberUseCase;
  readonly listOfficeMembers: ListOfficeMembersUseCase;
  readonly updateOfficeAssignment: UpdateOfficeAssignmentUseCase;
  readonly attachOfficeCustomRole: AttachOfficeMemberCustomRoleUseCase;
  readonly detachOfficeCustomRole: DetachOfficeMemberCustomRoleUseCase;
}

export function createTenancyManagementRouter(
  deps: TenancyManagementRouterDeps,
): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });

  router.use('/api/v1/tenants/:tenantId/invitations', async (c, next) => {
    const parsed = TenantParamsSchema.safeParse({ tenantId: c.req.param('tenantId') });
    if (!parsed.success) return next();
    const permission =
      c.req.method === 'POST' ? PERMISSIONS.TENANT_MEMBER_INVITE : PERMISSIONS.TENANT_MEMBER_READ;
    return createAuthorizeActorMiddleware(
      deps.authorizationEngine,
      deps.actorSessionResolver,
      () => ({ kind: 'tenant', tenantId: asTenantId(parsed.data.tenantId) }) as const,
      permission,
    )(c, next);
  });

  router.use('/api/v1/tenants/:tenantId/invitations/:invitationId', async (c, next) => {
    const parsed = TenantParamsSchema.safeParse({ tenantId: c.req.param('tenantId') });
    if (!parsed.success) return next();
    return createAuthorizeActorMiddleware(
      deps.authorizationEngine,
      deps.actorSessionResolver,
      () => ({ kind: 'tenant', tenantId: asTenantId(parsed.data.tenantId) }) as const,
      PERMISSIONS.TENANT_MEMBER_REVOKE_INVITE,
    )(c, next);
  });

  router.openapi(createInvitationRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'tenant';
      readonly tenantId: TenantId;
    }>;
    const body = c.req.valid('json');
    const created = await deps.createInvitation.execute({
      decision,
      email: body.email,
      roleId: body.roleId,
      officeId: body.officeId ? asOfficeId(body.officeId) : undefined,
      officeRoleId: body.officeRoleId,
    });
    return c.json(toInvitationDto(created), 201);
  });

  router.openapi(listInvitationsRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'tenant';
      readonly tenantId: TenantId;
    }>;
    const items = await deps.listInvitations.execute(decision);
    return c.json(items.map(toInvitationDto), 200);
  });

  router.openapi(revokeInvitationRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'tenant';
      readonly tenantId: TenantId;
    }>;
    const params = c.req.valid('param');
    const revoked = await deps.revokeInvitation.execute({
      decision,
      invitationId: params.invitationId,
    });
    return c.json({ id: revoked.id, status: 'revoked' as const }, 200);
  });

  const createOfficeInvitationRoute = createRoute({
    method: 'post',
    path: '/api/v1/tenants/{tenantId}/offices/{officeId}/invitations',
    tags: ['Invitations'],
    summary: 'Invite a person by email to join an office',
    request: {
      params: OfficeParamsSchema,
      body: { content: { 'application/json': { schema: CreateOfficeInvitationRequestSchema } } },
    },
    responses: {
      201: {
        content: { 'application/json': { schema: TenantInvitationDtoSchema } },
        description: 'Created',
      },
      401: {
        content: { 'application/json': { schema: ApiErrorSchema } },
        description: 'Unauthorized',
      },
      403: {
        content: { 'application/json': { schema: ApiErrorSchema } },
        description: 'Forbidden',
      },
      404: {
        content: { 'application/json': { schema: ApiErrorSchema } },
        description: 'Not found',
      },
      409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Conflict' },
      502: {
        content: { 'application/json': { schema: ApiErrorSchema } },
        description: 'The email could not be sent; the invitation was withdrawn, so send it again',
      },
    },
  });

  const listOfficeInvitationsRoute = createRoute({
    method: 'get',
    path: '/api/v1/tenants/{tenantId}/offices/{officeId}/invitations',
    tags: ['Invitations'],
    summary: 'List invitations for an office',
    request: { params: OfficeParamsSchema },
    responses: {
      200: {
        content: { 'application/json': { schema: z.array(TenantInvitationDtoSchema) } },
        description: 'OK',
      },
      401: {
        content: { 'application/json': { schema: ApiErrorSchema } },
        description: 'Unauthorized',
      },
      403: {
        content: { 'application/json': { schema: ApiErrorSchema } },
        description: 'Forbidden',
      },
    },
  });

  const revokeOfficeInvitationRoute = createRoute({
    method: 'delete',
    path: '/api/v1/tenants/{tenantId}/offices/{officeId}/invitations/{invitationId}',
    tags: ['Invitations'],
    summary: 'Revoke a pending office invitation',
    request: { params: OfficeInvitationParamsSchema },
    responses: {
      200: {
        content: {
          'application/json': {
            schema: z.object({ id: UuidV7Schema, status: z.literal('revoked') }),
          },
        },
        description: 'Revoked',
      },
      401: {
        content: { 'application/json': { schema: ApiErrorSchema } },
        description: 'Unauthorized',
      },
      403: {
        content: { 'application/json': { schema: ApiErrorSchema } },
        description: 'Forbidden',
      },
      404: {
        content: { 'application/json': { schema: ApiErrorSchema } },
        description: 'Not found',
      },
      409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Conflict' },
    },
  });

  router.use('/api/v1/tenants/:tenantId/offices/:officeId/invitations', async (c, next) => {
    const parsed = OfficeParamsSchema.safeParse({
      tenantId: c.req.param('tenantId'),
      officeId: c.req.param('officeId'),
    });
    if (!parsed.success) return next();
    const permission =
      c.req.method === 'POST' ? PERMISSIONS.OFFICE_MEMBER_ADD : PERMISSIONS.OFFICE_MEMBER_READ;
    return createAuthorizeActorMiddleware(
      deps.authorizationEngine,
      deps.actorSessionResolver,
      () =>
        ({
          kind: 'office',
          tenantId: asTenantId(parsed.data.tenantId),
          officeId: asOfficeId(parsed.data.officeId),
        }) as const,
      permission,
    )(c, next);
  });

  router.use(
    '/api/v1/tenants/:tenantId/offices/:officeId/invitations/:invitationId',
    async (c, next) => {
      const parsed = OfficeParamsSchema.safeParse({
        tenantId: c.req.param('tenantId'),
        officeId: c.req.param('officeId'),
      });
      if (!parsed.success) return next();
      return createAuthorizeActorMiddleware(
        deps.authorizationEngine,
        deps.actorSessionResolver,
        () =>
          ({
            kind: 'office',
            tenantId: asTenantId(parsed.data.tenantId),
            officeId: asOfficeId(parsed.data.officeId),
          }) as const,
        PERMISSIONS.OFFICE_MEMBER_ADD,
      )(c, next);
    },
  );

  router.openapi(createOfficeInvitationRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'office';
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
    }>;
    const body = c.req.valid('json');
    const created = await deps.createOfficeInvitation.execute({
      decision,
      email: body.email,
      roleId: body.roleId,
    });
    return c.json(toInvitationDto(created), 201);
  });

  router.openapi(listOfficeInvitationsRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'office';
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
    }>;
    const items = await deps.listOfficeInvitations.execute(decision);
    return c.json(items.map(toInvitationDto), 200);
  });

  router.openapi(revokeOfficeInvitationRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'office';
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
    }>;
    const params = c.req.valid('param');
    const revoked = await deps.revokeOfficeInvitation.execute({
      decision,
      invitationId: params.invitationId,
    });
    return c.json({ id: revoked.id, status: 'revoked' as const }, 200);
  });

  router.use('/api/v1/tenants/:tenantId/members', async (c, next) => {
    const parsed = TenantParamsSchema.safeParse({ tenantId: c.req.param('tenantId') });
    if (!parsed.success) return next();
    return createAuthorizeActorMiddleware(
      deps.authorizationEngine,
      deps.actorSessionResolver,
      () => ({ kind: 'tenant', tenantId: asTenantId(parsed.data.tenantId) }) as const,
      PERMISSIONS.TENANT_MEMBER_READ,
    )(c, next);
  });

  router.use('/api/v1/tenants/:tenantId/members/:membershipId', async (c, next) => {
    if (c.req.method !== 'DELETE') return next();
    const parsed = TenantParamsSchema.safeParse({ tenantId: c.req.param('tenantId') });
    if (!parsed.success) return next();
    return createAuthorizeActorMiddleware(
      deps.authorizationEngine,
      deps.actorSessionResolver,
      () => ({ kind: 'tenant', tenantId: asTenantId(parsed.data.tenantId) }) as const,
      PERMISSIONS.TENANT_MEMBER_REMOVE,
    )(c, next);
  });

  router.use('/api/v1/tenants/:tenantId/members/:membershipId/role', async (c, next) => {
    const parsed = TenantParamsSchema.safeParse({ tenantId: c.req.param('tenantId') });
    if (!parsed.success) return next();
    return createAuthorizeActorMiddleware(
      deps.authorizationEngine,
      deps.actorSessionResolver,
      () => ({ kind: 'tenant', tenantId: asTenantId(parsed.data.tenantId) }) as const,
      PERMISSIONS.TENANT_MEMBER_ASSIGN_ROLE,
    )(c, next);
  });

  router.use('/api/v1/tenants/:tenantId/members/:membershipId/custom-roles', async (c, next) => {
    const parsed = TenantParamsSchema.safeParse({ tenantId: c.req.param('tenantId') });
    if (!parsed.success) return next();
    return createAuthorizeActorMiddleware(
      deps.authorizationEngine,
      deps.actorSessionResolver,
      () => ({ kind: 'tenant', tenantId: asTenantId(parsed.data.tenantId) }) as const,
      PERMISSIONS.TENANT_MEMBER_ASSIGN_ROLE,
    )(c, next);
  });

  router.use(
    '/api/v1/tenants/:tenantId/members/:membershipId/custom-roles/:roleId',
    async (c, next) => {
      const parsed = TenantParamsSchema.safeParse({ tenantId: c.req.param('tenantId') });
      if (!parsed.success) return next();
      return createAuthorizeActorMiddleware(
        deps.authorizationEngine,
        deps.actorSessionResolver,
        () => ({ kind: 'tenant', tenantId: asTenantId(parsed.data.tenantId) }) as const,
        PERMISSIONS.TENANT_MEMBER_ASSIGN_ROLE,
      )(c, next);
    },
  );

  router.use('/api/v1/tenants/:tenantId/members/:membershipId/status', async (c, next) => {
    const parsed = TenantParamsSchema.safeParse({ tenantId: c.req.param('tenantId') });
    if (!parsed.success) return next();
    return createAuthorizeActorMiddleware(
      deps.authorizationEngine,
      deps.actorSessionResolver,
      () => ({ kind: 'tenant', tenantId: asTenantId(parsed.data.tenantId) }) as const,
      PERMISSIONS.TENANT_MEMBER_REMOVE,
    )(c, next);
  });

  router.use('/api/v1/tenants/:tenantId/ownership/transfer', async (c, next) => {
    const parsed = TenantParamsSchema.safeParse({ tenantId: c.req.param('tenantId') });
    if (!parsed.success) return next();
    return createAuthorizeActorMiddleware(
      deps.authorizationEngine,
      deps.actorSessionResolver,
      () => ({ kind: 'tenant', tenantId: asTenantId(parsed.data.tenantId) }) as const,
      PERMISSIONS.TENANT_OWNER_TRANSFER,
    )(c, next);
  });

  router.openapi(listTenantMembersRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'tenant';
      readonly tenantId: TenantId;
    }>;
    const members = await deps.listTenantMembers.execute(decision);
    return c.json(
      members.map((member) => ({
        id: member.id,
        tenantId: member.tenantId,
        userId: member.userId,
        accountType: member.accountType,
        email: member.email,
        name: member.name,
        roleId: member.roleId,
        roleKey: member.roleKey,
        roleName: member.roleName,
        customRoles: [...member.customRoles],
        status: member.status,
        officeAssignments: member.officeAssignments.map(toOfficeAssignmentDto),
        createdAt: member.createdAt.toISOString(),
      })),
      200,
    );
  });

  router.openapi(updateMemberRoleRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'tenant';
      readonly tenantId: TenantId;
    }>;
    const params = c.req.valid('param');
    const body = c.req.valid('json');
    const updated = await deps.updateMemberRole.execute({
      decision,
      membershipId: params.membershipId,
      roleId: body.roleId,
    });
    return c.json({ id: updated.id, roleId: updated.roleId, roleKey: updated.roleKey }, 200);
  });

  router.openapi(updateMemberStatusRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'tenant';
      readonly tenantId: TenantId;
    }>;
    const params = c.req.valid('param');
    const body = c.req.valid('json');
    const updated = await deps.updateMemberStatus.execute({
      decision,
      membershipId: params.membershipId,
      status: body.status,
    });
    return c.json({ id: updated.id, status: updated.status }, 200);
  });

  router.openapi(deleteMemberPermanentlyRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'tenant';
      readonly tenantId: TenantId;
    }>;
    const params = c.req.valid('param');
    const deleted = await deps.deleteMemberPermanently.execute({
      decision,
      membershipId: params.membershipId,
    });
    return c.json(deleted, 200);
  });

  router.openapi(attachMemberCustomRoleRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'tenant';
      readonly tenantId: TenantId;
    }>;
    const params = c.req.valid('param');
    const body = c.req.valid('json');
    const result = await deps.attachMemberCustomRole.execute({
      decision,
      membershipId: params.membershipId,
      roleId: body.roleId,
    });
    return c.json({ membershipId: result.membershipId, customRoles: [...result.customRoles] }, 200);
  });

  router.openapi(detachMemberCustomRoleRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'tenant';
      readonly tenantId: TenantId;
    }>;
    const params = c.req.valid('param');
    const result = await deps.detachMemberCustomRole.execute({
      decision,
      membershipId: params.membershipId,
      roleId: params.roleId,
    });
    return c.json({ membershipId: result.membershipId, customRoles: [...result.customRoles] }, 200);
  });

  router.openapi(transferOwnershipRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'tenant';
      readonly tenantId: TenantId;
    }>;
    const body = c.req.valid('json');
    const result = await deps.transferOwnership.execute({
      decision,
      targetMembershipId: body.targetMembershipId,
      downgradeSelfToRoleId: body.downgradeSelfToRoleId,
    });
    return c.json(result, 200);
  });

  router.use('/api/v1/tenants/:tenantId/offices/:officeId/members', async (c, next) => {
    const parsed = OfficeParamsSchema.safeParse({
      tenantId: c.req.param('tenantId'),
      officeId: c.req.param('officeId'),
    });
    if (!parsed.success) return next();
    const permission =
      c.req.method === 'POST' ? PERMISSIONS.OFFICE_MEMBER_ADD : PERMISSIONS.OFFICE_MEMBER_READ;
    return createAuthorizeActorMiddleware(
      deps.authorizationEngine,
      deps.actorSessionResolver,
      () =>
        ({
          kind: 'office',
          tenantId: asTenantId(parsed.data.tenantId),
          officeId: asOfficeId(parsed.data.officeId),
        }) as const,
      permission,
    )(c, next);
  });

  router.use(
    '/api/v1/tenants/:tenantId/offices/:officeId/members/:assignmentId',
    async (c, next) => {
      const parsed = OfficeParamsSchema.safeParse({
        tenantId: c.req.param('tenantId'),
        officeId: c.req.param('officeId'),
      });
      if (!parsed.success) return next();
      return createAuthorizeActorMiddleware(
        deps.authorizationEngine,
        deps.actorSessionResolver,
        () =>
          ({
            kind: 'office',
            tenantId: asTenantId(parsed.data.tenantId),
            officeId: asOfficeId(parsed.data.officeId),
          }) as const,
        PERMISSIONS.OFFICE_MEMBER_UPDATE,
      )(c, next);
    },
  );

  router.openapi(listOfficeMembersRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'office';
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
    }>;
    const items = await deps.listOfficeMembers.execute(decision);
    return c.json(items.map(toOfficeAssignmentDto), 200);
  });

  router.openapi(assignOfficeMemberRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'office';
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
    }>;
    const body = c.req.valid('json');
    const assigned = await deps.assignOfficeMember.execute({
      decision,
      membershipId: body.membershipId,
      email: body.email,
      roleId: body.roleId,
    });
    return c.json(toOfficeAssignmentDto(assigned), 201);
  });

  router.openapi(updateOfficeAssignmentRoute, async (c) => {
    const actor = c.get('actor');
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'office';
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
    }>;
    const params = c.req.valid('param');
    const body = c.req.valid('json');

    if (body.roleId !== undefined) {
      await deps.authorizationEngine.authorize({
        actor,
        scope: decision.scope,
        permission: PERMISSIONS.OFFICE_MEMBER_ASSIGN_ROLE,
      });
    }
    if (body.status === 'revoked') {
      await deps.authorizationEngine.authorize({
        actor,
        scope: decision.scope,
        permission: PERMISSIONS.OFFICE_MEMBER_REMOVE,
      });
    }

    const updated = await deps.updateOfficeAssignment.execute({
      decision,
      assignmentId: params.assignmentId,
      roleId: body.roleId,
      status: body.status,
    });
    return c.json(toOfficeAssignmentDto(updated), 200);
  });

  router.use(
    '/api/v1/tenants/:tenantId/offices/:officeId/members/:assignmentId/custom-roles',
    async (c, next) => {
      const parsed = OfficeParamsSchema.safeParse({
        tenantId: c.req.param('tenantId'),
        officeId: c.req.param('officeId'),
      });
      if (!parsed.success) return next();
      return createAuthorizeActorMiddleware(
        deps.authorizationEngine,
        deps.actorSessionResolver,
        () =>
          ({
            kind: 'office',
            tenantId: asTenantId(parsed.data.tenantId),
            officeId: asOfficeId(parsed.data.officeId),
          }) as const,
        PERMISSIONS.OFFICE_MEMBER_ASSIGN_ROLE,
      )(c, next);
    },
  );

  router.use(
    '/api/v1/tenants/:tenantId/offices/:officeId/members/:assignmentId/custom-roles/:roleId',
    async (c, next) => {
      const parsed = OfficeParamsSchema.safeParse({
        tenantId: c.req.param('tenantId'),
        officeId: c.req.param('officeId'),
      });
      if (!parsed.success) return next();
      return createAuthorizeActorMiddleware(
        deps.authorizationEngine,
        deps.actorSessionResolver,
        () =>
          ({
            kind: 'office',
            tenantId: asTenantId(parsed.data.tenantId),
            officeId: asOfficeId(parsed.data.officeId),
          }) as const,
        PERMISSIONS.OFFICE_MEMBER_ASSIGN_ROLE,
      )(c, next);
    },
  );

  router.openapi(attachOfficeCustomRoleRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'office';
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
    }>;
    const params = c.req.valid('param');
    const body = c.req.valid('json');
    const result = await deps.attachOfficeCustomRole.execute({
      decision,
      assignmentId: params.assignmentId,
      roleId: body.roleId,
    });
    return c.json({ assignmentId: result.assignmentId, customRoles: [...result.customRoles] }, 200);
  });

  router.openapi(detachOfficeCustomRoleRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'office';
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
    }>;
    const params = c.req.valid('param');
    const result = await deps.detachOfficeCustomRole.execute({
      decision,
      assignmentId: params.assignmentId,
      roleId: params.roleId,
    });
    return c.json({ assignmentId: result.assignmentId, customRoles: [...result.customRoles] }, 200);
  });

  return router;
}
