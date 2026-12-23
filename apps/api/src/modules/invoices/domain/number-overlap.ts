import {
  type InvoiceNumbering,
  NUMBER_MONTH_NAMES,
  type NumberFormatPart,
  parseNumberFormat,
} from '@qrew/contracts';

/** One character of a number: any of `chars`; a `repeats` one may occur again. */
interface Atom {
  readonly chars: string;
  readonly repeats: boolean;
}

const DIGITS = '0123456789';
const one = (chars: string): Atom => ({ chars, repeats: false });

const literal = (text: string): Atom[] => [...text.toLowerCase()].map(one);
const digits = (count: number): Atom[] => Array.from({ length: count }, () => one(DIGITS));

function partAtoms(part: NumberFormatPart, prefix: string): Atom[] {
  switch (part.kind) {
    case 'literal':
      return literal(part.text);
    case 'prefix':
      return literal(prefix);
    case 'year':
      return digits(part.digits);
    case 'month':
      return [one('01'), one(DIGITS)];
    case 'monthName':
      return NUMBER_MONTH_NAMES.reduce<Atom[]>(
        (atoms, name) =>
          atoms.map((atom, i) => one(`${atom.chars}${name.charAt(i).toLowerCase()}`)),
        [one(''), one(''), one('')],
      );
    case 'day':
      return [one('0123'), one(DIGITS)];
    case 'seq':
      return [...digits(part.padding - 1), { chars: DIGITS, repeats: true }];
    case 'fileNo':
      return [{ chars: DIGITS, repeats: true }];
  }
}

/** Every number a format can print, as a sequence of characters. Case is ignored. */
function atomsOf(format: string, prefix: string): Atom[] {
  const parsed = parseNumberFormat(format);
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }
  return parsed.parts.flatMap((part) => partAtoms(part, prefix));
}

/** Where a number can go after `at` atoms, and by which characters. */
function steps(atoms: readonly Atom[], at: number): { next: number; chars: string }[] {
  const moves: { next: number; chars: string }[] = [];
  const last = atoms[at - 1];
  if (last?.repeats) moves.push({ next: at, chars: last.chars });
  const atom = atoms[at];
  if (atom) moves.push({ next: at + 1, chars: atom.chars });
  return moves;
}

/** Whether some text matches both: a walk over the pairs of positions. */
function overlap(a: readonly Atom[], b: readonly Atom[]): boolean {
  const seen = new Set<string>();
  const queue: [number, number][] = [[0, 0]];
  for (const [i, j] of queue) {
    if (i === a.length && j === b.length) return true;
    for (const left of steps(a, i)) {
      for (const right of steps(b, j)) {
        const key = `${left.next}:${right.next}`;
        if (!seen.has(key) && [...left.chars].some((c) => right.chars.includes(c))) {
          seen.add(key);
          queue.push([left.next, right.next]);
        }
      }
    }
  }
  return false;
}

export interface NumberedTemplate {
  /** The `{PREFIX}` of the draft references, and of issued numbers without a series. */
  readonly code: string;
  readonly numbering: InvoiceNumbering;
  /** Set when the issued numbers come from a shared series. */
  readonly series?: { readonly id: string; readonly prefix: string } | null | undefined;
}

/**
 * Whether two templates could ever print the same number. Draft references and issued numbers
 * are unique separately, so each series is compared with its own kind.
 */
export function numberingsConflict(a: NumberedTemplate, b: NumberedTemplate): boolean {
  return (['draft', 'issued'] as const).some((which) => {
    /* One counter cannot give two templates the same number. */
    if (which === 'issued' && a.series && a.series.id === b.series?.id) return false;
    const prefixOf = (t: NumberedTemplate) =>
      which === 'issued' && t.series ? t.series.prefix : t.code;
    return overlap(
      atomsOf(a.numbering[which].format, prefixOf(a)),
      atomsOf(b.numbering[which].format, prefixOf(b)),
    );
  });
}
