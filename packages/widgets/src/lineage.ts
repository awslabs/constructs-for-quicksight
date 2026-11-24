// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { FormulaLayer, FormulaPayloadBody } from '@cfq/core';
import { SwimlanePayload } from './swimlane';
import type { DashboardBox, Lane, TopicBox } from './swimlane';

/**
 * The emitters' one input is the formula payload body @cfq/core's FormulaPayload.toBody() produces
 * for a dashboard: lanes with their resolved steps (source tables, DataPrep steps, the SPICE step)
 * and columns, the dashboard box with its formulas, the topics and the schedule cadences. The
 * type is spelled `LineageGraph` in signatures; the name is an alias of core's type and nothing more.
 * Its `d` member is the lineage graph proper (the lanes); dashboards, topics and cadences ride
 * beside it. This package never sees core's builders.
 */
export type LineageGraph = FormulaPayloadBody;

/** The layer wire values ("source" is the source-table lane) as a string union, for callers that hold plain strings. */
export type StepLayer = `${FormulaLayer}`;

/**
 * The lineage viewer's fill key for each layer. The viewer page is a byte copy whose table knows
 * the spelling "redshift" for the source-table lane, so lineagePayload writes
 * that key; the formula widget receives "source" as written and maps it itself (its one added line).
 * A mapped type over the enum makes the three wire values the required keys.
 */
export const VIEWER_LAYER: { readonly [layer in FormulaLayer]: string } = {
  source: 'redshift',
  dataprep: 'dataprep',
  spice: 'spice',
};

