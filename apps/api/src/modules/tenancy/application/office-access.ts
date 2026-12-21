import type { RoleWithPermissionsRecord } from '../../authz/index.js';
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
