import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import {
  CreateCustomerRequestSchema,
  CreateOrderRequestSchema,
  CreateProductRequestSchema,
} from '@qrew/contracts';
import type { AppContainer } from '../../composition/container.js';
import { DrizzleAuditRepository } from '../../db/client.js';
import { asOfficeId, asTenantId, PERMISSIONS } from '../../modules/authz/index.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../../shared/errors.js';
import {
  SAMPLE_CUSTOMERS,
  SAMPLE_ORDERS,
  SAMPLE_PRODUCTS,
  type SampleOrder,
  type SampleProduct,
  sampleVariants,
} from './data.js';

export const DEFAULT_SEED_TENANTS = 'test-shop';
const DELIVERY_FEE_MINOR = 8000;
/** The path an order takes; a cancelled one is cancelled straight from `pending`. */
const STEPS: readonly SampleOrder['status'][] = ['confirmed', 'shipped', 'delivered'];

type OfficeDecision = Parameters<AppContainer['createProduct']['execute']>[0]['decision'];

interface SeededCustomer {
  /** Absent in a dry run for a customer not yet created. */
  readonly id?: string;
  readonly archived: boolean;
}

interface Count {
  created: number;
  skipped: number;
}

export interface SampleSeedResult {
  readonly status: 'seeded' | 'dry_run';
  readonly tenantSlug: string;
  readonly officeSlug: string;
  /** In a dry run, `created` is what a real run would create. */
  readonly products: Readonly<Count>;
  readonly customers: Readonly<Count>;
  readonly orders: Readonly<Count>;
}

const FLAGS = {
  'tenant-slug': { type: 'string' },
  'office-slug': { type: 'string' },
  confirm: { type: 'boolean' },
  'dry-run': { type: 'boolean' },
} as const;

/** Refuses before anything is read from the database. */
function parseFlags(argv: readonly string[], allowedTenants: string) {
  let values: ReturnType<typeof parseArgs<{ options: typeof FLAGS }>>['values'];
  try {
    // Some pnpm versions pass the `--` separator through.
    const args = argv[0] === '--' ? argv.slice(1) : [...argv];
    values = parseArgs({ args, options: FLAGS, strict: true }).values;
  } catch (error) {
    throw new ValidationError(error instanceof Error ? error.message : 'Invalid arguments');
  }
  const tenantSlug = values['tenant-slug'];
  const officeSlug = values['office-slug'];
  if (!tenantSlug || !officeSlug) {
    throw new ValidationError('Missing required arguments: --tenant-slug and --office-slug');
  }
  const allowed = allowedTenants.split(',').map((slug) => slug.trim());
  if (!allowed.includes(tenantSlug)) {
    throw new ForbiddenError(
      'SEED_TENANT_NOT_ALLOWED',
      `Tenant '${tenantSlug}' is not in SAMPLE_SEED_TENANTS`,
    );
  }
  const dryRun = values['dry-run'] ?? false;
  if (!dryRun && !values.confirm) {
    throw new ValidationError('Add --confirm to write sample data, or --dry-run to preview it');
  }
  return { tenantSlug, officeSlug, dryRun };
}

/** The use cases act as the tenant owner, so the audit log names a real member. */
async function ownerDecision(
  container: AppContainer,
  tenantSlug: string,
  officeSlug: string,
): Promise<OfficeDecision> {
  const { tenancyRepo, authzRepo, officeModuleRepo } = container;
  const tenant = await tenancyRepo.findTenantBySlug(tenantSlug);
  if (tenant?.status !== 'active') {
    throw new NotFoundError('TENANT_NOT_FOUND', `No active tenant has the slug '${tenantSlug}'`);
  }
  const tenantId = asTenantId(tenant.id);
  const office = await tenancyRepo.findOfficeBySlug(tenantId, officeSlug);
  if (office?.status !== 'active') {
    throw new NotFoundError(
      'OFFICE_NOT_FOUND',
      `Tenant '${tenantSlug}' has no active office '${officeSlug}'`,
    );
  }
  const officeId = asOfficeId(office.id);
  const modules = await officeModuleRepo.listEnabledModulesByTenant(tenantId);
  if (!modules.get(officeId)?.includes('products')) {
    throw new ValidationError(`Office '${officeSlug}' does not have the products module enabled`);
  }

  for (const member of await tenancyRepo.listMembershipsByTenant(tenantId)) {
    const role = member.roleId ? await authzRepo.findRoleById(member.roleId) : null;
    if (member.status === 'active' && role?.key === 'tenant_owner') {
      return {
        actorKind: 'universal_user',
        actorUserId: member.userId,
        actorMembershipId: member.id,
        actorEmail: member.email,
        actorName: member.name,
        scope: { kind: 'office', tenantId, officeId },
        verifiedPermission: PERMISSIONS.OFFICE_COMMERCE_PRODUCT_CREATE,
        roleKey: role.key,
        membershipId: member.id,
      };
    }
  }
  throw new NotFoundError('OWNER_NOT_FOUND', `Tenant '${tenantSlug}' has no active owner`);
}

