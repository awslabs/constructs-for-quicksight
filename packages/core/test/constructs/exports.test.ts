// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as core from '../../src';
import * as errors from '../../src/errors';
import * as validatorModule from '../../src/expr/validator';

const root = core as { [key: string]: unknown };
const errorModule = errors as { [key: string]: unknown };

// The enums the package root exports, named once: a new object-valued export has to be added here on purpose.
const ROOT_ENUMS: readonly string[] = [
  'AggregationClass',
  'ArgKind',
  'BinaryOperator',
  'CliOperation',
  'ColumnType',
  'ComparisonMode',
  'DataPrepV3StepKind',
  'DataPrepVersion',
  'DataRole',
  'DatePart',
  'FilterControlType',
  'FilterType',
  'FormatHint',
  'FormulaLayer',
  'JoinType',
  'Level',
  'LitType',
  'NegativeDisplay',
  'ParameterControlType',
  'ParameterType',
  'Period',
  'QsType',
  'ResourceType',
  'RuleSeverity',
  'Semantic',
  'SortDirection',
  'SourceDataDateMode',
  'UnaryOperator',
];

describe('@cfq/core construct exports', () => {
  it.each([
    'QuickSightApp',
    'QuickSightResource',
    'ResourceType',
    'CliOperation',
    'DataSource',
    'DataSet',
    'DataPrepVersion',
    'Analysis',
    'Dashboard',
    'Theme',
    'Topic',
    'Folder',
    'RefreshSchedule',
    'TopicV2',
    'Space',
    'Flow',
    'Permissions',
    'QuickSightActions',
    'Expr',
    'Field',
    'Param',
    'Lit',
    'LitList',
    'BinaryOp',
    'UnaryOp',
    'Call',
    'UnknownCall',
    'FieldList',
    'SortKey',
    'Keyword',
    'Raw',
    'Fn',
    'FunctionCatalog',
    'ExpressionTokens',
    'Expressions',
    'TypeInference',
    'ExpressionValidator',
    'ExprRules',
    'FormulaPayload',
    'OverviewSheet',
    'CalcFields',
    'DashboardFamilyBuilder',
  ])('exports %s', (name) => {
    expect(root[name]).toBeDefined();
  });
  it('exposes the default console pattern as a static, not a module-level const', () => {
    expect(typeof core.QuickSightApp.DEFAULT_CONSOLE_URL_PATTERN).toBe('string');
    expect(root.DEFAULT_CONSOLE_URL_PATTERN).toBeUndefined();
  });
  // Each name is a file-level export of a file the barrel never re-exports; jsii cannot carry a module-level
  // function or constant, so the root must not hold one.
  it.each([
    'toApiJson',
    'MapKeys',
    'toPascalKey',
    'requirePlainJson',
    'toApiBody',
    'toCfnJson',
    'applyApiShape',
    'resourceArn',
    'resolveIdentity',
    'hasIdentityPlaceholder',
    'trailingResourceId',
    'isWholeOpaque',
    'judgeArnOfKind',
    'ACCOUNT_TOKEN',
    'REGION_TOKEN',
    'DATASET_PLACEHOLDER_PREFIX',
    'SELF_URL_PLACEHOLDER',
    'datasetPlaceholder',
    'inAppDataSetId',
    'inAppResourceId',
    'APP_MARKER',
    'columnId',
    'orderResources',
    'synthesize',
    'writeAssembly',
    'fileStem',
    'shortenFileName',
    'writePrivate',
    'caseFoldCollisions',
    'DATASET_IDENTIFIER',
    'gatherDeclarations',
    'declarationMember',
    'DEFAULT_ANALYSIS_DEFAULTS',
    'DEFAULT_ANALYSIS_DEFAULTS_JSON',
    'DEFAULT_OPTIONS',
    'arity',
    'aggregationClassOf',
    'PAIRS',
    'levelsOf',
    'latexOf',
    'typeInferenceHook',
    'setTypeInferenceHook',
    'TOKEN',
    'REFERENCE_PLACEHOLDER',
    'LITERAL_PLACEHOLDER',
    'maskReferencesAndLiterals',
    'strayBraces',
    'emptyReferenceMessage',
    'codeIndex',
    'quoteMayHaveShifted',
    'tokenMatches',
    'unescapeName',
    'escapeName',
    'referenceName',
    'awsNameNote',
    'openBraceNote',
    'textParameterNames',
    'rollingDateColumn',
    'unterminatedComment',
    'endsInLineComment',
    'withoutWhiteSpaceBetweenTokens',
    'ESCAPED_BRACE_HINT',
    'innerAggregate',
    'isLacACall',
    'nestingVerdict',
    'parsedTreeOf',
    'SiblingScope',
    'createSiblingScope',
    'inferInScope',
    'validateInScope',
    'DepthRefusal',
    'MAX_DEPTH',
    // defined in expr/tokens.ts and read by the dataprep tokenizer tests by path
    'PUBLIC_LITERAL_MASK',
    'blankComments',
    'fromApiJson',
    'parseOnClause',
    'refusalParts',
    'StepRefusal',
    'applyV3Step',
    'applyV2Join',
    'importSchema',
    'sanitizeId',
    'derivedColumnId',
    'assertIdShape',
    'defaultStepId',
    'v2StepName',
    'operationKind',
    'rightSideRenames',
    'renderOnClause',
    'AGGREGATE_BACKING',
    'CAST_BACKING',
    'ON_CLAUSE_MAX',
    'LOGICAL_TABLE_MAP_MAX',
    'STEP_CHILDREN_MAX',
    'SOURCE_TABLES_MAX',
    'TRANSFORM_STEPS_MAX',
    'STANDARD_RULES',
    'pointer',
    'resolvePointer',
    'walk',
    'findKey',
    'keyCount',
    'quoted',
    'underCredentials',
    'QUOTE_LIMIT',
  ])('does not export the internal helper %s', (name) => {
    // Object.keys, not toBeUndefined: an exported let that still holds undefined (typeInferenceHook before the type checker loads) passes toBeUndefined().
    expect(Object.keys(root)).not.toContain(name);
  });
  it.each([
    'ValidationError',
    'DependencyCycleError',
    'DuplicateDatasetIdentifierError',
    'InvalidDatasetIdentifierError',
    'InAppDataSetArnError',
    'CaseFoldCollisionError',
    'DataSetPropsError',
    'CfqError',
    'ExpressionError',
    'UnknownFunctionError',
    'ParseError',
    'ExpressionTypeError',
    'DuplicateVisualIdError',
    'UnplacedVisualError',
    'VisualPlacementError',
    'DuplicateSheetError',
  ])(
    'keeps the error class %s out of the root (TypeScript-only, reachable as @cfq/core/errors)',
    (name) => {
      expect(root[name]).toBeUndefined();
      expect(errorModule[name]).toBeDefined();
    },
  );
  it('exports DataPrepStepError from the root: the same class the @cfq/core/errors subpath holds', () => {
    expect(typeof root.DataPrepStepError).toBe('function');
    expect(root.DataPrepStepError).toBe(errorModule.DataPrepStepError);
  });
  it('keeps validateInScope module-internal: reachable from the validator file, absent from the package root', () => {
    expect(root.validateInScope).toBeUndefined();
    expect(typeof (validatorModule as { [key: string]: unknown }).validateInScope).toBe('function');
  });
  it('holds nothing but classes, enum objects and the generated namespace: a file-level function or constant reaching the root fails', () => {
    for (const [name, value] of Object.entries(root)) {
      if (name === 'generated') {
        expect(typeof value).toBe('object');
        continue;
      }
      if (typeof value === 'function') {
        // A class: its source text starts with `class`, which a plain function or arrow does not.
        expect({ name, isClass: /^class\b/.test(Function.prototype.toString.call(value)) }).toEqual(
          { name, isClass: true },
        );
        continue;
      }
      // An object export is one of the enums the barrels export, by name: an array, a frozen `{ A: 'x' }` constant or `{}`
      // is a file-level export that jsii cannot carry, even though every value of a constant like that is a string.
      expect({ name, kind: typeof value, array: Array.isArray(value) }).toEqual({
        name,
        kind: 'object',
        array: false,
      });
      expect({ name, listed: ROOT_ENUMS.includes(name) }).toEqual({ name, listed: true });
      expect(
        Object.values(value as object).every((v) => typeof v === 'string' || typeof v === 'number'),
      ).toBe(true);
    }
  });
  it('the allow-list of root enums is the enums the source files declare, and each is an object at the root', () => {
    // Every exported enum in the hand-written sources (the generated tables are a namespace, not root enums): `export enum`,
    // `export const enum`, `export declare enum` and `export declare const enum`. There is no exception list: an enum that must
    // stay off the root is left unexported, and an `enum X {}` exported later by `export { X }` is not a form this tree uses.
    const declared: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== 'generated') {
            walk(path);
          }
        } else if (entry.name.endsWith('.ts')) {
          const text = readFileSync(path, 'utf8');
          for (const m of text.matchAll(/^export (?:declare )?(?:const )?enum (\w+)/gm)) {
            declared.push(m[1]!);
          }
        }
      }
    };
    walk(join(__dirname, '../../src'));
    expect(declared.length).toBeGreaterThan(0);
    expect([...ROOT_ENUMS].sort()).toEqual(declared.sort());
    for (const name of ROOT_ENUMS) {
      expect(typeof root[name]).toBe('object');
    }
  });
  it('the exported concrete subclasses of QuickSightResource are exactly the eleven classes the every-class walk builds, so a class added to the package root without a row in that walk fails here', () => {
    type Concrete = abstract new (...args: never[]) => core.QuickSightResource;
    const exported = (Object.values(core) as unknown[]).filter(
      (v): v is Concrete =>
        typeof v === 'function' &&
        v.prototype instanceof core.QuickSightResource &&
        v !== core.DefinitionResource,
    );
    // The abstract DefinitionResource is exported too and is the one subclass left out: it never calls the member itself.
    expect(new Set(exported)).toEqual(
      new Set([
        core.DataSource,
        core.DataSet,
        core.Analysis,
        core.Dashboard,
        core.Theme,
        core.Topic,
        core.Folder,
        core.RefreshSchedule,
        core.TopicV2,
        core.Space,
        core.Flow,
      ]),
    );
    expect(exported).toHaveLength(11);
  });
});
