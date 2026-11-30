// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

export enum Level {
  PRE_FILTER = 'PRE_FILTER',
  PRE_AGG = 'PRE_AGG',
  POST_AGG_FILTER = 'POST_AGG_FILTER',
}

export enum Period {
  YEAR = 'YEAR',
  QUARTER = 'QUARTER',
  MONTH = 'MONTH',
  WEEK = 'WEEK',
  DAY = 'DAY',
  HOUR = 'HOUR',
  MINUTE = 'MINUTE',
  SECONDS = 'SECONDS',
}

/** The quoted date-part tokens extract, truncDate, addDateTime and dateDiff take. */
export enum DatePart {
  YYYY = 'YYYY',
  Q = 'Q',
  MM = 'MM',
  DD = 'DD',
  WD = 'WD',
  WK = 'WK',
  HH = 'HH',
  MI = 'MI',
  SS = 'SS',
  MS = 'MS',
}

export enum ComparisonMode {
  CASE_SENSITIVE = 'CASE_SENSITIVE',
  CASE_INSENSITIVE = 'CASE_INSENSITIVE',
}

export enum SortDirection {
  ASC = 'ASC',
  DESC = 'DESC',
}

/** What a Lit holds; the first four spell the matching QsType, NULL is the typed null literal. */
export enum LitType {
  STRING = 'STRING',
  INTEGER = 'INTEGER',
  DECIMAL = 'DECIMAL',
  BOOLEAN = 'BOOLEAN',
  NULL = 'NULL',
}

export enum ArgKind {
  MEASURE = 'measure',
  DIMENSION = 'dimension',
  MEASURE_OR_DIMENSION = 'measure_or_dimension',
  EXPRESSION = 'expression',
  CONDITION = 'condition',
  LITERAL = 'literal',
  PARAMETER = 'parameter',
  FIELD_LIST = 'field_list',
  SORT_LIST = 'sort_list',
  DATETIME = 'datetime',
}

// AggregationClass is declared in catalog.ts, beside FunctionSpec, the struct whose member it types.

export enum BinaryOperator {
  ADD = '+',
  SUB = '-',
  MUL = '*',
  DIV = '/',
  EQ = '=',
  NE = '<>',
  LT = '<',
  LE = '<=',
  GT = '>',
  GE = '>=',
  AND = 'AND',
  OR = 'OR',
  // MOD and POW come last on purpose: a .NET build numbers enum members by position, so a member declared earlier would
  // renumber the ones after it.
  MOD = '%',
  POW = '^',
}

export enum UnaryOperator {
  NEG = '-',
  NOT = 'NOT',
}
