import { describe, expect, it } from 'vitest';
import { dependencies, evaluate, parseFormula, type TokenNode, validateGraph } from './index';

const t = (id: string) => `{{$tok:${id}}}`;

function values(nodes: TokenNode[], options?: Parameters<typeof evaluate>[1]) {
  const result = evaluate(nodes, options);
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
}

function errorOf(nodes: TokenNode[], options?: Parameters<typeof evaluate>[1]) {
  const result = evaluate(nodes, options);
  if (result.ok) throw new Error('expected an error');
  return result.error;
}

const constant = (id: string, value: string): TokenNode => ({ id, kind: 'constant', value });

describe('happy paths', () => {
  it('chains rows and columns into line totals and a section total', () => {
    const out = values([
      { id: 'qty1', kind: 'column', value: '3' },
      { id: 'price1', kind: 'column', value: '19.99' },
      { id: 'qty2', kind: 'column', value: '2' },
      { id: 'price2', kind: 'column', value: '5.50' },
      { id: 'row1', kind: 'row', formula: `${t('qty1')} * ${t('price1')}`, minorDigits: 2 },
      { id: 'row2', kind: 'row', formula: `${t('qty2')} * ${t('price2')}`, minorDigits: 2 },
      { id: 'sec', kind: 'section', formula: `SUM(${t('row1')}, ${t('row2')})`, minorDigits: 2 },
    ]);
    expect(out.row1).toBe('59.97');
    expect(out.row2).toBe('11.00');
    expect(out.sec).toBe('70.97');
  });

  it('applies constants and header fields', () => {
    const out = values(
      [
        constant('vat', '0.15'),
        { id: 'client_discount', kind: 'header_field' },
        { id: 'net', kind: 'row', value: '200' },
        {
          id: 'total',
          kind: 'section',
          formula: `${t('net')} * (1 - ${t('client_discount')}) * (1 + ${t('vat')})`,
          minorDigits: 2,
        },
      ],
      { inputs: { client_discount: '0.10' } },
    );
    expect(out.total).toBe('207.00');
  });

  it('prices a second-currency column with an exchange-rate invoice field', () => {
    const out = values([
      { id: 'fx', kind: 'invoice_field', value: '0.0091' },
      { id: 'bdt', kind: 'row', value: '12500' },
      { id: 'usd', kind: 'column', formula: `${t('bdt')} * ${t('fx')}`, minorDigits: 2 },
    ]);
    expect(out.usd).toBe('113.75');
  });

  it('adds 0.1 and 0.2 to exactly 0.3', () => {
    const out = values([{ id: 'x', kind: 'row', formula: '0.1 + 0.2' }]);
    expect(out.x).toBe('0.3');
  });

  it('rounds half-up to 2 and 0 minor digits', () => {
    const out = values([
      { id: 'a', kind: 'row', formula: '1.005', minorDigits: 2 },
      { id: 'b', kind: 'row', formula: '2.5', minorDigits: 0 },
      { id: 'c', kind: 'row', formula: '0.5', minorDigits: 0 },
      { id: 'd', kind: 'row', formula: '1.004', minorDigits: 2 },
      { id: 'e', kind: 'row', formula: '-2.5', minorDigits: 0 },
    ]);
    expect(out.a).toBe('1.01');
    expect(out.b).toBe('3');
    expect(out.c).toBe('1');
    expect(out.d).toBe('1.00');
    expect(out.e).toBe('-3');
  });

  it('supports MIN, MAX, ROUND and IF with comparisons', () => {
    const out = values([
      { id: 'q', kind: 'row', value: '12' },
      { id: 'lo', kind: 'row', formula: `MIN(${t('q')}, 5, 20)` },
      { id: 'hi', kind: 'row', formula: `max(${t('q')}, 5, 20)` },
      { id: 'r', kind: 'row', formula: 'ROUND(2.675, 2)' },
      { id: 'tier', kind: 'row', formula: `IF(${t('q')} >= 10, 9, 10)` },
      { id: 'eq', kind: 'row', formula: `IF(${t('q')} == 12, 1, 0)` },
      { id: 'ne', kind: 'row', formula: `IF(${t('q')} != 12, 1, 0)` },
    ]);
    expect(out).toMatchObject({ lo: '5', hi: '20', r: '2.68', tier: '9', eq: '1', ne: '0' });
  });

  it('evaluates IF lazily, so the untaken branch cannot fail', () => {
    const out = values([
      { id: 'd', kind: 'row', value: '0' },
      { id: 'safe', kind: 'row', formula: `IF(${t('d')} == 0, 0, 1 / ${t('d')})` },
    ]);
    expect(out.safe).toBe('0');
  });

  it('handles operator precedence, unary minus and parentheses', () => {
    const out = values([
      { id: 'a', kind: 'row', formula: '2 + 3 * 4' },
      { id: 'b', kind: 'row', formula: '(2 + 3) * 4' },
      { id: 'c', kind: 'row', formula: '-(2 - 5) - -1' },
    ]);
    expect(out).toMatchObject({ a: '14', b: '20', c: '4' });
  });

  it('lists dependencies for the studio', () => {
    const deps = dependencies(`${t('a')} * ${t('b')} + SUM(${t('a')}, ${t('EXP_FUEL')})`);
    expect(deps).toEqual({ ok: true, value: ['a', 'b', 'EXP_FUEL'] });
  });

  it('resolves expense-category tokens through the injected resolver', () => {
    const out = values(
      [{ id: 'fuel_bill', kind: 'row', formula: `${t('EXP_FUEL')} * 1.1`, minorDigits: 2 }],
      { resolveExpenseCategory: (id) => (id === 'EXP_FUEL' ? '250.00' : undefined) },
    );
    expect(out.fuel_bill).toBe('275.00');
  });
});

