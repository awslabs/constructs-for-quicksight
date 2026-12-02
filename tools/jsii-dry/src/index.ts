// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Dry jsii compile of the @cfq/core public API.
// This file is a hand-kept shim, not generated output: it lists only the symbols the dry compile needs, and it follows a change
// to the @cfq/core public surface only when someone edits it.
// Every body throws; nothing here is an implementation. The stub declares the types listed in this file, not every
// public type of @cfq/core; the rest are compiled by core's own jsii build. Where a shape is elided (`{ ... }`) the
// stub keeps only the members the compile needs.
// Generated structs from the CloudFormation registry are stubbed with a few members each.

import { Construct } from 'constructs';

/* ---------------------------------------------------------------------------
 * Generated model stubs (src/generated/): structs named as in the registry. The
 * generated ParentDataSet is generated.ParentDataSet and is not declared here;
 * the package root carries the hand-written ParentDataSet (see DataPrep).
 * ------------------------------------------------------------------------- */

export interface DashboardVersionDefinition { readonly dataSetIdentifierDeclarations?: DataSetIdentifierDeclaration[] }
export interface AnalysisDefinition { readonly dataSetIdentifierDeclarations?: DataSetIdentifierDeclaration[] }
export interface DataSetIdentifierDeclaration { readonly identifier: string; readonly dataSetArn: string }
export interface SheetDefinition { readonly sheetId: string; readonly customActionDefaults?: VisualCustomActionDefaults }
export interface VisualCustomActionDefaults { readonly highlightOperation?: VisualHighlightOperation }
export interface VisualHighlightOperation { readonly trigger: VisualHighlightTrigger }
export enum VisualHighlightTrigger { DATA_POINT_CLICK = 'DATA_POINT_CLICK', DATA_POINT_HOVER = 'DATA_POINT_HOVER', NONE = 'NONE' }
export interface Visual { readonly kpiVisual?: KpiVisual }
export interface KpiVisual { readonly visualId: string }
export interface LogicalTable { readonly alias: string }
export interface TransformOperation { readonly projectOperation?: ProjectOperation }
export interface ProjectOperation { readonly projectedColumns: string[] }
export interface JoinInstruction { readonly leftOperand: string; readonly rightOperand: string }
export interface InputColumn { readonly name: string; readonly typeValue: string }
export interface ColumnTag { readonly columnDescription?: ColumnDescription }
export interface ColumnDescription { readonly text?: string }
export enum ColumnTagName { COLUMN_GEOGRAPHIC_ROLE = 'COLUMN_GEOGRAPHIC_ROLE', COLUMN_DESCRIPTION = 'COLUMN_DESCRIPTION' }
export interface TransformStep { readonly stepId: string }
export interface SourceTable { readonly physicalTableId?: string }
export interface DestinationTable { readonly stepId: string }
export interface DataPrepConfiguration { readonly sourceTableMap: { [id: string]: SourceTable }; readonly transformStepMap: { [id: string]: TransformStep }; readonly destinationTableMap: { [id: string]: DestinationTable } }
export interface SemanticModelConfiguration { readonly tables?: SemanticTable[] }
export interface SemanticTable { readonly tableId: string }
export interface ResourcePermission { readonly principal: string; readonly actions: string[] }
export interface ParameterDeclaration { readonly stringParameterDeclaration?: StringParameterDeclaration }
export interface StringParameterDeclaration { readonly name: string }
export interface NumberFormatConfiguration { readonly formatConfiguration?: { [key: string]: any } }
export interface ValidationStrategy { readonly mode: string }
export interface DashboardPublishOptions { readonly adHocFilteringOption?: { [key: string]: any } }
export interface ThemeConfiguration { readonly uiColorPalette?: { [key: string]: any } }
export interface DatasetMetadata { readonly datasetArn?: string }
export interface RefreshOnDay { readonly dayOfWeek?: string }

/* ---------------------------------------------------------------------------
 * Types (src/types.ts)
 * ------------------------------------------------------------------------- */

export enum QsType { STRING = 'STRING', INTEGER = 'INTEGER', DECIMAL = 'DECIMAL', DATETIME = 'DATETIME', BOOLEAN = 'BOOLEAN', BIT = 'BIT', JSON = 'JSON' }
export interface ColumnSchema { readonly name: string; readonly qsType: QsType; readonly nullable?: boolean; readonly description?: string }
export interface TableSchemaProvenance { readonly adapter: string; readonly source: string }
export interface TableSchema { readonly name: string; readonly columns: ColumnSchema[]; readonly primaryKey?: string[]; readonly provenance?: TableSchemaProvenance }
export enum RuleSeverity { ERROR = 'error', WARNING = 'warning' }
export interface RuleFinding { readonly ruleId: string; readonly severity: RuleSeverity; readonly path: string; readonly message: string }
// One docs/rules.md row for a rule id that is not an IRule; declared here, beside RuleSeverity.
export interface RuleDocRow { readonly id: string; readonly severity: RuleSeverity; readonly summary: string; readonly testFile: string }
// Declared in src/types.ts. knownDatasetIdentifiers is the known-identifier set CFQ-DATASET-004 judges a
// detached definition against, copied by runDefinition into RuleContext; absent, it is the keys of datasetSchemas.
export interface RunDefinitionOptions { readonly schema?: ColumnSchema[]; readonly datasetSchemas?: { [identifier: string]: ColumnSchema[] }; readonly knownDatasetIdentifiers?: string[] }

export class Version {
  public static readonly PACKAGE_VERSION: string = '0.0.0';
  private constructor() {}
}

/* ---------------------------------------------------------------------------
 * Expressions (src/expr/)
 * ------------------------------------------------------------------------- */

export enum BinaryOperator { ADD = '+', SUB = '-', MUL = '*', DIV = '/', EQ = '=', NE = '<>', LT = '<', LE = '<=', GT = '>', GE = '>=', AND = 'AND', OR = 'OR', MOD = '%', POW = '^' }
export enum UnaryOperator { NEG = '-', NOT = 'NOT' }
export enum Level { PRE_FILTER = 'PRE_FILTER', PRE_AGG = 'PRE_AGG', POST_AGG_FILTER = 'POST_AGG_FILTER' }
export enum Period { YEAR = 'YEAR', QUARTER = 'QUARTER', MONTH = 'MONTH', WEEK = 'WEEK', DAY = 'DAY', HOUR = 'HOUR', MINUTE = 'MINUTE', SECONDS = 'SECONDS' }
export enum DatePart { YYYY = 'YYYY', Q = 'Q', MM = 'MM', DD = 'DD', WD = 'WD', WK = 'WK', HH = 'HH', MI = 'MI', SS = 'SS', MS = 'MS' }
export enum ComparisonMode { CASE_SENSITIVE = 'CASE_SENSITIVE', CASE_INSENSITIVE = 'CASE_INSENSITIVE' }
export enum SortDirection { ASC = 'ASC', DESC = 'DESC' }
export enum LitType { STRING = 'STRING', INTEGER = 'INTEGER', DECIMAL = 'DECIMAL', BOOLEAN = 'BOOLEAN', NULL = 'NULL' }
// FunctionSpec.aggregationClass's type; the six values are the catalog's own spellings.
export enum AggregationClass { SCALAR = 'scalar', AGGREGATE = 'aggregate', CONDITIONAL_AGGREGATE = 'conditional_aggregate', LAC_A = 'lac_a', LAC_W = 'lac_w', TABLE_CALCULATION = 'table_calculation' }

export interface FunctionArgSpec { readonly name: string; readonly kind: string; readonly argType: string; readonly variadic?: boolean; readonly optional?: boolean }
// The three optional members are typed and ABSENT, never null, for a function that has none.
export interface FunctionSpec {
  readonly name: string;
  readonly category: string;
  readonly args: FunctionArgSpec[];
  readonly returns: string;
  readonly dialects: string[];
  readonly doc: string;
  readonly verified: boolean;
  readonly aggregationClass?: AggregationClass;
  readonly levels?: Level[];
  readonly levelDefault?: Level;
}

