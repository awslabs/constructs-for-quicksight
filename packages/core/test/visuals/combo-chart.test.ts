// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ColumnType, DataRole, FieldAgg } from '../../src/builders/field-ref';
import { QsComboChart, QsComboChartProps } from '../../src/visuals/charts';

const ctx = { sheetId: 's', containerWidthPx: 1920 };
const col = (name: string) => ({ dataSetIdentifier: 'DS', columnName: name });
const spend: FieldAgg = {
  column: 'spend',
  agg: 'SUM',
  colType: ColumnType.DECIMAL,
  dataRole: DataRole.MEASURE,
  datasetSource: 'DS',
};
const roas: FieldAgg = {
  column: 'roas',
  agg: '',
  colType: ColumnType.DECIMAL,
  dataRole: DataRole.MEASURE,
  datasetSource: 'DS',
};

test('definition snapshot: bars plus a raw line, with secondary axis display options carrying an offset', () => {
  const v = new QsComboChart({
    title: 'Spend vs ROAS',
    datasetId: 'DS',
    categoryColumn: 'date',
    barValues: [spend],
    lineValues: [roas],
    sortBy: 'date',
    secondaryYAxis: true,
    secondaryYAxisOffset: '46px',
    showLineDataLabels: true,
    visualId: 'cb-5',
  }).toVisual(ctx);
  // toStrictEqual: an undefined member counts, so a misspelled or dropped key fails here
  expect(v).toStrictEqual({
    comboChartVisual: {
      visualId: 'cb-5',
      title: {
        visibility: 'VISIBLE',
        formatText: {
          richText:
            '<visual-title>\n  <block align="center">\n    Spend vs ROAS\n  </block>\n</visual-title>',
        },
      },
      subtitle: { visibility: 'VISIBLE' },
      chartConfiguration: {
        fieldWells: {
          comboChartAggregatedFieldWells: {
            category: [
              {
                dateDimensionField: {
                  fieldId: 'date.cat.5',
                  column: col('date'),
                  dateGranularity: 'WEEK',
                  hierarchyId: 'date',
                },
              },
            ],
            barValues: [
              {
                numericalMeasureField: {
                  fieldId: 'spend.bar.5',
                  column: col('spend'),
                  aggregationFunction: { simpleNumericalAggregation: 'SUM' },
                  formatConfiguration: undefined,
                },
              },
            ],
            lineValues: [
              {
                numericalMeasureField: {
                  fieldId: 'roas.line.5',
                  column: col('roas'),
                  aggregationFunction: undefined,
                  formatConfiguration: undefined,
                },
              },
            ],
            colors: [],
          },
        },
        sortConfiguration: {
          categorySort: [{ fieldSort: { fieldId: 'date.cat.5', direction: 'DESC' } }],
        },
        barDataLabels: { visibility: 'HIDDEN' },
        lineDataLabels: { visibility: 'VISIBLE' },
        tooltip: { tooltipVisibility: 'VISIBLE' },
        barsArrangement: undefined,
        legend: { visibility: 'VISIBLE', position: 'BOTTOM', width: undefined },
        secondaryYAxisDisplayOptions: { axisOffset: '46px' },
        referenceLines: undefined,
      },
      actions: [],
      columnHierarchies: [{ dateTimeHierarchy: { hierarchyId: 'date' } }],
    },
  });
});

test('a sort by a line value resolves to the line field id; two bar values with colors are refused; a sortBy outside the wells is refused', () => {
  const v = new QsComboChart({
    title: 'x',
    datasetId: 'DS',
    categoryColumn: 'brand',
    isCategoricalCategory: true,
    barValues: [spend],
    lineValues: [roas],
    sortBy: 'roas',
    visualId: 'cb-6',
  }).toVisual(ctx).comboChartVisual!;
  expect(v.chartConfiguration!.sortConfiguration!.categorySort![0].fieldSort!.fieldId).toBe(
    'roas.line.6',
  );
  expect(v.columnHierarchies).toEqual([]);
  expect(
    () =>
      new QsComboChart({
        title: 'C',
        datasetId: 'DS',
        categoryColumn: 'b',
        barValues: [spend, { ...spend, column: 'x' }],
        lineValues: [],
        sortBy: 'b',
        colorsColumn: 'c',
      }),
  ).toThrow(/at most one barValues entry is allowed \(got 2\). Move extra measures to lineValues/);
  // construction refuses it: no toVisual call is needed
  expect(
    () =>
      new QsComboChart({
        title: 'C',
        datasetId: 'DS',
        categoryColumn: 'b',
        barValues: [spend],
        lineValues: [roas],
        sortBy: 'nope',
        visualId: 'cb-7',
      }),
  ).toThrow(/sortBy 'nope' is not in the field wells \["b","roas","spend"\]/);
});

