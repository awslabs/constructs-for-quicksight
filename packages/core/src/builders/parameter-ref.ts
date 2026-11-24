// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { Param } from '../expr';

export enum ParameterType {
  STRING = 'String',
  INTEGER = 'Integer',
  DATETIME = 'DateTime',
  DECIMAL = 'Decimal',
}
export enum ParameterControlType {
  DROPDOWN = 'Dropdown',
  DATE_TIME_PICKER = 'DateTimePicker',
  TEXT_FIELD = 'TextField',
  SLIDER = 'Slider',
  LIST = 'List',
}

/** Where a control's selectable values come from: a dataset column. */
export interface ValuesFrom {
  readonly dataset: string;
  readonly column: string;
}

/** A parameter control a sheet declares; the family builder turns it into a generated ParameterControl. */
export interface ParameterControlSpec {
  readonly parameterName: string;
  readonly paramType: ParameterType;
  readonly controlType: ParameterControlType;
  readonly title?: string;
  readonly values?: string[];
  readonly valuesFrom?: ValuesFrom;
  readonly multiSelect: boolean;
  readonly defaultValue?: string;
}

export interface ParameterRefProps {
  readonly name: string;
  readonly paramType?: ParameterType;
  readonly defaultValue?: string;
  readonly valuesFrom?: ValuesFrom;
  readonly control?: ParameterControlType;
  /** Whether the parameter's controls are multi-select. Absent, false: the controls are single-select. */
  readonly multiSelect?: boolean;
}
export interface ControlOptions {
  readonly title?: string;
  readonly values?: string[];
  readonly multiSelect?: boolean;
}

/** A parameter name enriched with its type and default; `expr()` is the `${Name}` reference. */
export class ParameterRef {
  public readonly name: string;
  public readonly paramType: ParameterType;
  public readonly defaultValue?: string;
  public readonly valuesFrom?: ValuesFrom;
  public readonly control?: ParameterControlType;
  public readonly multiSelect: boolean;
  constructor(props: ParameterRefProps) {
    this.name = props.name;
    this.paramType = props.paramType ?? ParameterType.STRING;
    this.defaultValue = props.defaultValue;
    this.valuesFrom = props.valuesFrom;
    this.control = props.control;
    this.multiSelect = props.multiSelect ?? false;
  }
  /** The `${Name}` reference as a string: the Param node's rendering, so the one name check applies. */
  public expr(): string {
    return this.param().render();
  }
  /** The same reference as an expression node; the name check (non-empty, no brace) runs here. */
  public param(): Param {
    return new Param(this.name);
  }
  /** A dropdown; `opts.multiSelect` overrides the parameter's own multiSelect. */
  public dropdown(opts: ControlOptions = {}): ParameterControlSpec {
    return this.spec(
      ParameterControlType.DROPDOWN,
      opts,
      opts.multiSelect ?? this.multiSelect,
      true,
    );
  }
  /** A date picker: a single value with no value list, so `values` and `multiSelect` are refused. */
  public datePicker(opts: ControlOptions = {}): ParameterControlSpec {
    this.refuseValueOptions('datePicker', opts);
    return this.spec(ParameterControlType.DATE_TIME_PICKER, opts, true, false);
  }
  /** A text field: a single value with no value list, so `values` and `multiSelect` are refused. */
  public textField(opts: ControlOptions = {}): ParameterControlSpec {
    this.refuseValueOptions('textField', opts);
    return this.spec(ParameterControlType.TEXT_FIELD, opts, true, false);
  }
  /** A list; `opts.multiSelect` overrides the parameter's own multiSelect. */
  public listControl(opts: ControlOptions = {}): ParameterControlSpec {
    return this.spec(ParameterControlType.LIST, opts, opts.multiSelect ?? this.multiSelect, true);
  }
  /** A slider: a single value with no value list, so `values` and `multiSelect` are refused. */
  public slider(opts: ControlOptions = {}): ParameterControlSpec {
    this.refuseValueOptions('slider', opts);
    return this.spec(ParameterControlType.SLIDER, opts, true, false);
  }
  /** A single-value control cannot carry a value list or a multi-select flag; dropping one silently would hide a misdeclared control. */
  private refuseValueOptions(control: string, opts: ControlOptions): void {
    const given = (['values', 'multiSelect'] as const).filter((k) => opts[k] !== undefined);
    if (given.length) {
      throw new Error(
        `ParameterRef '${this.name}': ${control}() cannot use ${given.join(' or ')}; a ${control} is a single value with no value list`,
      );
    }
  }
  private spec(
    controlType: ParameterControlType,
    opts: ControlOptions,
    multiSelect: boolean,
    withValues: boolean,
  ): ParameterControlSpec {
    return {
      parameterName: this.name,
      paramType: this.paramType,
      controlType,
      title: opts.title ?? this.name,
      values: withValues ? opts.values : undefined,
      valuesFrom: withValues ? this.valuesFrom : undefined,
      multiSelect,
      defaultValue: this.defaultValue,
    };
  }
}
