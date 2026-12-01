// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ColumnType, DataRole, FormatHint } from '../../src/builders/field-ref';
import {
  DashboardDefinitionBuilder,
  DatasetMap,
  ISheetGenerator,
} from '../../src/builders/dashboard-definition';
import {
  DatasetDefinition,
  FilterControlType,
  FilterType,
} from '../../src/builders/dataset-definition';
import type { FilterSpec } from '../../src/builders/dataset-definition';
import { DashboardFamilyBuilder } from '../../src/builders/family-builder';
import type { ParameterSpec } from '../../src/builders/param-builder';
import { CalcFields, topologicalSort } from '../../src/builders/calc-fields';
import { OVERVIEW_SHEET_KEY } from '../../src/builders/filter-builder';
import { DuplicateSheetError } from '../../src/errors';
import type { SheetControlLayout as SheetControlLayoutStruct } from '../../src/generated';
import { OverviewSheet } from '../../src/builders/overview-sheet';
import { ParameterControlType, ParameterType } from '../../src/builders/parameter-ref';
import { BinaryOp, BinaryOperator, Field, Fn, Lit, Param } from '../../src/expr';
import { thrownBy } from '../expr/thrown-by';
import { ConditionalFormat } from '../../src/visuals/conditional';
import { ParameterControl, SheetControlLayout } from '../../src/visuals/controls';
import { QsKpi } from '../../src/visuals/kpi';
import { LayoutRef, QsGridLayout } from '../../src/visuals/layout';
import { QsSheet } from '../../src/visuals/sheet';
import { QsTable } from '../../src/visuals/tables';

// Every reference below is a raw column name (cost, goal, share, order_date); the friendly names
// (Ad Spend, Spend Goal, ...) are labels.
function sales(): DatasetDefinition {
  return (
    new DatasetDefinition({ name: 'Sales' })
      .column({
        name: 'order_date',
        columnType: ColumnType.DATETIME,
        friendlyName: 'Order Date',
        dataRole: DataRole.DIMENSION,
        description: 'd',
      })
      .column({
        name: 'brand',
        columnType: ColumnType.STRING,
        friendlyName: 'Brand',
        dataRole: DataRole.DIMENSION,
        description: 'd',
      })
      .column({
        name: 'cost',
        columnType: ColumnType.DECIMAL,
        friendlyName: 'Ad Spend',
        dataRole: DataRole.MEASURE,
        description: 'd',
        format: FormatHint.CURRENCY,
      })
      .column({
        name: 'goal',
        columnType: ColumnType.DECIMAL,
        friendlyName: 'Spend Goal',
        dataRole: DataRole.MEASURE,
        description: 'd',
      })
      // The level is omitted on purpose: a window call over an aggregate is allowed at the default
      // level only, and PRE_AGG or PRE_FILTER is refused by the expression checks.
      .calculatedField(
        'share',
        new BinaryOp(
          BinaryOperator.DIV,
          Fn.sum(new Field('cost')),
          Fn.sumOver(Fn.sum(new Field('cost')), []),
        ),
        { friendlyName: 'Spend Share', format: FormatHint.PERCENT },
      )
      .filterColumn({ column: 'brand', control: FilterControlType.DROPDOWN, title: 'Brand' })
      .filterTime({
        column: 'order_date',
        parameter: 'StartDate',
        defaultExpression: 'MAX({order_date})',
      })
  );
}
const summary: ISheetGenerator = {
  generate: (ds: DatasetMap) => {
    const s = ds.get('Sales');
    const kpi = new QsKpi({
      title: 'Spend',
      datasetId: s.identifier,
      value: s.field('cost').sum(),
      target: s.field('goal').sum(),
      conditionalFormatting: ConditionalFormat.comparisonUpDown('{a}>0', '{a}<0'),
      visualId: 'kpi-1',
    });
    const sheet = new QsSheet({
      name: 'Summary',
      visuals: [kpi],
      layout: new QsGridLayout().fullWidth(LayoutRef.visual(kpi), 4),
      sheetId: 'sheet-summary',
    });
    sheet.parameterControls = [
      ParameterControl.dropdown({
        controlId: 'period-ctrl',
        title: 'Period',
        sourceParameter: 'Period',
        values: ['W', 'M'],
      }),
    ];
    sheet.sheetControlLayouts = [SheetControlLayout.singleRow(['period-ctrl'])];
    return sheet;
  },
};
const detail: ISheetGenerator = {
  generate: (ds: DatasetMap) => {
    const s = ds.get('Sales');
    const table = new QsTable({
      title: 'By brand',
      datasetId: s.identifier,
      groupBy: [s.field('brand').dim()],
      values: [s.field('cost').sum(), s.field('share').raw()],
      sortColumn: 'cost',
      conditionalFormatting: [ConditionalFormat.inRange('share', '#2CAD00', 0.5)],
      visualId: 'tbl-1',
    });
    const sheet = new QsSheet({
      name: 'Detail',
      visuals: [table],
      layout: new QsGridLayout().fullWidth(LayoutRef.visual(table), 12),
      sheetId: 'sheet-detail',
    });
    sheet.scopeRangeFilter({
      datasetId: s.identifier,
      column: 'share',
      minimum: 0,
      includeMinimum: false,
    });
    return sheet;
  },
};
function salesDash(name: string): DashboardDefinitionBuilder {
  return new DashboardDefinitionBuilder(name)
    .title('Sales')
    .description('Sales performance')
    .datasets([sales()])
    .sheet({ name: 'sheet_summary', title: 'Summary', description: 'Totals' }, summary)
    .sheet({ name: 'sheet_detail', title: 'Detail', description: 'Rows' }, detail)
    .parameter({
      name: 'Period',
      control: ParameterControlType.DROPDOWN,
      values: ['W', 'M'],
      defaultValue: 'W',
    });
}
function roas(dash: DashboardDefinitionBuilder): DashboardDefinitionBuilder {
  return dash.calculatedField(
    'roas',
    new BinaryOp(BinaryOperator.MUL, Fn.sum(new Field('cost')), new Param('Multiplier')),
    { friendlyName: 'ROAS', datasetSource: 'Sales' },
  );
}
// A sheet with one KPI over the dashboard's first dataset.
function kpiSheet(
  sheetId: string,
  build?: (sheet: QsSheet, datasetId: string) => void,
): ISheetGenerator {
  return {
    generate: (ds: DatasetMap) => {
      const s = ds.first();
      const k = new QsKpi({
        title: 'x',
        datasetId: s.identifier,
        value: s.field('cost').sum(),
        visualId: 'k',
      });
      const sheet = new QsSheet({
        name: sheetId,
        visuals: [k],
        layout: new QsGridLayout().fullWidth(LayoutRef.visual(k), 4),
        sheetId,
      });
      build?.(sheet, s.identifier);
      return sheet;
    },
  };
}

test('an undeclared parameter read by a dashboard calculated field is refused by the field name', () => {
  const fb = new DashboardFamilyBuilder().dataset(sales()).dashboard(roas(salesDash('SalesDash')));
  // Multiplier is read by a dashboard field but not declared: refused by the name the field is
  // emitted under, never its label.
  expect(() => fb.buildDashboard('SalesDash')).toThrow(/'roas' reads \$\{Multiplier\}/);
});

