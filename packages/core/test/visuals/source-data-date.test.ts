// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QsSourceDataDate, SourceDataDateMode } from '../../src/visuals/insight';

test('renders the MAXIMUM-over-COUNT computation, the busiest day, and the label narrative', () => {
  const v = new QsSourceDataDate({
    datasetId: 'DS',
    dateColumn: 'data_through',
    visualId: 'sdd-1',
  }).toVisual({
    sheetId: 's',
    containerWidthPx: 1920,
  });
  expect(v).toEqual({
    insightVisual: {
      visualId: 'sdd-1',
      title: { visibility: 'HIDDEN' },
      subtitle: { visibility: 'HIDDEN' },
      insightConfiguration: {
        computations: [
          {
            maximumMinimum: {
              computationId: 'sdd-sdd-1',
              name: 'SourceDataDate',
              typeProp: 'MAXIMUM',
              time: {
                dateDimensionField: {
                  fieldId: 'data_through.sdd.sdd-1',
                  column: { dataSetIdentifier: 'DS', columnName: 'data_through' },
                },
              },
              value: {
                dateMeasureField: {
                  fieldId: 'data_through.sdd-val.sdd-1',
                  column: { dataSetIdentifier: 'DS', columnName: 'data_through' },
                  aggregationFunction: 'COUNT',
                },
              },
            },
          },
        ],
        customNarrative: {
          narrative:
            '<narrative>\n  <block align="left">\n    <inline font-size="12px" color="#888888">\n      <b>Source Data Date:</b> <expression>SourceDataDate.timeValue.formattedValue</expression>\n    </inline>\n  </block>\n</narrative>',
        },
      },
      actions: [],
      dataSetIdentifier: 'DS',
    },
  });
});

const valueOf = (mode?: SourceDataDateMode | string) =>
  new QsSourceDataDate({
    datasetId: 'DS',
    dateColumn: 'order_date',
    visualId: 'sdd-2',
    mode: mode as SourceDataDateMode | undefined, // untyped callers can pass any string; the runtime guard refuses it
  }).toVisual({ sheetId: 's', containerWidthPx: 1920 }).insightVisual!.insightConfiguration!
    .computations![0].maximumMinimum!.value!.dateMeasureField!;

test('the default is the day with the most rows, the shape the service is known to accept', () => {
  expect(valueOf().aggregationFunction).toBe('COUNT');
  expect(valueOf(SourceDataDateMode.MODAL).aggregationFunction).toBe('COUNT');
});

test('mode LATEST shows the latest day on an event table, as an opt-in', () => {
  expect(valueOf(SourceDataDateMode.LATEST).aggregationFunction).toBe('MAX');
});

test('the enum carries the two modes by their documented strings', () => {
  expect(SourceDataDateMode.LATEST).toBe('latest');
  expect(SourceDataDateMode.MODAL).toBe('modal');
});

test('a mode other than latest or modal is refused by name', () => {
  expect(() => valueOf('earliest')).toThrow(
    /QsSourceDataDate: mode 'earliest' must be 'latest' or 'modal'/,
  );
});

test('description text box carries the sheet hint in its id', () => {
  expect(QsSourceDataDate.descriptionTextBox('main').sheetTextBoxId).toBe('sdd-desc-main');
  expect(QsSourceDataDate.descriptionTextBox().content).toContain('<b>Source Data Dates</b>');
});
