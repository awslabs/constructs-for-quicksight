// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { RuleFinding } from './types';

/**
 * The TypeScript-only error classes of @cfq/core.
 *
 * This file is not exported from `src/index.ts` except for `DataPrepStepError`, so nothing else in it reaches the
 * `.jsii` assembly: jsii refuses a public class that extends the built-in `Error` (JSII3001, JSII9002), and an exported
 * class may not have an unexported base (JSII9002). `DataPrepStepError` is the one exception and is written to pass
 * both: it declares no base class, takes `Error.prototype` as its prototype after the class body (so `instanceof Error`,
 * `Error.prototype.toString` and a stack all work at run time), and its constructor puts `kind` last (JSII3009).
 * TypeScript consumers import from the secondary entry point `@cfq/core/errors` (the `exports`
 * map in package.json, plus the root `errors.js` shim for `moduleResolution: node`). Every other
 * language receives a thrown error as its jsii runtime error carrying `message`, so a
 * cross-language caller matches the detail text or uses the structured no-throw path each
 * error documents; the fields below are TypeScript-only. `DataPrepStepError` is no exception to the runtime-error
 * rule: its type is present in every binding, but a thrown one still arrives as the runtime error carrying the
 * message (measured in Python, where the exported class does not derive from `Exception`), so it is not catchable by type
 * outside TypeScript.
 *
 * Each subclass passes its own class name as the literal first argument of `super(...)` and never
 * assigns `this.name` itself; this constructor is the one place `name` is ever assigned. `message` is
 * the detail alone (`3 finding(s)` plus one line per finding, `<path> -> <path>`, `Function '<name>'
 * is not supported`), so Node's `Error.prototype.toString` prints `<ClassName>: <detail>` once.
 *
 * The third parameter is the shape of ES2022's `ErrorOptions`, `{ cause?: unknown }`, spelled inline
 * so `src/` does not depend on which lib a compile runs under (measured 2026-10-23: jsii 5.9
 * requires an ES2022 tsconfig under strict validation, so the compile itself runs on ES2022).
 * `cause` is set the way ES2022's `Error` constructor sets it: an own, writable, configurable,
 * NON-ENUMERABLE property present only when `options` carries the key, which is also how
 * `DataPrepStepError.fromParent` sets it. A subclass that carries a `cause` calls
 * `super('<ClassName>', detail, { cause })`, and no subclass reaches for `Error` itself. The
 * parameter is optional and absent for every class that has no cause (the base class is spelled
 * this way; the `ErrorOptions` / `super(detail, options)` form needs an ES2022 lib, and the
 * inline form keeps working under either lib).
 *
 * A subclass must never declare `cause` or `name` as a class field. Under target ES2022 TypeScript
 * emits class fields with define semantics (`useDefineForClassFields` defaults to true), so a field
 * declaration would redefine the property after `super()` returns and overwrite what the
 * `Object.defineProperty` above set.
 *
 * The cli's one exit-code base is CliExitError in packages/cli/src/errors.ts
 * and its library error classes extend Error directly; both are outside this rule, as is
 * `@cfq/widgets`' ContentUrlTooLongError, which extends Error directly.
 */
export abstract class CfqError extends Error {
  protected constructor(name: string, detail: string, options?: { readonly cause?: unknown }) {
    super(detail);
    this.name = name;
    if (options !== undefined && 'cause' in options) {
      Object.defineProperty(this, 'cause', {
        value: options.cause,
        writable: true,
        configurable: true,
        enumerable: false,
      });
    }
  }
}

const VALIDATION_ERROR = Symbol.for('@cfq/core.ValidationError');

/**
 * Thrown by synth when any finding has severity error. The message is `<n> finding(s)` plus one line per finding,
 * `<ruleId> <severity> <path>: <message>`. `isValidationError` is a TypeScript helper for the case where two copies of
 * `@cfq/core` are loaded and `instanceof` fails, not a cross-language test; the structured no-throw path is
 * `QuickSightResource.validate()` and `RuleEngine.run`.
 */
export class ValidationError extends CfqError {
  /** True for a ValidationError of any loaded copy of this package: the brand is a `Symbol.for` key. */
  public static isValidationError(e: unknown): boolean {
    return e !== null && typeof e === 'object' && VALIDATION_ERROR in e;
  }

