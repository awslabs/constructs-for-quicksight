// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  ComparisonConfiguration,
  ComparisonMethod,
  DimensionField,
  FontConfiguration,
  KPIConditionalFormattingOption,
  KPISparklineType,
  KPIVisual,
  KPIVisualStandardLayoutType,
  MeasureField,
  NumberFormatConfiguration,
  PercentageDisplayFormatConfiguration,
  PrimaryValueDisplayType,
  RelativeFontSize,
  Visibility,
  Visual,
} from '../generated';
import { ColumnType, FieldAgg } from '../builders/field-ref';
import {
  QsVisual,
  SheetContext,
  dimensionField,
  measureField,
  subtitleProp,
  titleProp,
} from './base';

export interface QsKpiProps {
  readonly title: string;
  readonly datasetId: string;
  /** The metric. `categorical: true` renders a CategoricalMeasureField; `agg: ''` reads a pre-aggregated field raw. */
  readonly value: FieldAgg;
  /** Qualifies what the number is when the title alone would overstate it. Omitted, the subtitle slot is empty and visible. */
  readonly subtitle?: string;
  /** Date column of the sparkline trend; omitted means no sparkline. */
  readonly trendColumn?: string;
  readonly trendGranularity?: string;
  /** A non-date column for the trend groups; replaces the date trend. */
  readonly trendGroupColumn?: string;
  readonly trendGroupColumnType?: ColumnType;
  /** Emit the EXTRA_LARGE secondary value font (default true). */
  readonly secondaryFont?: boolean;
  readonly fieldId?: string;
  readonly trendFieldId?: string;
  /** Needs a trend (trendColumn or trendGroupColumn): a KPI with no trend has nothing to compare to, and a comparison given without one is refused. */
  readonly comparison?: ComparisonMethod;
  readonly conditionalFormatting?: KPIConditionalFormattingOption[];
  readonly primaryFontSize?: RelativeFontSize;
  readonly primaryFontColor?: string;
  /**
   * A target measure, built the way the value is: its own `agg` aggregates it (`''` reads a pre-aggregated
   * field raw), `categorical: true` renders a CategoricalMeasureField, and its own `fmt` formats it.
   */
  readonly target?: FieldAgg;
  /** With `target` and no trend comparison: the value as a percent of the target, in this percentage format. */
  readonly targetComparisonFmt?: NumberFormatConfiguration;
  readonly progressBar?: Visibility;
  readonly primaryValueDisplay?: PrimaryValueDisplayType;
  readonly secondaryValueVisibility?: Visibility;
  readonly visualId?: string;
}

/** Typed KPI with an optional sparkline, target and conditional formatting. */
export class QsKpi extends QsVisual {
  private readonly p: QsKpiProps;
  private readonly conditional?: KPIConditionalFormattingOption[];
  private readonly targetPercent?: PercentageDisplayFormatConfiguration;

  constructor(props: QsKpiProps) {
    // An empty name would be read as a trend by one check and as none by another.
    if (props.trendColumn === '') {
      throw new Error(`QsKpi '${props.title}': trendColumn may not be empty; omit it for no trend`);
    }
    if (props.trendGroupColumn === '') {
      throw new Error(
        `QsKpi '${props.title}': trendGroupColumn may not be empty; omit it for no group trend`,
      );
    }
    // A comparison compares the value across the trend; with no trend it would be dropped silently.
    if (props.comparison && props.trendColumn === undefined && !props.trendGroupColumn) {
      throw new Error(
        `QsKpi '${props.title}': comparison=${props.comparison} needs a trend; pass trendColumn or trendGroupColumn, or remove comparison`,
      );
    }
    // One trend at a time: a date trend (trendColumn) or a group trend (trendGroupColumn). With both, the group
    // would win and the date column would still sit in the wells list that derives the id, so both is refused.
    if (props.trendColumn !== undefined && props.trendGroupColumn) {
      throw new Error(
        `QsKpi '${props.title}': trendColumn and trendGroupColumn are both set; a KPI has one trend, pass one`,
      );
    }
    // A DATETIME group would be rendered as a string dimension, which is not a date trend; that is trendColumn's job.
    if (props.trendGroupColumnType === ColumnType.DATETIME) {
      throw new Error(
        `QsKpi '${props.title}': trendGroupColumnType DATETIME is not a group trend; use trendColumn for a date trend`,
      );
    }
    super(
      props.datasetId,
      'QsKpi',
      [props.value.column, props.trendColumn, props.trendGroupColumn, props.target?.column].filter(
        (c): c is string => c !== undefined,
      ),
      props.visualId,
    );
    this.p = props;
    if (props.targetComparisonFmt !== undefined) {
      if (!props.target) {
        throw new Error(
          `QsKpi '${props.title}': targetComparisonFmt formats the percent of a target; pass target too`,
        );
      }
      const percent =
        props.targetComparisonFmt.formatConfiguration?.percentageDisplayFormatConfiguration;
      if (!percent) {
        throw new Error(
          `QsKpi '${props.title}': targetComparisonFmt must be a Formats.percentage() format`,
        );
      }
      // A KPI carries one comparison: a trend comparison takes the slot and the target percent would be dropped silently.
      if (props.comparison && (props.trendColumn !== undefined || props.trendGroupColumn)) {
        throw new Error(
          `QsKpi '${props.title}': targetComparisonFmt formats the target comparison, but comparison=${props.comparison} with a trend replaces it; pass one`,
        );
      }
      this.targetPercent = percent;
    }
    // The service rejects ComparisonValue conditional formatting when the wells hold only a value and no target;
    // the rule is refused here by name rather than dropped, so the caller sees the mismatch.
    const cf = props.conditionalFormatting;
    if (cf && !props.target && cf.some((o) => o.comparisonValue !== undefined)) {
      throw new Error(
        `QsKpi '${props.title}': comparisonValue rules need a target; pass target or remove them`,
      );
    }
    this.conditional = cf;
  }

