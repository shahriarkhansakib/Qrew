import {
  type ArithmeticOp,
  type ComparisonOp,
  type Expr,
  FUNCTION_NAMES,
  type FunctionName,
  type ValueType,
} from './ast';
import { type FormulaError, fail, ok, type Result } from './errors';

export const MAX_FORMULA_LENGTH = 4096;
export const MAX_NESTING_DEPTH = 64;

const ARITY: Record<FunctionName, { min: number; max: number }> = {
  SUM: { min: 1, max: Number.POSITIVE_INFINITY },
  MIN: { min: 1, max: Number.POSITIVE_INFINITY },
  MAX: { min: 1, max: Number.POSITIVE_INFINITY },
  ROUND: { min: 2, max: 2 },
  IF: { min: 3, max: 3 },
};

type Tok =
  | { kind: 'number'; text: string; pos: number }
  | { kind: 'token'; text: string; pos: number }
  | { kind: 'ident'; text: string; pos: number }
  | { kind: 'op'; text: string; pos: number }
  | { kind: 'eof'; text: ''; pos: number };

class SyntaxFailure extends Error {
  readonly error: FormulaError;
  constructor(error: FormulaError) {
    super(error.message);
    this.error = error;
  }
}

function syntax(message: string, position: number): SyntaxFailure {
  return new SyntaxFailure({ code: 'SYNTAX_ERROR', message, position });
}

const TOKEN_REF = /^\{\{\$tok:([A-Za-z0-9_-]+)\}\}/;
const NUMBER = /^(\d+(\.\d*)?|\.\d+)/;
const IDENT = /^[A-Za-z][A-Za-z0-9_]*/;

function tokenize(source: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source.charAt(i);
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i++;
      continue;
    }
    const rest = source.slice(i);
    if (ch === '{') {
      const m = TOKEN_REF.exec(rest);
      if (!m?.[1]) throw syntax('Malformed token reference, expected {{$tok:<id>}}', i);
      out.push({ kind: 'token', text: m[1], pos: i });
      i += m[0].length;
      continue;
    }
    const num = NUMBER.exec(rest);
    if (num) {
      out.push({ kind: 'number', text: num[0], pos: i });
      i += num[0].length;
      continue;
    }
    const ident = IDENT.exec(rest);
    if (ident) {
      out.push({ kind: 'ident', text: ident[0], pos: i });
      i += ident[0].length;
      continue;
    }
    const two = source.slice(i, i + 2);
    if (two === '<=' || two === '>=' || two === '==' || two === '!=') {
      out.push({ kind: 'op', text: two, pos: i });
      i += 2;
      continue;
    }
    if ('+-*/(),<>'.includes(ch)) {
      out.push({ kind: 'op', text: ch, pos: i });
      i++;
      continue;
    }
    throw syntax(`Unexpected character '${ch}'`, i);
  }
  out.push({ kind: 'eof', text: '', pos: source.length });
  return out;
}

class Parser {
  private index = 0;
  private depth = 0;

  constructor(private readonly toks: Tok[]) {}

  private peek(): Tok {
    return this.toks[this.index] as Tok;
  }

  private next(): Tok {
    const t = this.peek();
    if (t.kind !== 'eof') this.index++;
    return t;
  }

  private isOp(text: string): boolean {
    const t = this.peek();
    return t.kind === 'op' && t.text === text;
  }

  private expectOp(text: string): void {
    const t = this.peek();
    if (t.kind !== 'op' || t.text !== text) {
      throw syntax(`Expected '${text}'${t.kind === 'eof' ? ' but the formula ended' : ''}`, t.pos);
    }
    this.index++;
  }

  private enter(): void {
    this.depth++;
    if (this.depth > MAX_NESTING_DEPTH) {
      throw new SyntaxFailure({
        code: 'FORMULA_TOO_DEEP',
        message: `Formula nesting exceeds ${MAX_NESTING_DEPTH} levels`,
        position: this.peek().pos,
      });
    }
  }

  parseAll(): Expr {
    const expr = this.comparison();
    const t = this.peek();
    if (t.kind !== 'eof') throw syntax(`Unexpected '${t.text}'`, t.pos);
    return expr;
  }

  private comparison(): Expr {
    const left = this.additive();
    const t = this.peek();
    if (t.kind === 'op' && ['<', '<=', '>', '>=', '==', '!='].includes(t.text)) {
      this.index++;
      const right = this.additive();
      const after = this.peek();
      if (after.kind === 'op' && ['<', '<=', '>', '>=', '==', '!='].includes(after.text)) {
        throw syntax('Comparisons cannot be chained', after.pos);
      }
      return { type: 'comparison', op: t.text as ComparisonOp, left, right };
    }
    return left;
  }

  private additive(): Expr {
    let left = this.term();
    while (this.isOp('+') || this.isOp('-')) {
      const op = this.next().text as ArithmeticOp;
      left = { type: 'arithmetic', op, left, right: this.term() };
    }
    return left;
  }

  private term(): Expr {
    let left = this.unary();
    while (this.isOp('*') || this.isOp('/')) {
      const op = this.next().text as ArithmeticOp;
      left = { type: 'arithmetic', op, left, right: this.unary() };
    }
    return left;
  }