test('field ids: a repeated bar column needs fieldIds, and a name two wells carry is refused', () => {
  const base = {
    title: 'C',
    datasetId: 'DS',
    categoryColumn: 'date',
    lineValues: [roas],
    sortBy: '',
    visualId: 'cb-8',
  };
  const avg: FieldAgg = { ...spend, agg: 'AVERAGE' };
  expect(() => new QsComboChart({ ...base, barValues: [spend, avg] })).toThrow(
    /^QsComboChart 'C': barValues: column 'spend' appears twice; give each entry a fieldId$/,
  );
  const cfg = new QsComboChart({
    ...base,
    barValues: [
      { ...spend, fieldId: 'spend_sum' },
      { ...avg, fieldId: 'spend_avg' },
    ],
    sortBy: 'spend_avg',
  }).toVisual(ctx).comboChartVisual!.chartConfiguration!;
  expect(
    cfg.fieldWells!.comboChartAggregatedFieldWells!.barValues!.map(
      (m) => m.numericalMeasureField!.fieldId,
    ),
  ).toStrictEqual(['spend_sum', 'spend_avg']);
  expect(cfg.sortConfiguration!.categorySort![0].fieldSort!.fieldId).toBe('spend_avg');
  // an explicit id is one name across both groups
  expect(
    () =>
      new QsComboChart({
        ...base,
        barValues: [{ ...spend, fieldId: 'x' }],
        lineValues: [{ ...roas, fieldId: 'x' }],
      }),
  ).toThrow(/fieldId 'x' is used by more than one entry/);
  // the same column as a bar and as a line is built (the ids differ) but cannot be looked up by its name
  const twice = { ...base, barValues: [spend], lineValues: [spend] };
  expect(() => new QsComboChart(twice).toVisual(ctx)).not.toThrow();
  expect(() => new QsComboChart({ ...twice, sortBy: 'spend' })).toThrow(
    /^QsComboChart 'C': sortBy 'spend' is both a bar value and a line value; name the field id$/,
  );
  expect(() => new QsComboChart({ ...twice, tooltipFields: [{ fieldId: 'spend' }] })).toThrow(
    /tooltip field 'spend' is both a bar value and a line value/,
  );
  const named = {
    ...twice,
    lineValues: [{ ...spend, fieldId: 'spend_line' }],
    sortBy: 'spend_line',
  };
  expect(
    new QsComboChart(named).toVisual(ctx).comboChartVisual!.chartConfiguration!.sortConfiguration!
      .categorySort![0].fieldSort!.fieldId,
  ).toBe('spend_line');
  // the category column used as a value
  const brandBar: FieldAgg = { ...spend, column: 'brand', categorical: true, agg: 'COUNT' };
  expect(
    () =>
      new QsComboChart({
        ...base,
        categoryColumn: 'brand',
        isCategoricalCategory: true,
        barValues: [brandBar],
        sortBy: 'brand',
      }),
  ).toThrow(
    /^QsComboChart 'C': sortBy 'brand' is both a category and a bar value; name the field id$/,
  );
});

const comboBase = {
  title: 'C',
  datasetId: 'DS',
  categoryColumn: 'date',
  barValues: [spend],
  lineValues: [roas],
  sortBy: '',
};
const comboWells = (extra: Partial<QsComboChartProps>) =>
  new QsComboChart({ ...comboBase, visualId: 'cb-10', ...extra }).toVisual(ctx).comboChartVisual!
    .chartConfiguration!.fieldWells!.comboChartAggregatedFieldWells!;

test('the same column twice in the line well needs fieldIds too', () => {
  const twice = [roas, { ...roas, agg: 'AVERAGE' }];
  expect(() => new QsComboChart({ ...comboBase, lineValues: twice })).toThrow(
    /^QsComboChart 'C': lineValues: column 'roas' appears twice; give each entry a fieldId$/,
  );
  const named = [
    { ...roas, fieldId: 'roas_raw' },
    { ...roas, agg: 'AVERAGE', fieldId: 'roas_avg' },
  ];
  expect(
    comboWells({ lineValues: named }).lineValues!.map((m) => m.numericalMeasureField!.fieldId),
  ).toStrictEqual(['roas_raw', 'roas_avg']);
});

test('tooltip fields resolve to the well they name, and an unknown one is refused at construction', () => {
  const cfg = new QsComboChart({
    ...comboBase,
    visualId: 'cb-10',
    tooltipFields: [{ fieldId: 'roas', label: 'ROAS' }, { fieldId: 'spend' }],
  }).toVisual(ctx).comboChartVisual!.chartConfiguration!;
  expect(
    cfg.tooltip!.fieldBasedTooltip!.tooltipFields!.map((t) => t.fieldTooltipItem!.fieldId),
  ).toStrictEqual(['roas.line.10', 'spend.bar.10']);
  expect(() => new QsComboChart({ ...comboBase, tooltipFields: [{ fieldId: 'nope' }] })).toThrow(
    /tooltip field 'nope' is not in the field wells \["date","roas","spend"\]/,
  );
});

