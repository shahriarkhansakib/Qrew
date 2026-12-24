import { z } from 'zod';
import { createPaginatedResponseSchema, PaginationQuerySchema, UuidV7Schema } from './common.js';
import { Iso4217CurrencyCodeSchema } from './currency.js';
import {
  NumberFormatSchema,
  NumberResetPeriodSchema,
  numberResetProblem,
  parseNumberFormat,
} from './numbering.js';

/**
 * Invoice templates and invoices (ADR-0010). `InvoiceDocument` is what a template and an invoice
 * store; `ComputedInvoice` is what the API, the print view and the PDF render.
 */

export const MAX_INVOICE_ROWS = 500;
export const MAX_INVOICE_SECTIONS = 30;
export const MAX_INVOICE_COLUMNS = 20;
export const MAX_INVOICE_CONSTANTS = 100;
export const MAX_INVOICE_HEADER_COLS = 5;
export const MAX_INVOICE_HEADER_ROWS = 100;
/** Size of a document as UTF-8 JSON. */
export const MAX_INVOICE_DOCUMENT_BYTES = 512 * 1024;
/** Same cap as `MAX_FORMULA_LENGTH` in `@qrew/formula`. */
export const MAX_INVOICE_FORMULA_LENGTH = 4096;

export const INVOICE_KINDS = ['general', 'file', 'order'] as const;
export const InvoiceKindSchema = z.enum(INVOICE_KINDS);
export type InvoiceKind = z.infer<typeof InvoiceKindSchema>;

/** Kinds that can be created today; `order` comes later. */
export const AVAILABLE_INVOICE_KINDS = [
  'general',
  'file',
] as const satisfies readonly InvoiceKind[];

/**
 * A `bill` posts to the client ledger. An `estimate` is drafted, numbered, issued, revised and
 * voided the same way and never posts. There is no link or conversion between the two.
 */
export const INVOICE_DOCUMENT_TYPES = ['bill', 'estimate'] as const;
export const InvoiceDocumentTypeSchema = z.enum(INVOICE_DOCUMENT_TYPES);
export type InvoiceDocumentType = z.infer<typeof InvoiceDocumentTypeSchema>;

export const InvoiceStatusSchema = z.enum(['draft', 'issued', 'void']);
export type InvoiceStatus = z.infer<typeof InvoiceStatusSchema>;

export const InvoiceTemplateStatusSchema = z.enum(['active', 'archived']);
export type InvoiceTemplateStatus = z.infer<typeof InvoiceTemplateStatusSchema>;

/** `.5` as `0.5` and `12.` as `12`. */
const plainDecimal = (value: string) =>
  value.replace(/^(-?)\.(?=\d)/, (_, sign: string) => `${sign}0.`).replace(/^(-?\d+)\.$/, '$1');

/** A plain decimal string: no exponent, no grouping. `.5` and `12.` are accepted and made plain. */
export const DecimalStringSchema = z
  .string()
  .overwrite(plainDecimal)
  /* An exact quotient has 50 significant digits; the cap must never reject a computed value. */
  .max(100)
  .regex(/^-?\d+(\.\d+)?$/, 'Expected a plain decimal number');
export type Decimal = z.infer<typeof DecimalStringSchema>;

/** Stable id of a token; formulas use it as `{{$tok:<id>}}`. Never reused. */
export const TokenIdSchema = UuidV7Schema;
export type TokenId = z.infer<typeof TokenIdSchema>;

const LabelSchema = z.string().max(200);
const TextSchema = z.string().max(2000);
const FormulaSchema = z.string().max(MAX_INVOICE_FORMULA_LENGTH);

export const InvoiceHeaderSourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('empty') }),
  /** Fixed on the template. */
  z.strictObject({ kind: z.literal('text'), text: TextSchema }),
  /** Typed on each invoice. */
  z.strictObject({
    kind: z.literal('input'),
    type: z.enum(['text', 'number', 'date']),
    defaultValue: TextSchema,
  }),
  /** `name`, `phone`, `email` or a client custom-field key. */
  z.strictObject({ kind: z.literal('client'), field: z.string().min(1).max(100) }),
  /** `file` documents only: `number`, `title`, `stage`, `client_name` or a file custom-field key. */
  z.strictObject({ kind: z.literal('file'), field: z.string().min(1).max(100) }),
  z.strictObject({
    kind: z.literal('invoice'),
    field: z.enum(['number', 'issue_date', 'due_date', 'payment_terms', 'exchange_rate']),
  }),
]);
export type InvoiceHeaderSource = z.infer<typeof InvoiceHeaderSourceSchema>;

export const InvoiceHeaderCellSchema = z.strictObject({
  id: TokenIdSchema,
  /** Zero-based position in the header grid. */
  row: z.number().int().min(0),
  col: z.number().int().min(0),
  rowspan: z.number().int().min(1),
  colspan: z.number().int().min(1),
  label: LabelSchema,
  source: InvoiceHeaderSourceSchema,
});
export type InvoiceHeaderCell = z.infer<typeof InvoiceHeaderCellSchema>;

