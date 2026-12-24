import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addFullOffice,
  addOffice,
  addSuperAdmin,
  addTenant,
  databaseState,
  emptyOfficeTables,
  recordIdsOf,
  recordIdsOfTenant,
  send,
  type TestOffice,
} from '../helpers/isolation-world.js';
import { type ApiRoute, documentedRoutes, type Schema } from '../helpers/route-inventory.js';
import {
  bodyFor,
  type Extras,
  type Ids,
  idNameOf,
  missingIds,
  requestFor,
  urlFor,
} from '../helpers/route-requests.js';
import { createTestHarness, type TestHarness } from '../helpers/test-harness.js';

const TENANT = '/api/v1/tenants/{tenantId}';
const PLATFORM_OFFICE = '/api/v1/platform/tenants/{tenantId}/offices/{officeId}';

const inOffice = (route: ApiRoute) => route.path.startsWith(`${TENANT}/offices/{officeId}`);
const inTenant = (route: ApiRoute) => route.path.startsWith(TENANT) && !inOffice(route);
const onPlatform = (route: ApiRoute) => route.path.startsWith(PLATFORM_OFFICE);

const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;
const REQUEST_ID = /"requestId":"[^"]*"/;
const NO_RECORD = '01900000-0000-7000-8000-000000000999';

/** The ids that say whose address it is; the other parameters name a record. */
const ADDRESS = new Set(['tenantId', 'officeId']);

/**
 * North and South are offices of one tenant, East belongs to another tenant, and each has one
 * record of every kind. Everything is asked as someone who holds every permission in North.
 */
