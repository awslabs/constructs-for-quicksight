// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ParameterControl, SheetControlLayout } from '../../src/visuals/controls';
import { DateFormat } from '../../src/visuals/formats';

test('datePicker emits the MM/DD/YYYY display format, the one the filter builder uses, and a visible title', () => {
  expect(
    ParameterControl.datePicker({
      controlId: 'date-ctrl',
      title: 'Start Date',
      sourceParameter: 'StartDate',
    }),
  ).toEqual({
    dateTimePicker: {
      parameterControlId: 'date-ctrl',
      title: 'Start Date',
      sourceParameterName: 'StartDate',
      displayOptions: {
        dateTimeFormat: DateFormat.MM_DD_YYYY,
        titleOptions: { visibility: 'VISIBLE' },
      },
    },
  });
  expect(
    ParameterControl.datePicker({
      controlId: 'd',
      title: 'D',
      sourceParameter: 'D',
      displayFormat: DateFormat.YYYY_MM_DD,
    }).dateTimePicker!.displayOptions!.dateTimeFormat,
  ).toBe(DateFormat.YYYY_MM_DD);
});

test('dropdown refuses an empty value list by name and still takes a linked column', () => {
  expect(() =>
    ParameterControl.dropdown({ controlId: 'e', title: 'E', sourceParameter: 'E', values: [] }),
  ).toThrow(/Dropdown 'e': values is empty; pass at least one value or a linkToColumn/);
  expect(
    ParameterControl.dropdown({ controlId: 'n', title: 'N', sourceParameter: 'N' }).dropdown!
      .selectableValues,
  ).toBeUndefined();
});

test('singleRow refuses more than 12 controls and a repeated control id by name', () => {
  const twelve = Array.from({ length: 12 }, (_, i) => `c${i}`);
  const row = SheetControlLayout.singleRow(twelve).configuration.gridLayout!.elements;
  expect(row).toHaveLength(12);
  expect(row.every((e) => e.columnSpan === 1)).toBe(true);
  expect(() => SheetControlLayout.singleRow([...twelve, 'c12'])).toThrow(
    /singleRow\(\): 13 controls do not fit the 12-column control grid/,
  );
  expect(() => SheetControlLayout.singleRow(['a', 'b', 'a'])).toThrow(
    /singleRow\(\): control id 'a' is listed twice/,
  );
});

test('dropdown emits selectable values and single or multi select', () => {
  expect(
    ParameterControl.dropdown({
      controlId: 'p',
      title: 'Period',
      sourceParameter: 'Period',
      values: ['Weekly', 'Monthly'],
    }),
  ).toEqual({
    dropdown: {
      parameterControlId: 'p',
      title: 'Period',
      sourceParameterName: 'Period',
      displayOptions: {
        selectAllOptions: { visibility: 'VISIBLE' },
        titleOptions: { visibility: 'VISIBLE' },
      },
      // the generated model spells the dropdown's Type member typeProp (a reserved word takes the Prop suffix)
      typeProp: 'SINGLE_SELECT',
      selectableValues: { values: ['Weekly', 'Monthly'] },
    },
  });
  const linked = ParameterControl.dropdown({
    controlId: 'b',
    title: 'Brand',
    sourceParameter: 'Brand',
    linkToColumn: { dataSetIdentifier: 'DS', columnName: 'brand' },
    multi: true,
  }).dropdown!;
  expect(linked.typeProp).toBe('MULTI_SELECT');
  expect(linked.selectableValues).toEqual({
    linkToDataSetColumn: { dataSetIdentifier: 'DS', columnName: 'brand' },
  });
  expect(() =>
    ParameterControl.dropdown({
      controlId: 'x',
      title: 'X',
      sourceParameter: 'X',
      values: ['a'],
      linkToColumn: { dataSetIdentifier: 'DS', columnName: 'c' },
    }),
  ).toThrow(/values and linkToColumn are exclusive/);
});

test('singleRow spreads controls over the 12-column control grid with a 6-column cap', () => {
  expect(SheetControlLayout.singleRow(['a', 'b', 'c'])).toEqual({
    configuration: {
      gridLayout: {
        elements: [
          { elementId: 'a', elementType: 'PARAMETER_CONTROL', columnSpan: 4, rowSpan: 1 },
          { elementId: 'b', elementType: 'PARAMETER_CONTROL', columnSpan: 4, rowSpan: 1 },
          { elementId: 'c', elementType: 'PARAMETER_CONTROL', columnSpan: 4, rowSpan: 1 },
        ],
      },
    },
  });
  expect(SheetControlLayout.singleRow(['a'], 2).configuration.gridLayout!.elements[0]).toEqual({
    elementId: 'a',
    elementType: 'PARAMETER_CONTROL',
    columnSpan: 6,
    rowSpan: 2,
  });
});