export const InvoiceConstantSchema = z.strictObject({
  id: TokenIdSchema,
  label: LabelSchema,
  value: DecimalStringSchema,
});
export type InvoiceConstant = z.infer<typeof InvoiceConstantSchema>;

export const InvoiceColumnSchema = z.strictObject({
  id: TokenIdSchema,
  label: LabelSchema,
  type: z.enum(['serial', 'text', 'number', 'date', 'select']),
  /** Exactly one column, of type `number`, is the `amount`. */
  role: z.enum(['description', 'amount']).nullable(),
  align: z.enum(['left', 'center', 'right']),
  width: z.number().positive().max(10_000).nullable(),
  options: z.array(LabelSchema).max(200),
  /** Number columns only; a column id in it means that row's cell. */
  formula: FormulaSchema.nullable(),
  totaled: z.boolean(),
  /**
   * Number columns only: rounds the column's cells and total; `null` keeps them exact. Always
   * `null` on the amount column, which follows the currency.
   */
  decimals: z.number().int().min(0).max(6).nullable(),
});
export type InvoiceColumn = z.infer<typeof InvoiceColumnSchema>;

export const InvoiceRowOriginSchema = z.enum(['template', 'reserved', 'custom']);
export type InvoiceRowOrigin = z.infer<typeof InvoiceRowOriginSchema>;

export const InvoiceRowSchema = z.strictObject({
  id: TokenIdSchema,
  origin: InvoiceRowOriginSchema,
  /** Its values cannot be changed on an invoice. */
  locked: z.boolean(),
  /** Column id to the typed value. */
  cells: z.record(TokenIdSchema, TextSchema),
  /** Sets the amount cell; wins over the column formula. */
  formula: FormulaSchema.nullable(),
});
export type InvoiceRow = z.infer<typeof InvoiceRowSchema>;

export const InvoiceChargeSchema = z.strictObject({
  id: TokenIdSchema,
  label: LabelSchema,
  formula: FormulaSchema,
});
export type InvoiceCharge = z.infer<typeof InvoiceChargeSchema>;

export const InvoiceSectionSchema = z.strictObject({
  /** The section's id as a token is its subtotal. */
  id: TokenIdSchema,
  title: LabelSchema,
  rows: z.array(InvoiceRowSchema).max(MAX_INVOICE_ROWS),
  /** VAT, tax, discount. */
  charges: z.array(InvoiceChargeSchema).max(50),
  /** Token for the sum of the rows, before charges. */
  baseId: TokenIdSchema,
  /** A `null` formula means base plus charges. */
  subtotal: z.strictObject({ label: LabelSchema, formula: FormulaSchema.nullable() }),
});
export type InvoiceSection = z.infer<typeof InvoiceSectionSchema>;

const InvoiceDocumentShape = z.strictObject({
  header: z.strictObject({
    cols: z.number().int().min(1).max(MAX_INVOICE_HEADER_COLS),
    rows: z.number().int().min(1).max(MAX_INVOICE_HEADER_ROWS),
    cells: z.array(InvoiceHeaderCellSchema).max(MAX_INVOICE_HEADER_COLS * MAX_INVOICE_HEADER_ROWS),
  }),
  constants: z.array(InvoiceConstantSchema).max(MAX_INVOICE_CONSTANTS),
  columns: z.array(InvoiceColumnSchema).max(MAX_INVOICE_COLUMNS),
  sections: z.array(InvoiceSectionSchema).max(MAX_INVOICE_SECTIONS),
  /** Catalog a user can insert from; not printed until inserted. */
  reservedRows: z.array(InvoiceRowSchema).max(MAX_INVOICE_ROWS),
  /** A `null` formula means the sum of the sections. */
  grandTotal: z.strictObject({
    id: TokenIdSchema,
    label: LabelSchema,
    formula: FormulaSchema.nullable(),
  }),
});

type DocumentShape = z.infer<typeof InvoiceDocumentShape>;
type Issue = (path: (string | number)[], message: string) => void;

