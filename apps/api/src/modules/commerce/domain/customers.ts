import type { CatalogStatus } from '@qrew/contracts';
import { NotFoundError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { OfficeRef } from './commerce.js';
import type { CustomFieldValues } from './custom-fields.js';

export interface CustomerRecord extends OfficeRef {
  readonly id: string;
  readonly name: string;
  readonly phone: string | null;
  readonly email: string | null;
  readonly fields: CustomFieldValues;
  readonly status: CatalogStatus;
  readonly archivedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export type NewCustomer = OfficeRef & Pick<CustomerRecord, 'name' | 'phone' | 'email' | 'fields'>;

export interface CustomerChanges {
  readonly name?: string;
  readonly phone?: string | null;
  readonly email?: string | null;
  readonly fields?: CustomFieldValues;
  readonly status?: CatalogStatus;
  readonly archivedAt?: Date;
}

export interface CustomerPageQuery {
  readonly page: number;
  readonly pageSize: number;
  readonly status: CatalogStatus;
  readonly search?: string;
}

/** Writes answer `409 CUSTOMER_PHONE_TAKEN` when an active customer of the office has the phone. */
export interface CustomerRepositoryPort {
  listCustomers(
    office: OfficeRef,
    query: CustomerPageQuery,
  ): Promise<{ readonly items: readonly CustomerRecord[]; readonly totalItems: number }>;
  /** With `tx`, locks the row until the transaction ends. */
  findCustomer(
    office: OfficeRef,
    id: string,
    tx?: TransactionContext,
  ): Promise<CustomerRecord | null>;
  findCustomerNamesByIds(
    office: OfficeRef,
    ids: readonly string[],
    tx?: TransactionContext,
  ): Promise<ReadonlyMap<string, string>>;
  insertCustomer(input: NewCustomer, tx: TransactionContext): Promise<CustomerRecord>;
  /**
   * The office's active customer with one of `phones`, locked; else `input` as a new one. Two
   * calls with one new phone at once make one customer.
   */
  findOrCreateByPhone(
    input: NewCustomer,
    phones: readonly string[],
    tx: TransactionContext,
  ): Promise<{ readonly customer: CustomerRecord; readonly created: boolean }>;
  updateCustomer(
    office: OfficeRef,
    id: string,
    changes: CustomerChanges,
    tx: TransactionContext,
  ): Promise<CustomerRecord>;
}

export function customerNotFound(): NotFoundError {
  return new NotFoundError('CUSTOMER_NOT_FOUND', 'Customer not found');
}
