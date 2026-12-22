import type { CustomFieldEntity, CustomFieldType, OfficeModuleKey } from '@qrew/contracts';
import { z } from 'zod';
import { type ErrorDetail, ValidationError } from '../../../shared/errors.js';
import type { FieldDefinitionRecord } from './commerce.js';

export type CustomFieldValue = string | number | boolean | string[];

type Definition = Pick<
  FieldDefinitionRecord,
  'entity' | 'key' | 'type' | 'required' | 'options' | 'retiredAt'
>;

const MAX_LENGTH = { text: 500, textarea: 5000 } as const;
const HttpUrlSchema = z.url({ protocol: /^https?$/ }).max(2048);
const EmailSchema = z.email().max(254);
const PHONE_PATTERN = /^\+?[0-9 ().-]{3,32}$/;

/** The module whose page an entity's custom fields belong to (ADR-0011 section 5). */
export const CUSTOM_FIELD_ENTITY_MODULES: Readonly<Record<CustomFieldEntity, OfficeModuleKey>> = {
  product: 'products',
  variant: 'products',
  customer: 'clients',
  file: 'ops_files',
};

export function typeTakesOptions(type: CustomFieldType): boolean {
  return type === 'select' || type === 'multiselect';
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

/** No value: it clears an optional field and fails a required one. */
function isEmpty(type: CustomFieldType, value: unknown): boolean {
  if (value === undefined || value === null) {
    return true;
  }
  if (type === 'multiselect') {
    return Array.isArray(value) && value.length === 0;
  }
  if (type === 'number' || type === 'checkbox') {
    return false;
  }
  return typeof value === 'string' && value.trim() === '';
}

type Parsed =
  | { readonly ok: true; readonly value: CustomFieldValue }
  | { readonly ok: false; readonly message: string; readonly code: string };

const ok = (value: CustomFieldValue): Parsed => ({ ok: true, value });
const invalid = (message: string, code = 'invalid_type'): Parsed => ({
  ok: false,
  message,
  code,
});

function parseValue({ type, options }: Definition, value: unknown): Parsed {
  if (type === 'number') {
    return typeof value === 'number' && Number.isFinite(value)
      ? ok(value)
      : invalid('Expected a number');
  }
  if (type === 'checkbox') {
    return typeof value === 'boolean' ? ok(value) : invalid('Expected true or false');
  }
  if (type === 'multiselect') {
    if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
      return invalid('Expected a list of options');
    }
    const items = value.map((item: string) => item.trim());
    return new Set(items).size === items.length && items.every((item) => options.includes(item))
      ? ok(items)
      : invalid('Expected distinct values from the field options', 'invalid_option');
  }

  if (typeof value !== 'string') {
    return invalid('Expected a string');
  }
  const text = value.trim();
  switch (type) {
    case 'select':
      return options.includes(text)
        ? ok(text)
        : invalid('Expected one of the field options', 'invalid_option');
    case 'date':
      return isCalendarDate(text)
        ? ok(text)
        : invalid('Expected a date as YYYY-MM-DD', 'invalid_format');
    case 'url':
      return HttpUrlSchema.safeParse(text).success
        ? ok(text)
        : invalid('Expected an http or https URL', 'invalid_format');
    case 'email':
      return EmailSchema.safeParse(text).success
        ? ok(text)
        : invalid('Expected an email address', 'invalid_format');
    case 'tel':
      return PHONE_PATTERN.test(text) && text.replace(/\D/g, '').length >= 3
        ? ok(text)
        : invalid('Expected a phone number', 'invalid_format');
    default:
      return text.length <= MAX_LENGTH[type]
        ? ok(text)
        : invalid(`Expected at most ${MAX_LENGTH[type]} characters`, 'too_big');
  }
}

/**
 * Validates the custom field values of a record write against the office's definitions.
 *
 * A full write (`partial: false`) must supply every required field. A partial write only
 * validates the supplied keys, so records saved before a field became required stay usable.
 * In the result, `null` means "clear this field"; keys that were not supplied are absent.
 *
 * @throws ValidationError with one `details[]` entry per failing field (`fields.<key>`).
 */
export function validateCustomFields(
  entity: CustomFieldEntity,
  values: Readonly<Record<string, unknown>>,
  definitions: readonly Definition[],
  { partial }: { readonly partial: boolean },
): Record<string, CustomFieldValue | null> {
  const active = new Map(
    definitions
      .filter((definition) => definition.entity === entity && !definition.retiredAt)
      .map((definition) => [definition.key, definition]),
  );
  const details: ErrorDetail[] = [];
  const result: [string, CustomFieldValue | null][] = [];
  const fail = (key: string, message: string, code: string) => {
    details.push({ field: `fields.${key}`, message, code });
  };

  for (const key of Object.keys(values)) {
    if (!active.has(key)) {
      fail(key, 'Unknown field', 'unknown_field');
    }
  }

  for (const [key, definition] of active) {
    const supplied = Object.hasOwn(values, key);
    if (!supplied && partial) {
      continue;
    }
    const value = supplied ? values[key] : undefined;

    if (isEmpty(definition.type, value)) {
      if (definition.required) {
        fail(key, 'This field is required', 'required');
      } else if (supplied) {
        result.push([key, Array.isArray(value) ? [] : null]);
      }
      continue;
    }

    const parsed = parseValue(definition, value);
    if (parsed.ok) {
      result.push([key, parsed.value]);
    } else {
      fail(key, parsed.message, parsed.code);
    }
  }

  if (details.length > 0) {
    throw new ValidationError('Custom field validation failed', details);
  }
  return Object.fromEntries(result);
}

export type CustomFieldValues = Record<string, CustomFieldValue>;

/** Applies validated custom values on top of the stored ones; `null` removes the key. */
export function mergeCustomFields(
  stored: Readonly<CustomFieldValues>,
  changes: Readonly<Record<string, CustomFieldValue | null>>,
): CustomFieldValues {
  const merged = new Map(Object.entries(stored));
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) {
      merged.delete(key);
    } else {
      merged.set(key, value);
    }
  }
  return Object.fromEntries(merged);
}
