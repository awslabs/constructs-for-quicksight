// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { FormulaFile } from '@cfq/core/formula';
import { cadenceOf, findDashboard, laneTitle, selectDatasets } from './lineage';
import type {
  FormulaPipelinePayload,
  LineageGraph,
  PipelineColumn,
  PipelineDataset,
} from './lineage';

/**
 * The only file-name shape the widget fetches, <slug>-<12hex>.json. The source string is core's
 * FormulaFile.PATTERN (jsii has no RegExp, so core exports the source text and every consumer
 * builds its own RegExp). The page holds the same regex: stage() injects JSON.stringify(PATTERN)
 * at the page's __CFQ_FORMULA_PATTERN__ marker, and the page requires the exact "../formulas/"
 * prefix on the `table` value before matching the remainder, refusing anything else with one fixed
 * message and no fetch, because the value is resolved against the page's URL and could otherwise
 * name any path on the static-assets host, another origin, or a data: URL. The staging test reads
 * the built regex out of the staged page in a vm and fails if its source and this string drift.
 */
export const FORMULA_FILE_RE: RegExp = new RegExp(FormulaFile.PATTERN);

/** Formula files are uploaded beside the pages' directory, so the page reaches them with one ../ */
export const FORMULAS_PREFIX = '../formulas/';

/** What buildTable (katex_widget.html) reads. katex_columns are indices into columns. */
export interface FormulaTablePayload {
  title?: string;
  columns: string[];
  katex_columns?: number[];
  rows: string[][];
}

export interface TableSpec {
  readonly title?: string;
  readonly columns: string[];
  readonly katexColumns?: number[];
  readonly rows: string[][];
}

/**
 * The five query parameters the page reads (bg, fg, accent, accent_fg, size) and writes into its
 * CSS custom properties. Core's QsFormulaTableProps carries the same five.
 */
export interface WidgetTheme {
  readonly bg?: string;
  readonly fg?: string;
  readonly accent?: string;
  readonly accentFg?: string;
  readonly size?: string;
}

/** Bare cron fields, space-joined ("0 6 * * ? *"), the form the page's parseDailyCron reads. */
export type CronFields = string;

/** A row of the tree-mode data dictionary (renderTree's mkFieldRow): name, type, role, description or latex. */
export interface TreeField {
  n: string;
  t: string;
  r: 'Dim' | 'Meas';
  d?: string;
  l?: string;
}

export interface TreeGroup {
  title: string;
  meta: string;
  kinds: { base?: TreeField[]; joined?: TreeField[]; calc?: TreeField[]; dcalc?: TreeField[] };
  schedule?: string;
  /** Bare cron fields ("0 6 * * ? *"); the page reads minute and hour for its freshness badge. */
  cron?: string;
}

/** What renderTree reads. The widget takes this mode when the payload has `groups` and no `dashboards`. */
export interface FormulaTreePayload {
  t?: string;
  groups: TreeGroup[];
}

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const CSS_SIZE_RE = /^\d+(\.\d+)?(px|em|rem|%)$/;

export class FormulaJson {
  /**
   * The name part of a formula file: core's FormulaFile.slug (lowercase, every run of characters
   * outside [a-z0-9] one hyphen, trimmed, "x" when nothing survives). Only [a-z0-9-] survives,
   * which is what the widget's allowlist admits, so a dashboard title can be anything and the file
   * is still fetched. A thin re-export: the one implementation is in @cfq/core.
   */
  static slug(name: string): string {
    return FormulaFile.slug(name);
  }

  /** The bytes to write to the file: core's FormulaFile.serialize (compact JSON, object keys sorted by UTF-16 code unit at every depth). fileName hashes exactly this. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a map of any, as in FormulaFile's signature
  static serialize(body: { [key: string]: any }): string {
    return FormulaFile.serialize(body);
  }

  /** `<slug>-<first 12 hex of sha256 of serialize(body)>.json`: core's FormulaFile.fileName, so a file core names and a file this package names never differ. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a map of any, as in FormulaFile's signature
  static fileName(name: string, body: { [key: string]: any }): string {
    return FormulaFile.fileName(name, body);
  }

  /** `../formulas/<fileName>`, refused unless the widget's allowlist would fetch the file name. */
  static tablePath(fileName: string): string {
    if (!FORMULA_FILE_RE.test(fileName)) {
      throw new Error(
        `${JSON.stringify(fileName)} does not match the widget's allowlist ${FORMULA_FILE_RE}; the widget would show its refusal box instead of the table`,
      );
    }
    return FORMULAS_PREFIX + fileName;
  }

