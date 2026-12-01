// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CategoryFilterMatchOperator, FilterNullOption } from '../../src/generated';
import { ColumnType, DataRole, FormatHint, Semantic } from '../../src/builders/field-ref';
import {
  DatasetDefinition,
  FILTER_CONTROLS_FOR_TYPE,
  FilterControlType,
  FilterSpec,
  FilterType,
  validateFilterSpec,
} from '../../src/builders/dataset-definition';
import { ParameterControlType, ParameterType } from '../../src/builders/parameter-ref';
import { BinaryOp, BinaryOperator, Field, Fn, Lit, Raw } from '../../src/expr';
import { QsType } from '../../src/types';

function sales(): DatasetDefinition {
  return new DatasetDefinition({ name: 'Sales', title: 'Sales by day' })
    .column({
      name: 'order_date',
      columnType: ColumnType.DATETIME,
      friendlyName: 'Order Date',
      dataRole: DataRole.DIMENSION,
      description: 'Day of the order',
    })
    .column({
      name: 'cost',
      columnType: ColumnType.DECIMAL,
      friendlyName: 'Ad Spend',
      dataRole: DataRole.MEASURE,
      description: 'Spend',
      format: FormatHint.CURRENCY,
    })
    .column({
      name: 'brand',
      columnType: ColumnType.STRING,
      friendlyName: 'Brand',
      dataRole: DataRole.DIMENSION,
      description: 'Brand',
    });
}

