// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { connect, callTool } from './helpers/connect';
import { ordersTable } from './helpers/fixtures';

type V3Body = { [key: string]: unknown };

/** A v3 chain (public API JSON) over the orders table: an import `a` and the step records given for the steps after it. */
function v3(steps: { [id: string]: V3Body }, destination: string, importAlias = 'a') {
  return {
    version: 'v3' as const,
    json: {
      DataPrepConfiguration: {
        SourceTableMap: { src: { PhysicalTableId: 'orders' } },
        TransformStepMap: {
          a: { ImportTableStep: { Alias: importAlias, Source: { SourceTableId: 'src' } } },
          ...steps,
        },
        DestinationTableMap: {
          out: { Alias: 'out', Source: { TransformOperationId: destination } },
        },
      },
      SemanticModelConfiguration: {},
    },
  };
}

describe('simulate_dataprep over recipes whose step shapes are wrong', () => {
  let h: Awaited<ReturnType<typeof connect>>;
  beforeEach(async () => {
    h = await connect();
  });
  afterEach(async () => {
    await h.close();
  });

  /** The tool's error for `chain`: the error name and message, or the first refusal finding when the simulator reported it. */
  async function refusal(chain: ReturnType<typeof v3>) {
    const r = await callTool(h.client, 'simulate_dataprep', { input: ordersTable, chain });
    expect(r.isError).toBe(true);
    const sc = r.structuredContent as {
      error?: { name: string; message: string };
      findings?: Array<{ ruleId: string; message: string }>;
    };
    return sc.error !== undefined
      ? { name: sc.error.name, text: sc.error.message }
      : { name: 'finding', text: `${sc.findings![0].ruleId}: ${sc.findings![0].message}` };
  }

  test('a null list entry of a step is a DataPrepStepError with the shape rule id, never an internal error', async () => {
    const out = await refusal(
      v3(
        {
          f: {
            FiltersStep: {
              Alias: 'f',
              Source: { TransformOperationId: 'a' },
              FilterOperations: [null],
            },
          },
        },
        'f',
      ),
    );
    expect(out.name).toBe('DataPrepStepError');
    expect(out.text).toContain('CFQ-DATAPREP-005');
    expect(out.text).toMatch(/not a list of maps/);
  });

  test('a filter operation whose only member is null reads as an empty operation, a finding for the no-condition rule', async () => {
    const out = await refusal(
      v3(
        {
          f: {
            FiltersStep: {
              Alias: 'f',
              Source: { TransformOperationId: 'a' },
              FilterOperations: [{ ConditionExpression: null }],
            },
          },
        },
        'f',
      ),
    );
    expect(out.name).toBe('finding');
    expect(out.text).toContain('CFQ-DATAPREP-019');
    expect(out.text).toContain('sets exactly one condition member; this one sets 0');
  });

  test.each([
    [
      'cast',
      'CastColumnTypesStep',
      'CastColumnTypeOperations',
      [{ ColumnName: null, NewColumnType: 'STRING' }],
    ],
    [
      'rename',
      'RenameColumnsStep',
      'RenameColumnOperations',
      [{ ColumnName: null, NewColumnName: 'x' }],
    ],
    [
      'rename new name',
      'RenameColumnsStep',
      'RenameColumnOperations',
      [{ ColumnName: 'sales', NewColumnName: null }],
    ],
  ])(
    'a null required member (%s) is a DataPrepStepError, never an internal error',
    async (_label, step, member, ops) => {
      const out = await refusal(
        v3(
          { f: { [step]: { Alias: 'f', Source: { TransformOperationId: 'a' }, [member]: ops } } },
          'f',
        ),
      );
      expect(out.name).toBe('DataPrepStepError');
      expect(out.text).toContain('CFQ-DATAPREP-005');
    },
  );

  test.each([
    [
      'aggregation function',
      'AggregateStep',
      {
        GroupByColumnNames: [],
        Aggregations: [{ NewColumnId: 'n', NewColumnName: 'n', AggregationFunction: null }],
      },
    ],
    [
      'pivoted labels',
      'PivotStep',
      {
        GroupByColumnNames: [],
        PivotConfiguration: { LabelColumnName: 'region', PivotedLabels: null },
        ValueColumnConfiguration: {},
      },
    ],
  ])(
    'a null required record member (%s) is a DataPrepStepError, never an internal error',
    async (_label, step, body) => {
      const out = await refusal(
        v3({ f: { [step]: { Alias: 'f', Source: { TransformOperationId: 'a' }, ...body } } }, 'f'),
      );
      expect(out.name).toBe('DataPrepStepError');
      expect(out.text).toContain('CFQ-DATAPREP-005');
    },
  );

  test('two steps that share an alias are refused naming both steps', async () => {
    const out = await refusal(
      v3(
        {
          b: {
            ProjectStep: {
              Alias: 'dup',
              Source: { TransformOperationId: 'a' },
              ProjectedColumns: ['sales'],
            },
          },
        },
        'b',
        'dup',
      ),
    );
    expect(out.name).toBe('DataPrepStepError');
    expect(out.text).toContain('CFQ-DATAPREP-005');
    expect(out.text).toMatch(/alias 'dup' is used by steps 'a' and 'b'/);
  });

  test('a cast to a type the API has no target for is refused with the shape rule id', async () => {
    const out = await refusal(
      v3(
        {
          c: {
            CastColumnTypesStep: {
              Alias: 'c',
              Source: { TransformOperationId: 'a' },
              CastColumnTypeOperations: [{ ColumnName: 'sales', NewColumnType: 'BIT' }],
            },
          },
        },
        'c',
      ),
    );
    expect(out.name).toBe('DataPrepStepError');
    expect(out.text).toContain('CFQ-DATAPREP-005');
    expect(out.text).toContain('BIT');
  });

  test('a join step whose right operand is not a step of the chain is refused naming it', async () => {
    const out = await refusal(
      v3(
        {
          j: {
            JoinStep: {
              Alias: 'j',
              LeftOperand: { TransformOperationId: 'a' },
              RightOperand: { TransformOperationId: 'ghost' },
              Type: 'LEFT',
              OnClause: '{region} = {region}',
            },
          },
        },
        'j',
      ),
    );
    expect(out.name).toBe('DataPrepStepError');
    expect(out.text).toContain("'ghost'");
  });
});
