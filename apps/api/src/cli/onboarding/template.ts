import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  CreateFieldDefinitionRequestSchema,
  OFFICE_MODULE_DEPENDENCIES,
  OfficeModuleKeySchema,
  RoleKeySchema,
} from '@qrew/contracts';
import { z } from 'zod';
import { isPermissionEligibleForCustomRole, SYSTEM_ROLE_KEYS } from '../../modules/authz/index.js';
import { typeTakesOptions } from '../../modules/commerce/index.js';
import { ValidationError } from '../../shared/errors.js';

export const DEFAULT_TEMPLATES_DIR = path.resolve(import.meta.dirname, '../templates');

const RoleSchema = z
  .strictObject({
    key: RoleKeySchema,
    name: z.string().trim().min(2).max(100),
    scope: z.enum(['tenant', 'office']),
    permissions: z.array(z.string()),
  })
  .superRefine((role, ctx) => {
    if (SYSTEM_ROLE_KEYS.has(role.key)) {
      ctx.addIssue({ code: 'custom', path: ['key'], message: `'${role.key}' is a system role` });
    }
    role.permissions.forEach((permission, index) => {
      if (!isPermissionEligibleForCustomRole(permission, role.scope)) {
        ctx.addIssue({
          code: 'custom',
          path: ['permissions', index],
          message: `'${permission}' is not a permission a ${role.scope} role can hold`,
        });
      }
    });
  });

const FieldSchema = CreateFieldDefinitionRequestSchema.omit({ sortOrder: true })
  /** `public` fields are shown by the Storefront API. */
  .extend({ public: z.boolean().default(false) })
  .superRefine((field, ctx) => {
    if (typeTakesOptions(field.type) !== Boolean(field.options?.length)) {
      ctx.addIssue({
        code: 'custom',
        path: ['options'],
        message: typeTakesOptions(field.type)
          ? `A ${field.type} field needs at least one option`
          : `A ${field.type} field does not take options`,
      });
    }
  });

function isUnique(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}

export const OnboardingTemplateSchema = z.strictObject({
  modules: z
    .array(OfficeModuleKeySchema)
    .refine(isUnique, 'Modules must be unique')
    .superRefine((modules, ctx) => {
      const present = new Set(modules);
      modules.forEach((moduleKey, index) => {
        const missing = OFFICE_MODULE_DEPENDENCIES[moduleKey].filter((dep) => !present.has(dep));
        if (missing.length > 0) {
          ctx.addIssue({
            code: 'custom',
            path: [index],
            message: `'${moduleKey}' requires ${missing.map((dep) => `'${dep}'`).join(', ')}`,
          });
        }
      });
    }),
  roles: z
    .array(RoleSchema)
    .refine((roles) => isUnique(roles.map((role) => role.key)), 'Role keys must be unique'),
  fields: z
    .array(FieldSchema)
    .refine(
      (fields) => isUnique(fields.map((field) => `${field.entity}.${field.key}`)),
      'Field keys must be unique per entity',
    ),
});

export type OnboardingTemplate = z.infer<typeof OnboardingTemplateSchema>;

export async function loadTemplate(
  name: string,
  templatesDir = DEFAULT_TEMPLATES_DIR,
): Promise<OnboardingTemplate> {
  // A name, never a path.
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
    throw new ValidationError(`Invalid template name '${name}'`);
  }

  let raw: string;
  try {
    raw = await readFile(path.join(templatesDir, `${name}.json`), 'utf8');
  } catch {
    throw new ValidationError(`Template '${name}' was not found`);
  }

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new ValidationError(`Template '${name}' is not valid JSON`);
  }

  const parsed = OnboardingTemplateSchema.safeParse(json);
  if (!parsed.success) {
    throw new ValidationError(
      `Template '${name}' is invalid`,
      parsed.error.issues.map((issue) => ({
        field: issue.path.join('.'),
        message: issue.message,
        code: issue.code,
      })),
    );
  }
  return parsed.data;
}
