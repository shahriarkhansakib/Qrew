import type { CustomFieldType } from '@qrew/contracts';
import { describe, expect, it } from 'vitest';
import { ValidationError } from '../../../shared/errors.js';
import { validateCustomFields } from './custom-fields.js';

function field(
  key: string,
  type: CustomFieldType,
  overrides: { required?: boolean; options?: string[]; retiredAt?: Date } = {},
) {
  return {
    entity: 'product' as const,
    key,
    type,
    required: overrides.required ?? false,
    options: overrides.options ?? [],
    retiredAt: overrides.retiredAt ?? null,
  };
}

const COLOURS = ['red', 'blue'];

function errorsOf(run: () => unknown): { field?: string; code?: string }[] {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ValidationError);
    return (error as ValidationError).details?.map(({ field, code }) => ({ field, code })) ?? [];
  }
  throw new Error('Expected a ValidationError');
}

describe('validateCustomFields', () => {
  describe('happy paths', () => {
    it('accepts a valid value of every field type', () => {
      const definitions = [
        field('name', 'text'),
        field('notes', 'textarea'),
        field('weight', 'number'),
        field('fragile', 'checkbox'),
        field('made_on', 'date'),
        field('colour', 'select', { options: COLOURS }),
        field('tags', 'multiselect', { options: COLOURS }),
        field('link', 'url'),
        field('contact', 'email'),
        field('phone', 'tel'),
      ];
      const values = {
        name: 'Shirt',
        notes: 'Soft\ncotton',
        weight: 0,
        fragile: false,
        made_on: '2028-02-29',
        colour: 'red',
        tags: ['blue', 'red'],
        link: 'https://example.com/a',
        contact: 'shop@example.com',
        phone: '+880 1711-000000',
      };

      expect(validateCustomFields('product', values, definitions, { partial: false })).toEqual(
        values,
      );
    });
  });

  describe('edge cases', () => {
    it('accepts an empty multiselect when not required', () => {
      const definitions = [field('tags', 'multiselect', { options: COLOURS })];

      expect(
        validateCustomFields('product', { tags: [] }, definitions, { partial: false }),
      ).toEqual({ tags: [] });
    });

    it('trims select and multiselect values alike', () => {
      const definitions = [
        field('colour', 'select', { options: COLOURS }),
        field('tags', 'multiselect', { options: COLOURS }),
      ];

      expect(
        validateCustomFields('product', { colour: ' red ', tags: [' blue '] }, definitions, {
          partial: false,
        }),
      ).toEqual({ colour: 'red', tags: ['blue'] });
    });

    it('checks only the supplied keys on a partial write', () => {
      const definitions = [field('name', 'text', { required: true }), field('weight', 'number')];

      expect(
        validateCustomFields('product', { weight: 2 }, definitions, { partial: true }),
      ).toEqual({ weight: 2 });
    });

    it('returns null to clear an optional field and omits what was not supplied', () => {
      const definitions = [field('name', 'text'), field('weight', 'number')];

      expect(
        validateCustomFields('product', { name: '  ' }, definitions, { partial: false }),
      ).toEqual({ name: null });
    });

    it('ignores retired definitions and definitions of another entity', () => {
      const definitions = [
        field('old', 'text', { required: true, retiredAt: new Date() }),
        { ...field('address', 'text', { required: true }), entity: 'customer' as const },
      ];

      expect(validateCustomFields('product', {}, definitions, { partial: false })).toEqual({});
    });
  });

  describe('error cases', () => {
    it('reports one detail per failing field', () => {
      const definitions = [
        field('name', 'text', { required: true }),
        field('colour', 'select', { options: COLOURS }),
        field('weight', 'number'),
      ];

      const details = errorsOf(() =>
        validateCustomFields('product', { colour: 'green', weight: '2', extra: 1 }, definitions, {
          partial: false,
        }),
      );

      expect(details).toEqual([
        { field: 'fields.extra', code: 'unknown_field' },
        { field: 'fields.name', code: 'required' },
        { field: 'fields.colour', code: 'invalid_option' },
        { field: 'fields.weight', code: 'invalid_type' },
      ]);
    });

    it.each([
      ['number', Number.NaN],
      ['number', ''],
      ['checkbox', 'yes'],
      ['date', '2026-02-30'],
      ['date', '2026-13-01'],
      ['url', 'javascript:alert(1)'],
      ['email', 'not-an-email'],
      ['tel', '12'],
      ['text', 'x'.repeat(501)],
      ['text', []],
      ['multiselect', ['red', 'red']],
      ['multiselect', 'red'],
    ] as const)('rejects a bad %s value: %j', (type, value) => {
      const definitions = [field('value', type, { options: COLOURS })];

      expect(
        errorsOf(() => validateCustomFields('product', { value }, definitions, { partial: false })),
      ).toHaveLength(1);
    });

    it('refuses to clear a required field on a partial write', () => {
      const definitions = [field('name', 'text', { required: true })];

      expect(
        errorsOf(() =>
          validateCustomFields('product', { name: null }, definitions, { partial: true }),
        ),
      ).toEqual([{ field: 'fields.name', code: 'required' }]);
    });

    it('treats a retired key and object prototype keys as unknown', () => {
      const definitions = [field('old', 'text', { retiredAt: new Date() })];
      const values = JSON.parse('{"old":"x","__proto__":"y","constructor":"z"}');

      expect(
        errorsOf(() => validateCustomFields('product', values, definitions, { partial: true })),
      ).toHaveLength(3);
    });
  });
});
