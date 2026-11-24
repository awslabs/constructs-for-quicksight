// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as z from 'zod/v4';
import { QsType, ResourceType, RuleEngine, RuleSeverity } from '@cfq/core';
import type { ColumnSchema, RuleFinding } from '@cfq/core';
import { connect, callTool } from './helpers/connect';
import { smallDashboardDefinition } from './helpers/fixtures';
import { MAX_DEFINITION_BYTES } from '../src/limits';
import { InputValidationError, readDatasetSchemas } from '../src/tools/validate_definition';

/**
 * smallDashboardDefinition with the `${cfq:dataset:<identifier>}` placeholder in place of the real arn: the
 * one input whose findings DIFFER with and without datasetSchemas (CFQ-DATASET-004 flags a placeholder whose identifier
 * is no key of the supplied map; a supplied key makes it resolvable and silences CFQ-DATASET-008's unknown-schema row).
 */
const placeholderDashboardDefinition: { [key: string]: unknown } = {
  ...smallDashboardDefinition,
  DataSetIdentifierDeclarations: [{ Identifier: 'sales', DataSetArn: '${cfq:dataset:sales}' }],
};

const salesColumns: ColumnSchema[] = [
  { name: 'sales', qsType: QsType.DECIMAL },
  { name: 'region', qsType: QsType.STRING },
];
/** The same columns as the wire spells them (qsType as its string value). */
const salesColumnsWire = [
  { name: 'sales', qsType: 'DECIMAL' },
  { name: 'region', qsType: 'STRING' },
];

/** RunDefinitionOptions.datasetSchemas as the tool builds it: a null-prototype map, so the expected side is built the same way. */
function nullProtoMap(entries: { [identifier: string]: ColumnSchema[] }): {
  [identifier: string]: ColumnSchema[];
} {
  const out: { [identifier: string]: ColumnSchema[] } = Object.create(null);
  for (const key of Object.keys(entries)) out[key] = entries[key];
  return out;
}

const ruleIds = (findings: RuleFinding[]): string[] => findings.map((f) => f.ruleId);