async function findVariantId(
  container: AppContainer,
  decision: OfficeDecision,
  sku: string,
): Promise<string | undefined> {
  const { items } = await container.listProducts.execute({
    decision,
    query: { page: 1, pageSize: 100, status: 'active', search: sku },
  });
  for (const { product } of items) {
    const { variants } = await container.getProduct.execute({ decision, productId: product.id });
    // The search matches part of a SKU, so compare the whole of it.
    const match = variants.find(
      (variant) => variant.status === 'active' && variant.sku.toLowerCase() === sku.toLowerCase(),
    );
    if (match) {
      return match.id;
    }
  }
  return undefined;
}

/** Skips a product when any of its SKUs is in use, and records the ids of those found. */
async function seedProducts(
  container: AppContainer,
  decision: OfficeDecision,
  dryRun: boolean,
  variantIds: Map<string, string>,
): Promise<Count> {
  const definitions = await container.listFieldDefinitions.execute({
    decision,
    entity: 'product',
  });
  // Sends only the template fields this office still has.
  const fieldsOf = (product: SampleProduct) =>
    Object.fromEntries(
      Object.entries({ category: product.category, description: product.description }).filter(
        ([key, value]) =>
          definitions.some(
            (field) =>
              field.key === key && (field.options.length === 0 || field.options.includes(value)),
          ),
      ),
    );

  const count = { created: 0, skipped: 0 };
  for (const product of SAMPLE_PRODUCTS) {
    const variants = sampleVariants(product);
    let exists = false;
    for (const { sku } of variants) {
      const id = await findVariantId(container, decision, sku);
      if (id) {
        exists = true;
        variantIds.set(sku, id);
      }
    }
    if (exists) {
      count.skipped += 1;
      continue;
    }
    count.created += 1;
    if (dryRun) {
      continue;
    }
    const created = await container.createProduct.execute({
      decision,
      product: CreateProductRequestSchema.parse({
        name: product.name,
        optionNames: product.axes.map(([name]) => name),
        fields: fieldsOf(product),
        variants: variants.map((variant) => ({
          ...variant,
          priceMinor: product.priceMinor,
          initialStock: product.initialStock,
          lowStockThreshold: product.lowStockThreshold,
        })),
      }),
    });
    for (const variant of created.variants) {
      variantIds.set(variant.sku, variant.id);
    }
  }
  return count;
}

async function findCustomer(
  container: AppContainer,
  decision: OfficeDecision,
  phone: string,
  status: 'active' | 'archived',
) {
  const { items } = await container.listCustomers.execute({
    decision,
    query: { page: 1, pageSize: 10, status, search: phone },
  });
  return items.find((customer) => customer.phone === phone);
}

/** Skips a customer whose phone is known, archived or not. Keeps `SAMPLE_CUSTOMERS` order. */
async function seedCustomers(
  container: AppContainer,
  decision: OfficeDecision,
  dryRun: boolean,
): Promise<{ readonly count: Count; readonly customers: readonly SeededCustomer[] }> {
  const definitions = await container.listFieldDefinitions.execute({
    decision,
    entity: 'customer',
  });
  const count = { created: 0, skipped: 0 };
  const customers: SeededCustomer[] = [];
  for (const { name, phone, district, address } of SAMPLE_CUSTOMERS) {
    const existing =
      (await findCustomer(container, decision, phone, 'active')) ??
      (await findCustomer(container, decision, phone, 'archived'));
    if (existing) {
      count.skipped += 1;
      customers.push({ id: existing.id, archived: existing.status === 'archived' });
      continue;
    }
    count.created += 1;
    if (dryRun) {
      customers.push({ archived: false });
      continue;
    }
    const fields = Object.fromEntries(
      Object.entries({ district, address }).filter(([key]) =>
        definitions.some((field) => field.key === key),
      ),
    );
    const { customer } = await container.createCustomer.execute({
      decision,
      customer: CreateCustomerRequestSchema.parse({ name, phone, fields }),
    });
    customers.push({ id: customer.id, archived: false });
  }
  return { count, customers };
}

