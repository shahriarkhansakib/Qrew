import type { PublicHostDto, TenantBrandUpdate } from '@qrew/contracts';
import { and, asc, eq, ne } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import { asTenantId, type TenantId } from '../../authz/index.js';
import type { ClientDomainRecord, ClientDomainRepositoryPort } from '../domain/client-domains.js';
import { tenantDomains, tenants } from './schema.js';

const columns = {
  id: tenantDomains.id,
  tenantId: tenantDomains.tenantId,
  tenantSlug: tenants.slug,
  hostname: tenantDomains.hostname,
  status: tenantDomains.status,
  isPrimary: tenantDomains.isPrimary,
  lastCheckResult: tenantDomains.lastCheckResult,
  lastCheckedAt: tenantDomains.lastCheckedAt,
};

export class DrizzleClientDomainRepository implements ClientDomainRepositoryPort {
  constructor(private readonly db: AppDatabase) {}

  private select(tx?: TransactionContext) {
    return resolveDbExecutor(this.db, tx)
      .select(columns)
      .from(tenantDomains)
      .innerJoin(tenants, eq(tenants.id, tenantDomains.tenantId));
  }

  async findByHostname(
    hostname: string,
    tx?: TransactionContext,
  ): Promise<ClientDomainRecord | null> {
    const [row] = await this.select(tx).where(eq(tenantDomains.hostname, hostname)).limit(1);
    return row ? { ...row, tenantId: asTenantId(row.tenantId) } : null;
  }

  async list(): Promise<readonly ClientDomainRecord[]> {
    const rows = await this.select().orderBy(asc(tenants.slug), asc(tenantDomains.hostname));
    return rows.map((row) => ({ ...row, tenantId: asTenantId(row.tenantId) }));
  }

  async insertPending(
    input: { readonly tenantId: TenantId; readonly hostname: string },
    tx?: TransactionContext,
  ): Promise<boolean> {
    const rows = await resolveDbExecutor(this.db, tx)
      .insert(tenantDomains)
      .values(input)
      .onConflictDoNothing({ target: tenantDomains.hostname })
      .returning({ id: tenantDomains.id });
    return rows.length > 0;
  }

  async reusePending(
    input: { readonly tenantId: TenantId; readonly hostname: string },
    tx?: TransactionContext,
  ): Promise<boolean> {
    const rows = await resolveDbExecutor(this.db, tx)
      .update(tenantDomains)
      .set({
        tenantId: input.tenantId,
        officeId: null,
        status: 'pending',
        lastCheckResult: null,
        lastCheckedAt: null,
        updatedAt: new Date(),
      })
      .where(and(eq(tenantDomains.hostname, input.hostname), eq(tenantDomains.status, 'removed')))
      .returning({ id: tenantDomains.id });
    return rows.length > 0;
  }

  async recordCheck(
    input: {
      readonly id: string;
      readonly tenantId: TenantId;
      readonly passed: boolean;
      readonly result: string;
      readonly checkedAt: Date;
    },
    tx?: TransactionContext,
  ): Promise<boolean> {
    const rows = await resolveDbExecutor(this.db, tx)
      .update(tenantDomains)
      .set({
        ...(input.passed ? { status: 'active' as const } : {}),
        lastCheckResult: input.result,
        lastCheckedAt: input.checkedAt,
        updatedAt: input.checkedAt,
      })
      .where(
        and(
          eq(tenantDomains.id, input.id),
          eq(tenantDomains.tenantId, input.tenantId),
          ne(tenantDomains.status, 'removed'),
        ),
      )
      .returning({ id: tenantDomains.id });
    return rows.length > 0;
  }

