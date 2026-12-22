import { ConflictError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { TenantId } from '../../authz/index.js';
import type { TenancyRepositoryPort } from '../domain/tenancy.js';

export function officeOwnerProtectedError(): ConflictError {
  return new ConflictError(
    'OFFICE_OWNER_PROTECTED',
    'This person owns an office. Move its ownership first.',
  );
}

/** Refuses to suspend or remove a tenant member who owns any office, archived ones included. */
export async function assertOwnsNoOffice(input: {
  readonly tenancyRepo: TenancyRepositoryPort;
  readonly tenantId: TenantId;
  readonly membershipId: string;
  readonly tx: TransactionContext;
}): Promise<void> {
  const owners = await input.tenancyRepo.listOfficeOwners(input.tenantId, input.tx);
  if (owners.some((owner) => owner.membershipId === input.membershipId)) {
    throw officeOwnerProtectedError();
  }
}
