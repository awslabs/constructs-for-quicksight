// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { Visual } from '../../src/generated';
import { QsRawVisual } from '../../src/visuals/other';

test('takes id and dataset from the wrapped visual and returns an equal visual', () => {
  const raw: Visual = {
    insightVisual: {
      visualId: 'ins-1',
      dataSetIdentifier: 'DS',
      insightConfiguration: { computations: [] },
      actions: [],
    },
  };
  const v = new QsRawVisual({ visual: raw });
  expect(v.visualId).toBe('ins-1');
  expect(v.datasetId).toBe('DS');
  expect(v.toVisual({ sheetId: 's', containerWidthPx: 1920 })).toEqual(raw);
});

test('holds its own copy: a template mutated after wrapping changes neither the id it reports nor the visual it returns', () => {
  const template: Visual = {
    insightVisual: {
      visualId: 'ins-1',
      dataSetIdentifier: 'DS',
      insightConfiguration: { computations: [] },
      actions: [],
    },
  };
  const v = new QsRawVisual({ visual: template });
  // The generated members are readonly; the caller's own object is still mutable at runtime.
  const body = template.insightVisual as { visualId?: string; dataSetIdentifier?: string };
  body.visualId = 'changed';
  body.dataSetIdentifier = 'OTHER';
  expect(v.visualId).toBe('ins-1');
  expect(v.datasetId).toBe('DS');
  const out = v.toVisual({ sheetId: 's', containerWidthPx: 1920 });
  expect(out.insightVisual!.visualId).toBe(v.visualId);
  expect(out.insightVisual!.dataSetIdentifier).toBe('DS');
  expect(out).not.toBe(template);
});

test('a wrapped visual with no id gets the derived id once placed, and toVisual carries it', () => {
  const visual: Visual = {
    insightVisual: {
      dataSetIdentifier: 'DS',
      insightConfiguration: { computations: [] },
      actions: [],
    },
  } as unknown as Visual;
  const v = new QsRawVisual({ visual });
  v.placeOn('sheet-1');
  expect(v.visualId).toMatch(/^[0-9a-f]{12}$/);
  expect(v.toVisual({ sheetId: 'sheet-1', containerWidthPx: 1920 }).insightVisual!.visualId).toBe(
    v.visualId,
  );
});

test('toVisual returns a copy each call: mutating one result changes neither the construct nor the next result', () => {
  const v = new QsRawVisual({
    visual: {
      insightVisual: {
        visualId: 'ins-2',
        dataSetIdentifier: 'DS',
        insightConfiguration: { computations: [] },
        actions: [],
      },
    },
  });
  const ctx = { sheetId: 's', containerWidthPx: 1920 };
  const first = v.toVisual(ctx);
  (first.insightVisual as { dataSetIdentifier?: string }).dataSetIdentifier = 'MUTATED';
  const second = v.toVisual(ctx);
  expect(second).not.toBe(first);
  expect(second.insightVisual!.dataSetIdentifier).toBe('DS');
});

test('a wrapped chart kind takes its dataset from the column identifiers in its body, and a body with none is refused by name', () => {
  const chart: Visual = {
    kpiVisual: {
      visualId: 'k-1',
      chartConfiguration: {
        fieldWells: {
          values: [
            {
              numericalMeasureField: {
                fieldId: 'f',
                column: { dataSetIdentifier: 'Sales', columnName: 'cost' },
              },
            },
          ],
        },
      },
    },
  };
  expect(new QsRawVisual({ visual: chart }).datasetId).toBe('Sales');
  expect(() => new QsRawVisual({ visual: { kpiVisual: { visualId: 'k-2' } } })).toThrow(
    /QsRawVisual: the 'kpiVisual' body names no dataset/,
  );
});

const idlessChart = (): Visual =>
  ({
    kpiVisual: {
      chartConfiguration: {
        fieldWells: {
          values: [
            {
              numericalMeasureField: {
                fieldId: 'f',
                column: { dataSetIdentifier: 'Sales', columnName: 'cost' },
              },
            },
          ],
        },
      },
      actions: [],
    },
  }) as unknown as Visual;

test('an id-less body: a nested member edited on the result changes neither the construct nor the next result', () => {
  const v = new QsRawVisual({ visual: idlessChart() });
  v.placeOn('s');
  const ctx = { sheetId: 's', containerWidthPx: 1920 };
  const first = v.toVisual(ctx);
  const wells = first.kpiVisual!.chartConfiguration!.fieldWells as unknown as {
    values: unknown[];
  };
  wells.values.push({ junk: true });
  const second = v.toVisual(ctx);
  expect(second.kpiVisual!.chartConfiguration!.fieldWells!.values).toHaveLength(1);
  expect(second.kpiVisual!.visualId).toBe(v.visualId);
});

test('an id-less wrapped chart keeps the key it had before the dataset was read from the wells; an insight keeps its real dataset id', () => {
  const chart = new QsRawVisual({ visual: idlessChart() });
  const unit = String.fromCharCode(31);
  expect(chart.datasetId).toBe('Sales');
  expect(chart.stableKey).toBe(['QsRawVisual', '', JSON.stringify(idlessChart())].join(unit));
  const insight: Visual = {
    insightVisual: {
      dataSetIdentifier: 'DS',
      insightConfiguration: { computations: [] },
      actions: [],
    },
  } as unknown as Visual;
  expect(new QsRawVisual({ visual: insight }).stableKey).toBe(
    ['QsRawVisual', 'DS', JSON.stringify(insight)].join(unit),
  );
});

test('the dataset of a wrapped chart is read from its wells only, never from an action', () => {
  const chart = idlessChart() as unknown as {
    kpiVisual: { actions: unknown[] };
  };
  chart.kpiVisual.actions = [{ sourceColumn: { dataSetIdentifier: 'Elsewhere', columnName: 'x' } }];
  // The action comes after the wells in key order here, so move it first to prove the wells decide.
  const reordered = {
    kpiVisual: {
      actions: chart.kpiVisual.actions,
      chartConfiguration: (
        idlessChart() as unknown as { kpiVisual: { chartConfiguration: unknown } }
      ).kpiVisual.chartConfiguration,
    },
  } as unknown as Visual;
  expect(new QsRawVisual({ visual: reordered }).datasetId).toBe('Sales');
});

test('refuses a Visual with no member or two members', () => {
  expect(() => new QsRawVisual({ visual: {} })).toThrow(/exactly one visual kind/);
  const two: Visual = { kpiVisual: { visualId: 'a' }, tableVisual: { visualId: 'b' } };
  expect(() => new QsRawVisual({ visual: two })).toThrow(/exactly one visual kind/);
});
