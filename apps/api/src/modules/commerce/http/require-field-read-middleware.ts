import { type CustomFieldEntity, CustomFieldEntitySchema } from '@qrew/contracts';
import { createMiddleware } from 'hono/factory';
import { ForbiddenError } from '../../../shared/errors.js';
import {
  type ActorSessionResolverPort,
  type AuthorizationDecision,
  type AuthorizationEnginePort,
  type AuthzEnvVariables,
  asOfficeId,
  asTenantId,
  PERMISSIONS,
  type Permission,
} from '../../authz/index.js';
import { CUSTOM_FIELD_ENTITY_MODULES } from '../domain/custom-fields.js';

/** The record read permission that also opens that entity's field definitions. */
const ENTITY_READ_PERMISSIONS: Record<CustomFieldEntity, Permission> = {
  product: PERMISSIONS.OFFICE_COMMERCE_PRODUCT_READ,
  variant: PERMISSIONS.OFFICE_COMMERCE_VARIANT_READ,
  customer: PERMISSIONS.OFFICE_CLIENT_READ,
  file: PERMISSIONS.OFFICE_OPS_FILE_READ,
};

export interface FieldReadEnvVariables extends AuthzEnvVariables {
  readableFieldEntities: readonly CustomFieldEntity[];
}

/**
 * Office-scope guard for listing field definitions: `office.custom_field.read` opens every entity,
 * otherwise each entity needs its own read permission. `403` when none of the asked ones is open.
 */
export function createAuthorizeFieldRead(
  authorizationEngine: AuthorizationEnginePort,
  actorSessionResolver: ActorSessionResolverPort,
  office: { readonly tenantId: string; readonly officeId: string },
) {
  return createMiddleware<{ Variables: FieldReadEnvVariables }>(async (c, next) => {
    const scope = {
      kind: 'office',
      tenantId: asTenantId(office.tenantId),
      officeId: asOfficeId(office.officeId),
    } as const;
    const actor = await actorSessionResolver.requireActorForTenant(
      c.req.raw.headers,
      scope.tenantId,
    );

    let refusal: ForbiddenError | undefined;
    const check = async (permission: Permission): Promise<AuthorizationDecision | null> => {
      try {
        return await authorizationEngine.authorize({ actor, scope, permission });
      } catch (error) {
        if (
          !(error instanceof ForbiddenError) ||
          (error.code !== 'FORBIDDEN' && error.code !== 'MODULE_DISABLED')
        ) {
          throw error;
        }
        // A switched-off module explains more than a missing permission does.
        if (!refusal || error.code === 'MODULE_DISABLED') refusal = error;
        return null;
      }
    };

    // An unknown `entity` is left to the route's validator (422), after authorization.
    const asked = CustomFieldEntitySchema.safeParse(c.req.query('entity'));
    const entities = asked.success ? [asked.data] : CustomFieldEntitySchema.options;

    let decision = await check(PERMISSIONS.OFFICE_CUSTOM_FIELD_READ);
    const readable: CustomFieldEntity[] = decision ? [...entities] : [];
    if (!decision) {
      for (const entity of entities) {
        const granted = await check(ENTITY_READ_PERMISSIONS[entity]);
        if (!granted) continue;
        decision = granted;
        readable.push(entity);
      }
    }
    if (!decision) throw refusal;

    // Field definitions follow their entity's module, whichever permission opened them.
    const usable: CustomFieldEntity[] = [];
    for (const entity of readable) {
      if (await authorizationEngine.isModuleUsable(scope, CUSTOM_FIELD_ENTITY_MODULES[entity])) {
        usable.push(entity);
      }
    }
    const [first] = readable;
    if (usable.length === 0 && first) {
      await authorizationEngine.assertModuleUsable(scope, CUSTOM_FIELD_ENTITY_MODULES[first]);
    }

    c.set('actor', actor);
    if (actor.kind === 'universal_user') {
      c.set('identity', actor.identity);
    }
    c.set('authzDecision', decision);
    c.set('readableFieldEntities', usable);
    await next();
  });
}
