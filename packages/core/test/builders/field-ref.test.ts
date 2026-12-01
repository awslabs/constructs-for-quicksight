// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ColumnType, DataRole, FieldRef, FormatHint, Semantic } from '../../src/builders/field-ref';
import { Formats } from '../../src/visuals/formats';

const cost = new FieldRef({
  name: 'Ad Spend',
  colType: ColumnType.DECIMAL,
  dataRole: DataRole.MEASURE,
  datasetSource: 'Sales',
  formatHint: FormatHint.CURRENCY,
  rawName: 'cost',
  datasetName: 'Sales',
});
const brand = new FieldRef({
  name: 'Brand',
  colType: ColumnType.STRING,
  dataRole: DataRole.DIMENSION,
  datasetSource: 'Sales',
});

test('reference() braces the display name and expr() renders the same', () => {
  expect(cost.reference()).toBe('{Ad Spend}');
  expect(cost.expr().render()).toBe('{Ad Spend}');
});

test('reference() and expr() share the node name check: only an empty column name is refused, and a brace is written as the grammar spells it', () => {
  // This library ends a name at the first closing brace that no backslash escapes:
  // a closing brace inside a name is written \}, and an opening brace is written as it is.
  const odd = new FieldRef({
    name: 'a}b',
    colType: ColumnType.STRING,
    dataRole: DataRole.DIMENSION,
    datasetSource: 'S',
  });
  expect(odd.reference()).toBe('{a\\}b}');
  expect(odd.expr().render()).toBe('{a\\}b}');
  const open = new FieldRef({
    name: 'a{b',
    colType: ColumnType.STRING,
    dataRole: DataRole.DIMENSION,
    datasetSource: 'S',
  });
  expect(open.reference()).toBe('{a{b}');
  expect(open.expr().render()).toBe('{a{b}');
  expect(open.expr().name).toBe('a{b');
  expect(() => FieldRef.fromRaw('').reference()).toThrow(/A field name may not be empty/);
  expect(() => FieldRef.fromRaw('').expr()).toThrow(/A field name may not be empty/);
});

test('min(), max(), raw() and avg() carry their aggregation and the hint format', () => {
  expect(cost.min().agg).toBe('MIN');
  expect(cost.max().agg).toBe('MAX');
  expect(cost.raw().agg).toBe('');
  expect(cost.raw().fmt).toEqual(Formats.forHint(FormatHint.CURRENCY));
  expect(cost.avg()).toMatchObject({ agg: 'AVERAGE', column: 'Ad Spend', categorical: false });
});

test('suffixed() appends the dataset name to a joined column and leaves an unjoined one alone', () => {
  const joined = new FieldRef({
    name: 'units',
    colType: ColumnType.INTEGER,
    dataRole: DataRole.MEASURE,
    datasetSource: 'inv-ds',
    datasetName: 'Inventory',
    isJoined: true,
  });
  expect(joined.suffixed()).toBe('units_Inventory');
  expect(cost.suffixed()).toBe('Ad Spend');
  // Idempotent: a name that already carries the suffix is returned as it is.
  const already = new FieldRef({
    name: 'units_Inventory',
    colType: ColumnType.INTEGER,
    dataRole: DataRole.MEASURE,
    datasetSource: 'inv-ds',
    datasetName: 'Inventory',
    isJoined: true,
  });
  expect(already.suffixed()).toBe('units_Inventory');
});

test('sum() carries the column, SUM and the hint format', () => {
  const agg = cost.sum();
  expect(agg).toEqual({
    column: 'Ad Spend',
    agg: 'SUM',
    fmt: Formats.forHint(FormatHint.CURRENCY),
    categorical: false,
    colType: ColumnType.DECIMAL,
    dataRole: DataRole.MEASURE,
    datasetSource: 'Sales',
    formatHint: FormatHint.CURRENCY,
  });
});

test('an explicit fmt wins over the hint', () => {
  expect(cost.sum(Formats.PERCENTAGE).fmt).toBe(Formats.PERCENTAGE);
});

test('count() on a STRING column is categorical', () => {
  expect(brand.count().categorical).toBe(true);
  expect(brand.distinctCount().agg).toBe('DISTINCT_COUNT');
  expect(cost.count().categorical).toBe(false);
});

test('dim() and dateDim() are dimensions with no aggregation', () => {
  expect(brand.dim('Brand label')).toEqual({
    column: 'Brand',
    agg: '',
    label: 'Brand label',
    colType: ColumnType.STRING,
    dataRole: DataRole.DIMENSION,
    datasetSource: 'Sales',
    categorical: false,
  });
  const day = new FieldRef({
    name: 'day',
    colType: ColumnType.DATETIME,
    dataRole: DataRole.DIMENSION,
    datasetSource: 'Sales',
  });
  const d = day.dateDim('MONTH');
  expect(d.colType).toBe(ColumnType.DATETIME);
  expect(d.granularity).toBe('MONTH');
  expect(brand.dateDim().colType).toBe(ColumnType.DATETIME); // a date held as text is admitted
});