test('field() resolves raw, friendly and snake-cased friendly names, carries the raw name as the reference, and refuses unknowns', () => {
  const ds = sales();
  expect(ds.field('cost').name).toBe('cost'); // the reference is the raw column name the dataset outputs; 'Ad Spend' is a label
  expect(ds.field('cost').reference()).toBe('{cost}');
  expect(ds.field('Ad Spend').rawName).toBe('cost'); // a friendly name still finds the column, as a lookup key
  expect(ds.field('ad_spend').formatHint).toBe(FormatHint.CURRENCY);
  expect(ds.field('order_date').isDate()).toBe(true);
  expect(ds.field('cost').datasetSource).toBe('Sales');
  expect(ds.hasField('nope')).toBe(false);
  expect(() => ds.field('nope')).toThrow(
    /Dataset 'Sales' has no column 'nope'. Known columns: \["brand","cost","order_date"/,
  );
  expect(ds.identifier).toBe('Sales');
});

test('calculatedField renders the Expr, keeps explain and latex, and is reachable as a field under its name', () => {
  const ds = sales().calculatedField(
    'cpc',
    new BinaryOp(BinaryOperator.DIV, Fn.sum(new Field('cost')), Fn.sum(new Field('Clicks'))),
    { friendlyName: 'Cost per Click', format: FormatHint.CURRENCY, columnType: ColumnType.DECIMAL },
  );
  const spec = ds.toSpec();
  expect(spec.calculatedFields[0]).toMatchObject({
    name: 'cpc',
    expression: '(sum({cost}) / sum({Clicks}))', // an arithmetic BinaryOp always carries its own parentheses
    friendlyName: 'Cost per Click',
    format: 'currency',
    columnType: 'DECIMAL',
  });
  expect(
    typeof spec.calculatedFields[0].latex === 'string' ||
      spec.calculatedFields[0].latex === undefined,
  ).toBe(true);
  expect(ds.field('cpc').name).toBe('cpc'); // a calculated field is referenced by its name; 'Cost per Click' is its label
  expect(ds.field('Cost per Click').rawName).toBe('cpc');
  expect(ds.field('cpc').dataRole).toBe(DataRole.MEASURE);
});

test('checkCalculatedFieldReferences refuses a reference the dataset cannot resolve, naming the field', () => {
  const ds = sales()
    .calculatedField(
      'bad',
      new BinaryOp(BinaryOperator.ADD, new Field('cost'), new Field('Missing')),
      {
        friendlyName: 'Bad',
      },
    )
    .calculatedField(
      'chained',
      new BinaryOp(BinaryOperator.MUL, new Field('bad'), Lit.numValue(2)),
      {
        friendlyName: 'Chained',
      },
    ); // 'chained' reads {bad} by name, which resolves
  expect(() => ds.checkCalculatedFieldReferences()).toThrow(
    /Dataset 'Sales': 1 calculated field\(s\) read a reference the dataset cannot resolve: 'bad' reads \{Missing\}/,
  );
  expect(() =>
    sales()
      .calculatedField('ok', new Field('cost'), { friendlyName: 'OK' })
      .checkCalculatedFieldReferences(),
  ).not.toThrow();
  // a friendly name does not resolve: it is a label, and the dataset outputs no column of that name
  expect(() =>
    sales()
      .calculatedField('a', new Field('Ad Spend'), { friendlyName: 'A' })
      .checkCalculatedFieldReferences(),
  ).toThrow(/'a' reads \{Ad Spend\}/);
  expect(() =>
    sales()
      .calculatedField('a', new Field('cost'), { friendlyName: 'A' })
      .calculatedField('b', new Field('A'), { friendlyName: 'B' })
      .checkCalculatedFieldReferences(),
  ).toThrow(/'b' reads \{A\}/);
});

test('checkCalculatedFieldReferences reads each reference by the name it spells, writes that name escaped in its refusal, and reads no reference inside a comment', () => {
  // This library writes a closing brace inside a name as \}.
  const withOdd = sales().column({
    name: 'a}b',
    columnType: ColumnType.STRING,
    friendlyName: 'Odd',
    dataRole: DataRole.DIMENSION,
    description: 'd',
  });
  expect(() =>
    withOdd
      .calculatedField('ok', new Field('a}b'), { friendlyName: 'OK' })
      .checkCalculatedFieldReferences(),
  ).not.toThrow();
  expect(() =>
    sales()
      .calculatedField('bad', new Field('a}b'), { friendlyName: 'Bad' })
      .checkCalculatedFieldReferences(),
  ).toThrow(
    "Dataset 'Sales': 1 calculated field(s) read a reference the dataset cannot resolve: 'bad' reads {a\\}b}.",
  );
  // A comment is not code: a reference named only inside one is not read.
  for (const text of ['{cost} // {Missing}', '{cost} /* was {Missing} */']) {
    expect(() =>
      sales()
        .calculatedField('c', new Raw(text), { friendlyName: 'C' })
        .checkCalculatedFieldReferences(),
    ).not.toThrow();
  }
});

test('columnSchemas() is the shape type inference reads, by raw name; columnsFromSchema() ingests a TableSchema, any non-empty name', () => {
  expect(sales().columnSchemas()).toEqual([
    { name: 'order_date', qsType: QsType.DATETIME, description: 'Day of the order' },
    { name: 'cost', qsType: QsType.DECIMAL, description: 'Spend' },
    { name: 'brand', qsType: QsType.STRING, description: 'Brand' },
  ]); // ColumnSchema.qsType; the names are the dataset's output names
  const ds = new DatasetDefinition({ name: 'Orders' }).columnsFromSchema(
    {
      name: 'orders',
      columns: [
        { name: 'qty', qsType: QsType.INTEGER },
        { name: 'sku', qsType: QsType.STRING, description: 'Stock unit' },
      ],
    },
    { qty: DataRole.DIMENSION },
  );
  expect(ds.toSpec().columns).toEqual([
    {
      name: 'qty',
      columnType: ColumnType.INTEGER,
      friendlyName: 'qty',
      dataRole: DataRole.DIMENSION,
      description: 'qty',
    },
    {
      name: 'sku',
      columnType: ColumnType.STRING,
      friendlyName: 'sku',
      dataRole: DataRole.DIMENSION,
      description: 'Stock unit',
    },
  ]);
  expect(() =>
    new DatasetDefinition({ name: 'X' }).columnsFromSchema({
      name: 't',
      columns: [{ name: 'j', qsType: QsType.JSON }],
    }),
  ).toThrow(/column 'j' has type JSON, which has no dashboard column type/);
  const golden = new DatasetDefinition({ name: 'G' }).columnsFromSchema({
    name: 'g',
    columns: [
      { name: 'ﬁll_pct', qsType: QsType.DECIMAL },
      { name: '📦_count', qsType: QsType.INTEGER },
      { name: 'Order Date', qsType: QsType.DATETIME },
    ],
  }); // ligature, emoji and a space in a name pass: only a non-empty name is required
  expect(golden.toSpec().columns.map((c) => c.name)).toEqual(['ﬁll_pct', '📦_count', 'Order Date']);
  expect(golden.field('ﬁll_pct').reference()).toBe('{ﬁll_pct}');
  expect(() =>
    new DatasetDefinition({ name: 'X' }).column({
      name: '  ',
      columnType: ColumnType.STRING,
      friendlyName: 'x',
      dataRole: DataRole.DIMENSION,
      description: 'd',
    }),
  ).toThrow(/column name must be non-empty/);
});

test('filters and parameters are recorded with their defaults and validated', () => {
  const ds = sales()
    .filterColumn({ column: 'brand', control: FilterControlType.DROPDOWN, title: 'Brand' })
    .filterTime({
      column: 'order_date',
      parameter: 'StartDate',
      defaultExpression: 'MAX({order_date})',
    })
    .filterRelativeDate({ column: 'order_date', relativeValue: 7 })
    .parameter({ name: 'Region', control: ParameterControlType.DROPDOWN, values: ['EU'] });
  const spec = ds.toSpec();
  expect(spec.filters[0]).toEqual({
    column: 'brand',
    filterType: FilterType.CATEGORY,
    control: FilterControlType.DROPDOWN,
    title: 'Brand',
    match: 'CONTAINS',
    multiSelect: true,
  });
  expect(spec.filters[1]).toEqual({
    column: 'order_date',
    filterType: FilterType.TIME,
    control: FilterControlType.DATE_TIME_PICKER,
    parameter: 'StartDate',
    defaultExpression: 'MAX({order_date})',
  });
  expect(spec.filters[2]).toEqual({
    column: 'order_date',
    filterType: FilterType.RELATIVE_DATE,
    relativeType: 'LAST',
    relativeValue: 7,
    granularity: 'DAY',
  });
  expect(spec.parameters[0]).toEqual({
    name: 'Region',
    control: ParameterControlType.DROPDOWN,
    values: ['EU'],
    paramType: ParameterType.STRING,
  });
  // a dataset parameter carries no multiSelect default of its own: the dataset and the dashboard resolve it the same way
  // (single, unless multiSelect is true), and the reference reads the resolved value
  expect(ds.param('Region').multiSelect).toBe(false);
  expect(ds.param('Region').expr()).toBe('${Region}');
  expect(() => ds.param('Nope')).toThrow(/No parameter named 'Nope'. Available: \["Region"\]/);
  expect(() => validateFilterSpec({ filterType: FilterType.CATEGORY })).toThrow(
    /requires either 'column', 'datasets', or 'orGroup'/,
  );
  expect(() => validateFilterSpec({ column: 'c', control: FilterControlType.DROPDOWN })).toThrow(
    /requires a 'title' for display/,
  );
  expect(() =>
    validateFilterSpec({ column: 'c', nullOption: FilterNullOption.ALL_VALUES }),
  ).toThrow(/nullOption is only supported on NumericRange filters/);
  expect(() => validateFilterSpec({ datasets: { A: 'x' }, nullLabels: { B: 'none' } })).toThrow(
    /nullLabels names datasets that are not keys of 'datasets': \["B"\]/,
  );
  expect(() => validateFilterSpec({ datasets: { A: 'x' }, nullLabels: { A: "it's" } })).toThrow(
    /must be non-empty and contain none of/,
  );
  expect(() => validateFilterSpec({ datasets: { A: 'x}y' } })).toThrow(
    /datasets\['A'\] = "x}y" must be a non-empty column name holding neither \{ nor \}/,
  );
  expect(() => validateFilterSpec({ datasets: { A: '' } })).toThrow(/must be a non-empty/);
  // A column name may carry spaces, quotes, ligatures and emoji: only the braces are refused.
  expect(() =>
    validateFilterSpec({ title: 'T', datasets: { A: 'Business Unit', B: "it's ünïcode" } }),
  ).not.toThrow();
  expect(() => validateFilterSpec({ column: 'c', sourceDataDate: true })).toThrow(
    /sourceDataDate filter requires 'parameter'/,
  );
  expect(() =>
    validateFilterSpec({ orGroup: 'g', filters: [{ column: 'a', parameter: 'P' }] }),
  ).toThrow(/sub-filter on column 'a' sets parameter 'P'/);
  expect(() =>
    sales().filterTime({
      column: 'order_date',
      parameter: 'P',
      defaultExpression: 'yesterday()',
    }),
  ).toThrow(/is not a rolling date/);
  // an incomplete spec is refused: a numeric value is never filled in, and a time filter with nothing to compare to is never dropped
  expect(() => validateFilterSpec({ column: 'n', filterType: FilterType.NUMERIC })).toThrow(
    /Numeric filter on 'n' needs numericValue or parameter/,
  );
  expect(() => validateFilterSpec({ column: 'd', filterType: FilterType.TIME })).toThrow(
    /Time filter on 'd' needs value or parameter/,
  );
  expect(() => sales().filterTime({ column: 'order_date' })).toThrow(
    /Time filter on 'order_date' needs value or parameter/,
  );
  expect(() =>
    validateFilterSpec({
      orGroup: 'g',
      filters: [{ column: 'qty', filterType: FilterType.NUMERIC }],
    }),
  ).toThrow(/OR group 'g': numeric sub-filter on column 'qty' needs numericValue/);
});

test('a brace in a mapped column, and a brace or a backslash in a null label, are refused with the reason that a filter spec takes plain names only', () => {
  // The expression writers can write each of these characters, so each refusal names the filter spec as the stricter side; the
  // whole message is pinned, its reason included.
  expect(() => validateFilterSpec({ datasets: { A: 'y{z' } })).toThrow(
    new Error(
      `datasets['A'] = "y{z" must be a non-empty column name holding neither { nor } (a filter spec takes plain column names only, although an expression can write a name that holds a brace)`,
    ),
  );
  expect(() => validateFilterSpec({ datasets: { A: 'x' }, nullLabels: { A: '{none}' } })).toThrow(
    new Error(
      `nullLabels['A'] = "{none}" must be non-empty and contain none of ' { } \\ (a filter spec takes plain labels only, although a string literal can hold each of them)`,
    ),
  );
  // JSON.stringify writes the label's one backslash doubled, and the list of refused characters holds one backslash.
  expect(() => validateFilterSpec({ datasets: { A: 'x' }, nullLabels: { A: 'C:\\temp' } })).toThrow(
    new Error(
      `nullLabels['A'] = "C:\\\\temp" must be non-empty and contain none of ' { } \\ (a filter spec takes plain labels only, although a string literal can hold each of them)`,
    ),
  );
});

test('lookup keys: raw names first, so a friendly name never shadows a raw name; two fields of one name are refused where the second is declared; an ambiguous label key is refused only when field() asks for it; addExternalCalculatedField checks raw names only', () => {
  // an earlier column labeled 'cost' must not claim the key of the column named cost
  const ds = new DatasetDefinition({ name: 'X' })
    .column({
      name: 'spend',
      columnType: ColumnType.DECIMAL,
      friendlyName: 'cost',
      dataRole: DataRole.MEASURE,
      description: 'd',
    })
    .column({
      name: 'cost',
      columnType: ColumnType.DECIMAL,
      friendlyName: 'Ad Spend',
      dataRole: DataRole.MEASURE,
      description: 'd',
    });
  expect(ds.field('cost').name).toBe('cost'); // the raw name wins, whatever the registration order; 'cost' stays spend's label
  expect(ds.field('spend').name).toBe('spend');
  expect(ds.field('Ad Spend').rawName).toBe('cost'); // a friendly name no raw name holds is still a key
  // two fields of one name are refused where the second is declared, not at the first field() call: the name is what a field is emitted under
  expect(() => sales().calculatedField('cost', new Field('cost'), { friendlyName: 'C' })).toThrow(
    /two fields are named 'cost'/,
  );
  // a label collision is not refused at declaration: friendlyName is a display label, and columnsFromSchema sets it to the raw name;
  // the key is ambiguous and field() refuses it when asked, naming the claimants, while each field stays reachable by its own name
  const labeled = sales().column({
    name: 'a',
    columnType: ColumnType.STRING,
    friendlyName: 'Brand',
    dataRole: DataRole.DIMENSION,
    description: 'd',
  });
  expect(labeled.field('a').name).toBe('a');
  expect(labeled.field('brand').name).toBe('brand');
  expect(() => labeled.field('Brand')).toThrow(
    /Dataset 'Sales': 'Brand' is ambiguous: it is the friendly name, or the snake-cased friendly name, of 'brand' and 'a'; name the field by its own name/,
  );
  expect(labeled.hasField('Brand')).toBe(false);
  expect(labeled.hasField('a')).toBe(true);
  const snaked = sales()
    .column({
      name: 'a',
      columnType: ColumnType.STRING,
      friendlyName: 'Net Sales',
      dataRole: DataRole.DIMENSION,
      description: 'd',
    })
    .column({
      name: 'b',
      columnType: ColumnType.STRING,
      friendlyName: 'net-sales',
      dataRole: DataRole.DIMENSION,
      description: 'd',
    });
  expect(snaked.field('Net Sales').name).toBe('a');
  expect(snaked.field('net-sales').name).toBe('b'); // the two friendly names differ, so each is a key of its own
  expect(() => snaked.field('net_sales')).toThrow(/'net_sales' is ambiguous: .* of 'a' and 'b'/); // their snake-cased forms collide: that one key is ambiguous
  const schema = new DatasetDefinition({ name: 'S' }).columnsFromSchema({
    name: 's',
    columns: [
      { name: 'Order Date', qsType: QsType.DATETIME },
      { name: 'order-date', qsType: QsType.STRING },
    ],
  }); // both snake-case to order_date and neither is a raw name: the schema is still accepted
  expect(schema.field('Order Date').name).toBe('Order Date');
  expect(schema.field('order-date').name).toBe('order-date');
  expect(() => schema.field('order_date')).toThrow(/'order_date' is ambiguous/);
  // addExternalCalculatedField checks RAW names only: a dashboard field named like a column's label is added, and its name holds the key
  const ext = sales().addExternalCalculatedField({
    name: 'Ad Spend',
    expression: '{cost}',
    friendlyName: 'External spend',
  });
  expect(ext.field('Ad Spend').name).toBe('Ad Spend');
  expect(ext.field('ad_spend').rawName).toBe('cost'); // the label's snake-cased form still finds the column
  const kept = sales().addExternalCalculatedField({
    name: 'cost',
    expression: '{goal}',
    friendlyName: 'Cost',
  }); // a raw name exists: skipped, the column stays
  expect(kept.field('cost').formatHint).toBe(FormatHint.CURRENCY);
});

test('a refused registration leaves the dataset as it was', () => {
  // the keys are checked over the existing fields plus the candidate before anything is pushed
  const ds = sales();
  expect(() =>
    ds.column({
      name: 'cost',
      columnType: ColumnType.DECIMAL,
      friendlyName: 'Again',
      dataRole: DataRole.MEASURE,
      description: 'd',
    }),
  ).toThrow(/column 'cost' is declared twice/);
  expect(() => ds.calculatedField('brand', new Field('cost'), { friendlyName: 'B' })).toThrow(
    /two fields are named 'brand'/,
  );
  expect(() =>
    ds.joinedColumn({
      name: 'cost',
      columnType: ColumnType.DECIMAL,
      friendlyName: 'cost',
      dataRole: DataRole.MEASURE,
      description: 'd',
    }),
  ).toThrow(/repeats the name of a column already declared/);
  const spec = ds.toSpec();
  expect(spec.columns.map((c) => c.name)).toEqual(['order_date', 'cost', 'brand']);
  expect(spec.calculatedFields).toEqual([]);
  expect(spec.joinedColumns).toEqual([]); // nothing of the refused three was pushed
  expect(ds.field('cost').formatHint).toBe(FormatHint.CURRENCY);
  expect(ds.hasField('nope')).toBe(false); // the map still builds, and the dataset is usable
});

test('a joined column is registered under its own output name and refuses a name a column already carries', () => {
  const ds = sales().joinedColumn({
    name: 'region_Orders',
    columnType: ColumnType.STRING,
    friendlyName: 'region_Orders',
    dataRole: DataRole.DIMENSION,
    description: 'd',
  });
  expect(ds.field('region_Orders').isJoined).toBe(true);
  expect(ds.columnSchemas().map((c) => c.name)).toEqual([
    'order_date',
    'cost',
    'brand',
    'region_Orders',
  ]); // once, under its own name
  expect(() =>
    sales().joinedColumn({
      name: 'cost',
      columnType: ColumnType.DECIMAL,
      friendlyName: 'cost',
      dataRole: DataRole.MEASURE,
      description: 'd',
    }),
  ).toThrow(/joined column 'cost' repeats the name of a column already declared/);
  expect(() =>
    ds.joinedColumn({
      name: 'region_Orders',
      columnType: ColumnType.STRING,
      friendlyName: 'r',
      dataRole: DataRole.DIMENSION,
      description: 'd',
    }),
  ).toThrow(/joined column 'region_Orders' repeats the name of a column already declared/);
});

test('a joined column needs a non-empty friendlyName and description, as a column does', () => {
  const joined = (friendlyName: string, description: string) =>
    sales().joinedColumn({
      name: 'region_Orders',
      columnType: ColumnType.STRING,
      friendlyName,
      dataRole: DataRole.DIMENSION,
      description,
    });
  expect(() => joined('', 'd')).toThrow(
    /Dataset 'Sales': joined column 'region_Orders' needs a non-empty friendlyName and description/,
  );
  expect(() => joined('r', '  ')).toThrow(/joined column 'region_Orders' needs a non-empty/);
  expect(() => joined('r', 'd')).not.toThrow();
});

test('toSpec() refuses a dataset with no columns; exportFormulaTable lists only fields with latex', () => {
  expect(() => new DatasetDefinition({ name: 'Empty' }).toSpec()).toThrow(
    /Dataset 'Empty' requires at least one column/,
  );
  const entries = sales()
    .calculatedField('r', new Field('Ad Spend'), {
      friendlyName: 'R',
      format: FormatHint.CURRENCY,
      description: 'd',
    })
    .exportFormulaTable();
  expect(entries.every((r) => typeof r.latex === 'string' && r.latex.length > 0)).toBe(true);
});

test('clone() is a deep copy of every member: equal by value, nothing shared by reference, a mutation of the clone reaches nothing', () => {
  // one of every member kind, each with a nested array or map, so a shallow element copy would be caught
  const a = sales()
    .column({
      name: 'sku',
      columnType: ColumnType.STRING,
      friendlyName: 'SKU',
      dataRole: DataRole.DIMENSION,
      description: 'd',
      synonyms: ['item'],
    })
    .joinedColumn({
      name: 'region_Sales',
      columnType: ColumnType.STRING,
      friendlyName: 'region',
      dataRole: DataRole.DIMENSION,
      description: 'd',
      synonyms: ['area'],
    })
    .calculatedField(
      'cpc',
      new BinaryOp(BinaryOperator.DIV, Fn.sum(new Field('cost')), Lit.numValue(2)),
      { friendlyName: 'Cost per Click' },
    )
    .datasetCalculatedField(
      'spend2',
      new BinaryOp(BinaryOperator.MUL, new Field('cost'), Lit.numValue(2)),
      { friendlyName: 'Spend twice' },
    )
    .addExternalCalculatedField({ name: 'ext', expression: '{cost}', friendlyName: 'Ext' })
    .filterColumn({
      column: 'brand',
      control: FilterControlType.DROPDOWN,
      title: 'Brand',
      values: ['A'],
      sheets: ['sheet_a'],
    })
    .filterColumn({
      orGroup: 'g',
      filters: [{ column: 'brand', values: ['B'] }],
      datasets: { Sales: 'brand' },
      nullLabels: { Sales: 'none' },
    })
    .parameter({
      name: 'Region',
      control: ParameterControlType.DROPDOWN,
      values: ['EU'],
      defaultValues: ['EU'],
      sheets: ['sheet_a'],
    }) // values and valuesFrom are exclusive, so the nested arrays are the proof of the copy here
    .naReason('no clicks');
  const b = a.clone();
  const sa = a.toSpec();
  const sb = b.toSpec();
  expect(sb).toEqual(sa);
  expect(b.field('ext').name).toBe('ext'); // the external field came along
  // every object and array reachable from one spec is absent from the other: no member is shared by reference
  const reach = (o: unknown, seen: Set<object> = new Set()): Set<object> => {
    if (typeof o === 'object' && o !== null) {
      seen.add(o);
      Object.values(o).forEach((v) => reach(v, seen));
    }
    return seen;
  };
  const fromA = reach(sa);
  expect([...reach(sb)].filter((o) => fromA.has(o))).toEqual([]);
  // a mutation of the clone, at any depth, reaches nothing
  (sb.columns[3].synonyms as string[]).push('x');
  (sb.filters[1].filters as FilterSpec[]).push({ column: 'cost' });
  (sb.filters[1].datasets as Record<string, string>).Other = 'c';
  (sb.parameters[0].values as string[]).push('US');
  b.addExternalCalculatedField({ name: 'late', expression: '{cost}', friendlyName: 'Late' });
  const again = a.toSpec();
  expect(again.columns[3].synonyms).toEqual(['item']);
  expect(again.filters[1].filters).toHaveLength(1);
  expect(again.filters[1].datasets).toEqual({ Sales: 'brand' });
  expect(again.parameters[0].values).toEqual(['EU']);
  expect(b.hasField('late')).toBe(true);
  expect(a.hasField('late')).toBe(false);
});

test('filterTime and filterTimeRange take the date picker default only when visuals is unset', () => {
  const scoped = sales().filterTime({
    column: 'order_date',
    value: '2026-01-01',
    title: 'Day',
    visuals: ['v1'],
  });
  expect(scoped.toSpec().filters[0].control).toBeUndefined();
  const scopedRange = sales().filterTimeRange({
    column: 'order_date',
    title: 'Day',
    visuals: ['v1'],
  });
  expect(scopedRange.toSpec().filters[0].control).toBeUndefined();
  const unscoped = sales().filterTime({ column: 'order_date', value: '2026-01-01', title: 'Day' });
  expect(unscoped.toSpec().filters[0].control).toBe(FilterControlType.DATE_TIME_PICKER);
  expect(() =>
    sales().filterTime({
      column: 'order_date',
      value: '2026-01-01',
      title: 'Day',
      visuals: ['v1'],
      control: FilterControlType.DATE_TIME_PICKER,
    }),
  ).toThrow(/visuals and control cannot be set together/);
});

test('an OR sub-filter of any type but Category refuses match by name', () => {
  expect(() =>
    validateFilterSpec({
      orGroup: 'g',
      filters: [
        {
          column: 'qty',
          filterType: FilterType.NUMERIC,
          numericValue: 3,
          match: CategoryFilterMatchOperator.DOES_NOT_CONTAIN,
        },
      ],
    }),
  ).toThrow(/OR group 'g': sub-filter on column 'qty'.*sets match 'DOES_NOT_CONTAIN'/);
});

test('a parameter control is checked against the parameter type the filter kind makes', () => {
  // A NUMERIC or CATEGORY filter binds a STRING parameter: a date picker over it is refused.
  expect(() =>
    validateFilterSpec({
      column: 'n',
      filterType: FilterType.NUMERIC,
      parameter: 'P',
      control: FilterControlType.DATE_TIME_PICKER,
      title: 'N',
    }),
  ).toThrow(
    /Numeric filter on 'n' cannot bind a DATE_TIME_PICKER parameter control; one of: DROPDOWN, LIST/,
  );
  // A TIME filter binds a DATETIME parameter: a list over it is refused.
  expect(() =>
    validateFilterSpec({
      column: 'd',
      filterType: FilterType.TIME,
      parameter: 'P',
      control: FilterControlType.LIST,
      title: 'D',
    }),
  ).toThrow(/Time filter on 'd' cannot bind a LIST parameter control; one of: DATE_TIME_PICKER/);
  // Must-not-flag controls: the matching control per kind is admitted.
  expect(() =>
    validateFilterSpec({
      column: 'd',
      filterType: FilterType.TIME,
      parameter: 'P',
      control: FilterControlType.DATE_TIME_PICKER,
      title: 'D',
    }),
  ).not.toThrow();
  expect(() =>
    validateFilterSpec({ column: 'c', parameter: 'P', control: FilterControlType.DROPDOWN }),
  ).not.toThrow();
  expect(() =>
    validateFilterSpec({
      column: 'n',
      filterType: FilterType.NUMERIC,
      numericValue: 1,
      parameter: 'P',
      control: FilterControlType.LIST,
    }),
  ).not.toThrow();
});

test('a control the service does not accept for the filter kind is refused naming the admitted set', () => {
  expect(() =>
    validateFilterSpec({ column: 'c', control: FilterControlType.SLIDER, title: 'C' }),
  ).toThrow(/Category filter cannot carry a SLIDER control; one of: LIST, DROPDOWN/);
  expect(() =>
    validateFilterSpec({
      column: 'd',
      filterType: FilterType.TIME,
      value: 'x',
      control: FilterControlType.LIST,
      title: 'D',
    }),
  ).toThrow(/Time filter cannot carry a LIST control; one of: DATE_TIME_PICKER/);
  // Every table entry is admitted for its own kind.
  for (const [kind, controls] of Object.entries(FILTER_CONTROLS_FOR_TYPE)) {
    for (const control of controls) {
      const filterType = kind as FilterType;
      const spec: FilterSpec = {
        column: 'c',
        filterType,
        control,
        title: 'C',
        ...(filterType === FilterType.TIME ? { value: '2026-01-01' } : {}),
        ...(filterType === FilterType.NUMERIC ? { numericValue: 1 } : {}),
        ...(filterType === FilterType.RELATIVE_DATE ? { relativeValue: 1 } : {}),
        ...(filterType === FilterType.NUMERIC || filterType === FilterType.NUMERIC_RANGE
          ? { rangeMin: 0, rangeMax: 10 }
          : {}),
      };
      expect(() => validateFilterSpec(spec)).not.toThrow();
    }
  }
});

test('a TimeRange filter takes no parameter and no value, and an OR group takes no control, parameter or visuals', () => {
  expect(() =>
    validateFilterSpec({ column: 'c', filterType: FilterType.TIME_RANGE, parameter: 'P' }),
  ).toThrow(/TimeRange filter on 'c' cannot carry a parameter/);
  expect(() =>
    validateFilterSpec({ column: 'c', filterType: FilterType.TIME_RANGE, value: '2026-01-01' }),
  ).toThrow(/TimeRange filter on 'c' cannot carry a value/);
  expect(() =>
    validateFilterSpec({
      column: 'c',
      filterType: FilterType.RELATIVE_DATE,
      relativeValue: 1,
      parameter: 'P',
    }),
  ).toThrow(/RelativeDate filter on 'c' cannot carry a parameter/);
  const group: FilterSpec = { orGroup: 'g', filters: [{ column: 'a', values: ['x'] }] };
  expect(() => validateFilterSpec(group)).not.toThrow();
  expect(() =>
    validateFilterSpec({ ...group, control: FilterControlType.LIST, title: 'T' }),
  ).toThrow(/OR group 'g' cannot carry control/);
  expect(() => validateFilterSpec({ ...group, parameter: 'P' })).toThrow(
    /OR group 'g' cannot carry parameter/,
  );
  expect(() => validateFilterSpec({ ...group, visuals: ['v'] })).toThrow(
    /OR group 'g' cannot carry visuals/,
  );
});

test('a column keeps its semantic type in the dataset spec and in its field reference', () => {
  const ds = new DatasetDefinition({ name: 'S' }).column({
    name: 'rate',
    columnType: ColumnType.DECIMAL,
    friendlyName: 'Rate',
    dataRole: DataRole.MEASURE,
    description: 'd',
    semantic: Semantic.RATE,
  });
  expect(ds.toSpec().columns[0].semantic).toBe(Semantic.RATE);
  expect(ds.field('rate').semantic).toBe(Semantic.RATE);
});

test('a joined column keeps its declared semantic', () => {
  const ds = new DatasetDefinition({ name: 'S' }).joinedColumn({
    name: 'rate_Orders',
    columnType: ColumnType.DECIMAL,
    friendlyName: 'Rate',
    dataRole: DataRole.MEASURE,
    description: 'd',
    semantic: Semantic.RATE,
  });
  expect(ds.field('rate_Orders').semantic).toBe(Semantic.RATE);
  expect(ds.field('rate_Orders').isJoined).toBe(true);
});

test('sum over a joined rate column is refused as it is for an own column', () => {
  const ds = new DatasetDefinition({ name: 'S' })
    .column({
      name: 'rate',
      columnType: ColumnType.DECIMAL,
      friendlyName: 'Rate',
      dataRole: DataRole.MEASURE,
      description: 'd',
      semantic: Semantic.RATE,
    })
    .joinedColumn({
      name: 'rate_Orders',
      columnType: ColumnType.DECIMAL,
      friendlyName: 'Orders rate',
      dataRole: DataRole.MEASURE,
      description: 'd',
      semantic: Semantic.RATE,
    });
  expect(() => ds.field('rate').sum()).toThrow(/Cannot SUM rate field/);
  expect(() => ds.field('rate_Orders').sum()).toThrow(/Cannot SUM rate field/);
});

test('a joined column with no declared semantic still defaults additive', () => {
  const ds = new DatasetDefinition({ name: 'S' }).joinedColumn({
    name: 'cost_Orders',
    columnType: ColumnType.DECIMAL,
    friendlyName: 'Cost',
    dataRole: DataRole.MEASURE,
    description: 'd',
  });
  expect(ds.field('cost_Orders').semantic).toBe(Semantic.ADDITIVE);
  expect(() => ds.field('cost_Orders').sum()).not.toThrow();
});

test('registered specs and toSpec() results are copies: a caller mutating either changes nothing in the definition', () => {
  const filter: FilterSpec = { column: 'brand', values: ['a'], sheets: ['sheet_main'] };
  const column = {
    name: 'region',
    columnType: ColumnType.STRING,
    friendlyName: 'Region',
    dataRole: DataRole.DIMENSION,
    description: 'd',
    synonyms: ['area'],
  };
  const ds = sales().filterColumn(filter).column(column);
  // Mutating the caller's own objects after registration.
  filter.values!.push('b');
  filter.sheets!.length = 0;
  column.synonyms.push('zone');
  expect(ds.toSpec().filters[0].values).toEqual(['a']);
  expect(ds.toSpec().filters[0].sheets).toEqual(['sheet_main']);
  expect(ds.toSpec().columns[3].synonyms).toEqual(['area']);
  // Mutating what toSpec() returned.
  const spec = ds.toSpec();
  spec.filters[0].values!.push('z');
  spec.columns[0].synonyms?.push('z');
  spec.columns.pop();
  expect(ds.toSpec().filters[0].values).toEqual(['a']);
  expect(ds.toSpec().columns).toHaveLength(4);
  expect(ds.toSpec().columns[3].synonyms).toEqual(['area']);
});
