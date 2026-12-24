/** Turns a stored invoice into what is printed, with `@qrew/formula` doing every number. */
import {
  type ComputedInvoice,
  CURRENCY_MINOR_UNITS,
  convertToInvoiceCurrency,
  type InvoiceDocument,
  type InvoiceFormulaWarning,
  type InvoiceHeaderValues,
  type InvoiceProblem,
} from '@qrew/contracts';
import {
  computeDocument,
  type DocumentError,
  type DocumentWarning,
  validateDocument,
} from '@qrew/formula';
import {
  builtInFileValue,
  expenseTokens,
  type InvoiceFile,
  isBuiltInFileField,
  isNumericValue,
  referencedTokens,
  toEngineDocument,
  toValidationDocument,
} from './file-values.js';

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
  /** The rows of the invoice's template version, id to label: a formula may name a removed one. */
  readonly templateRows: Readonly<Record<string, string>>;
  /** The file of a `file` invoice, as it is now. */
  readonly file?: InvoiceFile | null | undefined;
  /** What an issued invoice printed; used instead of the live client and file. */
  readonly frozen?: FrozenValues | undefined;
}

export interface FrozenValues {
  readonly billedTo: string | null;
  /** Header cell id to the printed value of a `client` or `file` cell. */
  readonly cells: Readonly<Record<string, string>>;
  /** `EXP_<TOKEN>` to its total in the office currency. */
  readonly expenses: Readonly<Record<string, string>>;
}

/**
 * The values a revision keeps: expense totals, and cells that showed the same client or file field
 * before. A cell or token the edit adds or repoints has no printed value yet, so it reads live.
 */
export function frozenValues(
  stored: InvoiceDocument,
  next: InvoiceDocument,
  printed: ComputedInvoice,
): FrozenValues {
  const fieldOf = (document: InvoiceDocument) =>
    new Map(
      document.header.cells.flatMap((cell) =>
        cell.source.kind === 'client' || cell.source.kind === 'file'
          ? [[cell.id, `${cell.source.kind}:${cell.source.field}`] as const]
          : [],
      ),
    );
  const before = fieldOf(stored);
  const after = fieldOf(next);
  return {
    billedTo: printed.billedTo,
    cells: Object.fromEntries(
      printed.header.cells
        .filter((cell) => before.has(cell.id) && before.get(cell.id) === after.get(cell.id))
        .map((cell) => [cell.id, cell.value]),
    ),
    expenses: printed.officeExpenseValues ?? printed.expenseValues ?? {},
  };
}

