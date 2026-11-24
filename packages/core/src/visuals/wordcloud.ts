// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  MeasureField,
  OtherCategories,
  SortDirection,
  Visibility,
  Visual,
  WordCloudWordOrientation,
  WordCloudWordPadding,
} from '../generated';
import { FieldAgg } from '../builders/field-ref';
import { QsVisual, SheetContext, columnId, measureField, numericTail, titleProp } from './base';

export interface QsWordCloudProps {
  readonly title: string;
  readonly datasetId: string;
  readonly groupByColumn: string;
  readonly sortBy: string;
  readonly size?: FieldAgg;
  readonly wordOrientation?: WordCloudWordOrientation;
  readonly wordPadding?: WordCloudWordPadding;
  readonly sortDir?: SortDirection;
  readonly visualId?: string;
}

export class QsWordCloud extends QsVisual {
  private readonly p: QsWordCloudProps;

  constructor(props: QsWordCloudProps) {
    super(
      props.datasetId,
      'QsWordCloud',
      [props.groupByColumn, ...(props.size ? [props.size.column] : [])],
      props.visualId,
    );
    // the group or size column, nothing else
    this.requireWellColumn('sortBy', props.sortBy, props.title);
    // One column in two wells leaves sortBy naming both; the sort field has to be one of them.
    if (props.size && props.size.column === props.groupByColumn) {
      throw new Error(
        `QsWordCloud '${props.title}': column '${props.groupByColumn}' is both the group and the size well, so sortBy '${props.sortBy}' names two fields; pass distinct columns`,
      );
    }
    this.p = props;
  }

  public toVisual(_ctx: SheetContext): Visual {
    const p = this.p;
    const suffix = numericTail(this.visualId);
    // The size is the FieldAgg as given: a categorical aggregate renders a CategoricalMeasureField, a format is
    // kept, and a raw field (no aggregation) is not wrapped in SUM.
    const size: MeasureField[] = p.size
      ? [measureField(this.datasetId, p.size, `${p.size.column}.size.${suffix}`)]
      : [];
    const sortFid =
      p.size && p.sortBy === p.size.column
        ? `${p.sortBy}.size.${suffix}`
        : `${p.sortBy}.grp.${suffix}`;
    return {
      wordCloudVisual: {
        visualId: this.visualId,
        title: titleProp(p.title),
        subtitle: { visibility: Visibility.VISIBLE },
        chartConfiguration: {
          fieldWells: {
            wordCloudAggregatedFieldWells: {
              groupBy: [
                {
                  categoricalDimensionField: {
                    fieldId: `${p.groupByColumn}.grp.${suffix}`,
                    column: columnId(this.datasetId, p.groupByColumn),
                  },
                },
              ],
              size,
            },
          },
          sortConfiguration: {
            categorySort: [
              { fieldSort: { fieldId: sortFid, direction: p.sortDir ?? SortDirection.DESC } },
            ],
            categoryItemsLimit: { otherCategories: OtherCategories.INCLUDE },
          },
          wordCloudOptions: {
            wordOrientation: p.wordOrientation ?? WordCloudWordOrientation.HORIZONTAL,
            wordPadding: p.wordPadding ?? WordCloudWordPadding.SMALL,
          },
        },
        actions: [],
        columnHierarchies: [],
      },
    };
  }
}
