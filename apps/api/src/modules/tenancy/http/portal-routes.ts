import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  AcceptInvitationResponseDtoSchema,
  AcceptTenantInvitationRequestSchema,
  ApiErrorSchema,
  InvitationPreviewDtoSchema,
  SlugSchema,
  TenantMemberForgotPasswordRequestSchema,
  TenantMemberLoginRequestSchema,
  TenantMemberLoginResponseDtoSchema,
  TenantMemberResetPasswordRequestSchema,
  TenantMemberTwoFactorRequestSchema,
  TenantPortalAccessContextDtoSchema,
  TenantPortalSummaryDtoSchema,
} from '@qrew/contracts';
import type { Context } from 'hono';
import { RateLimitError } from '../../../shared/errors.js';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import { FixedWindowRateLimiter } from '../../../shared/rate-limiter.js';
import type { ActorSessionResolverPort, AuthzEnvVariables } from '../../authz/index.js';
import type { AcceptTenantInvitationUseCase } from '../application/accept-invitation.js';
import type {
  GetTenantPortalSummaryUseCase,
  MemberLoginUseCase,
  MemberLogoutUseCase,
  RequestMemberPasswordResetUseCase,
  ResetMemberPasswordUseCase,
  ResolveTenantPortalAccessContextUseCase,
  TenantPortalAccessContext,
  VerifyMemberTwoFactorUseCase,
} from '../application/member-auth.js';
import type { PreviewTenantInvitationUseCase } from '../application/preview-tenant-invitation.js';
import {
  buildClearMemberSessionCookie,
  buildMemberSessionCookie,
  extractCookieValue,
  MEMBER_SESSION_COOKIE_NAME,
} from '../infrastructure/member-session.js';

const FIFTEEN_MINUTES_MS = 15 * 60_000;
const ONE_HOUR_MS = 60 * 60_000;

export const PORTAL_AUTH_RATE_LIMITS = {
  login: {
    perTenantEmail: { limit: 5, windowMs: FIFTEEN_MINUTES_MS },
    perIp: { limit: 20, windowMs: FIFTEEN_MINUTES_MS },
  },
  twoFactor: {
    perIp: { limit: 10, windowMs: FIFTEEN_MINUTES_MS },
  },
  forgotPassword: {
    perTenantEmail: { limit: 3, windowMs: ONE_HOUR_MS },
    perIp: { limit: 10, windowMs: ONE_HOUR_MS },
  },
  resetPassword: {
    perIp: { limit: 10, windowMs: FIFTEEN_MINUTES_MS },
  },
  acceptInvitation: {
    perIp: { limit: 10, windowMs: FIFTEEN_MINUTES_MS },
  },
} as const;

const TenantSlugParamsSchema = z.object({
  tenantSlug: SlugSchema,
});

const PreviewInvitationQuerySchema = z.object({
  token: z.string().trim().min(1).max(512),
});

function toPortalAccessContextDto(ctx: TenantPortalAccessContext) {
  return {
    actorKind: ctx.actorKind,
    canReturnToUniversalHub: ctx.canReturnToUniversalHub,
    tenant: {
      id: ctx.tenant.id,
      name: ctx.tenant.name,
      slug: ctx.tenant.slug,
      status: ctx.tenant.status,
      createdAt: ctx.tenant.createdAt.toISOString(),
      roleKey: ctx.tenant.roleKey,
      membershipStatus: ctx.tenant.membershipStatus,
    },
    membership: {
      id: ctx.membership.id,
      userId: ctx.membership.userId,
      email: ctx.membership.email,
      name: ctx.membership.name,
      accountType: ctx.membership.accountType,
      roleId: ctx.membership.roleId,
      roleKey: ctx.membership.roleKey,
      roleName: ctx.membership.roleName,
      customRoles: [...ctx.membership.customRoles],
      permissions: [...ctx.membership.permissions],
    },
    entryScope: ctx.entryScope,
    defaultOfficeId: ctx.defaultOfficeId,
    defaultRedirectPath: ctx.defaultRedirectPath,
  };
}

