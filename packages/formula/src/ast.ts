export const FUNCTION_NAMES = ['SUM', 'MIN', 'MAX', 'ROUND', 'IF'] as const;
export type FunctionName = (typeof FUNCTION_NAMES)[number];

export type ArithmeticOp = '+' | '-' | '*' | '/';
export type ComparisonOp = '<' | '<=' | '>' | '>=' | '==' | '!=';

export type Expr =
  | { type: 'number'; value: string }
  | { type: 'token'; id: string }
  | { type: 'negate'; arg: Expr }
  | { type: 'arithmetic'; op: ArithmeticOp; left: Expr; right: Expr }
  | { type: 'comparison'; op: ComparisonOp; left: Expr; right: Expr }
  | { type: 'call'; name: FunctionName; args: Expr[] };

export type ValueType = 'number' | 'boolean';
