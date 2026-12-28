import { ACTIVE_OFFICE_MODULE_KEYS, type InvoiceDocument } from '@qrew/contracts';
import { type ApiRoute, isId, type Schema } from './route-inventory.js';

/** Record ids of one office by the name a path parameter or a body below uses. */
export type Ids = Readonly<Record<string, string>>;

/** Values a body needs that are not ids. */
export interface Extras {
  /** The payment methods every office starts with. */
  readonly otherMethodIds: readonly string[];
  readonly template: { readonly lockVersion: number; readonly document: InvoiceDocument };
  readonly draft: InvoiceExtras;
  readonly issued: InvoiceExtras;
}

interface InvoiceExtras {
  readonly lockVersion: number;
  readonly document: unknown;
  readonly headerValues: unknown;
}

interface RouteRequest {
  /** A valid body. Take every id from `ids`: the tests swap each one for another office's. */
  readonly body?: (ids: Ids, extras: Extras) => unknown;
  /** Path parameters that stand for another record than their name says. */
  readonly params?: Readonly<Record<string, string>>;
  /** Who may send it, when it is not the owner of the office. */
  readonly by?: 'tenantOwner';
  /** Id filters the route can't do without. */
  readonly query?: readonly string[];
  /** Other query text it can't do without. */
  readonly fixedQuery?: string;
  /** Ids of the same tenant that are allowed by design, with the reason. */
  readonly sameTenantAllowed?: { readonly ids: readonly string[]; readonly reason: string };
}

const today = new Date().toISOString().slice(0, 10);
const reason = 'Test';
const anyMember = {
  ids: ['membershipId'],
  reason: 'Any person of the tenant can be added to an office',
};
const onDraft = { invoiceId: 'draftInvoiceId' };

function invoiceBody({ lockVersion, document, headerValues }: InvoiceExtras) {
  return {
    lockVersion,
    document,
    headerValues,
    recipientName: null,
    dueDate: null,
    paymentTerms: null,
    exchangeRate: null,
  };
}

const OFFICE = '/tenants/{tenantId}/offices/{officeId}';

/**
 * One entry for each route that takes a body, or needs one of the options above. The platform's
 * copy of an office route (`/platform/tenants/...`) uses the same entry.
 */