  /**
   * The CustomContentVisual ContentUrl: `<base>?table=../formulas/<file>` plus optional theme
   * parameters in the widget's own order (bg, fg, accent, accent_fg, size). `base` is either the
   * synth-time token the CDK adapter substitutes (`${katex_widget_url}`) or a literal page URL.
   * The file name is percent-encoded once, which leaves [a-z0-9_.-] unchanged; the query is sent to
   * the host on every view, so every value here is validated to a closed shape.
   */
  static contentUrl(base: string, fileName: string, theme: WidgetTheme = {}): string {
    if (base.includes('?') || base.includes('#')) {
      throw new Error(
        `base ${JSON.stringify(base)} already carries a query or a fragment; pass the bare widget URL or token`,
      );
    }
    let url = `${base}?table=${FORMULAS_PREFIX}${encodeURIComponent(fileName)}`;
    FormulaJson.tablePath(fileName);
    const params: Array<[string, string | undefined, RegExp, string]> = [
      ['bg', theme.bg, HEX_COLOR_RE, 'a hex color or transparent'],
      ['fg', theme.fg, HEX_COLOR_RE, 'a hex color or transparent'],
      ['accent', theme.accent, HEX_COLOR_RE, 'a hex color or transparent'],
      ['accent_fg', theme.accentFg, HEX_COLOR_RE, 'a hex color or transparent'],
      ['size', theme.size, CSS_SIZE_RE, 'a CSS length such as 1.2em'],
    ];
    for (const [key, value, shape, expected] of params) {
      if (value === undefined) continue;
      const ok = shape.test(value) || (shape === HEX_COLOR_RE && value === 'transparent');
      if (!ok) throw new Error(`theme ${key} ${JSON.stringify(value)} is not ${expected}`);
      url += `&${key}=${encodeURIComponent(value)}`;
    }
    return url;
  }

  /** A table-mode payload. Refuses a row the widget would truncate and a katex column it could not find. */
  static table(spec: TableSpec): FormulaTablePayload {
    const width = spec.columns.length;
    spec.rows.forEach((row, index) => {
      if (row.length > width) {
        throw new Error(
          `row ${index} has ${row.length} cells for ${width} columns; the widget would drop the extra cells`,
        );
      }
    });
    (spec.katexColumns ?? []).forEach((column, index) => {
      if (!Number.isInteger(column) || column < 0 || column >= width) {
        throw new Error(`katexColumns[${index}] = ${column} is outside 0..${width - 1}`);
      }
    });
    const payload: FormulaTablePayload = {
      columns: [...spec.columns],
      rows: spec.rows.map((row) => [...row]),
    };
    if (spec.title !== undefined) payload.title = spec.title;
    if (spec.katexColumns && spec.katexColumns.length)
      payload.katex_columns = [...spec.katexColumns];
    return payload;
  }

