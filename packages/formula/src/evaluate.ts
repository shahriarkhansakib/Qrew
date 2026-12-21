import type { Expr } from './ast';
import { D, type Dec, formatDecimal, isDecimalLiteral } from './decimal';
import { type FormulaError, fail, ok, type Result } from './errors';
import { compileGraph, isExpenseTokenId, type TokenNode } from './graph';

export interface EvaluateOptions {
  /** Values for leaf nodes (decimal strings), keyed by token id. Overrides `TokenNode.value`. */
  inputs?: Readonly<Record<string, string>>;
  /**
   * Resolves an `EXP_<TOKEN>` expense-category token to a decimal string, or `undefined` when
   * it is unknown. Without a resolver, any formula that reads an expense token fails.
   */
  resolveExpenseCategory?: (tokenId: string) => string | undefined;
}

class EvalFailure extends Error {
  readonly error: FormulaError;
  constructor(error: FormulaError) {
    super(error.message);
    this.error = error;
  }
}

type Value = Dec | boolean;

/*
 * A value prints every digit, so its magnitude is bounded: repeated multiplication would otherwise
 * build strings of millions of characters. Within these bounds it fits 100 characters.
 */
const MAX_EXPONENT = 30;
const MIN_EXPONENT = -40;

function num(v: Value): Dec {
  return v as Dec;
}

/**
 * Evaluates every node in topological order and returns decimal strings keyed by token id.
 * Intermediate steps are exact; only a node with `minorDigits` is rounded (half-up, ties away
 * from zero), and its dependents read the rounded value.
 */
export function evaluate(
  nodes: readonly TokenNode[],
  options: EvaluateOptions = {},
): Result<Record<string, string>> {
  const compiled = compileGraph(nodes);
  if (!compiled.ok) return compiled;
  const { nodes: byId, order } = compiled.value;
  const values = new Map<string, Dec>();
  let current = '';

  const read = (id: string): Dec => {
    if (isExpenseTokenId(id)) {
      if (!options.resolveExpenseCategory) {
        throw new EvalFailure({
          code: 'EXPENSE_RESOLVER_MISSING',
          message: `Expense token '${id}' needs a resolver, but none was provided`,
          nodeId: current,
          tokenId: id,
        });
      }
      const raw = options.resolveExpenseCategory(id);
      if (raw === undefined || !isDecimalLiteral(raw)) {
        throw new EvalFailure({
          code: 'EXPENSE_TOKEN_UNRESOLVED',
          message: `Expense token '${id}' could not be resolved to a number`,
          nodeId: current,
          tokenId: id,
        });
      }
      return new D(raw);
    }
    return values.get(id) as Dec;
  };

  const run = (e: Expr): Value => {
    switch (e.type) {
      case 'number':
        return new D(e.value);
      case 'token':
        return read(e.id);
      case 'negate':
        return num(run(e.arg)).neg();
      case 'arithmetic': {
        const l = num(run(e.left));
        const r = num(run(e.right));
        switch (e.op) {
          case '+':
            return l.plus(r);
          case '-':
            return l.minus(r);
          case '*':
            return l.times(r);
          case '/':
            if (r.isZero()) {
              throw new EvalFailure({
                code: 'DIVISION_BY_ZERO',
                message: `Division by zero in '${current}'`,
                nodeId: current,
              });
            }
            return l.div(r);
        }
        break;
      }
      case 'comparison': {
        const l = num(run(e.left));
        const r = num(run(e.right));
        switch (e.op) {
          case '<':
            return l.lt(r);
          case '<=':
            return l.lte(r);
          case '>':
            return l.gt(r);
          case '>=':
            return l.gte(r);
          case '==':
            return l.eq(r);
          case '!=':
            return !l.eq(r);
        }
        break;
      }
      case 'call': {
        if (e.name === 'IF') {
          const [cond, a, b] = e.args as [Expr, Expr, Expr];
          return run(cond) ? run(a) : run(b);
        }
        if (e.name === 'ROUND') {
          const [x, n] = e.args as [Expr, Expr];
          const digits = num(run(n));
          if (!digits.isInteger() || digits.lt(0) || digits.gt(30)) {
            throw new EvalFailure({
              code: 'INVALID_ARGUMENT',
              message: `ROUND digits must be an integer from 0 to 30 in '${current}'`,
              nodeId: current,
            });
          }
          return num(run(x)).toDecimalPlaces(digits.toNumber(), D.ROUND_HALF_UP);
        }
        const args = e.args.map((a) => num(run(a)));
        if (e.name === 'SUM') return args.reduce((acc, v) => acc.plus(v), new D(0));
        return args.reduce((acc, v) =>
          e.name === 'MIN' ? (v.lt(acc) ? v : acc) : v.gt(acc) ? v : acc,
        );
      }
    }
    throw new Error('unreachable');
  };

  try {
    for (const id of order) {
      const { node, expr } = byId.get(id) as { node: TokenNode; expr: Expr | null };
      current = id;
      let value: Dec;
      if (expr) {
        value = num(run(expr));
      } else {
        const raw = options.inputs?.[id] ?? node.value;
        if (raw === undefined) {
          throw new EvalFailure({
            code: 'MISSING_VALUE',
            message: `No value provided for '${id}'`,
            nodeId: id,
          });
        }
        if (!isDecimalLiteral(raw)) {
          throw new EvalFailure({
            code: 'INVALID_NUMBER',
            message: `Value '${raw}' for '${id}' is not a decimal number`,
            nodeId: id,
          });
        }
        value = new D(raw);
      }
      if (node.minorDigits !== undefined) {
        value = value.toDecimalPlaces(node.minorDigits, D.ROUND_HALF_UP);
      }
      const printable =
        value.isZero() || (value.isFinite() && value.e <= MAX_EXPONENT && value.e >= MIN_EXPONENT);
      if (!printable) {
        throw new EvalFailure({
          code: 'INVALID_NUMBER',
          message: `The value of '${id}' is out of range`,
          nodeId: id,
        });
      }
      values.set(id, value);
    }
  } catch (e) {
    if (e instanceof EvalFailure) return fail(e.error);
    throw e;
  }

  const out: Record<string, string> = {};
  for (const id of order) {
    const node = (byId.get(id) as { node: TokenNode }).node;
    out[id] = formatDecimal(values.get(id) as Dec, node.minorDigits);
  }
  return ok(out);
}
