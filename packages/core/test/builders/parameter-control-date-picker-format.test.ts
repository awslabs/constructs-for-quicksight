// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { FilterBuilder } from '../../src/builders/filter-builder';
import { FilterControlType, FilterType } from '../../src/builders/dataset-definition';
import { ColumnType, DataRole } from '../../src/builders/field-ref';
import { ParameterType } from '../../src/builders/parameter-ref';
import { DEFAULT_DATE_PICKER_FORMAT } from '../../src/visuals/controls';

const datePickerSpec = {
  column: 'date',
  parameter: 'SelectedDate',
  control: FilterControlType.DATE_TIME_PICKER,
  title: 'Select Date',
};

type ParameterControlResult = ReturnType<typeof FilterBuilder.parameterControl>;

const pickerFormat = (control: ParameterControlResult): string | undefined =>
  control?.dateTimePicker?.displayOptions?.dateTimeFormat;

describe('parameter control date-picker format', () => {
  it('uses the sheet controls default format', () => {
    const control = FilterBuilder.parameterControl(datePickerSpec, 'sheet_main');
    expect(pickerFormat(control)).toBe(DEFAULT_DATE_PICKER_FORMAT);
  });

  it('follows the sheet controls default when that constant changes', () => {
    const planted = 'DD-MM-YYYY';
    expect(planted).not.toBe(DEFAULT_DATE_PICKER_FORMAT);
    jest.isolateModules(() => {
      jest.doMock('../../src/visuals/controls', () => ({
        ...jest.requireActual('../../src/visuals/controls'),
        DEFAULT_DATE_PICKER_FORMAT: planted,
      }));
      const isolated = jest.requireActual<typeof import('../../src/builders/filter-builder')>(
        '../../src/builders/filter-builder',
      );
      const control = isolated.FilterBuilder.parameterControl(datePickerSpec, 'sheet_main');
      expect(pickerFormat(control)).toBe(planted);
    });
    jest.dontMock('../../src/visuals/controls');
  });

  it('is the format on the control a dashboard of filters builds, on every sheet that shows it', () => {
    const out = FilterBuilder.filtersFromDatasets(
      {
        Sales: {
          name: 'Sales',
          identifier: 'sales',
          columns: [
            {
              name: 'date',
              friendlyName: 'Date',
              columnType: ColumnType.DATETIME,
              dataRole: DataRole.DIMENSION,
              description: 'date',
            },
          ],
          joinedColumns: [],
          filters: [{ ...datePickerSpec, filterType: FilterType.TIME, value: '2026-01-01' }],
          calculatedFields: [],
          datasetCalculatedFields: [],
          parameters: [{ name: 'SelectedDate', paramType: ParameterType.DATETIME }],
        },
      },
      { sheet_main: 'M', sheet_two: 'T' },
    );
    expect(Object.keys(out.sheetParameterControls).sort()).toEqual(['sheet_main', 'sheet_two']);
    for (const sheet of ['sheet_main', 'sheet_two']) {
      const controls = out.sheetParameterControls[sheet];
      expect(controls).toHaveLength(1);
      expect(pickerFormat(controls[0])).toBe(DEFAULT_DATE_PICKER_FORMAT);
      expect(controls[0].dateTimePicker?.sourceParameterName).toBe('SelectedDate');
    }
  });
});
