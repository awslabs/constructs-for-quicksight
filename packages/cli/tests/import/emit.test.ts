// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { emitSource, tsLiteral, VISUAL_BUILDERS } from '../../src/import/emit';
import fixture from '../fixtures/responses/describe-dashboard-definition-200.json';

const described = {
  kind: 'dashboard' as const,
  id: fixture.DashboardId,
  name: fixture.Name,
  themeArn: fixture.ThemeArn,
  definition: fixture.Definition,
};

describe('tsLiteral', () => {
  it('emits identifier keys bare and other keys quoted, strings single-quoted and escaped', () => {
    expect(tsLiteral({ name: "O'Brien", 'my-table-1': 1, nested: { a: [true, null] } }, 0)).toBe(
      "{\n  name: 'O\\'Brien',\n  'my-table-1': 1,\n  nested: {\n    a: [\n      true,\n      null,\n    ],\n  },\n}",
    );
  });
  it('emits empty containers inline', () => {
    expect(tsLiteral({ a: [], b: {} }, 0)).toBe('{\n  a: [],\n  b: {},\n}');
  });
  it('escapes every control character and line terminator, so a CRLF SQL query emits a literal that compiles and reads back equal', () => {
    const ls = String.fromCharCode(0x2028);
    const ps = String.fromCharCode(0x2029);
    const sqlQuery = `SELECT *\r\nFROM orders\twhere x = 1${ls}-- note${ps}`;
    const out = tsLiteral({ sqlQuery }, 0);
    expect(out).toBe(
      "{\n  sqlQuery: 'SELECT *\\u000d\\nFROM orders\\u0009where x = 1\\u2028-- note\\u2029',\n}",
    );
    // The string literal alone (the object form above carries its own formatting newlines) holds no raw control or separator
    // character (a raw CR, LS or PS would end the literal), and it evaluates back to the original string.
    const literal = tsLiteral(sqlQuery, 0);
    expect(literal).toBe("'SELECT *\\u000d\\nFROM orders\\u0009where x = 1\\u2028-- note\\u2029'");
    expect(/[\u0000-\u001f]/.test(literal)).toBe(false);
    expect(literal.includes(ls) || literal.includes(ps)).toBe(false);
    expect(new Function(`return ${literal};`)()).toBe(sqlQuery);
    expect(new Function(`return ${out};`)()).toEqual({ sqlQuery });
  });
});

describe('emitSource', () => {
  it('emits a compilable dashboard app with the converted definition', () => {
    const src = emitSource(described);
    // The generated model reaches the barrel as the `generated` namespace only (core's index.ts), so the
    // emitted type is generated.DashboardVersionDefinition; a bare named import would not compile.
    expect(src).toContain("import { QuickSightApp, Dashboard, generated } from '@cfq/core';");
    expect(src).not.toContain('import type {');
    expect(src).toContain('as unknown as generated.DashboardVersionDefinition;');
    expect(src).toContain(
      "new Dashboard(app, 'sales-dash', {\n  resourceId: 'sales-dash',\n  name: 'Sales',\n  themeArn: 'arn:aws:quicksight::aws:theme/MIDNIGHT',\n  dataSets: [\n    {\n      identifier: 'Orders',\n      dataSetArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/orders-ds',\n    },\n  ],\n  definition,\n});",
    );
    expect(src).toContain('app.synth();');
    expect(src).toContain('dataSetIdentifierDeclarations: [');
    expect(src).toContain('kpiVisual: {');
  });

  it('declares dataSets per DataSetIdentifierDeclaration with the console identifier and the returned arn, and omits the member when there are none', () => {
    const two = {
      ...described,
      definition: {
        ...fixture.Definition,
        DataSetIdentifierDeclarations: [
          {
            Identifier: 'Orders',
            DataSetArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/orders-ds',
          },
          {
            Identifier: 'Returns',
            DataSetArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/returns-ds',
          },
        ],
      },
    };
    const src = emitSource(two);
    expect(src).toContain("identifier: 'Orders',");
    expect(src).toContain("identifier: 'Returns',");
    expect(src).toContain(
      "dataSetArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/returns-ds',",
    );
    expect(emitSource({ ...described, definition: { Sheets: [] } })).not.toContain('dataSets:');
  });

  it('names the builder for visuals that have one and says nothing for the rest', () => {
    const src = emitSource(described);
    expect(src).toContain('// builder: QsKpi');
    expect(src).toContain('// builder: QsTable');
    expect(src).not.toContain('// builder: undefined');
    expect(src.match(/\/\/ builder:/g)).toHaveLength(2);
    expect(VISUAL_BUILDERS.SankeyDiagramVisual).toBeUndefined();
  });

  it('is deterministic', () => {
    expect(emitSource(described)).toBe(emitSource(JSON.parse(JSON.stringify(described))));
  });

  it('uses the Analysis construct and AnalysisDefinition for analyses', () => {
    const src = emitSource({ ...described, kind: 'analysis', id: 'a1' });
    expect(src).toContain("import { QuickSightApp, Analysis, generated } from '@cfq/core';");
    expect(src).toContain('as unknown as generated.AnalysisDefinition;');
    expect(src).toContain("new Analysis(app, 'a1', {");
  });

  it('spreads dataset members as props for data sets', () => {
    const src = emitSource({
      kind: 'data-set',
      id: 'orders-ds',
      name: 'Orders',
      definition: {
        ImportMode: 'DIRECT_QUERY',
        PhysicalTableMap: { 'orders-pt': { RelationalTable: { Name: 'orders' } } },
      },
    });
    expect(src).toContain("import { QuickSightApp, DataSet } from '@cfq/core';");
    expect(src).toContain(
      "new DataSet(app, 'orders-ds', {\n  resourceId: 'orders-ds',\n  name: 'Orders',\n  importMode: 'DIRECT_QUERY',\n  physicalTableMap: {\n    'orders-pt': {",
    );
    expect(src).toContain('} as unknown as DataSetProps);');
  });
});
