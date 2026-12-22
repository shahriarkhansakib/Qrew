import {
  type AuthorizationEnginePort,
  moduleOfPermission,
  type OfficeId,
  type Permission,
  type RoleWithPermissionsRecord,
  type TenantId,
} from '../../authz/index.js';
import type {
  AttachedRoleRecord,
  OfficeAssignmentRecord,
  OfficeEntity,
  OfficeWithRole,
  TenantEntity,
} from '../domain/tenancy.js';

function toAttachedRole(role: RoleWithPermissionsRecord): AttachedRoleRecord {
  return {
    id: role.id,
    key: role.key,
    name: role.name,
    scopeType: role.scopeType === 'office' ? 'office' : 'tenant',
    officeId: role.officeId,
  };
}

/** Leaves out the permissions of modules the office cannot use, as the access snapshot does. */
export async function withUsablePermissions(
  engine: Pick<AuthorizationEnginePort, 'isModuleUsable'>,
  office: OfficeWithRole,
): Promise<OfficeWithRole> {
  const scope = { tenantId: office.tenantId as TenantId, officeId: office.id as OfficeId };
  const permissions: string[] = [];
  for (const permission of office.permissions) {
    const moduleKey = moduleOfPermission(permission as Permission);
    if (!moduleKey || (await engine.isModuleUsable(scope, moduleKey))) {
      permissions.push(permission);
    }
  }
  return { ...office, permissions };
}

export function buildOfficeWithRole(input: {
  readonly tenant: TenantEntity;
  readonly office: OfficeEntity;
  readonly assignment: OfficeAssignmentRecord | null;
  readonly officeRole: RoleWithPermissionsRecord | null;
  readonly officeAdditionalRoles?: readonly RoleWithPermissionsRecord[];
}): OfficeWithRole {
  const { tenant, office, assignment, officeRole, officeAdditionalRoles = [] } = input;
  const activeAssignment = assignment?.status === 'active' ? assignment : null;
  const activeOfficeRole = activeAssignment && officeRole ? officeRole : null;
  const activeOfficeAdditionalRoles = activeAssignment ? officeAdditionalRoles : [];

  const permissions = [
    ...new Set([
      ...(activeOfficeRole?.permissions ?? []),
      ...activeOfficeAdditionalRoles.flatMap((r) => r.permissions),
    ]),
  ].sort();

  const customRoles = activeOfficeAdditionalRoles.map(toAttachedRole);

  return {
    id: office.id,
    tenantId: office.tenantId,
    tenantName: tenant.name,
    tenantSlug: tenant.slug,
    name: office.name,
    slug: office.slug,
    status: office.status,
    createdAt: office.createdAt,
    effectiveRoleKey: activeOfficeRole?.key ?? null,
    effectiveRoleName: activeOfficeRole?.name ?? null,
    officeRoleKey: activeOfficeRole?.key ?? null,
    assignmentId: activeAssignment?.id ?? null,
    assignmentStatus: activeAssignment?.status ?? null,
    customRoles,
    permissions,
  };
}
