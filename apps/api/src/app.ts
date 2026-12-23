import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { HealthResponseSchema, LivenessResponseSchema } from '@qrew/contracts';
import { Scalar } from '@scalar/hono-api-reference';
import { sql } from 'drizzle-orm';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import { requestId } from 'hono/request-id';
import { routePath } from 'hono/route';
import { secureHeaders } from 'hono/secure-headers';
import { ZodError } from 'zod';
import type { AppContainer } from './composition/container.js';
import {
  createAuthRouter,
  createCsrfOriginMiddleware,
  resolveClientIp,
  resolveForwardedIp,
} from './modules/authn/index.js';
import {
  type AuthzEnvVariables,
  createAccessContextRouter,
  createAccessSnapshotRouter,
  createAuthzRoleRouter,
  createPlatformOfficeRoleRouter,
} from './modules/authz/index.js';
import {
  createAnalyticsRouter,
  createCommerceRouter,
  createCustomerRouter,
  createOrderRouter,
  createPlatformFieldRouter,
  createPlatformSettingsRouter,
  createProductImageRouter,
  createProductRouter,
  createRequireGrantedModule,
  createSettingsRouter,
  createStockRouter,
  createStorefrontRouter,
  STOREFRONT_PATH,
} from './modules/commerce/index.js';
import { createFilesRouter, createPlatformFileStagesRouter } from './modules/files/index.js';
import {
  createFinancesRouter,
  createPlatformPaymentMethodRouter,
} from './modules/finances/index.js';
import {
  createInvoicesRouter,
  createInvoiceTemplatesRouter,
  createPlatformInvoiceTemplatesRouter,
} from './modules/invoices/index.js';
import { createPlatformAdminRouter } from './modules/platform-admin/index.js';
import {
  createOfficeConfigRouter,
  createPlatformModuleRouter,
  createPublicHostRouter,
  createTenancyRouter,
} from './modules/tenancy/index.js';
import {
  createExpenseRouter,
  createPlatformExpenseCategoryRouter,
  createReceiptRouter,
  createWalletRouter,
} from './modules/wallets/index.js';
import { AppError, BadRequestError, PayloadTooLargeError } from './shared/errors.js';
import { openApiDefaultHook } from './shared/openapi.js';
import { rejectNulCharacters } from './shared/reject-nul-characters.js';
import { runWithRequestCache } from './shared/request-cache.js';

/** Larger than any JSON payload the API accepts. */
const MAX_BODY_BYTES = 1024 * 1024;
const SAFE_REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveRequestId(raw: unknown): string {
  return typeof raw === 'string' && SAFE_REQUEST_ID_RE.test(raw) ? raw : 'unknown';
}

function validUuid(value: unknown): string | undefined {
  return typeof value === 'string' && UUID_RE.test(value) ? value : undefined;
}

function resolveRouteTemplate(c: Context<{ Variables: AuthzEnvVariables }>): string {
  try {
    const matched = routePath(c);
    return matched?.startsWith('/') ? matched : 'unknown';
  } catch {
    return 'unknown';
  }
}

function resolveTenantAndOffice(c: Context<{ Variables: AuthzEnvVariables }>): {
  tenantId?: string;
  officeId?: string;
} {
  const decision = c.get('authzDecision');
  let tenantId: string | undefined;
  let officeId: string | undefined;

  if (decision?.scope.kind === 'tenant') {
    tenantId = decision.scope.tenantId;
  } else if (decision?.scope.kind === 'office') {
    tenantId = decision.scope.tenantId;
    officeId = decision.scope.officeId;
  }

  const storefront = c.get('storefront' as never) as
    | { tenantId?: unknown; officeId?: unknown }
    | undefined;
  if (storefront) {
    tenantId ??= validUuid(storefront.tenantId);
    officeId ??= validUuid(storefront.officeId);
  }

  tenantId ??= validUuid(c.req.param('tenantId'));
  officeId ??= validUuid(c.req.param('officeId'));

  return { tenantId, officeId };
}

/**
 * Liveness for the platform health check. It must not query PostgreSQL: on Neon's Free plan the
 * database sleeps after 5 idle minutes, and a database ping every few seconds would keep it awake
 * around the clock and use up the monthly compute allowance. `/api/health` still checks the database.
 */
const livenessRoute = createRoute({
  method: 'get',
  path: '/api/health/live',
  tags: ['System'],
  summary: 'Check that the API process answers (no database query)',
  responses: {
    200: {
      content: { 'application/json': { schema: LivenessResponseSchema } },
      description: 'Process alive',
    },
  },
});

