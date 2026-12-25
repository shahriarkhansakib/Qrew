import { inspectRoutes } from 'hono/dev';
import type { createApp } from '../../src/app.js';

/** The parts of a JSON schema these tests look at. */
export interface Schema {
  readonly $ref?: string;
  readonly type?: string;
  readonly pattern?: string;
  readonly properties?: Readonly<Record<string, Schema>>;
  readonly items?: Schema;
  readonly anyOf?: readonly Schema[];
  readonly oneOf?: readonly Schema[];
  readonly allOf?: readonly Schema[];
}

interface Parameter {
  readonly name: string;
  readonly in: 'path' | 'query' | 'header';
  readonly schema: Schema;
}

interface Operation {
  readonly parameters?: readonly Parameter[];
  readonly requestBody?: {
    readonly content: Readonly<Record<string, { readonly schema: Schema }>>;
  };
}

export interface ApiRoute {
  /** `GET /api/v1/...`, as the document writes it. */
  readonly name: string;
  readonly method: string;
  readonly path: string;
  readonly params: readonly string[];
  /** Query filters that take a record id. */
  readonly idFilters: readonly string[];
  readonly body: Schema | null;
}

/** A UUIDv7 pattern, as `UuidV7Schema` puts it in the document. */
export const isId = (schema: Schema) => schema.pattern?.includes('-7[0-9a-f]{3}-') ?? false;

/** Every route of the OpenAPI document, so a new one is covered without anyone listing it. */
export async function documentedRoutes(app: ReturnType<typeof createApp>) {
  const document = (await (await app.request('/api/openapi.json')).json()) as {
    paths: Record<string, Record<string, Operation>>;
    components?: { schemas?: Record<string, Schema> };
  };
  const schemas = document.components?.schemas ?? {};
  const resolve = (schema: Schema): Schema => {
    const target = schema.$ref ? schemas[schema.$ref.split('/').at(-1) ?? ''] : undefined;
    return target ? resolve(target) : schema;
  };
  const routes = Object.entries(document.paths).flatMap(([path, operations]) =>
    Object.entries(operations).map(([verb, operation]): ApiRoute => {
      const method = verb.toUpperCase();
      const content = Object.values(operation.requestBody?.content ?? {})[0];
      return {
        name: `${method} ${path}`,
        method,
        path,
        params: [...path.matchAll(/\{(\w+)\}/g)].map((match) => match[1] ?? ''),
        idFilters: (operation.parameters ?? [])
          .filter((parameter) => parameter.in === 'query' && isId(resolve(parameter.schema)))
          .map((parameter) => parameter.name),
        body: content ? resolve(content.schema) : null,
      };
    }),
  );
  return { routes, resolve };
}

/** Handlers (not middleware) the router holds, written the way the document writes paths. */
export function mountedHandlers(app: ReturnType<typeof createApp>): string[] {
  return inspectRoutes(app)
    .filter((route) => !route.isMiddleware)
    .map((route) => `${route.method} ${route.path.replace(/:(\w+)(\{[^}]*\})?/g, '{$1}')}`);
}
