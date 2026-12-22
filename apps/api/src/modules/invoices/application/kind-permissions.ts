/** Which keys an invoice of each kind needs; `office.invoice.rows.*` and `structure.*` are shared. */
import type { InvoiceKind } from '@qrew/contracts';
import { PERMISSIONS } from '../../authz/index.js';

const GENERAL = {
  create: PERMISSIONS.OFFICE_INVOICE_GENERAL_CREATE,
  update: PERMISSIONS.OFFICE_INVOICE_GENERAL_UPDATE,
  issue: PERMISSIONS.OFFICE_INVOICE_GENERAL_ISSUE,
  reviseValues: PERMISSIONS.OFFICE_INVOICE_GENERAL_REVISE_VALUES,
  reviseStructure: PERMISSIONS.OFFICE_INVOICE_GENERAL_REVISE_STRUCTURE,
  void: PERMISSIONS.OFFICE_INVOICE_GENERAL_VOID,
} as const;

const FILE = {
  create: PERMISSIONS.OFFICE_INVOICE_FILE_CREATE,
  update: PERMISSIONS.OFFICE_INVOICE_FILE_UPDATE,
  issue: PERMISSIONS.OFFICE_INVOICE_FILE_ISSUE,
  reviseValues: PERMISSIONS.OFFICE_INVOICE_FILE_REVISE_VALUES,
  reviseStructure: PERMISSIONS.OFFICE_INVOICE_FILE_REVISE_STRUCTURE,
  void: PERMISSIONS.OFFICE_INVOICE_FILE_VOID,
} as const;

export type InvoiceAction = keyof typeof GENERAL;

export const invoicePermission = (kind: InvoiceKind, action: InvoiceAction) =>
  (kind === 'file' ? FILE : GENERAL)[action];