const REQUESTS: Readonly<Record<string, RouteRequest>> = {
  // Tenant
  'POST /tenants': { body: () => ({ name: 'New', slug: 'new-tenant' }) },
  'POST /tenants/{tenantId}/roles': {
    body: (ids) => ({
      key: 'new-role',
      name: 'New',
      scopeType: 'office',
      officeId: ids.officeId,
      permissions: [],
    }),
  },
  'PATCH /tenants/{tenantId}/roles/{roleId}': { body: () => ({ name: 'Renamed' }) },
  'POST /tenants/{tenantId}/offices': { body: () => ({ name: 'New', slug: 'new-office' }) },
  'POST /tenants/{tenantId}/invitations': {
    body: (ids) => ({
      email: 'someone-new@alpha.test',
      roleId: ids.tenantRoleId,
      officeId: ids.officeId,
      officeRoleId: ids.roleId,
    }),
  },
  'PATCH /tenants/{tenantId}/members/{membershipId}/role': {
    body: (ids) => ({ roleId: ids.tenantRoleId }),
  },
  'PATCH /tenants/{tenantId}/members/{membershipId}/status': {
    body: () => ({ status: 'active' }),
  },
  'POST /tenants/{tenantId}/members/{membershipId}/custom-roles': {
    body: (ids) => ({ roleId: ids.tenantRoleId }),
  },
  'POST /tenants/{tenantId}/ownership/transfer': {
    body: (ids) => ({
      targetMembershipId: ids.membershipId,
      downgradeSelfToRoleId: ids.tenantRoleId,
    }),
  },

  // Office and people
  [`PATCH ${OFFICE}`]: { body: () => ({ name: 'Renamed' }) },
  [`PUT ${OFFICE}/owner`]: {
    by: 'tenantOwner',
    body: (ids) => ({ membershipId: ids.membershipId }),
    sameTenantAllowed: anyMember,
  },
  [`GET ${OFFICE}/assignable-roles`]: { by: 'tenantOwner' },
  [`POST ${OFFICE}/tenant-members`]: {
    by: 'tenantOwner',
    body: (ids) => ({ membershipId: ids.membershipId, roleId: ids.roleId }),
    sameTenantAllowed: anyMember,
  },
  [`POST ${OFFICE}/ownership/transfer`]: {
    body: (ids) => ({ targetMembershipId: ids.membershipId }),
  },
  [`POST ${OFFICE}/members`]: {
    body: (ids) => ({ membershipId: ids.membershipId, roleId: ids.roleId }),
    sameTenantAllowed: anyMember,
  },
  [`POST ${OFFICE}/invitations`]: {
    body: (ids) => ({ email: 'someone-else@alpha.test', roleId: ids.roleId }),
  },
  [`DELETE ${OFFICE}/invitations/{invitationId}`]: {
    params: { invitationId: 'officeInvitationId' },
  },
  [`PATCH ${OFFICE}/members/{assignmentId}`]: { body: (ids) => ({ roleId: ids.roleId }) },
  [`POST ${OFFICE}/members/{assignmentId}/custom-roles`]: {
    body: (ids) => ({ roleId: ids.roleId }),
  },
  [`POST ${OFFICE}/roles`]: { body: () => ({ key: 'new-role', name: 'New', permissions: [] }) },
  [`PATCH ${OFFICE}/roles/{roleId}`]: { body: () => ({ name: 'Renamed' }) },

  // Setup
  [`PUT ${OFFICE}/modules/{moduleKey}/config`]: {
    body: () => ({ expectedVersion: 0, config: { labels: { nav: 'Sales' } } }),
  },
  [`POST ${OFFICE}/field-definitions`]: {
    body: () => ({ entity: 'file', key: 'new_field', label: 'New', type: 'text' }),
  },
  [`PATCH ${OFFICE}/field-definitions/{fieldId}`]: { body: () => ({ label: 'Renamed' }) },

  // Products, stock, orders, clients
  [`POST ${OFFICE}/commerce/products`]: {
    body: () => ({ name: 'New', variants: [{ sku: 'NEW-1', priceMinor: 100 }] }),
  },
  [`PATCH ${OFFICE}/commerce/products/{productId}`]: { body: () => ({ name: 'Renamed' }) },
  [`POST ${OFFICE}/commerce/products/{productId}/variants`]: {
    body: () => ({ sku: 'NEW-2', options: { Size: 'L' }, priceMinor: 100 }),
  },
  [`PATCH ${OFFICE}/commerce/variants/{variantId}`]: { body: () => ({ priceMinor: 200 }) },
  [`POST ${OFFICE}/commerce/products/{productId}/images/upload-url`]: {
    body: (ids) => ({ contentType: 'image/jpeg', bytes: 1000, variantId: ids.variantId }),
  },
  [`POST ${OFFICE}/commerce/products/{productId}/images`]: {
    body: (ids) => ({ storageKey: ids.imageUploadKey, variantId: ids.variantId }),
  },
  [`PATCH ${OFFICE}/commerce/products/{productId}/images/order`]: {
    body: (ids) => ({ imageIds: [ids.imageId] }),
  },
  [`PATCH ${OFFICE}/commerce/products/{productId}/images/{imageId}`]: {
    body: (ids) => ({ alt: 'Front', variantId: ids.variantId }),
  },
  [`POST ${OFFICE}/commerce/variants/{variantId}/stock/adjust`]: {
    body: () => ({ delta: 1, note: 'Count' }),
  },
  [`POST ${OFFICE}/commerce/variants/{variantId}/stock/receive`]: { body: () => ({ quantity: 1 }) },
  [`POST ${OFFICE}/commerce/customers`]: { body: () => ({ name: 'New' }) },
  [`PATCH ${OFFICE}/commerce/customers/{customerId}`]: { body: () => ({ name: 'Renamed' }) },
  [`POST ${OFFICE}/commerce/orders`]: {
    body: (ids) => ({
      customerId: ids.customerId,
      items: [{ variantId: ids.variantId, quantity: 1 }],
    }),
  },
  [`POST ${OFFICE}/commerce/orders/{orderId}/status`]: { body: () => ({ status: 'confirmed' }) },
  [`POST ${OFFICE}/commerce/orders/{orderId}/cancel`]: { body: () => ({ reason }) },

  // Files
  [`POST ${OFFICE}/files`]: {
    body: (ids) => ({
      title: 'New',
      clientId: ids.clientId,
      stageId: ids.stageId,
      fields: { permit_no: 'A-1' },
    }),
  },
  [`PATCH ${OFFICE}/files/{fileId}`]: {
    body: (ids) => ({ title: 'Renamed', clientId: ids.clientId }),
  },
  [`POST ${OFFICE}/files/{fileId}/move-stage`]: {
    body: (ids) => ({ toStageId: ids.nextStageId, fields: { permit_no: 'A-1' } }),
  },
  [`POST ${OFFICE}/modules/ops_files/stages`]: { body: () => ({ key: 'new', name: 'New' }) },
  [`PATCH ${OFFICE}/modules/ops_files/stages/{stageId}`]: { body: () => ({ name: 'Renamed' }) },
  [`PUT ${OFFICE}/modules/ops_files/stages/reorder`]: {
    body: (ids) => ({ stageIds: [ids.nextStageId, ids.stageId] }),
  },
  [`PUT ${OFFICE}/modules/ops_files/transitions`]: {
    body: (ids) => ({
      transitions: [{ fromStageId: ids.stageId, toStageId: ids.nextStageId }],
    }),
  },
  [`PUT ${OFFICE}/modules/ops_files/stages/{stageId}/required-fields`]: {
    body: () => ({ fieldKeys: ['permit_no'] }),
  },

  // Invoices
  [`POST ${OFFICE}/invoice-templates`]: {
    body: (ids) => ({ name: 'New', code: 'NEW', sourceTemplateId: ids.templateId }),
  },
  [`PATCH ${OFFICE}/invoice-templates/{templateId}`]: {
    body: (ids) => ({ name: 'Renamed', numberSeriesId: ids.seriesId }),
  },
  [`POST ${OFFICE}/invoice-number-series`]: {
    body: () => ({ name: 'New', prefix: 'NEW', resetPeriod: 'yearly' }),
  },
  [`PATCH ${OFFICE}/invoice-number-series/{seriesId}`]: { body: () => ({ name: 'Renamed' }) },
  [`PUT ${OFFICE}/invoice-templates/{templateId}/draft`]: {
    body: (_ids, { template }) => template,
  },
  [`POST ${OFFICE}/invoice-templates/{templateId}/publish`]: {
    body: (_ids, { template }) => ({ lockVersion: template.lockVersion }),
  },
  [`PUT ${OFFICE}/invoice-templates/{templateId}/numbering`]: {
    body: () => ({
      draft: { format: 'D-{SEQ}', resetPeriod: 'never' },
      issued: { format: 'I-{YYYY}-{SEQ}', resetPeriod: 'yearly' },
    }),
  },
  [`POST ${OFFICE}/invoices`]: {
    body: (ids) => ({
      templateId: ids.fileTemplateId,
      fileId: ids.fileId,
      clientId: ids.clientId,
    }),
  },
  [`PUT ${OFFICE}/invoices/{invoiceId}`]: {
    params: onDraft,
    body: (ids, { draft }) => ({
      ...invoiceBody(draft),
      clientId: ids.clientId,
      issueDate: null,
    }),
  },
  [`POST ${OFFICE}/invoices/{invoiceId}/preview`]: {
    params: onDraft,
    body: (ids, { draft }) => ({
      ...invoiceBody(draft),
      clientId: ids.clientId,
      issueDate: null,
    }),
  },
  [`GET ${OFFICE}/invoices/{invoiceId}/template-upgrade`]: { params: onDraft },
  [`POST ${OFFICE}/invoices/{invoiceId}/template-upgrade`]: {
    params: onDraft,
    body: (_ids, { draft }) => ({ lockVersion: draft.lockVersion }),
  },
  [`POST ${OFFICE}/invoices/{invoiceId}/issue`]: {
    params: onDraft,
    body: (_ids, { draft }) => ({ lockVersion: draft.lockVersion }),
  },
  [`POST ${OFFICE}/invoices/{invoiceId}/void`]: {
    body: (_ids, { issued }) => ({ lockVersion: issued.lockVersion, reason }),
  },
  [`POST ${OFFICE}/invoices/{invoiceId}/revisions/preview`]: {
    body: (_ids, { issued }) => invoiceBody(issued),
  },
  [`POST ${OFFICE}/invoices/{invoiceId}/revisions`]: {
    body: (_ids, { issued }) => ({ ...invoiceBody(issued), reason }),
  },

  // Money
  [`POST ${OFFICE}/finances/clients/{clientId}/payments`]: {
    body: (ids) => ({
      amountMinor: 100,
      paidOn: today,
      methodId: ids.methodId,
      fileId: ids.fileId,
    }),
  },
  [`POST ${OFFICE}/finances/payments/{paymentId}/void`]: { body: () => ({ reason }) },
  [`POST ${OFFICE}/finances/payment-methods`]: { body: () => ({ name: 'New' }) },
  [`POST ${OFFICE}/finances/payment-methods/reorder`]: {
    body: (ids, { otherMethodIds }) => ({ ids: [ids.methodId, ...otherMethodIds] }),
  },
  [`PATCH ${OFFICE}/finances/payment-methods/{methodId}`]: { body: () => ({ name: 'Renamed' }) },
  [`POST ${OFFICE}/finances/clients/{clientId}/adjustments`]: {
    body: () => ({ amountMinor: 100, reason }),
  },
  [`POST ${OFFICE}/wallets`]: { body: (ids) => ({ ownerMembershipId: ids.membershipId }) },
  [`POST ${OFFICE}/wallets/{walletId}/settlements`]: {
    body: () => ({ kind: 'return', amountMinor: 1 }),
  },
  [`POST ${OFFICE}/wallets/{walletId}/adjustments`]: { body: () => ({ amountMinor: 100, reason }) },
  [`POST ${OFFICE}/requisitions`]: {
    body: (ids) => ({
      walletId: ids.walletId,
      fileId: ids.fileId,
      amountMinor: 100,
      purpose: 'Fee',
    }),
  },
  [`POST ${OFFICE}/requisitions/{requisitionId}/approve`]: { body: () => ({}) },
  [`POST ${OFFICE}/requisitions/{requisitionId}/reject`]: { body: () => ({ reason }) },
  [`POST ${OFFICE}/expense-categories`]: { body: () => ({ name: 'New', token: 'NEW' }) },
  [`PATCH ${OFFICE}/expense-categories/{categoryId}`]: { body: () => ({ name: 'Renamed' }) },
  [`POST ${OFFICE}/expenses`]: {
    body: (ids) => ({
      walletId: ids.walletId,
      categoryId: ids.categoryId,
      fileId: ids.fileId,
      clientId: ids.clientId,
      amountMinor: 100,
      description: 'Fee',
    }),
  },
  [`GET ${OFFICE}/expenses/group-totals`]: { fixedQuery: 'groupBy=month' },
  [`GET ${OFFICE}/requisitions/group-totals`]: { fixedQuery: 'groupBy=month' },
  [`GET ${OFFICE}/finances/payments/group-totals`]: { fixedQuery: 'groupBy=month' },
  [`GET ${OFFICE}/expenses/totals`]: { query: ['fileId'] },
  [`POST ${OFFICE}/expenses/{expenseId}/void`]: { body: () => ({ reason }) },
  [`POST ${OFFICE}/expenses/{expenseId}/receipts/upload-url`]: {
    body: () => ({ contentType: 'image/jpeg', bytes: 1000 }),
  },
  [`POST ${OFFICE}/expenses/{expenseId}/receipts`]: {
    body: (ids) => ({ storageKey: ids.receiptUploadKey }),
  },

  // Open to visitors: only the guard test sends these
  'POST /api/storefront/v1/checkout': {
    body: (ids) => ({
      customer: { name: 'Rahim', phone: '01700000000' },
      address: 'Road 1',
      district: 'Dhaka',
      lines: [{ variantId: ids.variantId, quantity: 1 }],
    }),
  },
  'POST /t/{tenantSlug}/invitations/accept': {
    body: () => ({ token: 'none', name: 'Rahim', password: 'StrongPassword#2026!' }),
  },
  'POST /t/{tenantSlug}/auth/login': {
    body: () => ({ email: 'nobody@alpha.test', password: 'StrongPassword#2026!' }),
  },
  'POST /t/{tenantSlug}/auth/two-factor': { body: () => ({ code: '000000' }) },
  'POST /t/{tenantSlug}/auth/forgot-password': { body: () => ({ email: 'nobody@alpha.test' }) },
  'POST /t/{tenantSlug}/auth/reset-password': {
    body: () => ({ token: 'none', password: 'StrongPassword#2026!' }),
  },

  // Platform only
  'POST /platform/admins': { body: () => ({ email: 'new@qrew.test', roleKey: 'platform_admin' }) },
  'PATCH /platform/security-settings': { body: () => ({ requirePlatformMfa: true }) },
  'PATCH /platform/admins/{assignmentId}/status': { body: () => ({ status: 'revoked' }) },
  'PATCH /platform/tenants/{tenantId}/status': { body: () => ({ status: 'active' }) },
  'POST /platform/subscription-plans': {
    body: () => ({
      name: 'New',
      currency: 'BDT',
      monthlyPriceMinor: 100,
      annualPriceMinor: 1000,
    }),
  },
  'PATCH /platform/subscription-plans/{planId}': { body: () => ({ name: 'Renamed' }) },
  'PUT /platform/tenants/{tenantId}/modules': {
    body: () => ({ granted: ACTIVE_OFFICE_MODULE_KEYS }),
  },
  'PUT /platform/tenants/{tenantId}/labels': { body: () => ({ expectedVersion: 0, labels: {} }) },
  [`PUT /platform${OFFICE}/modules`]: {
    body: () => ({
      granted: ACTIVE_OFFICE_MODULE_KEYS,
      enabled: ACTIVE_OFFICE_MODULE_KEYS,
    }),
  },
  [`PUT /platform${OFFICE}/currency`]: { body: () => ({ currency: 'BDT' }) },
};