export abstract class Expr {
  public abstract render(): string;
  public inferType(schema: ColumnSchema[], parameters: ParameterSchema[]): QsType { void schema; void parameters; throw new Error('stub'); }
  public explain(): string | undefined { throw new Error('stub'); }
  public latex(): string | undefined { throw new Error('stub'); }
}
export class Field extends Expr {
  public constructor(name: string) { super(); void name; }
  public render(): string { throw new Error('stub'); }
}
export class Param extends Expr {
  public constructor(name: string) { super(); void name; }
  public render(): string { throw new Error('stub'); }
}
export class Lit extends Expr {
  public static strValue(v: string): Lit { void v; throw new Error('stub'); }
  public static numValue(v: number): Lit { void v; throw new Error('stub'); }
  public static boolValue(v: boolean): Lit { void v; throw new Error('stub'); }
  public static nullValue(): Lit { throw new Error('stub'); }
  public readonly litType: LitType = LitType.NULL;
  private constructor() { super(); }
  public render(): string { throw new Error('stub'); }
}
export class LitList extends Expr {
  public constructor(items: Lit[]) { super(); void items; }
  public render(): string { throw new Error('stub'); }
}
export class FieldList extends Expr {
  public constructor(items: Expr[]) { super(); void items; }
  public render(): string { throw new Error('stub'); }
}
export class Keyword extends Expr {
  public constructor(word: string) { super(); void word; }
  public render(): string { throw new Error('stub'); }
}
export class SortKey extends Expr {
  public constructor(expr: Expr, direction: SortDirection) { super(); void expr; void direction; }
  public render(): string { throw new Error('stub'); }
}
export class BinaryOp extends Expr {
  public constructor(op: BinaryOperator, left: Expr, right: Expr) { super(); void op; void left; void right; }
  public render(): string { throw new Error('stub'); }
}
export class UnaryOp extends Expr {
  public constructor(op: UnaryOperator, x: Expr) { super(); void op; void x; }
  public render(): string { throw new Error('stub'); }
}
export class Call extends Expr {
  public constructor(spec: FunctionSpec, args: Expr[]) { super(); void spec; void args; }
  public render(): string { throw new Error('stub'); }
}
// A parsed call to a name not in the catalog, or to a catalog name with an argument count no arity of its spec
// admits (the parser then sets arityError, which names the function and the counts). Rule CFQ-EXPR-010, an ERROR,
// is the sole owner of arity errors; TypeInference.infer surfaces arityError as the ExpressionTypeError message.
// arityError is a public optional member and the constructor's optional third parameter, so the parser and a jsii
// consumer set it without a cast; it is absent for a name not in the catalog.
export class UnknownCall extends Expr {
  public readonly arityError?: string;
  public constructor(name: string, args: Expr[], arityError?: string) { super(); void name; void args; this.arityError = arityError; }
  public render(): string { throw new Error('stub'); }
}
export class Raw extends Expr {
  public constructor(text: string) { super(); void text; }
  public render(): string { throw new Error('stub'); }
}
export interface IfBranch { readonly condition: Expr; readonly value: Expr }
export interface SwitchCase { readonly match: Expr; readonly value: Expr }
export class Fn {
  // generated, one static per functions.json entry: a representative handful of the catalog's 128
  public static sum(measure: Expr): Call { void measure; throw new Error('stub'); }
  public static sumOver(measure: Expr, partitions?: Expr[], level?: Keyword): Call { void measure; void partitions; void level; throw new Error('stub'); }
  public static parseDate(text: Expr, format?: Lit): Call { void text; void format; throw new Error('stub'); }
  public static toString(value: Expr): Call { void value; throw new Error('stub'); }
  public static count(field: Expr): Call { void field; throw new Error('stub'); }
  // hand-shaped signatures where the catalog arity needs a struct
  public static ifelse(branches: IfBranch[], otherwise: Expr): Call { void branches; void otherwise; throw new Error('stub'); }
  public static switchCase(condition: Expr, cases: SwitchCase[], otherwise: Expr): Call { void condition; void cases; void otherwise; throw new Error('stub'); }
  // the one union-typed parameter in core: the `in` page admits a literal list or a multi-value parameter; notIn takes the same
  public static inList(value: Expr, list: LitList | Param): Call { void value; void list; throw new Error('stub'); }
  public static variance(measure: Expr, partitions?: Expr[]): Call { void measure; void partitions; throw new Error('stub'); }
  public static distinctCount(field: Expr, partitions?: Expr[]): Call { void field; void partitions; throw new Error('stub'); }
  public static distinctCountIf(field: Expr, condition: Expr): Call { void field; void condition; throw new Error('stub'); }
  private constructor() {}
}
export class FunctionCatalog {
  public static readonly FUNCTIONS: { [name: string]: FunctionSpec } = {};
  public static spec(name: string, path?: string): FunctionSpec { void name; void path; throw new Error('stub'); }
  private constructor() {}
}
export class Expressions {
  public static parse(text: string): Expr { void text; throw new Error('stub'); }
  public static parseWithDiagnostics(text: string): ParseResult { void text; throw new Error('stub'); }
  private constructor() {}
}
export interface ParseDiagnostic { readonly message: string; readonly position: number }
export interface ParseResult { readonly expr?: Expr; readonly errors: ParseDiagnostic[] }
export interface ParameterSchema { readonly name: string; readonly qsType: QsType; readonly multiValue?: boolean }
export class TypeInference {
  public infer(expr: Expr, schema: ColumnSchema[], parameters: ParameterSchema[], calculatedFields?: { [name: string]: Expr }): QsType { void expr; void schema; void parameters; void calculatedFields; throw new Error('stub'); }
  public checkDeclared(expr: Expr, declared: QsType, schema: ColumnSchema[], parameters: ParameterSchema[]): void { void expr; void declared; void schema; void parameters; throw new Error('stub'); }
}
export class ExpressionValidator {
  public validate(expr: Expr, ctx: ExpressionContext): RuleFinding[] { void expr; void ctx; throw new Error('stub'); }
}
export interface ExpressionContext {
  readonly schema: ColumnSchema[];
  readonly parameters: ParameterSchema[];
  readonly aggregationAllowed: boolean;
  readonly calculatedFields?: { [name: string]: Expr };
  readonly analysisContext?: boolean;
}
export class ExprRules {
  public static readonly IDS: string[] = [];
  private constructor() {}
}
export class ExpressionTokens {
  public static maskStringLiterals(text: string): string { void text; throw new Error('stub'); }
  public static columnReferences(text: string): string[] { void text; throw new Error('stub'); }
  public static parameterReferences(text: string): string[] { void text; throw new Error('stub'); }
  public static renameReferences(text: string, renames: { [from: string]: string }): string { void text; void renames; throw new Error('stub'); }
  private constructor() {}
}

/* ---------------------------------------------------------------------------
 * DataPrep (src/dataprep/)
 * ------------------------------------------------------------------------- */

export enum DataPrepVersion { V2 = 'v2', V3 = 'v3' }
// Implemented by DataPrepV2 and DataPrepV3 only; mainColumns is the physical table's column names, which the
// DataSet construct passes (v2 hands them to toLogicalTableMap as leftColumns, v3 reads nothing from it).
export interface IDataPrep {
  readonly version: DataPrepVersion;
  readonly requiresSpice: boolean;
  toDataSetProperties(physicalTableId: string, mainColumns: string[]): { [key: string]: any };
}

