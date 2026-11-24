// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ColumnType, DataRole, FormatHint } from '../../src/builders/field-ref';
import {
  DashboardDefinitionBuilder,
  DatasetMap,
  ISheetGenerator,
} from '../../src/builders/dashboard-definition';
import { DatasetDefinition } from '../../src/builders/dataset-definition';
import { ParameterControlType, ParameterType } from '../../src/builders/parameter-ref';
import { Field, Fn } from '../../src/expr';
import { QsKpi } from '../../src/visuals/kpi';
import { LayoutRef, QsGridLayout } from '../../src/visuals/layout';
import { QsSheet } from '../../src/visuals/sheet';

const sales = new DatasetDefinition({ name: 'Sales' }).column({
  name: 'cost',
  columnType: ColumnType.DECIMAL,
  friendlyName: 'Ad Spend',
  dataRole: DataRole.MEASURE,
  description: 'd',
});
const overview: ISheetGenerator = {
  generate: (ds: DatasetMap) => {
    const k = new QsKpi({
      title: 'Spend',
      datasetId: ds.get('Sales').identifier,
      value: ds.get('Sales').field('cost').sum(),
      visualId: 'k1',
    });
    return new QsSheet({
      name: 'Overview',
      visuals: [k],
      layout: new QsGridLayout().fullWidth(LayoutRef.visual(k), 4),
    });
  },
};

test('toDefinition() returns the spec with sheets, datasets, parameters and calculated fields', () => {
  const b = new DashboardDefinitionBuilder('SalesDash')
    .title('Sales')
    .description('Sales performance')
    .datasets([sales])
    .sheet(
      {
        name: 'sheet_overview',
        title: 'Overview',
        description: 'Totals',
        options: { region: 'EU' },
      },
      overview,
    )
    .parameter({
      name: 'Region',
      paramType: ParameterType.STRING,
      control: ParameterControlType.DROPDOWN,
      values: ['EU', 'US'],
      defaultValue: 'EU',
    })
    .calculatedField('cpc', Fn.sum(new Field('cost')), {
      friendlyName: 'Cost per Click',
      format: FormatHint.CURRENCY,
      datasetSource: 'Sales',
    });
  const spec = b.toDefinition();
  // a user sheet keyed sheet_overview is an ordinary sheet; only the exact key sheet_auto_overview is the generated overview
  expect(spec).toMatchObject({
    name: 'SalesDash',
    title: 'Sales',
    description: 'Sales performance',
    datasets: ['Sales'],
    sheets: [
      {
        name: 'sheet_overview',
        title: 'Overview',
        description: 'Totals',
        options: { region: 'EU' },
      },
    ],
  });
  expect(spec.parameters[0]).toMatchObject({ name: 'Region', values: ['EU', 'US'] });
  expect(spec.calculatedFields[0]).toMatchObject({
    name: 'cpc',
    expression: 'sum({cost})',
    friendlyName: 'Cost per Click',
    datasetSource: 'Sales',
  });
  expect(b.generatorFor('sheet_overview')).toBe(overview);
  expect(b.optionsFor('sheet_overview')).toEqual({ region: 'EU' });
  // a dashboard field is referenced by its name; its friendly name is a label
  expect(b.field('cpc').name).toBe('cpc');
  expect(b.field('cpc').reference()).toBe('{cpc}');
  expect(b.param('Region').expr()).toBe('${Region}');
  expect(b.datasetNames).toEqual(['Sales']);
});

test('toDefinition() refusals: title, description, sheet description, no sheets, duplicate parameters, unknown generator', () => {
  expect(() => new DashboardDefinitionBuilder('D').toDefinition()).toThrow(
    /Dashboard 'D' requires a title/,
  );
  expect(() => new DashboardDefinitionBuilder('D').title('T').toDefinition()).toThrow(
    /requires a description/,
  );
  expect(() =>
    new DashboardDefinitionBuilder('D')
      .title('T')
      .description('x')
      .sheet({ name: 's', title: 'S', description: '' }, overview)
      .toDefinition(),
  ).toThrow(/Sheet 'S' in dashboard 'D' requires a description/);
  expect(() =>
    new DashboardDefinitionBuilder('D').title('T').description('x').toDefinition(),
  ).toThrow(/requires at least one sheet/);
  expect(() =>
    new DashboardDefinitionBuilder('D')
      .title('T')
      .description('x')
      .sheet({ name: 's', title: 'S', description: 'd' }, overview)
      .parameter({ name: 'P' })
      .parameter({ name: 'P' })
      .toDefinition(),
  ).toThrow(/Duplicate parameter names: \["P"\]/);
  expect(() => new DashboardDefinitionBuilder('D').generatorFor('missing')).toThrow(
    /Sheet 'missing' not found in dashboard 'D'. Available: \[\]/,
  );
  expect(() => new DashboardDefinitionBuilder('D').field('nope')).toThrow(
    /Dashboard 'D' has no calculated field 'nope'/,
  );
});

test('datasets() refuses a dataset listed twice, naming it', () => {
  const orders = new DatasetDefinition({ name: 'Orders' });
  expect(() => new DashboardDefinitionBuilder('D').datasets([sales, sales])).toThrow(
    /Dashboard 'D': datasets\(\) lists 'Sales' more than once; list each dataset once/,
  );
  expect(() =>
    new DashboardDefinitionBuilder('D').datasets([sales, orders, orders, sales]),
  ).toThrow(/lists 'Orders', 'Sales' more than once/);
  expect(new DashboardDefinitionBuilder('D').datasets([sales, orders]).datasetNames).toEqual([
    'Sales',
    'Orders',
  ]);
});

test('param() reads the setting the declaration and the control use', () => {
  const b = new DashboardDefinitionBuilder('D')
    .parameter({
      name: 'Multi',
      control: ParameterControlType.DROPDOWN,
      values: ['a'],
      multiSelect: true,
    })
    .parameter({
      name: 'Single',
      control: ParameterControlType.DROPDOWN,
      values: ['a'],
      multiSelect: false,
    })
    .parameter({ name: 'Bare', control: ParameterControlType.DROPDOWN, values: ['a'] })
    .parameter({ name: 'Plain' });
  expect(b.param('Multi').multiSelect).toBe(true);
  expect(b.param('Single').multiSelect).toBe(false);
  expect(b.param('Bare').multiSelect).toBe(false);
  expect(b.param('Plain').multiSelect).toBe(false);
});

test('DatasetMap refuses an unknown dataset by name', () => {
  const m = new DatasetMap({ Sales: sales });
  expect(m.first()).toBe(sales);
  expect(m.names()).toEqual(['Sales']);
  expect(() => m.get('Orders')).toThrow(/No dataset named 'Orders'. Available: \["Sales"\]/);
});
