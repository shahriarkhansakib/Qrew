/** Turns a stored invoice into what is printed, with `@qrew/formula` doing every number. */
import {
  type ComputedInvoice,
  CURRENCY_MINOR_UNITS,
  type InvoiceDocument,
  type InvoiceHeaderValues,
  type InvoiceProblem,
} from '@qrew/contracts';
import { computeDocument, type DocumentError, validateDocument } from '@qrew/formula';

/** The live client a draft's `client` header cells read. */
export interface InvoiceClient {
  readonly name: string;
  readonly phone: string | null;
  readonly email: string | null;
  readonly fields: Readonly<Record<string, unknown>>;
}

export interface ComputeInvoiceInput {
  readonly document: InvoiceDocument;
  readonly headerValues: InvoiceHeaderValues;
  readonly client: InvoiceClient | null;
  readonly recipientName: string | null;
  readonly number: string;
  readonly issueDate: string | null;
  readonly dueDate: string | null;
  readonly paymentTerms: string | null;
  readonly exchangeRate: string | null;
  readonly currency: string;
}

export interface ComputeInvoiceResult {
  /** `null` while formula errors stop the computation. */
  readonly computed: ComputedInvoice | null;
  readonly problems: InvoiceProblem[];
}

/** Only the values of `input` cells are stored; everything else is derived. */
export function keepInputValues(
  document: InvoiceDocument,
  values: InvoiceHeaderValues,
): InvoiceHeaderValues {
  const inputs = new Set(
    document.header.cells.filter((cell) => cell.source.kind === 'input').map((cell) => cell.id),
  );
  return Object.fromEntries(Object.entries(values).filter(([id]) => inputs.has(id)));
}

function fieldText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return Array.isArray(value) ? value.map(fieldText).join(', ') : String(value);
}

function clientValue(
  field: string,
  client: InvoiceClient | null,
  recipientName: string | null,
): string {
  if (!client) return field === 'name' ? (recipientName ?? '') : '';
  if (field === 'name' || field === 'phone' || field === 'email') return client[field] ?? '';
  return Object.hasOwn(client.fields, field) ? fieldText(client.fields[field]) : '';
}

const toProblem = ({ code, message, location }: DocumentError): InvoiceProblem => ({
  code,
  message,
  location,
});

export function computeInvoice(input: ComputeInvoiceInput): ComputeInvoiceResult {
  const { document, client, recipientName } = input;
  const headerValues = keepInputValues(document, input.headerValues);
  for (const cell of document.header.cells) {
    if (cell.source.kind === 'client') {
      headerValues[cell.id] = clientValue(cell.source.field, client, recipientName);
    }
  }

  const result = computeDocument(document, {
    headerValues,
    minorDigits: CURRENCY_MINOR_UNITS[input.currency] ?? 2,
    invoiceFields: {
      number: input.number,
      issue_date: input.issueDate ?? '',
      due_date: input.dueDate ?? '',
      payment_terms: input.paymentTerms ?? '',
      exchange_rate: input.exchangeRate ?? '',
    },
  });

  if (!result.ok) {
    /* Reserved rows are not computed, so their errors do not stop an invoice. */
    const all = validateDocument(document, { kind: 'general' }).filter(
      ({ location }) => !('sectionId' in location && location.sectionId === null),
    );
    return { computed: null, problems: (all.length > 0 ? all : [result.error]).map(toProblem) };
  }

  return {
    computed: {
      ...result.value,
      currency: input.currency,
      billedTo: client?.name ?? recipientName,
      issueDate: input.issueDate,
      dueDate: input.dueDate,
      paymentTerms: input.paymentTerms,
      exchangeRate: input.exchangeRate,
    },
    problems: [],
  };
}