export interface ComputeInvoiceResult {
  /** `null` while formula errors stop the computation. */
  readonly computed: ComputedInvoice | null;
  readonly problems: InvoiceProblem[];
  /** Never a reason to refuse anything; empty when nothing was computed. */
  readonly formulaWarnings: InvoiceFormulaWarning[];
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

const toWarning = ({ code, message, location }: DocumentWarning): InvoiceFormulaWarning => ({
  code,
  message,
  location,
});

/**
 * Puts the value of every `file` cell into `headerValues`. A missing custom field is a problem on
 * its cell; it stops the computation only when a formula reads the cell, as a non-number does.
 */
function fillFileCells(input: ComputeInvoiceInput, headerValues: Record<string, string>) {
  const { document, file, frozen } = input;
  const read = referencedTokens(document);
  const problems: InvoiceProblem[] = [];
  const numbers = new Set<string>();
  let blocked = false;
  for (const cell of document.header.cells) {
    if (cell.source.kind !== 'file') continue;
    const { field } = cell.source;
    const builtIn = isBuiltInFileField(field);
    const printed =
      frozen && Object.hasOwn(frozen.cells, cell.id) ? frozen.cells[cell.id] : undefined;
    let value = printed ?? '';
    let missing = false;
    if (printed === undefined && file) {
      if (builtIn) value = builtInFileValue(field, file);
      else if (Object.hasOwn(file.fields, field)) value = fieldText(file.fields[field]);
      missing = !builtIn && value.trim() === '';
    }
    headerValues[cell.id] = value;

    const used = read.has(cell.id);
    const numeric = isNumericValue(value);
    if (numeric) numbers.add(cell.id);
    if (missing) {
      problems.push({
        code: 'FILE_VALUE_MISSING',
        message: `The file has no value for '${field}'`,
        location: { kind: 'header', cellId: cell.id },
      });
      blocked ||= used;
    } else if (used && !builtIn && !numeric) {
      problems.push({
        code: 'FILE_VALUE_NOT_NUMERIC',
        message: `The file value of '${field}' is not a number`,
        location: { kind: 'header', cellId: cell.id },
      });
      blocked = true;
    }
  }
  return { problems, blocked, numbers, read };
}

export function computeInvoice(input: ComputeInvoiceInput): ComputeInvoiceResult {
  const { document, client, recipientName } = input;
  const headerValues = keepInputValues(document, input.headerValues);
  /* A typed recipient is part of the invoice, so there is nothing of it to keep frozen. */
  const frozen = client ? input.frozen : undefined;
  const fileCells = fillFileCells(input, headerValues);
  if (fileCells.blocked) {
    return { computed: null, problems: fileCells.problems, formulaWarnings: [] };
  }
  const expenses = { ...input.file?.expenses, ...input.frozen?.expenses };
  const minorDigits = CURRENCY_MINOR_UNITS[input.currency] ?? 2;
  /* Expenses are in the office currency; another invoice currency needs the rate. */
  const foreign = input.file ? input.file.currency !== input.currency : false;
  const rate = input.exchangeRate;
  if (foreign && !rate && expenseTokens(fileCells.read).length > 0) {
    return {
      computed: null,
      problems: [
        ...fileCells.problems,
        {
          code: 'EXCHANGE_RATE_MISSING',
          message: `Enter the exchange rate (${input.file?.currency} per 1 ${input.currency}) to bill expenses`,
          location: { kind: 'document' },
        },
      ],
      formulaWarnings: [],
    };
  }
  const officeExpenseOf = (token: string) =>
    Object.hasOwn(expenses, token) ? (expenses[token] as string) : undefined;
  const expenseOf = (token: string) => {
    const value = officeExpenseOf(token);
    if (value === undefined || !foreign || !rate) return value;
    return convertToInvoiceCurrency(value, rate, minorDigits);
  };
  for (const cell of document.header.cells) {
    if (cell.source.kind === 'client') {
      headerValues[cell.id] =
        frozen && Object.hasOwn(frozen.cells, cell.id)
          ? (frozen.cells[cell.id] as string)
          : clientValue(cell.source.field, client, recipientName);
    }
  }

  const engineDocument = toEngineDocument(document, (cellId) => fileCells.numbers.has(cellId));
  const result = computeDocument(engineDocument, {
    headerValues,
    resolveExpenseCategory: expenseOf,
    minorDigits,
    templateRows: input.templateRows,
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
    const all = validateDocument(toValidationDocument(document), {
      kind: input.file ? 'file' : 'general',
      templateRows: input.templateRows,
    }).filter(({ location }) => !('sectionId' in location && location.sectionId === null));
    const errors = (all.length > 0 ? all : [result.error]).map(toProblem);
    return { computed: null, problems: [...fileCells.problems, ...errors], formulaWarnings: [] };
  }

  const valuesOf = (read: (token: string) => string | undefined) =>
    Object.fromEntries(
      expenseTokens(fileCells.read).flatMap((token) => {
        const value = read(token);
        return value === undefined ? [] : [[token, value] as const];
      }),
    );
  const expenseValues = valuesOf(expenseOf);

  return {
    computed: {
      ...result.value,
      currency: input.currency,
      billedTo: frozen ? frozen.billedTo : (client?.name ?? recipientName),
      issueDate: input.issueDate,
      dueDate: input.dueDate,
      paymentTerms: input.paymentTerms,
      exchangeRate: input.exchangeRate,
      ...(Object.keys(expenseValues).length > 0 ? { expenseValues } : {}),
      ...(foreign && Object.keys(expenseValues).length > 0
        ? { officeExpenseValues: valuesOf(officeExpenseOf) }
        : {}),
    },
    problems: fileCells.problems,
    formulaWarnings: result.warnings.map(toWarning),
  };
}
