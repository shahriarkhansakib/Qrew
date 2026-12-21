/**
 * Converts between stored formulas (`{{$tok:<id>}}`) and the studio's readable form, where a
 * token is `[Name]` and a `]` inside a name is written `]]`.
 */
import { fail, ok, type Result } from './errors';

/** Display name per token id. */
export type TokenLabels = Readonly<Record<string, string>>;

const TOKEN_REF = /\{\{\$tok:([A-Za-z0-9_-]+)\}\}/g;

function idsByName(labels: TokenLabels): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [id, label] of Object.entries(labels)) {
    const name = label.trim();
    if (name === '') continue;
    out.set(name, [...(out.get(name) ?? []), id]);
  }
  return out;
}

export function renderFormula(formula: string, labels: TokenLabels): Result<string> {
  const names = idsByName(labels);
  let failure: Result<string> | undefined;
  const text = formula.replace(TOKEN_REF, (match, id: string) => {
    const name = Object.hasOwn(labels, id) ? (labels[id] as string).trim() : '';
    if (name === '') {
      failure ??= fail({
        code: 'UNKNOWN_TOKEN',
        message: `Token '${id}' has no name`,
        tokenId: id,
      });
      return match;
    }
    if ((names.get(name)?.length ?? 0) > 1) {
      failure ??= fail({
        code: 'AMBIGUOUS_NAME',
        message: `The name '${name}' is used by more than one token`,
        tokenId: id,
      });
      return match;
    }
    return `[${name.replaceAll(']', ']]')}]`;
  });
  return failure ?? ok(text);
}

export function parseDisplayFormula(text: string, labels: TokenLabels): Result<string> {
  const names = idsByName(labels);
  const syntax = (message: string, position: number) =>
    fail<string>({ code: 'SYNTAX_ERROR', message, position });
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (ch === ']') return syntax("Unexpected ']'", i);
    if (ch !== '[') {
      out += ch;
      i++;
      continue;
    }
    const start = i++;
    let name = '';
    let closed = false;
    while (i < text.length) {
      if (text.charAt(i) !== ']') {
        name += text.charAt(i++);
      } else if (text.charAt(i + 1) === ']') {
        name += ']';
        i += 2;
      } else {
        closed = true;
        i++;
        break;
      }
    }
    if (!closed) return syntax("Missing ']'", start);
    const ids = names.get(name.trim()) ?? [];
    if (ids.length !== 1) {
      return fail({
        code: ids.length === 0 ? 'UNKNOWN_NAME' : 'AMBIGUOUS_NAME',
        message:
          ids.length === 0
            ? `Nothing is named '${name}'`
            : `The name '${name}' is used by more than one token`,
        position: start,
      });
    }
    out += `{{$tok:${ids[0]}}}`;
  }
  return ok(out);
}
