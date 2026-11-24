// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The schema and finding types every package and every ORM adapter shares.
 *
 * `TableSchema` is the wire form between an adapter and the core; `RuleFinding` is what every rule,
 * the expression validator and the DataPrep simulator report. The shapes are shared, so a change
 * to one is a change to every package and adapter.
 */

/** The QuickSight `InputColumn` types. */
export enum QsType {
  STRING = 'STRING',
  INTEGER = 'INTEGER',
  DECIMAL = 'DECIMAL',
  DATETIME = 'DATETIME',
  BOOLEAN = 'BOOLEAN',
  BIT = 'BIT',
  JSON = 'JSON',
}

/** One column of a table schema. */
export interface ColumnSchema {
  readonly name: string;
  /** The column's QuickSight type. Named `qsType`, not `type`: `type` is a Go reserved word (JSII5018). */
  readonly qsType: QsType;
  /** Unset means nullable; the wire form always writes it, as `true` when unset. */
  readonly nullable?: boolean;
  readonly description?: string;
}

/** Which adapter produced a schema, and from which model. */
export interface TableSchemaProvenance {
  readonly adapter: string;
  readonly source: string;
}

/**
 * A table as the dataset constructs consume it. `columns` is in canonical order: primary key
 * columns first, in key order, then the remaining columns sorted by name, ordinal, by UTF-16 code
 * unit, ascending (`Zeta` before `alpha`; no locale, no case folding; the native order of .NET
 * `StringComparer.Ordinal`, Java `String.compareTo` and the JavaScript `<` operator, which differs
 * from code-point order only for supplementary-plane characters). Every adapter emits that order
 * and `DataSet` keeps it.
 */
export interface TableSchema {
  readonly name: string;
  readonly columns: ColumnSchema[];
  readonly primaryKey?: string[];
  readonly provenance?: TableSchemaProvenance;
}

/** Severity of a rule finding; an ERROR finding fails synthesis. */
export enum RuleSeverity {
  ERROR = 'error',
  WARNING = 'warning',
}

/** One finding of a rule, an expression check or a DataPrep simulation. */
export interface RuleFinding {
  readonly ruleId: string;
  readonly severity: RuleSeverity;
  readonly path: string;
  readonly message: string;
}

/**
 * One docs/rules.md row for a rule id that is not an IRule (the DataPrep simulator's refusal rules,
 * the synthesizer's own CFQ-DATASET-009). Declared here, beside RuleSeverity, and re-exported by
 * src/rules/table.ts, so the row statics of DataPrepChecks and DefinitionResource import it from
 * this file with no dependency on a file created later. `testFile` is the repository-relative path
 * of the test that pins the rule, named explicitly because the one-test-file-per-rule check does
 * not look for it.
 */
export interface RuleDocRow {
  readonly id: string;
  readonly severity: RuleSeverity;
  readonly summary: string;
  readonly testFile: string;
}

/** What a detached run (`cfq validate`, the MCP `validate_definition` tool) supplies beside the definition. */
export interface RunDefinitionOptions {
  readonly schema?: ColumnSchema[];
  readonly datasetSchemas?: { [identifier: string]: ColumnSchema[] };
  /** The identifiers CFQ-DATASET-004 treats as known; absent, the keys of `datasetSchemas`. An identifier can be known and have no schema (a DataSet whose columns cannot be read). */
  readonly knownDatasetIdentifiers?: string[];
}
