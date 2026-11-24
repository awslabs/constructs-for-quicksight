// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ColumnType, DataRole, FieldAgg } from '../../src/builders/field-ref';
import { QsWordCloud } from '../../src/visuals/wordcloud';

const ctx = { sheetId: 's', containerWidthPx: 1920 };
const col = (name: string) => ({ dataSetIdentifier: 'DS', columnName: name });
const mentions: FieldAgg = {
  column: 'mentions',
  agg: 'SUM',
  colType: ColumnType.INTEGER,
  dataRole: DataRole.MEASURE,
  datasetSource: 'DS',
};

test('definition snapshot: words sized by a measure and sorted by it', () => {
  const v = new QsWordCloud({
    title: 'Words',
    datasetId: 'DS',
    groupByColumn: 'term',
    size: mentions,
    sortBy: 'mentions',
    visualId: 'wc-2',
  }).toVisual(ctx);
  expect(v).toEqual({
    wordCloudVisual: {
      visualId: 'wc-2',
      title: {
        visibility: 'VISIBLE',
        formatText: {
          richText:
            '<visual-title>\n  <block align="center">\n    Words\n  </block>\n</visual-title>',
        },
      },
      subtitle: { visibility: 'VISIBLE' },
      chartConfiguration: {
        fieldWells: {
          wordCloudAggregatedFieldWells: {
            groupBy: [
              { categoricalDimensionField: { fieldId: 'term.grp.2', column: col('term') } },
            ],
            size: [
              {
                numericalMeasureField: {
                  fieldId: 'mentions.size.2',
                  column: col('mentions'),
                  aggregationFunction: { simpleNumericalAggregation: 'SUM' },
                },
              },
            ],
          },
        },
        sortConfiguration: {
          categorySort: [{ fieldSort: { fieldId: 'mentions.size.2', direction: 'DESC' } }],
          categoryItemsLimit: { otherCategories: 'INCLUDE' },
        },
        wordCloudOptions: { wordOrientation: 'HORIZONTAL', wordPadding: 'SMALL' },
      },
      actions: [],
      columnHierarchies: [],
    },
  });
});

test('without a size the sort is by the group field; a sortBy outside the wells is refused', () => {
  const w = new QsWordCloud({
    title: 'x',
    datasetId: 'DS',
    groupByColumn: 'term',
    sortBy: 'term',
    visualId: 'wc-1',
  }).toVisual(ctx).wordCloudVisual!.chartConfiguration!;
  expect(w.fieldWells!.wordCloudAggregatedFieldWells!.size).toEqual([]);
  expect(w.sortConfiguration!.categorySort![0].fieldSort!.fieldId).toBe('term.grp.1');
  expect(
    () =>
      new QsWordCloud({
        title: 'W',
        datasetId: 'DS',
        groupByColumn: 'term',
        size: mentions,
        sortBy: 'nope',
      }),
  ).toThrow(/^QsWordCloud 'W': sortBy 'nope' is not in the field wells \["mentions","term"\]$/);
});

test('the size well keeps the aggregate it was given: a COUNT of a text column is categorical, a raw field is not re-aggregated', () => {
  const terms: FieldAgg = {
    column: 'term',
    agg: 'COUNT',
    categorical: true,
    colType: ColumnType.STRING,
    dataRole: DataRole.DIMENSION,
    datasetSource: 'DS',
  };
  const counted = new QsWordCloud({
    title: 'x',
    datasetId: 'DS',
    groupByColumn: 'topic',
    size: terms,
    sortBy: 'term',
    visualId: 'wc-2',
  }).toVisual(ctx).wordCloudVisual!.chartConfiguration!;
  expect(counted.fieldWells!.wordCloudAggregatedFieldWells!.size![0]).toEqual({
    categoricalMeasureField: {
      fieldId: 'term.size.2',
      column: col('term'),
      aggregationFunction: 'COUNT',
    },
  });
  const raw = new QsWordCloud({
    title: 'x',
    datasetId: 'DS',
    groupByColumn: 'topic',
    size: { ...mentions, agg: '' },
    sortBy: 'mentions',
    visualId: 'wc-3',
  }).toVisual(ctx).wordCloudVisual!.chartConfiguration!;
  expect(raw.fieldWells!.wordCloudAggregatedFieldWells!.size![0].numericalMeasureField).toEqual({
    fieldId: 'mentions.size.3',
    column: col('mentions'),
  });
});

test('a column that is both the group and the size well is refused, because sortBy would name two fields', () => {
  expect(
    () =>
      new QsWordCloud({
        title: 'W',
        datasetId: 'DS',
        groupByColumn: 'mentions',
        size: mentions,
        sortBy: 'mentions',
      }),
  ).toThrow(/column 'mentions' is both the group and the size well/);
});