  private unary(): Expr {
    if (this.isOp('-')) {
      this.index++;
      this.enter();
      const arg = this.unary();
      this.depth--;
      return { type: 'negate', arg };
    }
    if (this.isOp('+')) {
      this.index++;
      this.enter();
      const arg = this.unary();
      this.depth--;
      return arg;
    }
    return this.primary();
  }

  private primary(): Expr {
    const t = this.next();
    if (t.kind === 'number') return { type: 'number', value: t.text };
    if (t.kind === 'token') return { type: 'token', id: t.text };
    if (t.kind === 'ident') return this.call(t);
    if (t.kind === 'op' && t.text === '(') {
      this.enter();
      const inner = this.comparison();
      this.expectOp(')');
      this.depth--;
      return inner;
    }
    throw syntax(
      t.kind === 'eof' ? 'The formula ended unexpectedly' : `Unexpected '${t.text}'`,
      t.pos,
    );
  }

  private call(nameTok: Tok): Expr {
    const name = nameTok.text.toUpperCase();
    if (!(FUNCTION_NAMES as readonly string[]).includes(name)) {
      throw new SyntaxFailure({
        code: 'UNKNOWN_FUNCTION',
        message: `Unknown function '${nameTok.text}'`,
        position: nameTok.pos,
      });
    }
    this.expectOp('(');
    this.enter();
    const args: Expr[] = [this.comparison()];
    while (this.isOp(',')) {
      this.index++;
      args.push(this.comparison());
    }
    this.expectOp(')');
    this.depth--;
    const fn = name as FunctionName;
    const { min, max } = ARITY[fn];
    if (args.length < min || args.length > max) {
      throw new SyntaxFailure({
        code: 'WRONG_ARITY',
        message: `${fn} takes ${min === max ? min : `${min} or more`} argument(s), got ${args.length}`,
        position: nameTok.pos,
      });
    }
    return { type: 'call', name: fn, args };
  }
}

function typeOf(expr: Expr): ValueType {
  const mismatch = (message: string): never => {
    throw new SyntaxFailure({ code: 'TYPE_MISMATCH', message });
  };
  switch (expr.type) {
    case 'number':
    case 'token':
      return 'number';
    case 'negate':
      if (typeOf(expr.arg) !== 'number') mismatch('Cannot negate a comparison');
      return 'number';
    case 'arithmetic':
      if (typeOf(expr.left) !== 'number' || typeOf(expr.right) !== 'number') {
        mismatch(`Operator '${expr.op}' needs numbers, not comparisons`);
      }
      return 'number';
    case 'comparison':
      if (typeOf(expr.left) !== 'number' || typeOf(expr.right) !== 'number') {
        mismatch(`Operator '${expr.op}' compares numbers only`);
      }
      return 'boolean';
    case 'call': {
      if (expr.name === 'IF') {
        const [cond, a, b] = expr.args as [Expr, Expr, Expr];
        if (typeOf(cond) !== 'boolean') mismatch('IF needs a comparison as its first argument');
        if (typeOf(a) !== 'number' || typeOf(b) !== 'number') {
          mismatch('IF branches must be numbers');
        }
        return 'number';
      }
      for (const arg of expr.args) {
        if (typeOf(arg) !== 'number') mismatch(`${expr.name} takes numbers, not comparisons`);
      }
      return 'number';
    }
  }
}

/**
 * Parses and type-checks a formula. An empty (or whitespace-only) formula is the number `0`.
 * Token ids are not checked here: that needs the graph (see `validateGraph`).
 */
export function parseFormula(source: string): Result<Expr> {
  if (source.length > MAX_FORMULA_LENGTH) {
    return fail({
      code: 'FORMULA_TOO_LONG',
      message: `Formula is longer than ${MAX_FORMULA_LENGTH} characters`,
    });
  }
  if (source.trim() === '') return ok({ type: 'number', value: '0' });
  try {
    const expr = new Parser(tokenize(source)).parseAll();
    if (typeOf(expr) !== 'number') {
      throw new SyntaxFailure({
        code: 'TYPE_MISMATCH',
        message: 'A formula must produce a number, not a comparison',
      });
    }
    return ok(expr);
  } catch (e) {
    if (e instanceof SyntaxFailure) return fail(e.error);
    throw e;
  }
}

/** Token ids a formula reads, unique, in order of first appearance. */
export function collectTokenIds(expr: Expr): string[] {
  const seen = new Set<string>();
  const stack: Expr[] = [expr];
  const ordered: string[] = [];
  // Iterative pre-order walk, children pushed in reverse so the first argument is read first.
  while (stack.length > 0) {
    const e = stack.pop() as Expr;
    switch (e.type) {
      case 'token':
        if (!seen.has(e.id)) {
          seen.add(e.id);
          ordered.push(e.id);
        }
        break;
      case 'negate':
        stack.push(e.arg);
        break;
      case 'arithmetic':
      case 'comparison':
        stack.push(e.right, e.left);
        break;
      case 'call':
        for (let i = e.args.length - 1; i >= 0; i--) stack.push(e.args[i] as Expr);
        break;
      case 'number':
        break;
    }
  }
  return ordered;
}

/** Token ids a formula source reads. Fails if the formula does not parse. */
export function dependencies(source: string): Result<string[]> {
  const parsed = parseFormula(source);
  if (!parsed.ok) return parsed;
  return ok(collectTokenIds(parsed.value));
}