  async setPrimary(
    input: { readonly tenantId: TenantId; readonly id: string },
    tx: TransactionContext,
  ): Promise<boolean> {
    const executor = resolveDbExecutor(this.db, tx);
    // One primary change per tenant at a time, so two cannot collide on the unique index.
    await executor
      .select({ id: tenants.id })
      .from(tenants)
      .where(eq(tenants.id, input.tenantId))
      .for('no key update');
    await executor
      .update(tenantDomains)
      .set({ isPrimary: false, updatedAt: new Date() })
      .where(
        and(
          eq(tenantDomains.tenantId, input.tenantId),
          eq(tenantDomains.isPrimary, true),
          ne(tenantDomains.id, input.id),
        ),
      );
    // A `false` result makes the caller roll back, which restores the previous primary.
    const rows = await executor
      .update(tenantDomains)
      .set({ isPrimary: true, updatedAt: new Date() })
      .where(
        and(
          eq(tenantDomains.id, input.id),
          eq(tenantDomains.tenantId, input.tenantId),
          eq(tenantDomains.status, 'active'),
        ),
      )
      .returning({ id: tenantDomains.id });
    return rows.length > 0;
  }

  async markRemoved(
    input: { readonly tenantId: TenantId; readonly id: string },
    tx?: TransactionContext,
  ): Promise<boolean> {
    const rows = await resolveDbExecutor(this.db, tx)
      .update(tenantDomains)
      .set({ status: 'removed', isPrimary: false, updatedAt: new Date() })
      .where(
        and(
          eq(tenantDomains.id, input.id),
          eq(tenantDomains.tenantId, input.tenantId),
          ne(tenantDomains.status, 'removed'),
        ),
      )
      .returning({ id: tenantDomains.id });
    return rows.length > 0;
  }

  async listActiveHostnames(): Promise<readonly string[]> {
    const rows = await this.db
      .select({ hostname: tenantDomains.hostname })
      .from(tenantDomains)
      .where(eq(tenantDomains.status, 'active'));
    return rows.map((row) => row.hostname);
  }

  async isActiveHostname(hostname: string): Promise<boolean> {
    const rows = await this.db
      .select({ id: tenantDomains.id })
      .from(tenantDomains)
      .where(and(eq(tenantDomains.hostname, hostname), eq(tenantDomains.status, 'active')))
      .limit(1);
    return rows.length > 0;
  }

  async findPublicHost(hostname: string): Promise<PublicHostDto | null> {
    const [row] = await this.db
      .select({
        tenantId: tenantDomains.tenantId,
        isPrimary: tenantDomains.isPrimary,
        slug: tenants.slug,
        name: tenants.name,
        displayName: tenants.displayName,
        logoUrl: tenants.logoUrl,
        iconUrl: tenants.iconUrl,
      })
      .from(tenantDomains)
      .innerJoin(tenants, eq(tenants.id, tenantDomains.tenantId))
      .where(and(eq(tenantDomains.hostname, hostname), eq(tenantDomains.status, 'active')))
      .limit(1);
    if (!row) return null;

    return {
      hostname,
      tenantSlug: row.slug,
      brand: {
        displayName: row.displayName ?? row.name,
        logoUrl: row.logoUrl,
        iconUrl: row.iconUrl,
      },
      primaryHost: await this.findPrimaryHostname(asTenantId(row.tenantId)),
      isPrimary: row.isPrimary,
    };
  }

  async findPrimaryHostname(tenantId: TenantId): Promise<string | null> {
    const [row] = await this.db
      .select({ hostname: tenantDomains.hostname })
      .from(tenantDomains)
      .where(
        and(
          eq(tenantDomains.tenantId, tenantId),
          eq(tenantDomains.isPrimary, true),
          eq(tenantDomains.status, 'active'),
        ),
      )
      .limit(1);
    return row?.hostname ?? null;
  }

  async updateBrand(
    tenantId: TenantId,
    brand: TenantBrandUpdate,
    tx?: TransactionContext,
  ): Promise<void> {
    // Drizzle leaves out `undefined` fields and writes `null` ones.
    await resolveDbExecutor(this.db, tx)
      .update(tenants)
      .set({ ...brand, updatedAt: new Date() })
      .where(eq(tenants.id, tenantId));
  }
}