test('dim() keeps the column data role, so a measure listed as a dimension is still a measure', () => {
  expect(cost.dim().dataRole).toBe(DataRole.MEASURE);
  expect(brand.dim().dataRole).toBe(DataRole.DIMENSION);
});

test('dateDim() refuses a numeric column and a granularity outside the generated values', () => {
  expect(() => cost.dateDim('MONTH')).toThrow(
    /dateDim\(\) on 'Ad Spend': a DECIMAL column is not a date/,
  );
  expect(() => brand.dateDim('FORTNIGHT')).toThrow(/granularity 'FORTNIGHT' is not one of/);
});

test('rate semantics refuse SUM and cumulative semantics refuse SUM and AVERAGE', () => {
  const rate = new FieldRef({
    name: 'CTR',
    colType: ColumnType.DECIMAL,
    dataRole: DataRole.MEASURE,
    datasetSource: 'S',
    semantic: Semantic.RATE,
  });
  expect(() => rate.sum()).toThrow(/Cannot SUM rate field 'CTR'/);
  const cum = new FieldRef({
    name: 'Running',
    colType: ColumnType.DECIMAL,
    dataRole: DataRole.MEASURE,
    datasetSource: 'S',
    semantic: Semantic.CUMULATIVE,
  });
  expect(() => cum.sum()).toThrow(/Cannot SUM cumulative field/);
  expect(() => cum.avg()).toThrow(/Cannot AVG cumulative field/);
  const perUnit = new FieldRef({
    name: 'ASP',
    colType: ColumnType.DECIMAL,
    dataRole: DataRole.MEASURE,
    datasetSource: 'S',
    semantic: Semantic.AVERAGE,
  });
  expect(() => perUnit.sum()).toThrow(/Cannot SUM average field/);
});

test('fromRaw() is a STRING dimension with no hint', () => {
  const r = FieldRef.fromRaw('anything', 'DS');
  expect(r.colType).toBe(ColumnType.STRING);
  expect(r.dataRole).toBe(DataRole.DIMENSION);
  expect(r.isDimension()).toBe(true);
  expect(r.isDate()).toBe(false);
});

test('stock and entity-id semantics refuse the aggregations the source only warned about', () => {
  const stock = new FieldRef({
    name: 'On Hand',
    colType: ColumnType.INTEGER,
    dataRole: DataRole.MEASURE,
    datasetSource: 'S',
    semantic: Semantic.STOCK,
  });
  expect(() => stock.sum()).toThrow(/SUM on stock field 'On Hand'/);
  const id = new FieldRef({
    name: 'Item Id',
    colType: ColumnType.STRING,
    dataRole: DataRole.DIMENSION,
    datasetSource: 'S',
    semantic: Semantic.ENTITY_ID,
  });
  expect(() => id.count()).toThrow(/COUNT on entity id 'Item Id'/);
  expect(() => id.sum()).toThrow(/SUM on entity id 'Item Id'/);
  expect(() => id.avg()).toThrow(/AVERAGE on entity id 'Item Id'/);
  expect(id.distinctCount().agg).toBe('DISTINCT_COUNT');
});

describe('isJoined does not alter the semantic refusals', () => {
  const joinedRef = (name: string, semantic: Semantic) =>
    new FieldRef({
      name,
      colType: ColumnType.DECIMAL,
      dataRole: DataRole.MEASURE,
      datasetSource: 'inv-ds',
      datasetName: 'Inventory',
      isJoined: true,
      semantic,
    });

  test('a joined RATE column refuses sum() and count() as an own column does', () => {
    const rate = joinedRef('Fill Rate', Semantic.RATE);
    expect(() => rate.sum()).toThrow(/Cannot SUM rate field 'Fill Rate'/);
    expect(() => rate.count()).toThrow(/COUNT on rate field 'Fill Rate'/);
    expect(rate.avg().agg).toBe('AVERAGE');
  });

  test('a joined CUMULATIVE column refuses sum() and avg() as an own column does', () => {
    const cum = joinedRef('Running Units', Semantic.CUMULATIVE);
    expect(() => cum.sum()).toThrow(/Cannot SUM cumulative field 'Running Units'/);
    expect(() => cum.avg()).toThrow(/Cannot AVG cumulative field 'Running Units'/);
    expect(cum.max().agg).toBe('MAX');
  });

  test('a joined ENTITY_ID column refuses count(), sum() and avg() as an own column does', () => {
    const id = joinedRef('Item Id', Semantic.ENTITY_ID);
    expect(() => id.count()).toThrow(/COUNT on entity id 'Item Id'/);
    expect(() => id.sum()).toThrow(/SUM on entity id 'Item Id'/);
    expect(() => id.avg()).toThrow(/AVERAGE on entity id 'Item Id'/);
    expect(id.distinctCount().agg).toBe('DISTINCT_COUNT');
  });
});
