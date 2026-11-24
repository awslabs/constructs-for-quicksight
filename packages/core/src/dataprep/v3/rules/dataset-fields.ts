// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * A CreateDataSet request with a DataPrepConfiguration (the new data preparation experience) must
 * not carry the legacy-experience fields. The API reference marks LogicalTableMap,
 * RowLevelPermissionDataSet and RowLevelPermissionTagConfiguration "used with the legacy data
 * preparation experience"
 * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateDataSet.html); the
 * remaining names are the DataPrep interface's list, which the record covers field by field (measured (MEAS-4); no public
 * page for the DatasetParameters and ColumnGroups rejections was located, so they rest on that record),
 * plus UseAs, which the public reference ties to RLS_RULES datasets (measured (MEAS-4k): the service refuses it
 * beside a DataPrepConfiguration, with or without the RLS columns). The service ACCEPTED
 * DataSetUsageConfiguration and FieldFolders beside a DataPrepConfiguration (measured (MEAS-4d) and measured (MEAS-4g)), so
 * the list does not carry them. CFQ-DATAPREP-023 is the id of this check; CFQ-DATAPREP-020 names
 * the parent-InputColumn rule alone. This list is the SINGLE source: the DataSet construct calls
 * the static DataPrepChecks.dataSetFieldsForV3 at synth (a module-level function would not reach
 * the jsii targets) and keeps no list of its own.
 *
 * DATAPREP_RULE_ROWS: one docs/rules.md entry per DataPrep rule id the sources under src/dataprep/
 * throw (StepRefusal) or emit (a RuleFinding). The simulator's rules are not IRules, so the rules
 * table renderer's one-test-file-per-rule check never sees them; each entry names its test file
 * itself and the rules table script passes the array as the renderer's extra rows. RuleDocRow is
 * declared in src/types.ts beside RuleSeverity. The test file paths are repository-relative; the
 * renderer writes each as the link [<testFile>](../<testFile>).
 */
import { RuleDocRow, RuleFinding, RuleSeverity } from '../../../types';

const LEGACY_FIELD_RULE_ID = 'CFQ-DATAPREP-023';

export class DataPrepChecks {
  /**
   * The legacy-experience fields a DataPrepConfiguration request may not carry, in API casing; the one
   * list the DataSet construct reads too. Frozen, like every `QuickSightActions` set: a consumer that
   * empties or edits the one list would turn rule CFQ-DATAPREP-023 off for the whole process.
   */
  public static readonly V3_INCOMPATIBLE_DATASET_FIELDS: string[] = Object.freeze([
    'LogicalTableMap',
    'DatasetParameters',
    'ColumnGroups',
    'PerformanceConfiguration',
    'RowLevelPermissionDataSet',
    'RowLevelPermissionTagConfiguration',
    'UseAs',
  ]) as string[];

  /**
   * One ERROR finding per listed member present in `definition`, each CFQ-DATAPREP-023. `definition` is
   * the SERIALIZED create request body in the API spelling, the whole object the construct's
   * `requestBody(CliOperation.CREATE)` produces (every member a create request carries, before the base
   * class adds the request-level `AwsAccountId`, id, `Permissions` and `Tags`), never a hand-picked
   * subset; the DataSet construct surfaces each finding by its id. `definition`, not `def`, a Python
   * keyword.
   */
  public static dataSetFieldsForV3(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
    definition: { [key: string]: any },
    path: string,
  ): RuleFinding[] {
    return DataPrepChecks.V3_INCOMPATIBLE_DATASET_FIELDS.filter(
      (f) => definition[f] !== undefined,
    ).map((f) => ({
      ruleId: LEGACY_FIELD_RULE_ID,
      severity: RuleSeverity.ERROR,
      path: `${path}/${f}`,
      message: `${f} cannot accompany a DataPrepConfiguration (legacy data preparation field; measured (MEAS-4))`,
    }));
  }

