import {
  ACTIVE_OFFICE_MODULE_KEYS,
  type InvoiceDocument,
  type InvoiceDto,
  type InvoiceTemplateDto,
} from '@qrew/contracts';
import { eq, sql } from 'drizzle-orm';
import { asUserId } from '../../src/modules/authn/index.js';
import { authUsers } from '../../src/modules/authn/infrastructure/schema.js';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import {
  officeSettings,
  storefrontChannels,
} from '../../src/modules/commerce/infrastructure/schema.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { tenantDomains } from '../../src/modules/tenancy/infrastructure/schema.js';
import type { Extras, Ids } from './route-requests.js';
import { TestCookieJar, type TestHarness } from './test-harness.js';

const HOUR_MS = 3_600_000;
const PASSWORD = 'StrongPassword#2026!';
const JPEG = Uint8Array.from('\xff\xd8\xff\xe0 a photo', (char) => char.charCodeAt(0));

let lastKey = 0;

export function send(
  harness: TestHarness,
  cookie: string | null,
  method: string,
  path: string,
  body?: unknown,
) {
  lastKey += 1;
  return harness.app.request(path, {
    method,
    headers: {
      origin: harness.env.WEB_PUBLIC_ORIGIN,
      'idempotency-key': `route-test-${lastKey}`,
      ...(cookie ? { cookie } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** An id that belongs to a document, not to a record; the same one can be in every office. */
const part = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;

/** One line with a fixed amount, so the invoice can be issued. */
function invoiceDocument(): InvoiceDocument {
  const column = { width: null, options: [], formula: null, totaled: false, decimals: null };
  return {
    header: { cols: 1, rows: 1, cells: [] },
    constants: [],
    columns: [
      {
        ...column,
        id: part(1),
        label: 'Description',
        type: 'text',
        role: 'description',
        align: 'left',
      },
      { ...column, id: part(2), label: 'Amount', type: 'number', role: 'amount', align: 'right' },
    ],
    sections: [
      {
        id: part(3),
        title: 'Charges',
        rows: [
          {
            id: part(6),
            origin: 'template',
            locked: false,
            cells: { [part(1)]: 'Service' },
            formula: '100',
          },
        ],
        charges: [],
        baseId: part(4),
        subtotal: { label: 'Subtotal', formula: null },
      },
    ],
    reservedRows: [],
    grandTotal: { id: part(5), label: 'Total', formula: null },
  };
}

export interface TestOffice {
  readonly name: string;
  readonly tenantId: string;
  readonly ids: Ids;
  readonly extras: Extras;
  /** Holds every office permission here, and nothing anywhere else. */
  readonly ownerCookie: string;
}

/** A person of the tenant with a member session. */
export async function addPerson(
  harness: TestHarness,
  tenantId: string,
  name: string,
  roleId: string | null = null,
) {
  const { tenancyRepo } = harness.container;
  const membership = await tenancyRepo.insertMembership({
    tenantId: asTenantId(tenantId),
    userId: null,
    email: `${name}@alpha.test`,
    name,
    roleId,
  });
  const token = `token-${membership.id}`;
  await tenancyRepo.insertMemberSession({
    tenantId: asTenantId(tenantId),
    membershipId: membership.id,
    tokenHash: hashMemberToken(token),
    expiresAt: new Date(Date.now() + HOUR_MS),
  });
  return { membershipId: membership.id, cookie: `qrew_member_session=${token}` };
}

/** A signed-in universal account that belongs to no tenant. */
export async function addAccount(harness: TestHarness, email: string) {
  const { userDirectory, passwordHasher } = harness.container;
  const user = await userDirectory.provisionVerifiedCredentialUser({
    email,
    name: email,
    passwordHash: await passwordHasher.hash(PASSWORD),
  });
  const jar = new TestCookieJar();
  jar.ingest(
    await send(harness, null, 'POST', '/api/auth/sign-in/email', { email, password: PASSWORD }),
  );
  return { userId: user.id, cookie: jar.toHeader() };
}

export async function addSuperAdmin(harness: TestHarness): Promise<string> {
  const email = 'admin@qrew.test';
  const { userId, cookie } = await addAccount(harness, email);
  const { bootstrapSuperAdmin, db } = harness.container;
  await db.update(authUsers).set({ twoFactorEnabled: true }).where(eq(authUsers.id, userId));
  await bootstrapSuperAdmin.execute({ email });
  return cookie;
}

/** A tenant with its owner, a custom role and an open invitation. */
export async function addTenant(harness: TestHarness, slug: string) {
  const { authzRepo, tenancyRepo } = harness.container;
  const roles = await authzRepo.ensureSystemRolesSeeded();
  const { id } = await tenancyRepo.insertTenant({ name: slug, slug });
  // A universal account: only such an owner may hand the tenant over.
  const email = `${slug}-owner@alpha.test`;
  const account = await addAccount(harness, email);
  const owner = await tenancyRepo.insertMembership({
    tenantId: asTenantId(id),
    userId: asUserId(account.userId),
    email,
    name: slug,
    roleId: roles.tenant_owner,
  });
  const role = await authzRepo.insertCustomRole({
    tenantId: asTenantId(id),
    officeId: null,
    scopeType: 'tenant',
    key: 'viewer',
    name: 'Viewer',
    permissions: ['tenant.read'],
  });
  return {
    id,
    ownerCookie: account.cookie,
    ownerMembershipId: owner.id,
    tenantRoleId: role.id,
  };
}

/** An empty office with every module on, and a person who holds every office permission in it. */
export async function addOffice(harness: TestHarness, tenantId: string, name: string) {
  const { authzRepo, tenancyRepo, officeModuleRepo, db } = harness.container;
  const roles = await authzRepo.ensureSystemRolesSeeded();
  const office = await tenancyRepo.insertOffice({
    tenantId: asTenantId(tenantId),
    name,
    slug: name,
  });
  const scope = { tenantId: asTenantId(tenantId), officeId: asOfficeId(office.id) };
  await db.insert(officeSettings).values({ ...scope, currency: 'BDT' });
  for (const moduleKey of ACTIVE_OFFICE_MODULE_KEYS) {
    await officeModuleRepo.enableModule({ ...scope, moduleKey, enabledBy: null });
  }
  const owner = await addPerson(harness, tenantId, `${name}-owner`);
  await tenancyRepo.insertOfficeAssignment({
    ...scope,
    membershipId: owner.membershipId,
    roleId: roles.office_owner,
  });
  return { officeId: office.id, owner };
}

/** An office with one record of every kind, made over the API by the office's owner. */
export async function addFullOffice(
  harness: TestHarness,
  tenant: Awaited<ReturnType<typeof addTenant>>,
  name: string,
): Promise<TestOffice> {
  const { authzRepo, tenancyRepo, db } = harness.container;
  const { officeId, owner } = await addOffice(harness, tenant.id, name);
  const scope = { tenantId: asTenantId(tenant.id), officeId: asOfficeId(officeId) };
  const base = `/api/v1/tenants/${tenant.id}/offices/${officeId}`;

  async function call<T = { id: string }>(method: string, path: string, body?: unknown) {
    const res = await send(harness, owner.cookie, method, `${base}${path}`, body);
    if (!res.ok) {
      throw new Error(`Test office: ${method} ${path} gave ${res.status} ${await res.text()}`);
    }
    return (await res.json()) as T;
  }
  const make = async (path: string, body?: unknown) => (await call('POST', path, body)).id;

  const colleague = await addPerson(harness, tenant.id, `${name}-colleague`);
  const role = await authzRepo.insertCustomRole({
    ...scope,
    scopeType: 'office',
    key: 'helper',
    name: 'Helper',
    // Empty, so the Tenant Owner and the office's owner may both hand it out.
    permissions: [],
  });
  const assignment = await tenancyRepo.insertOfficeAssignment({
    ...scope,
    membershipId: colleague.membershipId,
    roleId: role.id,
  });
  // Inviting someone into an office, or making a role for it, takes access to it, also for the
  // Tenant Owner.
  const roleMaker = await authzRepo.insertCustomRole({
    ...scope,
    scopeType: 'office',
    key: 'role-maker',
    name: 'Role maker',
    permissions: ['office.role.create'],
  });
  await tenancyRepo.insertOfficeAssignment({
    ...scope,
    membershipId: tenant.ownerMembershipId,
    roleId: roleMaker.id,
  });
  await call('POST', `/members/${assignment.id}/custom-roles`, { roleId: role.id });
  const invitation = await send(
    harness,
    tenant.ownerCookie,
    'POST',
    `/api/v1/tenants/${tenant.id}/invitations`,
    {
      roleId: tenant.tenantRoleId,
      email: `${name}-guest@alpha.test`,
      officeId,
      officeRoleId: role.id,
    },
  );
  if (!invitation.ok)
    throw new Error(`Test office: invitation gave ${invitation.status} ${await invitation.text()}`);
  const invitationId = ((await invitation.json()) as { id: string }).id;
  const officeInvitationId = await make('/invitations', {
    email: `${name}-office-guest@alpha.test`,
    roleId: role.id,
  });

  await call('PUT', '/modules/clients/config', {
    expectedVersion: 0,
    config: { labels: { nav: 'People' } },
  });
  const fieldId = await make('/field-definitions', {
    entity: 'file',
    key: 'permit_no',
    label: 'Permit',
    type: 'text',
  });

  // Products and orders
  const product = await call<{ id: string; variants: { id: string }[] }>(
    'POST',
    '/commerce/products',
    {
      name: 'Shirt',
      optionNames: ['Size'],
      variants: [{ sku: 'SHIRT-M', options: { Size: 'M' }, priceMinor: 1000, initialStock: 100 }],
    },
  );
  const images = `/commerce/products/${product.id}/images`;
  async function uploadImage() {
    const { storageKey } = await call<{ storageKey: string }>('POST', `${images}/upload-url`, {
      contentType: 'image/jpeg',
      bytes: 1000,
    });
    harness.objectStorage.put(storageKey, { contentType: 'image/jpeg', bytes: 1000 });
    return storageKey;
  }
  const imageId = await make(images, { storageKey: await uploadImage() });
  const customerId = await make('/commerce/customers', { name: 'Rahim' });
  const variantId = product.variants[0]?.id ?? '';
  const orderId = await make('/commerce/orders', {
    customerId,
    items: [{ variantId, quantity: 1 }],
  });
  await db.insert(tenantDomains).values({ ...scope, hostname: `${name}.example.com` });
  await db.insert(storefrontChannels).values({
    ...scope,
    name: 'Website',
    publishableKey: `pk_test_${officeId}`,
  });

  // Files
  const stageId = await make('/modules/ops_files/stages', { key: 'open', name: 'Open' });
  const nextStageId = await make('/modules/ops_files/stages', { key: 'check', name: 'Check' });
  await call('PUT', '/modules/ops_files/transitions', {
    transitions: [{ fromStageId: stageId, toStageId: nextStageId }],
  });
  const fileId = await make('/files', { title: 'Permit', clientId: customerId, stageId });
  await call('PUT', `/modules/ops_files/stages/${nextStageId}/required-fields`, {
    fieldKeys: ['permit_no'],
  });

  // Money
  const defaults = await call<{ items: { id: string }[] }>('GET', '/finances/payment-methods');
  const methodId = await make('/finances/payment-methods', { name: 'Counter' });
  const { payment } = await call<{ payment: { id: string } }>(
    'POST',
    `/finances/clients/${customerId}/payments`,
    {
      amountMinor: 100,
      paidOn: new Date().toISOString().slice(0, 10),
      methodId,
      fileId,
    },
  );
  const walletId = await make('/wallets', { ownerMembershipId: owner.membershipId });
  await call('POST', `/wallets/${walletId}/adjustments`, { amountMinor: 10_000, reason: 'Float' });
  const categoryId = await make('/expense-categories', { name: 'Filing', token: 'FILING' });
  const expenseId = await make('/expenses', {
    walletId,
    categoryId,
    fileId,
    amountMinor: 100,
    description: 'Fee',
  });
  const receipts = `/expenses/${expenseId}/receipts`;
  async function uploadReceipt() {
    const { storageKey } = await call<{ storageKey: string }>('POST', `${receipts}/upload-url`, {
      contentType: 'image/jpeg',
      bytes: JPEG.length,
    });
    harness.privateStorage.put(storageKey, { contentType: 'image/jpeg', bytes: JPEG.length }, JPEG);
    return storageKey;
  }
  const receiptId = await make(receipts, { storageKey: await uploadReceipt() });
  const requisition = { walletId, fileId, amountMinor: 100, purpose: 'Fee' };
  const decidedId = await make('/requisitions', requisition);
  await call('POST', `/requisitions/${decidedId}/approve`, {});
  const requisitionId = await make('/requisitions', requisition);

  // Invoices
  const seriesId = await make('/invoice-number-series', {
    name: 'Export',
    prefix: 'EXP',
    resetPeriod: 'yearly',
  });
  async function publish(kind: 'general' | 'file', code: string) {
    const created = await call<InvoiceTemplateDto>('POST', '/invoice-templates', {
      kind,
      name: code,
      code,
    });
    const saved = await call<InvoiceTemplateDto>('PUT', `/invoice-templates/${created.id}/draft`, {
      lockVersion: created.lockVersion,
      document: invoiceDocument(),
    });
    await call('POST', `/invoice-templates/${created.id}/publish`, {
      lockVersion: saved.lockVersion,
    });
    return created.id;
  }
  const templateId = await publish('general', 'GEN');
  const fileTemplateId = await publish('file', 'FIL');
  const { lockVersion } = await call<InvoiceTemplateDto>('GET', `/invoice-templates/${templateId}`);
  const draft = await call<InvoiceDto>('POST', '/invoices', { templateId, clientId: customerId });
  const toIssue = await call<InvoiceDto>('POST', '/invoices', { templateId, clientId: customerId });
  const issued = await call<InvoiceDto>('POST', `/invoices/${toIssue.id}/issue`, {
    lockVersion: toIssue.lockVersion,
  });

  return {
    name,
    tenantId: tenant.id,
    ownerCookie: owner.cookie,
    extras: {
      otherMethodIds: defaults.items.map((method) => method.id),
      template: { lockVersion, document: invoiceDocument() },
      draft,
      issued,
    },
    ids: {
      tenantId: tenant.id,
      tenantRoleId: tenant.tenantRoleId,
      invitationId,
      officeInvitationId,
      officeId,
      membershipId: colleague.membershipId,
      assignmentId: assignment.id,
      roleId: role.id,
      fieldId,
      productId: product.id,
      variantId,
      imageId,
      imageUploadKey: await uploadImage(),
      customerId,
      clientId: customerId,
      orderId,
      stageId,
      nextStageId,
      fileId,
      methodId,
      paymentId: payment.id,
      walletId,
      categoryId,
      expenseId,
      receiptId,
      receiptUploadKey: await uploadReceipt(),
      requisitionId,
      seriesId,
      templateId,
      fileTemplateId,
      invoiceId: issued.id,
      draftInvoiceId: draft.id,
    },
  };
}

/** Runs one query over every table that has the column, as the database lists them today. */
async function perTable(
  harness: TestHarness,
  columns: readonly string[],
  select: (table: string) => string,
) {
  const { rows } = await harness.container.db.execute<{ name: string }>(sql`
    SELECT table_name AS name FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name IN (${sql.join(
      columns.map((column) => sql`${column}`),
      sql`, `,
    )})
    GROUP BY table_name HAVING count(*) = ${columns.length} ORDER BY table_name`);
  const result = await harness.container.db.execute<{ name: string; value: string }>(
    sql.raw(rows.map(({ name }) => select(name)).join(' UNION ALL ')),
  );
  return result.rows;
}

/** Office tables in which this office has no row. */
export async function emptyOfficeTables(harness: TestHarness, office: TestOffice) {
  const rows = await perTable(
    harness,
    ['office_id'],
    (table) =>
      `SELECT '${table}' AS name, count(*)::text AS value FROM "${table}" WHERE office_id = '${office.ids.officeId}'`,
  );
  return rows.filter((row) => row.value === '0').map((row) => row.name);
}

/** Every record id of the office, whatever table it is in. */
export async function recordIdsOf(harness: TestHarness, office: TestOffice): Promise<string[]> {
  const rows = await perTable(
    harness,
    ['office_id', 'id'],
    (table) =>
      `SELECT '${table}' AS name, id::text AS value FROM "${table}" WHERE office_id = '${office.ids.officeId}'`,
  );
  return [...rows.map((row) => row.value), office.ids.officeId ?? ''];
}

/** Every record id of the tenant, whatever table it is in. */
export async function recordIdsOfTenant(harness: TestHarness, tenantId: string) {
  const rows = await perTable(
    harness,
    ['tenant_id', 'id'],
    (table) =>
      `SELECT '${table}' AS name, id::text AS value FROM "${table}" WHERE tenant_id = '${tenantId}'`,
  );
  return [...rows.map((row) => row.value), tenantId];
}

/** Bookkeeping that a refused request may touch: when a session was last seen. */
const SESSION_TABLES = new Set(['session', 'tenant_member_sessions', 'rate_limit']);

/** A fingerprint of every table, to show that a refused request wrote nothing. */
export async function databaseState(harness: TestHarness): Promise<ReadonlyMap<string, string>> {
  const { rows } = await harness.container.db.execute<{ name: string }>(
    sql`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`,
  );
  const result = await harness.container.db.execute<{ name: string; value: string }>(
    sql.raw(
      rows
        .filter(({ name }) => !SESSION_TABLES.has(name))
        .map(
          ({ name }) =>
            `SELECT '${name}' AS name, md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS value FROM "${name}" t`,
        )
        .join(' UNION ALL '),
    ),
  );
  return new Map(result.rows.map((row) => [row.name, row.value]));
}
