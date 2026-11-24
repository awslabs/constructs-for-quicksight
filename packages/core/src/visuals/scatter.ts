// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  DimensionField,
  LegendPosition,
  MeasureField,
  OtherCategories,
  Visibility,
  Visual,
} from '../generated';
import { ColumnType, DataRole } from '../builders/field-ref';
import {
  QsVisual,
  SheetContext,
  columnId,
  measureField,
  numericTail,
  requirePixelLength,
  titleProp,
} from './base';

export interface QsScatterPlotProps {
  readonly title: string;
  readonly datasetId: string;
  readonly xColumn: string;
  readonly yColumn: string;
  /**
   * Default SUM (COUNT for a categorical measure); '' reads the field raw (an already-aggregated
   * calculated field). A value outside the service's aggregation names is refused at synth.
   */
  readonly xAgg?: string;
  readonly yAgg?: string;
  readonly sizeColumn?: string;
  readonly sizeAgg?: string;
  /** The x, y or size column is text: render a categorical measure (COUNT or DISTINCT_COUNT) instead of a numerical one. */
  readonly xCategorical?: boolean;
  readonly yCategorical?: boolean;
  readonly sizeCategorical?: boolean;
  readonly categoryColumn?: string;
  readonly labelColumn?: string;
  readonly itemsLimit?: number;
  readonly showDataLabels?: boolean;
  readonly legendWidth?: string;
  /** Dimension-based wells instead of categorically aggregated measures. */
  readonly unaggregated?: boolean;
  readonly visualId?: string;
}

export class QsScatterPlot extends QsVisual {
  private readonly p: QsScatterPlotProps;

  constructor(props: QsScatterPlotProps) {
    super(
      props.datasetId,
      'QsScatterPlot',
      [
        props.xColumn,
        props.yColumn,
        props.sizeColumn,
        props.categoryColumn,
        props.labelColumn,
      ].filter((c): c is string => c !== undefined),
      props.visualId,
    );
    // A size option with no size column would be dropped silently.
    if (props.sizeColumn === undefined) {
      const given = (['sizeAgg', 'sizeCategorical'] as const).filter((k) =>
        k === 'sizeAgg' ? props[k] !== undefined : props[k] === true,
      );
      if (given.length) {
        throw new Error(
          `QsScatterPlot '${props.title}': ${given.join(', ')} ${given.length === 1 ? 'is' : 'are'} set without sizeColumn; add sizeColumn or remove ${given.length === 1 ? 'it' : 'them'}`,
        );
      }
    }
    // Unaggregated wells read the columns as dimensions, so an aggregation would be dropped silently.
    // A categorical flag set to false asks for nothing and passes.
    if (props.unaggregated) {
      const given = (
        ['xAgg', 'yAgg', 'sizeAgg', 'xCategorical', 'yCategorical', 'sizeCategorical'] as const
      ).filter((k) => (k.endsWith('Agg') ? props[k] !== undefined : props[k] === true));
      if (given.length) {
        throw new Error(
          `QsScatterPlot '${props.title}': ${given.join(', ')} ${given.length === 1 ? 'is' : 'are'} set with unaggregated: true, where no well aggregates; remove ${given.length === 1 ? 'it' : 'them'} or drop unaggregated`,
        );
      }
    }
    if (props.legendWidth !== undefined) {
      requirePixelLength(`QsScatterPlot '${props.title}'`, 'legendWidth', props.legendWidth);
    }
    this.p = props;
  }

  /**
   * One aggregated well through measureField, which checks the aggregation against the service's
   * names and renders a categorical measure for a text column. The default is SUM, or COUNT when
   * the column is categorical (SUM is not a categorical aggregation).
   */
  private measure(
    column: string,
    agg: string | undefined,
    categorical: boolean | undefined,
    fieldId: string,
  ): MeasureField {
    return measureField(
      this.datasetId,
      {
        column,
        agg: agg ?? (categorical ? 'COUNT' : 'SUM'),
        categorical,
        colType: categorical ? ColumnType.STRING : ColumnType.DECIMAL,
        dataRole: categorical ? DataRole.DIMENSION : DataRole.MEASURE,
        datasetSource: this.datasetId,
      },
      fieldId,
    );
  }

  private dim(name: string, fid: string): DimensionField {
    return { categoricalDimensionField: { fieldId: fid, column: columnId(this.datasetId, name) } };
  }

  public toVisual(_ctx: SheetContext): Visual {
    const p = this.p;
    const suffix = numericTail(this.visualId);
    const c = (n: string) => columnId(this.datasetId, n);
    const category = p.categoryColumn
      ? [this.dim(p.categoryColumn, `${p.categoryColumn}.cat.${suffix}`)]
      : [];
    const label = p.labelColumn
      ? [this.dim(p.labelColumn, `${p.labelColumn}.label.${suffix}`)]
      : [];
    let fieldWells;
    if (p.unaggregated) {
      const size: MeasureField[] = p.sizeColumn
        ? [
            {
              numericalMeasureField: {
                fieldId: `${p.sizeColumn}.size.${suffix}`,
                column: c(p.sizeColumn),
              },
            },
          ]
        : [];
      fieldWells = {
        scatterPlotUnaggregatedFieldWells: {
          xAxis: [
            {
              numericalDimensionField: {
                fieldId: `${p.xColumn}.x.${suffix}`,
                column: c(p.xColumn),
              },
            },
          ],
          yAxis: [
            {
              numericalDimensionField: {
                fieldId: `${p.yColumn}.y.${suffix}`,
                column: c(p.yColumn),
              },
            },
          ],
          size,
          category,
          label,
        },
      };
    } else {
      const size: MeasureField[] = p.sizeColumn
        ? [
            this.measure(
              p.sizeColumn,
              p.sizeAgg,
              p.sizeCategorical,
              `${p.sizeColumn}.size.${suffix}`,
            ),
          ]
        : [];
      fieldWells = {
        scatterPlotCategoricallyAggregatedFieldWells: {
          xAxis: [this.measure(p.xColumn, p.xAgg, p.xCategorical, `${p.xColumn}.x.${suffix}`)],
          yAxis: [this.measure(p.yColumn, p.yAgg, p.yCategorical, `${p.yColumn}.y.${suffix}`)],
          size,
          category,
          label,
        },
      };
    }
    return {
      scatterPlotVisual: {
        visualId: this.visualId,
        title: titleProp(p.title),
        subtitle: { visibility: Visibility.VISIBLE },
        chartConfiguration: {
          fieldWells,
          sortConfiguration: {
            scatterPlotLimitConfiguration: {
              itemsLimit: p.itemsLimit ?? 2500,
              otherCategories: OtherCategories.EXCLUDE,
            },
          },
          legend: {
            visibility: Visibility.VISIBLE,
            position: LegendPosition.BOTTOM,
            width: p.legendWidth,
          },
          dataLabels: { visibility: p.showDataLabels ? Visibility.VISIBLE : Visibility.HIDDEN },
          tooltip: { tooltipVisibility: Visibility.VISIBLE },
          xAxisDisplayOptions: { gridLineVisibility: Visibility.VISIBLE },
          yAxisDisplayOptions: { gridLineVisibility: Visibility.VISIBLE },
        },
        actions: [],
        columnHierarchies: [],
      },
    };
  }
}