function utf8Length(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

function checkUniqueIds(doc: DocumentShape, issue: Issue): void {
  const seen = new Set<string>();
  const claim = (id: string, path: (string | number)[]) => {
    const key = id.toLowerCase();
    if (seen.has(key)) {
      issue(path, 'Ids must be unique within the document');
    }
    seen.add(key);
  };
  doc.header.cells.forEach((cell, i) => {
    claim(cell.id, ['header', 'cells', i, 'id']);
  });
  doc.constants.forEach((constant, i) => {
    claim(constant.id, ['constants', i, 'id']);
  });
  doc.columns.forEach((column, i) => {
    claim(column.id, ['columns', i, 'id']);
  });
  doc.sections.forEach((section, i) => {
    claim(section.id, ['sections', i, 'id']);
    claim(section.baseId, ['sections', i, 'baseId']);
    section.rows.forEach((row, j) => {
      claim(row.id, ['sections', i, 'rows', j, 'id']);
    });
    section.charges.forEach((charge, j) => {
      claim(charge.id, ['sections', i, 'charges', j, 'id']);
    });
  });
  doc.reservedRows.forEach((row, i) => {
    claim(row.id, ['reservedRows', i, 'id']);
  });
  claim(doc.grandTotal.id, ['grandTotal', 'id']);
}

function checkHeaderGrid(header: DocumentShape['header'], issue: Issue): void {
  const taken = new Set<number>();
  header.cells.forEach((cell, i) => {
    if (cell.row + cell.rowspan > header.rows || cell.col + cell.colspan > header.cols) {
      issue(['header', 'cells', i], 'Header cell leaves the grid');
      return;
    }
    let overlaps = false;
    for (let row = cell.row; row < cell.row + cell.rowspan; row += 1) {
      for (let col = cell.col; col < cell.col + cell.colspan; col += 1) {
        const slot = row * header.cols + col;
        overlaps ||= taken.has(slot);
        taken.add(slot);
      }
    }
    if (overlaps) {
      issue(['header', 'cells', i], 'Header cells overlap');
    }
  });
}

function checkColumns(doc: DocumentShape, issue: Issue): void {
  const amounts = doc.columns.filter((column) => column.role === 'amount');
  if (amounts.length !== 1 || amounts[0]?.type !== 'number') {
    issue(['columns'], 'Exactly one number column must have the amount role');
  }
  doc.columns.forEach((column, i) => {
    if (column.formula !== null && column.type !== 'number') {
      issue(['columns', i, 'formula'], 'Only a number column can have a formula');
    }
    if (column.decimals !== null && column.type !== 'number') {
      issue(['columns', i, 'decimals'], 'Only a number column can set decimals');
    } else if (column.decimals !== null && column.role === 'amount') {
      issue(['columns', i, 'decimals'], 'The amount column follows the currency');
    }
  });
}

function checkRows(doc: DocumentShape, issue: Issue): void {
  const columnIds = new Set(doc.columns.map((column) => column.id));
  let count = 0;
  const check = (row: DocumentShape['reservedRows'][number], path: (string | number)[]) => {
    count += 1;
    for (const columnId of Object.keys(row.cells)) {
      if (!columnIds.has(columnId)) {
        issue([...path, 'cells', columnId], 'Cell names an unknown column');
      }
    }
  };
  doc.sections.forEach((section, i) => {
    section.rows.forEach((row, j) => {
      check(row, ['sections', i, 'rows', j]);
    });
  });
  doc.reservedRows.forEach((row, i) => {
    check(row, ['reservedRows', i]);
  });
  if (count > MAX_INVOICE_ROWS) {
    issue(['sections'], `A document holds at most ${MAX_INVOICE_ROWS} rows, reserved ones too`);
  }
}

/** Structure only: formulas are checked by `validateDocument` in `@qrew/formula`. */
export const InvoiceDocumentSchema = InvoiceDocumentShape.superRefine((doc, ctx) => {
  const issue: Issue = (path, message) => ctx.addIssue({ code: 'custom', path, message });
  if (utf8Length(JSON.stringify(doc)) > MAX_INVOICE_DOCUMENT_BYTES) {
    issue([], `Document is larger than ${MAX_INVOICE_DOCUMENT_BYTES / 1024} KB`);
    return;
  }
  checkUniqueIds(doc, issue);
  checkHeaderGrid(doc.header, issue);
  checkColumns(doc, issue);
  checkRows(doc, issue);
});
export type InvoiceDocument = z.infer<typeof InvoiceDocumentSchema>;

export const ComputedInvoiceSchema = z.object({
  /** ISO 4217. */
  currency: z.string().length(3),
  minorDigits: z.number().int().min(0).max(4),
  /*
   * Who and when, as printed. They are part of the snapshot, so an old revision reads back with
   * its own values and a later client rename changes nothing.
   */
  billedTo: z.string().nullable(),
  issueDate: z.iso.date().nullable(),
  dueDate: z.iso.date().nullable(),
  paymentTerms: z.string().nullable(),
  /** Office currency per 1 unit of `currency` (BDT per 1 USD). */
  exchangeRate: DecimalStringSchema.nullable(),
  header: z.object({
    cols: z.number().int().min(1),
    rows: z.number().int().min(1),
    cells: z.array(
      z.object({
        id: TokenIdSchema,
        row: z.number().int().min(0),
        col: z.number().int().min(0),
        rowspan: z.number().int().min(1),
        colspan: z.number().int().min(1),
        label: z.string(),
        /** The resolved text to print. */
        value: z.string(),
      }),
    ),
  }),
  columns: z.array(
    InvoiceColumnSchema.pick({
      id: true,
      label: true,
      type: true,
      role: true,
      align: true,
      width: true,
      totaled: true,
    }),
  ),
  sections: z.array(
    z.object({
      id: TokenIdSchema,
      title: z.string(),
      rows: z.array(
        z.object({
          id: TokenIdSchema,
          origin: InvoiceRowOriginSchema,
          locked: z.boolean(),
          /** Every column's value, computed ones included. */
          cells: z.record(TokenIdSchema, z.string()),
        }),
      ),
      base: DecimalStringSchema,
      charges: z.array(
        z.object({ id: TokenIdSchema, label: z.string(), amount: DecimalStringSchema }),
      ),
      subtotal: z.object({ label: z.string(), amount: DecimalStringSchema }),
    }),
  ),
  /** Column id to total, for totaled columns. */
  columnTotals: z.record(TokenIdSchema, DecimalStringSchema),
  grandTotal: z.object({ label: z.string(), amount: DecimalStringSchema }),
  totalMinor: z.number().int(),
  /** `EXP_<TOKEN>` to the file's expense total the formulas read; kept so a revision can reuse it. */
  expenseValues: z.record(z.string(), DecimalStringSchema).optional(),
  /** The same totals in the office currency, when `expenseValues` was converted from them. */
  officeExpenseValues: z.record(z.string(), DecimalStringSchema).optional(),
});
export type ComputedInvoice = z.infer<typeof ComputedInvoiceSchema>;

/** Which part of the document an error is in. Mirrors `DocumentLocation` in `@qrew/formula`. */
export const InvoiceProblemLocationSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('document') }),
  z.object({ kind: z.literal('header'), cellId: TokenIdSchema }),
  z.object({ kind: z.literal('constant'), constantId: TokenIdSchema }),
  z.object({ kind: z.literal('column'), columnId: TokenIdSchema }),
  /** `sectionId: null` is a reserved row. */
  z.object({ kind: z.literal('row'), sectionId: TokenIdSchema.nullable(), rowId: TokenIdSchema }),
  z.object({
    kind: z.literal('cell'),
    sectionId: TokenIdSchema.nullable(),
    rowId: TokenIdSchema,
    columnId: TokenIdSchema,
  }),
  z.object({ kind: z.literal('charge'), sectionId: TokenIdSchema, chargeId: TokenIdSchema }),
  z.object({ kind: z.literal('base'), sectionId: TokenIdSchema }),
  z.object({ kind: z.literal('subtotal'), sectionId: TokenIdSchema }),
  z.object({ kind: z.literal('grandTotal') }),
]);
export type InvoiceProblemLocation = z.infer<typeof InvoiceProblemLocationSchema>;