export enum JoinType { INNER = 'INNER', OUTER = 'OUTER', LEFT = 'LEFT', RIGHT = 'RIGHT' }
export interface JoinCondition { readonly left: string; readonly right: string }
export interface DataPrepV2JoinSide { readonly physicalTableId: string; readonly table: TableSchema; readonly prep?: DataPrepV2 }
export interface CalculatedColumnInput { readonly name: string; readonly id?: string; readonly expr: Expr }
export interface DataPrepV2Join { readonly right: DataPrepV2JoinSide; readonly joinType: JoinType; readonly on: JoinCondition[] }
export class DataPrepV2 implements IDataPrep {
  public static builder(): DataPrepV2Builder { throw new Error('stub'); }
  public static fromSteps(steps: TransformOperation[], joins?: DataPrepV2Join[]): DataPrepV2 { void steps; void joins; throw new Error('stub'); }
  public static fromJson(json: { [key: string]: any }): DataPrepV2 { void json; throw new Error('stub'); }
  public readonly version: DataPrepVersion = DataPrepVersion.V2;
  public readonly requiresSpice: boolean = false;
  public readonly steps: TransformOperation[] = [];
  public readonly joins: DataPrepV2Join[] = [];
  private constructor() {}
  public toDataSetProperties(physicalTableId: string, mainColumns: string[]): { [key: string]: any } { void physicalTableId; void mainColumns; throw new Error('stub'); }
  // the map's keys are fixed: `main`, `r<i>` for the i-th join's right side and `j<i>` for its result
  public toLogicalTableMap(physicalTableId: string, leftColumns: string[]): { [id: string]: LogicalTable } { void physicalTableId; void leftColumns; throw new Error('stub'); }
}
export class DataPrepV2Builder {
  public project(cols: string[]): DataPrepV2Builder { void cols; throw new Error('stub'); }
  public filter(condition: Expr): DataPrepV2Builder { void condition; throw new Error('stub'); }
  public createColumns(cols: CalculatedColumnInput[]): DataPrepV2Builder { void cols; throw new Error('stub'); }
  public rename(source: string, target: string): DataPrepV2Builder { void source; void target; throw new Error('stub'); }
  public cast(col: string, to: QsType, format?: string): DataPrepV2Builder { void col; void to; void format; throw new Error('stub'); }
  public tag(col: string, tags: ColumnTag[]): DataPrepV2Builder { void col; void tags; throw new Error('stub'); }
  public untag(col: string, names: ColumnTagName[]): DataPrepV2Builder { void col; void names; throw new Error('stub'); }
  // array only, 1 to 32 values, each at most 512 characters (CFQ-DATAPREP-005)
  public overrideParameter(name: string, values: string[]): DataPrepV2Builder { void name; void values; throw new Error('stub'); }
  public join(right: DataPrepV2JoinSide, joinType: JoinType, on: JoinCondition[]): DataPrepV2Builder { void right; void joinType; void on; throw new Error('stub'); }
  public rawOperation(op: TransformOperation): DataPrepV2Builder { void op; throw new Error('stub'); }
  public toDataPrep(): DataPrepV2 { throw new Error('stub'); }
}

export enum DataPrepV3StepKind { IMPORT = 'Import', JOIN = 'Join', APPEND = 'Append', CAST_COLUMN_TYPES = 'CastColumnTypes', RENAME_COLUMNS = 'RenameColumns', CREATE_COLUMNS = 'CreateColumns', FILTERS = 'Filters', AGGREGATE = 'Aggregate', PROJECT = 'Project', PIVOT = 'Pivot', UNPIVOT = 'Unpivot' }
export interface IDataPrepV3Step { readonly id: string; readonly kind: DataPrepV3StepKind; readonly source?: string; toTransformStep(): TransformStep }
// The members every <Kind>StepInput shares: id defaults to a deterministic step id, alias is the output table
// alias and defaults to the id, source is the upstream step id where the kind has one input.
export interface StepOptions { readonly id?: string; readonly alias?: string; readonly source?: string }
// The input structs of the eleven kinds each extend StepOptions. ImportStepInput
// (sourceTableId alone) and JoinStepInput (right, joinType, on, leftOverrides?, rightOverrides?) list their members;
// the other nine keep only the members the compile needs.
export interface ImportStepInput extends StepOptions { readonly sourceTableId: string }
export interface JoinStepInput extends StepOptions { readonly right: string; readonly joinType: JoinType; readonly on: JoinCondition[]; readonly leftOverrides?: { [key: string]: any }; readonly rightOverrides?: { [key: string]: any } }
export interface AppendStepInput extends StepOptions { readonly sources: string[] }
export interface CastColumnTypesStepInput extends StepOptions { readonly casts: { [column: string]: QsType } }
export interface RenameColumnsStepInput extends StepOptions { readonly renames: { [column: string]: string } }
export interface CreateColumnsStepInput extends StepOptions { readonly columns: CalculatedColumnInput[] }
export interface FiltersStepInput extends StepOptions { readonly conditions: Expr[] }
export interface AggregateStepInput extends StepOptions { readonly groupBy: string[] }
export interface ProjectStepInput extends StepOptions { readonly columns: string[] }
export interface PivotStepInput extends StepOptions { readonly pivotColumn: string }
export interface UnpivotStepInput extends StepOptions { readonly columns: string[] }
abstract class V3StepBase implements IDataPrepV3Step {
  public readonly id: string;
  public readonly kind: DataPrepV3StepKind;
  public readonly source?: string;
  protected constructor(id: string | undefined, kind: DataPrepV3StepKind, source?: string) { this.id = id ?? ''; this.kind = kind; this.source = source; }
  public toTransformStep(): TransformStep { throw new Error('stub'); }
}
export class ImportStep extends V3StepBase { public constructor(input: ImportStepInput) { super(input.id, DataPrepV3StepKind.IMPORT); } }
export class JoinStep extends V3StepBase { public constructor(input: JoinStepInput) { super(input.id, DataPrepV3StepKind.JOIN, input.source); } }
export class AppendStep extends V3StepBase { public constructor(input: AppendStepInput) { super(input.id, DataPrepV3StepKind.APPEND, input.source); } }
export class CastColumnTypesStep extends V3StepBase { public constructor(input: CastColumnTypesStepInput) { super(input.id, DataPrepV3StepKind.CAST_COLUMN_TYPES, input.source); } }
export class RenameColumnsStep extends V3StepBase { public constructor(input: RenameColumnsStepInput) { super(input.id, DataPrepV3StepKind.RENAME_COLUMNS, input.source); } }
export class CreateColumnsStep extends V3StepBase { public constructor(input: CreateColumnsStepInput) { super(input.id, DataPrepV3StepKind.CREATE_COLUMNS, input.source); } }
export class FiltersStep extends V3StepBase { public constructor(input: FiltersStepInput) { super(input.id, DataPrepV3StepKind.FILTERS, input.source); } }
export class AggregateStep extends V3StepBase { public constructor(input: AggregateStepInput) { super(input.id, DataPrepV3StepKind.AGGREGATE, input.source); } }
export class ProjectStep extends V3StepBase { public constructor(input: ProjectStepInput) { super(input.id, DataPrepV3StepKind.PROJECT, input.source); } }
export class PivotStep extends V3StepBase { public constructor(input: PivotStepInput) { super(input.id, DataPrepV3StepKind.PIVOT, input.source); } }
export class UnpivotStep extends V3StepBase { public constructor(input: UnpivotStepInput) { super(input.id, DataPrepV3StepKind.UNPIVOT, input.source); } }
export class DataPrepV3 implements IDataPrep {
  public static builder(): DataPrepV3Builder { throw new Error('stub'); }
  // sources and destination are optional and derived when omitted; an ambiguous derivation is refused with the
  // builder's shape-refusal DataPrepStepError (stepIndex -1, kind and stepId `chain`, CFQ-DATAPREP-005)
  public static fromSteps(steps: IDataPrepV3Step[], sources?: { [id: string]: SourceTable }, destination?: string): DataPrepV3 { void steps; void sources; void destination; throw new Error('stub'); }
  public static fromJson(json: { [key: string]: any }): DataPrepV3 { void json; throw new Error('stub'); }
  public readonly version: DataPrepVersion = DataPrepVersion.V3;
  public readonly requiresSpice: boolean = false;
  public readonly sources: { [id: string]: SourceTable } = {};
  // every parent the builder recorded, keyed by source table id, the root struct as given; empty for a chain with no
  // parent; DataPrepV2 has no such member (a v2 Source.DataSetArn binds nothing)
  public readonly parentDataSets: { [sourceTableId: string]: ParentDataSet } = {};
  public readonly steps: IDataPrepV3Step[] = [];
  public readonly destination: string = '';
  private constructor() {}
  public toDataSetProperties(physicalTableId: string, mainColumns: string[]): { [key: string]: any } { void physicalTableId; void mainColumns; throw new Error('stub'); }
  public toDataPrepConfiguration(): DataPrepConfiguration { throw new Error('stub'); }
  public toSemanticModelConfiguration(): SemanticModelConfiguration { throw new Error('stub'); }
}
// The hand-written ROOT struct the DataPrep builder takes (the generated one is generated.ParentDataSet): exactly
// one of dataSet and dataSetArn. Builder-time rules, never a construction-time refusal of the DataSet:
// parentDataSet() checks the exactly-one shape of dataSet and dataSetArn FIRST, the both-given shape of dataSet and
// inputColumns SECOND (DataPrepStepError at stepIndex -1, kind and stepId `chain`, CFQ-DATAPREP-005, cause
// `give dataSet or inputColumns, not both`) and the columns THIRD: with dataSet set and inputColumns absent the list
// is derived at that call from dataSet.outputColumns() (an empty parent is refused with CFQ-DATAPREP-014); with
// dataSetArn alone the entry lowers to an empty list the simulator refuses with CFQ-DATAPREP-014; fromJson has no
// such check.
export interface ParentDataSet { readonly dataSet?: DataSet; readonly dataSetArn?: string; readonly inputColumns?: InputColumn[] }
export class DataPrepV3Builder {
  public physicalTable(sourceTableId: string, physicalTableId: string): DataPrepV3Builder { void sourceTableId; void physicalTableId; throw new Error('stub'); }
  public parentDataSet(sourceTableId: string, parentDataSet: ParentDataSet): DataPrepV3Builder { void sourceTableId; void parentDataSet; throw new Error('stub'); }
  public importStep(input: ImportStepInput): DataPrepV3Builder { void input; throw new Error('stub'); }
  public joinStep(input: JoinStepInput): DataPrepV3Builder { void input; throw new Error('stub'); }
  public appendStep(input: AppendStepInput): DataPrepV3Builder { void input; throw new Error('stub'); }
  public castColumnTypesStep(input: CastColumnTypesStepInput): DataPrepV3Builder { void input; throw new Error('stub'); }
  public renameColumnsStep(input: RenameColumnsStepInput): DataPrepV3Builder { void input; throw new Error('stub'); }
  public createColumnsStep(input: CreateColumnsStepInput): DataPrepV3Builder { void input; throw new Error('stub'); }
  public filtersStep(input: FiltersStepInput): DataPrepV3Builder { void input; throw new Error('stub'); }
  public aggregateStep(input: AggregateStepInput): DataPrepV3Builder { void input; throw new Error('stub'); }
  public projectStep(input: ProjectStepInput): DataPrepV3Builder { void input; throw new Error('stub'); }
  public pivotStep(input: PivotStepInput): DataPrepV3Builder { void input; throw new Error('stub'); }
  public unpivotStep(input: UnpivotStepInput): DataPrepV3Builder { void input; throw new Error('stub'); }
  public destination(stepId: string): DataPrepV3Builder { void stepId; throw new Error('stub'); }
  public toDataPrep(): DataPrepV3 { throw new Error('stub'); }
}

