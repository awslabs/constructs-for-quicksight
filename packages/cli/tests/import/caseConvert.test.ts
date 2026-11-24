// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { apiToStruct, camelCase, MAP_MEMBERS } from '../../src/import/caseConvert';

describe('camelCase', () => {
  it.each([
    ['Name', 'name'],
    ['DataSetArn', 'dataSetArn'],
    ['KPIVisual', 'kpiVisual'],
    ['URLOperation', 'urlOperation'],
    ['S3Source', 's3Source'],
    ['SheetId', 'sheetId'],
    ['ID', 'id'],
    ['VPCConnectionProperties', 'vpcConnectionProperties'],
  ])('%s -> %s', (a, b) => expect(camelCase(a)).toBe(b));
});

describe('apiToStruct with a __proto__ key', () => {
  it('keeps an own __proto__ key with its converted value', () => {
    const out = apiToStruct(JSON.parse('{"__proto__":{"A":1},"Name":"n"}')) as Record<
      string,
      unknown
    >;
    expect(Object.keys(out)).toEqual(['__proto__', 'name']);
    expect(Object.getOwnPropertyDescriptor(out, '__proto__')!.value).toEqual({ a: 1 });
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
  });
});

describe('apiToStruct', () => {
  it('camelCases member names recursively through objects and arrays', () => {
    expect(
      apiToStruct({ Sheets: [{ SheetId: 's', Visuals: [{ KPIVisual: { VisualId: 'v' } }] }] }),
    ).toEqual({ sheets: [{ sheetId: 's', visuals: [{ kpiVisual: { visualId: 'v' } }] }] });
  });

  it('keeps the keys of map-typed members verbatim and converts their values', () => {
    const out = apiToStruct({
      PhysicalTableMap: { 'my-table-1': { RelationalTable: { Name: 'orders' } } },
      FieldFolders: { 'Sales/Core': { columns: ['a'] } },
    }) as Record<string, unknown>;
    expect(out).toEqual({
      physicalTableMap: { 'my-table-1': { relationalTable: { name: 'orders' } } },
      fieldFolders: { 'Sales/Core': { columns: ['a'] } },
    });
  });

  it('keeps nested map keys under DataPrepConfiguration', () => {
    const out = apiToStruct({
      DataPrepConfiguration: {
        TransformStepMap: { 'Step-A': { ProjectStep: { ProjectedColumns: ['x'] } } },
      },
    });
    expect(out).toEqual({
      dataPrepConfiguration: {
        transformStepMap: { 'Step-A': { projectStep: { projectedColumns: ['x'] } } },
      },
    });
  });

  it('renders Date values as ISO strings and leaves scalars alone', () => {
    expect(
      apiToStruct({
        CreatedTime: new Date('2026-10-22T10:00:00.000Z'),
        Count: 3,
        Flag: true,
        Nothing: null,
      }),
    ).toEqual({ createdTime: '2026-10-22T10:00:00.000Z', count: 3, flag: true, nothing: null });
  });

  it('lists the map-typed members', () => {
    expect([...MAP_MEMBERS].sort()).toEqual([
      'AggregationFunctionParameters',
      'DestinationTableMap',
      'FieldFolders',
      'LogicalTableMap',
      'PhysicalTableMap',
      'SourceTableMap',
      'TableMap',
      'TransformStepMap',
      'TypeParameters',
    ]);
  });
});