export const InvoiceProblemSchema = z.object({
  code: z.string(),
  message: z.string(),
  location: InvoiceProblemLocationSchema,
});
export type InvoiceProblem = z.infer<typeof InvoiceProblemSchema>;

/**
 * Something to tell the user that stops nothing: never blocks a save or an issue. `location` is the
 * formula. `ROW_NOT_ON_INVOICE`: it names a line of the template that was removed, which counts as 0;
 * the message says which line.
 */
export const InvoiceFormulaWarningSchema = z.object({
  code: z.enum(['ROW_NOT_ON_INVOICE']),
  message: z.string(),
  location: InvoiceProblemLocationSchema,
});
export type InvoiceFormulaWarning = z.infer<typeof InvoiceFormulaWarningSchema>;

/** One thing a template upgrade or a revision would change. */
export const InvoiceDifferenceSchema = z.object({
  kind: z.enum(['added', 'removed', 'changed']),
  target: z.enum(['header', 'constant', 'column', 'section', 'row', 'charge', 'total', 'field']),
  /** `null` for invoice fields such as the due date. */
  id: TokenIdSchema.nullable(),
  label: z.string(),
  before: z.string().nullable(),
  after: z.string().nullable(),
});
export type InvoiceDifference = z.infer<typeof InvoiceDifferenceSchema>;

const LockVersionSchema = z.number().int().min(0);
const ReasonSchema = z.string().trim().min(1).max(500);
const TemplateNameSchema = z.string().trim().min(1).max(120);
/** Also the `{PREFIX}` of the template's numbers. */
const TemplateCodeSchema = z
  .string()
  .trim()
  .min(1)
  .max(16)
  .regex(/^[A-Za-z0-9_-]+$/, 'Code may contain letters, numbers, hyphens, or underscores');
