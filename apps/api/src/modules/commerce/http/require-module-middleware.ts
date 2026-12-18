import type { OfficeModuleKey } from '@qrew/contracts';
import { createMiddleware } from 'hono/factory';
import { ForbiddenError, InternalServerError } from '../../../shared/errors.js';
import type { AuthzEnvVariables } from '../../authz/index.js';
import type { OfficeModuleRepositoryPort } from '../../tenancy/index.js';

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
