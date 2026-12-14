// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { LineageGraph, PipelineDataset, PipelineStep } from './lineage';

/** The cell text for "nothing here". */
const NONE = '—';

/** UTF-16 code unit ordering, so the output does not depend on the host's locale. */
function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedUnique(values: Iterable<string>): string[] {
  return Array.from(new Set(values)).sort(byCodeUnit);
}

/**
 * `text` with one backslash added before every pipe that follows an even run of backslashes (zero
 * included), and nothing else changed: the escaping `flat` describes, made in one scan. Each
 * pipe's run is counted back to the previous pipe at most.
 */
export function escapeTablePipes(text: string): string {
  let out = '';
  let copied = 0;
  let pipe = text.indexOf('|');
  while (pipe !== -1) {
    let run = 0;
    while (run < pipe - copied && text[pipe - 1 - run] === '\\') {
      run += 1;
    }
    out += text.slice(copied, pipe) + (run % 2 === 0 ? '\\|' : '|');
    copied = pipe + 1;
    pipe = text.indexOf('|', copied);
  }
  return out + text.slice(copied);
}

/**
 * Text that fits one table cell, inside a code span or outside one: a line break would end the row
 * and a raw pipe would end the cell, so a break becomes a space and a pipe is escaped.
 *
 * A table row splitter reads a backslash plus the next punctuation character as one escaped
 * character, so a pipe preceded by an odd run of backslashes is already escaped and gets no further
 * backslash, while a pipe preceded by an even run (zero included) gets one. Inside a code span the
 * escaping backslash is dropped from the pipe but other backslashes are shown as written, so an odd
 * run before a pipe renders one backslash short there; a GFM table cannot show it exactly.
 */
function flat(text: string): string {
  return escapeTablePipes(text.replace(/\r\n|\r|\n/g, ' '));
}

/**
 * Plain cell text: flat, every backslash literal, a backtick cannot open a code span, a '<' cannot
 * open raw inline HTML and a '&' cannot start an entity reference such as "&copy;" (CommonMark
 * admits a backslash before any ASCII punctuation). Cells therefore show raw HTML and entities as
 * written; code spans, which already render their text literally, are not touched.
 */