/** Path parameters that are not record ids. */
const LITERALS: Ids = { moduleKey: 'orders', versionNo: '1', revisionNo: '0' };

/** Parts of a body whose ids belong to the document itself, not to records. */
const OWN_ID_SPACE = new Set(['document', 'headerValues']);

const HOW = 'in tests/helpers/route-requests.ts';

export function requestFor(route: ApiRoute): RouteRequest {
  const key = route.name.replace('/api/v1', '');
  const entry = REQUESTS[key] ?? REQUESTS[key.replace(' /platform', ' ')];
  if (route.body && !entry?.body) {
    throw new Error(`${route.name} takes a body: add a valid one for '${key}' to REQUESTS ${HOW}.`);
  }
  return entry ?? {};
}

/** Entries that no longer match a route. */
export function unusedRequests(routes: readonly ApiRoute[]): string[] {
  const names = new Set(routes.map((route) => route.name.replace('/api/v1', '')));
  return Object.keys(REQUESTS).filter(
    (key) => !names.has(key) && !names.has(key.replace(' /', ' /platform/')),
  );
}

/** Which record a path parameter stands for, or `null` when it is a fixed value. */
export function idNameOf(route: ApiRoute, param: string): string | null {
  if (param in LITERALS) return null;
  const inTenant = !route.path.includes('{officeId}');
  if (param === 'roleId' && inTenant) return 'tenantRoleId';
  return requestFor(route).params?.[param] ?? param;
}

