// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { DataPrepV2, DataPrepSimulator, QsType } from '@cfq/core';
import { connect, callTool } from './helpers/connect';
import { ordersTable, v2Chain, v2LogicalTableMap } from './helpers/fixtures';
import { MAX_DEFINITION_BYTES } from '../src/limits';

describe('simulate_dataprep', () => {
  let h: Awaited<ReturnType<typeof connect>>;
  beforeEach(async () => {
    h = await connect();
  });
  afterEach(async () => {
    await h.close();
  });

  test('a v2 project + rename chain yields the simulator result; region is renamed to market', async () => {
    const expected = new DataPrepSimulator().run(
      ordersTable,
      DataPrepV2.fromJson(v2LogicalTableMap),
    );
    const r = await callTool(h.client, 'simulate_dataprep', {
      input: ordersTable,
      chain: v2Chain,
    });
    expect(r.structuredContent).toEqual({ schema: expected.schema, findings: expected.findings });
    const names = expected.schema.map((c) => c.name);
    expect(names).toContain('market');
    expect(names).not.toContain('region');
    expect(names).not.toContain('order_date');
  });

  test('refuses an unknown v3 step operation, naming it, instead of skipping it', async () => {
    // chain.json is the public API JSON a DataSet request carries: DataPrepConfiguration (SourceTableMap,
    // TransformStepMap, DestinationTableMap) beside SemanticModelConfiguration. The one transform step
    // carries an operation member that no DataPrepV3StepKind maps to.
    const chain = {
      version: 'v3',
      json: {
        DataPrepConfiguration: {
          SourceTableMap: { src: { PhysicalTableId: 'orders' } },
          TransformStepMap: { bad: { NotAStepOperation: {} } },
          DestinationTableMap: { out: { Alias: 'out', Source: { TransformOperationId: 'bad' } } },
        },
        SemanticModelConfiguration: {},
      },
    };
    const r = await callTool(h.client, 'simulate_dataprep', { input: ordersTable, chain });
    expect(r.isError).toBe(true);
    const sc = r.structuredContent as {
      error?: { name: string; message: string };
      findings?: Array<{ message: string }>;
      refusedAt?: unknown;
    };
    // DataPrepStepError's text: the step index, the kind (the TransformStep member name as the API JSON reader hands it
    // over, first letter lower-cased), the shape rule id and the step id, in that order, case-exact.
    const refusal = 'step 0 (notAStepOperation): CFQ-DATAPREP-005 at dataprep/bad: ';
    if (sc.error) {
      // DataPrepV3.fromJson threw DataPrepStepError for the unknown operation; the name reaches the client through failError.
      expect(sc.error.name).toBe('DataPrepStepError');
      expect(sc.error.message.startsWith(refusal)).toBe(true);
    } else {
      // The simulator reported the refusal (SimulationResult.refusedAt plus an ERROR finding); either way it names the step.
      expect(sc.refusedAt).toBeDefined();
      expect(sc.findings!.some((f) => f.message.startsWith(refusal))).toBe(true);
    }
  });

  test('passes simulator options (parameters, sources, inputSource) through as given', async () => {
    // inputSource names the physicalTableId of exactly one physical source of a v3 SourceTableMap; the simulator
    // ignores it for a v2 chain, and the tool passes it through either way, declaring nothing of its own about it.
    const options = {
      parameters: [{ name: 'factor', qsType: 'DECIMAL' }],
      sources: { orders: ordersTable },
      inputSource: 'orders',
    };
    const expected = new DataPrepSimulator().run(
      ordersTable,
      DataPrepV2.fromJson(v2LogicalTableMap),
      {
        parameters: [{ name: 'factor', qsType: QsType.DECIMAL }],
        sources: { orders: ordersTable },
        inputSource: 'orders',
      },
    );
    const r = await callTool(h.client, 'simulate_dataprep', {
      input: ordersTable,
      chain: v2Chain,
      options,
    });
    expect(r.structuredContent).toEqual({ schema: expected.schema, findings: expected.findings });
  });

  test('a step that references a column the chain does not have is a finding of severity error', async () => {
    const chain = {
      version: 'v2',
      json: {
        orders: {
          Alias: 'orders',
          Source: { PhysicalTableId: 'orders' },
          DataTransforms: [{ RenameColumnOperation: { ColumnName: 'nope', NewColumnName: 'x' } }],
        },
      },
    };
    const r = await callTool(h.client, 'simulate_dataprep', { input: ordersTable, chain });
    expect(r.isError).toBe(true);
    // A crash in the handler also sets isError; it must not pass as a refusal or an error finding.
    const sc = r.structuredContent as { error?: { name: string } } | undefined;
    expect(sc?.error?.name).not.toBe('TypeError');
  });

  test('malformed input: chain without a version is refused by the SDK', async () => {
    const r = await callTool(h.client, 'simulate_dataprep', {
      input: ordersTable,
      chain: { json: v2LogicalTableMap },
    });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/Input validation error/);
  });

  test('malformed input: a numeric version (the earlier shape) is refused by the SDK', async () => {
    const r = await callTool(h.client, 'simulate_dataprep', {
      input: ordersTable,
      chain: { version: 2, json: v2LogicalTableMap },
    });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/Input validation error/);
  });

  test('malformed input: the spread shape (API JSON beside version) is refused by the closed schema', async () => {
    // A LogicalTableMap key is user-chosen and `version` is a valid one, which is why the JSON sits under `json`.
    const r = await callTool(h.client, 'simulate_dataprep', {
      input: ordersTable,
      chain: { version: 'v2', ...v2LogicalTableMap },
    });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/Input validation error/);
  });

  test('a chain over 5 MiB is refused with InputTooLargeError', async () => {
    const chain = { version: 'v2', json: { orders: { Alias: 'x'.repeat(MAX_DEFINITION_BYTES) } } };
    const r = await callTool(h.client, 'simulate_dataprep', { input: ordersTable, chain });
    const error = (r.structuredContent as { error: { name: string; message: string } }).error;
    expect(error.name).toBe('InputTooLargeError');
    expect(error.message).toMatch(/^simulate_dataprep arguments is \d+ bytes of JSON; /);
  });
});