// inputSource names the PHYSICAL source the input TableSchema binds to in a v3 chain, by the physicalTableId of
// exactly one physical source; unused for v2 and treated as unbound for a parent-only chain.
export interface SimulatorOptions { readonly parameters?: ParameterSchema[]; readonly sources?: { [sourceTableId: string]: TableSchema }; readonly inputSource?: string }
// kind is the OPTIONAL struct member (the required-parameter spelling `string | undefined` belongs to the error
// class constructor alone); stepId is the refused step's id, `chain` for every refusal with stepIndex -1.
export interface DataPrepRefusal { readonly stepIndex: number; readonly stepId: string; readonly kind?: string; readonly ruleId: string; readonly message: string }
// schema is [] whenever refusedAt is set. GUARANTEE: whenever refusedAt is set, findings ENDS with the matching
// ERROR finding (ruleId equal to refusedAt.ruleId, path dataprep/<stepId>, message refusedAt.message), and nothing
// follows it.
export interface SimulationResult { readonly schema: ColumnSchema[]; readonly findings: RuleFinding[]; readonly refusedAt?: DataPrepRefusal }
export class DataPrepSimulator {
  public run(input: TableSchema, chain: IDataPrep, options?: SimulatorOptions): SimulationResult { void input; void chain; void options; throw new Error('stub'); }
}
export class DataPrepChecks {
  public static readonly V3_INCOMPATIBLE_DATASET_FIELDS: string[] = [];
  public static dataSetFieldsForV3(definition: { [key: string]: any }, path: string): RuleFinding[] { void definition; void path; throw new Error('stub'); }
  public static readonly DATAPREP_RULE_ROWS: RuleDocRow[] = [];
  private constructor() {}
}
export class CastLegality {
  public static allows(source: QsType, target: QsType): boolean { void source; void target; throw new Error('stub'); }
  public static matrix(): { [from: string]: QsType[] } { throw new Error('stub'); }
  private constructor() {}
}
export class AggregateResultTypes {
  public static resultType(fn: string, input: QsType): QsType { void fn; void input; throw new Error('stub'); }
  private constructor() {}
}

/* ---------------------------------------------------------------------------
 * Rules (src/rules/)
 * ------------------------------------------------------------------------- */

export interface RuleContext {
  readonly resourceType: ResourceType;
  readonly resourceId: string;
  readonly resource?: QuickSightResource;
  readonly definition: { [key: string]: any };
  readonly schema?: ColumnSchema[];
  // keyed by DataSetIdentifier; an identifier whose schema is UNKNOWN is LEFT OUT, never []
  readonly datasetSchemas?: { [identifier: string]: ColumnSchema[] };
  // the known-identifier set CFQ-DATASET-004 judges against; when undefined the rule reads the keys of datasetSchemas
  readonly knownDatasetIdentifiers?: string[];
  readonly app?: QuickSightApp;
}
export interface IRule { readonly id: string; readonly severity: RuleSeverity; readonly summary: string; check(ctx: RuleContext): RuleFinding[] }
export interface RulePlugin { readonly rules: IRule[] }
export class RuleEngine {
  public static readonly ENGINE_RULE_ID: string = 'CFQ-ENGINE-000';
  public static standard(): RuleEngine { throw new Error('stub'); }
  public readonly rules: IRule[];
  public constructor(rules: IRule[]) { this.rules = rules; }
  public withPlugin(plugin: RulePlugin): RuleEngine { void plugin; throw new Error('stub'); }
  public run(ctx: RuleContext): RuleFinding[] { void ctx; throw new Error('stub'); }
  public runDefinition(resourceType: ResourceType, resourceId: string, definition: { [key: string]: any }, options?: RunDefinitionOptions): RuleFinding[] { void resourceType; void resourceId; void definition; void options; throw new Error('stub'); }
}

/* ---------------------------------------------------------------------------
 * Constructs and synthesis (src/constructs/)
 * ------------------------------------------------------------------------- */