  /**
   * The docs/rules.md entries of every DataPrep rule id. One per id the sources under src/dataprep/
   * throw or emit; test/dataprep/v3-dataset-fields.test.ts holds the two sets equal. The outer array
   * is frozen; the entries are structs a jsii consumer reads and stay plain.
   */
  public static readonly DATAPREP_RULE_ROWS: RuleDocRow[] = Object.freeze([
    {
      id: 'CFQ-DATAPREP-001',
      severity: RuleSeverity.ERROR,
      summary: 'A step reads a column the schema does not hold at that point of the chain.',
      testFile: 'packages/core/test/dataprep/simulator-v2-basic.test.ts',
    },
    {
      id: 'CFQ-DATAPREP-002',
      severity: RuleSeverity.ERROR,
      summary:
        'A column name is longer than 127 Unicode characters (the SPICE quota per column name).',
      testFile: 'packages/core/test/dataprep/schema-state.test.ts',
    },
    {
      id: 'CFQ-DATAPREP-003',
      severity: RuleSeverity.ERROR,
      summary: 'A column name is already in the schema (case folded for the duplicate check only).',
      testFile: 'packages/core/test/dataprep/schema-state.test.ts',
    },
    {
      id: 'CFQ-DATAPREP-004',
      severity: RuleSeverity.ERROR,
      summary: 'An id or alias is not 1-64 characters of [0-9a-zA-Z-].',
      testFile: 'packages/core/test/dataprep/ids.test.ts',
    },
    {
      id: 'CFQ-DATAPREP-005',
      severity: RuleSeverity.ERROR,
      summary:
        "The ONE shape rule id: a builder input breaks a shape the public reference states (an enum member, a length, a count, a variant with zero or several members); DataPrepV3Builder's chain-level shape refusals (a ParentDataSet with neither or both references, a ParentDataSet carrying both dataSet and inputColumns, a source registered twice, more than 32 sources, an ambiguous derivation, a missing destination, a bound parent DataSet column whose type InputColumnDataType has no member for) throw it as DataPrepStepError at dataprep/chain; a repeated step Alias, a repeated calculated-column name or id in one step, a list entry that is null or undefined, and a v2 join side that holds no table and has no supplied schema carry it too; and overrideParameter's 1-to-32 values bound (each at most 512 characters) carries it too.",
      testFile: 'packages/core/test/dataprep/v2-builder.test.ts',
    },
    {
      id: 'CFQ-DATAPREP-006',
      severity: RuleSeverity.ERROR,
      summary:
        'A filter condition is not boolean, or an expression reads an unknown column or an undeclared parameter, or TypeInference refuses it (ExpressionTypeError).',
      testFile: 'packages/core/test/dataprep/simulator-v2-basic.test.ts',
    },
    {
      id: 'CFQ-DATAPREP-007',
      severity: RuleSeverity.ERROR,
      summary: 'A tag or untag operation names a column the schema does not hold.',
      testFile: 'packages/core/test/dataprep/simulator-v2-basic.test.ts',
    },
    {
      id: 'CFQ-DATAPREP-008',
      severity: RuleSeverity.ERROR,
      summary: 'A TransformOperation sets zero or several of its variant members.',
      testFile: 'packages/core/test/dataprep/simulator-v2-basic.test.ts',
    },
    {
      id: 'CFQ-DATAPREP-009',
      severity: RuleSeverity.ERROR,
      summary:
        'A dataset calculated column uses an aggregate or table-calculation function (measured (MEAS-7) for sum only: accepted in the LogicalTableMap form, not measured in the other).',
      testFile: 'packages/core/test/dataprep/simulator-create-columns.test.ts',
    },
    {
      id: 'CFQ-DATAPREP-010',
      severity: RuleSeverity.ERROR,
      summary: 'An expression text is malformed (empty, unbalanced braces, an empty reference).',
      testFile: 'packages/core/test/dataprep/simulator-create-columns.test.ts',
    },
    {
      id: 'CFQ-DATAPREP-011',
      severity: RuleSeverity.ERROR,
      summary:
        'A cast target is not legal for the source type in that form (a DATETIME source to INTEGER or DECIMAL in a LogicalTableMap; a same-type cast or INTEGER to DATETIME in a DataPrepConfiguration), or a column is cast twice in one step (measured (MEAS-9)).',
      testFile: 'packages/core/test/dataprep/simulator-cast.test.ts',
    },
    {
      id: 'CFQ-DATAPREP-012',
      severity: RuleSeverity.ERROR,
      summary:
        'A cast Format or SubType is given where the public text does not apply it, or the FIXED sub type is given in a DataPrepConfiguration cast (measured (MEAS-9)).',
      testFile: 'packages/core/test/dataprep/simulator-cast.test.ts',
    },
    {
      id: 'CFQ-DATAPREP-013',
      severity: RuleSeverity.ERROR,
      summary:
        'The two columns of a DataPrepConfiguration join key have different types; the LogicalTableMap form accepts them (measured (MEAS-5)).',
      testFile: 'packages/core/test/dataprep/simulator-v2-join.test.ts',
    },
    {
      id: 'CFQ-DATAPREP-014',
      severity: RuleSeverity.ERROR,
      summary:
        "No schema is known for a source table (a parent dataset source whose InputColumns is empty is refused as a chain-level case), or options.inputSource is the physicalTableId of no single physical source of a chain that has at least one (matched on physicalTableId, never on a SourceTableMap key; unbound when the chain has none), or several physical sources are registered and none is named; also thrown by DataPrepV3Builder.parentDataSet() as a DataPrepStepError for a bound parent whose outputColumns() is empty (parent <sourceTableId> (<constructPath>) exposes no columns), the builder's one columns refusal; the builder's both-given refusal is a 005 shape refusal.",
      testFile: 'packages/core/test/dataprep/simulator-v3.test.ts',
    },
    {
      id: 'CFQ-DATAPREP-015',
      severity: RuleSeverity.ERROR,
      summary:
        'Two calculated columns of one chain share a ColumnId; the service would keep the first and ignore the second expression.',
      testFile: 'packages/core/test/dataprep/schema-state.test.ts',
    },
    {
      id: 'CFQ-DATAPREP-016',
      severity: RuleSeverity.ERROR,
      summary:
        'The chain is not a DataPrepV2 or DataPrepV3 of this package; a foreign IDataPrep implementation is not simulated.',
      testFile: 'packages/core/test/dataprep/simulator-v2-basic.test.ts',
    },
    {
      id: 'CFQ-DATAPREP-017',
      severity: RuleSeverity.ERROR,
      summary:
        'An Aggregate function has no recorded result type over its input column type (measured (MEAS-8) for COUNT, DISTINCT_COUNT, SUM, AVERAGE, MAX and MIN over INTEGER and DECIMAL, and LIST over STRING).',
      testFile: 'packages/core/test/dataprep/simulator-v3.test.ts',
    },
    {
      id: 'CFQ-DATAPREP-018',
      severity: RuleSeverity.ERROR,
      summary:
        'A step kind or an input column type has no measurement record, so the simulator does not model it (Pivot, Unpivot, a SEMISTRUCT parent column).',
      testFile: 'packages/core/test/dataprep/simulator-v3.test.ts',
    },
    {
      id: 'CFQ-DATAPREP-019',
      severity: RuleSeverity.ERROR,
      summary:
        'A FiltersStep carries no condition, or a FilterOperation sets zero or several condition members (measured (MEAS-10d)).',
      testFile: 'packages/core/test/dataprep/simulator-v3.test.ts',
    },
    {
      id: 'CFQ-DATAPREP-020',
      severity: RuleSeverity.ERROR,
      summary:
        'An InputColumn of a parent dataset source carries no Id, or repeats the Id of another InputColumn of that source (measured (MEAS-4)).',
      testFile: 'packages/core/test/dataprep/simulator-v3.test.ts',
    },
    {
      id: 'CFQ-DATAPREP-021',
      severity: RuleSeverity.ERROR,
      summary:
        'An appended column is in neither source or typed differently in the two, or a source column is not listed in AppendedColumns (docs reading (MEAS-8); a column that only one source holds is measured (MEAS-8d)).',
      testFile: 'packages/core/test/dataprep/simulator-v3.test.ts',
    },
    {
      id: 'CFQ-DATAPREP-022',
      severity: RuleSeverity.ERROR,
      summary:
        'A JoinStep ON column is the output name of an OutputColumnNameOverride on its own side; OnClause names the source column (measured (MEAS-6e)).',
      testFile: 'packages/core/test/dataprep/simulator-v3.test.ts',
    },
    {
      id: LEGACY_FIELD_RULE_ID,
      severity: RuleSeverity.ERROR,
      summary:
        'A legacy data preparation field accompanies a DataPrepConfiguration (measured (MEAS-4)).',
      testFile: 'packages/core/test/dataprep/v3-dataset-fields.test.ts',
    },
  ]) as RuleDocRow[];
}
