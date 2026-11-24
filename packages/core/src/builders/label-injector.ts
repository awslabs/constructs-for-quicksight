// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { requirePlainJson } from '../constructs/serialize';
import { ExpressionTokens, Field } from '../expr';
import { Visibility } from '../generated';
import type { ChartAxisLabelOptions, SheetDefinition, Visual } from '../generated';
import type { DatasetsView } from './filter-builder';

export type ColumnNameMap = Record<string, Record<string, string>>;
export interface KpiAliasField {
  readonly name: string;
  readonly expression: string;
  readonly datasetId: string;
}

/** An object with no prototype, so a key such as `constructor` or `__proto__` is a key like any other. */
function bareRecord<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

/**
 * Writes `value` under both of a dataset's keys, its name and its identifier. The two share one key
 * namespace, so a key that a DIFFERENT dataset already holds is refused: which dataset won would
 * depend on the order the datasets were visited in.
 */
function registerDataset<T>(
  what: string,
  out: Record<string, T>,
  owners: Record<string, string>,
  name: string,
  identifier: string,
  value: T,
): void {
  for (const key of new Set([identifier, name])) {
    if (Object.hasOwn(out, key)) {
      throw new Error(
        `${what}: the key '${key}' of dataset '${name}' is already the name or identifier of dataset '${owners[key]}'; dataset names and identifiers share one namespace, so rename one of them`,
      );
    }
    out[key] = value;
    owners[key] = name;
  }
}

/**
 * Dataset identifier (and dataset name) to raw column name to friendly name, for columns whose two
 * names differ; a joined column `x_<dataset>` maps to `x`. Every dataset gets an entry, empty when
 * none of its names differ, so every dataset claims its two keys and a name that equals another
 * dataset's identifier is refused whether or not either has friendly names. The maps have no prototype.
 */
export function buildColumnNameMap(datasets: DatasetsView): ColumnNameMap {
  const out: ColumnNameMap = bareRecord();
  const owners = bareRecord<string>();
  for (const name of Object.keys(datasets).sort()) {
    const ds = datasets[name];
    const m = bareRecord<string>();
    const declared = new Set<string>();
    for (const n of [
      ...ds.columns,
      ...ds.joinedColumns,
      ...ds.calculatedFields,
      ...ds.datasetCalculatedFields,
    ].map((c) => c.name)) {
      if (declared.has(n)) {
        throw new Error(`buildColumnNameMap: '${n}' is declared twice on dataset '${name}'`);
      }
      declared.add(n);
    }
    for (const c of [...ds.columns, ...ds.joinedColumns]) {
      if (c.friendlyName && c.friendlyName !== c.name) {
        m[c.name] = c.friendlyName;
      } else if (c.isJoined && c.name.endsWith(`_${name}`)) {
        const unsuffixed = c.name.slice(0, -(name.length + 1));
        if (unsuffixed) {
          m[c.name] = unsuffixed;
        }
      }
    }
    for (const cf of [...ds.calculatedFields, ...ds.datasetCalculatedFields]) {
      if (cf.friendlyName && cf.friendlyName !== cf.name) {
        m[cf.name] = cf.friendlyName;
      }
    }
    registerDataset('buildColumnNameMap', out, owners, name, ds.identifier, m);
  }
  return out;
}

/**
 * Dataset identifier (and dataset name) to the raw names the dataset outputs: columns, joined
 * columns, calculated fields and dataset calculated fields. The two keys share ONE array, so a
 * name pushed onto one key (a dashboard field's) reaches both. The KPI alias's shadow check reads it.
 */
export function buildOutputColumns(datasets: DatasetsView): Record<string, string[]> {
  const out = bareRecord<string[]>();
  const owners = bareRecord<string>();
  for (const name of Object.keys(datasets).sort()) {
    const ds = datasets[name];
    const names = [
      ...ds.columns.map((c) => c.name),
      ...ds.joinedColumns.map((c) => c.name),
      ...ds.calculatedFields.map((c) => c.name),
      ...ds.datasetCalculatedFields.map((c) => c.name),
    ];
    registerDataset('buildOutputColumns', out, owners, name, ds.identifier, names);
  }
  return out;
}

// The slot tables below are typed against the generated model: a label option, a field-wells
// member or a well list that the model does not have is a compile error, never a silent no-op.
type Same<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type ConfigOf<K extends keyof Visual> =
  NonNullable<Visual[K]> extends { readonly chartConfiguration?: infer C } ? NonNullable<C> : never;