describe('edge cases', () => {
  it('treats an empty formula as zero with no dependencies', () => {
    expect(values([{ id: 'x', kind: 'row', formula: '   ' }]).x).toBe('0');
    expect(dependencies('')).toEqual({ ok: true, value: [] });
  });

  it('does not change a result when a token is renamed, because formulas use ids', () => {
    const build = (label: string): TokenNode[] => [
      { id: 'u1', kind: 'column', label, value: '4' },
      { id: 'r1', kind: 'row', formula: `${t('u1')} * 2.5` },
    ];
    expect(values(build('Quantity'))).toEqual(values(build('Qty (renamed)')));
  });

  it('is independent of node order in the input', () => {
    const nodes: TokenNode[] = [
      { id: 'c', kind: 'row', formula: `${t('b')} + 1` },
      { id: 'b', kind: 'row', formula: `${t('a')} + 1` },
      { id: 'a', kind: 'constant', value: '1' },
    ];
    expect(values(nodes).c).toBe('3');
    expect(values([...nodes].reverse()).c).toBe('3');
  });

  it('evaluates a 500-node chain without recursion', () => {
    const nodes: TokenNode[] = [{ id: 'n0', kind: 'row', value: '0' }];
    for (let i = 1; i < 500; i++) {
      nodes.push({ id: `n${i}`, kind: 'row', formula: `${t(`n${i - 1}`)} + 1` });
    }
    expect(values(nodes).n499).toBe('499');
    expect(validateGraph(nodes).ok).toBe(true);
  });

  it('keeps repeating decimals exact until the line is rounded', () => {
    const out = values([
      { id: 'third', kind: 'row', formula: '1 / 3' },
      { id: 'back', kind: 'row', formula: `${t('third')} * 3`, minorDigits: 2 },
      { id: 'line', kind: 'row', formula: '100 / 3', minorDigits: 2 },
    ]);
    expect(out.back).toBe('1.00');
    expect(out.line).toBe('33.33');
    expect(out.third?.startsWith('0.3333333333')).toBe(true);
    expect((out.third ?? '').length).toBeGreaterThan(30);
  });

  it('feeds the rounded line total to dependents', () => {
    const out = values([
      { id: 'line', kind: 'row', formula: '10 / 3', minorDigits: 2 },
      { id: 'sec', kind: 'section', formula: `${t('line')} * 3`, minorDigits: 2 },
    ]);
    expect(out.sec).toBe('9.99');
  });

  it('never prints a negative zero', () => {
    const out = values([{ id: 'z', kind: 'row', formula: '-0.001', minorDigits: 2 }]);
    expect(out.z).toBe('0.00');
  });

  it('ignores a leaf input for a computed node and lets inputs override defaults', () => {
    const out = values(
      [
        { id: 'a', kind: 'row', value: '1' },
        { id: 'b', kind: 'row', formula: `${t('a')} + 1` },
      ],
      { inputs: { a: '10', b: '999' } },
    );
    expect(out).toEqual({ a: '10', b: '11' });
  });
});