const getTenantPortalSummaryRoute = createRoute({
  method: 'get',
  path: '/api/v1/t/{tenantSlug}',
  tags: ['Tenant Portal'],
  summary: 'Resolve tenant portal summary by slug',
  request: { params: TenantSlugParamsSchema },
  responses: {
    200: {
      content: { 'application/json': { schema: TenantPortalSummaryDtoSchema } },
      description: 'Tenant summary',
    },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

const previewInvitationRoute = createRoute({
  method: 'get',
  path: '/api/v1/t/{tenantSlug}/invitations/preview',
  tags: ['Tenant Portal'],
  summary: 'Preview a tenant invitation token scoped to a tenant sub-platform',
  request: {
    params: TenantSlugParamsSchema,
    query: PreviewInvitationQuerySchema,
  },
  responses: {
    200: {
      content: { 'application/json': { schema: InvitationPreviewDtoSchema } },
      description: 'Invitation preview',
    },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

const acceptTenantInvitationRoute = createRoute({
  method: 'post',
  path: '/api/v1/t/{tenantSlug}/invitations/accept',
  tags: ['Tenant Portal'],
  summary: 'Create a tenant-local member account from an email invitation link',
  request: {
    params: TenantSlugParamsSchema,
    body: { content: { 'application/json': { schema: AcceptTenantInvitationRequestSchema } } },
  },
  responses: {
    200: {
      content: { 'application/json': { schema: AcceptInvitationResponseDtoSchema } },
      description: 'Tenant-local account created and signed in',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Conflict' },
    422: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Validation error',
    },
    429: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Rate limited',
    },
  },
});

const memberLoginRoute = createRoute({
  method: 'post',
  path: '/api/v1/t/{tenantSlug}/auth/login',
  tags: ['Tenant Portal'],
  summary: 'Sign in to a company page with a tenant-local or linked universal account',
  request: {
    params: TenantSlugParamsSchema,
    body: { content: { 'application/json': { schema: TenantMemberLoginRequestSchema } } },
  },
  responses: {
    200: {
      content: { 'application/json': { schema: TenantMemberLoginResponseDtoSchema } },
      description: 'Tenant session established, or a two-factor code is required',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Invalid credentials',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Inactive' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    429: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Rate limited',
    },
  },
});

const memberTwoFactorRoute = createRoute({
  method: 'post',
  path: '/api/v1/t/{tenantSlug}/auth/two-factor',
  tags: ['Tenant Portal'],
  summary: 'Finish a company sign-in with a two-factor or backup code',
  request: {
    params: TenantSlugParamsSchema,
    body: { content: { 'application/json': { schema: TenantMemberTwoFactorRequestSchema } } },
  },
  responses: {
    200: {
      content: { 'application/json': { schema: TenantPortalAccessContextDtoSchema } },
      description: 'Tenant session established',
    },
    400: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Too many attempts on this challenge, or a malformed code',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Wrong code or expired challenge',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Inactive' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    429: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Locked' },
  },
});

const memberLogoutRoute = createRoute({
  method: 'post',
  path: '/api/v1/t/{tenantSlug}/auth/logout',
  tags: ['Tenant Portal'],
  summary: 'Sign out of the tenant-local member session',
  request: { params: TenantSlugParamsSchema },
  responses: {
    200: {
      content: { 'application/json': { schema: z.object({ signedOut: z.literal(true) }) } },
      description: 'Signed out',
    },
  },
});

const memberForgotPasswordRoute = createRoute({
  method: 'post',
  path: '/api/v1/t/{tenantSlug}/auth/forgot-password',
  tags: ['Tenant Portal'],
  summary: 'Request a password reset link from a company sign-in page',
  request: {
    params: TenantSlugParamsSchema,
    body: {
      content: { 'application/json': { schema: TenantMemberForgotPasswordRequestSchema } },
    },
  },
  responses: {
    200: {
      content: {
        'application/json': {
          schema: z.object({ accepted: z.literal(true), message: z.string() }),
        },
      },
      description: 'Reset email dispatched if eligible',
    },
    429: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Rate limited',
    },
  },
});

const memberResetPasswordRoute = createRoute({
  method: 'post',
  path: '/api/v1/t/{tenantSlug}/auth/reset-password',
  tags: ['Tenant Portal'],
  summary: 'Set a new password using a company reset token',
  request: {
    params: TenantSlugParamsSchema,
    body: {
      content: { 'application/json': { schema: TenantMemberResetPasswordRequestSchema } },
    },
  },
  responses: {
    200: {
      content: { 'application/json': { schema: z.object({ reset: z.literal(true) }) } },
      description: 'Password updated and prior sessions invalidated',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Conflict' },
    429: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Rate limited',
    },
  },
});

const getPortalAccessContextRoute = createRoute({
  method: 'get',
  path: '/api/v1/t/{tenantSlug}/access-context',
  tags: ['Tenant Portal'],
  summary:
    'Resolve active universal owner or tenant-local member context for a tenant sub-platform',
  request: { params: TenantSlugParamsSchema },
  responses: {
    200: {
      content: { 'application/json': { schema: TenantPortalAccessContextDtoSchema } },
      description: 'Resolved workspace context',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export interface TenantPortalRouterDeps {
  readonly isProduction: boolean;
  readonly enableRateLimit?: boolean;
  readonly rateLimitNow?: () => number;
  readonly resolveCallerIp?: (headers: Headers) => string | undefined;
  readonly actorSessionResolver: ActorSessionResolverPort;
  readonly getTenantPortalSummary: GetTenantPortalSummaryUseCase;
  readonly previewTenantInvitation: PreviewTenantInvitationUseCase;
  readonly acceptTenantInvitation: AcceptTenantInvitationUseCase;
  readonly memberLogin: MemberLoginUseCase;
  readonly verifyMemberTwoFactor: VerifyMemberTwoFactorUseCase;
  readonly memberLogout: MemberLogoutUseCase;
  readonly requestMemberPasswordReset: RequestMemberPasswordResetUseCase;
  readonly resetMemberPassword: ResetMemberPasswordUseCase;
  readonly resolvePortalAccessContext: ResolveTenantPortalAccessContextUseCase;
}

export function createTenantPortalRouter(
  deps: TenantPortalRouterDeps,
): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });
  const rateLimitEnabled = deps.enableRateLimit ?? true;
  const limiter = new FixedWindowRateLimiter(deps.rateLimitNow);

  const checkLimit = (
    c: Context,
    key: string,
    rule: { readonly limit: number; readonly windowMs: number },
  ) => {
    if (!rateLimitEnabled) return;
    const wait = limiter.hit(key, rule.limit, rule.windowMs);
    if (wait > 0) {
      c.header('Retry-After', String(wait));
      throw new RateLimitError();
    }
  };

  const limitByIp = (
    c: Context,
    action: string,
    rule: { readonly limit: number; readonly windowMs: number },
  ) => {
    const ip = deps.resolveCallerIp?.(c.req.raw.headers);
    if (!ip) return;
    checkLimit(c, `${action}:ip:${ip}`, rule);
  };

  const limitByTenantEmail = (
    c: Context,
    action: string,
    tenantSlug: string,
    email: string,
    rule: { readonly limit: number; readonly windowMs: number },
  ) => {
    const key = `${action}:te:${tenantSlug.trim().toLowerCase()}:${email.trim().toLowerCase()}`;
    checkLimit(c, key, rule);
  };

  router.openapi(getTenantPortalSummaryRoute, async (c) => {
    const params = c.req.valid('param');
    const tenant = await deps.getTenantPortalSummary.execute(params.tenantSlug);
    return c.json(
      {
        id: tenant.id,
        name: tenant.name,
        slug: tenant.slug,
        status: tenant.status,
      },
      200,
    );
  });

  router.openapi(previewInvitationRoute, async (c) => {
    const params = c.req.valid('param');
    const query = c.req.valid('query');
    const preview = await deps.previewTenantInvitation.execute({
      tenantSlug: params.tenantSlug,
      token: query.token,
    });
    return c.json(
      {
        tenantId: preview.tenantId,
        tenantName: preview.tenantName,
        tenantSlug: preview.tenantSlug,
        email: preview.email,
        roleName: preview.roleName,
        officeName: preview.officeName,
        status: preview.status,
        expiresAt: preview.expiresAt.toISOString(),
      },
      200,
    );
  });

  router.openapi(acceptTenantInvitationRoute, async (c) => {
    limitByIp(c, 'accept-invitation', PORTAL_AUTH_RATE_LIMITS.acceptInvitation.perIp);
    const params = c.req.valid('param');
    const body = c.req.valid('json');
    const accepted = await deps.acceptTenantInvitation.execute({
      tenantSlug: params.tenantSlug,
      token: body.token,
      name: body.name,
      password: body.password,
    });
    if (accepted.sessionToken && accepted.expiresAt) {
      c.header(
        'set-cookie',
        buildMemberSessionCookie({
          rawToken: accepted.sessionToken,
          expiresAt: accepted.expiresAt,
          secure: deps.isProduction,
        }),
      );
    }
    return c.json(accepted.result, 200);
  });

  router.openapi(memberLoginRoute, async (c) => {
    const params = c.req.valid('param');
    const body = c.req.valid('json');
    limitByIp(c, 'login', PORTAL_AUTH_RATE_LIMITS.login.perIp);
    limitByTenantEmail(
      c,
      'login',
      params.tenantSlug,
      body.email,
      PORTAL_AUTH_RATE_LIMITS.login.perTenantEmail,
    );
    const loggedIn = await deps.memberLogin.execute({
      tenantSlug: params.tenantSlug,
      email: body.email,
      password: body.password,
    });
    if (loggedIn.kind === 'two_factor_required') {
      c.header('set-cookie', loggedIn.setCookie);
      return c.json({ twoFactorRequired: true as const }, 200);
    }
    c.header(
      'set-cookie',
      buildMemberSessionCookie({
        rawToken: loggedIn.sessionToken,
        expiresAt: loggedIn.expiresAt,
        secure: deps.isProduction,
      }),
    );
    return c.json(toPortalAccessContextDto(loggedIn.accessContext), 200);
  });

  router.openapi(memberTwoFactorRoute, async (c) => {
    limitByIp(c, 'two-factor', PORTAL_AUTH_RATE_LIMITS.twoFactor.perIp);
    const params = c.req.valid('param');
    const body = c.req.valid('json');
    const verified = await deps.verifyMemberTwoFactor.execute({
      tenantSlug: params.tenantSlug,
      headers: c.req.raw.headers,
      code: body.code,
      method: body.method,
    });
    c.header(
      'set-cookie',
      buildMemberSessionCookie({
        rawToken: verified.sessionToken,
        expiresAt: verified.expiresAt,
        secure: deps.isProduction,
      }),
    );
    for (const cookie of verified.setCookies) {
      c.header('set-cookie', cookie, { append: true });
    }
    return c.json(toPortalAccessContextDto(verified.accessContext), 200);
  });

  router.openapi(memberLogoutRoute, async (c) => {
    const rawToken = extractCookieValue(c.req.raw.headers, MEMBER_SESSION_COOKIE_NAME);
    await deps.memberLogout.execute(rawToken);
    c.header('set-cookie', buildClearMemberSessionCookie(deps.isProduction));
    return c.json({ signedOut: true as const }, 200);
  });

  router.openapi(memberForgotPasswordRoute, async (c) => {
    const params = c.req.valid('param');
    const body = c.req.valid('json');
    limitByIp(c, 'forgot-password', PORTAL_AUTH_RATE_LIMITS.forgotPassword.perIp);
    limitByTenantEmail(
      c,
      'forgot-password',
      params.tenantSlug,
      body.email,
      PORTAL_AUTH_RATE_LIMITS.forgotPassword.perTenantEmail,
    );
    const res = deps.requestMemberPasswordReset.execute({
      tenantSlug: params.tenantSlug,
      email: body.email,
    });
    return c.json(res, 200);
  });

  router.openapi(memberResetPasswordRoute, async (c) => {
    limitByIp(c, 'reset-password', PORTAL_AUTH_RATE_LIMITS.resetPassword.perIp);
    const params = c.req.valid('param');
    const body = c.req.valid('json');
    const res = await deps.resetMemberPassword.execute({
      tenantSlug: params.tenantSlug,
      token: body.token,
      password: body.password,
    });
    c.header('set-cookie', buildClearMemberSessionCookie(deps.isProduction));
    return c.json(res, 200);
  });

  router.openapi(getPortalAccessContextRoute, async (c) => {
    const params = c.req.valid('param');
    const tenant = await deps.getTenantPortalSummary.execute(params.tenantSlug);
    const actor = await deps.actorSessionResolver.requireActorForTenant(
      c.req.raw.headers,
      tenant.id,
    );
    const ctx = await deps.resolvePortalAccessContext.execute({
      tenantSlug: params.tenantSlug,
      actor,
    });
    return c.json(toPortalAccessContextDto(ctx), 200);
  });

  return router;
}
