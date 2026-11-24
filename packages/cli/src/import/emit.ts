// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { apiToStruct, camelCase } from './caseConvert';

export type ImportKind = 'dashboard' | 'analysis' | 'data-set';

export interface Described {
  readonly kind: ImportKind;
  readonly id: string;
  readonly name: string;
  readonly themeArn?: string;
  /** API JSON: the Definition for dashboards and analyses, the DataSet body for data sets. */
  readonly definition: Record<string, unknown>;
}

/** Visual struct member -> the ergonomic class in @cfq/core that produces that shape. */
export const VISUAL_BUILDERS: Record<string, string> = {
  KPIVisual: 'QsKpi',
  LineChartVisual: 'QsLineChart',
  BarChartVisual: 'QsBarChart',
  ComboChartVisual: 'QsComboChart',
  WaterfallVisual: 'QsWaterfall',
  TableVisual: 'QsTable',
  PivotTableVisual: 'QsPivotTable',
  ScatterPlotVisual: 'QsScatterPlot',
  GaugeChartVisual: 'QsGaugeChart',
  HeatMapVisual: 'QsHeatMap',
  TreeMapVisual: 'QsTreeMap',
  WordCloudVisual: 'QsWordCloud',
  InsightVisual: 'QsInsight',
  CustomContentVisual: 'QsCustomContent',
};

/** DataSet request members that become construct props on import, in emission order. */
const DATASET_MEMBERS = [
  'ImportMode',
  'PhysicalTableMap',
  'LogicalTableMap',
  'DataPrepConfiguration',
  'ColumnGroups',
  'FieldFolders',
  'DataSetUsageConfiguration',
  'DatasetParameters',
  'ColumnLevelPermissionRules',
  'RowLevelPermissionDataSet',
  'RowLevelPermissionTagConfiguration',
  'PerformanceConfiguration',
  'SemanticModelConfiguration',
];

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * A single-quoted TypeScript string literal for any described string. Backslash and quote are escaped first, `\n` becomes
 * `\\n`, and then every remaining control character and line terminator (`\r`, U+0000-U+001F, U+2028, U+2029) becomes `\uXXXX`:
 * TypeScript reads a raw CR, LS or PS inside a quoted literal as a line break (TS1002, unterminated string literal), and a SQL
 * query pasted from a Windows editor carries CRLF.
 */
/** LINE SEPARATOR and PARAGRAPH SEPARATOR, named by code point so this file holds no raw separator character. */
const SEPARATORS = String.fromCharCode(0x2028) + String.fromCharCode(0x2029);
const CONTROL_OR_LINE_TERMINATOR = new RegExp(`[\\u0000-\\u001f${SEPARATORS}]`, 'g');

function quote(s: string): string {
  const escaped = s
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\n/g, '\\n')
    .replace(
      CONTROL_OR_LINE_TERMINATOR,
      (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
    );
  return `'${escaped}'`;
}

export function tsLiteral(
  value: unknown,
  indent: number,
  comment?: (key: string) => string | undefined,
): string {
  const pad = '  '.repeat(indent + 1);
  const close = '  '.repeat(indent);
  if (value === null) return 'null';
  if (typeof value === 'string') return quote(value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    return `[\n${value.map((v) => `${pad}${tsLiteral(v, indent + 1, comment)},`).join('\n')}\n${close}]`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return '{}';
    const lines = entries.map(([k, v]) => {
      const c = comment?.(k);
      // In an object literal both the bare and the quoted __proto__ key set the prototype (ES2015 B.3.1); only a
      // computed key creates an own member. Map ids come from API JSON, so keep such a key as data, as core does.
      const key = k === '__proto__' ? "['__proto__']" : IDENT.test(k) ? k : quote(k);
      return `${c ? `${pad}// ${c}\n` : ''}${pad}${key}: ${tsLiteral(v, indent + 1, comment)},`;
    });
    return `{\n${lines.join('\n')}\n${close}}`;
  }
  throw new Error(`cannot emit a ${typeof value}`);
}

/** The struct key of a visual (kpiVisual) back to its API name for the builder lookup. */
const BUILDER_BY_STRUCT_KEY: Record<string, string> = Object.fromEntries(
  Object.entries(VISUAL_BUILDERS).map(([api, cls]) => [camelCase(api), cls]),
);

function builderComment(key: string): string | undefined {
  const cls = BUILDER_BY_STRUCT_KEY[key];
  return cls ? `builder: ${cls}` : undefined;
}

/** The `dataSets` props member: `{ identifier, dataSetArn }` per DataSetIdentifierDeclaration that carries both. */
function dataSetDeclarationsOf(
  definition: Record<string, unknown>,
): Array<{ identifier: string; dataSetArn: string }> {
  const decls = definition['DataSetIdentifierDeclarations'];
  if (!Array.isArray(decls)) return [];
  return decls
    .filter(
      (x): x is { Identifier: string; DataSetArn: string } =>
        typeof x?.Identifier === 'string' && typeof x?.DataSetArn === 'string',
    )
    .map((x) => ({ identifier: x.Identifier, dataSetArn: x.DataSetArn }));
}

export function emitSource(d: Described): string {
  const header =
    '// Generated by `cfq import`. Edit freely; re-running import overwrites this file.\n';
  if (d.kind === 'data-set') {
    const members: Record<string, unknown> = { Name: d.name };
    for (const m of DATASET_MEMBERS)
      if (d.definition[m] !== undefined) members[m] = d.definition[m];
    // resourceId is the base QuickSightResourceProps member. The rest are the camelCase raw DataSet
    // members, which the generated model names and DataSetProps is expected to accept; the cast
    // is what compiles today.
    const props = { resourceId: d.id, ...(apiToStruct(members) as Record<string, unknown>) };
    return [
      header,
      "import { QuickSightApp, DataSet } from '@cfq/core';",
      "import type { DataSetProps } from '@cfq/core';",
      '',
      'const app = new QuickSightApp();',
      `new DataSet(app, ${quote(d.id)}, ${tsLiteral(props, 0)} as unknown as DataSetProps);`,
      'app.synth();',
      '',
    ].join('\n');
  }
  const ctor = d.kind === 'dashboard' ? 'Dashboard' : 'Analysis';
  const defType = d.kind === 'dashboard' ? 'DashboardVersionDefinition' : 'AnalysisDefinition';
  const propLines = [`  resourceId: ${quote(d.id)},`, `  name: ${quote(d.name)},`];
  if (d.themeArn) propLines.push(`  themeArn: ${quote(d.themeArn)},`);
  // One declaration per console declaration, identifier as found, bound by the arn the describe
  // call returned, so the emitted app binds through the ManifestEntry.datasets map and rewrites
  // no identifier.
  const dataSets = dataSetDeclarationsOf(d.definition);
  if (dataSets.length > 0) propLines.push(`  dataSets: ${tsLiteral(dataSets, 1)},`);
  propLines.push('  definition,');
  // The generated model is on the core barrel as the `generated` namespace only, so the definition
  // type is `generated.<Type>`; a bare `import type { <Type> }` does not compile under ts-node.
  return [
    header,
    `import { QuickSightApp, ${ctor}, generated } from '@cfq/core';`,
    '',
    `const definition = ${tsLiteral(apiToStruct(d.definition), 0, builderComment)} as unknown as generated.${defType};`,
    '',
    'const app = new QuickSightApp();',
    `new ${ctor}(app, ${quote(d.id)}, {`,
    ...propLines,
    '});',
    'app.synth();',
    '',
  ].join('\n');
}
