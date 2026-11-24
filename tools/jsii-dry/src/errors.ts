// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// TypeScript-only error classes of @cfq/core. This file is NOT exported from src/index.ts, so jsii
// never sees it: jsii refuses a public class that extends the built-in Error (JSII3001, JSII3004,
// JSII9002). TypeScript consumers import them from the secondary entry point `@cfq/core/errors`.
// Every class passes its own name as the literal first argument of the base and the detail alone
// as the message; `name` is assigned in the base and nowhere else. Methods are stubs.

import type { RuleFinding } from './index';

export abstract class CfqError extends Error {
  protected constructor(name: string, detail: string, options?: { readonly cause?: unknown }) {
    super(detail);
    this.name = name;
    if (options?.cause !== undefined) {
      Object.defineProperty(this, 'cause', { value: options.cause, enumerable: false, writable: true, configurable: true });
    }
  }
}
export class ParseError extends CfqError {
  public static isParseError(e: any): boolean { void e; throw new Error('stub'); }
  public readonly position: number;
  public constructor(detail: string, position: number) { super('ParseError', detail); this.position = position; }
}
export class ExpressionTypeError extends CfqError {
  public static isExpressionTypeError(e: any): boolean { void e; throw new Error('stub'); }
  public readonly path: string;
  public constructor(detail: string, path: string) { super('ExpressionTypeError', detail); this.path = path; }
}
export class UnknownFunctionError extends CfqError {
  public static isUnknownFunctionError(e: any): boolean { void e; throw new Error('stub'); }
  public readonly path: string;
  public constructor(detail: string, path: string) { super('UnknownFunctionError', detail); this.path = path; }
}
export class DataPrepStepError extends CfqError {
  public static isDataPrepStepError(e: any): boolean { void e; throw new Error('stub'); }
  // Returns a NEW error whose message is `parent <sourceTableId> (<constructPath>): ` followed by err.message,
  // whose five fields are copied from err, whose two parent fields are the arguments and whose `cause` is err
  // (set with Object.defineProperty; a body the stub does not carry).
  public static fromParent(err: DataPrepStepError, sourceTableId: string, constructPath: string): DataPrepStepError { void err; void sourceTableId; void constructPath; throw new Error('stub'); }
  public readonly stepIndex: number;
  public readonly kind: string | undefined;
  public readonly stepId: string;
  public readonly ruleId: string;
  public readonly causeMessage: string;
  public readonly parentSourceTableId?: string;
  public readonly parentConstructPath?: string;
  // kind is a REQUIRED parameter whose type admits undefined, never an optional parameter before the required ones.
  public constructor(stepIndex: number, kind: string | undefined, stepId: string, ruleId: string, causeMessage: string) {
    super('DataPrepStepError', 'step ' + stepIndex + (kind === undefined ? '' : ' (' + kind + ')') + ': ' + ruleId + ' at dataprep/' + stepId + ': ' + causeMessage);
    this.stepIndex = stepIndex;
    this.kind = kind;
    this.stepId = stepId;
    this.ruleId = ruleId;
    this.causeMessage = causeMessage;
  }
}
export class ValidationError extends CfqError {
  public static isValidationError(e: any): boolean { void e; throw new Error('stub'); }
  public readonly findings: RuleFinding[];
  // constructed with the findings alone; the message is rendered from them
  public constructor(findings: RuleFinding[]) { super('ValidationError', findings.length + ' finding(s)'); this.findings = findings; }
}
export class DependencyCycleError extends CfqError {
  public static isDependencyCycleError(e: any): boolean { void e; throw new Error('stub'); }
  public readonly cycle: string[];
  public constructor(cycle: string[]) { super('DependencyCycleError', cycle.join(' -> ')); this.cycle = cycle; }
}
export class DuplicateDatasetIdentifierError extends CfqError {
  public static isDuplicateDatasetIdentifierError(e: any): boolean { void e; throw new Error('stub'); }
  public readonly identifier: string;
  public constructor(detail: string, identifier: string) { super('DuplicateDatasetIdentifierError', detail); this.identifier = identifier; }
}
export class InvalidDatasetIdentifierError extends CfqError {
  public static isInvalidDatasetIdentifierError(e: any): boolean { void e; throw new Error('stub'); }
  public readonly identifier: string;
  public constructor(detail: string, identifier: string) { super('InvalidDatasetIdentifierError', detail); this.identifier = identifier; }
}
// The construction-time refusals of a DataSet's props, `dataPrep requires table` and
// `<constructPath>: a parent-only dataPrep takes no <prop>`; two texts that change no field.
export class DataSetPropsError extends CfqError {
  public static isDataSetPropsError(e: any): boolean { void e; throw new Error('stub'); }
  public readonly constructPath: string;
  public constructor(detail: string, constructPath: string) { super('DataSetPropsError', detail); this.constructPath = constructPath; }
}
// Message `<constructPath> <member>: use \`dataSet:\` for an in-app DataSet` (a v2 Source member's remedy differs); a text
// that changes no field.
export class InAppDataSetArnError extends CfqError {
  public static isInAppDataSetArnError(e: any): boolean { void e; throw new Error('stub'); }
  public readonly identifier: string;
  public readonly resourceId: string;
  public readonly constructPath: string;
  public constructor(detail: string, identifier: string, resourceId: string, constructPath: string) {
    super('InAppDataSetArnError', detail);
    this.identifier = identifier;
    this.resourceId = resourceId;
    this.constructPath = constructPath;
  }
}
export class CaseFoldCollisionError extends CfqError {
  public static isCaseFoldCollisionError(e: any): boolean { void e; throw new Error('stub'); }
  public readonly paths: string[];
  public constructor(detail: string, paths: string[]) { super('CaseFoldCollisionError', detail); this.paths = paths; }
}
export class DuplicateVisualIdError extends CfqError {
  public static isDuplicateVisualIdError(e: any): boolean { void e; throw new Error('stub'); }
  public readonly sheetId: string;
  public readonly visualId: string;
  public constructor(detail: string, sheetId: string, visualId: string) { super('DuplicateVisualIdError', detail); this.sheetId = sheetId; this.visualId = visualId; }
}
export class UnplacedVisualError extends CfqError {
  public static isUnplacedVisualError(e: any): boolean { void e; throw new Error('stub'); }
  public constructor(detail: string) { super('UnplacedVisualError', detail); }
}
export class VisualPlacementError extends CfqError {
  public static isVisualPlacementError(e: any): boolean { void e; throw new Error('stub'); }
  public readonly sheetId: string;
  public readonly ordinal: number;
  public constructor(detail: string, sheetId: string, ordinal: number) { super('VisualPlacementError', detail); this.sheetId = sheetId; this.ordinal = ordinal; }
}
// exactly one of sheetId and sheetKey is set
export class DuplicateSheetError extends CfqError {
  public static isDuplicateSheetError(e: any): boolean { void e; throw new Error('stub'); }
  public readonly sheetId?: string;
  public readonly sheetKey?: string;
  public constructor(detail: string, sheetId?: string, sheetKey?: string) { super('DuplicateSheetError', detail); this.sheetId = sheetId; this.sheetKey = sheetKey; }
}
