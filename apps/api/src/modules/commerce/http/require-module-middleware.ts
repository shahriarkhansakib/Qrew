import { z } from '@hono/zod-openapi';
import { type OfficeModuleKey, UuidV7Schema } from '@qrew/contracts';
import { createMiddleware } from 'hono/factory';
import { ForbiddenError, InternalServerError, NotFoundError } from '../../../shared/errors.js';
import { type AuthzEnvVariables, asOfficeId, asTenantId } from '../../authz/index.js';
import type { OfficeModuleRepositoryPort } from '../../tenancy/index.js';

const PlatformOfficeParamsSchema = z.object({
  tenantId: UuidV7Schema,
  officeId: UuidV7Schema,
});

/**
 * Builds `requireModule(key)`. Mount it after the office-scope authorize middleware:
 * callers must be authorized before they learn whether a module is enabled.
 */
export function createRequireModule(modules: Pick<OfficeModuleRepositoryPort, 'isModuleEnabled'>) {
  return (moduleKey: OfficeModuleKey) =>
    createMiddleware<{ Variables: AuthzEnvVariables }>(async (c, next) => {
      const scope = c.get('authzDecision')?.scope;
      if (scope?.kind !== 'office') {
        throw new InternalServerError('requireModule needs an office-scope authorization first');
      }
      if (!(await modules.isModuleEnabled(scope, moduleKey))) {
        throw new ForbiddenError(
          'MODULE_NOT_ENABLED',
          `The ${moduleKey} module is not enabled for this office`,
        );
      }
      await next();
    });
}

/**
 * Builds `requireGrantedModule(key)` for platform office-setup routes (ADR-0011 section 5).
 * Mount it after platform-scope `authorize(...)`: the office must exist under the tenant
 * and have `moduleKey` granted (enabled and `office_config` are not checked).
 */
export function createRequireGrantedModule(
  modules: Pick<OfficeModuleRepositoryPort, 'findOfficeModuleConfig'>,
) {
  return (moduleKey: OfficeModuleKey) =>
    createMiddleware<{ Variables: AuthzEnvVariables }>(async (c, next) => {
      const scope = c.get('authzDecision')?.scope;
      if (scope?.kind !== 'platform') {
        throw new InternalServerError(
          'requireGrantedModule needs a platform-scope authorization first',
        );
      }
      const parsed = PlatformOfficeParamsSchema.safeParse(c.req.param());
      if (!parsed.success) {
        return next();
      }
      const office = {
        tenantId: asTenantId(parsed.data.tenantId),
        officeId: asOfficeId(parsed.data.officeId),
      };
      const moduleState = await modules.findOfficeModuleConfig(office);
      if (!moduleState) {
        throw new NotFoundError('OFFICE_NOT_FOUND', 'Office was not found');
      }
      if (!moduleState.granted.includes(moduleKey)) {
        throw new ForbiddenError(
          'MODULE_NOT_GRANTED',
          `The ${moduleKey} module is not granted to this office`,
        );
      }
      await next();
    });
}
