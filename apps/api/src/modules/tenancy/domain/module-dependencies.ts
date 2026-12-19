import { OFFICE_MODULE_DEPENDENCIES, type OfficeModuleKey } from '@qrew/contracts';
import { ConflictError } from '../../../shared/errors.js';

/**
 * Validates a transition from `current` module set to `next` module set at a single level
 * (tenant grant, office grant, or office enabled).
 *
 * - Revoking/disabling a module while any dependent remains in `next` fails with
 *   `409 MODULE_HAS_DEPENDENTS` (`{ dependents }`).
 * - Having any module in `next` whose required dependencies are missing from `next` fails with
 *   `409 MODULE_DEPENDENCY_MISSING` (`{ missingDependencies }`).
 */
export function validateModuleTransition(
  current: ReadonlySet<OfficeModuleKey>,
  next: ReadonlySet<OfficeModuleKey>,
): void {
  const removed = new Set<OfficeModuleKey>();
  for (const key of current) {
    if (!next.has(key)) {
      removed.add(key);
    }
  }

  if (removed.size > 0) {
    const dependents: OfficeModuleKey[] = [];
    for (const mod of next) {
      const deps = OFFICE_MODULE_DEPENDENCIES[mod];
      if (deps.some((dep) => removed.has(dep))) {
        dependents.push(mod);
      }
    }
    if (dependents.length > 0) {
      dependents.sort();
      throw new ConflictError(
        'MODULE_HAS_DEPENDENTS',
        `Cannot remove module(s) while dependent modules remain: ${dependents.join(', ')}`,
        undefined,
        { dependents },
      );
    }
  }

  const missingSet = new Set<OfficeModuleKey>();
  for (const mod of next) {
    for (const dep of OFFICE_MODULE_DEPENDENCIES[mod]) {
      if (!next.has(dep)) {
        missingSet.add(dep);
      }
    }
  }
  if (missingSet.size > 0) {
    const missingDependencies = [...missingSet].sort();
    throw new ConflictError(
      'MODULE_DEPENDENCY_MISSING',
      `Missing required module dependencies: ${missingDependencies.join(', ')}`,
      undefined,
      { missingDependencies },
    );
  }
}