/** A map read only for the keys the caller wrote, never for an inherited member (`constructor`, `__proto__`). */
function ownValue<T>(map: { [key: string]: T }, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

/**
 * The viewer fill key for a step layer. The type admits only the enum and its wire values, so a
 * stray string is a compile error at the caller; a body cast around that (the viewer's own
 * "redshift", an Object.prototype member such as "constructor") is still refused here at run time,
 * through an own-property check, rather than written as undefined or as an inherited function.
 */
function viewerLayer(layer: FormulaLayer | StepLayer): string {
  const key = ownValue(VIEWER_LAYER, layer);
  if (key === undefined) {
    throw new Error(`step layer ${JSON.stringify(layer)} is not a known layer`);
  }
  return key;
}

/**
 * What the widget's pipeline mode reads, member by member (renderPipeline and its data
 * dictionary, katex_widget.html). It is the shape of core's FormulaPayloadBody, declared here so
 * this package states what its page reads; core's body is assignable to it (a test pins that).
 */
export interface PipelineColumn {
  n: string;
  /** The displayed type; "Calc" marks a calculated column. */
  t: string;
  /** "DIMENSION" or "MEASURE", as the dataset declares it. */
  r: string;
  /**
   * Description, or for a calculated column its description or expression; a joined column's
   * starts "(joined) ". Absent when the producer has none.
   */
  d?: string;
  /** KaTeX source for a calculated column. */
  l?: string;
}

/**
 * A lane step as the body carries it. Unlike the viewer's LaneStep, whose layer is any string (the
 * page draws an unknown one gray), the layer here is core's enum or one of its wire values, so
 * VIEWER_LAYER can be indexed by it and a fourth value is a compile error, not a gray step.
 */
export interface PipelineStep {
  layer: FormulaLayer | StepLayer;
  label: string;
  sub: string;
}

export interface PipelineDataset {
  name: string;
  title: string;
  steps: PipelineStep[];
  cols: PipelineColumn[];
  /** Filter count, present only when the dataset has filters. */
  flt?: number;
  /** The id of the dashboard this lane connects to (the last dashboard in family order that lists it), or "". */
  dashboard: string;
}

export interface PipelineFormula {
  n: string;
  t: string;
  l: string;
}

export interface PipelineDashboard {
  name: string;
  id: string;
  sheets: string[];
  formulas: PipelineFormula[];
}

export interface PipelineTopic {
  name: string;
  datasets: string[];
}

export interface PipelineCadence {
  /** The dataset's title, which is how a cadence is matched to its lane. */
  n: string;
  /** The schedule label, e.g. "Daily at 06:00 UTC" or "Every 1 day". */
  s: string;
  /**
   * The schedule expression, with or without the cron( ) wrapper, when the producer has one. The
   * page's pipeline mode never reads it; FormulaJson.fromSheet turns it into the tree's bare cron
   * through bareCron, and FormulaJson.pipeline leaves it out of what it writes.
   */
  cron?: string;
}

/** What renderPipeline reads. The widget takes this mode when the payload has `dashboards`. */
export interface FormulaPipelinePayload {
  d: PipelineDataset[];
  dashboards: PipelineDashboard[];
  topics: PipelineTopic[];
  cadences: PipelineCadence[];
}

export function findDashboard(graph: LineageGraph, id: string): PipelineDashboard {
  const found = graph.dashboards.find((dashboard) => dashboard.id === id);
  if (!found) {
    const ids = graph.dashboards
      .map((dashboard) => dashboard.id)
      .sort()
      .join(', ');
    throw new Error(
      `dashboard ${JSON.stringify(id)} is not in the graph; it has${ids ? `: ${ids}` : ' none'}`,
    );
  }
  return found;
}

/** The dashboard id the body's entry for the dataset carries (core resolved it; the last dashboard in family order that lists the dataset), or "" when the body has no such entry. */
export function dashboardOf(graph: LineageGraph, datasetName: string): string {
  return graph.d.find((dataset) => dataset.name === datasetName)?.dashboard ?? '';
}

/**
 * The datasets the map's keys name, in the body's order; with no map or an empty one, the entries
 * whose `dashboard` is the requested one (every entry of the per-dashboard body core produces). A
 * name the body lacks is refused. The map's values are display titles (see laneTitle).
 */
export function selectDatasets(
  graph: LineageGraph,
  dashboard: PipelineDashboard,
  datasetNames: { [id: string]: string } = {},
): PipelineDataset[] {
  const requested = Object.keys(datasetNames);
  const known = new Set(graph.d.map((dataset) => dataset.name));
  for (const name of requested) {
    if (!known.has(name)) throw new Error(`dataset ${JSON.stringify(name)} is not in the graph`);
  }
  const wanted = new Set(requested);
  return graph.d.filter((dataset) =>
    requested.length ? wanted.has(dataset.name) : dataset.dashboard === dashboard.id,
  );
}

/**
 * The lane title: the map's value for the dataset when given and non-empty, else the entry's title,
 * else its name. The map is read for its own keys only, so a dataset named `constructor` or
 * `__proto__` gets its title, never an Object.prototype member.
 */
export function laneTitle(
  dataset: PipelineDataset,
  datasetNames: { [id: string]: string } = {},
): string {
  return ownValue(datasetNames, dataset.name) || dataset.title || dataset.name;
}

/** The cadence whose `n` is the dataset's title, as the original generator wrote them; undefined when the dataset has no schedule. */
export function cadenceOf(
  graph: LineageGraph,
  dataset: PipelineDataset,
): PipelineCadence | undefined {
  return graph.cadences.find((cadence) => cadence.n === dataset.title);
}

/**
 * The projection of the body onto the three keys the lineage viewer reads, for one dashboard, as
 * a SwimlanePayload ready to encode. Columns, descriptions, formulas, LaTeX and cadences are left
 * out: they belong in the formula JSON file, not in a URL. Each step's layer is rewritten to the
 * viewer's fill key (VIEWER_LAYER), so the viewer never sees "source".
 */
export function lineagePayload(
  graph: LineageGraph,
  dashboardId: string,
  datasetNames: { [id: string]: string } = {},
): SwimlanePayload {
  const dashboard = findDashboard(graph, dashboardId);
  const lanes: Lane[] = selectDatasets(graph, dashboard, datasetNames).map((dataset) => {
    const lane: Lane = {
      name: dataset.name,
      title: laneTitle(dataset, datasetNames),
      steps: dataset.steps.map((step) => ({
        layer: viewerLayer(step.layer),
        label: step.label,
        sub: step.sub,
      })),
      dashboard: dataset.dashboard,
    };
    return dataset.flt ? { ...lane, flt: dataset.flt } : lane;
  });
  const box: DashboardBox = {
    name: dashboard.name,
    id: dashboard.id,
    sheets: [...dashboard.sheets],
    nf: dashboard.formulas.length,
  };
  const topics: TopicBox[] = graph.topics.map((topic) => ({
    name: topic.name,
    datasets: [...topic.datasets],
  }));
  return new SwimlanePayload(lanes, [box], topics);
}
