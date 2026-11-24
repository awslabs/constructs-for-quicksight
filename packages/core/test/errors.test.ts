// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as core from '../src';
import {
  CfqError,
  DataPrepStepError,
  DuplicateSheetError,
  DuplicateVisualIdError,
  ExpressionError,
  ExpressionTypeError,
  ParseError,
  UnknownFunctionError,
  UnplacedVisualError,
  ValidationError,
  VisualPlacementError,
} from '../src/errors';
import { RuleSeverity } from '../src/types';
import type { RuleFinding } from '../src/types';

interface PackageJson {
  exports: { [subpath: string]: string };
}

const packageRoot = join(__dirname, '..');

class ProbeError extends CfqError {
  public constructor(detail: string) {
    super('ProbeError', detail);
  }
}

/** A subclass that carries an ES2022 cause passes it through the base's third parameter. */
class CausedProbeError extends CfqError {
  public constructor(detail: string, cause: unknown) {
    super('CausedProbeError', detail, { cause });
  }
}

describe('the errors entry point', () => {
  test('package.json exports the root, ./errors, ./assembly, ./formula, ./expr-batch, ./package.json and ./.jsii, and nothing else', () => {
    // A map listing ./errors alone would block require('@cfq/core') and the jsii runtimes' load of
    // .jsii. ./assembly is the second TypeScript-only entry point (the non-jsii file-name helpers
    // the cli imports). ./formula is the third: the formula file-name rules @cfq/widgets imports
    // without loading the root. ./expr-batch is the fourth: the kept-scope batch entries @cfq/mcp
    // imports, so an installed @cfq/mcp finds them through the exports map.
    const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as PackageJson;
    expect(pkg.exports).toEqual({
      '.': './lib/index.js',
      './errors': './lib/errors.js',
      './assembly': './lib/assembly/index.js',
      './formula': './lib/formula/index.js',
      './expr-batch': './lib/expr/batch.js',
      './package.json': './package.json',
      './.jsii': './.jsii',
    });
  });

  test('the root shim re-exports ./lib/errors for moduleResolution: node consumers', () => {
    expect(readFileSync(join(packageRoot, 'errors.js'), 'utf8')).toContain(
      "require('./lib/errors')",
    );
    expect(readFileSync(join(packageRoot, 'errors.d.ts'), 'utf8')).toContain("from './lib/errors'");
  });

  test('CfqError sets name only and keeps message as the detail; the package root does not export it', () => {
    // Required: no `<ClassName>: ` prefix in message; Node prints `<name>: <message>`.
    const e = new ProbeError('3 finding(s)');
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe('ProbeError');
    expect(e.message).toBe('3 finding(s)');
    expect(String(e)).toBe('ProbeError: 3 finding(s)');
    expect((core as Record<string, unknown>).CfqError).toBeUndefined();
  });

  test('CfqError sets an ES2022-shaped cause from its options, so a subclass carries one without touching Error itself', () => {
    // The base is `protected constructor(name, detail, options?)` whose third parameter is spelled
    // inline, `{ readonly cause?: unknown }`; the base calls `super(detail)` alone and sets `cause`
    // as ES2022's Error does (own, non-enumerable, writable, configurable), through
    // Object.defineProperty, so src/ never names ErrorOptions or passes a second argument to Error.
    // Measured 2026-10-23: jsii 5.9 requires an ES2022 tsconfig, so the compile
    // runs on ES2022. The `lib: ["es2022"]` of tsconfig.dev.json types the `e.cause` read here.
    const inner = new Error('inner');
    const e = new CausedProbeError('outer', inner);
    expect(e.name).toBe('CausedProbeError');
    expect(e.message).toBe('outer');
    expect(e.cause).toBe(inner);
    expect(Object.getOwnPropertyDescriptor(e, 'cause')).toEqual({
      value: inner,
      writable: true,
      configurable: true,
      enumerable: false,
    });
    expect(JSON.stringify(Object.keys(e))).not.toContain('cause');
    // A class with no cause passes no options, and `cause` is then absent, never `undefined`-valued.
    expect('cause' in new ProbeError('plain')).toBe(false);
  });
});