export function urlFor(route: ApiRoute, ids: Ids): string {
  const path = route.path.replace(/\{(\w+)\}/g, (_match, param: string) => {
    const name = idNameOf(route, param);
    const value = name === null ? LITERALS[param] : ids[name];
    if (!value) {
      throw new Error(
        `${route.name} has the path parameter '${param}' that no test record fills: create one in ` +
          'tests/helpers/isolation-world.ts and return its id under that name.',
      );
    }
    return value;
  });
  const { query: idNames = [], fixedQuery } = requestFor(route);
  const query = idNames.map((name) => `${name}=${ids[name]}`);
  if (fixedQuery) query.push(fixedQuery);
  return query.length > 0 ? `${path}?${query.join('&')}` : path;
}

/** The body, and the names of the ids it used. */
export function bodyFor(route: ApiRoute, ids: Ids, extras: Extras) {
  const used = new Set<string>();
  const recording = new Proxy(ids, {
    get(target, name: string) {
      const value = target[name];
      if (!value) throw new Error(`${route.name}: its body uses the unknown id '${name}'.`);
      used.add(name);
      return value;
    },
  });
  const body = route.body ? requestFor(route).body?.(recording, extras) : undefined;
  return { body, used: [...used] };
}

/** Ids the route accepts in its body that the test's body leaves out, so nothing would swap them. */
export function missingIds(
  schema: Schema,
  value: unknown,
  resolve: (schema: Schema) => Schema,
  at = 'body',
): string[] {
  const actual = resolve(schema);
  const variants = [...(actual.anyOf ?? []), ...(actual.oneOf ?? []), ...(actual.allOf ?? [])];
  if (variants.length > 0) {
    return variants.flatMap((variant) => missingIds(variant, value, resolve, at));
  }
  if (isId(actual)) return typeof value === 'string' ? [] : [at];
  if (actual.items) return missingIds(actual.items, (value as unknown[])?.[0], resolve, `${at}[]`);
  return Object.entries(actual.properties ?? {}).flatMap(([name, property]) =>
    OWN_ID_SPACE.has(name)
      ? []
      : missingIds(
          property,
          (value as Record<string, unknown> | undefined)?.[name],
          resolve,
          `${at}.${name}`,
        ),
  );
}
