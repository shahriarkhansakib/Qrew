import { and, asc, count, desc, eq, ilike, inArray, or } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import { ConflictError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import { asOfficeId, asTenantId } from '../../authz/index.js';
import type { OfficeRef } from '../domain/commerce.js';
import type {
  CustomerChanges,
  CustomerPageQuery,
  CustomerRecord,
  CustomerRepositoryPort,
  NewCustomer,
} from '../domain/customers.js';
import { customers } from './schema.js';

function toCustomer(row: typeof customers.$inferSelect): CustomerRecord {
  return { ...row, tenantId: asTenantId(row.tenantId), officeId: asOfficeId(row.officeId) };
}

function customerScope({ tenantId, officeId }: OfficeRef) {
  return and(eq(customers.tenantId, tenantId), eq(customers.officeId, officeId));
}

/** `%`, `_` and `\` in the text are literals, not wildcards. */
export function containing(text: string): string {
  return `%${text.replace(/[\\%_]/g, '\\$&')}%`;
}

/** A number typed with separators still finds the stored form. */
export function phoneText(search: string): string {
  return /^\+?[0-9\s().-]*[0-9][0-9\s().-]*$/.test(search)
    ? search.replace(/[\s().-]/g, '')
    : search;
}

function matching(search: string) {
  return or(
    ilike(customers.name, containing(search)),
    ilike(customers.email, containing(search)),
    ilike(customers.phone, containing(phoneText(search))),
  );
}

/** Turns the active phone unique violation into its `409`; anything else is rethrown. */
function asPhoneConflict(error: unknown): unknown {
  const { cause } = (error ?? {}) as { cause?: { code?: unknown; constraint?: unknown } };
  if (cause?.code !== '23505' || cause.constraint !== 'customers_active_phone_uq') {
    return error;
  }
  const message = 'An active customer of this office already has that phone number';
  return new ConflictError('CUSTOMER_PHONE_TAKEN', message, [{ field: 'phone', message }]);
}

export class DrizzleCustomerRepository implements CustomerRepositoryPort {
  constructor(private readonly db: AppDatabase) {}

  async listCustomers(office: OfficeRef, { page, pageSize, status, search }: CustomerPageQuery) {
    const where = and(
      customerScope(office),
      eq(customers.status, status),
      search ? matching(search) : undefined,
    );
    const [rows, [total]] = await Promise.all([
      this.db
        .select()
        .from(customers)
        .where(where)
        .orderBy(desc(customers.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      this.db.select({ value: count() }).from(customers).where(where),
    ]);
    return { items: rows.map(toCustomer), totalItems: total?.value ?? 0 };
  }

  async findCustomer(
    office: OfficeRef,
    id: string,
    tx?: TransactionContext,
  ): Promise<CustomerRecord | null> {
    const query = resolveDbExecutor(this.db, tx)
      .select()
      .from(customers)
      .where(and(customerScope(office), eq(customers.id, id)));
    const [row] = tx ? await query.for('update') : await query;
    return row ? toCustomer(row) : null;
  }

  async findCustomerNamesByIds(
    office: OfficeRef,
    ids: readonly string[],
    tx?: TransactionContext,
  ): Promise<ReadonlyMap<string, string>> {
    if (ids.length === 0) {
      return new Map();
    }
    const rows = await resolveDbExecutor(this.db, tx)
      .select({ id: customers.id, name: customers.name })
      .from(customers)
      .where(and(customerScope(office), inArray(customers.id, [...ids])));
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  async insertCustomer(input: NewCustomer, tx: TransactionContext): Promise<CustomerRecord> {
    try {
      const [row] = await resolveDbExecutor(this.db, tx)
        .insert(customers)
        .values(input)
        .returning();
      if (!row) {
        throw new Error('Failed to insert customer');
      }
      return toCustomer(row);
    } catch (error) {
      throw asPhoneConflict(error);
    }
  }

  async findOrCreateByPhone(
    input: NewCustomer,
    phones: readonly string[],
    tx: TransactionContext,
  ): Promise<{ readonly customer: CustomerRecord; readonly created: boolean }> {
    const executor = resolveDbExecutor(this.db, tx);
    const find = async () => {
      const [row] = await executor
        .select()
        .from(customers)
        .where(
          and(
            customerScope(input),
            eq(customers.status, 'active'),
            inArray(customers.phone, [...phones]),
          ),
        )
        .orderBy(asc(customers.id))
        .limit(1)
        .for('update');
      return row ? { customer: toCustomer(row), created: false } : null;
    };

    const existing = await find();
    if (existing) {
      return existing;
    }
    // Waits for a transaction inserting the same phone, then skips.
    const [inserted] = await executor
      .insert(customers)
      .values(input)
      .onConflictDoNothing()
      .returning();
    if (inserted) {
      return { customer: toCustomer(inserted), created: true };
    }
    const winner = await find();
    if (!winner) {
      throw new Error('Failed to find or create a customer by phone');
    }
    return winner;
  }

  async updateCustomer(
    office: OfficeRef,
    id: string,
    changes: CustomerChanges,
    tx: TransactionContext,
  ): Promise<CustomerRecord> {
    try {
      const [row] = await resolveDbExecutor(this.db, tx)
        .update(customers)
        .set({ ...changes, updatedAt: new Date() })
        .where(and(customerScope(office), eq(customers.id, id)))
        .returning();
      if (!row) {
        throw new Error('Failed to update customer');
      }
      return toCustomer(row);
    } catch (error) {
      throw asPhoneConflict(error);
    }
  }
}