export interface QuickSightAppProps {
  readonly outdir?: string;
  readonly awsAccountId?: string;
  readonly region?: string;
  readonly partition?: string;
  readonly consoleUrlPattern?: string;
  readonly rules?: RuleEngine;
}
export interface AppIdentity { readonly awsAccountId?: string; readonly region?: string; readonly partition: string }
export class QuickSightApp extends Construct {
  public static readonly DEFAULT_CONSOLE_URL_PATTERN: string = 'https://${region}.quicksight.${partition}.amazon.com/sn/dashboards/${id}';
  public readonly identity: AppIdentity;
  public readonly consoleUrlPattern: string;
  public readonly rules: RuleEngine;
  public readonly outdir: string;
  public constructor(props?: QuickSightAppProps) {
    super(undefined as any, 'App');
    this.identity = { partition: props?.partition ?? 'aws' };
    this.consoleUrlPattern = props?.consoleUrlPattern ?? QuickSightApp.DEFAULT_CONSOLE_URL_PATTERN;
    this.rules = props?.rules ?? RuleEngine.standard();
    this.outdir = props?.outdir ?? 'cfq.out';
  }
  public dashboardUrl(id: string): string { void id; throw new Error('stub'); }
  public resources(): QuickSightResource[] { throw new Error('stub'); }
  public synth(): CloudAssembly { throw new Error('stub'); }
}
export interface CloudAssembly { readonly directory: string; readonly manifest: Manifest; readonly warnings: RuleFinding[] }
export interface Manifest { readonly version: number; readonly identity?: AppIdentity; readonly resources: ManifestEntry[] }
export interface ManifestFiles { readonly cliInput: string; readonly template: string; readonly permissionsCliInput?: string }
// exactly one of the two is set; a named struct because jsii carries no inline object type in a map value
export interface ManifestDataSetBinding { readonly resourceId?: string; readonly dataSetArn?: string }
export interface ManifestEntry {
  readonly constructPath: string;
  readonly resourceType: ResourceType;
  readonly resourceId: string;
  readonly files: ManifestFiles;
  readonly dependsOn: string[];
  readonly findings: RuleFinding[];
  readonly datasets?: { [identifier: string]: ManifestDataSetBinding };
  readonly outputColumns?: ColumnSchema[];
}
export enum ResourceType { DATA_SOURCE = 'DataSource', DATA_SET = 'DataSet', ANALYSIS = 'Analysis', DASHBOARD = 'Dashboard', THEME = 'Theme', TOPIC = 'Topic', FOLDER = 'Folder', REFRESH_SCHEDULE = 'RefreshSchedule', TOPIC_V2 = 'TopicV2', SPACE = 'Space', FLOW = 'Flow' }
export enum CliOperation { CREATE = 'create', UPDATE = 'update' }
export interface CfnResource { readonly cfnType: string; readonly properties: { [key: string]: any } }
export interface QuickSightResourceProps { readonly resourceId: string; readonly permissions?: ResourcePermission[]; readonly tags?: { [key: string]: string } }
export abstract class QuickSightResource extends Construct {
  // The BRAND test: true for an object carrying the own property keyed by the shared registry symbol for
  // '@cfq/core.QuickSightResource' that the base constructor stamps, so two copies of the package agree.
  public static isQuickSightResource(x: any): boolean { void x; throw new Error('stub'); }
  public readonly resourceType: ResourceType;
  public readonly resourceId: string;
  public readonly arn: string;
  public readonly permissions: ResourcePermission[];
  public readonly tags: { [key: string]: string };
  protected constructor(scope: Construct, id: string, resourceType: ResourceType, props: QuickSightResourceProps) {
    super(scope, id);
    this.resourceType = resourceType;
    this.resourceId = props.resourceId;
    this.arn = '';
    this.permissions = props.permissions ?? [];
    this.tags = props.tags ?? {};
  }
  public toDefinition(): { [key: string]: any } { throw new Error('stub'); }
  public toCliInput(op: CliOperation): { [key: string]: any } { void op; throw new Error('stub'); }
  public toPermissionsCliInput(): { [key: string]: any } | undefined { throw new Error('stub'); }
  public toCloudFormation(): CfnResource { throw new Error('stub'); }
  // Every protected member of an exported class is declared here; any other helper is _-prefixed and @internal.
  // the resource's arn type segment (dashboard, dataset, analysis, datasource, theme, topic, folder)
  protected arnKind(): string { throw new Error('stub'); }
  // the body's id member for this type (DashboardId, DataSetId, ...), which the base writes resourceId into
  protected idFieldName(): string { throw new Error('stub'); }
  // the PRE-REQUEST body in the API spelling, the object toCliInput(op) is built from before the placeholder refusal
  protected requestBody(op: CliOperation): { [key: string]: any } { void op; throw new Error('stub'); }
  // the CloudFormation Properties object toCloudFormation() wraps
  protected cfnProperties(): { [key: string]: any } { throw new Error('stub'); }
  // the schema RuleContext.schema carries for this resource: a DataSet returns its schemaForRules(), every other class undefined
  protected ruleSchema(): ColumnSchema[] | undefined { throw new Error('stub'); }
  // Every resource this one depends on, each in the same QuickSightApp. The record IS this.referencedResources();
  // assertSameApp() runs at construction (as the LAST statement of every CONCRETE constructor, never in the base
  // constructor) and on EVERY read of dependencies(), unmemoized.
  public dependencies(): QuickSightResource[] { throw new Error('stub'); }
  // The ONE place a class lists its edges: a normal protected override, the base returning [] and every subclass that
  // adds an edge member returning the spread of super's list and its own. A null or undefined entry is skipped by
  // assertSameApp() and left out of dependencies().
  protected referencedResources(): QuickSightResource[] { throw new Error('stub'); }
  // Reads referencedResources(), skips every null or undefined entry, refuses the first remaining entry that fails
  // isQuickSightResource() with `<this path>: referencedResources() returned a value that is not a QuickSightResource`,
  // then throws `<this path>: depends on <that path>, which belongs to a different QuickSightApp` (a plain Error) for
  // the first entry whose construct tree root is not this resource's; idempotent. The base constructor never calls it.
  protected assertSameApp(): void { throw new Error('stub'); }
  public validate(): RuleFinding[] { throw new Error('stub'); }
  // the DataSetIdentifiers the resource binds to a DataSet of the app: [] on the base
  protected boundDatasetIdentifiers(): string[] { throw new Error('stub'); }
}
export enum ImportMode { SPICE = 'SPICE', DIRECT_QUERY = 'DIRECT_QUERY' }
export interface DataSourceProps extends QuickSightResourceProps { readonly name: string; readonly typeValue: string }
export class DataSource extends QuickSightResource {
  public constructor(scope: Construct, id: string, props: DataSourceProps) { super(scope, id, ResourceType.DATA_SOURCE, props); }
}
// The stub carries props.table?, props.dataPrep?, props.importMode and `name`; the camelCase raw DataSet members are
// left out.
export interface DataSetProps extends QuickSightResourceProps { readonly name: string; readonly table?: TableSchema; readonly dataPrep?: IDataPrep; readonly importMode: ImportMode }
export class DataSet extends QuickSightResource {
  public readonly physicalTableId: string;
  // the simulator's refusedAt from the DataSet's one memoized simulation; undefined means accepted (or dataPrep unset)
  public readonly dataPrepRefusal?: DataPrepRefusal;
  public constructor(scope: Construct, id: string, props: DataSetProps) { super(scope, id, ResourceType.DATA_SET, props); this.physicalTableId = ''; }
  public inputColumns(): InputColumn[] { throw new Error('stub'); }
  public outputColumns(): ColumnSchema[] { throw new Error('stub'); }
  // outputColumns() when the columns are readable, [] for a REFUSED chain, and undefined (never []) when they cannot be read
  public schemaForRules(): ColumnSchema[] | undefined { throw new Error('stub'); }
  // one entry per parent bound through ParentDataSet.dataSet in the v3 chain: identifier the source table id, dataSet the
  // parent construct, dataSetArn never set; mirrors DefinitionResource.declarations()
  public boundParents(): ResolvedDataSetDeclaration[] { throw new Error('stub'); }
}
// exactly one of dataSet and dataSetArn; identifier defaults to the DataSet construct's id and is required with dataSetArn
export interface DataSetDeclaration { readonly identifier?: string; readonly dataSet?: DataSet; readonly dataSetArn?: string }
// what declarations() returns: identifier REQUIRED
export interface ResolvedDataSetDeclaration { readonly identifier: string; readonly dataSet?: DataSet; readonly dataSetArn?: string }
export interface DefinitionResourceProps extends QuickSightResourceProps {
  readonly name: string;
  readonly dataSets?: DataSetDeclaration[];
  readonly theme?: Theme;
  readonly themeArn?: string;
  readonly placeholders?: { [name: string]: string };
  readonly validationStrategy?: ValidationStrategy;
  readonly folderArns?: string[];
}
export interface AnalysisProps extends DefinitionResourceProps { readonly definition: AnalysisDefinition }
export interface DashboardProps extends DefinitionResourceProps {
  readonly definition: DashboardVersionDefinition;
  readonly publishOptions?: DashboardPublishOptions;
  readonly linkSharingPermissions?: ResourcePermission[];
  readonly versionDescription?: string;
  readonly linkEntities?: string[];
}
// The base of Analysis and Dashboard. Abstract, so its constructor does not call assertSameApp(); the concrete
// constructors do. declarations is the PUBLIC struct array, the declarations the subclass gathered.
export abstract class DefinitionResource extends QuickSightResource {
  public static readonly BOUND_DATASET_REFUSED_RULE_ID: string = 'CFQ-DATASET-009';
  public static readonly SYNTH_RULE_ROWS: RuleDocRow[] = [];
  protected constructor(scope: Construct, id: string, resourceType: ResourceType, props: DefinitionResourceProps, declarations: DataSetDeclaration[]) {
    super(scope, id, resourceType, props);
    void declarations;
  }
  public declarations(): ResolvedDataSetDeclaration[] { throw new Error('stub'); }
  public datasets(): DataSet[] { throw new Error('stub'); }
  // the RuleContext.datasetSchemas map synth builds for this resource: an identifier whose schema is UNKNOWN is LEFT OUT, never []
  protected datasetSchemasForRules(): { [identifier: string]: ColumnSchema[] } { throw new Error('stub'); }
}
export class Analysis extends DefinitionResource {
  public constructor(scope: Construct, id: string, props: AnalysisProps) { super(scope, id, ResourceType.ANALYSIS, props, props.dataSets ?? []); }
}
export class Dashboard extends DefinitionResource {
  // the class's ONLY static
  public static readonly DEFAULT_PUBLISH_OPTIONS: DashboardPublishOptions = {};
  public constructor(scope: Construct, id: string, props: DashboardProps) { super(scope, id, ResourceType.DASHBOARD, props, props.dataSets ?? []); }
  public selfUrl(): string { throw new Error('stub'); }
}
export interface ThemeProps extends QuickSightResourceProps { readonly name: string; readonly baseThemeId?: string; readonly configuration?: ThemeConfiguration; readonly versionDescription?: string }
export class Theme extends QuickSightResource {
  public constructor(scope: Construct, id: string, props: ThemeProps) { super(scope, id, ResourceType.THEME, props); }
}
export interface TopicDataSet { readonly dataSet?: DataSet; readonly dataSetArn?: string; readonly metadata: DatasetMetadata }
export interface TopicProps extends QuickSightResourceProps {
  readonly name: string;
  readonly description?: string;
  readonly dataSets: TopicDataSet[];
  readonly userExperienceVersion?: string;
  readonly qBusinessInsightsEnabled?: boolean;
  readonly customInstructions?: string;
  readonly folderArns?: string[];
}
export class Topic extends QuickSightResource {
  // props.dataSets as given, public so synth's in-app-arn pass reads every TopicDataSet.dataSetArn
  public readonly dataSets: TopicDataSet[];
  public constructor(scope: Construct, id: string, props: TopicProps) { super(scope, id, ResourceType.TOPIC, props); this.dataSets = props.dataSets; }
}
export interface FolderProps extends QuickSightResourceProps { readonly name?: string; readonly folderType?: string; readonly sharingModel?: string; readonly parentFolder?: Folder; readonly parentFolderArn?: string }
export class Folder extends QuickSightResource {
  public constructor(scope: Construct, id: string, props: FolderProps) { super(scope, id, ResourceType.FOLDER, props); }
}
export interface RefreshScheduleProps extends QuickSightResourceProps {
  readonly dataSet?: DataSet;
  readonly dataSetId?: string;
  readonly refreshType: string;
  readonly interval: string;
  readonly timeOfTheDay?: string;
  readonly timezone?: string;
  readonly refreshOnDay?: RefreshOnDay;
  readonly startAfterDateTime?: string;
}
export class RefreshSchedule extends QuickSightResource {
  // props.dataSetId as given, set ONLY when the schedule was constructed with the bare id (undefined for one bound through dataSet:)
  public readonly dataSetId?: string;
  public constructor(scope: Construct, id: string, props: RefreshScheduleProps) { super(scope, id, ResourceType.REFRESH_SCHEDULE, props); this.dataSetId = props.dataSet === undefined ? props.dataSetId : undefined; }
}
// the generated DataSetRelation pair that TopicV2Props.dataSetRelations carries
export interface DataSetRelationEndpoint { readonly columnNames: string[]; readonly dataSetArn: string }
export interface DataSetRelation { readonly left: DataSetRelationEndpoint; readonly right: DataSetRelationEndpoint }
export interface TopicV2DataSet { readonly dataSet?: DataSet; readonly dataSetArn?: string; readonly dataSetName?: string }
export interface TopicV2Props extends QuickSightResourceProps {
  readonly name: string;
  readonly description?: string;
  readonly customInstructions?: string;
  readonly dataSets?: TopicV2DataSet[];
  readonly dataSetRelations?: DataSetRelation[];
  readonly folderArns?: string[];
}
export class TopicV2 extends QuickSightResource {
  public readonly name: string;
  // the checked entries as given, public so synth's in-app-arn pass reads every TopicV2DataSet.dataSetArn
  public readonly dataSets: TopicV2DataSet[];
  public constructor(scope: Construct, id: string, props: TopicV2Props) { super(scope, id, ResourceType.TOPIC_V2, props); this.name = props.name; this.dataSets = props.dataSets ?? []; }
}
// SpaceProps.resources takes one of a construct or an arn per entry; resourceType is a plain string checked against the generated SpaceResourceType values
export interface SpaceResourceBinding { readonly resourceType: string; readonly resource?: QuickSightResource; readonly resourceArn?: string }
export interface SpaceProps extends QuickSightResourceProps {
  readonly name: string;
  readonly description?: string;
  readonly resources?: SpaceResourceBinding[];
}
export class Space extends QuickSightResource {
  public readonly name: string;
  // the checked entries as given, a fresh copy on every read, public so synth's in-app-arn pass reads every resourceArn
  public readonly resources: SpaceResourceBinding[];
  public constructor(scope: Construct, id: string, props: SpaceProps) { super(scope, id, ResourceType.SPACE, props); this.name = props.name; this.resources = props.resources ?? []; }
}
// flowDefinition is the JSON document, `any` in the generated model; the service assigns a flow's id, so resourceId is only a name for the flow in the app
export interface FlowProps extends QuickSightResourceProps {
  readonly name: string;
  readonly description?: string;
  readonly flowDefinition: any;
}
export class Flow extends QuickSightResource {
  public readonly name: string;
  public constructor(scope: Construct, id: string, props: FlowProps) { super(scope, id, ResourceType.FLOW, props); this.name = props.name; }
}
// the parameter that names a QuickSight namespace is namespaceName (a parameter named namespace warns JSII5018 as a member would)
export class Permissions {
  public static user(userArn: string, actions: string[], namespaceName?: string): ResourcePermission { void userArn; void actions; void namespaceName; throw new Error('stub'); }
  public static group(groupArn: string, actions: string[], namespaceName?: string): ResourcePermission { void groupArn; void actions; void namespaceName; throw new Error('stub'); }
  public static namespacePrincipal(namespaceName: string, actions: string[]): ResourcePermission { void namespaceName; void actions; throw new Error('stub'); }
  public static principal(arn: string, actions: string[]): ResourcePermission { void arn; void actions; throw new Error('stub'); }
  public static merge(...sets: ResourcePermission[][]): ResourcePermission[] { void sets; throw new Error('stub'); }
  private constructor() {}
}
export class QuickSightActions {
  public static readonly DASHBOARD_OWNER: string[] = [];
  public static readonly DASHBOARD_VIEWER: string[] = [];
  private constructor() {}
}

