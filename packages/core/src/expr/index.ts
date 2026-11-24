// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// By name, with `export type` for the interfaces (the type check runs under isolatedModules). catalog.ts and nodes.ts also
// hold module-internal helpers (arity, aggregationClassOf, PAIRS, levelsOf, latexOf, typeInferenceHook, setTypeInferenceHook),
// so the package exports no module-level function or constant and the .jsii assembly holds classes, interfaces and enums only.
// Nothing from ../errors: those classes are TypeScript-only.
export {
  ArgKind,
  BinaryOperator,
  ComparisonMode,
  DatePart,
  Level,
  LitType,
  Period,
  SortDirection,
  UnaryOperator,
} from './enums';
export type { IfBranch, ParameterSchema, SwitchCase } from './structs';
export type { FunctionArgSpec, FunctionSpec } from './catalog';
export { AggregationClass, FunctionCatalog } from './catalog';
export {
  Expr,
  Field,
  Param,
  Lit,
  LitList,
  BinaryOp,
  UnaryOp,
  Call,
  UnknownCall,
  FieldList,
  SortKey,
  Keyword,
  Raw,
} from './nodes';
export { Fn } from './functions';
// Only the class: its four statics are the whole public tokenizer surface. TOKEN, the placeholders and the other
// module-level helpers of tokens.ts stay module-internal, reached by path.
export { ExpressionTokens } from './tokens';
export { Expressions } from './parser';
export type { ParseDiagnostic, ParseResult } from './parser';
// type-inference.ts also holds innerAggregate, isLacACall and nestingVerdict, module-internal and not listed here. This line
// comes after './nodes' on purpose: loading the module installs the hook behind Expr.inferType.
export { TypeInference } from './type-inference';
export { ExpressionValidator, ExprRules } from './validator';
export type { ExpressionContext } from './validator';
