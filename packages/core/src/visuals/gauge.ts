// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  ArcAxisConfiguration,
  ArcConfiguration,
  ArcThicknessOptions,
  ComparisonMethod,
  MeasureField,
  PrimaryValueDisplayType,
  SelectedTooltipType,
  Visual,
} from '../generated';
import { FieldAgg } from '../builders/field-ref';
import {
  QsVisual,
  SheetContext,
  TooltipFieldSpec,
  columnId,
  measureField,
  numericTail,
  subtitleProp,
  titleProp,
} from './base';
import { buildTooltip } from './charts';
import { requireHexColor } from './colors';

export interface QsGaugeChartProps {
  readonly title: string;
  readonly datasetId: string;
  readonly value: FieldAgg;
  /** Colored arc segments: LARGE arc thickness and an axis from 0 (arcMin defaults to 0 when this is set). */
  readonly arcRanges?: boolean;
  /** Needs a targetColumn to compare the value against. */
  readonly comparison?: ComparisonMethod;
  readonly tooltipFields?: TooltipFieldSpec[];
  readonly arcMin?: number;
  readonly arcMax?: number;
  /** The arc's thickness (the generated ArcConfiguration.arcThickness); the service's arcAngle in degrees is not carried. When both arcRanges and arcAngle are set, arcAngle wins. */
  readonly arcAngle?: ArcThicknessOptions;
  readonly foregroundColor?: string;
  /** A column read as the target (the service takes no static target value). */
  readonly targetColumn?: string;
  readonly subtitle?: string;
  readonly visualId?: string;
}

/** The axis minimum: the caller's arcMin, else 0 when arcRanges promises an axis from 0, else none. */
function effectiveArcMin(p: QsGaugeChartProps): number | undefined {
  return p.arcMin ?? (p.arcRanges ? 0 : undefined);
}

export class QsGaugeChart extends QsVisual {
  private readonly p: QsGaugeChartProps;

  constructor(props: QsGaugeChartProps) {
    super(
      props.datasetId,
      'QsGaugeChart',
      [props.value.column, ...(props.targetColumn ? [props.targetColumn] : [])],
      props.visualId,
    );
    const owner = `QsGaugeChart '${props.title}'`;
    for (const t of props.tooltipFields ?? []) {
      this.requireWellColumn('tooltip field', t.fieldId, props.title);
    }
    if (props.comparison && !props.targetColumn) {
      throw new Error(`${owner}: comparison needs a targetColumn to compare the value against`);
    }
    const arcMin = effectiveArcMin(props);
    if (arcMin !== undefined && props.arcMax !== undefined && arcMin > props.arcMax) {
      const where = props.arcMin === undefined ? ' (the default with arcRanges)' : '';
      throw new Error(`${owner}: arcMin ${arcMin}${where} is greater than arcMax ${props.arcMax}`);
    }
    if (props.foregroundColor !== undefined) {
      requireHexColor(owner, 'foregroundColor', props.foregroundColor);
    }
    this.p = props;
  }

  public toVisual(_ctx: SheetContext): Visual {
    const p = this.p;
    const suffix = numericTail(this.visualId);
    const fid = `${p.value.column}.val.${suffix}`;
    // FieldRef decided the measure's kind (a COUNT over a STRING column is categorical); pass it through unchanged.
    const values: MeasureField[] = [measureField(this.datasetId, p.value, fid)];
    // The service documents HIDDEN, COMPARISON and ACTUAL only; a target column still renders through targetValues.
    const display = p.comparison
      ? PrimaryValueDisplayType.COMPARISON
      : PrimaryValueDisplayType.ACTUAL;
    let arc: ArcConfiguration | undefined;
    if (p.arcRanges) {
      arc = { arcThickness: ArcThicknessOptions.LARGE };
    }
    if (p.arcAngle) {
      arc = { arcThickness: p.arcAngle };
    }
    let arcAxis: ArcAxisConfiguration | undefined;
    const arcMin = effectiveArcMin(p);
    if (arcMin !== undefined || p.arcMax !== undefined) {
      // the generated Range member is rangeProp (a reserved word takes the Prop suffix)
      arcAxis = { rangeProp: { min: arcMin, max: p.arcMax } };
    }
    const ids: Record<string, string> = { [p.value.column]: fid };
    if (p.targetColumn) {
      ids[p.targetColumn] = `${p.targetColumn}.target.${suffix}`;
    }
    const targetValues: MeasureField[] = p.targetColumn
      ? [
          {
            numericalMeasureField: {
              fieldId: `${p.targetColumn}.target.${suffix}`,
              column: columnId(this.datasetId, p.targetColumn),
            },
          },
        ]
      : [];
    return {
      gaugeChartVisual: {
        visualId: this.visualId,
        title: titleProp(p.title),
        subtitle: subtitleProp(p.subtitle),
        chartConfiguration: {
          fieldWells: { values, targetValues },
          gaugeChartOptions: {
            primaryValueDisplayType: display,
            comparison: p.comparison ? { comparisonMethod: p.comparison } : undefined,
            arc,
            arcAxis,
            primaryValueFontConfiguration: p.foregroundColor
              ? { fontColor: p.foregroundColor }
              : undefined,
          },
          tooltipOptions: p.tooltipFields?.length
            ? buildTooltip(
                p.tooltipFields,
                ids,
                SelectedTooltipType.BASIC,
                `QsGaugeChart '${p.title}'`,
              )
            : undefined,
        },
        actions: [],
      },
    };
  }
}
