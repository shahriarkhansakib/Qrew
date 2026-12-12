import type { CustomFieldEntity } from '@qrew/contracts';
import { type ErrorDetail, ValidationError } from '../../../shared/errors.js';
import type { FieldDefinitionRecord } from '../domain/commerce.js';
import {
  type CustomFieldValues,
  mergeCustomFields,
  validateCustomFields,
} from '../domain/custom-fields.js';

/** Runs the custom field validator, collecting its failures under `fieldPrefix`. */
export function customValues(
  entity: CustomFieldEntity,
  values: Readonly<Record<string, unknown>>,
  definitions: readonly FieldDefinitionRecord[],
  details: ErrorDetail[],
  { fieldPrefix = '', stored }: { fieldPrefix?: string; stored?: CustomFieldValues } = {},
): CustomFieldValues {
  try {
    const valid = validateCustomFields(entity, values, definitions, {
      partial: stored !== undefined,
    });
    return mergeCustomFields(stored ?? {}, valid);
  } catch (error) {
    if (!(error instanceof ValidationError)) {
      throw error;
    }
    details.push(
      ...(error.details ?? []).map((detail) => ({
        ...detail,
        field: `${fieldPrefix}${detail.field}`,
      })),
    );
    return {};
  }
}

export function assertValid(details: readonly ErrorDetail[]): void {
  if (details.length > 0) {
    throw new ValidationError('Request validation failed', details);
  }
}
