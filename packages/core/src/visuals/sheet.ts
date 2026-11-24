// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'node:crypto';
import {
  CategoryFilterMatchOperator,
  CategoryFilterSelectAllOptions,
  CrossDatasetTypes,
  Filter,
  FilterControl,
  FilterGroup,
  FilterListConfiguration,
  FilterNullOption,
  FilterVisualScope,
  NumericRangeFilter,
  ParameterControl as ParameterControlStruct,
  SheetContentType,
  SheetControlLayout as SheetControlLayoutStruct,
  SheetDefinition,
  SheetVisualScopingConfiguration,
  Visual,
  WidgetStatus,
} from '../generated'; // the two generated structs share their names with the hand-written classes of controls.ts, so they are imported under ...Struct aliases
import { DuplicateVisualIdError, UnplacedVisualError, VisualPlacementError } from '../errors';
import { slug } from '../formula/file';
import { IVisual, QsVisual, TextBoxRef, idAfterPlacement } from './base';
import { QsGridLayout } from './layout';

export { slug };

type Json = Record<string, unknown>;

function isRecord(x: unknown): x is Json {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

export interface QsSheetProps {
  readonly name: string;
  readonly visuals: IVisual[];
  readonly layout: QsGridLayout;
  readonly textBoxes?: TextBoxRef[];
  /** The key the family builder merges filters and controls by. */
  readonly sheetKey?: string;
  /** Explicit id; derived from the name when omitted. */
  readonly sheetId?: string;
}

export interface ScopeFilterProps {
  readonly datasetId: string;
  readonly column: string;
  readonly values: string[];
  readonly filterId?: string;
  readonly selectAll?: boolean;
  readonly visualIds?: string[];
}

export interface ScopeRangeFilterProps {
  readonly datasetId: string;
  readonly column: string;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly filterId?: string;
  readonly visualIds?: string[];
  readonly includeMinimum?: boolean;
  readonly includeMaximum?: boolean;
}

/**
 * Walks every visual's field wells: a DateDimensionField without a hierarchyId gets its column name (the service supplies a
 * default hierarchy), and the visual's columnHierarchies gain any date column missing from them. A visual with no
 * columnHierarchies array (a KPI without a trend) is left alone. The input visuals are not changed.
 */
export function injectDateTimeHierarchies(visuals: Visual[]): Visual[] {
  return visuals.map((wrapper) => {
    const out: Json = { ...wrapper };
    for (const [kind, body] of Object.entries(out)) {
      if (!isRecord(body) || !Array.isArray(body.columnHierarchies)) {
        continue;
      }
      const copy = structuredClone(body);
      const hierarchies = copy.columnHierarchies as unknown[];
      const dateCols = new Set<string>();
      const walk = (o: unknown): void => {
        if (Array.isArray(o)) {
          o.forEach(walk);
          return;
        }
        if (!isRecord(o)) {
          return;
        }
        const field = o.dateDimensionField;
        if (isRecord(field)) {
          const name = isRecord(field.column) ? field.column.columnName : undefined;
          if (typeof name === 'string' && name) {
            dateCols.add(name);
            if (!field.hierarchyId) {
              field.hierarchyId = name;
            }
          }
        }
        Object.values(o).forEach(walk);
      };
      walk(isRecord(copy.chartConfiguration) ? copy.chartConfiguration.fieldWells : undefined);
      const existing = new Set<string>();
      for (const h of hierarchies) {
        const date = isRecord(h) ? h.dateTimeHierarchy : undefined;
        if (isRecord(date) && typeof date.hierarchyId === 'string' && date.hierarchyId) {
          existing.add(date.hierarchyId);
        }
      }
      for (const c of [...dateCols].sort()) {
        if (!existing.has(c)) {
          hierarchies.push({ dateTimeHierarchy: { hierarchyId: c } });
        }
      }
      out[kind] = copy;
    }
    return out as Visual;
  });
}

/** Every member of the generated Visual struct; the type makes a member added to the struct a compile error here. */
const VISUAL_MEMBERS: Record<keyof Visual, true> = {
  barChartVisual: true,
  boxPlotVisual: true,
  comboChartVisual: true,
  customContentVisual: true,
  emptyVisual: true,
  filledMapVisual: true,
  funnelChartVisual: true,
  gaugeChartVisual: true,
  geospatialMapVisual: true,
  heatMapVisual: true,
  histogramVisual: true,
  insightVisual: true,
  kpiVisual: true,
  layerMapVisual: true,
  lineChartVisual: true,
  pieChartVisual: true,
  pivotTableVisual: true,
  pluginVisual: true,
  radarChartVisual: true,
  sankeyDiagramVisual: true,
  scatterPlotVisual: true,
  tableVisual: true,
  treeMapVisual: true,
  waterfallVisual: true,
  wordCloudVisual: true,
};

/** A visual with only the members the struct defines; any other key a visual's toVisual returned is dropped. */
function knownMembersOnly(visual: Visual): Visual {
  const out: Json = {};
  for (const [key, body] of Object.entries(visual)) {
    if (Object.hasOwn(VISUAL_MEMBERS, key)) {
      out[key] = body;
    }
  }
  return out as Visual;
}

/** Collect every FieldId under a visual's field wells. */
function fieldIdsOf(visual: Visual): string[] {
  const ids: string[] = [];
  const walk = (o: unknown): void => {
    if (Array.isArray(o)) {
      o.forEach(walk);
      return;
    }
    if (!isRecord(o)) {
      return;
    }
    if (typeof o.fieldId === 'string' && o.column) {
      ids.push(o.fieldId);
    }
    Object.values(o).forEach(walk);
  };
  const body: unknown = Object.values(visual)[0];
  if (isRecord(body) && isRecord(body.chartConfiguration)) {
    walk(body.chartConfiguration.fieldWells);
  }
  return ids;
}

/** A typed sheet: visuals, one grid layout, text boxes, and the controls the family builder sets before rendering. */
export class QsSheet {
  public readonly sheetId: string;
  public readonly name: string;
  public readonly sheetKey?: string;
  public readonly visuals: IVisual[];
  public readonly layout: QsGridLayout;
  public readonly textBoxes: TextBoxRef[];
  public filterControls?: FilterControl[];
  public parameterControls?: ParameterControlStruct[];
  public sheetControlLayouts?: SheetControlLayoutStruct[];
  private readonly scopeGroups: FilterGroup[] = [];

  constructor(props: QsSheetProps) {
    this.sheetId =
      props.sheetId ??
      `sheet-${slug(props.name)}-${createHash('sha256').update(props.name).digest('hex').slice(0, 8)}`;
    this.name = props.name;
    this.sheetKey = props.sheetKey;
    this.visuals = [...props.visuals];
    this.layout = props.layout;
    this.textBoxes = [...(props.textBoxes ?? [])];
    // Placing fixes each derived visual id: sheet id, stable key and the visual's ordinal among the same-key siblings placed
    // before it. This is where siblings are visible, so this is where misfits and duplicates are refused (placeOn refuses
    // neither): a visual placed by hand is taken only at the ordinal the sheet would assign, and only an explicit id, or a
    // hand placement, can repeat a placed id; both are refused here, with the TypeScript-only errors, rather than at the
    // service. Every check runs before any visual's state changes, and over the whole list: the first loop works out each
    // visual's ordinal and the id it will read once placed (idAfterPlacement) and refuses on the first misfit or duplicate
    // with nothing placed, so the same object listed twice is a duplicate, never a misplacement, and a list refused at
    // visual #i leaves visuals 0 to i-1 unplaced too and a retry with the corrected list is accepted; the second loop places.
    const ordinals = new Map<string, number>();
    const seen = new Map<string, number>();
    const planned: Array<{ v: IVisual; ordinal?: number; id: string }> = [];
    this.visuals.forEach((v, i) => {
      const prevSame = this.visuals.indexOf(v);
      if (prevSame !== i) {
        throw new DuplicateVisualIdError(
          this.sheetId,
          planned[prevSame].id, // the first occurrence's id as it will read once placed (nothing is placed yet)
          `sheet '${this.name}': visual #${i} is the same object as visual #${prevSame}; list each visual once`,
        );
      }
      let ordinal: number | undefined;
      let id: string;
      if (v instanceof QsVisual) {
        ordinal = ordinals.get(v.stableKey) ?? 0;
        const at = v.placement;
        if (at !== undefined && (at.sheetId !== this.sheetId || at.ordinal !== ordinal)) {
          throw new VisualPlacementError(
            this.sheetId,
            ordinal,
            `sheet '${this.name}': visual #${i} was placed by hand on sheet '${at.sheetId}' at ordinal ${at.ordinal}, but the next ordinal for its key is ${ordinal} on sheet '${this.sheetId}'; let the sheet place it, or pass the ordinal the sheet counts`,
          );
        }
        id = at === undefined ? idAfterPlacement(v, this.sheetId, ordinal) : v.visualId;
        ordinals.set(v.stableKey, ordinal + 1);
      } else {
        id = v.visualId;
      }
      const prev = seen.get(id);
      if (prev !== undefined) {
        throw new DuplicateVisualIdError(
          this.sheetId,
          id,
          `sheet '${this.name}': visual #${i} repeats the id '${id}' of visual #${prev}; pass a different visualId`,
        );
      }
      seen.set(id, i);
      planned.push({ v, ordinal, id });
    });
    this.checkLayoutAgainstContent(planned);
    for (const { v, ordinal } of planned) {
      if (v instanceof QsVisual && v.placement === undefined) {
        v.placeOn(this.sheetId, ordinal!); // every check passed: now the state changes
      }
    }
  }

  /**
   * The layout and the sheet's content name the same elements: every layout element is a visual or text box of this sheet, and
   * every visual and text box has a layout element. Run before any visual is placed, with the ids the visuals will read, so a
   * refusal changes nothing.
   */
  private checkLayoutAgainstContent(planned: Array<{ v: IVisual; id: string }>): void {
    const visualId = new Map<IVisual, string>(planned.map((p) => [p.v, p.id]));
    const visualIds = new Set(planned.map((p) => p.id));
    const boxIds = new Set(this.textBoxes.map((t) => t.sheetTextBoxId));
    const placedVisuals = new Set<string>();
    const placedBoxes = new Set<string>();
    for (const id of boxIds) {
      if (visualIds.has(id)) {
        throw new Error(`sheet '${this.name}': '${id}' is both a visual and a text box`);
      }
    }
    for (const ref of this.layout.elementRefs) {
      let id = ref.target ? visualId.get(ref.target) : undefined;
      if (id === undefined) {
        try {
          id = ref.elementId;
        } catch (e) {
          if (UnplacedVisualError.isUnplacedVisualError(e)) {
            throw new Error(
              `sheet '${this.name}': a layout element holds a visual that is not on this sheet (a derived id is set when a sheet places the visual)`,
            );
          }
          throw e;
        }
      }
      if (!(ref.isTextBox ? boxIds : visualIds).has(id)) {
        throw new Error(
          `sheet '${this.name}': layout element '${id}' names no ${ref.isTextBox ? 'text box' : 'visual'} of this sheet`,
        );
      }
      const placed = ref.isTextBox ? placedBoxes : placedVisuals;
      if (placed.has(id)) {
        throw new Error(`sheet '${this.name}': layout element '${id}' appears more than once`);
      }
      placed.add(id);
    }
    for (const id of visualIds) {
      if (!placedVisuals.has(id)) {
        throw new Error(`sheet '${this.name}': visual '${id}' has no layout element`);
      }
    }
    for (const id of boxIds) {
      if (!placedBoxes.has(id)) {
        throw new Error(`sheet '${this.name}': text box '${id}' has no layout element`);
      }
    }
  }

  /** A category filter on this sheet, for a dashboard calculated field the dataset schema does not hold (dataset-level filters are validated against the dataset's columns; filter groups are not). */
  public scopeFilter(p: ScopeFilterProps): QsSheet {
    if (p.selectAll && p.values.length) {
      throw new Error(
        `scopeFilter on '${p.column}': selectAll ignores values, so pass one or the other`,
      );
    }
    if (!p.selectAll && !p.values.length) {
      throw new Error(
        `scopeFilter on '${p.column}': values is empty and selectAll is not set, so the filter would match nothing; pass at least one value or selectAll`,
      );
    }
    const fid = p.filterId ?? `scope-${slug(p.column)}-${this.sheetId}`;
    const list: FilterListConfiguration = p.selectAll
      ? {
          matchOperator: CategoryFilterMatchOperator.CONTAINS,
          selectAllOptions: CategoryFilterSelectAllOptions.FILTER_ALL_VALUES,
        }
      : { matchOperator: CategoryFilterMatchOperator.CONTAINS, categoryValues: p.values };
    const groupId = p.filterId
      ? `${p.filterId}-grp`
      : `scope-grp-${slug(p.column)}-${this.sheetId}`;
    return this.appendScopeGroup(
      groupId,
      {
        categoryFilter: {
          filterId: fid,
          column: { dataSetIdentifier: p.datasetId, columnName: p.column },
          configuration: { filterListConfiguration: list },
        },
      },
      p.visualIds,
    );
  }

  /** The numeric counterpart: on an aggregating calculated field the service applies it per visual row after aggregation, like HAVING; NULL rows are dropped. */
  public scopeRangeFilter(p: ScopeRangeFilterProps): QsSheet {
    if (p.minimum === undefined && p.maximum === undefined) {
      throw new Error(`scopeRangeFilter on '${p.column}' needs a minimum, a maximum or both`);
    }
    if (p.minimum !== undefined && p.maximum !== undefined && p.minimum > p.maximum) {
      throw new Error(
        `scopeRangeFilter on '${p.column}': minimum ${p.minimum} > maximum ${p.maximum}`,
      );
    }
    const numeric: NumericRangeFilter = {
      filterId: p.filterId ?? `scope-range-${slug(p.column)}-${this.sheetId}`,
      column: { dataSetIdentifier: p.datasetId, columnName: p.column },
      nullOption: FilterNullOption.NON_NULLS_ONLY,
      ...(p.minimum !== undefined
        ? {
            rangeMinimum: { staticValue: p.minimum },
            includeMinimum: p.includeMinimum ?? true,
          }
        : {}),
      ...(p.maximum !== undefined
        ? {
            rangeMaximum: { staticValue: p.maximum },
            includeMaximum: p.includeMaximum ?? true,
          }
        : {}),
    };
    const groupId = p.filterId
      ? `${p.filterId}-grp`
      : `scope-range-grp-${slug(p.column)}-${this.sheetId}`;
    return this.appendScopeGroup(groupId, { numericRangeFilter: numeric }, p.visualIds);
  }

  private appendScopeGroup(groupId: string, filter: Filter, visualIds?: string[]): QsSheet {
    if (this.scopeGroups.some((g) => g.filterGroupId === groupId)) {
      throw new Error(
        `${groupId}: this sheet already has a filter group with this id; pass a filterId of its own`,
      );
    }
    let scoping: SheetVisualScopingConfiguration = {
      sheetId: this.sheetId,
      scope: FilterVisualScope.ALL_VISUALS,
    };
    if (visualIds !== undefined) {
      if (!visualIds.length) {
        throw new Error(`${groupId}: visualIds is empty, so the filter would apply to no visual`);
      }
      const known = new Set(this.visuals.map((v) => v.visualId));
      const unknown = visualIds.filter((v) => !known.has(v)).sort();
      if (unknown.length) {
        throw new Error(
          `${groupId}: visualIds ${JSON.stringify(unknown)} are not visuals of this sheet`,
        );
      }
      scoping = {
        sheetId: this.sheetId,
        scope: FilterVisualScope.SELECTED_VISUALS,
        visualIds: [...visualIds],
      };
    }
    this.scopeGroups.push({
      filterGroupId: groupId,
      filters: [filter],
      scopeConfiguration: { selectedSheets: { sheetVisualScopingConfigurations: [scoping] } },
      status: WidgetStatus.ENABLED,
      crossDataset: CrossDatasetTypes.SINGLE_DATASET,
    });
    return this;
  }

  /** The sheet's scope filter groups, copied; the family builder lifts them into the dashboard. */
  public scopeFilterGroups(): FilterGroup[] {
    return structuredClone(this.scopeGroups);
  }

  public toSheetDefinition(): SheetDefinition {
    const rendered = this.visuals.map((v) =>
      knownMembersOnly(
        v.toVisual({
          sheetId: this.sheetId,
          containerWidthPx: this.layout.containerWidthPx(v.visualId),
        }),
      ),
    );
    const owner: Record<string, string> = {};
    rendered.forEach((vis, i) => {
      for (const fid of fieldIdsOf(vis)) {
        if (Object.hasOwn(owner, fid)) {
          throw new Error(
            `sheet '${this.name}': field id '${fid}' is used by visuals '${owner[fid]}' and '${this.visuals[i].visualId}'; the service requires field ids unique within a sheet, so give one of them a visualId with a different numeric tail`,
          );
        }
        owner[fid] = this.visuals[i].visualId;
      }
    });
    return {
      sheetId: this.sheetId,
      name: this.name,
      contentType: SheetContentType.INTERACTIVE,
      visuals: injectDateTimeHierarchies(rendered),
      layouts: [this.layout.toLayout()],
      textBoxes: this.textBoxes.length
        ? this.textBoxes.map((tb) => ({ sheetTextBoxId: tb.sheetTextBoxId, content: tb.content }))
        : undefined,
      filterControls: this.filterControls?.length ? this.filterControls : undefined,
      parameterControls: this.parameterControls?.length ? this.parameterControls : undefined,
      sheetControlLayouts: this.sheetControlLayouts?.length ? this.sheetControlLayouts : undefined,
    };
  }
}