describe('No route reaches another office or tenant (#191)', () => {
  let harness: TestHarness;
  let routes: readonly ApiRoute[];
  let resolve: (schema: Schema) => Schema;
  let north: TestOffice;
  let south: TestOffice;
  let east: TestOffice;
  let tenantOwner: string;
  let admin: string;

  beforeAll(async () => {
    harness = await createTestHarness();
    await harness.resetDatabase();
    const documented = await documentedRoutes(harness.app);
    resolve = documented.resolve;
    routes = documented.routes.filter(
      (route) => inOffice(route) || inTenant(route) || onPlatform(route),
    );
    const alpha = await addTenant(harness, 'alpha');
    const beta = await addTenant(harness, 'beta');
    north = await addFullOffice(harness, alpha, 'north');
    south = await addFullOffice(harness, alpha, 'south');
    east = await addFullOffice(harness, beta, 'east');
    tenantOwner = alpha.ownerCookie;
    admin = await addSuperAdmin(harness);
  }, 60_000);

  afterAll(async () => {
    await harness.close();
  });

  /** Who may send this in North. */
  function sender(route: ApiRoute): string {
    if (onPlatform(route)) return admin;
    return inOffice(route) && requestFor(route).by !== 'tenantOwner'
      ? north.ownerCookie
      : tenantOwner;
  }

  function ask(route: ApiRoute, ids: Ids, extras: Extras, bodyIds = ids) {
    const { body } = bodyFor(route, bodyIds, extras);
    return send(harness, sender(route), route.method, urlFor(route, ids), body);
  }

  /** Other offices whose ids mean something here: a sister office is no stranger to its tenant. */
  const strangers = (route: ApiRoute) => (inTenant(route) ? [east] : [south, east]);

  /** Sends refused requests and reports each that was not refused, or that wrote something. */
  async function refusals(
    requests: readonly {
      readonly label: string;
      readonly send: () => Response | Promise<Response>;
      readonly isRefused: (status: number) => boolean;
    }[],
  ): Promise<string[]> {
    const wrong: string[] = [];
    let before = await databaseState(harness);
    for (const request of requests) {
      const { status } = await request.send();
      if (!request.isRefused(status)) wrong.push(`${request.label}: answered ${status}`);
      if (request.label.startsWith('GET ')) continue;
      const after = await databaseState(harness);
      const changed = [...after].filter(([table, state]) => before.get(table) !== state);
      if (changed.length > 0) {
        wrong.push(`${request.label}: wrote to ${changed.map(([table]) => table).join(', ')}`);
      }
      before = after;
    }
    return wrong;
  }

  describe('happy paths', () => {
    it('has a record of every kind in each office', async () => {
      for (const office of [north, south, east]) {
        expect(
          await emptyOfficeTables(harness, office),
          `${office.name} has no row in these tables: create one in addFullOffice() in ` +
            'tests/helpers/isolation-world.ts, so the routes that read it are tested',
        ).toEqual([]);
      }
    });

    it('sends every record id that a body can hold', () => {
      const missing = routes.flatMap((route) =>
        route.body
          ? missingIds(route.body, bodyFor(route, north.ids, north.extras).body, resolve).map(
              (path) => `${route.name}: ${path}`,
            )
          : [],
      );
      expect(
        missing,
        "add these ids to the route's body in tests/helpers/route-requests.ts",
      ).toEqual([]);
    });

    it('shows no id of another office or tenant in a list, record or report', async () => {
      const ofOffice = new Set(
        [...(await recordIdsOf(harness, south)), ...(await recordIdsOf(harness, east))].concat(
          await recordIdsOfTenant(harness, east.tenantId),
        ),
      );
      const ofTenant = new Set(await recordIdsOfTenant(harness, east.tenantId));
      const wrong: string[] = [];
      for (const route of routes.filter(({ method }) => method === 'GET')) {
        const url = urlFor(route, north.ids);
        const path = url.split('?')[0];
        const get = async (query = '') =>
          (await send(harness, sender(route), 'GET', query ? `${path}${query}` : url)).text();
        const stranger = inTenant(route) ? ofTenant : ofOffice;
        const shown = [...(await get()).matchAll(UUID)].filter(([id]) => stranger.has(id));
        if (shown.length > 0) wrong.push(`${route.name} shows ${shown.join(', ')}`);

        // Filtering by a stranger's record says as much as filtering by one that never existed.
        for (const name of route.idFilters) {
          const nothing = (await get(`?${name}=${NO_RECORD}`)).replace(REQUEST_ID, '');
          for (const office of strangers(route)) {
            const id = office.ids[name];
            if (!id) throw new Error(`${route.name}: no test record for the filter '${name}'`);
            const answer = (await get(`?${name}=${id}`)).replace(REQUEST_ID, '');
            if (answer.replaceAll(id, NO_RECORD) !== nothing) {
              wrong.push(`${route.name} tells about ${name} of ${office.name}`);
            }
          }
        }
      }
      expect(wrong).toEqual([]);
    }, 60_000);
  });

  describe('edge cases', () => {
    it("answers 404 for another office's or tenant's record in the address", async () => {
      const requests = routes.flatMap((route) => {
        const names = route.params.flatMap((param) => {
          const name = ADDRESS.has(param) ? null : idNameOf(route, param);
          return name ? [name] : [];
        });
        return strangers(route).flatMap((office) =>
          names.map((name) => ({
            label: `${route.name} with ${name} of ${office.name}`,
            send: () =>
              ask(route, { ...north.ids, [name]: office.ids[name] ?? '' }, north.extras, north.ids),
            isRefused: (status: number) => status === 404,
          })),
        );
      });
      expect(requests.length).toBeGreaterThan(200);
      expect(await refusals(requests)).toEqual([]);
    }, 60_000);

    it("refuses another office's or tenant's record in a body", async () => {
      const requests = routes.flatMap((route) => {
        const { sameTenantAllowed } = requestFor(route);
        return strangers(route).flatMap((office) =>
          bodyFor(route, north.ids, north.extras)
            .used.filter(
              (name) => !(office === south && sameTenantAllowed?.ids.includes(name) === true),
            )
            .map((name) => ({
              label: `${route.name} with ${name} of ${office.name} in the body`,
              send: () =>
                ask(route, north.ids, north.extras, {
                  ...north.ids,
                  [name]: office.ids[name] ?? '',
                }),
              isRefused: (status: number) => status >= 400 && status < 500,
            })),
        );
      });
      expect(requests.length).toBeGreaterThan(50);
      expect(await refusals(requests)).toEqual([]);
    }, 60_000);

    it("answers 403 on another office's or tenant's address", async () => {
      const requests = routes
        .filter((route) => !onPlatform(route))
        .flatMap((route) =>
          // The Tenant Owner may manage South.
          strangers(route)
            .filter((office) => !(office === south && requestFor(route).by === 'tenantOwner'))
            .map((office) => ({
              label: `${route.name} on the address of ${office.name}`,
              send: () => ask(route, office.ids, office.extras),
              isRefused: (status: number) => status === 403,
            })),
        );
      expect(requests.length).toBeGreaterThan(200);
      expect(await refusals(requests)).toEqual([]);
    }, 60_000);

    it('answers 404 to the platform for an office under the wrong tenant', async () => {
      const requests = routes.filter(onPlatform).map((route) => ({
        label: `${route.name} with the office of another tenant`,
        send: () => ask(route, { ...east.ids, tenantId: north.tenantId }, east.extras),
        isRefused: (status: number) => status === 404,
      }));
      expect(requests.length).toBeGreaterThan(30);
      expect(await refusals(requests)).toEqual([]);
    }, 60_000);
  });

  describe('error cases', () => {
    it('names the tables of an office that has no records', async () => {
      const { officeId } = await addOffice(harness, north.tenantId, 'empty');
      const empty = { ...north, ids: { ...north.ids, officeId } };
      expect(await emptyOfficeTables(harness, empty)).toEqual(
        expect.arrayContaining(['invoices', 'orders', 'wallets']),
      );
    });

    // Last: these requests do change the offices.
    it("gets past validation and lookup with North's own ids, so the refusals mean something", async () => {
      /** Reads, changes, additions, what ends a record, who owns the office, who is in it. */
      const order = ({ method, path }: ApiRoute) => {
        if (path.endsWith('/members/{membershipId}') && method === 'DELETE') return 7;
        if (path.endsWith('/owner')) return 6;
        if (path.endsWith('/ownership/transfer')) return 5;
        if (method === 'DELETE') return 4;
        if (/\/(archive|void|cancel|retire|reject)$/.test(path)) return 3;
        if (method === 'POST' && !path.endsWith('/reorder')) return 2;
        return method === 'GET' ? 0 : 1;
      };
      const wrong: string[] = [];
      for (const route of [...routes].sort(
        // What hangs on a record goes before the record itself.
        (a, b) => order(a) - order(b) || b.params.length - a.params.length,
      )) {
        // The platform's copies change South, so each record is still there for them.
        const { ids, extras } = onPlatform(route) ? south : north;
        const res = await ask(route, ids, extras);
        // 409: found, but not possible in the state it is in now.
        if (!res.ok && res.status !== 409) {
          wrong.push(`${route.name}: answered ${res.status} ${(await res.text()).slice(0, 160)}`);
        }
      }
      expect(wrong).toEqual([]);
    }, 60_000);
  });
});
