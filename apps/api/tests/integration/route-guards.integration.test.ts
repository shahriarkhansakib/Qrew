import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import {
  officeAssignments,
  tenantMemberships,
} from '../../src/modules/tenancy/infrastructure/schema.js';
import { addAccount, addOffice, addPerson, addTenant, send } from '../helpers/isolation-world.js';
import { type ApiRoute, documentedRoutes, mountedHandlers } from '../helpers/route-inventory.js';
import {
  bodyFor,
  type Extras,
  type Ids,
  missingIds,
  unusedRequests,
  urlFor,
} from '../helpers/route-requests.js';
import { createTestHarness, type TestHarness } from '../helpers/test-harness.js';

/** Routes that anyone may call without a session, and why. Everything else must answer 401. */
const PUBLIC: Readonly<Record<string, string>> = {
  'GET /api/health': 'uptime check',
  'GET /api/health/live': 'uptime check',
  'GET /api/v1/public/hosts/{hostname}': 'a client address asks which company it shows',
  'GET /api/v1/t/{tenantSlug}': 'name and brand on the company sign-in page',
  'GET /api/v1/t/{tenantSlug}/invitations/preview': 'the invited person has no account yet',
  'POST /api/v1/t/{tenantSlug}/invitations/accept': 'the invited person has no account yet',
  'POST /api/v1/t/{tenantSlug}/auth/login': 'sign-in',
  'POST /api/v1/t/{tenantSlug}/auth/two-factor': 'second step of sign-in',
  'POST /api/v1/t/{tenantSlug}/auth/logout': 'signing out twice is not an error',
  'POST /api/v1/t/{tenantSlug}/auth/forgot-password': 'sign-in help',
  'POST /api/v1/t/{tenantSlug}/auth/reset-password': 'the emailed link is the proof',
};

/** Handlers that are not in the OpenAPI document, and why. */
const UNDOCUMENTED: Readonly<Record<string, string>> = {
  'GET /api/auth/*': 'Better Auth has its own routes and checks',
  'POST /api/auth/*': 'Better Auth has its own routes and checks',
  'GET /api/openapi.json': 'the document itself',
  'GET /api/docs': 'the page that shows the document',
};

/** Tenant and office routes for every active member, whatever their role, and why. */
const ANY_MEMBER: Readonly<Record<string, string>> = {
  'GET /api/v1/tenants/{tenantId}/summary': 'leaves out every count the caller may not read',
  'GET /api/v1/tenants/{tenantId}/my-offices': 'only the offices the caller works in',
  'GET /api/v1/tenants/{tenantId}/labels': 'words the screens show',
  'GET /api/v1/tenants/{tenantId}/offices/{officeId}/labels': 'words the screens show',
  'GET /api/v1/tenants/{tenantId}/offices/{officeId}/commerce/settings':
    'the currency amounts are shown in',
};

const SOME_ID = '01900000-0000-7000-8000-000000000999';
const NO_INVOICE = { lockVersion: 0, document: {}, headerValues: {} };
/** Guards run before a body is read, so its content does not matter here. */
const EXTRAS = {
  otherMethodIds: [],
  template: NO_INVOICE,
  draft: NO_INVOICE,
  issued: NO_INVOICE,
} as unknown as Extras;

const inTenant = (route: ApiRoute) => route.path.startsWith('/api/v1/tenants/{tenantId}');
const inOffice = (route: ApiRoute) => inTenant(route) && route.params.includes('officeId');

