// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  ColorFillType,
  DataLabelOverlap,
  MeasureField,
  SelectedTooltipType,
  SortDirection,
  Visibility,
  Visual,
  VisualCustomAction,
} from '../generated';
import { FieldAgg } from '../builders/field-ref';
import { QsVisual, SheetContext, columnId, measureField, numericTail, titleProp } from './base';

export interface QsTreeMapProps {
  readonly title: string;
  readonly datasetId: string;
  readonly groupByColumn: string;
  /** Box size; `categorical: true` for a COUNT or DISTINCT_COUNT of a text column. */
  readonly size: FieldAgg;
  readonly sortBy: string;
  /** Box color measure; rendered as given, so a categorical aggregate or a raw field keeps its shape. */
  readonly color?: FieldAgg;
  readonly showDataLabels?: boolean;
  readonly sortDir?: SortDirection;
  /** Two or three `#RRGGBB` stops of the box color gradient, low to high. Default: green then orange. */
  readonly gradientColors?: string[];
  readonly actions?: VisualCustomAction[];
  readonly visualId?: string;
}

const DEFAULT_GRADIENT = ['#2CAF48', '#DE3B00'];
const GRADIENT_STOP = /^#[0-9A-Fa-f]{6}$/;

export class QsTreeMap extends QsVisual {
  private readonly p: QsTreeMapProps;

  constructor(props: QsTreeMapProps) {
    super(
      props.datasetId,
      'QsTreeMap',
      [props.groupByColumn, props.size.column, ...(props.color ? [props.color.column] : [])],
      props.visualId,
    );
    // the group, size or color column, nothing else
    this.requireWellColumn('sortBy', props.sortBy, props.title);
    // A column in two wells would make sortBy name two fields; the first match would win silently, so it is refused.
    const wells = [
      props.groupByColumn,
      props.size.column,
      ...(props.color ? [props.color.column] : []),
    ];
    if (wells.filter((w) => w === props.sortBy).length > 1) {
      throw new Error(
        `QsTreeMap '${props.title}': sortBy '${props.sortBy}' names more than one well (${JSON.stringify(wells)}); pass distinct columns`,
      );
    }
    const stops = props.gradientColors;
    if (stops !== undefined) {
      if (stops.length < 2 || stops.length > 3) {
        throw new Error(
          `QsTreeMap '${props.title}': gradientColors needs two or three colors, got ${stops.length}`,
        );
      }
      stops.forEach((stop, i) => {
        if (!GRADIENT_STOP.test(stop)) {
          throw new Error(
            `QsTreeMap '${props.title}': gradientColors[${i}] '${stop}' must be a color such as '#2CAF48'`,
          );
        }
      });
    }
    this.p = props;
  }

  /** The field id of the well sortBy names: group, size or color (the constructor refused anything else). */
  private sortFieldId(suffix: string): string {
    const p = this.p;
    if (p.sortBy === p.groupByColumn) {
      return `${p.groupByColumn}.grp.${suffix}`;
    }
    if (p.sortBy === p.size.column) {
      return `${p.size.column}.size.${suffix}`;
    }
    return `${p.color!.column}.color.${suffix}`;
  }

  public toVisual(_ctx: SheetContext): Visual {
    const p = this.p;
    const suffix = numericTail(this.visualId);
    const colors: MeasureField[] = p.color
      ? [measureField(this.datasetId, p.color, `${p.color.column}.color.${suffix}`)]
      : [];
    return {
      treeMapVisual: {
        visualId: this.visualId,
        title: titleProp(p.title),
        subtitle: { visibility: Visibility.VISIBLE },
        chartConfiguration: {
          fieldWells: {
            treeMapAggregatedFieldWells: {
              groups: [
                {
                  categoricalDimensionField: {
                    fieldId: `${p.groupByColumn}.grp.${suffix}`,
                    column: columnId(this.datasetId, p.groupByColumn),
                  },
                },
              ],
              sizes: [measureField(this.datasetId, p.size, `${p.size.column}.size.${suffix}`)],
              colors,
            },
          },
          sortConfiguration: {
            treeMapSort: [
              {
                fieldSort: {
                  fieldId: this.sortFieldId(suffix),
                  direction: p.sortDir ?? SortDirection.DESC,
                },
              },
            ],
          },
          dataLabels: {
            visibility: (p.showDataLabels ?? true) ? Visibility.VISIBLE : Visibility.HIDDEN,
            overlap: DataLabelOverlap.DISABLE_OVERLAP,
          },
          tooltip: {
            tooltipVisibility: Visibility.VISIBLE,
            selectedTooltipType: SelectedTooltipType.DETAILED,
          },
          colorScale: {
            colorFillType: ColorFillType.GRADIENT,
            colors: (p.gradientColors ?? DEFAULT_GRADIENT).map((c) => ({ color: c.toUpperCase() })),
          },
        },
        actions: p.actions ?? [],
        columnHierarchies: [],
      },
    };
  }
}
