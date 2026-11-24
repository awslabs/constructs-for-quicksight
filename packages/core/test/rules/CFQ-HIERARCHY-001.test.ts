// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_HIERARCHY_001 } from '../../src/rules/hierarchy/CFQ-HIERARCHY-001';
import { ctx, dashboard, sheet } from './fixtures';

type Body = { [key: string]: unknown };

function bar(o: {
  hierarchies?: unknown[];
  hierarchyId?: string;
  omitHierarchies?: boolean;
  columnName?: string;
}): { BarChartVisual: Body } {
  const field: Body = {
    FieldId: 'd',
    Column: { DataSetIdentifier: 'Orders', ColumnName: o.columnName ?? 'Order Date' },
  };
  if (o.hierarchyId) field.HierarchyId = o.hierarchyId;
  const body: Body = {
    VisualId: 'v1',
    ChartConfiguration: {
      FieldWells: { BarChartAggregatedFieldWells: { Category: [{ DateDimensionField: field }] } },
    },
  };
  if (!o.omitHierarchies) {
    body.ColumnHierarchies = o.hierarchies ?? [{ DateTimeHierarchy: { HierarchyId: 'h1' } }];
  }
  return { BarChartVisual: body };
}

const run = (v: unknown) =>
  CFQ_HIERARCHY_001.check(ctx(dashboard({ sheets: [sheet({ visuals: [v] })] })));

const FIELD_PATH =
  '/Sheets/0/Visuals/0/BarChartVisual/ChartConfiguration/FieldWells/BarChartAggregatedFieldWells/Category/0/DateDimensionField';

describe('CFQ-HIERARCHY-001 date hierarchies', () => {
  test('must-flag: a DateDimensionField with no HierarchyId', () => {
    expect(run(bar({}))).toEqual([
      expect.objectContaining({
        path: FIELD_PATH,
        message: "visual 'v1': DateDimensionField 'Order Date' has no HierarchyId",
      }),
    ]);
  });

  test('must-flag: a HierarchyId no hierarchy declares', () => {
    expect(run(bar({ hierarchyId: 'h9' }))[0].message).toBe(
      "visual 'v1': DateDimensionField 'Order Date' names HierarchyId 'h9', which the visual's ColumnHierarchies do not declare",
    );
  });

  test('must-flag: a duplicate DateTimeHierarchy', () => {
    const f = run(
      bar({
        hierarchyId: 'h1',
        hierarchies: [
          { DateTimeHierarchy: { HierarchyId: 'h1' } },
          { DateTimeHierarchy: { HierarchyId: 'h1' } },
        ],
      }),
    );
    expect(f).toEqual([
      expect.objectContaining({
        path: '/Sheets/0/Visuals/0/BarChartVisual/ColumnHierarchies/1/DateTimeHierarchy/HierarchyId',
        message: "visual 'v1': DateTimeHierarchy 'h1' is declared twice",
      }),
    ]);
  });

  test('must-flag: an id repeated across hierarchy kinds names the second kind', () => {
    const f = run(
      bar({
        hierarchyId: 'h1',
        hierarchies: [
          { DateTimeHierarchy: { HierarchyId: 'h1' } },
          { ExplicitHierarchy: { HierarchyId: 'h1', Columns: [] } },
        ],
      }),
    );
    expect(f).toEqual([
      expect.objectContaining({
        path: '/Sheets/0/Visuals/0/BarChartVisual/ColumnHierarchies/1/ExplicitHierarchy/HierarchyId',
        message: "visual 'v1': ExplicitHierarchy 'h1' is declared twice",
      }),
    ]);
  });

  test('must-flag: a ColumnHierarchies member that is not a list', () => {
    const v = bar({ hierarchyId: 'h1' });
    v.BarChartVisual.ColumnHierarchies = {};
    expect(run(v)).toEqual([
      expect.objectContaining({
        path: '/Sheets/0/Visuals/0/BarChartVisual/ColumnHierarchies',
        message: "visual 'v1': ColumnHierarchies is not a list; its hierarchies were not checked",
      }),
    ]);
  });

  test('must-flag: a long column name is cut to 200 characters with an ellipsis', () => {
    const message = run(bar({ columnName: 'x'.repeat(300) }))[0].message;
    expect(message).toContain(`'${'x'.repeat(197)}...'`);
    expect(message).not.toContain('x'.repeat(198));
  });

  test('must-flag: a field under a Credentials key is reported without its value', () => {
    const v = bar({ hierarchyId: 'h1' });
    v.BarChartVisual.Credentials = {
      DateDimensionField: { FieldId: 'c', Column: { ColumnName: 'secret-column' } },
    };
    const f = run(v);
    expect(f).toEqual([
      expect.objectContaining({
        path: '/Sheets/0/Visuals/0/BarChartVisual/Credentials/DateDimensionField',
        message: "visual 'v1': DateDimensionField '<redacted>' has no HierarchyId",
      }),
    ]);
    expect(f[0].message).not.toContain('secret-column');
  });

  test('must-not-flag: a declared hierarchy referenced by the field', () =>
    expect(run(bar({ hierarchyId: 'h1' }))).toEqual([]));

  test('must-not-flag: a field bound to an explicit hierarchy', () =>
    expect(
      run(
        bar({
          hierarchyId: 'h2',
          hierarchies: [{ ExplicitHierarchy: { HierarchyId: 'h2', Columns: [] } }],
        }),
      ),
    ).toEqual([]));

  test('must-not-flag: a visual with no ColumnHierarchies member is not checked', () =>
    expect(run(bar({ omitHierarchies: true }))).toEqual([]));
});