const healthRoute = createRoute({
  method: 'get',
  path: '/api/health',
  tags: ['System'],
  summary: 'Check API and PostgreSQL readiness',
  responses: {
    200: {
      content: { 'application/json': { schema: HealthResponseSchema } },
      description: 'Service healthy',
    },
    503: {
      content: { 'application/json': { schema: HealthResponseSchema } },
      description: 'Service degraded',
    },
  },
});

export function createApp(container: AppContainer): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const app = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });

  app.use('*', requestId());
  // Module lookups are loaded once per request (`shared/request-cache.ts`).
  app.use('*', (_c, next) => runWithRequestCache(next));
  app.use('*', async (c, next) => {
    await next();
    if (c.res.status !== 500) return;
    const err = c.error ?? c.get('caughtError') ?? new Error('HTTP 500 response');
    const { tenantId, officeId } = resolveTenantAndOffice(c);
    container.errorTracker.captureException(err, {
      requestId: resolveRequestId(c.get('requestId')),
      route: resolveRouteTemplate(c),
      method: c.req.method,
      statusCode: 500,
      ...(tenantId ? { tenantId } : {}),
      ...(officeId ? { officeId } : {}),
    });
  });
  app.use(
    '*',
    secureHeaders(
      container.env.NODE_ENV === 'production'
        ? {
            contentSecurityPolicy: {
              defaultSrc: ["'self'"],
              baseUri: ["'self'"],
              objectSrc: ["'none'"],
              frameAncestors: ["'none'"],
            },
          }
        : undefined,
    ),
  );

  const isClientOrigin = (origin: string) => container.clientOrigins.isActiveOrigin(origin);
  const adminCors = cors({
    origin: async (origin) =>
      origin === container.env.WEB_PUBLIC_ORIGIN || (await isClientOrigin(origin)) ? origin : null,
    allowHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Qrew-RSC-Prefetch'],
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    credentials: true,
  });
  // The Storefront API answers its own origins, without credentials.
  app.use('/api/*', (c, next) =>
    c.req.path.startsWith(`${STOREFRONT_PATH}/`) ? next() : adminCors(c, next),
  );

  app.use(
    '/api/v1/*',
    createCsrfOriginMiddleware(
      [container.env.WEB_PUBLIC_ORIGIN, container.env.API_INTERNAL_URL],
      isClientOrigin,
    ),
  );

  app.use('*', async (c, next) => {
    const start = Date.now();
    await next();
    const durationMs = Date.now() - start;
    container.logger.info(
      {
        requestId: c.get('requestId'),
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        durationMs,
      },
      'http_request',
    );
  });

  // Ahead of anything that reads the body.
  app.use(
    '/api/*',
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: () => {
        throw new PayloadTooLargeError();
      },
    }),
  );
  app.use('/api/*', rejectNulCharacters);

  app.onError((error, c) => {
    const reqId = c.get('requestId') ?? 'unknown';
    // Anyone can send a broken body to the Storefront API; that is not an internal error.
    const err =
      error instanceof HTTPException &&
      error.status === 400 &&
      c.req.path.startsWith(`${STOREFRONT_PATH}/`)
        ? new BadRequestError('MALFORMED_REQUEST', 'The request body is not valid JSON')
        : error;

    if (err instanceof AppError) {
      if (err.statusCode >= 500) {
        container.logger.error({ requestId: reqId, err }, err.message);
      } else {
        container.logger.warn(
          { requestId: reqId, code: err.code, statusCode: err.statusCode },
          err.message,
        );
      }

      return c.json(
        {
          error: {
            code: err.code,
            message: err.exposeMessage ? err.message : 'An internal error occurred',
            ...(err.details ? { details: [...err.details] } : {}),
            ...(err.exposeMessage && err.extra ? err.extra : {}),
            requestId: reqId,
          },
        },
        err.statusCode as 400 | 401 | 403 | 404 | 409 | 413 | 422 | 429 | 500,
      );
    }

    if (err instanceof ZodError) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Request validation failed',
            details: err.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
              code: issue.code,
            })),
            requestId: reqId,
          },
        },
        422,
      );
    }

    container.logger.error({ requestId: reqId, err }, 'unhandled_api_error');
    return c.json(
      {
        error: {
          code: 'INTERNAL_ERROR',
          message: 'An unexpected internal error occurred',
          requestId: reqId,
        },
      },
      500,
    );
  });

  app.notFound((c) => {
    const reqId = c.get('requestId') ?? 'unknown';
    return c.json(
      {
        error: {
          code: 'NOT_FOUND',
          message: `Route not found: ${c.req.method} ${c.req.path}`,
          requestId: reqId,
        },
      },
      404,
    );
  });

  app.openapi(livenessRoute, (c) =>
    c.json({ status: 'ok' as const, timestamp: new Date().toISOString() }, 200),
  );

  app.openapi(healthRoute, async (c) => {
    let dbConnected = false;
    try {
      await container.db.execute(sql`SELECT 1`);
      dbConnected = true;
    } catch (error) {
      container.logger.error({ err: error }, 'health_check_db_failed');
    }

    return c.json(
      {
        status: dbConnected ? ('ok' as const) : ('degraded' as const),
        timestamp: new Date().toISOString(),
        database: dbConnected ? ('connected' as const) : ('disconnected' as const),
      },
      dbConnected ? 200 : 503,
    );
  });

  // Mount module routers
  app.route(
    '/',
    createStorefrontRouter({
      authenticateStorefront: container.authenticateStorefront,
      getStorefrontCatalog: container.getStorefrontCatalog,
      listStorefrontProducts: container.listStorefrontProducts,
      getStorefrontProduct: container.getStorefrontProduct,
      storefrontCheckout: container.storefrontCheckout,
      trustedProxyHops: container.env.STOREFRONT_TRUSTED_PROXY_HOPS,
      logger: container.logger,
    }),
  );
  app.route(
    '/',
    createAuthRouter(container.auth, container.sessionResolver, container.logger, {
      trustedProxyHops: container.env.TRUSTED_PROXY_HOPS,
      proxySharedSecret: container.env.PROXY_SHARED_SECRET,
    }),
  );
  app.route(
    '/',
    createAccessContextRouter(container.sessionResolver, container.authorizationEngine),
  );
  app.route(
    '/',
    createAccessSnapshotRouter({
      sessionResolver: container.sessionResolver,
      actorSessionResolver: container.actorSessionResolver,
      getAccessSnapshot: container.getAccessSnapshot,
    }),
  );
  app.route(
    '/',
    createAuthzRoleRouter({
      actorSessionResolver: container.actorSessionResolver,
      authorizationEngine: container.authorizationEngine,
      listPermissions: container.listPermissions,
      listTenantRoles: container.listTenantRoles,
      listOfficeRoles: container.listOfficeRoles,
      createCustomRole: container.createCustomRole,
      updateCustomRole: container.updateCustomRole,
      deleteCustomRole: container.deleteCustomRole,
      listTenantAuditLogs: container.listTenantAuditLogs,
      listOfficeAuditLogs: container.listOfficeAuditLogs,
    }),
  );
  app.route(
    '/',
    createPublicHostRouter({
      clientDomains: container.clientDomains,
      // Through the client app's proxy the caller is proven by its secret; a direct call is not.
      resolveCallerIp: (headers) =>
        resolveClientIp(headers, {
          trustedProxyHops: container.env.TRUSTED_PROXY_HOPS,
          proxySharedSecret: container.env.PROXY_SHARED_SECRET,
        }) ?? resolveForwardedIp(headers, container.env.STOREFRONT_TRUSTED_PROXY_HOPS),
    }),
  );
  app.route(
    '/',
    createTenancyRouter({
      isProduction: container.env.NODE_ENV === 'production',
      enableRateLimit: container.enableRateLimit,
      rateLimitNow: container.rateLimitNow,
      resolveCallerIp: (headers) =>
        resolveClientIp(headers, {
          trustedProxyHops: container.env.TRUSTED_PROXY_HOPS,
          proxySharedSecret: container.env.PROXY_SHARED_SECRET,
        }),
      sessionResolver: container.sessionResolver,
      actorSessionResolver: container.actorSessionResolver,
      authorizationEngine: container.authorizationEngine,
      createTenant: container.createTenant,
      listUserTenants: container.listUserTenants,
      getTenantSummary: container.getTenantSummary,
      createOffice: container.createOffice,
      listOffices: container.listOffices,
      listAccessibleOffices: container.listAccessibleOffices,
      getOfficeDetail: container.getOfficeDetail,
      updateOffice: container.updateOffice,
      assignOfficeOwner: container.assignOfficeOwner,
      transferOfficeOwnership: container.transferOfficeOwnership,
      addTenantMemberToOffice: container.addTenantMemberToOffice,
      listAssignableOfficeRoles: container.listAssignableOfficeRoles,
      createInvitation: container.createInvitation,
      listInvitations: container.listInvitations,
      revokeInvitation: container.revokeInvitation,
      getTenantPortalSummary: container.getTenantPortalSummary,
      previewTenantInvitation: container.previewTenantInvitation,
      acceptTenantInvitation: container.acceptTenantInvitation,
      memberLogin: container.memberLogin,
      verifyMemberTwoFactor: container.verifyMemberTwoFactor,
      memberLogout: container.memberLogout,
      requestMemberPasswordReset: container.requestMemberPasswordReset,
      resetMemberPassword: container.resetMemberPassword,
      resolvePortalAccessContext: container.resolvePortalAccessContext,
      listTenantMembers: container.listTenantMembers,
      updateMemberRole: container.updateMemberRole,
      updateMemberStatus: container.updateMemberStatus,
      deleteMemberPermanently: container.deleteMemberPermanently,
      attachMemberCustomRole: container.attachMemberCustomRole,
      detachMemberCustomRole: container.detachMemberCustomRole,
      transferOwnership: container.transferOwnership,
      assignOfficeMember: container.assignOfficeMember,
      listOfficeMembers: container.listOfficeMembers,
      updateOfficeAssignment: container.updateOfficeAssignment,
      attachOfficeCustomRole: container.attachOfficeCustomRole,
      detachOfficeCustomRole: container.detachOfficeCustomRole,
    }),
  );
  app.route(
    '/',
    createCommerceRouter({
      actorSessionResolver: container.actorSessionResolver,
      authorizationEngine: container.authorizationEngine,
      getOfficeSummary: container.getOfficeSummary,
      listOfficeModules: container.listOfficeModules,
      listFieldDefinitions: container.listFieldDefinitions,
      createFieldDefinition: container.createFieldDefinition,
      updateFieldDefinition: container.updateFieldDefinition,
      retireFieldDefinition: container.retireFieldDefinition,
    }),
  );
  app.route(
    '/',
    createProductRouter({
      actorSessionResolver: container.actorSessionResolver,
      authorizationEngine: container.authorizationEngine,
      listProducts: container.listProducts,
      getProduct: container.getProduct,
      createProduct: container.createProduct,
      updateProduct: container.updateProduct,
      archiveProduct: container.archiveProduct,
      addVariant: container.addVariant,
      updateVariant: container.updateVariant,
      archiveVariant: container.archiveVariant,
    }),
  );
  app.route(
    '/',
    createProductImageRouter({
      actorSessionResolver: container.actorSessionResolver,
      authorizationEngine: container.authorizationEngine,
      requestImageUpload: container.requestImageUpload,
      confirmProductImage: container.confirmProductImage,
      reorderProductImages: container.reorderProductImages,
      updateProductImage: container.updateProductImage,
      deleteProductImage: container.deleteProductImage,
    }),
  );
  app.route(
    '/',
    createCustomerRouter({
      actorSessionResolver: container.actorSessionResolver,
      authorizationEngine: container.authorizationEngine,
      listCustomers: container.listCustomers,
      getCustomer: container.getCustomer,
      createCustomer: container.createCustomer,
      updateCustomer: container.updateCustomer,
      archiveCustomer: container.archiveCustomer,
    }),
  );
  app.route(
    '/',
    createFilesRouter({
      actorSessionResolver: container.actorSessionResolver,
      authorizationEngine: container.authorizationEngine,
      sectionAccess: container.sectionAccess,
      getWorkflow: container.getFileWorkflow,
      createStage: container.createFileStage,
      updateStage: container.updateFileStage,
      reorderStages: container.reorderFileStages,
      retireStage: container.retireFileStage,
      replaceTransitions: container.replaceFileStageTransitions,
      setStageRequiredFields: container.setFileStageRequiredFields,
      listFiles: container.listFiles,
      getFile: container.getFile,
      createFile: container.createFile,
      updateFile: container.updateFile,
      moveFileStage: container.moveFileStage,
      completeFile: container.completeFile,
      cancelFile: container.cancelFile,
      archiveFile: container.archiveFile,
      listFileHistory: container.listFileHistory,
    }),
  );
  app.route(
    '/',
    createInvoiceTemplatesRouter({
      actorSessionResolver: container.actorSessionResolver,
      authorizationEngine: container.authorizationEngine,
      invoiceTemplates: container.invoiceTemplates,
      invoiceSeries: container.invoiceSeries,
    }),
  );
  app.route(
    '/',
    createOrderRouter({
      actorSessionResolver: container.actorSessionResolver,
      authorizationEngine: container.authorizationEngine,
      listOrders: container.listOrders,
      getOrder: container.getOrder,
      createOrder: container.createOrder,
      updateOrderStatus: container.updateOrderStatus,
      cancelOrder: container.cancelOrder,
    }),
  );
  app.route(
    '/',
    createSettingsRouter({
      actorSessionResolver: container.actorSessionResolver,
      getOfficeSettings: container.getOfficeSettings,
    }),
  );
  app.route(
    '/',
    createFinancesRouter({
      actorSessionResolver: container.actorSessionResolver,
      authorizationEngine: container.authorizationEngine,
      sectionAccess: container.sectionAccess,
      getClientLedger: container.getClientLedger,
      recordPayment: container.recordPayment,
      voidPayment: container.voidPayment,
      adjustLedger: container.adjustLedger,
      listBalances: container.listBalances,
      listPayments: container.listPayments,
      getFinanceSummary: container.getFinanceSummary,
      listPaymentMethods: container.listPaymentMethods,
      createPaymentMethod: container.createPaymentMethod,
      renamePaymentMethod: container.renamePaymentMethod,
      archivePaymentMethod: container.archivePaymentMethod,
      reorderPaymentMethods: container.reorderPaymentMethods,
    }),
  );
  app.route(
    '/',
    createStockRouter({
      actorSessionResolver: container.actorSessionResolver,
      authorizationEngine: container.authorizationEngine,
      adjustStock: container.adjustStock,
      receiveStock: container.receiveStock,
      listStockMovements: container.listStockMovements,
      listLowStock: container.listLowStock,
    }),
  );
  app.route(
    '/',
    createInvoicesRouter({
      actorSessionResolver: container.actorSessionResolver,
      authorizationEngine: container.authorizationEngine,
      ...container.invoices,
    }),
  );
  const walletGuardDeps = {
    actorSessionResolver: container.actorSessionResolver,
    authorizationEngine: container.authorizationEngine,
    officeModuleRepo: container.officeModuleRepo,
  };
  app.route('/', createWalletRouter({ ...walletGuardDeps, ...container.wallets }));
  app.route(
    '/',
    createExpenseRouter({
      ...walletGuardDeps,
      ...container.expenses,
      sectionAccess: container.sectionAccess,
    }),
  );
  app.route('/', createReceiptRouter({ ...walletGuardDeps, ...container.receipts }));
  app.route(
    '/',
    createAnalyticsRouter({
      actorSessionResolver: container.actorSessionResolver,
      authorizationEngine: container.authorizationEngine,
      getCommerceAnalytics: container.getCommerceAnalytics,
    }),
  );
  app.route(
    '/',
    createPlatformAdminRouter({
      sessionResolver: container.sessionResolver,
      authorizationEngine: container.authorizationEngine,
      getPlatformSummary: container.getPlatformSummary,
      provisionAdmin: container.provisionPlatformAdmin,
      listAdmins: container.listPlatformAdmins,
      updateAdminStatus: container.updatePlatformAdminStatus,
      listTenants: container.listPlatformTenants,
      listTenantOffices: container.listPlatformTenantOffices,
      updateTenantStatus: container.updatePlatformTenantStatus,
      updateSecuritySettings: container.updatePlatformSecuritySettings,
      listAuditLogs: container.listPlatformAuditLogs,
      listSubscriptionPlans: container.listSubscriptionPlans,
      getSubscriptionPlan: container.getSubscriptionPlan,
      listSubscriptionPlanTenants: container.listSubscriptionPlanTenants,
      createSubscriptionPlan: container.createSubscriptionPlan,
      updateSubscriptionPlan: container.updateSubscriptionPlan,
      deleteSubscriptionPlan: container.deleteSubscriptionPlan,
      resetSubscriptionPlans: container.resetSubscriptionPlans,
      tenantStats: container.tenancyRepo,
    }),
  );
  app.route(
    '/',
    createPlatformModuleRouter({
      sessionResolver: container.sessionResolver,
      authorizationEngine: container.authorizationEngine,
      getTenantModules: container.getPlatformTenantModules,
      updateTenantModules: container.updatePlatformTenantModules,
      getOfficeModules: container.getPlatformOfficeModules,
      updateOfficeModules: container.updatePlatformOfficeModules,
      getOfficeModuleConfig: container.getPlatformOfficeModuleConfig,
      updateOfficeModuleConfig: container.updatePlatformOfficeModuleConfig,
      getOfficeModuleSectionSwitches: container.getPlatformOfficeModuleSectionSwitches,
      updateOfficeModuleSectionSwitches: container.updatePlatformOfficeModuleSectionSwitches,
      getTenantLabels: container.getTenantLabels,
      updateTenantLabels: container.updateTenantLabels,
    }),
  );
  app.route(
    '/',
    createPlatformFieldRouter({
      sessionResolver: container.sessionResolver,
      authorizationEngine: container.authorizationEngine,
      listFieldDefinitions: container.listFieldDefinitions,
      createFieldDefinition: container.createFieldDefinition,
      updateFieldDefinition: container.updateFieldDefinition,
      retireFieldDefinition: container.retireFieldDefinition,
    }),
  );
  app.route(
    '/',
    createPlatformSettingsRouter({
      sessionResolver: container.sessionResolver,
      authorizationEngine: container.authorizationEngine,
      getPlatformOfficeCurrency: container.getPlatformOfficeCurrency,
      updateOfficeCurrency: container.updateOfficeCurrency,
    }),
  );
  app.route(
    '/',
    createPlatformInvoiceTemplatesRouter({
      sessionResolver: container.sessionResolver,
      authorizationEngine: container.authorizationEngine,
      officeModuleRepo: container.officeModuleRepo,
      invoiceTemplates: container.invoiceTemplates,
      invoiceSeries: container.invoiceSeries,
    }),
  );
  app.route(
    '/',
    createPlatformFileStagesRouter({
      sessionResolver: container.sessionResolver,
      authorizationEngine: container.authorizationEngine,
      officeModuleRepo: container.officeModuleRepo,
      getWorkflow: container.getFileWorkflow,
      createStage: container.createFileStage,
      updateStage: container.updateFileStage,
      reorderStages: container.reorderFileStages,
      retireStage: container.retireFileStage,
      replaceTransitions: container.replaceFileStageTransitions,
      setStageRequiredFields: container.setFileStageRequiredFields,
    }),
  );
  app.route(
    '/',
    createPlatformExpenseCategoryRouter({
      sessionResolver: container.sessionResolver,
      authorizationEngine: container.authorizationEngine,
      officeModuleRepo: container.officeModuleRepo,
      createCategory: container.expenses.createCategory,
      listCategories: container.expenses.listCategories,
      updateCategory: container.expenses.updateCategory,
      archiveCategory: container.expenses.archiveCategory,
    }),
  );
  app.route(
    '/',
    createPlatformOfficeRoleRouter({
      sessionResolver: container.sessionResolver,
      authorizationEngine: container.authorizationEngine,
      requireRolesGranted: createRequireGrantedModule(container.officeModuleRepo)('roles'),
      listPermissions: container.listPermissions,
      listOfficeRoles: container.listOfficeRoles,
      createCustomRole: container.createCustomRole,
      updateCustomRole: container.updateCustomRole,
      deleteCustomRole: container.deleteCustomRole,
    }),
  );
  app.route(
    '/',
    createPlatformPaymentMethodRouter({
      sessionResolver: container.sessionResolver,
      authorizationEngine: container.authorizationEngine,
      officeModuleRepo: container.officeModuleRepo,
      listPaymentMethods: container.listPaymentMethods,
      createPaymentMethod: container.createPaymentMethod,
      renamePaymentMethod: container.renamePaymentMethod,
      archivePaymentMethod: container.archivePaymentMethod,
      reorderPaymentMethods: container.reorderPaymentMethods,
    }),
  );
  app.route(
    '/',
    createOfficeConfigRouter({
      actorSessionResolver: container.actorSessionResolver,
      authorizationEngine: container.authorizationEngine,
      getOfficeModuleConfig: container.getOfficeModuleConfig,
      updateOfficeModuleConfig: container.updateOfficeModuleConfig,
      getEffectiveOfficeLabels: container.getEffectiveOfficeLabels,
      getTenantInterfaceLabels: container.getTenantInterfaceLabels,
      getClientOfficeConfigSections: container.getClientOfficeConfigSections,
    }),
  );

  app.doc('/api/openapi.json', {
    openapi: '3.1.0',
    info: {
      title: 'Qrew API',
      version: '0.1.0',
    },
  });

  if (container.env.NODE_ENV !== 'production') {
    app.get(
      '/api/docs',
      Scalar({
        url: '/api/openapi.json',
      }),
    );
  }

  return app;
}
