/** Advisory lock keys, one of each per office. */
function officeLockKey(name: string, officeId: string): number {
  let hash = 0x811c9dc5;
  for (const char of `${name}:${officeId}`) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
  }
  return hash | 0;
}

/** Template and series writes, so the code, default and number-format checks cannot race. */
export const templateLockKey = (officeId: string) => officeLockKey('invoice_templates', officeId);

/** Giving out issued numbers. */
export const invoiceNumberLockKey = (officeId: string) =>
  officeLockKey('invoice_numbers', officeId);