const DescriptionSchema = z.string().trim().max(500);
const PaymentTermsSchema = z.string().trim().max(500);
const DueDaysSchema = z.number().int().min(0).max(3650);
const RecipientNameSchema = z.string().trim().min(1).max(200);
/** Header cell id to the value typed for this invoice. */
export const InvoiceHeaderValuesSchema = z.record(TokenIdSchema, TextSchema);
export type InvoiceHeaderValues = z.infer<typeof InvoiceHeaderValuesSchema>;
const ExchangeRateSchema = DecimalStringSchema.refine(
  (value) => !value.startsWith('-') && /[1-9]/.test(value),
  'Exchange rate must be above 0',
);

// Templates

export const InvoiceNumberSeriesSchema = z
  .strictObject({ format: NumberFormatSchema, resetPeriod: NumberResetPeriodSchema })
  .superRefine((value, ctx) => {
    const parsed = parseNumberFormat(value.format);
    const problem = parsed.ok ? numberResetProblem(parsed.parts, value.resetPeriod) : null;
    if (problem) {
      ctx.addIssue({ code: 'custom', path: ['resetPeriod'], message: problem });
    }
  });
export type InvoiceNumberSeries = z.infer<typeof InvoiceNumberSeriesSchema>;

export const InvoiceNumberingSchema = z.strictObject({
  draft: InvoiceNumberSeriesSchema,
  issued: InvoiceNumberSeriesSchema,
});
export type InvoiceNumbering = z.infer<typeof InvoiceNumberingSchema>;

export const DEFAULT_INVOICE_NUMBERING: InvoiceNumbering = {
  draft: { format: 'DRAFT-{PREFIX}-{SEQ:4}', resetPeriod: 'never' },
  issued: { format: '{PREFIX}-{YYYY}-{SEQ:4}', resetPeriod: 'yearly' },
};

export const InvoiceNumberPreviewDtoSchema = z.object({ draft: z.string(), issued: z.string() });
export type InvoiceNumberPreviewDto = z.infer<typeof InvoiceNumberPreviewDtoSchema>;

