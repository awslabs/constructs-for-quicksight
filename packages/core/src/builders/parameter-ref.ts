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

/** The names a parameter declaration may carry: letters and digits only, the pattern CFQ-PARAMS-002 requires. */
const DECLARABLE_NAME = /^[a-zA-Z0-9]+$/;

/**
 * A parameter name enriched with its type and default; `expr()` is the `${Name}` reference. The name must be one a declaration
 * can hold (letters and digits, as CFQ-PARAMS-002 requires), so a name that no declaration could carry fails at construction
 * instead of rendering a reference to a parameter that cannot exist. The expression nodes themselves stay permissive about a
 * name, because the parser reads names that are not declarable, such as `$aws:user`.
 */
export class ParameterRef {
  public readonly name: string;
  public readonly paramType: ParameterType;
  public readonly defaultValue?: string;
  public readonly valuesFrom?: ValuesFrom;
  public readonly control?: ParameterControlType;
  public readonly multiSelect: boolean;
  constructor(props: ParameterRefProps) {
    if (typeof props.name !== 'string' || !DECLARABLE_NAME.test(props.name)) {
      throw new Error(
        `ParameterRef name ${JSON.stringify(props.name)} must match ^[a-zA-Z0-9]+$, the pattern CFQ-PARAMS-002 requires of a declared parameter name`,
      );
    }
    this.name = props.name;
    this.paramType = props.paramType ?? ParameterType.STRING;
    this.defaultValue = props.defaultValue;
    this.valuesFrom = props.valuesFrom;
    this.control = props.control;
    this.multiSelect = props.multiSelect ?? false;
  }
  /** The `${Name}` reference as a string: the Param node's rendering. */
  public expr(): string {
    return this.param().render();
  }
  /** The same reference as an expression node; the node's own name check (non-empty) runs here, after the construction check. */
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