test('a colors column fills the colors well, and a numeric colorsColumnType builds a numeric dimension', () => {
  expect(comboWells({ colorsColumn: 'channel' }).colors).toStrictEqual([
    { categoricalDimensionField: { fieldId: 'channel.color.10', column: col('channel') } },
  ]);
  expect(
    comboWells({ colorsColumn: 'tier', colorsColumnType: ColumnType.INTEGER }).colors,
  ).toStrictEqual([{ numericalDimensionField: { fieldId: 'tier.color.10', column: col('tier') } }]);
});

test('the category kind follows categoryColumnType, the date default stays, and the older flag may not contradict it', () => {
  const built = (extra: Partial<QsComboChartProps>) =>
    new QsComboChart({
      ...comboBase,
      categoryColumn: 'tier',
      visualId: 'cb-12',
      ...extra,
    }).toVisual(ctx).comboChartVisual!;
  const category = (extra: Partial<QsComboChartProps>) =>
    built(extra).chartConfiguration!.fieldWells!.comboChartAggregatedFieldWells!.category![0];
  expect(category({}).dateDimensionField!.dateGranularity).toBe('WEEK');
  expect(built({}).columnHierarchies).toStrictEqual([
    { dateTimeHierarchy: { hierarchyId: 'tier' } },
  ]);
  expect(category({ categoryColumnType: ColumnType.INTEGER })).toStrictEqual({
    numericalDimensionField: { fieldId: 'tier.grp.12', column: col('tier') },
  });
  expect(built({ categoryColumnType: ColumnType.INTEGER }).columnHierarchies).toStrictEqual([]);
  expect(category({ categoryColumnType: ColumnType.STRING })).toStrictEqual({
    categoricalDimensionField: { fieldId: 'tier.grp.12', column: col('tier') },
  });
  expect(
    category({ categoryColumnType: ColumnType.DATETIME, categoryGranularity: 'MONTH' }),
  ).toStrictEqual({
    dateDimensionField: {
      fieldId: 'tier.cat.12',
      column: col('tier'),
      dateGranularity: 'MONTH',
      hierarchyId: 'tier',
    },
  });
  expect(category({ isCategoricalCategory: true }).categoricalDimensionField).toBeDefined();
  expect(
    () =>
      new QsComboChart({
        ...comboBase,
        categoryColumnType: ColumnType.DATETIME,
        isCategoricalCategory: true,
      }),
  ).toThrow(
    /^QsComboChart 'C': categoryColumnType DATETIME contradicts isCategoricalCategory true; drop isCategoricalCategory$/,
  );
  expect(
    () =>
      new QsComboChart({
        ...comboBase,
        categoryColumnType: ColumnType.STRING,
        isCategoricalCategory: false,
      }),
  ).toThrow(/categoryColumnType STRING contradicts isCategoricalCategory false/);
  expect(
    () =>
      new QsComboChart({
        ...comboBase,
        categoryColumnType: ColumnType.STRING,
        isCategoricalCategory: true,
      }),
  ).not.toThrow();
});

test('secondaryYAxisOffset needs secondaryYAxis and a pixel length; the flag only carries display options', () => {
  expect(() => new QsComboChart({ ...comboBase, secondaryYAxisOffset: '46px' })).toThrow(
    /^QsComboChart 'C': secondaryYAxisOffset needs secondaryYAxis$/,
  );
  for (const bad of ['46', '46PX', 'px', '4 6px']) {
    expect(
      () => new QsComboChart({ ...comboBase, secondaryYAxis: true, secondaryYAxisOffset: bad }),
    ).toThrow(/secondaryYAxisOffset '.*' must be a string of pixels such as '46px'/);
  }
  for (const ok of ['46px', '1.5px']) {
    expect(
      () => new QsComboChart({ ...comboBase, secondaryYAxis: true, secondaryYAxisOffset: ok }),
    ).not.toThrow();
  }
  const cfg = (extra: Partial<QsComboChartProps>) =>
    new QsComboChart({ ...comboBase, visualId: 'cb-13', ...extra }).toVisual(ctx).comboChartVisual!
      .chartConfiguration!;
  expect(cfg({ secondaryYAxis: true }).secondaryYAxisDisplayOptions).toStrictEqual({
    axisOffset: undefined,
  });
  expect(cfg({}).secondaryYAxisDisplayOptions).toBeUndefined();
  expect(cfg({ secondaryYAxis: true })).not.toHaveProperty('singleAxisOptions');
});