function cell(text: string): string {
  return flat(text.replace(/\\/g, '\\\\'))
    .replace(/`/g, '\\`')
    .replace(/</g, '\\<')
    .replace(/&/g, '\\&');
}

/**
 * A code span whose fence is one backtick longer than the longest run of backticks inside the text,
 * padded with a space where the text touches the fence, so no text can end the span early.
 */
function code(text: string): string {
  const inner = flat(text);
  let longest = 0;
  for (const run of inner.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  const fence = '`'.repeat(longest + 1);
  const pad = inner.startsWith('`') || inner.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${inner}${pad}${fence}`;
}

function isLayer(step: PipelineStep, layer: string): boolean {
  return String(step.layer) === layer;
}

/**
 * A source-table step. The wire value is "source"; "redshift" is the spelling the lineage viewer
 * and the formula widget use for the same first swimlane (the widget rewrites "source" to it), so a
 * body that carries it is read the same way.
 */
function isSource(step: PipelineStep): boolean {
  return isLayer(step, 'source') || isLayer(step, 'redshift');
}

/**
 * A source step as one table name. Core writes the dataset's declaration identifier as the step's
 * label and the table as its sub text, so the sub text is the table. Both are shown when they
 * differ; one alone, or two equal, is shown once.
 */
function sourceTable(step: PipelineStep): string {
  const { label, sub } = step;
  if (label && sub && label !== sub) return `${label} (${sub})`;
  return label || sub || '';
}

/** The source tables of a dataset's source-layer steps, in step order. */
function sourceTables(dataset: PipelineDataset): string[] {
  return dataset.steps
    .filter(isSource)
    .map(sourceTable)
    .filter((table) => table !== '');
}

/** The data-prep steps whose label names a join, as "<label> <sub>", in step order. */
function joinSteps(dataset: PipelineDataset): string[] {
  return dataset.steps
    .filter((step) => isLayer(step, 'dataprep') && /join/i.test(step.label))
    .map((step) => `${step.label} ${step.sub}`.trim());
}

/** A value with every object's keys in code unit order, as pairs, so equal values print equal. */
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.keys(record)
      .sort(byCodeUnit)
      .map((key) => [key, stable(record[key])]);
  }
  return value;
}

/** What makes two same-named datasets the same dataset: their title and their steps. */
function signature(dataset: PipelineDataset): string {
  return JSON.stringify(stable({ title: dataset.title, steps: dataset.steps }));
}

/** The dataset's declaration identifier: its first source step's label, else its first step's. */
function identifier(dataset: PipelineDataset): string {
  const step = dataset.steps.find(isSource) ?? dataset.steps[0];
  return step?.label ?? '';
}

/** One description of a dataset name and the dashboards whose bodies carry it. */
interface Variant {
  dataset: PipelineDataset;
  dashboards: Set<string>;
}

interface Row extends Variant {
  /** The dataset name, or `name (identifier)` where bodies describe the name differently. */
  key: string;
}

/**
 * One row per distinct dataset. A name that every body describes the same way (equal title and
 * steps) is one row listing every dashboard that names it. A name that bodies describe differently
 * gets one row per description, keyed `name (identifier)`, with ` [n]` added where two of those
 * still share a key; rows and numbers follow the descriptions' sorted order, never the input order.
 */
function rowsOf(bodies: LineageGraph[]): Row[] {
  const byName = new Map<string, Map<string, Variant>>();
  for (const body of bodies) {
    for (const dataset of body.d) {
      if (!byName.has(dataset.name)) byName.set(dataset.name, new Map());
      const variants = byName.get(dataset.name)!;
      const sig = signature(dataset);
      if (!variants.has(sig)) variants.set(sig, { dataset, dashboards: new Set() });
      if (dataset.dashboard !== '') variants.get(sig)!.dashboards.add(dataset.dashboard);
    }
  }

  const rows: Row[] = [];
  for (const [name, variants] of byName) {
    const sigs = Array.from(variants.keys()).sort(byCodeUnit);
    if (sigs.length === 1) {
      const only = variants.get(sigs[0])!;
      rows.push({ key: name, ...only });
      continue;
    }
    const base = (sig: string) => {
      const ident = identifier(variants.get(sig)!.dataset);
      return ident === '' ? name : `${name} (${ident})`;
    };
    const sharing = new Map<string, number>();
    for (const sig of sigs) sharing.set(base(sig), (sharing.get(base(sig)) ?? 0) + 1);
    const seen = new Map<string, number>();
    for (const sig of sigs) {
      const prefix = base(sig);
      const n = (seen.get(prefix) ?? 0) + 1;
      seen.set(prefix, n);
      const key = sharing.get(prefix)! > 1 ? `${prefix} [${n}]` : prefix;
      rows.push({ key, ...variants.get(sig)! });
    }
  }
  return rows.sort((a, b) => byCodeUnit(a.key, b.key));
}

/**
 * Two reference tables read from the formula payload body alone: each dataset with its source
 * tables, joins and dashboards, and each dashboard with its datasets. The body is the only input.
 * Nothing here reads a warehouse, a registry of families or a schema list, so the tables name
 * exactly what the body carries. Datasets a dataset joins are not resolved: the body names none.
 * Names and titles in plain cells are escaped so raw HTML and entity references in them render as
 * the text written, not as markup; code spans show their text as written.
 */
export class LineageMarkdown {
  /** The tables for one body. */
  static render(body: LineageGraph): string {
    return LineageMarkdown.renderAll([body]);
  }

  /**
   * The tables for several bodies, as core produces one per dashboard. A dataset name that every
   * body describes the same way, with an equal title and equal steps, is one row listing every
   * dashboard that names it. Where bodies describe a name differently, each description is its own
   * row keyed `name (identifier)` (the identifier is the first source step's label, and ` [n]` is
   * added where two rows would still share a key), so no body's sources or joins are dropped.
   * A dashboard is one entry per id; entries with the same title are told apart by id. Rows sort
   * by key and dashboards by title and then id, so the output does not depend on the order of the
   * bodies or of the datasets inside them.
   */
  static renderAll(bodies: LineageGraph[]): string {
    const rows = rowsOf(bodies);

    // Dashboard names by id: a listed dashboard's title (the smallest one where bodies disagree),
    // or the id itself for an id only a dataset names.
    const titles = new Map<string, string>();
    for (const body of bodies) {
      for (const dashboard of body.dashboards) {
        const known = titles.get(dashboard.id);
        if (known === undefined || byCodeUnit(dashboard.name, known) < 0) {
          titles.set(dashboard.id, dashboard.name);
        }
      }
    }
    const datasetsOf = new Map<string, Set<string>>();
    for (const id of titles.keys()) datasetsOf.set(id, new Set());
    for (const row of rows) {
      for (const id of row.dashboards) {
        if (!titles.has(id)) titles.set(id, id);
        if (!datasetsOf.has(id)) datasetsOf.set(id, new Set());
        datasetsOf.get(id)!.add(row.key);
      }
    }

    const titleCount = new Map<string, number>();
    for (const title of titles.values()) titleCount.set(title, (titleCount.get(title) ?? 0) + 1);
    const byTitleThenId = (a: string, b: string) =>
      byCodeUnit(titles.get(a)!, titles.get(b)!) || byCodeUnit(a, b);
    const dashboardLabel = (id: string) => {
      const title = titles.get(id)!;
      return titleCount.get(title)! > 1 ? `${cell(title)} (${code(id)})` : cell(title);
    };

    const lines = [
      '# Data Lineage',
      '',
      'Autogenerated reference mapping source tables to QuickSight datasets and dashboards.',
      '',
      '## Dataset Sources',
      '',
      'Source Tables (this dataset) lists the source tables of the dataset itself; datasets it joins are not resolved.',
      '',
      '| Dataset | Source Table | Joins | Source Tables (this dataset) | Dashboards |',
      '| ------- | ----------- | ----- | ---------------------------- | ---------- |',
    ];

    for (const { key, dataset, dashboards } of rows) {
      const title = dataset.title || dataset.name;
      const display = title !== key ? `${cell(title)} (${code(key)})` : cell(key);
      const sources = sourceTables(dataset);
      const table = sources.length ? sources.map(code).join(', ') : NONE;
      const joins = joinSteps(dataset);
      const joined = joins.length ? joins.map(cell).join(', ') : NONE;
      const upstream = sortedUnique(sources);
      const upstreamCell = upstream.length ? upstream.map(code).join(', ') : NONE;
      const dashboardCell = dashboards.size
        ? Array.from(dashboards).sort(byTitleThenId).map(dashboardLabel).join(', ')
        : NONE;
      lines.push(`| ${display} | ${table} | ${joined} | ${upstreamCell} | ${dashboardCell} |`);
    }

    lines.push(
      '',
      '## Dashboard Datasets',
      '',
      '| Dashboard | Datasets |',
      '| --------- | -------- |',
    );

    for (const id of Array.from(datasetsOf.keys()).sort(byTitleThenId)) {
      const names = sortedUnique(datasetsOf.get(id)!);
      lines.push(`| ${dashboardLabel(id)} | ${names.length ? names.map(cell).join(', ') : NONE} |`);
    }

    lines.push('');
    return lines.join('\n');
  }
}