async function placeOrder(
  container: AppContainer,
  decision: OfficeDecision,
  order: SampleOrder,
  customerId: string,
  note: string,
  variantIds: ReadonlyMap<string, string>,
): Promise<void> {
  const items = order.items.map(([sku, quantity]) => {
    const variantId = variantIds.get(sku);
    if (!variantId) {
      throw new ValidationError(`Sample SKU ${sku} is missing; archive its product and run again`);
    }
    return { variantId, quantity };
  });
  const created = await container.createOrder.execute({
    decision,
    // The note marker, not this key, is what stops a second run from ordering again.
    idempotencyKey: randomUUID(),
    request: CreateOrderRequestSchema.parse({
      customerId,
      items,
      shippingAddress: SAMPLE_CUSTOMERS[order.customer]?.address,
      note,
      discountMinor: order.discountMinor ?? 0,
      deliveryFeeMinor: DELIVERY_FEE_MINOR,
    }),
  });
  if (order.status === 'cancelled') {
    await container.cancelOrder.execute({
      decision,
      orderId: created.id,
      reason: 'Customer changed their mind',
    });
    return;
  }
  for (const status of STEPS.slice(0, STEPS.indexOf(order.status) + 1)) {
    await container.updateOrderStatus.execute({ decision, orderId: created.id, status });
  }
}

/** An order is skipped when its customer already has one carrying its note marker. */
async function seedOrders(
  container: AppContainer,
  decision: OfficeDecision,
  dryRun: boolean,
  customers: readonly SeededCustomer[],
  variantIds: ReadonlyMap<string, string>,
): Promise<Count> {
  const count = { created: 0, skipped: 0 };
  for (const [index, order] of SAMPLE_ORDERS.entries()) {
    const marker = `[sample-seed #${String(index + 1).padStart(2, '0')}]`;
    const { id: customerId, archived = false } = customers[order.customer] ?? {};
    const existing = customerId
      ? await container.listOrders.execute({
          decision,
          query: { page: 1, pageSize: 100, customerId },
        })
      : undefined;
    // An archived customer cannot place orders.
    if (archived || existing?.items.some((other) => other.note?.includes(marker))) {
      count.skipped += 1;
      continue;
    }
    count.created += 1;
    if (!dryRun && customerId) {
      const note = `Sample order ${marker}`;
      await placeOrder(container, decision, order, customerId, note, variantIds);
    }
  }
  return count;
}

async function seedAll(container: AppContainer, decision: OfficeDecision, dryRun: boolean) {
  const variantIds = new Map<string, string>();
  const products = await seedProducts(container, decision, dryRun, variantIds);
  const customers = await seedCustomers(container, decision, dryRun);
  const orders = await seedOrders(container, decision, dryRun, customers.customers, variantIds);
  return { products, customers: customers.count, orders };
}

/** The use cases record the owner as actor, so this marks what follows as written by the CLI. */
async function recordSeedRun(
  container: AppContainer,
  decision: OfficeDecision,
  planned: Awaited<ReturnType<typeof seedAll>>,
): Promise<void> {
  const { tenantId, officeId } = decision.scope;
  await new DrizzleAuditRepository(container.db).record({
    actorUserId: null,
    tenantId,
    officeId,
    scopeType: 'office',
    action: 'office.sample_data.seed_started',
    targetType: 'office',
    targetId: officeId,
    metadata: {
      actorKind: 'system',
      actorName: 'Sample seed CLI',
      actingAsMembershipId: decision.actorMembershipId,
      toCreate: {
        products: planned.products.created,
        customers: planned.customers.created,
        orders: planned.orders.created,
      },
    },
  });
}

/**
 * Fills a test shop through the commerce use cases, so validation, stock movements and the audit
 * log work as they do for a person. Each record is its own transaction: after a failure, run it
 * again to add what is missing. An order already placed is not moved to its status again.
 */
export async function runSampleSeed(
  argv: readonly string[],
  deps: { readonly container: AppContainer; readonly allowedTenants?: string },
): Promise<SampleSeedResult> {
  const { tenantSlug, officeSlug, dryRun } = parseFlags(
    argv,
    deps.allowedTenants || DEFAULT_SEED_TENANTS,
  );
  const { container } = deps;
  const decision = await ownerDecision(container, tenantSlug, officeSlug);

  const planned = await seedAll(container, decision, true);
  const result = { tenantSlug, officeSlug };
  if (dryRun) {
    return { status: 'dry_run', ...result, ...planned };
  }
  const { products, customers, orders } = planned;
  if (products.created + customers.created + orders.created > 0) {
    await recordSeedRun(container, decision, planned);
  }
  return { status: 'seeded', ...result, ...(await seedAll(container, decision, false)) };
}