/* ---------------------------------------------------------------------------
 * Ergonomic layer (src/builders/, src/visuals/, src/formula/)
 * ------------------------------------------------------------------------- */

export interface SheetContext { readonly sheetId: string; readonly containerWidthPx: number }
export interface IVisual { readonly visualId: string; readonly datasetId: string; toVisual(ctx: SheetContext): Visual }
// what placeOn recorded: the sheet id and the 0-based ordinal among same-key siblings
export interface VisualPlacement { readonly sheetId: string; readonly ordinal: number }
export interface QsVisualProps { readonly visualId?: string }
// visualId is the first 12 hex of sha256(sheetId + '/' + stableKey + '/' + ordinal); reading it before placement throws
// UnplacedVisualError; placeOn() with another sheet id or ordinal throws VisualPlacementError (both TypeScript-only).
export abstract class QsVisual implements IVisual {
  // the primitive placeOn hashes with, so an overriding stableKey is honored
  public static deriveIdForKey(sheetId: string, stableKey: string, ordinal: number): string { void sheetId; void stableKey; void ordinal; throw new Error('stub'); }
  // builds the key with the documented separators and delegates to deriveIdForKey
  public static deriveId(sheetId: string, kind: string, datasetId: string, fieldNames: string[], ordinal: number): string { void sheetId; void kind; void datasetId; void fieldNames; void ordinal; throw new Error('stub'); }
  public readonly datasetId: string;
  // the serialized stable key, readable at any time
  public readonly stableKey: string;
  // what placeOn recorded; undefined before placement
  public readonly placement?: VisualPlacement;
  protected constructor(props: QsVisualProps) { void props; this.datasetId = ''; this.stableKey = ''; }
  public get visualId(): string { throw new Error('stub'); }
  public toVisual(ctx: SheetContext): Visual { void ctx; throw new Error('stub'); }
  public placeOn(sheetId: string, ordinal?: number): void { void sheetId; void ordinal; throw new Error('stub'); }
  // the ONE implementation of the fail-closed sort and tooltip rule; title and hint are optional trailing parameters
  protected requireWellColumn(role: string, name: string, title?: string, hint?: string): void { void role; void name; void title; void hint; throw new Error('stub'); }
}
export interface QsKpiProps extends QsVisualProps { readonly title?: string }
export class QsKpi extends QsVisual { public constructor(props: QsKpiProps) { super(props); } }
export interface QsLineChartProps extends QsVisualProps { readonly title?: string }
export class QsLineChart extends QsVisual { public constructor(props: QsLineChartProps) { super(props); } }
export interface QsBarChartProps extends QsVisualProps { readonly title?: string }
export class QsBarChart extends QsVisual { public constructor(props: QsBarChartProps) { super(props); } }
export interface QsComboChartProps extends QsVisualProps { readonly title?: string }
export class QsComboChart extends QsVisual { public constructor(props: QsComboChartProps) { super(props); } }
export interface QsWaterfallProps extends QsVisualProps { readonly title?: string }
export class QsWaterfall extends QsVisual { public constructor(props: QsWaterfallProps) { super(props); } }
export interface QsTableProps extends QsVisualProps { readonly title?: string }
export class QsTable extends QsVisual { public constructor(props: QsTableProps) { super(props); } }
export interface QsPivotTableProps extends QsVisualProps { readonly title?: string }
export class QsPivotTable extends QsVisual { public constructor(props: QsPivotTableProps) { super(props); } }
export interface QsScatterPlotProps extends QsVisualProps { readonly title?: string }
export class QsScatterPlot extends QsVisual { public constructor(props: QsScatterPlotProps) { super(props); } }
export interface QsGaugeChartProps extends QsVisualProps { readonly title?: string }
export class QsGaugeChart extends QsVisual { public constructor(props: QsGaugeChartProps) { super(props); } }
// colorDataValues: the data values of the color scale steps, a DENSE array of numbers in the order the scale reads them
export interface QsHeatMapProps extends QsVisualProps { readonly title?: string; readonly colorDataValues?: number[] }
export class QsHeatMap extends QsVisual { public constructor(props: QsHeatMapProps) { super(props); } }
export interface QsTreeMapProps extends QsVisualProps { readonly title?: string }
export class QsTreeMap extends QsVisual { public constructor(props: QsTreeMapProps) { super(props); } }
export interface QsWordCloudProps extends QsVisualProps { readonly title?: string }
export class QsWordCloud extends QsVisual { public constructor(props: QsWordCloudProps) { super(props); } }
export interface QsInsightProps extends QsVisualProps { readonly title?: string }
export class QsInsight extends QsVisual { public constructor(props: QsInsightProps) { super(props); } }
export interface QsPageTitleProps extends QsVisualProps { readonly text: string }
export class QsPageTitle extends QsVisual { public constructor(props: QsPageTitleProps) { super(props); } }
export interface QsSectionHeaderProps extends QsVisualProps { readonly text: string }
export class QsSectionHeader extends QsVisual { public constructor(props: QsSectionHeaderProps) { super(props); } }
export interface QsSourceDataDateProps extends QsVisualProps { readonly title?: string }
export class QsSourceDataDate extends QsVisual { public constructor(props: QsSourceDataDateProps) { super(props); } }
export interface QsCustomContentProps extends QsVisualProps { readonly contentUrl: string }
export class QsCustomContent extends QsVisual { public constructor(props: QsCustomContentProps) { super(props); } }
// formulaName is REQUIRED: the name passed to FormulaFile.fileName (the slug source), which is also the stableKey;
// the five theme members are the ones WidgetTheme has, written as the widget URL's query parameters.
export interface QsFormulaTableProps extends QsVisualProps {
  readonly formulaName: string;
  readonly bg?: string;
  readonly fg?: string;
  readonly accent?: string;
  readonly accentFg?: string;
  readonly size?: string;
}
export class QsFormulaTable extends QsCustomContent {
  public static readonly KATEX_WIDGET_URL_PLACEHOLDER: string = '${katex_widget_url}';
  public constructor(props: QsFormulaTableProps) { super({ visualId: props.visualId, contentUrl: '' }); }
}
export interface QsRawVisualProps extends QsVisualProps { readonly visual: Visual }
export class QsRawVisual extends QsVisual { public constructor(props: QsRawVisualProps) { super(props); } }

