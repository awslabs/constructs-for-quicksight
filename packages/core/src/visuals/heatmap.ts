// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  ColorFillType,
  DimensionField,
  HeatMapSortConfiguration,
  SortDirection,
  Visibility,
  Visual,
} from '../generated';
import { ColumnType, FieldAgg } from '../builders/field-ref';
import {
  QsVisual,
  SheetContext,
  TooltipFieldSpec,
  dimensionField,
  measureField,
  numericTail,
  titleProp,
} from './base';
import { buildTooltip } from './charts';
import { requireHexColor } from './colors';

export interface QsHeatMapProps {
  readonly title: string;
  readonly datasetId: string;
  readonly rowColumn: string;
  readonly columnColumn: string;
  readonly value: FieldAgg;
  /** Row, column or value column name; a row sort when it names the row column, else a column sort. */
  readonly sortBy: string;
  /** Two or three uppercase #RRGGBB colors for the gradient; any other count, or a lowercase digit, is refused. */
  readonly colorScale?: string[];
  /** One data value per colorScale entry, or omitted; a plain number[] (jsii has no optional element), so no position can be left without a value. */
  readonly colorDataValues?: number[];
  readonly sortDir?: SortDirection;
  readonly tooltipFields?: TooltipFieldSpec[];
  /** Set (for example MONTH) to render the column dimension as a date. */
  readonly columnDateGranularity?: string;
  readonly visualId?: string;
}

interface Well {
  readonly role: string;
  /** The field id's middle part: `<column>.<tail>.<visual id tail>`. */
  readonly tail: string;
  readonly column: string;
}

function wellsOf(p: QsHeatMapProps): Well[] {
  return [
    { role: 'row', tail: 'row', column: p.rowColumn },
    { role: 'column', tail: 'col', column: p.columnColumn },
    { role: 'value', tail: 'val', column: p.value.column },
  ];
}

/**
 * What a sort or tooltip reference resolves to: each column that fills exactly one well maps to that well's field id, and each
 * generated field id maps to itself. A column in two wells has no entry; the constructor refuses it.
 */
function fieldIdsOf(p: QsHeatMapProps, suffix: string): Record<string, string> {
  const wells = wellsOf(p);
  const ids: Record<string, string> = {};
  for (const w of wells) {
    const id = `${w.column}.${w.tail}.${suffix}`;
    ids[id] = id;
    if (wells.filter((o) => o.column === w.column).length === 1) {
      ids[w.column] = id;
    }
  }
  return ids;
}

export class QsHeatMap extends QsVisual {
  private readonly p: QsHeatMapProps;

  constructor(props: QsHeatMapProps) {
    super(
      props.datasetId,
      'QsHeatMap',
      [props.rowColumn, props.columnColumn, props.value.column],
      props.visualId,
    );
    if (props.sortBy) {
      this.requireRef('sortBy', props.sortBy, props);
    }
    for (const t of props.tooltipFields ?? []) {
      this.requireRef('tooltip field', t.fieldId, props);
    }
    const owner = `QsHeatMap '${props.title}'`;
    if (props.colorScale !== undefined && props.colorScale.length > 0) {
      if (props.colorScale.length < 2 || props.colorScale.length > 3) {
        throw new Error(`${owner}: colorScale needs 2 or 3 colors, got ${props.colorScale.length}`);
      }
      props.colorScale.forEach((c, i) => requireHexColor(owner, `colorScale[${i}]`, c));
    }
    if (props.colorDataValues && props.colorDataValues.length !== (props.colorScale?.length ?? 0)) {
      throw new Error(
        `QsHeatMap '${props.title}': colorDataValues has ${props.colorDataValues.length} entries for ${props.colorScale?.length ?? 0} colors; give one data value per color or none`,
      );
    }
    this.p = props;
  }

  /**
   * A sort or tooltip reference: a column that fills exactly one well, or a generated field id (only nameable once the visual
   * has an explicit visualId, which fixes the id tail). A column in two wells is ambiguous and refused, because the sort or
   * tooltip cannot tell which well was meant.
   */
  private requireRef(role: string, name: string, p: QsHeatMapProps): void {
    const holders = wellsOf(p).filter((w) => w.column === name);
    if (holders.length > 1) {
      const names = holders.map((w) => w.role).join(' and the ');
      const forms = holders.map((w) => `'${name}.${w.tail}.<tail>'`).join(' or ');
      throw new Error(
        `QsHeatMap '${p.title}': ${role} '${name}' is both the ${names}; name the field id (give the visual an explicit visualId and use ${forms})`,
      );
    }
    if (p.visualId && Object.keys(fieldIdsOf(p, numericTail(p.visualId))).includes(name)) {
      return;
    }
    this.requireWellColumn(role, name, p.title);
  }

  public toVisual(_ctx: SheetContext): Visual {
    const p = this.p;
    const suffix = numericTail(this.visualId);
    // One field id per well, by role, so two wells over one column still get distinct ids.
    const rowId = `${p.rowColumn}.row.${suffix}`;
    const colId = `${p.columnColumn}.col.${suffix}`;
    const valId = `${p.value.column}.val.${suffix}`;
    const ids = fieldIdsOf(p, suffix);
    const rows: DimensionField[] = [
      dimensionField(this.datasetId, p.rowColumn, ColumnType.STRING, rowId),
    ];
    const columns: DimensionField[] = [
      p.columnDateGranularity
        ? dimensionField(
            this.datasetId,
            p.columnColumn,
            ColumnType.DATETIME,
            colId,
            p.columnDateGranularity,
          )
        : dimensionField(this.datasetId, p.columnColumn, ColumnType.STRING, colId),
    ];
    let sort: HeatMapSortConfiguration | undefined;
    if (p.sortBy) {
      // the constructor refused a sortBy outside the wells, and one that names a column in two wells
      const entry = [
        { fieldSort: { fieldId: ids[p.sortBy], direction: p.sortDir ?? SortDirection.DESC } },
      ];
      const isRow = ids[p.sortBy] === rowId;
      sort = {
        heatMapRowSort: isRow ? entry : undefined,
        heatMapColumnSort: isRow ? undefined : entry,
      };
    }
    const colorScale = p.colorScale?.length
      ? {
          colorFillType: ColorFillType.GRADIENT,
          colors: p.colorScale.map((c, i) => ({ color: c, dataValue: p.colorDataValues?.[i] })),
        }
      : undefined;
    return {
      heatMapVisual: {
        visualId: this.visualId,
        title: titleProp(p.title),
        subtitle: { visibility: Visibility.VISIBLE },
        chartConfiguration: {
          fieldWells: {
            heatMapAggregatedFieldWells: {
              rows,
              columns,
              // FieldRef decided the measure's kind (a COUNT over a STRING column is categorical); pass it through unchanged.
              values: [measureField(this.datasetId, p.value, valId)],
            },
          },
          sortConfiguration: sort,
          legend: { visibility: Visibility.VISIBLE },
          dataLabels: { visibility: Visibility.VISIBLE },
          tooltip: buildTooltip(p.tooltipFields, ids, undefined, `QsHeatMap '${p.title}'`),
          colorScale,
        },
        actions: [],
        columnHierarchies: p.columnDateGranularity
          ? [{ dateTimeHierarchy: { hierarchyId: p.columnColumn } }]
          : [],
      },
    };
  }
}