describe('validate_definition', () => {
  let h: Awaited<ReturnType<typeof connect>>;
  beforeEach(async () => {
    h = await connect();
  });
  afterEach(async () => {
    await h.close();
  });

  test('returns exactly what RuleEngine.standard().runDefinition returns, wrapped as { findings }', async () => {
    const expected = RuleEngine.standard().runDefinition(
      ResourceType.DASHBOARD,
      'sales-dashboard',
      smallDashboardDefinition,
    );
    const r = await callTool(h.client, 'validate_definition', {
      resourceType: 'Dashboard',
      resourceId: 'sales-dashboard',
      definition: smallDashboardDefinition,
    });
    expect(r.structuredContent).toEqual({ findings: expected });
    for (const f of (r.structuredContent as { findings: unknown[] }).findings as Array<{
      [key: string]: unknown;
    }>) {
      expect(Object.keys(f).sort()).toEqual(['message', 'path', 'ruleId', 'severity']);
    }
    // isError is set exactly when a finding of severity ERROR exists.
    const hasError = expected.some((f) => f.severity === RuleSeverity.ERROR);
    expect(r.isError === true).toBe(hasError);
  });

  test('passes schema through as RunDefinitionOptions.schema when given', async () => {
    // Identity only: no rule of the current rule set reads RuleContext.schema (the engine passes it through and the
    // column rules read datasetSchemas by identifier), so no fixture can make the findings differ with and without it.
    const schema = [{ name: 'sales', qsType: 'DECIMAL' }];
    const expected = RuleEngine.standard().runDefinition(
      ResourceType.DASHBOARD,
      'sales-dashboard',
      smallDashboardDefinition,
      { schema: [{ name: 'sales', qsType: QsType.DECIMAL }] },
    );
    const r = await callTool(h.client, 'validate_definition', {
      resourceType: 'Dashboard',
      resourceId: 'sales-dashboard',
      definition: smallDashboardDefinition,
      schema,
    });
    expect(r.structuredContent).toEqual({ findings: expected });
  });

  test('passes datasetSchemas through as RunDefinitionOptions.datasetSchemas, keyed by DataSetIdentifier: the placeholder fixture reads differently with and without it', async () => {
    const engine = RuleEngine.standard();
    const without = engine.runDefinition(
      ResourceType.DASHBOARD,
      'sales-dashboard',
      placeholderDashboardDefinition,
    );
    const expected = engine.runDefinition(
      ResourceType.DASHBOARD,
      'sales-dashboard',
      placeholderDashboardDefinition,
      { datasetSchemas: nullProtoMap({ sales: salesColumns }) },
    );
    // The option changes the verdict: unsupplied, the placeholder's identifier is unknown (CFQ-DATASET-004, an error);
    // supplied, it is resolvable and no finding names it.
    expect(ruleIds(without)).toContain('CFQ-DATASET-004');
    expect(ruleIds(expected)).not.toContain('CFQ-DATASET-004');
    expect(expected).not.toEqual(without);
    const r = await callTool(h.client, 'validate_definition', {
      resourceType: 'Dashboard',
      resourceId: 'sales-dashboard',
      definition: placeholderDashboardDefinition,
      datasetSchemas: { sales: salesColumnsWire },
    });
    expect(r.structuredContent).toEqual({ findings: expected });
    expect(r.isError).not.toBe(true);
    const bare = await callTool(h.client, 'validate_definition', {
      resourceType: 'Dashboard',
      resourceId: 'sales-dashboard',
      definition: placeholderDashboardDefinition,
    });
    expect(bare.structuredContent).toEqual({ findings: without });
    expect(bare.isError).toBe(true);
  });

  test('a definition with only WARNING findings is not isError and still carries the findings', async () => {
    // smallDashboardDefinition with no schema: CFQ-DATASET-008 reports the unknown schema of 'sales' and CFQ-LAYOUT-005
    // the sheet's missing layout, both warnings; nothing errors.
    const expected = RuleEngine.standard().runDefinition(
      ResourceType.DASHBOARD,
      'sales-dashboard',
      smallDashboardDefinition,
    );
    expect(expected.length).toBeGreaterThan(0);
    expect(expected.every((f) => f.severity === RuleSeverity.WARNING)).toBe(true);
    const r = await callTool(h.client, 'validate_definition', {
      resourceType: 'Dashboard',
      resourceId: 'sales-dashboard',
      definition: smallDashboardDefinition,
    });
    expect(r.isError).not.toBe(true);
    expect(r.structuredContent).toEqual({ findings: expected });
    expect(r.content).toEqual([
      { type: 'text', text: JSON.stringify({ findings: expected }, null, 2) },
    ]);
  });

  test('readDatasetSchemas keeps an own __proto__ key and copies into a null-prototype map; z.record on the pinned zod drops that key', () => {
    const raw = JSON.parse('{"__proto__": [{"name": "a", "qsType": "STRING"}]}') as {
      [key: string]: unknown;
    };
    expect(Object.hasOwn(raw, '__proto__')).toBe(true); // JSON.parse makes it an own data property
    // The control this file's design rests on: zod 4.6.7's record parser skips an own __proto__ key.
    const viaRecord = z.record(z.string(), z.unknown()).parse(raw);
    expect(Object.hasOwn(viaRecord, '__proto__')).toBe(false);
    const out = readDatasetSchemas(raw)!;
    expect(Object.getPrototypeOf(out)).toBeNull();
    expect(Object.keys(out)).toEqual(['__proto__']);
    expect(Reflect.get(out, '__proto__')).toEqual([{ name: 'a', qsType: QsType.STRING }]);
    // A key the input never named is not an Object.prototype member on the map.
    expect((out as { [key: string]: unknown }).constructor).toBeUndefined();
    expect((out as { [key: string]: unknown }).toString).toBeUndefined();
    expect(readDatasetSchemas(undefined)).toBeUndefined();
  });

  test('readDatasetSchemas refuses a non-object, an empty key and a bad entry, naming the key', () => {
    expect(() => readDatasetSchemas([])).toThrow(InputValidationError);
    expect(() => readDatasetSchemas(null)).toThrow(InputValidationError);
    expect(() => readDatasetSchemas({ '': [] })).toThrow(/must not be empty/);
    expect(() => readDatasetSchemas({ sales: [{ name: '', qsType: 'STRING' }] })).toThrow(
      /datasetSchemas\["sales"\]: 0\.name/,
    );
    expect(() => readDatasetSchemas({ sales: 'not a list' })).toThrow(InputValidationError);
  });

  test('a datasetSchemas key of __proto__ reaches the engine as a known identifier (computed key, through the tool)', async () => {
    const definition = {
      ...smallDashboardDefinition,
      DataSetIdentifierDeclarations: [
        { Identifier: '__proto__', DataSetArn: '${cfq:dataset:__proto__}' },
      ],
    };
    const expected = RuleEngine.standard().runDefinition(
      ResourceType.DASHBOARD,
      'sales-dashboard',
      definition,
      { datasetSchemas: nullProtoMap({ ['__proto__']: salesColumns }) },
    );
    // The identifier is known, so CFQ-DATASET-004 does not flag the placeholder (true with and without that rule in the rule set).
    expect(ruleIds(expected)).not.toContain('CFQ-DATASET-004');
    const r = await callTool(h.client, 'validate_definition', {
      resourceType: 'Dashboard',
      resourceId: 'sales-dashboard',
      definition,
      datasetSchemas: { ['__proto__']: salesColumnsWire },
    });
    expect(r.structuredContent).toEqual({ findings: expected });
    expect(r.isError).not.toBe(true);
  });

  test('a placeholder naming constructor is unknown when no schema is supplied under that key', async () => {
    const definition = {
      ...smallDashboardDefinition,
      DataSetIdentifierDeclarations: [
        { Identifier: 'constructor', DataSetArn: '${cfq:dataset:constructor}' },
      ],
    };
    const expected = RuleEngine.standard().runDefinition(
      ResourceType.DASHBOARD,
      'sales-dashboard',
      definition,
      { datasetSchemas: nullProtoMap({ sales: salesColumns }) },
    );
    // `constructor` is no key of the map the tool builds (null prototype), so CFQ-DATASET-004 flags the placeholder.
    expect(ruleIds(expected)).toContain('CFQ-DATASET-004');
    const r = await callTool(h.client, 'validate_definition', {
      resourceType: 'Dashboard',
      resourceId: 'sales-dashboard',
      definition,
      datasetSchemas: { sales: salesColumnsWire },
    });
    expect(r.structuredContent).toEqual({ findings: expected });
    expect(r.isError).toBe(true);
  });

  test('a bad datasetSchemas entry is an isError result named InputValidationError, before the rules run', async () => {
    const r = await callTool(h.client, 'validate_definition', {
      resourceType: 'Dashboard',
      resourceId: 'sales-dashboard',
      definition: smallDashboardDefinition,
      datasetSchemas: { sales: [{ name: 'sales', qsType: 'NOT_A_TYPE' }] },
    });
    expect(r.isError).toBe(true);
    const error = (r.structuredContent as { error: { name: string; message: string } }).error;
    expect(error.name).toBe('InputValidationError');
    expect(error.message).toMatch(/^datasetSchemas\["sales"\]: 0\.qsType/);
    expect(r.content[0].text).toBe(error.message);
  });

  test('a definition whose top-level keys are camelCase gets the one CFQ-ENGINE-000 finding, passed through as any finding', async () => {
    // RuleEngine.runDefinition emits RuleEngine.ENGINE_RULE_ID alone and runs no rule; the wrapper adds nothing.
    const camel = { sheets: [] };
    const expected = RuleEngine.standard().runDefinition(ResourceType.DASHBOARD, 'x', camel);
    expect(expected.map((f) => f.ruleId)).toEqual([RuleEngine.ENGINE_RULE_ID]);
    const r = await callTool(h.client, 'validate_definition', {
      resourceType: 'Dashboard',
      resourceId: 'x',
      definition: camel,
    });
    expect(r.isError).toBe(true);
    expect(r.structuredContent).toEqual({ findings: expected });
  });

  test('malformed input: unknown resourceType is an isError result with the validation text', async () => {
    const r = await callTool(h.client, 'validate_definition', {
      resourceType: 'Widget',
      resourceId: 'x',
      definition: {},
    });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/Input validation error/);
  });

  test('malformed input: a missing resourceId is refused by the SDK', async () => {
    const r = await callTool(h.client, 'validate_definition', {
      resourceType: 'Dashboard',
      definition: smallDashboardDefinition,
    });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/Input validation error/);
  });

  test('malformed input: definition that is an array is refused before the rules run', async () => {
    const r = await callTool(h.client, 'validate_definition', {
      resourceType: 'Dashboard',
      resourceId: 'x',
      definition: [],
    });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/Input validation error/);
  });

  test('a definition over 5 MiB is refused with InputTooLargeError', async () => {
    const definition = { Sheets: [], Pad: 'x'.repeat(MAX_DEFINITION_BYTES) };
    const r = await callTool(h.client, 'validate_definition', {
      resourceType: 'Dashboard',
      resourceId: 'x',
      definition,
    });
    expect(r.isError).toBe(true);
    const error = (r.structuredContent as { error: { name: string; message: string } }).error;
    expect(error.name).toBe('InputTooLargeError');
    expect(error.message).toMatch(/^validate_definition arguments is \d+ bytes of JSON; /);
    // The isError rule: the one text content is the message byte for byte, no class-name prefix.
    expect(r.content).toHaveLength(1);
    expect(r.content[0].text).toBe(error.message);
  });
});
