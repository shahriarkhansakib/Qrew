import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSION_CATALOG } from '../../modules/authz/index.js';
import { DEFAULT_TEMPLATES_DIR, loadTemplate, OnboardingTemplateSchema } from './template.js';

const role = { key: 'clerk', name: 'Clerk', scope: 'office', permissions: [] };
const select = { entity: 'product', key: 'size', label: 'Size', type: 'select', required: false };

function issuesOf(template: unknown): string[] {
  const parsed = OnboardingTemplateSchema.safeParse(template);
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.path.join('.'));
}

describe('Onboarding templates', () => {
  let directory: string;

  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'qrew-templates-'));
  });

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  describe('happy paths', () => {
    it('loads ecommerce-basic with its roles and fields', async () => {
      const template = await loadTemplate('ecommerce-basic');

      expect(template.modules).toEqual([
        'products',
        'inventory',
        'customers',
        'orders',
        'channels',
        'office_config',
        'roles',
        'members',
        'custom_fields',
        'settings',
      ]);
      expect(template.roles.map((r) => r.name)).toEqual([
        'Store Manager',
        'Order Staff',
        'Inventory Staff',
        'Staff',
      ]);
      expect(template.fields.map((f) => `${f.entity}.${f.key}:${f.type}`)).toEqual([
        'product.category:select',
        'product.description:textarea',
        'customer.address:textarea',
        'customer.district:text',
      ]);
    });

    it('gives Store Manager every commerce and CRM contact key in the catalog', async () => {
      const [manager] = (await loadTemplate('ecommerce-basic')).roles;
      const expected = PERMISSION_CATALOG.filter(
        (entry) =>
          entry.isActive &&
          (entry.key.startsWith('office.commerce.') ||
            entry.key.startsWith('office.crm.contact.') ||
            entry.key === 'office.custom_field.read'),
      ).map((entry) => entry.key);
      // Without it the member sees no office to open.
      expected.push('office.profile.read');

      expect([...(manager?.permissions ?? [])].sort()).toEqual(expected.sort());
    });
  });

  describe('edge cases', () => {
    it('accepts an empty modules list and rejects duplicate modules, roles, or fields', () => {
      const field = { ...select, options: ['S'] };

      expect(issuesOf({ modules: [], roles: [], fields: [] })).toEqual([]);
      expect(
        issuesOf({
          modules: ['products', 'products'],
          roles: [role, role],
          fields: [field, field],
        }),
      ).toEqual(['modules', 'roles', 'fields']);
    });

    it('rejects options that do not match the field type', () => {
      const fields = [select, { ...select, key: 'note', type: 'text', options: ['a'] }];

      expect(issuesOf({ modules: [], roles: [], fields })).toEqual([
        'fields.0.options',
        'fields.1.options',
      ]);
    });
  });

  describe('error cases', () => {
    it('rejects unknown keys, ineligible scopes, system role keys and unknown or reserved modules', () => {
      const roles = [
        { ...role, permissions: ['office.commerce.order.teleport'] },
        { ...role, key: 'owner-copy', permissions: ['tenant.owner.transfer'], scope: 'tenant' },
        { ...role, key: 'tenant_owner' },
      ];

      expect(issuesOf({ modules: ['payroll', 'analytics'], roles, fields: [] })).toEqual([
        'modules.0',
        'modules.1',
        'roles.0.permissions.0',
        'roles.1.permissions.0',
        'roles.2.key',
      ]);
    });

    it('rejects modules with missing dependencies', () => {
      expect(issuesOf({ modules: ['orders'], roles: [], fields: [] })).toEqual(['modules.0']);
      expect(
        issuesOf({ modules: ['products', 'customers', 'orders'], roles: [], fields: [] }),
      ).toEqual(['modules.2']);
      expect(issuesOf({ modules: ['products', 'channels'], roles: [], fields: [] })).toEqual([
        'modules.1',
      ]);
      expect(issuesOf({ modules: ['roles'], roles: [], fields: [] })).toEqual(['modules.0']);
      expect(issuesOf({ modules: ['custom_fields'], roles: [], fields: [] })).toEqual([
        'modules.0',
      ]);
    });

    it('rejects a missing, malformed or path-like template', async () => {
      const source = await readFile(
        path.join(DEFAULT_TEMPLATES_DIR, 'ecommerce-basic.json'),
        'utf8',
      );
      await writeFile(path.join(directory, 'broken.json'), source.slice(0, 40));
      await writeFile(path.join(directory, 'empty.json'), '{}');

      await expect(loadTemplate('absent', directory)).rejects.toThrow('was not found');
      await expect(loadTemplate('broken', directory)).rejects.toThrow('not valid JSON');
      await expect(loadTemplate('empty', directory)).rejects.toThrow('is invalid');
      await expect(loadTemplate('../secrets', directory)).rejects.toThrow('Invalid template name');
    });
  });
});