// ColumnType, DataRole and FormatHint are FieldAgg member types whose members are not listed; the stub declares
// one member each so the struct compiles.
export enum ColumnType { STRING = 'STRING' }
export enum DataRole { DIMENSION = 'DIMENSION' }
export enum FormatHint { NONE = 'NONE' }
// a struct, not a class: a field with its aggregation, produced by FieldRef.sum()/avg()/dim()/...
export interface FieldAgg {
  readonly column: string;
  readonly agg: string;
  readonly colType: ColumnType;
  readonly dataRole: DataRole;
  readonly datasetSource: string;
  readonly fmt?: NumberFormatConfiguration;
  readonly categorical?: boolean;
  readonly label?: string;
  readonly fieldId?: string;
  readonly formatHint?: FormatHint;
  readonly granularity?: string;
}
export class FieldRef {
  public constructor(name: string, qsType: QsType) { void name; void qsType; }
  public agg(aggregation: string): FieldAgg { void aggregation; throw new Error('stub'); }
}
export class ParameterRef {
  public constructor(name: string) { void name; }
}
export class Formats {
  public static readonly CURRENCY_USD: NumberFormatConfiguration = {};
  public static readonly PERCENTAGE: NumberFormatConfiguration = {};
  public static readonly INTEGER: NumberFormatConfiguration = {};
  public static readonly DECIMAL_2: NumberFormatConfiguration = {};
  public static readonly MULTIPLIER: NumberFormatConfiguration = {};
  private constructor() {}
}
export class DateFormat {
  public constructor(pattern: string) { void pattern; }
}
export class ConditionalFormat {
  public constructor(field: FieldRef) { void field; }
}
export interface ThemeColorsProps { readonly positive: string; readonly negative: string; readonly warning: string; readonly neutral: string }
export class ThemeColors {
  public static readonly DEFAULT: ThemeColors = new ThemeColors({ positive: '', negative: '', warning: '', neutral: '' });
  public constructor(props: ThemeColorsProps) { void props; }
}
export class Col {
  public constructor(span: number) { void span; }
}
export class LayoutRef {
  public constructor(visual: IVisual, col: Col) { void visual; void col; }
}
export class QsGridLayout {
  public constructor(columns: number) { void columns; }
  public place(visual: IVisual, col: Col): LayoutRef { void visual; void col; throw new Error('stub'); }
}
export class QsSheet {
  public constructor(sheetId: string, name: string) { void sheetId; void name; }
  public toSheetDefinition(): SheetDefinition { throw new Error('stub'); }
}
// every QsKpiProps member spelled out with datasetId optional; an explicit struct because jsii cannot express Omit<>
export interface KpiRowItem { readonly title?: string; readonly datasetId?: string }
export class SheetBuilder {
  public constructor(sheetId: string) { void sheetId; }
  public kpiRow(items: KpiRowItem[], rowSpan?: number): SheetBuilder { void items; void rowSpan; throw new Error('stub'); }
  public toSheet(): QsSheet { throw new Error('stub'); }
}
// hand-written; the generated structs of the same names are generated.ParameterControl and generated.SheetControlLayout
export class ParameterControl {
  public constructor(controlId: string) { void controlId; }
}
export class SheetControlLayout {
  public constructor(controls: ParameterControl[]) { void controls; }
}
export interface DatasetSpec { readonly identifier: string; readonly columns: ColumnSchema[] }
export class DatasetDefinition {
  public constructor(identifier: string) { void identifier; }
  public field(name: string): FieldRef { void name; throw new Error('stub'); }
  public columnSchemas(): ColumnSchema[] { throw new Error('stub'); }
  public columnsFromSchema(table: TableSchema): DatasetDefinition { void table; throw new Error('stub'); }
  // a DEEP copy of every member; buildDashboard and toDashboards build against clones
  public clone(): DatasetDefinition { throw new Error('stub'); }
  public toSpec(): DatasetSpec { throw new Error('stub'); }
}
// SheetSpec, ParameterSpec and CalculatedFieldDef list no members; one each here.
export interface SheetSpec { readonly sheetId: string }
export interface ParameterSpec { readonly name: string }
export interface CalculatedFieldDef { readonly name: string; readonly expression: string }
export interface DashboardSpec {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly datasets: string[];
  readonly sheets: SheetSpec[];
  readonly parameters: ParameterSpec[];
  readonly calculatedFields: CalculatedFieldDef[];
}
export class DashboardDefinitionBuilder {
  public constructor(name: string) { void name; }
  public addSheet(sheet: QsSheet): DashboardDefinitionBuilder { void sheet; throw new Error('stub'); }
  public toDefinition(): DashboardSpec { throw new Error('stub'); }
}
export interface ISheetGenerator { generate(datasets: DatasetMap): QsSheet[] }
export class DatasetMap {
  public constructor(datasets: DatasetDefinition[]) { void datasets; }
  public get(identifier: string): DatasetDefinition { void identifier; throw new Error('stub'); }
}
export class ParamBuilder {
  public constructor(name: string, qsType: QsType) { void name; void qsType; }
  public declaration(defaultValue?: string): ParameterDeclaration { void defaultValue; throw new Error('stub'); }
  public standaloneControl(controlId: string): ParameterControl { void controlId; throw new Error('stub'); }
}
export interface FilterSpec { readonly filterId: string; readonly column: FieldRef }
export class FilterBuilder {
  public static category(spec: FilterSpec, values: string[]): { [key: string]: any } { void spec; void values; throw new Error('stub'); }
  public static numericRange(spec: FilterSpec, min?: number, max?: number): { [key: string]: any } { void spec; void min; void max; throw new Error('stub'); }
  private constructor() {}
}
// columnNames: per dataset identifier, raw column name to display label. outputColumns is REQUIRED, never optional: per dataset
// identifier, the raw names the dataset outputs, read by the KPI alias's shadow check, which FAILS CLOSED per dataset
// (an identifier with an entry in columnNames and none in outputColumns is a thrown error).
export class LabelInjector {
  public constructor(columnNames: { [datasetId: string]: { [column: string]: string } }, outputColumns: { [datasetId: string]: string[] }) { void columnNames; void outputColumns; }
  public inject(definition: DashboardVersionDefinition): DashboardVersionDefinition { void definition; throw new Error('stub'); }
}
export interface OverviewSheetProps { readonly heading: string }
export class OverviewSheet {
  public static readonly LOGO_URL_PLACEHOLDER: string = '${logo_html_url}';
  // the generated sheet's explicit sheetId
  public static readonly SHEET_ID: string = 'sheet-overview-generated';
  public constructor(props: OverviewSheetProps) { void props; }
  public toSheet(): QsSheet { throw new Error('stub'); }
}
export enum FormulaLayer { SOURCE = 'source', DATAPREP = 'dataprep', SPICE = 'spice' }
export interface FormulaStep { readonly layer: FormulaLayer; readonly text: string }
// FormulaDataset, FormulaDashboard, FormulaTopic and Cadence list no members beyond the ones declared.
export interface FormulaDataset { readonly name: string; readonly steps: FormulaStep[] }
export interface FormulaDashboard { readonly name: string }
export interface FormulaTopic { readonly name: string }
export interface Cadence { readonly name: string; readonly schedule: string; readonly cron?: string; readonly source?: string; readonly dateCol?: string }
export interface FormulaCadence { readonly n: string; readonly s: string; readonly cron?: string; readonly source?: string; readonly dateCol?: string }
export interface FormulaPayloadBody {
  readonly d: FormulaDataset[];
  readonly dashboards: FormulaDashboard[];
  readonly topics: FormulaTopic[];
  readonly cadences: FormulaCadence[];
}
export class FormulaPayload {
  public static toBody(datasets: DatasetSpec[], dashboard: DashboardSpec, cadences?: Cadence[], sourceLabels?: { [name: string]: string }): FormulaPayloadBody { void datasets; void dashboard; void cadences; void sourceLabels; throw new Error('stub'); }
  // FormulaFile.fileName(dashboardName, body); the one implementation
  public static fileName(dashboardName: string, body: FormulaPayloadBody): string { void dashboardName; void body; throw new Error('stub'); }
  // the bytes of the formula file, FormulaFile.serialize(body); a typed delegate, no second serializer
  public static compactJson(body: FormulaPayloadBody): string { void body; throw new Error('stub'); }
  private constructor() {}
}
export class FormulaFile {
  public static readonly PATTERN: string = '^[a-z0-9-]+-[0-9a-f]{12}\\.json$';
  public static slug(name: string): string { void name; throw new Error('stub'); }
  public static serialize(body: { [key: string]: any }): string { void body; throw new Error('stub'); }
  public static fileName(name: string, body: { [key: string]: any }): string { void name; void body; throw new Error('stub'); }
  private constructor() {}
}
export interface FamilyDashboardOptions { readonly themeArn?: string }
export interface FamilyDashboardOutput { readonly name: string; readonly definition: DashboardVersionDefinition; readonly formulaPayload: FormulaPayloadBody; readonly formulaFileName: string; readonly sheets: QsSheet[] }
export class DashboardFamilyBuilder {
  public constructor(datasets: DatasetMap) { void datasets; }
  // throws DuplicateSheetError (TypeScript-only) when two sheets of the dashboard carry one sheetId or one sheet key
  public buildDashboard(name: string, options?: FamilyDashboardOptions): FamilyDashboardOutput { void name; void options; throw new Error('stub'); }
  public toDashboards(options?: FamilyDashboardOptions): FamilyDashboardOutput[] { void options; throw new Error('stub'); }
}
