import type { Expr } from './ast';
import { isDecimalLiteral } from './decimal';
import { fail, ok, type Result } from './errors';
import { collectTokenIds, parseFormula } from './parser';

export const TOKEN_KINDS = [
  'row',
  'column',
  'section',
  'constant',
  'header_field',
  'invoice_field',
] as const;
export type TokenKind = (typeof TOKEN_KINDS)[number];

/**
 * Reserved token type: an expense category total. Its id is `EXP_<TOKEN>`. The engine never
 * stores these in the graph; it asks the injected `resolveExpenseCategory` for the value.
 */
export const EXPENSE_TOKEN_PREFIX = 'EXP_';

export const MAX_MINOR_DIGITS = 20;

export interface TokenNode {
  /** Stable id (`[A-Za-z0-9_-]+`). Formulas refer to this, never to the label. */
  id: string;
  kind: TokenKind;
  /** Display name. Ignored by the engine, so renaming never changes a result. */
  label?: string;
  /** Computed nodes have a formula; leaf nodes do not. */
  formula?: string;
  /** Leaf default as a decimal string. `inputs` passed to `evaluate` override it. */
  value?: string;
  /** Round half-up to this many digits after computing (the currency's minor unit). */
  minorDigits?: number;
}

export interface CompiledNode {
  node: TokenNode;
  /** `null` for a leaf. */
  expr: Expr | null;
}

export interface CompiledGraph {
  nodes: ReadonlyMap<string, CompiledNode>;
  /** Node ids in a valid evaluation order (dependencies first). */
  order: readonly string[];
}

const NODE_ID = /^[A-Za-z0-9_-]+$/;

export function isExpenseTokenId(id: string): boolean {
  return id.startsWith(EXPENSE_TOKEN_PREFIX);
}

/** Parse every formula, check ids, tokens and types, reject cycles, and order the nodes. */
export function compileGraph(nodes: readonly TokenNode[]): Result<CompiledGraph> {
  const compiled = new Map<string, CompiledNode>();

  for (const node of nodes) {
    if (!NODE_ID.test(node.id)) {
      return fail({
        code: 'INVALID_NODE',
        message: `Token id '${node.id}' may only use letters, digits, '_' and '-'`,
        nodeId: node.id,
      });
    }
    if (isExpenseTokenId(node.id)) {
      return fail({
        code: 'RESERVED_TOKEN_ID',
        message: `Token ids starting with '${EXPENSE_TOKEN_PREFIX}' are reserved for expense categories`,
        nodeId: node.id,
      });
    }
    if (compiled.has(node.id)) {
      return fail({
        code: 'DUPLICATE_TOKEN',
        message: `Token '${node.id}' is defined more than once`,
        nodeId: node.id,
      });
    }
    if (!(TOKEN_KINDS as readonly string[]).includes(node.kind)) {
      return fail({
        code: 'INVALID_NODE',
        message: `Unknown token kind '${node.kind}'`,
        nodeId: node.id,
      });
    }
    if (
      node.minorDigits !== undefined &&
      !(
        Number.isInteger(node.minorDigits) &&
        node.minorDigits >= 0 &&
        node.minorDigits <= MAX_MINOR_DIGITS
      )
    ) {
      return fail({
        code: 'INVALID_NODE',
        message: `minorDigits must be an integer from 0 to ${MAX_MINOR_DIGITS}`,
        nodeId: node.id,
      });
    }
    if (node.value !== undefined && !isDecimalLiteral(node.value)) {
      return fail({
        code: 'INVALID_NUMBER',
        message: `Value '${node.value}' is not a decimal number`,
        nodeId: node.id,
      });
    }
    if (node.kind === 'constant' && (node.value === undefined || node.formula !== undefined)) {
      return fail({
        code: 'INVALID_NODE',
        message: 'A constant needs a value and no formula',
        nodeId: node.id,
      });
    }
    let expr: Expr | null = null;
    if (node.formula !== undefined) {
      const parsed = parseFormula(node.formula);
      if (!parsed.ok) return fail({ ...parsed.error, nodeId: node.id });
      expr = parsed.value;
    }
    compiled.set(node.id, { node, expr });
  }

  // Edges: dependency -> dependent. Expense tokens are external and have no node.
  const deps = new Map<string, string[]>();
  const dependents = new Map<string, string[]>();
  for (const id of compiled.keys()) dependents.set(id, []);
  for (const [id, { expr }] of compiled) {
    const own: string[] = [];
    if (expr) {
      for (const tokenId of collectTokenIds(expr)) {
        if (isExpenseTokenId(tokenId)) continue;
        if (!compiled.has(tokenId)) {
          return fail({
            code: 'UNKNOWN_TOKEN',
            message: `Formula of '${id}' uses unknown token '${tokenId}'`,
            nodeId: id,
            tokenId,
          });
        }
        own.push(tokenId);
        dependents.get(tokenId)?.push(id);
      }
    }
    deps.set(id, own);
  }

  // Kahn's algorithm, iterative so a 500-deep chain never recurses.
  const remaining = new Map<string, number>();
  for (const [id, own] of deps) remaining.set(id, own.length);
  const queue: string[] = [];
  for (const [id, n] of remaining) if (n === 0) queue.push(id);
  const order: string[] = [];
  for (let head = 0; head < queue.length; head++) {
    const id = queue[head] as string;
    order.push(id);
    for (const dependent of dependents.get(id) ?? []) {
      const left = (remaining.get(dependent) ?? 0) - 1;
      remaining.set(dependent, left);
      if (left === 0) queue.push(dependent);
    }
  }

  if (order.length !== compiled.size) {
    const path = findCycle(deps, new Set(order));
    return fail({
      code: 'CYCLE',
      message: `Circular reference: ${path.join(' -> ')}`,
      nodeId: path[0],
      path,
    });
  }

  return ok({ nodes: compiled, order });
}

/** Finds one cycle among nodes Kahn could not order. Iterative DFS over dependency edges. */
function findCycle(deps: ReadonlyMap<string, string[]>, ordered: ReadonlySet<string>): string[] {
  const state = new Map<string, 'active' | 'done'>();
  for (const start of deps.keys()) {
    if (ordered.has(start) || state.has(start)) continue;
    const stack: { id: string; next: number }[] = [{ id: start, next: 0 }];
    state.set(start, 'active');
    while (stack.length > 0) {
      const frame = stack[stack.length - 1] as { id: string; next: number };
      const own = deps.get(frame.id) ?? [];
      if (frame.next >= own.length) {
        state.set(frame.id, 'done');
        stack.pop();
        continue;
      }
      const child = own[frame.next++] as string;
      if (ordered.has(child)) continue;
      const childState = state.get(child);
      if (childState === 'active') {
        const from = stack.findIndex((f) => f.id === child);
        return [...stack.slice(from).map((f) => f.id), child];
      }
      if (childState === undefined) {
        state.set(child, 'active');
        stack.push({ id: child, next: 0 });
      }
    }
  }
  return [];
}

/** Checks a graph without evaluating it. On success returns the evaluation order. */
export function validateGraph(nodes: readonly TokenNode[]): Result<{ order: string[] }> {
  const compiled = compileGraph(nodes);
  if (!compiled.ok) return compiled;
  return ok({ order: [...compiled.value.order] });
}