test('with every parameter declared the definition carries sheets, filters, parameters, calculated fields, column configurations and controls', () => {
  const dash = roas(salesDash('SalesDash')).parameter({
    name: 'Multiplier',
    paramType: ParameterType.DECIMAL,
    defaultValue: '1',
  });
  const out = new DashboardFamilyBuilder()
    .dataset(sales())
    .dashboard(dash)
    .buildDashboard('SalesDash', {
      brandTitle: 'Example Co',
      dataSetArns: { Sales: 'arn:aws:quicksight:us-east-1:123456789012:dataset/sales' },
    });
  const d = out.definition;
  expect(d.dataSetIdentifierDeclarations).toEqual([
    { identifier: 'Sales', dataSetArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/sales' },
  ]);
  expect(d.sheets!.map((s) => s.name)).toEqual(['Overview', 'Summary', 'Detail']);
  expect(d.sheets![0].sheetId).toBe(OverviewSheet.SHEET_ID);
  // parameters: the dashboard's two plus the DateTime one the time filter injects
  expect(
    d.parameterDeclarations!.map(
      (p) =>
        (p.stringParameterDeclaration ??
          p.decimalParameterDeclaration ??
          p.dateTimeParameterDeclaration)!.name,
    ),
  ).toEqual(['Period', 'Multiplier', 'StartDate']);
  expect(d.parameterDeclarations![2].dateTimeParameterDeclaration!.defaultValues).toEqual({
    rollingDate: { expression: 'MAX({order_date})', dataSetIdentifier: 'Sales' },
  });
  // filters: brand group, time group, the detail sheet's scope group (named by the raw column it filters)
  expect(d.filterGroups!.map((g) => g.filterGroupId)).toEqual([
    'brand-all-group',
    'order-date-all-group',
    'scope-range-grp-share-sheet-detail',
  ]);
  // calculated fields in dependency order, each emitted under its name with raw references, plus the
  // KPI target alias named by the friendly name
  expect(d.calculatedFields!.map((c) => c.name)).toEqual(['share', 'Spend Goal', 'roas']);
  // an arithmetic operator renders with its own parentheses; an omitted level renders no third
  // argument and an empty partition list renders `[]`
  expect(d.calculatedFields![0].expression).toBe('(sum({cost}) / sumOver(sum({cost}), []))');
  expect(d.calculatedFields![1]).toEqual({
    dataSetIdentifier: 'Sales',
    name: 'Spend Goal',
    expression: '{goal}',
  });
  expect(d.columnConfigurations!.map((c) => c.column.columnName)).toEqual(['cost', 'share']);
  // controls: generated filter control + declared parameter control, the layout placing the declared one
  const summarySheet = d.sheets![1];
  expect(summarySheet.filterControls!.map((c) => c.crossSheet!.filterControlId)).toEqual([
    'brand-summary-control',
  ]);
  expect(
    summarySheet.parameterControls!.map(
      (c) => (c.dateTimePicker ?? c.dropdown)!.parameterControlId,
    ),
  ).toEqual(['startdate-summary-param-control', 'period-summary-param-control', 'period-ctrl']);
  expect(
    summarySheet.sheetControlLayouts![0].configuration.gridLayout!.elements.map((e) => e.elementId),
  ).toEqual(['period-ctrl']);
  // the KPI target alias changed the target column to the friendly-named field and kept the
  // comparison rules; the KPI value well keeps its raw column and gets a label
  const kpi = summarySheet.visuals![0].kpiVisual!;
  expect(
    kpi.chartConfiguration!.fieldWells!.values![0].numericalMeasureField!.column.columnName,
  ).toBe('cost');
  expect(
    kpi.chartConfiguration!.fieldWells!.targetValues![0].numericalMeasureField!.column.columnName,
  ).toBe('Spend Goal');
  expect(kpi.conditionalFormatting!.conditionalFormattingOptions).toHaveLength(4);
  // the table's conditional format was keyed by column and resolved to the field id; the field well
  // references the raw name and is labeled
  const table = d.sheets![2].visuals![0].tableVisual!;
  expect(table.conditionalFormatting!.conditionalFormattingOptions![0].cell!.fieldId).toBe(
    'share.val.1',
  );
  expect(
    table.chartConfiguration!.fieldOptions!.selectedFieldOptions!.find(
      (o) => o.fieldId === 'cost.val.1',
    )!.customLabel,
  ).toBe('Ad Spend');
  expect(out.formulaFileName).toMatch(/^salesdash-[0-9a-f]{12}\.json$/);
  expect(out.formulaPayload.dashboards[0].sheets).toEqual(['Summary', 'Detail']);
  // the overview's logo and widget have no explicit id: derived from the overview sheet id, their
  // keys (empty; the dashboard name) and ordinal 0, 12 hex each
  expect(
    d
      .sheets![0].visuals!.map((v) => v.customContentVisual!.visualId)
      .every((id) => /^[0-9a-f]{12}$/.test(id)),
  ).toBe(true);
  // a friendly name never enters a field well, a column identifier, a sort or an expression: every
  // column reference in the definition is a raw output name or a calculated field's name
  const referenced = new Set<string>();
  const walk = (o: unknown): void => {
    if (Array.isArray(o)) {
      o.forEach(walk);
      return;
    }
    if (o === null || typeof o !== 'object') {
      return;
    }
    const record = o as Record<string, unknown>;
    if (typeof record.columnName === 'string') {
      referenced.add(record.columnName);
    }
    Object.values(record).forEach(walk);
  };
  walk(d.sheets);
  walk(d.filterGroups);
  walk(d.columnConfigurations);
  walk(d.parameterDeclarations);
  const emitted = new Set([
    'order_date',
    'brand',
    'cost',
    'goal',
    ...d.calculatedFields!.map((c) => c.name),
  ]);
  expect([...referenced].filter((c) => !emitted.has(c)).sort()).toEqual([]);
  expect([...referenced]).not.toContain('Ad Spend');
  expect([...referenced]).not.toContain('Order Date');
  expect([...referenced]).not.toContain('Spend Share');
});

test('each build works on deep copies of the datasets: neither toDashboards() nor buildDashboard() leaks anything between dashboards, and the registered dataset is untouched', () => {
  const sales1 = sales();
  const probe: ISheetGenerator = {
    generate: (ds: DatasetMap) => {
      const s = ds.get('Sales');
      // dashboard A's field must not be visible to dashboard B's generator
      expect(s.hasField('roas')).toBe(false);
      // A value inside a copied filter object (toSpec() hands out the copy's own filter objects):
      // an element-shallow clone would carry it into the registered dataset, which the check at the
      // end of this test reads.
      (s.toSpec().filters[0] as { title?: string }).title = 'rewritten by B';
      const k = new QsKpi({
        title: 'x',
        datasetId: s.identifier,
        value: s.field('cost').sum(),
        visualId: 'k',
      });
      return new QsSheet({
        name: 'Probe',
        visuals: [k],
        layout: new QsGridLayout().fullWidth(LayoutRef.visual(k), 4),
        sheetId: 'sheet-probe',
      });
    },
  };
  // before ANY build: every build below rewrites a copied filter's title, so a shallow clone would
  // already show at the first assertion on this value
  const declared = JSON.stringify(sales1.toSpec().filters);
  const a = new DashboardDefinitionBuilder('A')
    .title('A')
    .description('x')
    .datasets([sales1])
    .sheet({ name: 'sheet_detail', title: 'Detail', description: 'd' }, detail)
    .parameter({ name: 'Multiplier', paramType: ParameterType.DECIMAL, defaultValue: '1' });
  roas(a);
  const b = new DashboardDefinitionBuilder('B')
    .title('B')
    .description('x')
    .datasets([sales1])
    .sheet({ name: 'sheet_probe', title: 'Probe', description: 'd' }, probe);
  const outs = new DashboardFamilyBuilder()
    .dataset(sales1)
    .dashboard(a)
    .dashboard(b)
    .toDashboards();
  expect(outs.map((o) => o.name)).toEqual(['A', 'B']);
  expect(outs[0].definition.calculatedFields!.map((c) => c.name)).toEqual(['share', 'roas']);
  // B emits no 'roas'
  expect(outs[1].definition.calculatedFields!.map((c) => c.name)).toEqual(['share']);
  // the registered dataset never learned A's field
  expect(sales1.hasField('roas')).toBe(false);
  // a second build reads the same
  expect(
    new DashboardFamilyBuilder()
      .dataset(sales1)
      .dashboard(a)
      .dashboard(b)
      .toDashboards()
      .map((o) => o.definition),
  ).toEqual(outs.map((o) => o.definition));
  // buildDashboard clones too: A by name, then B by name on the same builder; the probe generator
  // inside B throws if A's field reached it
  const fb = new DashboardFamilyBuilder().dataset(sales1).dashboard(a).dashboard(b);
  const first = fb.buildDashboard('A');
  const second = fb.buildDashboard('B');
  expect(first.definition).toEqual(outs[0].definition);
  expect(second.definition).toEqual(outs[1].definition);
  // B emits no 'roas' after A was built by name
  expect(second.definition.calculatedFields!.map((c) => c.name)).toEqual(['share']);
  expect(sales1.hasField('roas')).toBe(false);
  // the copies are deep: B's generator rewrote a copied filter's title on every build above (and
  // twice more here), and the registered dataset's filter still reads as declared
  fb.buildDashboard('A');
  fb.toDashboards();
  expect(sales1.toSpec().filters[0].title).toBe('Brand');
  expect(JSON.stringify(sales1.toSpec().filters)).toBe(declared);
});

test('refuses a user sheet keyed with the generated overview key, and a repeated sheet id across the dashboard', () => {
  const dup = (sheetId: string): ISheetGenerator => kpiSheet(sheetId);
  const keyed = new DashboardDefinitionBuilder('D')
    .title('T')
    .description('x')
    .datasets([sales()])
    .sheet({ name: OVERVIEW_SHEET_KEY, title: 'Mine', description: 'd' }, detail);
  let caught: unknown;
  try {
    new DashboardFamilyBuilder().dataset(sales()).dashboard(keyed).buildDashboard('D');
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(DuplicateSheetError);
  expect(caught).toMatchObject({
    name: 'DuplicateSheetError',
    sheetKey: 'sheet_auto_overview',
    sheetId: undefined,
  });
  expect((caught as Error).message).toMatch(
    /^dashboard 'D': sheet key 'sheet_auto_overview' is the generated overview's key; a user sheet cannot take it/,
  );
  const twoIds = new DashboardDefinitionBuilder('D')
    .title('T')
    .description('x')
    .datasets([sales()])
    .sheet({ name: 'sheet_a', title: 'A', description: 'd' }, dup('sheet-same'))
    .sheet({ name: 'sheet_b', title: 'B', description: 'd' }, dup('sheet-same'));
  try {
    new DashboardFamilyBuilder().dataset(sales()).dashboard(twoIds).buildDashboard('D');
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(DuplicateSheetError);
  expect(caught).toMatchObject({ sheetId: 'sheet-same', sheetKey: undefined });
  expect((caught as Error).message).toMatch(
    /sheet id 'sheet-same' is used by sheets 'sheet_a' and 'sheet_b'/,
  );
  const overviewId = new DashboardDefinitionBuilder('D')
    .title('T')
    .description('x')
    .datasets([sales()])
    .sheet({ name: 'sheet_a', title: 'A', description: 'd' }, dup(OverviewSheet.SHEET_ID));
  expect(() =>
    new DashboardFamilyBuilder().dataset(sales()).dashboard(overviewId).buildDashboard('D'),
  ).toThrow(
    /sheet id 'sheet-overview-generated' is used by sheets 'sheet_auto_overview' and 'sheet_a'/,
  );
  expect(() =>
    new DashboardFamilyBuilder().dataset(sales()).dashboard(overviewId).buildDashboard('D'),
  ).toThrow(DuplicateSheetError);
});

test('without dataSetArns the identifier declaration carries the dataset placeholder, never an ARN', () => {
  const dash = new DashboardDefinitionBuilder('D')
    .title('T')
    .description('x')
    .datasets([sales()])
    .sheet({ name: 'sheet_detail', title: 'Detail', description: 'd' }, detail);
  const d = new DashboardFamilyBuilder()
    .dataset(sales())
    .dashboard(dash)
    .buildDashboard('D').definition;
  expect(d.dataSetIdentifierDeclarations).toEqual([
    { identifier: 'Sales', dataSetArn: '${cfq:dataset:Sales}' },
  ]);
  expect(d.dataSetIdentifierDeclarations[0].dataSetArn.startsWith('arn:')).toBe(false);
});

test('a dashboard calculated field that reads a reference its dataset cannot resolve is refused by name, before any sheet is generated', () => {
  const bad = new DashboardDefinitionBuilder('D')
    .title('T')
    .description('x')
    .datasets([sales()])
    .sheet({ name: 'sheet_detail', title: 'Detail', description: 'd' }, detail)
    // a friendly name resolves nothing; the dataset outputs `cost`
    .calculatedField('bad', new Field('Ad Spend'), { friendlyName: 'Bad', datasetSource: 'Sales' });
  expect(() =>
    new DashboardFamilyBuilder().dataset(sales()).dashboard(bad).buildDashboard('D'),
  ).toThrow(
    /Dashboard 'D': 1 calculated field\(s\) read a reference its dataset cannot resolve: 'bad' reads \{Ad Spend\}/,
  );
  // a column, the dataset's own calculated field and another dashboard field on the same dataset
  // all resolve, by name
  const ok = new DashboardDefinitionBuilder('D')
    .title('T')
    .description('x')
    .datasets([sales()])
    .sheet({ name: 'sheet_detail', title: 'Detail', description: 'd' }, detail)
    .calculatedField('a', new BinaryOp(BinaryOperator.ADD, new Field('cost'), new Field('share')), {
      friendlyName: 'A',
      datasetSource: 'Sales',
    })
    .calculatedField('b', new BinaryOp(BinaryOperator.MUL, new Field('a'), Lit.numValue(2)), {
      friendlyName: 'B',
      datasetSource: 'Sales',
    });
  expect(
    new DashboardFamilyBuilder()
      .dataset(sales())
      .dashboard(ok)
      .buildDashboard('D')
      .definition.calculatedFields!.map((c) => c.name),
  ).toEqual(['share', 'a', 'b']);
});

test("a dashboard calculated field named like a KPI target alias is never dropped silently: on the alias's own dataset it is an output name and blocks the alias; on another dataset the repeated name is refused", () => {
  const same = new DashboardDefinitionBuilder('D')
    .title('T')
    .description('x')
    .datasets([sales()])
    .sheet({ name: 'sheet_summary', title: 'S', description: 'd' }, summary)
    .parameter({ name: 'Period', control: ParameterControlType.DROPDOWN, values: ['W', 'M'] })
    // the name the alias for target `goal` (friendly 'Spend Goal') would take
    .calculatedField(
      'Spend Goal',
      new BinaryOp(BinaryOperator.MUL, new Field('goal'), Lit.numValue(2)),
      {
        friendlyName: 'Goal x2',
        datasetSource: 'Sales',
      },
    );
  const d = new DashboardFamilyBuilder()
    .dataset(sales())
    .dashboard(same)
    .buildDashboard('D').definition;
  // the user's field, not an alias: the dashboard field is in the shadow set
  expect(d.calculatedFields!.map((c) => c.name)).toEqual(['share', 'Spend Goal']);
  expect(d.calculatedFields![1].expression).toBe('({goal} * 2)');
  // no alias, so the target keeps its raw column
  expect(
    d.sheets![1].visuals![0].kpiVisual!.chartConfiguration!.fieldWells!.targetValues![0]
      .numericalMeasureField!.column.columnName,
  ).toBe('goal');
  const orders = new DatasetDefinition({ name: 'Orders' }).column({
    name: 'qty',
    columnType: ColumnType.INTEGER,
    friendlyName: 'Qty',
    dataRole: DataRole.MEASURE,
    description: 'd',
  });
  const other = new DashboardDefinitionBuilder('D')
    .title('T')
    .description('x')
    .datasets([sales(), orders])
    .sheet({ name: 'sheet_summary', title: 'S', description: 'd' }, summary)
    .parameter({ name: 'Period', control: ParameterControlType.DROPDOWN, values: ['W', 'M'] })
    // the same name on ANOTHER dataset: the alias for Sales is made, and a drop-if-seen check would
    // have lost the user's field
    .calculatedField('Spend Goal', new Field('qty'), {
      friendlyName: 'Order goal',
      datasetSource: 'Orders',
    });
  expect(() =>
    new DashboardFamilyBuilder()
      .dataset(sales())
      .dataset(orders)
      .dashboard(other)
      .buildDashboard('D'),
  ).toThrow(
    /Dashboard 'D': calculated field 'Spend Goal' repeats the name of a field the datasets or the KPI target aliases emit/,
  );
});

test('refuses a MIN/MAX rolling date over a dashboard calculated field', () => {
  const dash = new DashboardDefinitionBuilder('D')
    .title('T')
    .description('x')
    .datasets([sales()])
    .sheet({ name: 'sheet_detail', title: 'Detail', description: 'd' }, detail)
    .parameter({
      name: 'Anchor',
      paramType: ParameterType.DATETIME,
      defaultExpression: 'MAX({share})',
      defaultDataset: 'Sales',
    });
  expect(() =>
    new DashboardFamilyBuilder().dataset(sales()).dashboard(dash).buildDashboard('D'),
  ).toThrow(
    /'share' is not a column of dataset 'Sales' \(a rolling date reads the dataset's own columns, never a calculated field of the analysis\)/,
  );
});

test('refuses a parameter control id used twice and a control reading an undeclared parameter', () => {
  const twice = kpiSheet('sheet-two', (sheet) => {
    sheet.parameterControls = [
      ParameterControl.dropdown({
        controlId: 'period-ctrl',
        title: 'P',
        sourceParameter: 'Nope',
        values: ['a'],
      }),
    ];
  });
  const dash = new DashboardDefinitionBuilder('D')
    .title('T')
    .description('x')
    .datasets([sales()])
    .sheet({ name: 'sheet_summary', title: 'S', description: 'd' }, summary)
    .sheet({ name: 'sheet_two', title: 'Two', description: 'd' }, twice)
    .parameter({ name: 'Period', values: ['W', 'M'], control: ParameterControlType.DROPDOWN })
    .parameter({ name: 'Multiplier', paramType: ParameterType.DECIMAL });
  expect(() =>
    new DashboardFamilyBuilder().dataset(sales()).dashboard(dash).buildDashboard('D'),
  ).toThrow(
    /parameter control id 'period-ctrl' is used on sheet 'sheet_summary' and again on sheet 'sheet_two'/,
  );
  const undeclared = new DashboardDefinitionBuilder('D')
    .title('T')
    .description('x')
    .datasets([sales()])
    .sheet({ name: 'sheet_two', title: 'Two', description: 'd' }, twice)
    .parameter({ name: 'Multiplier', paramType: ParameterType.DECIMAL });
  expect(() =>
    new DashboardFamilyBuilder().dataset(sales()).dashboard(undeclared).buildDashboard('D'),
  ).toThrow(/control 'period-ctrl' reads parameter 'Nope', which the dashboard does not declare/);
});

test('refuses a scope filter group id repeated across sheets', () => {
  const scoped = (sheetId: string): ISheetGenerator =>
    kpiSheet(sheetId, (sheet, datasetId) => {
      sheet.scopeRangeFilter({ datasetId, column: 'cost', minimum: 0, filterId: 'same-scope' });
    });
  const dash = new DashboardDefinitionBuilder('D')
    .title('T')
    .description('x')
    .datasets([sales()])
    .sheet({ name: 'sheet_a', title: 'A', description: 'd' }, scoped('sheet-a'))
    .sheet({ name: 'sheet_b', title: 'B', description: 'd' }, scoped('sheet-b'));
  expect(() =>
    new DashboardFamilyBuilder().dataset(sales()).dashboard(dash).buildDashboard('D'),
  ).toThrow(/scope filter groups \["same-scope-grp"\] appear more than once/);
});

test('a shared plain filter is refused when a dataset that did not declare it holds a dashboard field of that name', () => {
  const region = { column: 'region', filterType: FilterType.CATEGORY };
  const measure = {
    name: 'cost',
    columnType: ColumnType.DECIMAL,
    friendlyName: 'Cost',
    dataRole: DataRole.MEASURE,
    description: 'd',
  };
  const declaring = (name: string): DatasetDefinition =>
    new DatasetDefinition({ name })
      .column(measure)
      .column({
        name: 'region',
        columnType: ColumnType.STRING,
        friendlyName: 'Region',
        dataRole: DataRole.DIMENSION,
        description: 'd',
      })
      .filterColumn(region);
  const orders = declaring('Orders');
  const returns = new DatasetDefinition({ name: 'Returns' }).column(measure);
  const dash = new DashboardDefinitionBuilder('D')
    .title('T')
    .description('x')
    .datasets([orders, declaring('Sales'), returns])
    .sheet({ name: 'sheet_main', title: 'Main', description: 'd' }, kpiSheet('sheet-main'))
    .calculatedField('region', Fn.sum(new Field('cost')), {
      friendlyName: 'Region total',
      datasetSource: 'Returns',
    });
  const family = new DashboardFamilyBuilder()
    .dataset(orders)
    .dataset(declaring('Sales'))
    .dataset(returns)
    .dashboard(dash);
  expect(() => family.buildDashboard('D')).toThrow(
    /ALL_DATASETS would also filter \["Returns"\], which have a field named 'region' but did not declare the filter/,
  );
});

test('calculated field dataset resolution: declared source, sole dataset, or refusal', () => {
  const orders = new DatasetDefinition({ name: 'Orders' }).column({
    name: 'qty',
    columnType: ColumnType.INTEGER,
    friendlyName: 'Qty',
    dataRole: DataRole.MEASURE,
    description: 'd',
  });
  const dash = new DashboardDefinitionBuilder('D')
    .title('T')
    .description('x')
    .datasets([sales(), orders])
    .sheet({ name: 'sheet_detail', title: 'Detail', description: 'd' }, detail)
    .calculatedField('x', new Field('Qty'), { friendlyName: 'X' });
  expect(() =>
    new DashboardFamilyBuilder()
      .dataset(sales())
      .dataset(orders)
      .dashboard(dash)
      .buildDashboard('D'),
  ).toThrow(
    /calculated field 'x' has no datasetSource and the dashboard has 2 datasets \["Orders","Sales"\]. Declare datasetSource on the field/,
  );
  const bad = new DashboardDefinitionBuilder('D')
    .title('T')
    .description('x')
    .datasets([sales()])
    .sheet({ name: 'sheet_detail', title: 'Detail', description: 'd' }, detail)
    .calculatedField('x', new Field('Qty'), { friendlyName: 'X', datasetSource: 'Nope' });
  expect(() =>
    new DashboardFamilyBuilder().dataset(sales()).dashboard(bad).buildDashboard('D'),
  ).toThrow(
    /declares datasetSource='Nope', which matches none of the dashboard's datasets \["Sales"\]/,
  );
});

test('CalcFields: fields are emitted under their names with the expression as written; topological order follows those names', () => {
  const view = { Sales: { ...sales().toSpec(), filters: [] } };
  const fields = CalcFields.fromDatasets(view);
  // no raw-to-friendly rename: the dataset outputs `cost`, and 'Spend Share' is the field's label;
  // the parentheses are the arithmetic operator's own and the window call is at the default level
  expect(fields[0]).toEqual({
    dataSetIdentifier: 'Sales',
    name: 'share',
    expression: '(sum({cost}) / sumOver(sum({cost}), []))',
  });
  const sorted = topologicalSort([
    { def: { name: 'b', friendlyName: 'B', expression: '{a} + 1' }, datasetId: 'ds' },
    { def: { name: 'a', friendlyName: 'A', expression: '{col}' }, datasetId: 'ds' },
  ]);
  expect(sorted.map((s) => s.def.name)).toEqual(['a', 'b']);
  // {A} names no field (a friendly name is not a reference), so no dependency: name order
  expect(
    topologicalSort([
      { def: { name: 'b', friendlyName: 'B', expression: '{A} + 1' }, datasetId: 'ds' },
      { def: { name: 'a', friendlyName: 'A', expression: '{col}' }, datasetId: 'ds' },
    ]).map((s) => s.def.name),
  ).toEqual(['a', 'b']);
  expect(() =>
    CalcFields.checkParameters(
      [{ dataSetIdentifier: 'ds', name: 'f', expression: "ifelse(${P} = 1, 1, 0) + '${Q}'" }],
      [],
      'D',
    ),
  ).toThrow(
    /Dashboard 'D': 1 calculated field\(s\) read a parameter the dashboard does not declare: 'f' reads \$\{P\}. Declared parameters: none/,
  );
  expect(() =>
    CalcFields.checkParameters(
      [{ dataSetIdentifier: 'ds', name: 'f', expression: '${P}' }],
      ['P'],
      'D',
    ),
  ).not.toThrow();
});

test('topologicalSort reads no reference inside a comment: a field named there is no dependency, and a field that names itself there is no cycle', () => {
  // Were the comment read, a would depend on b and come after it.
  for (const expression of ['{col} // {b}', '{col} /* was {b} */']) {
    expect(
      topologicalSort([
        { def: { name: 'a', friendlyName: 'A', expression }, datasetId: 'ds' },
        { def: { name: 'b', friendlyName: 'B', expression: '{col}' }, datasetId: 'ds' },
      ]).map((s) => s.def.name),
    ).toEqual(['a', 'b']);
  }
  expect(
    topologicalSort([
      { def: { name: 'a', friendlyName: 'A', expression: '{col} // {a}' }, datasetId: 'ds' },
    ]).map((s) => s.def.name),
  ).toEqual(['a']);
});

/** The message of the Error that `run` throws; the row fails when it throws none. */
function refusalOf(run: () => unknown): string {
  const thrown = thrownBy(run);
  expect(thrown).toBeInstanceOf(Error);
  return (thrown as Error).message;
}

test('checkParameters reads the $name and $aws:name forms: an aws: name is reported with a note that no declaration can hold it, and a $name passes once declared', () => {
  // A dashboard declares a parameter under a name of letters and digits only (CFQ-PARAMS-002), so no declaration can hold an
  // aws: name: the report says so, and its advice is to stop reading the name. Whether the service supplies an aws: name to a
  // calculated field on its own is not confirmed; the read is reported until it is.
  const readsAws = {
    dataSetIdentifier: 'ds',
    name: 'f',
    expression: 'ifelse($aws:user = 1, 1, 0)',
  };
  const readsName = { dataSetIdentifier: 'ds', name: 'g', expression: '$p * 2' };
  expect(refusalOf(() => CalcFields.checkParameters([readsAws], [], 'D'))).toBe(
    "Dashboard 'D': 1 calculated field(s) read a parameter the dashboard does not declare: 'f' reads ${aws:user} (an aws: name; no parameter declaration can hold it). Declared parameters: none. An aws: name cannot be declared; stop reading it.",
  );
  // beside a name that can be declared, the advice to declare stays and says that it does not cover the aws: name
  expect(refusalOf(() => CalcFields.checkParameters([readsAws, readsName], [], 'D'))).toBe(
    "Dashboard 'D': 2 calculated field(s) read a parameter the dashboard does not declare: 'f' reads ${aws:user} (an aws: name; no parameter declaration can hold it); 'g' reads ${p}. Declared parameters: none. Declare the parameter on the dashboard or a dataset, or stop reading it (an aws: name cannot be declared).",
  );
  const readsBoth = { dataSetIdentifier: 'ds', name: 'h', expression: '$aws:user + $p' };
  expect(refusalOf(() => CalcFields.checkParameters([readsBoth], [], 'D'))).toBe(
    "Dashboard 'D': 1 calculated field(s) read a parameter the dashboard does not declare: 'h' reads ${aws:user} (an aws: name; no parameter declaration can hold it), ${p}. Declared parameters: none. Declare the parameter on the dashboard or a dataset, or stop reading it (an aws: name cannot be declared).",
  );
  // a failure that reads no aws: name has the message it always had
  expect(refusalOf(() => CalcFields.checkParameters([readsName], [], 'D'))).toBe(
    "Dashboard 'D': 1 calculated field(s) read a parameter the dashboard does not declare: 'g' reads ${p}. Declared parameters: none. Declare the parameter on the dashboard or a dataset, or stop reading it.",
  );
  const readsUser = { dataSetIdentifier: 'ds', name: 'f', expression: 'ifelse($user = 1, 1, 0)' };
  expect(() =>
    CalcFields.checkParameters([readsUser, readsName], ['user', 'p'], 'D'),
  ).not.toThrow();
  // A comment is not code: a parameter named only inside one is not read.
  expect(() =>
    CalcFields.checkParameters(
      [{ dataSetIdentifier: 'ds', name: 'f', expression: '${P} + 1 // was ${Q}' }],
      ['P'],
      'D',
    ),
  ).not.toThrow();
});

test('checkParameters reads a parameter that follows a literal holding a comment opener, and reads nothing inside the literal', () => {
  // A hyperlink: the // inside the URL literal is text and opens no comment, so ${Region} after it is read; {id} is a column.
  const hyperlink = "concat('https://example.com/?r=', ${Region}, {id})";
  const reads = (expression: string) =>
    refusalOf(() =>
      CalcFields.checkParameters([{ dataSetIdentifier: 'ds', name: 'link', expression }], [], 'D'),
    );
  const READS_REGION =
    "Dashboard 'D': 1 calculated field(s) read a parameter the dashboard does not declare: 'link' reads ${Region}. Declared parameters: none. Declare the parameter on the dashboard or a dataset, or stop reading it.";
  expect(reads(hyperlink)).toBe(READS_REGION);
  // the same with the literal ending in a slash right before its closing quote
  expect(reads("concat('https://x/', ${Region}, {id})")).toBe(READS_REGION);
  // a block-comment opener inside a literal hides nothing after it either, and a $name inside a literal is text
  expect(reads("concat('/* $Other', ${Region}, {id})")).toBe(READS_REGION);
  expect(() =>
    CalcFields.checkParameters(
      [{ dataSetIdentifier: 'ds', name: 'link', expression: hyperlink }],
      ['Region'],
      'D',
    ),
  ).not.toThrow();
});

const costColumn = {
  name: 'cost',
  columnType: ColumnType.DECIMAL,
  friendlyName: 'Cost',
  dataRole: DataRole.MEASURE,
  description: 'd',
};
function costDataset(name: string, identifier?: string): DatasetDefinition {
  return new DatasetDefinition({ name, identifier }).column(costColumn);
}
// A one-sheet dashboard over the given datasets (none: it never calls .datasets()).
function dashOf(
  datasets: DatasetDefinition[] | undefined,
  generator: ISheetGenerator = kpiSheet('sheet-main'),
): DashboardDefinitionBuilder {
  const d = new DashboardDefinitionBuilder('D').title('T').description('x');
  if (datasets) {
    d.datasets(datasets);
  }
  return d.sheet({ name: 'sheet_main', title: 'Main', description: 'd' }, generator);
}

test('two datasets that share an identifier are refused, naming both datasets and the identifier', () => {
  const a = costDataset('A', 'ds');
  const b = costDataset('B', 'ds');
  expect(() =>
    new DashboardFamilyBuilder()
      .dataset(a)
      .dataset(b)
      .dashboard(dashOf([a, b]))
      .buildDashboard('D'),
  ).toThrow(/Dashboard 'D': datasets 'A' and 'B' share the identifier 'ds'/);
  // distinct identifiers build
  const c = costDataset('B', 'ds-b');
  expect(() =>
    new DashboardFamilyBuilder()
      .dataset(a)
      .dataset(c)
      .dashboard(dashOf([a, c]))
      .buildDashboard('D'),
  ).not.toThrow();
});

test('a dashboard calculated field named like a column, a joined column or a dataset calculated field of its dataset is refused by name; the same field name twice on one dataset too', () => {
  const field = (dash: DashboardDefinitionBuilder, name: string) =>
    dash.calculatedField(name, new Field('goal'), { friendlyName: 'Dup', datasetSource: 'Sales' });
  const build = (ds: DatasetDefinition, dash: DashboardDefinitionBuilder) =>
    new DashboardFamilyBuilder().dataset(ds).dashboard(dash).buildDashboard('D');
  expect(() => build(sales(), field(dashOf([sales()], detail), 'cost'))).toThrow(
    /Dashboard 'D': 1 calculated field\(s\) cannot be emitted under their name: 'cost' repeats the name of an output column of dataset 'Sales'/,
  );
  const withNet = sales().datasetCalculatedField('net', new Field('goal'), { friendlyName: 'Net' });
  expect(() => build(withNet, field(dashOf([withNet], detail), 'net'))).toThrow(
    /'net' repeats the name of an output column of dataset 'Sales'/,
  );
  const twice = field(field(dashOf([sales()], detail), 'extra'), 'extra');
  expect(() => build(sales(), twice)).toThrow(
    /'extra' is declared more than once on dataset 'Sales'/,
  );
  // a field with a new name builds, and a name the dataset's analysis-level field has is refused by name too
  expect(() => build(sales(), field(dashOf([sales()], detail), 'extra'))).not.toThrow();
  expect(() => build(sales(), field(dashOf([sales()], detail), 'share'))).toThrow(
    /Dashboard 'D': 1 calculated field\(s\) cannot be emitted under their name: 'share' repeats the name of a calculated field of dataset 'Sales'/,
  );
});

test('a dashboard field that reads its own name is reported by what is wrong: the dataset field it repeats, else a self-reference, never a cycle', () => {
  const build = (dash: DashboardDefinitionBuilder, ds: DatasetDefinition = sales()) =>
    new DashboardFamilyBuilder().dataset(ds).dashboard(dash).buildDashboard('D');
  const reads = (name: string) =>
    new BinaryOp(BinaryOperator.MUL, new Field(name), Lit.numValue(100));
  // share = {share} * 100 on a dataset whose analysis-level field is named share
  const repeat = dashOf([sales()], detail).calculatedField('share', reads('share'), {
    friendlyName: 'Share',
    datasetSource: 'Sales',
  });
  expect(() => build(repeat)).toThrow(
    /'share' repeats the name of a calculated field of dataset 'Sales' \(its expression reads \{share\}, which is that dataset's field, not the dashboard field itself\)/,
  );
  expect(() => build(repeat)).not.toThrow(/dependency cycle/);
  // a name no dataset field has: a self-reference, named as one
  const selfish = dashOf([sales()], detail).calculatedField('selfish', reads('selfish'), {
    friendlyName: 'Selfish',
    datasetSource: 'Sales',
  });
  expect(() => build(selfish)).toThrow(
    /'selfish' reads itself \(\{selfish\}\); a field cannot read its own value/,
  );
  expect(() => build(selfish)).not.toThrow(/dependency cycle/);
});

test('the dashboard field refusals write a reference the way the expression does: a closing brace in its name is escaped', () => {
  // This library writes a closing brace inside a name as \}, so a refusal writes a
  // reference that way; the field name it quotes first is written as given.
  const build = (dash: DashboardDefinitionBuilder, ds: DatasetDefinition = sales()) =>
    new DashboardFamilyBuilder().dataset(ds).dashboard(dash).buildDashboard('D');
  const reads = (name: string) =>
    new BinaryOp(BinaryOperator.MUL, new Field(name), Lit.numValue(100));
  // a reference the field's dataset cannot resolve
  const missing = dashOf([sales()], detail).calculatedField('bad', new Field('a}b'), {
    friendlyName: 'Bad',
    datasetSource: 'Sales',
  });
  expect(() => build(missing)).toThrow(
    "Dashboard 'D': 1 calculated field(s) read a reference its dataset cannot resolve: 'bad' reads {a\\}b}.",
  );
  // a field that reads its own name, which no field of its dataset has
  const selfish = dashOf([sales()], detail).calculatedField('a}b', reads('a}b'), {
    friendlyName: 'Odd',
    datasetSource: 'Sales',
  });
  expect(() => build(selfish)).toThrow(
    "'a}b' reads itself ({a\\}b}); a field cannot read its own value",
  );
  // a field named like an output column of its dataset, whose expression reads that column
  const withOdd = sales().column({
    name: 'a}b',
    columnType: ColumnType.DECIMAL,
    friendlyName: 'Odd',
    dataRole: DataRole.MEASURE,
    description: 'd',
  });
  const repeat = dashOf([withOdd], detail).calculatedField('a}b', reads('a}b'), {
    friendlyName: 'Odd times 100',
    datasetSource: 'Sales',
  });
  expect(() => build(repeat, withOdd)).toThrow(
    "'a}b' repeats the name of an output column of dataset 'Sales' (its expression reads {a\\}b}, which is that dataset's field, not the dashboard field itself)",
  );
});

test('one field name put on two datasets is refused naming both datasets, before either field is checked against the wrong one', () => {
  const orders = costDataset('Orders');
  const field = (dash: DashboardDefinitionBuilder, source: string) =>
    dash.calculatedField('x', new Field('cost'), {
      friendlyName: `X ${source}`,
      datasetSource: source,
    });
  const dash = field(field(dashOf([sales(), orders], detail), 'Sales'), 'Orders');
  expect(() =>
    new DashboardFamilyBuilder()
      .dataset(sales())
      .dataset(orders)
      .dashboard(dash)
      .buildDashboard('D'),
  ).toThrow(
    /Dashboard 'D': 1 calculated field name\(s\) are declared on more than one dataset: 'x' is declared on datasets 'Sales' and 'Orders'/,
  );
  // distinct names on the two datasets build
  const fine = dashOf([sales(), orders], detail)
    .calculatedField('x', new Field('cost'), { friendlyName: 'X', datasetSource: 'Sales' })
    .calculatedField('y', new Field('cost'), { friendlyName: 'Y', datasetSource: 'Orders' });
  expect(() =>
    new DashboardFamilyBuilder()
      .dataset(sales())
      .dataset(orders)
      .dashboard(fine)
      .buildDashboard('D'),
  ).not.toThrow();
});

test('a parameter control id equal to a filter control id is refused on the same sheet and across sheets, naming the sheet', () => {
  const clash = (controlId: string): ISheetGenerator =>
    kpiSheet(controlId, (sheet) => {
      sheet.parameterControls = [
        ParameterControl.dropdown({
          controlId,
          title: 'P',
          sourceParameter: 'Period',
          values: ['W'],
        }),
      ];
    });
  // the Brand filter control of sheet_summary is 'brand-summary-control'
  const same = new DashboardDefinitionBuilder('D')
    .title('T')
    .description('x')
    .datasets([sales()])
    .sheet({ name: 'sheet_summary', title: 'S', description: 'd' }, clash('brand-summary-control'))
    .parameter({ name: 'Period' });
  expect(() =>
    new DashboardFamilyBuilder().dataset(sales()).dashboard(same).buildDashboard('D'),
  ).toThrow(
    /parameter control id 'brand-summary-control' on sheet 'sheet_summary' is also a filter control id on the same sheet; the service rejects a control id used twice/,
  );
  // a parameter control on an earlier sheet meets the filter control of a later one
  const cross = new DashboardDefinitionBuilder('D')
    .title('T')
    .description('x')
    .datasets([sales()])
    .sheet({ name: 'sheet_a', title: 'A', description: 'd' }, clash('brand-b-control'))
    .sheet({ name: 'sheet_b', title: 'B', description: 'd' }, kpiSheet('sheet-b'))
    .parameter({ name: 'Period' });
  expect(() =>
    new DashboardFamilyBuilder().dataset(sales()).dashboard(cross).buildDashboard('D'),
  ).toThrow(
    /parameter control id 'brand-b-control' on sheet 'sheet_a' is also a filter control id on sheet 'sheet_b'/,
  );
});

test('a values link, a dynamic default or a default column naming a dataset the dashboard does not hold is refused by name', () => {
  const build = (p: Parameters<DashboardDefinitionBuilder['parameter']>[0]) =>
    new DashboardFamilyBuilder()
      .dataset(sales())
      .dashboard(dashOf([sales()], detail).parameter(p))
      .buildDashboard('D');
  expect(() =>
    build({
      name: 'Brand',
      control: ParameterControlType.DROPDOWN,
      valuesFrom: { dataset: 'Salez', column: 'brand' },
    }),
  ).toThrow(
    /Parameter 'Brand': valuesFrom names dataset 'Salez', which is not one of the dashboard's datasets \["Sales"\]/,
  );
  expect(() =>
    build({
      name: 'Brand',
      dynamic: { dataset: 'Salez', column: 'brand' },
      dynamicUserNameColumn: 'login',
    }),
  ).toThrow(/Parameter 'Brand': dynamic names dataset 'Salez'/);
  // the right name builds, with the link to the dataset's identifier
  const ok = build({
    name: 'Brand',
    control: ParameterControlType.DROPDOWN,
    valuesFrom: { dataset: 'Sales', column: 'brand' },
  });
  const linked = ok.definition
    .sheets!.flatMap((s) => s.parameterControls ?? [])
    .find((c) => c.dropdown?.sourceParameterName === 'Brand')!;
  expect(linked.dropdown!.selectableValues).toEqual({
    linkToDataSetColumn: { dataSetIdentifier: 'Sales', columnName: 'brand' },
  });
});

test('a parameter declared by two sources is refused when the specs differ, naming both, and is one declaration when they are the same', () => {
  const region = {
    name: 'Region',
    control: ParameterControlType.DROPDOWN,
    values: ['EU', 'US'],
  };
  const build = (ds: DatasetDefinition, dash: DashboardDefinitionBuilder) =>
    new DashboardFamilyBuilder().dataset(ds).dashboard(dash).buildDashboard('D');
  // a dataset DateTime and a dashboard String of one name: neither is dropped
  expect(() =>
    build(
      sales().parameter({ name: 'Window', paramType: ParameterType.DATETIME }),
      dashOf([sales()], detail).parameter({ name: 'Window' }),
    ),
  ).toThrow(
    /Dashboard 'D': parameter 'Window' is declared by the dashboard and by dataset 'Sales' with different specs \(paramType\)/,
  );
  // different value lists
  const withUs = sales().parameter(region);
  expect(() =>
    build(withUs, dashOf([sales()], detail).parameter({ ...region, values: ['EU'] })),
  ).toThrow(
    /parameter 'Region' is declared by the dashboard and by dataset 'Sales' with different specs \(values\)/,
  );
  // identical specs make one declaration and one control per sheet
  const same = sales().parameter(region);
  const out = build(same, dashOf([same], detail).parameter(region)).definition;
  const named = (out.parameterDeclarations ?? []).filter(
    (p) => p.stringParameterDeclaration?.name === 'Region',
  );
  expect(named).toHaveLength(1);
  const controls = out.sheets!.flatMap((s) => s.parameterControls ?? []);
  expect(controls.filter((c) => c.dropdown?.sourceParameterName === 'Region')).toHaveLength(1);
  // two datasets whose filters bind one undeclared parameter with different defaults
  const orders = new DatasetDefinition({ name: 'Orders' })
    .column({
      name: 'order_date',
      columnType: ColumnType.DATETIME,
      friendlyName: 'Order Date',
      dataRole: DataRole.DIMENSION,
      description: 'd',
    })
    .column(costColumn)
    .filterTime({ column: 'order_date', parameter: 'StartDate' });
  const both = new DashboardDefinitionBuilder('D')
    .title('T')
    .description('x')
    .datasets([sales(), orders])
    .sheet({ name: 'sheet_detail', title: 'Detail', description: 'd' }, detail);
  expect(() =>
    new DashboardFamilyBuilder()
      .dataset(sales())
      .dataset(orders)
      .dashboard(both)
      .buildDashboard('D'),
  ).toThrow(
    /parameter 'StartDate' is declared by the filter on dataset 'Orders' and by the filter on dataset 'Sales' with different specs \(defaultDataset, defaultExpression\)/,
  );
});

test('multi and multiSelect agree: a dropdown with no setting is a single-valued parameter with a single-select control, and only an explicit multiSelect makes both multi', () => {
  const dash = dashOf([sales()], kpiSheet('sheet-main')).parameter({
    name: 'Period',
    control: ParameterControlType.DROPDOWN,
    values: ['W', 'M'],
  });
  const d = new DashboardFamilyBuilder()
    .dataset(sales())
    .dashboard(dash)
    .buildDashboard('D').definition;
  const decl = d.parameterDeclarations!.find(
    (p) => p.stringParameterDeclaration?.name === 'Period',
  )!;
  expect(decl.stringParameterDeclaration!.parameterValueType).toBe('SINGLE_VALUED');
  const control = d
    .sheets!.flatMap((s) => s.parameterControls ?? [])
    .find((c) => c.dropdown?.sourceParameterName === 'Period')!;
  expect(control.dropdown!.typeProp).toBe('SINGLE_SELECT');
  // multi on both sides when asked
  const multi = dashOf([sales()], kpiSheet('sheet-main')).parameter({
    name: 'Period',
    control: ParameterControlType.DROPDOWN,
    values: ['W', 'M'],
    multiSelect: true,
  });
  const m = new DashboardFamilyBuilder()
    .dataset(sales())
    .dashboard(multi)
    .buildDashboard('D').definition;
  expect(
    m.parameterDeclarations!.find((p) => p.stringParameterDeclaration?.name === 'Period')!
      .stringParameterDeclaration!.parameterValueType,
  ).toBe('MULTI_VALUED');
  expect(
    m
      .sheets!.flatMap((x) => x.parameterControls ?? [])
      .find((c) => c.dropdown?.sourceParameterName === 'Period')!.dropdown!.typeProp,
  ).toBe('MULTI_SELECT');
});

test('a parameter one source leaves single and another makes multi is refused naming both sources; the same explicit setting twice is one declaration', () => {
  const period = {
    name: 'Period',
    control: ParameterControlType.DROPDOWN,
    values: ['W', 'M'],
  };
  const build = (ds: DatasetDefinition, dash: DashboardDefinitionBuilder) =>
    new DashboardFamilyBuilder().dataset(ds).dashboard(dash).buildDashboard('D');
  const bare = sales().parameter(period);
  expect(() =>
    build(bare, dashOf([bare], kpiSheet('sheet-main')).parameter({ ...period, multiSelect: true })),
  ).toThrow(
    /parameter 'Period' is declared by the dashboard and by dataset 'Sales' with different specs \(multiSelect\)/,
  );
  const multiDs = sales().parameter({ ...period, multiSelect: true });
  expect(() => build(multiDs, dashOf([multiDs], kpiSheet('sheet-main')).parameter(period))).toThrow(
    /parameter 'Period' is declared by the dashboard and by dataset 'Sales' with different specs \(multiSelect\)/,
  );
  // agreeing explicit settings are one declaration, whether spelled multiSelect or the deprecated multi
  const both = build(
    multiDs,
    dashOf([multiDs], kpiSheet('sheet-main')).parameter({ ...period, multi: true }),
  ).definition;
  const named = (both.parameterDeclarations ?? []).filter(
    (p) => p.stringParameterDeclaration?.name === 'Period',
  );
  expect(named).toHaveLength(1);
  expect(named[0].stringParameterDeclaration!.parameterValueType).toBe('MULTI_VALUED');
});

test('a parameter a filter binds: a declared single parameter and a filter that leaves multiSelect to its default build single, a filter that sets single outright against a multi declaration is refused, and an undeclared one is declared single', () => {
  const brand = { name: 'Brand', values: ['a', 'b'], control: ParameterControlType.DROPDOWN };
  const bound = (filter: FilterSpec): DatasetDefinition =>
    costDataset('Sales')
      .column({
        name: 'brand',
        columnType: ColumnType.STRING,
        friendlyName: 'Brand',
        dataRole: DataRole.DIMENSION,
        description: 'd',
      })
      .filterColumn({
        column: 'brand',
        control: FilterControlType.DROPDOWN,
        title: 'Brand',
        parameter: 'Brand',
        ...filter,
      });
  const out = (ds: DatasetDefinition, declared?: ParameterSpec) => {
    const dash = dashOf([ds]);
    if (declared) {
      dash.parameter(declared);
    }
    return new DashboardFamilyBuilder().dataset(ds).dashboard(dash).buildDashboard('D').definition;
  };
  const declaration = (d: ReturnType<typeof out>) =>
    d.parameterDeclarations!.find((p) => p.stringParameterDeclaration?.name === 'Brand')!
      .stringParameterDeclaration!;
  const controls = (d: ReturnType<typeof out>) =>
    d
      .sheets!.flatMap((s) => s.parameterControls ?? [])
      .filter((c) => c.dropdown?.sourceParameterName === 'Brand');
  // declared single (the default) and a filter that leaves multiSelect alone: single on both sides
  const single = out(bound({}), brand);
  expect(declaration(single).parameterValueType).toBe('SINGLE_VALUED');
  expect(controls(single).length).toBeGreaterThan(0);
  for (const c of controls(single)) {
    expect(c.dropdown!.typeProp).toBe('SINGLE_SELECT');
  }
  // declared multi against a Dropdown filter: refused whatever the filter says about multiSelect, naming the parameter, the source,
  // the dataset and the control the filter layer makes, because that control is single-select
  const multiRefusal =
    /Dashboard 'D': parameter 'Brand' is declared multi-valued by the dashboard, and the filter on dataset 'Sales' that binds it makes a single-select Dropdown control/;
  const multi = { ...brand, multiSelect: true };
  expect(() => out(bound({ multiSelect: false }), multi)).toThrow(multiRefusal);
  expect(() => out(bound({}), multi)).toThrow(multiRefusal);
  expect(() => out(bound({ multiSelect: true }), multi)).toThrow(multiRefusal);
  expect(() => out(bound({}), { ...brand, multi: true })).toThrow(multiRefusal);
  // a List filter control is single-select too
  expect(() =>
    out(bound({ control: FilterControlType.LIST }), {
      ...brand,
      control: ParameterControlType.LIST,
      multiSelect: true,
    }),
  ).toThrow(/makes a single-select List control/);
  // declared single and a filter that says single: nothing to reconcile
  expect(() => out(bound({ multiSelect: false }), brand)).not.toThrow();
  // an undeclared parameter a Category dropdown filter binds is declared single, as before the multi default
  const synthesized = out(bound({}));
  expect(declaration(synthesized).parameterValueType).toBe('SINGLE_VALUED');
  expect(declaration(synthesized).name).toBe('Brand');
  for (const c of controls(synthesized)) {
    expect(c.dropdown!.typeProp).toBe('SINGLE_SELECT');
  }
});

test('the same link spelled with its members in another order is one spec: member order never decides a refusal, a real difference still does', () => {
  const build = (ds: DatasetDefinition, dash: DashboardDefinitionBuilder) =>
    new DashboardFamilyBuilder().dataset(ds).dashboard(dash).buildDashboard('D').definition;
  const base = {
    name: 'Brand',
    control: ParameterControlType.DROPDOWN,
  };
  const forward = { dataset: 'Sales', column: 'brand' };
  const reversed = { column: 'brand', dataset: 'Sales' };
  const ds = sales().parameter({ ...base, valuesFrom: reversed });
  const one = build(
    ds,
    dashOf([ds], kpiSheet('sheet-main')).parameter({ ...base, valuesFrom: forward }),
  );
  expect(
    (one.parameterDeclarations ?? []).filter((p) => p.stringParameterDeclaration?.name === 'Brand'),
  ).toHaveLength(1);
  // the same holds for a dynamic default
  const dyn = { dynamicUserNameColumn: 'login' };
  const dsDyn = sales().parameter({ name: 'Owner', dynamic: reversed, ...dyn });
  expect(() =>
    build(
      dsDyn,
      dashOf([dsDyn], kpiSheet('sheet-main')).parameter({
        name: 'Owner',
        dynamic: forward,
        ...dyn,
      }),
    ),
  ).not.toThrow();
  // a different column is a real difference
  expect(() =>
    build(
      ds,
      dashOf([ds], kpiSheet('sheet-main')).parameter({
        ...base,
        valuesFrom: { dataset: 'Sales', column: 'order_date' },
      }),
    ),
  ).toThrow(
    /parameter 'Brand' is declared by the dashboard and by dataset 'Sales' with different specs \(valuesFrom\)/,
  );
});

test('a rolling-date default names its dataset by name or identifier, and the dashboard check agrees with the declaration', () => {
  const orders = new DatasetDefinition({ name: 'Orders', identifier: 'orders-ds' })
    .column(costColumn)
    .column({
      name: 'order_date',
      columnType: ColumnType.DATETIME,
      friendlyName: 'Order Date',
      dataRole: DataRole.DIMENSION,
      description: 'd',
    });
  const start = (defaultDataset: string) => ({
    name: 'Start',
    paramType: ParameterType.DATETIME,
    defaultExpression: 'MAX({order_date})',
    defaultDataset,
  });
  const build = (defaultDataset: string) =>
    new DashboardFamilyBuilder()
      .dataset(orders)
      .dashboard(dashOf([orders], kpiSheet('sheet-main')).parameter(start(defaultDataset)))
      .buildDashboard('D').definition;
  for (const ref of ['Orders', 'orders-ds']) {
    const decl = build(ref).parameterDeclarations!.find(
      (p) => p.dateTimeParameterDeclaration?.name === 'Start',
    )!.dateTimeParameterDeclaration!;
    expect(decl.defaultValues!.rollingDate!.dataSetIdentifier).toBe('orders-ds');
  }
  expect(() => build('Ordres')).toThrow(
    /Parameter 'Start': defaultDataset names dataset 'Ordres', which is not one of the dashboard's datasets \["Orders"\]/,
  );
});

test('a dataset named by its name in one declaration and by its identifier in the other is one spec, for every member that names a dataset', () => {
  const build = (ds: DatasetDefinition, dash: DashboardDefinitionBuilder) =>
    new DashboardFamilyBuilder().dataset(ds).dashboard(dash).buildDashboard('D').definition;
  const byName = { dataset: 'Sales', column: 'brand' };
  const byId = { dataset: 'sales-ds', column: 'brand' };
  const count = (d: ReturnType<typeof build>, name: string) =>
    (d.parameterDeclarations ?? []).filter((p) => p.stringParameterDeclaration?.name === name)
      .length;
  // a dataset whose name and identifier differ
  const linked = (): DatasetDefinition =>
    costDataset('Sales', 'sales-ds').column({
      name: 'order_date',
      columnType: ColumnType.DATETIME,
      friendlyName: 'Order Date',
      dataRole: DataRole.DIMENSION,
      description: 'd',
    });
  const ds = linked().parameter({
    name: 'Brand',
    control: ParameterControlType.DROPDOWN,
    valuesFrom: byName,
  });
  expect(
    count(
      build(
        ds,
        dashOf([ds], kpiSheet('sheet-main')).parameter({
          name: 'Brand',
          control: ParameterControlType.DROPDOWN,
          valuesFrom: byId,
        }),
      ),
      'Brand',
    ),
  ).toBe(1);
  const dyn = { dynamicUserNameColumn: 'login' };
  const dsDyn = linked().parameter({ name: 'Owner', dynamic: byName, ...dyn });
  expect(
    count(
      build(
        dsDyn,
        dashOf([dsDyn], kpiSheet('sheet-main')).parameter({ name: 'Owner', dynamic: byId, ...dyn }),
      ),
      'Owner',
    ),
  ).toBe(1);
  // an Integer parameter's defaultFromColumn
  const year = (dataset: string) => ({
    name: 'Year',
    paramType: ParameterType.INTEGER,
    defaultFromColumn: { dataset, column: 'year', stringColumn: 'label' },
  });
  const dsYear = linked().parameter(year('Sales'));
  expect(() =>
    build(dsYear, dashOf([dsYear], kpiSheet('sheet-main')).parameter(year('sales-ds'))),
  ).not.toThrow();
  // a rolling date's defaultDataset
  const start = (defaultDataset: string) => ({
    name: 'Start',
    paramType: ParameterType.DATETIME,
    defaultExpression: 'MAX({order_date})',
    defaultDataset,
  });
  const dsStart = linked().parameter(start('Sales'));
  expect(() =>
    build(dsStart, dashOf([dsStart], kpiSheet('sheet-main')).parameter(start('sales-ds'))),
  ).not.toThrow();
  // a different dataset or column is still a real difference
  expect(() =>
    build(
      ds,
      dashOf([ds], kpiSheet('sheet-main')).parameter({
        name: 'Brand',
        control: ParameterControlType.DROPDOWN,
        valuesFrom: { dataset: 'sales-ds', column: 'order_date' },
      }),
    ),
  ).toThrow(/with different specs \(valuesFrom\)/);
});

test('a rolling-date default whose dataset name equals another dataset identifier is not read as ambiguous by the rolling-date check, and a refusal names the value written', () => {
  const dated = (name: string, identifier: string) =>
    new DatasetDefinition({ name, identifier }).column(costColumn).column({
      name: 'order_date',
      columnType: ColumnType.DATETIME,
      friendlyName: 'Order Date',
      dataRole: DataRole.DIMENSION,
      description: 'd',
    });
  // dataset A is called 'a-ds'; dataset B has the identifier 'a-ds'
  const a = dated('a-ds', 'first-ds');
  const b = dated('B', 'a-ds');
  const start = (defaultDataset: string) => ({
    name: 'Start',
    paramType: ParameterType.DATETIME,
    defaultExpression: 'MAX({order_date})',
    defaultDataset,
  });
  const build = (defaultDataset: string) =>
    new DashboardFamilyBuilder()
      .dataset(a)
      .dataset(b)
      .dashboard(dashOf([a, b], kpiSheet('sheet-main')).parameter(start(defaultDataset)))
      .buildDashboard('D').definition;
  // the dashboard refuses the shared name and identifier on its own terms; the rolling-date check must not be what refuses
  // 'B', which resolves to one dataset, as the ambiguity of 'a-ds' with an identifier read as a name
  let message = '';
  try {
    build('B');
  } catch (e) {
    message = (e as Error).message;
  }
  expect(message).toMatch(/share one namespace/);
  expect(message).not.toMatch(/defaults to|matches 2/);
  // the ambiguous written value is refused by the declaration, naming what was written
  expect(() => build('a-ds')).toThrow(/Parameter 'Start': defaultDataset names dataset 'a-ds'/);
  // a column the resolved dataset lacks is refused naming the dataset by the name the user wrote it with
  const noDate = new DatasetDefinition({ name: 'Plain', identifier: 'plain-ds' }).column(
    costColumn,
  );
  expect(() =>
    new DashboardFamilyBuilder()
      .dataset(noDate)
      .dashboard(dashOf([noDate], kpiSheet('sheet-main')).parameter(start('Plain')))
      .buildDashboard('D'),
  ).toThrow(/'order_date' is not a column of dataset 'Plain'/);
});

test('a sheet-control layout element that names no control on its sheet is refused by name, and a layout that is not a grid layout is a named refusal', () => {
  const withLayout = (layout: SheetControlLayoutStruct[]): ISheetGenerator =>
    kpiSheet('sheet-main', (sheet) => {
      sheet.parameterControls = [
        ParameterControl.dropdown({
          controlId: 'period-ctrl',
          title: 'Period',
          sourceParameter: 'Period',
          values: ['W'],
        }),
      ];
      sheet.sheetControlLayouts = layout;
    });
  const build = (layout: SheetControlLayoutStruct[]) =>
    new DashboardFamilyBuilder()
      .dataset(sales())
      .dashboard(
        dashOf([sales()], withLayout(layout)).parameter({
          name: 'Period',
          values: ['W'],
          control: ParameterControlType.DROPDOWN,
        }),
      )
      .buildDashboard('D');
  expect(() => build([SheetControlLayout.singleRow(['period-ctrl', 'orphan-ctrl'])])).toThrow(
    /Dashboard 'D': the control layout of sheet 'sheet_main' places 'orphan-ctrl', which is no control on that sheet/,
  );
  expect(() => build([{ configuration: {} }])).toThrow(
    /Dashboard 'D': sheet 'sheet_main' has a control layout that is not a grid layout/,
  );
  expect(
    build([SheetControlLayout.singleRow(['period-ctrl'])]).definition.sheets![1]
      .sheetControlLayouts,
  ).toHaveLength(1);
});

test('a calculated-field dependency cycle is refused, naming the cycle, whether it is on the dashboard or in the sort alone', () => {
  const cyc = dashOf([sales()], detail)
    .calculatedField('a', new BinaryOp(BinaryOperator.ADD, new Field('b'), Lit.numValue(1)), {
      friendlyName: 'A',
      datasetSource: 'Sales',
    })
    .calculatedField('b', new BinaryOp(BinaryOperator.ADD, new Field('a'), Lit.numValue(1)), {
      friendlyName: 'B',
      datasetSource: 'Sales',
    });
  expect(() =>
    new DashboardFamilyBuilder().dataset(sales()).dashboard(cyc).buildDashboard('D'),
  ).toThrow(
    /Calculated fields form a dependency cycle: 'a' \(dataset 'Sales'\) -> 'b' \(dataset 'Sales'\) -> 'a' \(dataset 'Sales'\)/,
  );
  // a field that reads itself is a cycle of one; a field that only depends on a cycle is not named in it
  expect(() =>
    topologicalSort([
      { def: { name: 'a', friendlyName: 'A', expression: '{a} + 1' }, datasetId: 'ds' },
    ]),
  ).toThrow(/cycle: 'a' \(dataset 'ds'\) -> 'a' \(dataset 'ds'\)/);
  expect(() =>
    topologicalSort([
      { def: { name: 'a', friendlyName: 'A', expression: '{b}' }, datasetId: 'ds' },
      { def: { name: 'b', friendlyName: 'B', expression: '{c}' }, datasetId: 'ds' },
      { def: { name: 'c', friendlyName: 'C', expression: '{b}' }, datasetId: 'ds' },
    ]),
  ).toThrow(/cycle: 'b' \(dataset 'ds'\) -> 'c' \(dataset 'ds'\) -> 'b' \(dataset 'ds'\)/);
});

test('a dashboard that never calls datasets() is refused when several are registered, and binds the one registered dataset otherwise', () => {
  const orders = costDataset('Orders');
  expect(() =>
    new DashboardFamilyBuilder()
      .dataset(orders)
      .dataset(sales())
      .dashboard(dashOf(undefined, detail))
      .buildDashboard('D'),
  ).toThrow(
    /Dashboard 'D' never calls \.datasets\(\) and 2 datasets are registered \["Orders","Sales"\]; list the datasets it uses/,
  );
  const out = new DashboardFamilyBuilder()
    .dataset(sales())
    .dashboard(dashOf(undefined, detail))
    .buildDashboard('D');
  expect(out.definition.dataSetIdentifierDeclarations.map((d) => d.identifier)).toEqual(['Sales']);
});

test('the datasetSource ambiguity message names the identifiers and the names apart, for a name that is another dataset identifier', () => {
  // dataset 'x' (identifier 'a') and dataset 'b' (identifier 'x'): the value 'x' is the name of one and the identifier of the other
  const x = costDataset('x', 'a');
  const b = costDataset('b', 'x');
  const dash = dashOf([x, b], kpiSheet('sheet-main')).calculatedField('f', new Field('cost'), {
    friendlyName: 'F',
    datasetSource: 'x',
  });
  expect(() =>
    new DashboardFamilyBuilder().dataset(x).dataset(b).dashboard(dash).buildDashboard('D'),
  ).toThrow(
    /datasetSource='x', which matches 2 datasets: 'b' \(identifier 'x', matched by identifier\); 'x' \(identifier 'a', matched by name\)\. A datasetSource matches a dataset's name or its identifier/,
  );
  let message = '';
  try {
    new DashboardFamilyBuilder().dataset(x).dataset(b).dashboard(dash).buildDashboard('D');
  } catch (e) {
    message = (e as Error).message;
  }
  // the old remedy sent the author to the dataset name, which is the ambiguous value
  expect(message).not.toContain('Declare the dataset name instead');
});

test('two parameters whose names give one control id are refused, naming both parameters', () => {
  const dash = dashOf([sales()], kpiSheet('sheet-main'))
    .parameter({ name: 'Brand_A', values: ['x'], control: ParameterControlType.DROPDOWN })
    .parameter({ name: 'brand-a', values: ['x'], control: ParameterControlType.DROPDOWN });
  expect(() =>
    new DashboardFamilyBuilder().dataset(sales()).dashboard(dash).buildDashboard('D'),
  ).toThrow(
    /parameter control id 'brand-a-main-param-control' is produced by parameter 'Brand_A' on sheet 'sheet_main' and by parameter 'brand-a' on sheet 'sheet_main': a generated id lowercases the parameter name and turns '_' into '-'/,
  );
});

test('the family builder refuses a dataset or a dashboard registered twice, and more sheets than the service takes counting the overview', () => {
  expect(() => new DashboardFamilyBuilder().dataset(sales()).dataset(sales())).toThrow(
    /Dataset 'Sales' is registered twice/,
  );
  expect(() =>
    new DashboardFamilyBuilder().dashboard(dashOf([sales()])).dashboard(dashOf([sales()])),
  ).toThrow(/Dashboard 'D' is registered twice/);
  const sheets = (n: number): DashboardDefinitionBuilder => {
    const d = new DashboardDefinitionBuilder('D').title('T').description('x').datasets([sales()]);
    for (let i = 0; i < n; i++) {
      d.sheet({ name: `sheet_${i}`, title: `S${i}`, description: 'd' }, kpiSheet(`sheet-${i}`));
    }
    return d;
  };
  expect(() =>
    new DashboardFamilyBuilder().dataset(sales()).dashboard(sheets(20)).buildDashboard('D'),
  ).toThrow(
    /Dashboard 'D': 20 sheets plus the generated overview make 21, and the service accepts at most 20; drop 1 or split the dashboard/,
  );
  expect(
    new DashboardFamilyBuilder().dataset(sales()).dashboard(sheets(19)).buildDashboard('D')
      .definition.sheets,
  ).toHaveLength(20);
});

test('source labels reach the formula payload, and the dashboard fields come out in dependency order like the datasets fields', () => {
  const dash = dashOf([sales()], detail)
    .calculatedField('b', new BinaryOp(BinaryOperator.MUL, new Field('a'), Lit.numValue(2)), {
      friendlyName: 'B',
      datasetSource: 'Sales',
    })
    .calculatedField('a', Fn.sum(new Field('cost')), {
      friendlyName: 'A',
      datasetSource: 'Sales',
    });
  const out = new DashboardFamilyBuilder()
    .dataset(sales())
    .dashboard(dash)
    .buildDashboard('D', { sourceLabels: { Sales: 'analytics.sales' } });
  expect(out.formulaPayload.d[0].steps[0].sub).toBe('analytics.sales');
  // declared b then a; emitted a (read by b) first
  expect(out.definition.calculatedFields!.map((c) => c.name)).toEqual(['share', 'a', 'b']);
});

describe('a parameter-bound filter needs something that sets its parameter', () => {
  const brandColumn = {
    name: 'brand',
    columnType: ColumnType.STRING,
    friendlyName: 'Brand',
    dataRole: DataRole.DIMENSION,
    description: 'd',
  };
  const build = (ds: DatasetDefinition, declared?: ParameterSpec) => {
    const dash = dashOf([ds]);
    if (declared) {
      dash.parameter(declared);
    }
    return new DashboardFamilyBuilder().dataset(ds).dashboard(dash).buildDashboard('D').definition;
  };
  const bound = (filter: Partial<FilterSpec> = {}): DatasetDefinition =>
    costDataset('Sales')
      .column(brandColumn)
      .filterColumn({ column: 'brand', parameter: 'Brand', ...filter });
  const refusal =
    /the filter on 'brand' of dataset 'Sales' is bound to parameter 'Brand', which has no control and no default/;

  test('a bound filter with no control, and a parameter with no control and no default, is refused with the remedy', () => {
    expect(() => build(bound())).toThrow(refusal);
    expect(() => build(bound(), { name: 'Brand', paramType: ParameterType.STRING })).toThrow(
      refusal,
    );
    expect(() => build(bound())).toThrow(/ParameterSpec\.control/);
  });

  test('a control on the filter, a control on the declared parameter, or a default each satisfies it', () => {
    const withFilterControl = build(bound({ control: FilterControlType.DROPDOWN, title: 'Brand' }));
    expect(
      withFilterControl.sheets!.flatMap((s) => s.parameterControls ?? []).map((c) => c.dropdown),
    ).toEqual([expect.objectContaining({ sourceParameterName: 'Brand' })]);
    const withParamControl = build(bound(), {
      name: 'Brand',
      values: ['a', 'b'],
      control: ParameterControlType.DROPDOWN,
    });
    expect(
      withParamControl.sheets!.flatMap((s) => s.parameterControls ?? []).map((c) => c.dropdown),
    ).toEqual([expect.objectContaining({ sourceParameterName: 'Brand' })]);
    const withDefault = build(bound(), { name: 'Brand', defaultValue: 'a' });
    expect(withDefault.sheets!.flatMap((s) => s.parameterControls ?? [])).toEqual([]);
  });
});
