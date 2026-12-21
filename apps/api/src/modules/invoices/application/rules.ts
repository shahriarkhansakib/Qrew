/** What an invoice must satisfy before it is issued or revised. */
import type { ComputedInvoice, InvoiceProblem } from '@qrew/contracts';
import { AppError, ValidationError } from '../../../shared/errors.js';

export function assertDueDate(issueDate: string | null, dueDate: string | null): void {
  if (issueDate && dueDate && dueDate < issueDate) {
    throw new ValidationError('Request validation failed', [
      { field: 'dueDate', message: 'The due date cannot be before the issue date' },
    ]);
  }
}

export function requireComputed(result: {
  readonly computed: ComputedInvoice | null;
  readonly problems: readonly InvoiceProblem[];
}): ComputedInvoice {
  if (result.computed) return result.computed;
  throw new AppError({
    code: 'INVOICE_FORMULA_ERROR',
    message: 'Fix the formula errors first',
    statusCode: 422,
    exposeMessage: true,
    details: result.problems.map(({ code, message, location }) => ({
      field: Object.values(location).join('.'),
      message,
      code,
    })),
  });
}

/** The ledger holds charges as positive amounts, so there is nothing to post for a negative one. */
export function requireTotalNotNegative(totalMinor: number): void {
  if (totalMinor < 0) {
    throw new AppError({
      code: 'INVOICE_NEGATIVE_TOTAL',
      message: 'An invoice with a negative total cannot be issued',
      statusCode: 422,
      exposeMessage: true,
    });
  }
}