  public readonly findings: RuleFinding[];

  public constructor(findings: RuleFinding[]) {
    super(
      'ValidationError',
      `${findings.length} finding(s)\n` +
        findings.map((f) => `${f.ruleId} ${f.severity} ${f.path}: ${f.message}`).join('\n'),
    );
    this.findings = findings;
    Object.defineProperty(this, VALIDATION_ERROR, { value: true });
  }
}

const DATAPREP_STEP_ERROR = Symbol.for('@cfq/core.DataPrepStepError');

/** A writable view of readonly members, for the one factory that fills a fresh copy's parent fields. Module-private. */
type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/**
 * A refused DataPrep chain, thrown where a caller asked a construct for the output of a chain the simulator refused. The
 * message is `step <stepIndex>[ (<kind>)]: <ruleId> at dataprep/<stepId>: <causeMessage>`; the parenthesis is absent when the
 * refusal has no step kind, and `causeMessage` is the step's message without its leading rule id.
 *
 * `fromParent` is the one place the parent prefix is rendered and the one place `parentSourceTableId`, `parentConstructPath`
 * and `cause` are set. When the v3 builder binds a parent DataSet whose chain was refused, it rethrows the parent's error
 * through `fromParent`, so a chain that binds two parents names which one refused and a caller reads the two fields or `cause`
 * instead of parsing the prefix out of the message.
 */
export class DataPrepStepError {
  /** True for a DataPrepStepError of any loaded copy of this package: the brand is a `Symbol.for` key. */
  public static isDataPrepStepError(e: unknown): boolean {
    return e !== null && typeof e === 'object' && DATAPREP_STEP_ERROR in e;
  }

  /**
   * A new error for a refused parent: the five fields of `err` unchanged, the message prefixed
   * `parent <sourceTableId> (<constructPath>): ` ahead of the text `err` rendered, the two parent fields set, and `err`
   * itself as a non-enumerable `cause`. It never changes `err`, which cannot be its own cause.
   */
  public static fromParent(
    err: DataPrepStepError,
    sourceTableId: string,
    constructPath: string,
  ): DataPrepStepError {
    const copy = new DataPrepStepError(
      err.stepIndex,
      err.stepId,
      err.ruleId,
      err.causeMessage,
      err.kind,
    );
    // The constructor keeps five parameters, so the two parent fields are written once, here, through a writable view of the
    // fresh copy. `message` is an Error's own writable member.
    const writable = copy as Mutable<
      Pick<DataPrepStepError, 'message' | 'parentSourceTableId' | 'parentConstructPath'>
    >;
    writable.message = `parent ${sourceTableId} (${constructPath}): ${err.message}`;
    writable.parentSourceTableId = sourceTableId;
    writable.parentConstructPath = constructPath;
    Object.defineProperty(copy, 'cause', {
      value: err,
      enumerable: false,
      writable: true,
      configurable: true,
    });
    return copy;
  }

  /** The Error members, declared so jsii and TypeScript see them; the constructor defines them as an Error's own non-enumerable ones. */
  declare public readonly name: string;
  declare public readonly message: string;
  public readonly stepIndex: number;
  public readonly kind?: string;
  public readonly stepId: string;
  public readonly ruleId: string;
  public readonly causeMessage: string;
  /** The source table id of the refused bound parent; set by `fromParent` alone. */
  public readonly parentSourceTableId?: string;
  /** The refused bound parent DataSet's construct path; set by `fromParent` alone. */
  public readonly parentConstructPath?: string;

  /**
   * `kind` comes last because jsii refuses an optional parameter ahead of a required one; pass it as `undefined` (or leave it
   * out) for a refusal with no step kind.
   */
  public constructor(
    stepIndex: number,
    stepId: string,
    ruleId: string,
    causeMessage: string,
    kind?: string,
  ) {
    const message = `step ${stepIndex}${kind !== undefined ? ` (${kind})` : ''}: ${ruleId} at dataprep/${stepId}: ${causeMessage}`;
    // The own, writable, configurable, non-enumerable members an Error gets from `super(message)` and CfqError's `name`.
    const members: Array<[PropertyKey, string]> = [
      ['name', 'DataPrepStepError'],
      ['message', message],
    ];
    for (const [key, value] of members) {
      Object.defineProperty(this, key, {
        value,
        writable: true,
        configurable: true,
        enumerable: false,
      });
    }
    const capture = (Error as { captureStackTrace?: (target: object, from?: unknown) => void })
      .captureStackTrace;
    if (typeof capture === 'function') {
      capture(this, DataPrepStepError);
    } else {
      Object.defineProperty(this, 'stack', { value: message, writable: true, configurable: true });
    }
    this.stepIndex = stepIndex;
    this.kind = kind;
    this.stepId = stepId;
    this.ruleId = ruleId;
    this.causeMessage = causeMessage;
    Object.defineProperty(this, DATAPREP_STEP_ERROR, { value: true });
  }
}

