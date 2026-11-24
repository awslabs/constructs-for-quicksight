// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  ColumnIdentifier,
  LayoutElementType,
  ParameterControl as ParameterControlStruct,
  SheetControlLayout as SheetControlLayoutStruct,
  SheetControlListType,
  Visibility,
} from '../generated';
import { DateFormat } from './formats';

/**
 * The display format a date picker takes when none is given. The service documents no default for the member, so the package
 * picks one; the filter builder's date pickers import it from here. The family builder's parameter controls name no format.
 */
export const DEFAULT_DATE_PICKER_FORMAT: string = DateFormat.MM_DD_YYYY;

export interface DatePickerControlProps {
  readonly controlId: string;
  readonly title: string;
  readonly sourceParameter: string;
  readonly displayFormat?: string;
}

export interface DropdownControlProps {
  readonly controlId: string;
  readonly title: string;
  readonly sourceParameter: string;
  /** Static selectable values; exclusive with linkToColumn. */
  readonly values?: string[];
  /** Selectable values read from a dataset column. */
  readonly linkToColumn?: ColumnIdentifier;
  readonly multi?: boolean;
}

/** Sheet-level parameter controls a sheet declares itself (the family builder adds the ones derived from parameters). */
export class ParameterControl {
  public static datePicker(p: DatePickerControlProps): ParameterControlStruct {
    return {
      dateTimePicker: {
        parameterControlId: p.controlId,
        title: p.title,
        sourceParameterName: p.sourceParameter,
        displayOptions: {
          dateTimeFormat: p.displayFormat ?? DEFAULT_DATE_PICKER_FORMAT,
          titleOptions: { visibility: Visibility.VISIBLE },
        },
      },
    };
  }

  public static dropdown(p: DropdownControlProps): ParameterControlStruct {
    if (p.values && p.linkToColumn) {
      throw new Error(`Dropdown '${p.controlId}': values and linkToColumn are exclusive`);
    }
    if (p.values && !p.values.length) {
      throw new Error(
        `Dropdown '${p.controlId}': values is empty; pass at least one value or a linkToColumn`,
      );
    }
    return {
      dropdown: {
        parameterControlId: p.controlId,
        title: p.title,
        sourceParameterName: p.sourceParameter,
        displayOptions: {
          selectAllOptions: { visibility: Visibility.VISIBLE },
          titleOptions: { visibility: Visibility.VISIBLE },
        },
        typeProp: p.multi ? SheetControlListType.MULTI_SELECT : SheetControlListType.SINGLE_SELECT,
        selectableValues: p.values
          ? { values: p.values }
          : p.linkToColumn
            ? { linkToDataSetColumn: p.linkToColumn }
            : undefined,
      },
    };
  }

  private constructor() {}
}

/** SheetControlLayouts use a 12-column grid (ColumnIndex 0-11) with a maximum ColumnSpan of 6. */
export class SheetControlLayout {
  public static singleRow(controlIds: string[], rowSpan: number = 1): SheetControlLayoutStruct {
    const n = controlIds.length;
    if (n > 12) {
      throw new Error(
        `singleRow(): ${n} controls do not fit the 12-column control grid at one column each`,
      );
    }
    const repeated = controlIds.find((id, i) => controlIds.indexOf(id) !== i);
    if (repeated !== undefined) {
      throw new Error(`singleRow(): control id '${repeated}' is listed twice`);
    }
    const span = n > 0 ? Math.min(Math.floor(12 / n), 6) : 6;
    return {
      configuration: {
        gridLayout: {
          elements: controlIds.map((id) => ({
            elementId: id,
            elementType: LayoutElementType.PARAMETER_CONTROL,
            columnSpan: span,
            rowSpan,
          })),
        },
      },
    };
  }

  private constructor() {}
}