describe('ValidationError', () => {
  const findings: RuleFinding[] = [
    { ruleId: 'CFQ-TEST-001', severity: RuleSeverity.ERROR, path: 'Dash', message: 'first' },
    {
      ruleId: 'CFQ-TEST-002',
      severity: RuleSeverity.WARNING,
      path: 'Dash/Sheet',
      message: 'second',
    },
  ];

  test('its message is the count and one line per finding, with no class-name prefix, and it keeps the findings', () => {
    const e = new ValidationError(findings);
    expect(e).toBeInstanceOf(CfqError);
    expect(e.name).toBe('ValidationError');
    expect(e.message).toBe(
      '2 finding(s)\nCFQ-TEST-001 error Dash: first\nCFQ-TEST-002 warning Dash/Sheet: second',
    );
    expect(String(e)).toBe(`ValidationError: ${e.message}`);
    expect(e.findings).toBe(findings);
    expect((core as Record<string, unknown>).ValidationError).toBeUndefined();
  });

  test('isValidationError holds for the instance and for a lookalike carrying the shared brand, and not for anything else', () => {
    expect(ValidationError.isValidationError(new ValidationError([]))).toBe(true);
    // A second loaded copy of the package stamps the same Symbol.for key, so its error passes where instanceof would fail.
    const otherCopy = Object.defineProperty({}, Symbol.for('@cfq/core.ValidationError'), {
      value: true,
    });
    expect(ValidationError.isValidationError(otherCopy)).toBe(true);
    for (const notOne of [{}, { findings: [] }, null, undefined, 'x', 42, new Error('x')]) {
      expect(ValidationError.isValidationError(notOne)).toBe(false);
    }
  });
});

describe('DataPrepStepError', () => {
  test('its message names the step, its kind, the rule, the step id and the cause, and its fields keep the arguments', () => {
    const e = new DataPrepStepError(2, 'f1', 'CFQ-DATAPREP-009', 'column "x" is missing', 'Filter');
    // jsii carries the class only if it declares no base, so it is an Error through its prototype, not through CfqError.
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(CfqError);
    expect(typeof (e as Error).stack).toBe('string');
    expect(String(e)).toBe(
      'DataPrepStepError: step 2 (Filter): CFQ-DATAPREP-009 at dataprep/f1: column "x" is missing',
    );
    expect(e.name).toBe('DataPrepStepError');
    expect(e.message).toBe(
      'step 2 (Filter): CFQ-DATAPREP-009 at dataprep/f1: column "x" is missing',
    );
    expect([e.stepIndex, e.kind, e.stepId, e.ruleId, e.causeMessage]).toEqual([
      2,
      'Filter',
      'f1',
      'CFQ-DATAPREP-009',
      'column "x" is missing',
    ]);
    // The package root carries the same class (it is a jsii export), so a Python, Java, .NET or Go caller has a type to catch.
    expect((core as Record<string, unknown>).DataPrepStepError).toBe(DataPrepStepError);
  });

  test('a refusal with no step kind renders without the parenthesis, and a chain-level refusal reads dataprep/chain', () => {
    const e = new DataPrepStepError(-1, 'chain', 'CFQ-DATAPREP-014', 'no input columns');
    expect(e.message).toBe('step -1: CFQ-DATAPREP-014 at dataprep/chain: no input columns');
    expect(e.kind).toBeUndefined();
  });

  test('isDataPrepStepError holds for the instance and for a lookalike carrying the shared brand, and not for anything else', () => {
    expect(
      DataPrepStepError.isDataPrepStepError(new DataPrepStepError(0, 'i', 'R', 'm', 'Import')),
    ).toBe(true);
    const otherCopy = Object.defineProperty({}, Symbol.for('@cfq/core.DataPrepStepError'), {
      value: true,
    });
    expect(DataPrepStepError.isDataPrepStepError(otherCopy)).toBe(true);
    for (const notOne of [
      {},
      { stepIndex: 0 },
      null,
      undefined,
      'x',
      42,
      new ValidationError([]),
    ]) {
      expect(DataPrepStepError.isDataPrepStepError(notOne)).toBe(false);
    }
  });
});

describe('ExpressionError and UnknownFunctionError', () => {
  test('carry the class name, the detail alone and the node path; an UnknownFunctionError is an ExpressionError', () => {
    const e = new ExpressionError('A field name may not be empty');
    expect(e).toBeInstanceOf(CfqError);
    expect([e.name, e.message, e.path]).toEqual([
      'ExpressionError',
      'A field name may not be empty',
      '$',
    ]);
    const u = new UnknownFunctionError("Function 'frob' is not supported", '$.args[1]');
    expect(u).toBeInstanceOf(ExpressionError);
    expect([u.name, u.path, String(u)]).toEqual([
      'UnknownFunctionError',
      '$.args[1]',
      "UnknownFunctionError: Function 'frob' is not supported",
    ]);
    expect((core as Record<string, unknown>).ExpressionError).toBeUndefined();
  });

  test('the brands hold for the instances and for lookalikes carrying them, and not for anything else', () => {
    const u = new UnknownFunctionError('x');
    expect(ExpressionError.isExpressionError(u)).toBe(true);
    expect(UnknownFunctionError.isUnknownFunctionError(u)).toBe(true);
    expect(UnknownFunctionError.isUnknownFunctionError(new ExpressionError('x'))).toBe(false);
    const otherCopy = Object.defineProperty({}, Symbol.for('@cfq/core.UnknownFunctionError'), {
      value: true,
    });
    expect(UnknownFunctionError.isUnknownFunctionError(otherCopy)).toBe(true);
    for (const notOne of [{}, { path: '$' }, null, undefined, 'x', 42, new ValidationError([])]) {
      expect(ExpressionError.isExpressionError(notOne)).toBe(false);
    }
  });
});