// A class that declares no base is the only shape jsii carries for an error type; this makes it an Error at run time.
Object.setPrototypeOf(DataPrepStepError.prototype, Error.prototype);

const DATASET_PROPS_ERROR = Symbol.for('@cfq/core.DataSetPropsError');

/**
 * The two DataSet props shapes the synthesizer could never judge, refused at construction, each with its one text:
 * `dataPrep` with no `table` where the chain holds a physical source (`<constructPath>: dataPrep requires table`; the chain
 * would never be simulated and would read as accepted), and any of the seven physical-table props (`table`, `physicalTable`,
 * `sqlQuery`, `schemaName`, `catalog`, `dataSource`, `dataSourceArn`) given where the v3 chain's SourceTableMap holds only
 * parent sources (`<constructPath>: a parent-only dataPrep takes no <prop>`, `<prop>` the first of the seven that is set, in
 * that order): a parent-only chain has no physical source for a schema, a query or a data source to bind to, so any of them
 * would be judged by nothing. `constructPath` is a field too, so no consumer parses the message.
 */
export class DataSetPropsError extends CfqError {
  /** True for a DataSetPropsError of any loaded copy of this package: the brand is a `Symbol.for` key. */
  public static isDataSetPropsError(e: unknown): boolean {
    return e !== null && typeof e === 'object' && DATASET_PROPS_ERROR in e;
  }

  public readonly constructPath: string;

  public constructor(constructPath: string, detail: string) {
    super('DataSetPropsError', detail);
    this.constructPath = constructPath;
    Object.defineProperty(this, DATASET_PROPS_ERROR, { value: true });
  }
}

const DUPLICATE_DATASET_IDENTIFIER_ERROR = Symbol.for('@cfq/core.DuplicateDatasetIdentifierError');
const INVALID_DATASET_IDENTIFIER_ERROR = Symbol.for('@cfq/core.InvalidDatasetIdentifierError');
const IN_APP_DATASET_ARN_ERROR = Symbol.for('@cfq/core.InAppDataSetArnError');

/** Two declarations of one Dashboard or Analysis carry the same identifier; thrown at construction. */
export class DuplicateDatasetIdentifierError extends CfqError {
  /** True for a DuplicateDatasetIdentifierError of any loaded copy of this package: the brand is a `Symbol.for` key. */
  public static isDuplicateDatasetIdentifierError(e: unknown): boolean {
    return e !== null && typeof e === 'object' && DUPLICATE_DATASET_IDENTIFIER_ERROR in e;
  }

  public readonly identifier: string;

  public constructor(identifier: string, detail: string) {
    super('DuplicateDatasetIdentifierError', detail);
    this.identifier = identifier;
    Object.defineProperty(this, DUPLICATE_DATASET_IDENTIFIER_ERROR, { value: true });
  }
}

/**
 * A declaration identifier outside `^[A-Za-z0-9._-]{1,128}$`; thrown at construction by the enclosing Dashboard or Analysis.
 * The DataPrep v3 builder throws the same class for a source table id outside the set, the message naming the source table id,
 * so the `${cfq:dataset:<sourceTableId>}` placeholder a DataSet reads is always parseable.
 */
export class InvalidDatasetIdentifierError extends CfqError {
  /** True for an InvalidDatasetIdentifierError of any loaded copy of this package: the brand is a `Symbol.for` key. */
  public static isInvalidDatasetIdentifierError(e: unknown): boolean {
    return e !== null && typeof e === 'object' && INVALID_DATASET_IDENTIFIER_ERROR in e;
  }

  public readonly identifier: string;