  /**
   * The schedule in the form the page's parseDailyCron reads: the fields without the EventBridge
   * `cron( )` wrapper. Returns undefined when the first two fields are not plain integers (a
   * `rate(...)` schedule, a step such as `0/15`, a blank), so no `cron` key is written and the
   * page shows the label with no freshness badge instead of a badge computed from NaN.
   */
  static bareCron(expression: string): CronFields | undefined {
    const inner = /^\s*cron\(([^)]*)\)\s*$/.exec(expression);
    const fields = (inner ? inner[1] : expression).trim().split(/\s+/);
    if (fields.length < 2 || !/^\d+$/.test(fields[0]) || !/^\d+$/.test(fields[1])) {
      return undefined;
    }
    return fields.join(' ');
  }

  /**
   * The tree-mode data dictionary for one dashboard, reshaped from the body: a group per dataset,
   * sorted by name, then a "Dashboard: <name>" group of the dashboard's own formulas when it has
   * any. Column kinds come from the body's dictionary encoding (t "Calc", a "(joined) " prefix).
   */
  static fromSheet(graph: LineageGraph, dashboardId: string, title?: string): FormulaTreePayload {
    const dashboard = findDashboard(graph, dashboardId);
    const datasets = selectDatasets(graph, dashboard)
      .slice()
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const groups: TreeGroup[] = datasets.map((dataset) => treeGroup(graph, dataset));
    if (dashboard.formulas.length) {
      groups.push({
        title: `Dashboard: ${dashboard.name}`,
        meta: `${dashboard.formulas.length} calc fields`,
        kinds: {
          dcalc: dashboard.formulas.map((formula) => {
            const entry: TreeField = { n: formula.n, t: formula.t || 'Calc', r: 'Meas' };
            if (formula.l) entry.l = formula.l;
            return entry;
          }),
        },
      });
    }
    const payload: FormulaTreePayload = { groups };
    if (title !== undefined) payload.t = title;
    return payload;
  }

  /**
   * One dashboard's view of the body, in the pipeline shape the widget reads: the selected datasets
   * (retitled from datasetNames) with their columns as the body has them, the one dashboard box,
   * every topic, and the selected datasets' cadences as title and label only. Step layers are
   * written as the body has them (source, dataprep, spice), which the widget reads; a cadence's
   * cron, which the page never reads in this mode, is left out.
   */
  static pipeline(
    graph: LineageGraph,
    dashboardId: string,
    datasetNames: { [id: string]: string } = {},
  ): FormulaPipelinePayload {
    const dashboard = findDashboard(graph, dashboardId);
    const datasets = selectDatasets(graph, dashboard, datasetNames);
    const d: PipelineDataset[] = datasets.map((dataset) => {
      const entry: PipelineDataset = {
        name: dataset.name,
        title: laneTitle(dataset, datasetNames),
        steps: dataset.steps.map((step) => ({
          layer: step.layer,
          label: step.label,
          sub: step.sub,
        })),
        cols: dataset.cols.map((column) => ({ ...column })),
        dashboard: dataset.dashboard,
      };
      return dataset.flt ? { ...entry, flt: dataset.flt } : entry;
    });
    return {
      d,
      dashboards: [
        {
          name: dashboard.name,
          id: dashboard.id,
          sheets: [...dashboard.sheets],
          formulas: dashboard.formulas.map((formula) => ({
            n: formula.n,
            t: formula.t,
            l: formula.l,
          })),
        },
      ],
      topics: graph.topics.map((topic) => ({ name: topic.name, datasets: [...topic.datasets] })),
      cadences: datasets.flatMap((dataset) => {
        const cadence = cadenceOf(graph, dataset);
        return cadence ? [{ n: laneTitle(dataset, datasetNames), s: cadence.s }] : [];
      }),
    };
  }
}

const JOINED_PREFIX = '(joined) ';

/** The kind the body's dictionary encoding spells for a column: t "Calc" is calculated, a "(joined) " description is joined, the rest base. */
function columnKind(column: PipelineColumn): 'base' | 'joined' | 'calculated' {
  if (column.t === 'Calc') return 'calculated';
  if ((column.d ?? '').startsWith(JOINED_PREFIX)) return 'joined';
  return 'base';
}

function treeField(column: PipelineColumn): TreeField {
  const role: 'Dim' | 'Meas' = column.r === 'DIMENSION' ? 'Dim' : 'Meas';
  switch (columnKind(column)) {
    case 'joined':
      return { n: column.n, t: column.t, r: role, d: (column.d ?? '').slice(JOINED_PREFIX.length) };
    case 'calculated': {
      const entry: TreeField = { n: column.n, t: 'Calc', r: role };
      if (column.l) entry.l = column.l;
      else entry.d = column.d ?? '';
      return entry;
    }
    default:
      return { n: column.n, t: column.t, r: role, d: column.d ?? '' };
  }
}

function treeGroup(graph: LineageGraph, dataset: PipelineDataset): TreeGroup {
  const base = dataset.cols.filter((column) => columnKind(column) === 'base').map(treeField);
  const joined = dataset.cols.filter((column) => columnKind(column) === 'joined').map(treeField);
  const calc = dataset.cols.filter((column) => columnKind(column) === 'calculated').map(treeField);
  const kinds: TreeGroup['kinds'] = {};
  if (base.length) kinds.base = base;
  if (joined.length) kinds.joined = joined;
  if (calc.length) kinds.calc = calc;
  const meta = [`${base.length} base`];
  if (joined.length) meta.push(`${joined.length} joined`);
  if (calc.length) meta.push(`${calc.length} calc`);
  if (dataset.flt) meta.push(`${dataset.flt} filters`);
  const group: TreeGroup = { title: dataset.title || dataset.name, meta: meta.join(', '), kinds };
  const cadence = cadenceOf(graph, dataset);
  if (cadence) {
    group.schedule = cadence.s;
    const cron = cadence.cron ? FormulaJson.bareCron(cadence.cron) : undefined;
    if (cron) group.cron = cron;
  }
  return group;
}