type WellsOf<C> = C extends { readonly fieldWells?: infer W } ? NonNullable<W> : never;
type AxisLabelKey<C> = {
  [P in keyof C]-?: Same<NonNullable<C[P]>, ChartAxisLabelOptions> extends true ? P : never;
}[keyof C] &
  string;
type AxisKind = keyof Pick<
  Visual,
  | 'lineChartVisual'
  | 'barChartVisual'
  | 'comboChartVisual'
  | 'boxPlotVisual'
  | 'waterfallVisual'
  | 'funnelChartVisual'
  | 'histogramVisual'
  | 'pieChartVisual'
  | 'scatterPlotVisual'
  | 'treeMapVisual'
  | 'heatMapVisual'
  | 'radarChartVisual'
>;
/** [label options key, field wells key, well list key] */
type AxisSlot = readonly [string, string, string];

function slotsFor<K extends AxisKind>() {
  return <WK extends keyof WellsOf<ConfigOf<K>> & string>(
    labelKey: AxisLabelKey<ConfigOf<K>>,
    wellsKey: WK,
    listKey: keyof NonNullable<WellsOf<ConfigOf<K>>[WK]> & string,
  ): AxisSlot => [labelKey, wellsKey, listKey];
}

const line = slotsFor<'lineChartVisual'>();
const bar = slotsFor<'barChartVisual'>();
const combo = slotsFor<'comboChartVisual'>();
const boxPlot = slotsFor<'boxPlotVisual'>();
const waterfall = slotsFor<'waterfallVisual'>();
const funnel = slotsFor<'funnelChartVisual'>();
const histogram = slotsFor<'histogramVisual'>();
const pie = slotsFor<'pieChartVisual'>();
const scatter = slotsFor<'scatterPlotVisual'>();
const treeMap = slotsFor<'treeMapVisual'>();
const heatMap = slotsFor<'heatMapVisual'>();
const radar = slotsFor<'radarChartVisual'>();

/** Visual member name to the axis label slots of its chart configuration. */
const AXIS_LABEL_SLOTS: Partial<Record<AxisKind, readonly AxisSlot[]>> = {
  lineChartVisual: [line('primaryYAxisLabelOptions', 'lineChartAggregatedFieldWells', 'values')],
  barChartVisual: [
    bar('categoryLabelOptions', 'barChartAggregatedFieldWells', 'category'),
    bar('valueLabelOptions', 'barChartAggregatedFieldWells', 'values'),
  ],
  comboChartVisual: [
    combo('categoryLabelOptions', 'comboChartAggregatedFieldWells', 'category'),
    combo('primaryYAxisLabelOptions', 'comboChartAggregatedFieldWells', 'barValues'),
    combo('primaryYAxisLabelOptions', 'comboChartAggregatedFieldWells', 'lineValues'),
  ],
  pieChartVisual: [
    pie('categoryLabelOptions', 'pieChartAggregatedFieldWells', 'category'),
    pie('valueLabelOptions', 'pieChartAggregatedFieldWells', 'values'),
  ],
  scatterPlotVisual: [
    scatter('xAxisLabelOptions', 'scatterPlotCategoricallyAggregatedFieldWells', 'xAxis'),
    scatter('yAxisLabelOptions', 'scatterPlotCategoricallyAggregatedFieldWells', 'yAxis'),
    scatter('xAxisLabelOptions', 'scatterPlotUnaggregatedFieldWells', 'xAxis'),
    scatter('yAxisLabelOptions', 'scatterPlotUnaggregatedFieldWells', 'yAxis'),
  ],
  treeMapVisual: [
    treeMap('groupLabelOptions', 'treeMapAggregatedFieldWells', 'groups'),
    treeMap('sizeLabelOptions', 'treeMapAggregatedFieldWells', 'sizes'),
    treeMap('colorLabelOptions', 'treeMapAggregatedFieldWells', 'colors'),
  ],
  heatMapVisual: [
    heatMap('rowLabelOptions', 'heatMapAggregatedFieldWells', 'rows'),
    heatMap('columnLabelOptions', 'heatMapAggregatedFieldWells', 'columns'),
  ],
  radarChartVisual: [
    radar('categoryLabelOptions', 'radarChartAggregatedFieldWells', 'category'),
    radar('colorLabelOptions', 'radarChartAggregatedFieldWells', 'color'),
  ],
  histogramVisual: [histogram('xAxisLabelOptions', 'histogramAggregatedFieldWells', 'values')],
};

/** Box plot, waterfall and funnel label only the first category. */
const FIRST_CATEGORY_ONLY: Partial<Record<AxisKind, AxisSlot>> = {
  boxPlotVisual: boxPlot('categoryLabelOptions', 'boxPlotAggregatedFieldWells', 'groupBy'),
  waterfallVisual: waterfall(
    'categoryAxisLabelOptions',
    'waterfallChartAggregatedFieldWells',
    'categories',
  ),
  funnelChartVisual: funnel('categoryLabelOptions', 'funnelChartAggregatedFieldWells', 'category'),
};

