import type { ComputedInvoice, InvoiceDocumentType, InvoiceStatus } from '@qrew/contracts';

/** What a printed invoice says that its computed form does not. */
export interface InvoiceRenderMeta {
  officeName: string;
  templateName: string;
  /** The draft reference while a draft, the issued number after. */
  number: string;
  status: InvoiceStatus;
  /** An estimate prints as one. */
  documentType?: InvoiceDocumentType;
  /** ISO `YYYY-MM-DD`. */
  issueDate: string | null;
  dueDate: string | null;
  paymentTerms: string | null;
  /** `0` is the invoice as issued. */
  revisionNo: number;
  voidReason: string | null;
}

export interface InvoiceRendererPort {
  render(invoice: ComputedInvoice, meta: InvoiceRenderMeta): Promise<Uint8Array>;
  /** Labels of the fields holding characters the output prints as `?`. */
  unsupportedTextFields(invoice: ComputedInvoice, meta: InvoiceRenderMeta): string[];
}