  public constructor(identifier: string, detail: string) {
    super('InvalidDatasetIdentifierError', detail);
    this.identifier = identifier;
    Object.defineProperty(this, INVALID_DATASET_IDENTIFIER_ERROR, { value: true });
  }
}

/**
 * A dataSetArn (or a bare dataSetId) that names a DataSet of the same app, by the trailing `dataset/<id>` and, under a complete
 * identity, the arn's account and region. The message is `<constructPath> <member>: <remedy>`: the construct path of the
 * resource that carries the arn or id, the member path that carries it (`dataSets[<identifier>].dataSetArn` on a Dashboard or
 * Analysis for a props entry and `definition.DataSetIdentifierDeclarations[<identifier>].DataSetArn` for a declaration the
 * definition carries, so the path names where the arn is written; `dataSets[<i>].dataSetArn` on a Topic; `dataSetId` on a
 * RefreshSchedule; `SourceTableMap[<sourceTableId>].DataSet.DataSetArn` or `LogicalTableMap[<key>].Source.DataSetArn` on a
 * DataSet), then the remedy, `use \`dataSet:\` for an in-app DataSet` everywhere but the raw v2
 * `LogicalTableMap[<key>].Source.DataSetArn`, whose caller passes `bind the parent through a v3 ParentDataSet with dataSet:` (a
 * v2 Source has no binding member). `identifier` is the declaration identifier on a Dashboard or Analysis and the member path on
 * every other resource; `constructPath` is a field too, so no consumer parses the message. A Space's
 * `resources[<i>].resourceArn` is the one member that may name another kind of resource: an arn that names a Dashboard or a Topic
 * of the same app, or a path below a DataSet, Dashboard or Topic (a dashboard's version arn), is refused as an arn that names a
 * DataSet is, with the remedy `use \`resource:\` for an in-app <kind>` (`DataSet`, `Dashboard` or `Topic`), and `resourceId` is
 * that resource's id. The Space's constructor refuses it when the resource is already in the app, and `synth()` when it is built
 * later.
 */
export class InAppDataSetArnError extends CfqError {
  public static readonly DEFAULT_REMEDY: string = 'use `dataSet:` for an in-app DataSet';
  public static readonly V2_SOURCE_REMEDY: string =
    'bind the parent through a v3 ParentDataSet with dataSet:';

  /** True for an InAppDataSetArnError of any loaded copy of this package: the brand is a `Symbol.for` key. */
  public static isInAppDataSetArnError(e: unknown): boolean {
    return e !== null && typeof e === 'object' && IN_APP_DATASET_ARN_ERROR in e;
  }

  public readonly identifier: string;
  public readonly resourceId: string;
  public readonly constructPath: string;

  public constructor(
    identifier: string,
    resourceId: string,
    constructPath: string,
    member: string,
    remedy: string = InAppDataSetArnError.DEFAULT_REMEDY,
  ) {
    super('InAppDataSetArnError', `${constructPath} ${member}: ${remedy}`);
    this.identifier = identifier;
    this.resourceId = resourceId;
    this.constructPath = constructPath;
    Object.defineProperty(this, IN_APP_DATASET_ARN_ERROR, { value: true });
  }
}

const DEPENDENCY_CYCLE_ERROR = Symbol.for('@cfq/core.DependencyCycleError');
const CASE_FOLD_COLLISION_ERROR = Symbol.for('@cfq/core.CaseFoldCollisionError');

/** Thrown by synth on a reference cycle. The message is the cycle alone, `A -> B -> A`. */
export class DependencyCycleError extends CfqError {
  /** True for a DependencyCycleError of any loaded copy of this package: the brand is a `Symbol.for` key. */
  public static isDependencyCycleError(e: unknown): boolean {
    return e !== null && typeof e === 'object' && DEPENDENCY_CYCLE_ERROR in e;
  }

  /** Construct paths, the first node repeated at the end. */
  public readonly cycle: string[];

  public constructor(cycle: string[]) {
    super('DependencyCycleError', cycle.join(' -> '));
    this.cycle = cycle;
    Object.defineProperty(this, DEPENDENCY_CYCLE_ERROR, { value: true });
  }
}

/**
 * Thrown by synth, before any file is written, when two construct paths would write one file name: their file stems are equal
 * after ASCII lowercasing (one file on a case-insensitive file system), or one path's stem plus a suffix spells the other's
 * (`Warehouse` with permissions and `Warehouse.permissions` both write `Warehouse.permissions.cli-input.json`). The message is
 * the colliding construct paths joined with `, `, and, when the collision was found on a final file name, ` (both would write
 * the file <name>)`.
 */
