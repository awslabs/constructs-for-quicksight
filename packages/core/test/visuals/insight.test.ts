// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { Computation } from '../../src/generated';
import {
  QsInsight,
  QsPageTitle,
  QsSectionHeader,
  QsSourceDataDate,
} from '../../src/visuals/insight';

const ctx = { sheetId: 's', containerWidthPx: 1920 };

test('passes the narrative and computations through with hidden title and subtitle by default', () => {
  const comp: Computation = {
    uniqueValues: {
      computationId: 'u1',
      name: 'UniqueGroupValues',
      category: {
        categoricalDimensionField: {
          fieldId: 'b.grp.1',
          column: { dataSetIdentifier: 'DS', columnName: 'brand' },
        },
      },
    },
  };
  expect(
    new QsInsight({
      narrative: '<narrative>x</narrative>',
      datasetId: 'DS',
      computations: [comp],
      visualId: 'i1',
    }).toVisual(ctx),
  ).toEqual({
    insightVisual: {
      visualId: 'i1',
      title: { visibility: 'HIDDEN' },
      subtitle: { visibility: 'HIDDEN' },
      insightConfiguration: {
        computations: [comp],
        customNarrative: { narrative: '<narrative>x</narrative>' },
      },
      actions: [],
      dataSetIdentifier: 'DS',
    },
  });
});

test('QsInsight and the page title and section header share one title and subtitle default', () => {
  const insight = new QsInsight({
    narrative: '<narrative>x</narrative>',
    datasetId: 'DS',
    visualId: 'i-1',
  }).toVisual(ctx).insightVisual!;
  for (const v of [
    new QsPageTitle({ text: 'T', datasetId: 'DS', visualId: 'pt-1' }).toVisual(ctx).insightVisual!,
    new QsSectionHeader({ text: 'S', datasetId: 'DS', visualId: 'sh-1' }).toVisual(ctx)
      .insightVisual!,
  ]) {
    expect(v.title).toEqual(insight.title);
    expect(v.subtitle).toEqual(insight.subtitle);
  }
});

test('fontSize must be a pixel length and reaches the narrative escaped', () => {
  for (const bad of ['54.88', '12em', '', '1px" onload="x']) {
    expect(() => new QsPageTitle({ text: 'T', datasetId: 'DS', fontSize: bad })).toThrow(
      /QsPageTitle: fontSize/,
    );
    expect(() => new QsSectionHeader({ text: 'S', datasetId: 'DS', fontSize: bad })).toThrow(
      /QsSectionHeader: fontSize/,
    );
    expect(() => new QsSourceDataDate({ datasetId: 'DS', dateColumn: 'd', fontSize: bad })).toThrow(
      /QsSourceDataDate: fontSize/,
    );
  }
  const ok = new QsPageTitle({
    text: 'T',
    datasetId: 'DS',
    fontSize: '30.5px',
    visualId: 'pt-2',
  }).toVisual(ctx);
  expect(ok.insightVisual!.insightConfiguration!.customNarrative!.narrative).toContain(
    'font-size="30.5px"',
  );
});

test('refuses a narrative that is not wrapped in <narrative>', () => {
  expect(() => new QsInsight({ narrative: 'plain text', datasetId: 'DS' })).toThrow(/<narrative>/);
});