export const InvoiceTemplateListItemDtoSchema = z.object({
  id: UuidV7Schema,
  kind: InvoiceKindSchema,
  name: z.string(),
  code: z.string(),
  description: z.string(),
  status: InvoiceTemplateStatusSchema,
  isDefault: z.boolean(),
  documentType: InvoiceDocumentTypeSchema,
  /** ISO 4217; the office currency unless the template was given another one. */
  currency: z.string().length(3),
  /** `false` once the template has invoices. */
  canChangeCurrencyAndType: z.boolean(),
  /** `null`: the template counts on its own. */
  numberSeriesId: UuidV7Schema.nullable(),
  /** `0` until first published. */
  latestVersionNo: z.number().int().nonnegative(),
  lockVersion: LockVersionSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type InvoiceTemplateListItemDto = z.infer<typeof InvoiceTemplateListItemDtoSchema>;

export const InvoiceTemplateDtoSchema = InvoiceTemplateListItemDtoSchema.extend({
  /** The working draft. */
  document: InvoiceDocumentSchema,
  numbering: InvoiceNumberingSchema,
  defaultPaymentTerms: z.string().nullable(),
  defaultDueDays: z.number().int().nullable(),
  /** Formula errors in the working draft; it cannot be published while there are any. */
  problems: z.array(InvoiceProblemSchema),
});
export type InvoiceTemplateDto = z.infer<typeof InvoiceTemplateDtoSchema>;

export const InvoiceTemplateListDtoSchema = z.object({
  items: z.array(InvoiceTemplateListItemDtoSchema),
});
export type InvoiceTemplateListDto = z.infer<typeof InvoiceTemplateListDtoSchema>;

export const InvoiceTemplateVersionListItemDtoSchema = z.object({
  id: UuidV7Schema,
  templateId: UuidV7Schema,
  versionNo: z.number().int().positive(),
  note: z.string().nullable(),
  /** Tenant membership id. */
  publishedBy: UuidV7Schema.nullable(),
  publishedAt: z.string(),
});
export type InvoiceTemplateVersionListItemDto = z.infer<
  typeof InvoiceTemplateVersionListItemDtoSchema
>;

export const InvoiceTemplateVersionDtoSchema = InvoiceTemplateVersionListItemDtoSchema.extend({
  document: InvoiceDocumentSchema,
});
export type InvoiceTemplateVersionDto = z.infer<typeof InvoiceTemplateVersionDtoSchema>;

export const InvoiceTemplateVersionListDtoSchema = z.object({
  items: z.array(InvoiceTemplateVersionListItemDtoSchema),
});
export type InvoiceTemplateVersionListDto = z.infer<typeof InvoiceTemplateVersionListDtoSchema>;

/** Blank, or a copy of `sourceTemplateId`. A copy still takes its own name and code. */
export const CreateInvoiceTemplateRequestSchema = z.strictObject({
  kind: InvoiceKindSchema.default('general'),
  name: TemplateNameSchema,
  code: TemplateCodeSchema,
  description: DescriptionSchema.optional(),
  sourceTemplateId: UuidV7Schema.optional(),
  /** A copy takes its source's when left out, else `bill`. */
  documentType: InvoiceDocumentTypeSchema.optional(),
  /** A copy takes its source's when left out, else the office currency. */
  currency: Iso4217CurrencyCodeSchema.optional(),
});
export type CreateInvoiceTemplateRequest = z.infer<typeof CreateInvoiceTemplateRequestSchema>;

export const UpdateInvoiceTemplateDraftRequestSchema = z.strictObject({
  lockVersion: LockVersionSchema,
  document: InvoiceDocumentSchema,
});
export type UpdateInvoiceTemplateDraftRequest = z.infer<
  typeof UpdateInvoiceTemplateDraftRequestSchema
>;

export const UpdateInvoiceTemplateRequestSchema = z
  .strictObject({
    name: TemplateNameSchema.optional(),
    code: TemplateCodeSchema.optional(),
    description: DescriptionSchema.optional(),
    defaultPaymentTerms: PaymentTermsSchema.nullable().optional(),
    defaultDueDays: DueDaysSchema.nullable().optional(),
    isDefault: z.boolean().optional(),
    /** Only while the template has no invoices. */
    documentType: InvoiceDocumentTypeSchema.optional(),
    /** Only while the template has no invoices. */
    currency: Iso4217CurrencyCodeSchema.optional(),
    /** Needs `numbering`; `null` returns the template to its own counter. */
    numberSeriesId: UuidV7Schema.nullable().optional(),
  })
  .refine(
    (body) => Object.values(body).some((value) => value !== undefined),
    'Provide at least one property to update',
  );
export type UpdateInvoiceTemplateRequest = z.infer<typeof UpdateInvoiceTemplateRequestSchema>;

export const PublishInvoiceTemplateRequestSchema = z.strictObject({
  lockVersion: LockVersionSchema,
  note: z.string().trim().min(1).max(500).optional(),
});
export type PublishInvoiceTemplateRequest = z.infer<typeof PublishInvoiceTemplateRequestSchema>;

export const UpdateInvoiceNumberingRequestSchema = InvoiceNumberingSchema;
export type UpdateInvoiceNumberingRequest = InvoiceNumbering;

// Number series

/** Highest number a series can be set to continue from. */
export const MAX_SERIES_NUMBER = 1_000_000_000;

const SeriesNameSchema = z.string().trim().min(1).max(60);
/** The `{PREFIX}` of the numbers of every template on the series. */
const SeriesPrefixSchema = z
  .string()
  .trim()
  .max(16)
  .regex(/^[A-Za-z0-9_-]*$/, 'Prefix may contain letters, numbers, hyphens, or underscores');
const NextNumberSchema = z.number().int().min(1).max(MAX_SERIES_NUMBER);

/** A named issued-number counter that several templates can share. */
export const InvoiceSeriesDtoSchema = z.object({
  id: UuidV7Schema,
  name: z.string(),
  prefix: z.string(),
  resetPeriod: NumberResetPeriodSchema,
  /** The `{SEQ}` the next issue dated today takes, unless that number is already used. */
  nextNumber: z.number().int().positive(),
});
export type InvoiceSeriesDto = z.infer<typeof InvoiceSeriesDtoSchema>;

export const InvoiceSeriesListDtoSchema = z.object({ items: z.array(InvoiceSeriesDtoSchema) });
export type InvoiceSeriesListDto = z.infer<typeof InvoiceSeriesListDtoSchema>;

export const CreateInvoiceSeriesRequestSchema = z.strictObject({
  name: SeriesNameSchema,
  prefix: SeriesPrefixSchema.default(''),
  resetPeriod: NumberResetPeriodSchema,
  /** Where to continue from, for the period today is in. */
  nextNumber: NextNumberSchema.default(1),
});
export type CreateInvoiceSeriesRequest = z.infer<typeof CreateInvoiceSeriesRequestSchema>;

export const UpdateInvoiceSeriesRequestSchema = z
  .strictObject({
    name: SeriesNameSchema.optional(),
    prefix: SeriesPrefixSchema.optional(),
    resetPeriod: NumberResetPeriodSchema.optional(),
    nextNumber: NextNumberSchema.optional(),
  })
  .refine(
    (body) => Object.values(body).some((value) => value !== undefined),
    'Provide at least one property to update',
  );
export type UpdateInvoiceSeriesRequest = z.infer<typeof UpdateInvoiceSeriesRequestSchema>;

// Invoices

export const InvoiceListItemDtoSchema = z.object({
  id: UuidV7Schema,
  kind: InvoiceKindSchema,
  templateId: UuidV7Schema,
  /** Set on `file` invoices only, with the file's number. */
  fileId: UuidV7Schema.nullable(),
  fileNumber: z.string().nullable(),
  status: InvoiceStatusSchema,
  draftNumber: z.string(),
  issuedNumber: z.string().nullable(),
  clientId: UuidV7Schema.nullable(),
  recipientName: z.string().nullable(),
  /** The client's name, or the typed recipient. */
  billedTo: z.string().nullable(),
  documentType: InvoiceDocumentTypeSchema,
  totalMinor: z.number().int(),
  currency: z.string().length(3),
  issueDate: z.iso.date().nullable(),
  dueDate: z.iso.date().nullable(),
  revisionNo: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type InvoiceListItemDto = z.infer<typeof InvoiceListItemDtoSchema>;

export const InvoiceListDtoSchema = createPaginatedResponseSchema(InvoiceListItemDtoSchema);
export type InvoiceListDto = z.infer<typeof InvoiceListDtoSchema>;

export const InvoiceDtoSchema = InvoiceListItemDtoSchema.extend({
  templateVersionId: UuidV7Schema,
  templateVersionNo: z.number().int().positive(),
  document: InvoiceDocumentSchema,
  headerValues: InvoiceHeaderValuesSchema,
  /** `null` while formula errors stop the computation. */
  computed: ComputedInvoiceSchema.nullable(),
  problems: z.array(InvoiceProblemSchema),
  /** Of a draft, and of the issue or revision just made; empty when reading an issued invoice. */
  formulaWarnings: z.array(InvoiceFormulaWarningSchema),
  paymentTerms: z.string().nullable(),
  exchangeRate: DecimalStringSchema.nullable(),
  lockVersion: LockVersionSchema,
  voidReason: z.string().nullable(),
  voidedAt: z.string().nullable(),
  voidedBy: UuidV7Schema.nullable(),
  /** Labels of fields holding characters the PDF cannot print. */
  pdfWarnings: z.array(z.string()),
});
export type InvoiceDto = z.infer<typeof InvoiceDtoSchema>;

export const InvoiceRevisionListItemDtoSchema = z.object({
  id: UuidV7Schema,
  invoiceId: UuidV7Schema,
  /** `0` is the invoice as issued. */
  revisionNo: z.number().int().nonnegative(),
  reason: z.string().nullable(),
  totalMinor: z.number().int(),
  authorId: UuidV7Schema.nullable(),
  createdAt: z.string(),
});
export type InvoiceRevisionListItemDto = z.infer<typeof InvoiceRevisionListItemDtoSchema>;

export const InvoiceRevisionDtoSchema = InvoiceRevisionListItemDtoSchema.extend({
  document: InvoiceDocumentSchema,
  computed: ComputedInvoiceSchema,
});
export type InvoiceRevisionDto = z.infer<typeof InvoiceRevisionDtoSchema>;

export const InvoiceRevisionListDtoSchema = z.object({
  items: z.array(InvoiceRevisionListItemDtoSchema),
});
export type InvoiceRevisionListDto = z.infer<typeof InvoiceRevisionListDtoSchema>;

export const ListInvoicesQuerySchema = PaginationQuerySchema.extend({
  /** Matches the numbers, the typed recipient, the client's name and the name printed. */
  search: z.string().trim().min(1).max(100).optional(),
  status: InvoiceStatusSchema.optional(),
  documentType: InvoiceDocumentTypeSchema.optional(),
  clientId: UuidV7Schema.optional(),
  templateId: UuidV7Schema.optional(),
  fileId: UuidV7Schema.optional(),
  /** Inclusive, on the issue date. */
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  sort: z.enum(['created', 'issueDate', 'dueDate', 'number', 'total']).default('created'),
  order: z.enum(['asc', 'desc']).default('desc'),
}).refine((query) => !(query.from && query.to) || query.from <= query.to, {
  message: '`from` cannot be after `to`',
  path: ['from'],
});
export type ListInvoicesQuery = z.infer<typeof ListInvoicesQuerySchema>;

/** A client or a typed recipient, or neither yet; never both. */
const hasOneRecipient = (body: {
  clientId?: string | null | undefined;
  recipientName?: string | null | undefined;
}) => !(body.clientId && body.recipientName);
const ONE_RECIPIENT = {
  message: 'Give a client or a recipient name, not both',
  path: ['recipientName'],
};

export const CreateInvoiceRequestSchema = z
  .strictObject({
    templateId: UuidV7Schema,
    /** Required for a `file` template, refused otherwise. */
    fileId: UuidV7Schema.optional(),
    clientId: UuidV7Schema.optional(),
    recipientName: RecipientNameSchema.optional(),
  })
  .refine(hasOneRecipient, ONE_RECIPIENT);
export type CreateInvoiceRequest = z.infer<typeof CreateInvoiceRequestSchema>;

/** Everything editable on an invoice before and after issue. */
const EditableInvoiceShape = {
  document: InvoiceDocumentSchema,
  headerValues: InvoiceHeaderValuesSchema,
  recipientName: RecipientNameSchema.nullable(),
  dueDate: z.iso.date().nullable(),
  paymentTerms: PaymentTermsSchema.nullable(),
  exchangeRate: ExchangeRateSchema.nullable(),
};

/** The whole draft; also the body of the preview, which saves nothing. */
export const UpdateInvoiceRequestSchema = z
  .strictObject({
    lockVersion: LockVersionSchema,
    ...EditableInvoiceShape,
    clientId: UuidV7Schema.nullable(),
    issueDate: z.iso.date().nullable(),
  })
  .refine(hasOneRecipient, ONE_RECIPIENT);
export type UpdateInvoiceRequest = z.infer<typeof UpdateInvoiceRequestSchema>;

/** `POST /{id}/preview`: the computed draft; nothing is saved. */
export const InvoicePreviewDtoSchema = z.object({
  computed: ComputedInvoiceSchema.nullable(),
  problems: z.array(InvoiceProblemSchema),
  formulaWarnings: z.array(InvoiceFormulaWarningSchema),
});
export type InvoicePreviewDto = z.infer<typeof InvoicePreviewDtoSchema>;

export const InvoiceTemplateUpgradeDtoSchema = z.object({
  versionId: UuidV7Schema,
  versionNo: z.number().int().positive(),
  document: InvoiceDocumentSchema,
  computed: ComputedInvoiceSchema.nullable(),
  problems: z.array(InvoiceProblemSchema),
  formulaWarnings: z.array(InvoiceFormulaWarningSchema),
  differences: z.array(InvoiceDifferenceSchema),
});
export type InvoiceTemplateUpgradeDto = z.infer<typeof InvoiceTemplateUpgradeDtoSchema>;

export const ApplyInvoiceTemplateUpgradeRequestSchema = z.strictObject({
  lockVersion: LockVersionSchema,
});
export type ApplyInvoiceTemplateUpgradeRequest = z.infer<
  typeof ApplyInvoiceTemplateUpgradeRequestSchema
>;

export const IssueInvoiceRequestSchema = z.strictObject({
  lockVersion: LockVersionSchema,
  /** Defaults to today (office time); may be earlier, never later. */
  issueDate: z.iso.date().optional(),
  /**
   * Typed instead of the next number of the template; needs `office.invoice.number.type`. No
   * counter moves. `409 INVOICE_NUMBER_TAKEN` when another invoice of the office has it.
   */
  number: z.string().trim().min(1).max(64).optional(),
});
export type IssueInvoiceRequest = z.infer<typeof IssueInvoiceRequestSchema>;

/** What an issue points out without refusing it. */
export const InvoiceIssueWarningSchema = z.enum(['NO_RECIPIENT', 'NO_LINES', 'ZERO_TOTAL']);
export type InvoiceIssueWarning = z.infer<typeof InvoiceIssueWarningSchema>;

export const IssuedInvoiceDtoSchema = InvoiceDtoSchema.extend({
  warnings: z.array(InvoiceIssueWarningSchema),
});
export type IssuedInvoiceDto = z.infer<typeof IssuedInvoiceDtoSchema>;

/** The client, currency, issued number and issue date of an issued invoice never change. */
const RevisionShape = {
  lockVersion: LockVersionSchema,
  /** Take the client, file, expense and header values as they are now. */
  refreshHeader: z.boolean().default(false),
  ...EditableInvoiceShape,
};

export const PreviewInvoiceRevisionRequestSchema = z.strictObject({
  ...RevisionShape,
  reason: ReasonSchema.optional(),
});
export type PreviewInvoiceRevisionRequest = z.infer<typeof PreviewInvoiceRevisionRequestSchema>;

export const CreateInvoiceRevisionRequestSchema = z.strictObject({
  ...RevisionShape,
  reason: ReasonSchema,
});
export type CreateInvoiceRevisionRequest = z.infer<typeof CreateInvoiceRevisionRequestSchema>;

export const InvoiceRevisionPreviewDtoSchema = z.object({
  computed: ComputedInvoiceSchema.nullable(),
  problems: z.array(InvoiceProblemSchema),
  formulaWarnings: z.array(InvoiceFormulaWarningSchema),
  differences: z.array(InvoiceDifferenceSchema),
});
export type InvoiceRevisionPreviewDto = z.infer<typeof InvoiceRevisionPreviewDtoSchema>;

export const VoidInvoiceRequestSchema = z.strictObject({
  lockVersion: LockVersionSchema,
  reason: ReasonSchema,
});
export type VoidInvoiceRequest = z.infer<typeof VoidInvoiceRequestSchema>;

export const InvoicePdfQuerySchema = z.object({
  revision: z.coerce.number().int().min(0).optional(),
});
export type InvoicePdfQuery = z.infer<typeof InvoicePdfQuerySchema>;