export class CaseFoldCollisionError extends CfqError {
  /** True for a CaseFoldCollisionError of any loaded copy of this package: the brand is a `Symbol.for` key. */
  public static isCaseFoldCollisionError(e: unknown): boolean {
    return e !== null && typeof e === 'object' && CASE_FOLD_COLLISION_ERROR in e;
  }

  /** The colliding construct paths in manifest order: dependencies first, ties by construct path. The first colliding pair. */
  public readonly paths: string[];

  public constructor(paths: string[], fileName?: string) {
    super(
      'CaseFoldCollisionError',
      fileName === undefined
        ? paths.join(', ')
        : `${paths.join(', ')} (both would write the file ${fileName})`,
    );
    this.paths = paths;
    Object.defineProperty(this, CASE_FOLD_COLLISION_ERROR, { value: true });
  }
}

const EXPRESSION_ERROR = Symbol.for('@cfq/core.ExpressionError');
const UNKNOWN_FUNCTION_ERROR = Symbol.for('@cfq/core.UnknownFunctionError');

/**
 * A refusal while building, rendering, parsing, typing or validating an expression. `path` is a dotted locator into the
 * tree (`$.args[1]`: `.name` for a member, `[n]` for an index). Thrown directly (an empty name, a bad literal, a wrong argument count) and extended: a subclass hands
 * its own class name through the third parameter, which defaults to this class's, so the base always receives the literal
 * class name and no class here assigns `this.name`.
 */
export class ExpressionError extends CfqError {
  /** True for an ExpressionError, or any subclass of it, of any loaded copy of this package: the brand is a `Symbol.for` key. */
  public static isExpressionError(e: unknown): boolean {
    return e !== null && typeof e === 'object' && EXPRESSION_ERROR in e;
  }

  public readonly path: string;

  public constructor(message: string, path: string = '$', name: string = 'ExpressionError') {
    super(name, message);
    this.path = path;
    Object.defineProperty(this, EXPRESSION_ERROR, { value: true });
  }
}

/** FunctionCatalog.spec's refusal of a name the catalog lacks, and Call's of a spec it does not hold. The message is `Function '<name>' is not supported`. */
export class UnknownFunctionError extends ExpressionError {
  /** True for an UnknownFunctionError of any loaded copy of this package: the brand is a `Symbol.for` key. */
  public static isUnknownFunctionError(e: unknown): boolean {
    return e !== null && typeof e === 'object' && UNKNOWN_FUNCTION_ERROR in e;
  }

  public constructor(message: string, path: string = '$') {
    super(message, path, 'UnknownFunctionError');
    Object.defineProperty(this, UNKNOWN_FUNCTION_ERROR, { value: true });
  }
}

const PARSE_ERROR = Symbol.for('@cfq/core.ParseError');

/**
 * A syntax refusal of expression text. `position` indexes the caller's text: the character the check blames, or the first it
 * could blame for a check over the whole text. Thrown by `Expressions.parse`; `Expressions.parseWithDiagnostics` returns the same
 * facts as `ParseDiagnostic` structs instead.
 */
export class ParseError extends ExpressionError {
  /** True for a ParseError of any loaded copy of this package: the brand is a `Symbol.for` key. */
  public static isParseError(e: unknown): boolean {
    return e !== null && typeof e === 'object' && PARSE_ERROR in e;
  }

  public readonly position: number;

  public constructor(message: string, position: number, path: string = '$') {
    super(message, path, 'ParseError');
    this.position = position;
    Object.defineProperty(this, PARSE_ERROR, { value: true });
  }
}

const EXPRESSION_TYPE_ERROR = Symbol.for('@cfq/core.ExpressionTypeError');

/**
 * A type refusal: the expression does not type, or does not match the type declared for it. `path` (from ExpressionError)
 * names the node that was refused. A parse failure keeps ParseError and an unknown function UnknownFunctionError; only this
 * class is a type refusal.
 */
export class ExpressionTypeError extends ExpressionError {
  /** True for an ExpressionTypeError of any loaded copy of this package: the brand is a `Symbol.for` key. */
  public static isExpressionTypeError(e: unknown): boolean {
    return e !== null && typeof e === 'object' && EXPRESSION_TYPE_ERROR in e;
  }