describe('ParseError', () => {
  test('carries the class name, the detail alone, its position and the node path; a ParseError is an ExpressionError', () => {
    const e = new ParseError("Unexpected ')' at position 4", 4);
    expect(e).toBeInstanceOf(ExpressionError);
    expect([e.name, e.message, e.position, e.path, String(e)]).toEqual([
      'ParseError',
      "Unexpected ')' at position 4",
      4,
      '$',
      "ParseError: Unexpected ')' at position 4",
    ]);
    expect((core as Record<string, unknown>).ParseError).toBeUndefined();
  });

  test('isParseError holds for the instance and for a lookalike carrying the shared brand, and not for anything else', () => {
    expect(ParseError.isParseError(new ParseError('x', 0))).toBe(true);
    expect(ExpressionError.isExpressionError(new ParseError('x', 0))).toBe(true);
    const otherCopy = Object.defineProperty({}, Symbol.for('@cfq/core.ParseError'), {
      value: true,
    });
    expect(ParseError.isParseError(otherCopy)).toBe(true);
    const named = Object.assign(new Error('x'), { name: 'ParseError', position: 1 });
    for (const notOne of [
      {},
      { position: 0 },
      named,
      null,
      undefined,
      'x',
      42,
      new ExpressionError('x'),
    ]) {
      expect(ParseError.isParseError(notOne)).toBe(false);
    }
  });
});

describe('ExpressionTypeError', () => {
  test('carries the class name, the detail alone and the node path; it is an ExpressionError', () => {
    const e = new ExpressionTypeError("Column 'Q' not found in schema", '$.args[1]');
    expect(e).toBeInstanceOf(ExpressionError);
    expect([e.name, e.message, e.path, String(e)]).toEqual([
      'ExpressionTypeError',
      "Column 'Q' not found in schema",
      '$.args[1]',
      "ExpressionTypeError: Column 'Q' not found in schema",
    ]);
    expect(new ExpressionTypeError('x').path).toBe('$');
    expect((core as Record<string, unknown>).ExpressionTypeError).toBeUndefined();
  });

  test('the brand holds for the instance and for a lookalike carrying it, and not for anything else', () => {
    expect(ExpressionTypeError.isExpressionTypeError(new ExpressionTypeError('x'))).toBe(true);
    const otherCopy = Object.defineProperty({}, Symbol.for('@cfq/core.ExpressionTypeError'), {
      value: true,
    });
    expect(ExpressionTypeError.isExpressionTypeError(otherCopy)).toBe(true);
    for (const notOne of [
      {},
      { path: '$' },
      { name: 'ExpressionTypeError', path: '$' },
      null,
      undefined,
      'x',
      42,
      new ExpressionError('x'),
      new UnknownFunctionError('x'),
    ]) {
      expect(ExpressionTypeError.isExpressionTypeError(notOne)).toBe(false);
    }
  });
});

describe('DuplicateVisualIdError', () => {
  test('carries the class name, the detail alone, the sheet id and the visual id', () => {
    const e = new DuplicateVisualIdError('sheet-1', 'tbl-0001', "visualId 'tbl-0001' repeats");
    expect(e).toBeInstanceOf(CfqError);
    expect([e.name, e.message, e.sheetId, e.visualId, String(e)]).toEqual([
      'DuplicateVisualIdError',
      "visualId 'tbl-0001' repeats",
      'sheet-1',
      'tbl-0001',
      "DuplicateVisualIdError: visualId 'tbl-0001' repeats",
    ]);
    expect((core as Record<string, unknown>).DuplicateVisualIdError).toBeUndefined();
  });

  test('the brand holds for the instance and for a lookalike carrying it, and not for anything else', () => {
    expect(
      DuplicateVisualIdError.isDuplicateVisualIdError(new DuplicateVisualIdError('s', 'v', 'x')),
    ).toBe(true);
    const otherCopy = Object.defineProperty({}, Symbol.for('@cfq/core.DuplicateVisualIdError'), {
      value: true,
    });
    expect(DuplicateVisualIdError.isDuplicateVisualIdError(otherCopy)).toBe(true);
    for (const notOne of [
      {},
      { name: 'DuplicateVisualIdError' },
      null,
      undefined,
      'x',
      42,
      new Error('x'),
      new UnplacedVisualError('x'),
    ]) {
      expect(DuplicateVisualIdError.isDuplicateVisualIdError(notOne)).toBe(false);
    }
  });
});

