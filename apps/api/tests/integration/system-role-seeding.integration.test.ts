import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SYSTEM_ROLE_DEFINITIONS } from '../../src/modules/authz/domain/policy.js';
import { rolePermissions } from '../../src/modules/authz/infrastructure/schema.js';
import { createTestHarness, type TestHarness } from '../helpers/test-harness.js';

async function permissionRows(harness: TestHarness, roleId: string) {
  return harness.container.db
    .select({ id: rolePermissions.id, permission: rolePermissions.permission })
    .from(rolePermissions)
    .where(eq(rolePermissions.roleId, roleId));
}

describe('System role seeding', () => {
  let harness: TestHarness;

  beforeAll(async () => {
    harness = await createTestHarness();
  });

  beforeEach(async () => {
    await harness.resetDatabase();
  });

  afterAll(async () => {
    await harness.close();
  });

  describe('happy paths', () => {
    it('gives each built-in role exactly its derived permissions', async () => {
      const ids = await harness.container.authzRepo.ensureSystemRolesSeeded();
      for (const key of ['tenant_owner', 'office_owner'] as const) {
        const rows = await permissionRows(harness, ids[key]);
        expect(rows.map((r) => r.permission).sort()).toEqual(
          [...SYSTEM_ROLE_DEFINITIONS[key].permissions].sort(),
        );
      }
    });
  });

  describe('edge cases', () => {
    it('keeps existing permission rows when seeding again, so the role is never empty', async () => {
      const ids = await harness.container.authzRepo.ensureSystemRolesSeeded();
      const before = await permissionRows(harness, ids.tenant_owner);
      await harness.container.authzRepo.ensureSystemRolesSeeded();
      const after = await permissionRows(harness, ids.tenant_owner);
      expect(after.map((r) => r.id).sort()).toEqual(before.map((r) => r.id).sort());
    });

    it('serves the owner role while seeding runs concurrently', async () => {
      const ids = await harness.container.authzRepo.ensureSystemRolesSeeded();
      const counts: number[] = [];
      await Promise.all([
        ...Array.from({ length: 5 }, () => harness.container.authzRepo.ensureSystemRolesSeeded()),
        ...Array.from({ length: 20 }, async () => {
          counts.push((await permissionRows(harness, ids.tenant_owner)).length);
        }),
      ]);
      expect(Math.min(...counts)).toBeGreaterThan(0);
    });
  });

  describe('error cases', () => {
    it('removes a permission that is no longer in the role definition', async () => {
      const ids = await harness.container.authzRepo.ensureSystemRolesSeeded();
      await harness.container.db
        .insert(rolePermissions)
        .values({ roleId: ids.office_owner, permission: 'office.retired.key' });
      await harness.container.authzRepo.ensureSystemRolesSeeded();
      const stale = await harness.container.db
        .select({ id: rolePermissions.id })
        .from(rolePermissions)
        .where(
          and(
            eq(rolePermissions.roleId, ids.office_owner),
            eq(rolePermissions.permission, 'office.retired.key'),
          ),
        );
      expect(stale).toHaveLength(0);
    });
  });
});