  public constructor(message: string, path: string = '$') {
    super(message, path, 'ExpressionTypeError');
    Object.defineProperty(this, EXPRESSION_TYPE_ERROR, { value: true });
  }
}

const DUPLICATE_VISUAL_ID_ERROR = Symbol.for('@cfq/core.DuplicateVisualIdError');

/**
 * An explicit visual id repeats an id already placed on the sheet. Thrown by a sheet's constructor and by the sheet builder,
 * never by `QsVisual.placeOn`.
 */
export class DuplicateVisualIdError extends CfqError {
  /** True for a DuplicateVisualIdError of any loaded copy of this package: the brand is a `Symbol.for` key. */
  public static isDuplicateVisualIdError(e: unknown): boolean {
    return e !== null && typeof e === 'object' && DUPLICATE_VISUAL_ID_ERROR in e;
  }

  public readonly sheetId: string;
  public readonly visualId: string;

  public constructor(sheetId: string, visualId: string, detail: string) {
    super('DuplicateVisualIdError', detail);
    this.sheetId = sheetId;
    this.visualId = visualId;
    Object.defineProperty(this, DUPLICATE_VISUAL_ID_ERROR, { value: true });
  }
}

const UNPLACED_VISUAL_ERROR = Symbol.for('@cfq/core.UnplacedVisualError');

/** A derived visual id was read before the visual was placed on a sheet. */
export class UnplacedVisualError extends CfqError {
  /** True for an UnplacedVisualError of any loaded copy of this package: the brand is a `Symbol.for` key. */
  public static isUnplacedVisualError(e: unknown): boolean {
    return e !== null && typeof e === 'object' && UNPLACED_VISUAL_ERROR in e;
  }

  public constructor(detail: string) {
    super('UnplacedVisualError', detail);
    Object.defineProperty(this, UNPLACED_VISUAL_ERROR, { value: true });
  }
}

const VISUAL_PLACEMENT_ERROR = Symbol.for('@cfq/core.VisualPlacementError');

/**
 * A visual's placement does not fit: `placeOn` was called again with another sheet id or ordinal, or a sheet was given a
 * hand-placed visual whose recorded sheet id or ordinal is not the one the sheet would assign. `sheetId` and `ordinal` are
 * what the refusing side saw.
 */
export class VisualPlacementError extends CfqError {
  /** True for a VisualPlacementError of any loaded copy of this package: the brand is a `Symbol.for` key. */
  public static isVisualPlacementError(e: unknown): boolean {
    return e !== null && typeof e === 'object' && VISUAL_PLACEMENT_ERROR in e;
  }

  public readonly sheetId: string;
  public readonly ordinal: number;

  public constructor(sheetId: string, ordinal: number, detail: string) {
    super('VisualPlacementError', detail);
    this.sheetId = sheetId;
    this.ordinal = ordinal;
    Object.defineProperty(this, VISUAL_PLACEMENT_ERROR, { value: true });
  }
}

const DUPLICATE_SHEET_ERROR = Symbol.for('@cfq/core.DuplicateSheetError');

/**
 * Two sheets of one dashboard carry one sheet id, or one sheet key. Exactly one of `sheetId` and `sheetKey` is set: the one
 * that repeated.
 */
export class DuplicateSheetError extends CfqError {
  /** True for a DuplicateSheetError of any loaded copy of this package: the brand is a `Symbol.for` key. */
  public static isDuplicateSheetError(e: unknown): boolean {
    return e !== null && typeof e === 'object' && DUPLICATE_SHEET_ERROR in e;
  }

  public readonly sheetId?: string;
  public readonly sheetKey?: string;

  public constructor(
    where: { readonly sheetId?: string; readonly sheetKey?: string },
    detail: string,
  ) {
    super('DuplicateSheetError', detail);
    if ((where.sheetId === undefined) === (where.sheetKey === undefined)) {
      throw new Error('DuplicateSheetError takes exactly one of sheetId and sheetKey');
    }
    this.sheetId = where.sheetId;
    this.sheetKey = where.sheetKey;
    Object.defineProperty(this, DUPLICATE_SHEET_ERROR, { value: true });
  }
}