  private trendGroups(tid: string): DimensionField[] {
    if (this.p.trendGroupColumn) {
      const t = this.p.trendGroupColumnType ?? ColumnType.STRING;
      const kind = t === ColumnType.INTEGER || t === ColumnType.DECIMAL ? t : ColumnType.STRING;
      return [dimensionField(this.datasetId, this.p.trendGroupColumn, kind, tid)];
    }
    if (this.p.trendColumn === undefined) {
      return [];
    }
    return [
      dimensionField(
        this.datasetId,
        this.p.trendColumn,
        ColumnType.DATETIME,
        tid,
        this.p.trendGranularity ?? 'WEEK',
      ),
    ];
  }

  public toVisual(_ctx: SheetContext): Visual {
    const p = this.p;
    const fid = p.fieldId ?? `${p.value.column}.0.${this.visualId}`;
    const tid =
      p.trendFieldId ?? `${p.trendGroupColumn ?? p.trendColumn ?? 'none'}.trend.${this.visualId}`;
    const hasTrend = p.trendColumn !== undefined || !!p.trendGroupColumn;

    let comparison: ComparisonConfiguration | undefined;
    if (p.comparison && hasTrend) {
      comparison = { comparisonMethod: p.comparison };
    } else if (this.targetPercent) {
      comparison = {
        comparisonMethod: ComparisonMethod.PERCENT,
        comparisonFormat: { percentageDisplayFormatConfiguration: this.targetPercent },
      };
    }

    let primaryFont: FontConfiguration | undefined;
    if (p.primaryFontSize || p.primaryFontColor) {
      primaryFont = {
        fontSize: p.primaryFontSize ? { relative: p.primaryFontSize } : undefined,
        fontColor: p.primaryFontColor ? p.primaryFontColor.toUpperCase() : undefined,
      };
    }

    const values: MeasureField[] = [measureField(this.datasetId, p.value, fid)];
    const targetValues: MeasureField[] = p.target
      ? [measureField(this.datasetId, p.target, `${p.target.column}.target.${this.visualId}`)]
      : [];

    const body: KPIVisual = {
      visualId: this.visualId,
      title: titleProp(p.title, Visibility.VISIBLE, true),
      subtitle: subtitleProp(p.subtitle),
      chartConfiguration: {
        fieldWells: { values, targetValues, trendGroups: this.trendGroups(tid) },
        sortConfiguration: {},
        kpiOptions: {
          primaryValueDisplayType: p.primaryValueDisplay ?? PrimaryValueDisplayType.ACTUAL,
          visualLayoutOptions: {
            standardLayout: { typeProp: KPIVisualStandardLayoutType.VERTICAL },
          },
          comparison,
          primaryValueFontConfiguration: primaryFont,
          sparkline: hasTrend
            ? {
                typeProp: KPISparklineType.AREA,
                visibility: Visibility.VISIBLE,
                tooltipVisibility: Visibility.HIDDEN,
              }
            : undefined,
          secondaryValueFontConfiguration:
            (p.secondaryFont ?? true)
              ? { fontSize: { relative: RelativeFontSize.EXTRA_LARGE } }
              : undefined,
          progressBar: p.progressBar ? { visibility: p.progressBar } : undefined,
          secondaryValue: p.secondaryValueVisibility
            ? { visibility: p.secondaryValueVisibility }
            : undefined,
        },
      },
      actions: [],
      ...(this.conditional
        ? { conditionalFormatting: { conditionalFormattingOptions: this.conditional } }
        : {}),
      ...(p.trendColumn !== undefined && !p.trendGroupColumn
        ? { columnHierarchies: [{ dateTimeHierarchy: { hierarchyId: p.trendColumn } }] }
        : {}),
    };
    return { kpiVisual: body };
  }
}