describe('Every API route is guarded (#191)', () => {
  let harness: TestHarness;
  let routes: readonly ApiRoute[];
  let ids: Ids;
  let tenantId: string;
  let officeId: string;
  let officeOwner: string;

  beforeAll(async () => {
    harness = await createTestHarness();
    await harness.resetDatabase();
    ({ routes } = await documentedRoutes(harness.app));
    tenantId = (await addTenant(harness, 'alpha')).id;
    const office = await addOffice(harness, tenantId, 'north');
    officeId = office.officeId;
    officeOwner = office.owner.cookie;
    ids = new Proxy<Record<string, string>>(
      { tenantId, officeId, tenantSlug: 'alpha', hostname: 'shop.example.com' },
      { get: (known, name: string) => known[name] ?? SOME_ID },
    );
  }, 60_000);

  afterAll(async () => {
    await harness.close();
  });

  /** The routes that did not answer as they should, with what they answered. */
  async function wrongAnswers(
    asked: readonly ApiRoute[],
    cookie: string | null,
    allowed: readonly number[],
    known = ids,
  ): Promise<string[]> {
    const wrong: string[] = [];
    for (const route of asked) {
      const { body } = bodyFor(route, known, EXTRAS);
      const { status } = await send(harness, cookie, route.method, urlFor(route, known), body);
      if (!allowed.includes(status)) wrong.push(`${route.name} answered ${status}`);
    }
    return wrong;
  }

  /** A second tenant whose owners a test can remove, with the ids to ask for. */
  async function ownersOf(slug: string) {
    const tenant = await addTenant(harness, slug);
    const office = await addOffice(harness, tenant.id, `${slug}-office`);
    const known = { tenantId: tenant.id, officeId: office.officeId };
    return {
      tenantOwner: { cookie: tenant.ownerCookie, membershipId: tenant.ownerMembershipId },
      officeOwner: office.owner,
      ids: new Proxy<Record<string, string>>(known, {
        get: (target, name: string) => target[name] ?? SOME_ID,
      }),
    };
  }

  const memberLists = (inScope: (route: ApiRoute) => boolean) =>
    routes.filter((route) => inScope(route) && /^GET .*\/members$/.test(route.name));

  describe('happy paths', () => {
    it('answers 401 without a session on every route that is not public', async () => {
      const guarded = routes.filter((route) => !(route.name in PUBLIC));
      expect(guarded.length).toBeGreaterThan(200);
      expect(await wrongAnswers(guarded, null, [401])).toEqual([]);
    });

    it('lets the owner of an office read its lists, so a refusal below means something', async () => {
      const lists = routes.filter(
        (route) => inOffice(route) && route.method === 'GET' && route.params.length === 2,
      );
      const refused = (await wrongAnswers(lists, officeOwner, [200])).filter((line) =>
        /answered (401|403)$/.test(line),
      );
      expect(refused).toEqual([
        // For the Tenant Owner, from the tenant side.
        'GET /api/v1/tenants/{tenantId}/offices/{officeId}/assignable-roles answered 403',
      ]);
    });

    it('has every handler in the OpenAPI document, or on the list of exceptions', () => {
      const documented = new Set(routes.map((route) => route.name));
      const hidden = mountedHandlers(harness.app).filter((name) => !documented.has(name));
      expect(hidden.sort()).toEqual(Object.keys(UNDOCUMENTED).sort());
    });
  });

  describe('edge cases', () => {
    it('refuses a member without a role wherever a permission is needed', async () => {
      const { cookie, membershipId } = await addPerson(harness, tenantId, 'no-role');
      await harness.container.tenancyRepo.insertOfficeAssignment({
        tenantId: asTenantId(tenantId),
        officeId: asOfficeId(officeId),
        membershipId,
        roleId: null,
      });
      const asked = routes.filter((route) => inTenant(route) && !(route.name in ANY_MEMBER));
      expect(await wrongAnswers(asked, cookie, [403])).toEqual([]);
    });

    it('refuses an owner who was removed from the tenant, everywhere in it', async () => {
      const { tenantOwner, officeOwner: owner, ids: known } = await ownersOf('beta');
      const people = [
        { person: tenantOwner, inScope: (route: ApiRoute) => inTenant(route) && !inOffice(route) },
        { person: owner, inScope: inOffice },
      ];
      for (const { person, inScope } of people) {
        expect(await wrongAnswers(memberLists(inScope), person.cookie, [200], known)).toEqual([]);
        await harness.container.db
          .update(tenantMemberships)
          .set({ status: 'revoked' })
          .where(eq(tenantMemberships.id, person.membershipId));
        expect(
          await wrongAnswers(routes.filter(inTenant), person.cookie, [401, 403], known),
        ).toEqual([]);
      }
    });

    it('refuses an owner who was removed from the office, everywhere in it', async () => {
      const { officeOwner: owner, ids: known } = await ownersOf('gamma');
      expect(await wrongAnswers(memberLists(inOffice), owner.cookie, [200], known)).toEqual([]);
      await harness.container.db
        .update(officeAssignments)
        .set({ status: 'revoked' })
        .where(eq(officeAssignments.membershipId, owner.membershipId));
      expect(await wrongAnswers(routes.filter(inOffice), owner.cookie, [403], known)).toEqual([]);
    });

    it('refuses a customer on every platform route', async () => {
      const platform = routes.filter((route) => route.path.startsWith('/api/v1/platform/'));
      expect(platform.length).toBeGreaterThan(50);
      const { cookie } = await addAccount(harness, 'customer@alpha.test');
      expect(await wrongAnswers(platform, cookie, [403])).toEqual([]);
      expect(await wrongAnswers(platform, officeOwner, [401, 403])).toEqual([]);
    });
  });

  describe('error cases', () => {
    const route = (extra: Partial<ApiRoute> = {}): ApiRoute => ({
      name: 'POST /api/v1/tenants/{tenantId}/ships/{shipId}',
      method: 'POST',
      path: '/api/v1/tenants/{tenantId}/ships/{shipId}',
      params: ['tenantId', 'shipId'],
      idFilters: [],
      body: null,
      ...extra,
    });

    it('fails with an instruction for a path parameter it does not know', () => {
      expect(() => urlFor(route(), { tenantId })).toThrow(
        /'shipId' that no test record fills: create one in tests\/helpers\/isolation-world\.ts/,
      );
    });

    it('fails with an instruction for a body it does not know', () => {
      expect(() => bodyFor(route({ body: { type: 'object' } }), ids, EXTRAS)).toThrow(
        /ships\/\{shipId\}' to REQUESTS in tests\/helpers\/route-requests\.ts/,
      );
    });

    it('notices a record id in a body that the test does not send', () => {
      const id = { type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-x$/i' };
      const schema = {
        properties: { shipId: id, crew: { items: { properties: { memberId: id } } } },
      };
      const same = <T>(value: T) => value;
      expect(missingIds(schema, { shipId: SOME_ID, crew: [] }, same)).toEqual([
        'body.crew[].memberId',
      ]);
      expect(missingIds(schema, { shipId: SOME_ID, crew: [{ memberId: SOME_ID }] }, same)).toEqual(
        [],
      );
    });

    it('notices a handler that is mounted outside the document', () => {
      const app = createApp(harness.container);
      app.get('/api/v1/hidden/:id', (c) => c.text('here'));
      expect(mountedHandlers(app)).toContain('GET /api/v1/hidden/{id}');
    });

    it('has no exception and no body for a route that is gone', () => {
      const names = new Set(routes.map((known) => known.name));
      const listed = [...Object.keys(PUBLIC), ...Object.keys(ANY_MEMBER)];
      expect(listed.filter((name) => !names.has(name))).toEqual([]);
      expect(unusedRequests(routes)).toEqual([]);
    });
  });
});