describe('UnplacedVisualError', () => {
  test('carries the class name and the detail alone', () => {
    const e = new UnplacedVisualError('visualId is derived when the visual is placed');
    expect(e).toBeInstanceOf(CfqError);
    expect([e.name, e.message, String(e)]).toEqual([
      'UnplacedVisualError',
      'visualId is derived when the visual is placed',
      'UnplacedVisualError: visualId is derived when the visual is placed',
    ]);
    expect((core as Record<string, unknown>).UnplacedVisualError).toBeUndefined();
  });

  test('the brand holds for the instance and for a lookalike carrying it, and not for anything else', () => {
    expect(UnplacedVisualError.isUnplacedVisualError(new UnplacedVisualError('x'))).toBe(true);
    const otherCopy = Object.defineProperty({}, Symbol.for('@cfq/core.UnplacedVisualError'), {
      value: true,
    });
    expect(UnplacedVisualError.isUnplacedVisualError(otherCopy)).toBe(true);
    for (const notOne of [
      {},
      { name: 'UnplacedVisualError' },
      null,
      undefined,
      'x',
      42,
      new Error('x'),
      new VisualPlacementError('s', 0, 'x'),
    ]) {
      expect(UnplacedVisualError.isUnplacedVisualError(notOne)).toBe(false);
    }
  });
});

describe('VisualPlacementError', () => {
  test('carries the class name, the detail alone, the sheet id and the ordinal', () => {
    const e = new VisualPlacementError('sheet-2', 3, 'already placed elsewhere');
    expect(e).toBeInstanceOf(CfqError);
    expect([e.name, e.message, e.sheetId, e.ordinal, String(e)]).toEqual([
      'VisualPlacementError',
      'already placed elsewhere',
      'sheet-2',
      3,
      'VisualPlacementError: already placed elsewhere',
    ]);
    expect((core as Record<string, unknown>).VisualPlacementError).toBeUndefined();
  });

  test('the brand holds for the instance and for a lookalike carrying it, and not for anything else', () => {
    expect(VisualPlacementError.isVisualPlacementError(new VisualPlacementError('s', 0, 'x'))).toBe(
      true,
    );
    const otherCopy = Object.defineProperty({}, Symbol.for('@cfq/core.VisualPlacementError'), {
      value: true,
    });
    expect(VisualPlacementError.isVisualPlacementError(otherCopy)).toBe(true);
    for (const notOne of [
      {},
      { name: 'VisualPlacementError' },
      null,
      undefined,
      'x',
      42,
      new Error('x'),
      new DuplicateVisualIdError('s', 'v', 'x'),
    ]) {
      expect(VisualPlacementError.isVisualPlacementError(notOne)).toBe(false);
    }
  });
});

describe('DuplicateSheetError', () => {
  test('carries the class name, the detail alone and exactly one of the sheet id and the sheet key', () => {
    const byId = new DuplicateSheetError({ sheetId: 'sheet-1' }, 'sheet id repeated');
    expect(byId).toBeInstanceOf(CfqError);
    expect([byId.name, byId.message, byId.sheetId, byId.sheetKey, String(byId)]).toEqual([
      'DuplicateSheetError',
      'sheet id repeated',
      'sheet-1',
      undefined,
      'DuplicateSheetError: sheet id repeated',
    ]);
    const byKey = new DuplicateSheetError({ sheetKey: 'sheet_a' }, 'sheet key repeated');
    expect([byKey.sheetId, byKey.sheetKey]).toEqual([undefined, 'sheet_a']);
    expect(() => new DuplicateSheetError({}, 'x')).toThrow(
      'DuplicateSheetError takes exactly one of sheetId and sheetKey',
    );
    expect(() => new DuplicateSheetError({ sheetId: 'a', sheetKey: 'b' }, 'x')).toThrow(
      'DuplicateSheetError takes exactly one of sheetId and sheetKey',
    );
    expect((core as Record<string, unknown>).DuplicateSheetError).toBeUndefined();
  });

  test('the brand holds for the instance and for a lookalike carrying it, and not for anything else', () => {
    expect(
      DuplicateSheetError.isDuplicateSheetError(new DuplicateSheetError({ sheetId: 's' }, 'x')),
    ).toBe(true);
    const otherCopy = Object.defineProperty({}, Symbol.for('@cfq/core.DuplicateSheetError'), {
      value: true,
    });
    expect(DuplicateSheetError.isDuplicateSheetError(otherCopy)).toBe(true);
    for (const notOne of [
      {},
      { name: 'DuplicateSheetError' },
      null,
      undefined,
      'x',
      42,
      new Error('x'),
      new VisualPlacementError('s', 0, 'x'),
    ]) {
      expect(DuplicateSheetError.isDuplicateSheetError(notOne)).toBe(false);
    }
  });
});