describe('error cases', () => {
  it('names the path of a cycle', () => {
    const error = errorOf([
      { id: 'a', kind: 'row', formula: t('b') },
      { id: 'b', kind: 'row', formula: t('c') },
      { id: 'c', kind: 'row', formula: t('a') },
    ]);
    expect(error.code).toBe('CYCLE');
    expect(error.path).toEqual(['a', 'b', 'c', 'a']);
    expect(error.message).toContain('a -> b -> c -> a');
  });

  it('finds a cycle that hangs off a valid prefix, and a self-reference', () => {
    const error = errorOf([
      { id: 'ok', kind: 'constant', value: '1' },
      { id: 'x', kind: 'row', formula: `${t('ok')} + ${t('y')}` },
      { id: 'y', kind: 'row', formula: t('y') },
    ]);
    expect(error.code).toBe('CYCLE');
    expect(error.path).toEqual(['y', 'y']);
  });

  it('rejects an unknown token with its id', () => {
    const error = errorOf([{ id: 'a', kind: 'row', formula: t('ghost') }]);
    expect(error).toMatchObject({ code: 'UNKNOWN_TOKEN', tokenId: 'ghost', nodeId: 'a' });
  });

  it('returns a typed error for divide by zero, not Infinity', () => {
    const error = errorOf([
      { id: 'z', kind: 'row', value: '0' },
      { id: 'a', kind: 'row', formula: `5 / ${t('z')}` },
    ]);
    expect(error).toMatchObject({ code: 'DIVISION_BY_ZERO', nodeId: 'a' });
    expect(errorOf([{ id: 'b', kind: 'row', formula: '1 / (2 - 2)' }]).code).toBe(
      'DIVISION_BY_ZERO',
    );
  });

  it('fails clearly on a reserved EXP_ token with no resolver', () => {
    const nodes: TokenNode[] = [{ id: 'a', kind: 'row', formula: t('EXP_FUEL') }];
    expect(errorOf(nodes)).toMatchObject({
      code: 'EXPENSE_RESOLVER_MISSING',
      tokenId: 'EXP_FUEL',
    });
    expect(errorOf(nodes, { resolveExpenseCategory: () => undefined }).code).toBe(
      'EXPENSE_TOKEN_UNRESOLVED',
    );
    expect(validateGraph(nodes).ok).toBe(true);
  });

  it('rejects graph nodes that claim the EXP_ prefix, duplicates and bad ids', () => {
    expect(errorOf([constant('EXP_X', '1')]).code).toBe('RESERVED_TOKEN_ID');
    expect(errorOf([constant('a', '1'), constant('a', '2')]).code).toBe('DUPLICATE_TOKEN');
    expect(errorOf([constant('a b', '1')]).code).toBe('INVALID_NODE');
    expect(errorOf([{ id: 'c', kind: 'constant' }]).code).toBe('INVALID_NODE');
    expect(errorOf([{ id: 'r', kind: 'row', formula: '1', minorDigits: 2.5 }]).code).toBe(
      'INVALID_NODE',
    );
  });

  it('reports missing and malformed leaf values', () => {
    expect(errorOf([{ id: 'a', kind: 'header_field' }]).code).toBe('MISSING_VALUE');
    expect(errorOf([{ id: 'a', kind: 'row', value: '1e3' }]).code).toBe('INVALID_NUMBER');
    expect(errorOf([{ id: 'a', kind: 'row', value: '1' }], { inputs: { a: 'abc' } }).code).toBe(
      'INVALID_NUMBER',
    );
  });

  it('reports syntax, function, arity and type errors with the node', () => {
    const code = (formula: string) => errorOf([{ id: 'a', kind: 'row', formula }]);
    expect(code('1 +')).toMatchObject({ code: 'SYNTAX_ERROR', nodeId: 'a' });
    expect(code('(1 + 2').code).toBe('SYNTAX_ERROR');
    expect(code('1 $ 2').code).toBe('SYNTAX_ERROR');
    expect(code('{{$tok:}}').code).toBe('SYNTAX_ERROR');
    expect(code('1 < 2 < 3').code).toBe('SYNTAX_ERROR');
    expect(code('FOO(1)').code).toBe('UNKNOWN_FUNCTION');
    expect(code('ROUND(1)').code).toBe('WRONG_ARITY');
    expect(code('SUM()').code).toBe('SYNTAX_ERROR');
    expect(code('1 < 2').code).toBe('TYPE_MISMATCH');
    expect(code('IF(1, 2, 3)').code).toBe('TYPE_MISMATCH');
    expect(code('(1 < 2) + 1').code).toBe('TYPE_MISMATCH');
  });

  it('rejects an invalid ROUND digit count', () => {
    expect(errorOf([{ id: 'a', kind: 'row', formula: 'ROUND(1.5, 1.5)' }]).code).toBe(
      'INVALID_ARGUMENT',
    );
    expect(errorOf([{ id: 'a', kind: 'row', formula: 'ROUND(1.5, -1)' }]).code).toBe(
      'INVALID_ARGUMENT',
    );
  });

  it('caps formula length and nesting depth', () => {
    expect(parseFormula('1+'.repeat(3000)).ok).toBe(false);
    const long = parseFormula(`${'1+'.repeat(3000)}1`);
    expect(!long.ok && long.error.code).toBe('FORMULA_TOO_LONG');
    const deep = parseFormula(`${'('.repeat(100)}1${')'.repeat(100)}`);
    expect(!deep.ok && deep.error.code).toBe('FORMULA_TOO_DEEP');
  });
});

describe('value bounds', () => {
  const square = (from: string) => `{{$tok:${from}}}*{{$tok:${from}}}`;

  it('refuses a value too large or too small to print', () => {
    for (const value of [`1${'0'.repeat(20)}`, `0.${'0'.repeat(24)}1`]) {
      const result = evaluate([
        { id: 'a', kind: 'constant', value },
        { id: 'b', kind: 'row', formula: square('a') },
      ]);
      expect(result).toMatchObject({ ok: false, error: { code: 'INVALID_NUMBER', nodeId: 'b' } });
    }
  });
});
