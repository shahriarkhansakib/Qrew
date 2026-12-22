import type { OfficeModuleKey } from '@qrew/contracts';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import type { TestHarness } from './test-harness.js';

/** Switches a module for the office in `officePath`; only the platform can do this over HTTP. */
export async function setOfficeModule(
  harness: TestHarness,
  officePath: string,
  moduleKey: OfficeModuleKey,
  enabled: boolean,
): Promise<void> {
  const [, tenantId, officeId] = /\/tenants\/([^/]+)\/offices\/([^/]+)/.exec(officePath) ?? [];
  if (!tenantId || !officeId) throw new Error(`Not an office path: ${officePath}`);
  const office = { tenantId: asTenantId(tenantId), officeId: asOfficeId(officeId) };
  const { officeModuleRepo } = harness.container;
  if (enabled) {
    await officeModuleRepo.enableModule({ ...office, moduleKey, enabledBy: null });
  } else {
    await officeModuleRepo.disableModule(office, moduleKey);
  }
}