const FIELD_KINDS = [
  'categoricalDimensionField',
  'dateDimensionField',
  'numericalDimensionField',
  'numericalMeasureField',
  'categoricalMeasureField',
  'dateMeasureField',
];

type Node = Record<string, unknown>;

function isNode(x: unknown): x is Node {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function nodes(x: unknown): Node[] {
  return Array.isArray(x) ? x.filter(isNode) : [];
}

function child(parent: Node | undefined, key: string): Node | undefined {
  const value = parent?.[key];
  return isNode(value) ? value : undefined;
}

function text(parent: Node | undefined, key: string): string | undefined {
  const value = parent?.[key];
  return typeof value === 'string' ? value : undefined;
}

/** The field struct inside a field-well entry (`{ numericalMeasureField: {...} }` and the like). */
function fieldOf(entry: Node): Node | undefined {
  for (const kind of FIELD_KINDS) {
    const field = child(entry, kind);
    if (field) {
      return field;
    }
  }
  return undefined;
}

/** An own entry of a slot table, so a visual kind named `constructor` is no slot. */
function ownEntry<T>(table: Partial<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

/**
 * A deep copy of a value `requirePlainJson` has accepted: plain objects and arrays are copied, scalars are
 * shared. Keys are written as own data properties, so a key named `__proto__` stays a key.
 */
function cloneValidated(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item: unknown) => cloneValidated(item));
  }
  if (isNode(value)) {
    const out: Node = {};
    for (const [key, item] of Object.entries(value)) {
      Object.defineProperty(out, key, {
        value: cloneValidated(item),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }
  return value;
}

/** What the entries of a label options struct already say about the fields of its axis. */
interface LabelState {
  /**
   * An entry with no `applyTo` is the user's own label (or styling) for the whole axis, so no
   * field-scoped label is written beside it: a field label would take over the axis-wide text.
   */
  readonly axisWide: boolean;
  /** Field ids whose entry carries a string `customLabel`: labeled by the user, kept as they are. */
  readonly labeled: Set<unknown>;
  /** Field-scoped entries without a `customLabel` (styled only), by field id: they receive the friendly name. */
  readonly unlabeled: Map<unknown, Node>;
}

function labelState(slot: Node | undefined): LabelState {
  const labeled = new Set<unknown>();
  const unlabeled = new Map<unknown, Node>();
  let axisWide = false;
  for (const option of nodes(slot?.axisLabelOptions)) {
    const applyTo = child(option, 'applyTo');
    if (!applyTo) {
      axisWide = true;
    } else if (typeof option.customLabel === 'string') {
      labeled.add(applyTo.fieldId);
    } else if (!unlabeled.has(applyTo.fieldId)) {
      unlabeled.set(applyTo.fieldId, option);
    }
  }
  return { axisWide, labeled, unlabeled };
}

/**
 * Labels one field under a label key, by the same rule as the table path: a field the user labeled
 * keeps its label, a field the user only styled gets `customLabel` set on that entry, any other field
 * gets a new entry (collected in `added`), and a field seen twice (two wells of one visual) gets one.
 */
function labelField(state: LabelState, field: Node, friendly: string, added: Node[]): void {
  const id = field.fieldId;
  if (state.axisWide || state.labeled.has(id)) {
    return;
  }
  state.labeled.add(id);
  const styled = state.unlabeled.get(id);
  if (styled) {
    styled.customLabel = friendly;
    return;
  }
  added.push({ customLabel: friendly, applyTo: { fieldId: id, column: field.column } });
}

/** The label options struct under `key`, created when the configuration has none. */
function labelSlot(cfg: Node, key: string): Node {
  let slot = child(cfg, key);
  if (!slot) {
    slot = {};
    cfg[key] = slot;
  }
  return slot;
}

/** Appends the entries a slot's fields gained under a label key. */
function appendLabels(cfg: Node, labelKey: string, added: Node[]): void {
  if (added.length) {
    const slot = labelSlot(cfg, labelKey);
    const existing = Array.isArray(slot.axisLabelOptions) ? slot.axisLabelOptions : [];
    slot.axisLabelOptions = [...existing, ...added];
  }
}

export class LabelInjector {
  public readonly kpiAliasFields: KpiAliasField[] = [];

  /**
   * `columnNames`: buildColumnNameMap's raw-to-friendly names. `outputColumns`: buildOutputColumns' raw names
   * per dataset, read by the KPI alias's shadow check. It is required because an injector without it
   * would detect no shadow and alias a target whatever the dataset outputs; for the same reason a
   * dataset with a `columnNames` entry and no `outputColumns` entry is refused here.
   */
  constructor(
    private readonly columnNames: Record<string, Record<string, string>>,
    private readonly outputColumns: Record<string, string[]>,
  ) {
    // Own keys only: a dataset identifier such as `constructor` is not declared by Object.prototype.
    // `!outputColumns` also covers a jsii caller that passes nothing for the required parameter.
    for (const datasetId of Object.keys(columnNames)) {
      if (
        !outputColumns ||
        !Object.hasOwn(outputColumns, datasetId) ||
        !Array.isArray(outputColumns[datasetId])
      ) {
        throw new Error(
          `LabelInjector: dataset '${datasetId}' has a map entry and no outputColumns entry, so the KPI target alias's shadow check cannot run for it; pass buildOutputColumns() over the same datasets`,
        );
      }
    }
  }

  /**
   * The friendly name of a column of the dataset the field itself names. Only an own string entry
   * counts, so a column called `constructor` or `toString` has no friendly name unless it was given one.
   */
  private friendly(datasetId: string | undefined, column: string | undefined): string | undefined {
    if (!datasetId || !column || !Object.hasOwn(this.columnNames, datasetId)) {
      return undefined;
    }
    const names = this.columnNames[datasetId];
    if (!Object.hasOwn(names, column)) {
      return undefined;
    }
    const name: unknown = names[column];
    return typeof name === 'string' ? name : undefined;
  }

  /**
   * A deep copy of the sheet with labels injected; the input is not modified. The sheet is first held to
   * the serializer's plain-data rule (`requirePlainJson`), so a NaN, an undefined entry, a Date, a class
   * instance, a function or a cycle is refused here with its path, as the serializer would refuse it,
   * and never copied into a different value. The refusal names the sheet, so a dashboard that injects
   * every sheet reports which one holds the member.
   */
  public injectSheet(sheet: SheetDefinition): SheetDefinition {
    const sheetId = isNode(sheet) ? text(sheet, 'sheetId') : undefined;
    requirePlainJson(`LabelInjector.injectSheet(sheet '${sheetId ?? ''}')`, sheet);
    const copy = cloneValidated(sheet) as SheetDefinition;
    for (const wrapper of nodes(copy.visuals)) {
      // The visual kind is the one member that holds a struct: a wrapper built in TypeScript may carry
      // other members set to undefined, which the copy keeps as the serializer accepts them.
      const kind = Object.keys(wrapper).find((key) => isNode(wrapper[key]));
      const body = kind === undefined ? undefined : child(wrapper, kind);
      const cfg = child(body, 'chartConfiguration');
      if (kind === undefined || !body || !cfg) {
        continue;
      }
      if (kind === 'tableVisual' || kind === 'pivotTableVisual') {
        this.selectedFieldOptions(cfg);
      }
      if (kind === 'kpiVisual') {
        this.kpi(body, cfg);
      }
      for (const [labelKey, wellsKey, listKey] of ownEntry(AXIS_LABEL_SLOTS, kind) ?? []) {
        // The state is read per slot: the entries appended by an earlier slot under the same key
        // carry a string customLabel, so a field that sits in two wells of the visual gets one entry.
        const state = labelState(child(cfg, labelKey));
        const added: Node[] = [];
        for (const entry of nodes(child(child(cfg, 'fieldWells'), wellsKey)?.[listKey])) {
          const field = fieldOf(entry);
          const column = child(field, 'column');
          const friendly = this.friendly(
            text(column, 'dataSetIdentifier'),
            text(column, 'columnName'),
          );
          if (field && friendly) {
            labelField(state, field, friendly, added);
          }
        }
        // Accumulate per label key across the visual's slots: the combo chart's bar and line values
        // both feed primaryYAxisLabelOptions, and the scatter plot's two well shapes share each axis
        // key, so an assignment would keep only the last slot's labels.
        appendLabels(cfg, labelKey, added);
      }
      const first = ownEntry(FIRST_CATEGORY_ONLY, kind);
      if (first) {
        const [labelKey, wellsKey, listKey] = first;
        // The axis is the first category's: a first category with no friendly name leaves the axis
        // unlabeled, and never takes the name of a later category.
        const entry = nodes(child(child(cfg, 'fieldWells'), wellsKey)?.[listKey])[0];
        const field = entry
          ? (child(entry, 'categoricalDimensionField') ?? child(entry, 'dateDimensionField'))
          : undefined;
        const column = child(field, 'column');
        const friendly = this.friendly(
          text(column, 'dataSetIdentifier'),
          text(column, 'columnName'),
        );
        if (field && friendly) {
          // By the one rule above.
          const added: Node[] = [];
          labelField(labelState(child(cfg, labelKey)), field, friendly, added);
          appendLabels(cfg, labelKey, added);
        }
      }
    }
    return copy;
  }

  private selectedFieldOptions(cfg: Node): void {
    // [field id, the dataset the field's own column names, the column name]
    const triples: Array<[string, string | undefined, string]> = [];
    const walk = (o: unknown): void => {
      if (Array.isArray(o)) {
        o.forEach((item) => walk(item));
        return;
      }
      if (!isNode(o)) {
        return;
      }
      const fieldId = text(o, 'fieldId');
      const column = child(o, 'column');
      const columnName = text(column, 'columnName');
      if (fieldId && columnName) {
        triples.push([fieldId, text(column, 'dataSetIdentifier'), columnName]);
      }
      Object.values(o).forEach((value) => walk(value));
    };
    walk(cfg.fieldWells);
    const fieldOptions = child(cfg, 'fieldOptions');
    const selected: unknown[] = Array.isArray(fieldOptions?.selectedFieldOptions)
      ? fieldOptions.selectedFieldOptions
      : [];
    for (const [fieldId, datasetId, columnName] of triples) {
      const friendly = this.friendly(datasetId, columnName);
      if (!friendly) {
        continue;
      }
      const existing = selected.find((s): s is Node => isNode(s) && s.fieldId === fieldId);
      if (existing) {
        // The user's customLabel wins.
        if (existing.customLabel === undefined) {
          existing.customLabel = friendly;
        }
      } else {
        selected.push({ fieldId, customLabel: friendly });
      }
    }
    if (selected.length) {
      const options = fieldOptions ?? {};
      options.selectedFieldOptions = selected;
      cfg.fieldOptions = options;
    }
  }

  private kpi(visual: Node, cfg: Node): void {
    const fieldWells = child(cfg, 'fieldWells');

    const value = nodes(fieldWells?.values)[0];
    if (value) {
      const column = child(fieldOf(value), 'column');
      const friendly = this.friendly(text(column, 'dataSetIdentifier'), text(column, 'columnName'));
      const title = child(visual, 'title');
      if (friendly && !title?.formatText) {
        visual.title = {
          ...title,
          visibility: title?.visibility ?? Visibility.VISIBLE,
          formatText: { plainText: friendly },
        };
      }
    }

    // The API has no custom label for a KPI target, so a target column whose friendly name differs
    // from its raw name is read through a calculated field named by that friendly name. Not when the
    // alias would shadow a name the dataset already outputs: the target would then read that column
    // instead of the alias, so the label is left off and the target keeps its raw column.
    const target = nodes(fieldWells?.targetValues)[0];
    const field = target && fieldOf(target);
    const column = child(field, 'column');
    const datasetId = text(column, 'dataSetIdentifier');
    const columnName = text(column, 'columnName');
    const friendly = this.friendly(datasetId, columnName);
    if (!field || !column || datasetId === undefined || columnName === undefined) {
      return;
    }
    if (!friendly || friendly === columnName) {
      return;
    }
    const outputs: unknown = Object.hasOwn(this.outputColumns, datasetId)
      ? this.outputColumns[datasetId]
      : undefined;
    if (!Array.isArray(outputs) || outputs.includes(friendly)) {
      return;
    }
    if (!this.kpiAliasFields.some((a) => a.name === friendly && a.datasetId === datasetId)) {
      this.kpiAliasFields.push({
        name: friendly,
        expression: new Field(columnName).render(),
        datasetId,
      });
    }
    column.columnName = friendly;
    field.fieldId = `${text(field, 'fieldId') ?? ''}_friendly`;
    const rename = (o: unknown): void => {
      if (Array.isArray(o)) {
        o.forEach((item) => rename(item));
        return;
      }
      if (!isNode(o)) {
        return;
      }
      for (const [key, v] of Object.entries(o)) {
        if (key === 'expression' && typeof v === 'string') {
          o[key] = ExpressionTokens.renameReferences(v, { [columnName]: friendly });
        } else {
          rename(v);
        }
      }
    };
    // The comparison and progress bar rules read the target (the bar draws the value against it): a
    // primary value rule on a column the value and the target share names the value's field, which
    // keeps its name.
    for (const option of nodes(
      child(visual, 'conditionalFormatting')?.conditionalFormattingOptions,
    )) {
      rename(option.comparisonValue);
      rename(option.progressBar);
    }
  }
}
