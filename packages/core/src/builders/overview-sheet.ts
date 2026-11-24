// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { FormulaFile } from '../formula/file';
import type { TextBoxRef } from '../visuals/base';
import { escTitle } from '../visuals/base';
import { QsFormulaTable } from '../visuals/formula';
import { LayoutRef, QsGridLayout } from '../visuals/layout';
import { QsCustomContent } from '../visuals/other';
import { QsSheet } from '../visuals/sheet';
import type { DashboardSpec } from './dashboard-definition';
import type { DatasetSpec } from './dataset-definition';
import { DataRole } from './field-ref';
import { OVERVIEW_SHEET_KEY } from './filter-builder';

export interface FormulaColumn {
  readonly n: string;
  readonly t: string;
  readonly r: string;
  readonly d?: string;
  readonly l?: string;
}
/** The stage of a pipeline step; the values are the wire strings the widget reads. */
export enum FormulaLayer {
  SOURCE = 'source',
  DATAPREP = 'dataprep',
  SPICE = 'spice',
}
export interface FormulaStep {
  readonly layer: FormulaLayer;
  readonly label: string;
  readonly sub: string;
}
export interface FormulaDataset {
  readonly name: string;
  readonly title: string;
  readonly steps: FormulaStep[];
  readonly cols: FormulaColumn[];
  readonly flt?: number;
  readonly dashboard: string;
}
export interface FormulaDashboardFormula {
  readonly n: string;
  readonly t: string;
  readonly l: string;
  /** The dataset a field of a dataset belongs to; absent for a dashboard-level field. */
  readonly dataset?: string;
}
export interface FormulaDashboard {
  readonly name: string;
  readonly id: string;
  readonly sheets: string[];
  readonly formulas: FormulaDashboardFormula[];
}
export interface FormulaTopic {
  readonly name: string;
  readonly datasets: string[];
  readonly questions: string[];
}
/** `cron` is optional: the widget's reader tolerates a cadence without it. */
export interface FormulaCadence {
  readonly n: string;
  readonly s: string;
  readonly cron?: string;
  readonly source?: string;
  readonly dateCol?: string;
}
/** The JSON the KaTeX widget (`@cfq/widgets`) reads from `../formulas/<slug>-<12 hex>.json`. */
export interface FormulaPayloadBody {
  readonly d: FormulaDataset[];
  readonly dashboards: FormulaDashboard[];
  readonly topics: FormulaTopic[];
  readonly cadences: FormulaCadence[];
}
export interface Cadence {
  readonly name: string;
  readonly schedule: string;
  readonly cronExpression?: string;
  readonly sourceTable?: string;
  readonly dateColumn?: string;
}

/**
 * Statics: toBody builds the widget's body; fileName and compactJson delegate to FormulaFile, so
 * the uploaded object and the hash in its name read the same bytes. The builder is named toBody
 * because jsii refuses a member named build (JSII5016).
 */
export class FormulaPayload {
  public static toBody(
    datasets: DatasetSpec[],
    dashboard: DashboardSpec,
    cadences: Cadence[] = [],
    sourceLabels: Record<string, string> = {},
  ): FormulaPayloadBody {
    const d: FormulaDataset[] = [];
    for (const ds of datasets) {
      const steps: FormulaStep[] = [
        {
          layer: FormulaLayer.SOURCE,
          label: ds.identifier,
          sub: sourceLabels[ds.name] ?? ds.identifier,
        },
      ];
      if (ds.joinedColumns.length) {
        steps.push({
          layer: FormulaLayer.DATAPREP,
          label: 'LEFT JOIN',
          sub: `+${ds.joinedColumns.length} joined`,
        });
      }
      if (ds.datasetCalculatedFields.length) {
        steps.push({
          layer: FormulaLayer.DATAPREP,
          label: 'CreateColumns',
          sub: `${ds.datasetCalculatedFields.length} fields`,
        });
      }
      const total = ds.columns.length + ds.joinedColumns.length + ds.datasetCalculatedFields.length;
      const sub = [`${total} cols`];
      if (ds.datasetCalculatedFields.length) {
        sub.push(`${ds.datasetCalculatedFields.length} calc`);
      }
      if (ds.filters.length) {
        sub.push(`${ds.filters.length} filters`);
      }
      steps.push({ layer: FormulaLayer.SPICE, label: ds.name, sub: sub.join(', ') });
      const cols: FormulaColumn[] = [
        ...ds.columns.map((c) => ({
          n: c.friendlyName || c.name,
          t: c.columnType,
          r: c.dataRole,
          d: c.description,
        })),
        ...ds.joinedColumns.map((c) => ({
          n: c.friendlyName || c.name,
          t: c.columnType,
          r: c.dataRole,
          d: `(joined) ${c.description}`,
        })),
        ...ds.datasetCalculatedFields.map((cf) => {
          const col: FormulaColumn = {
            n: cf.friendlyName || cf.name,
            t: 'Calc',
            r: cf.dataRole ?? DataRole.MEASURE,
            d: cf.explain ?? cf.expression,
          };
          return cf.latex ? { ...col, l: cf.latex } : col;
        }),
      ];
      d.push({
        name: ds.name,
        title: ds.title || ds.name,
        steps,
        cols,
        dashboard: dashboard.name,
        ...(ds.filters.length ? { flt: ds.filters.length } : {}),
      });
    }
    const dashboards: FormulaDashboard[] = [
      {
        name: dashboard.title || dashboard.name,
        id: dashboard.name,
        sheets: dashboard.sheets.map((s) => s.title || s.name),
        formulas: [
          // the datasets' own analysis-level fields first (they exist before the dashboard's), each with its dataset
          ...datasets.flatMap((ds) =>
            ds.calculatedFields.map((cf) => ({
              n: cf.friendlyName || cf.name,
              t: cf.columnType ?? '',
              l: cf.latex ?? '',
              dataset: ds.name,
            })),
          ),
          ...dashboard.calculatedFields.map((cf) => ({
            n: cf.friendlyName || cf.name,
            t: cf.columnType ?? '',
            l: cf.latex ?? '',
          })),
        ],
      },
    ];
    const cads: FormulaCadence[] = cadences.map((c) => ({
      n: c.name,
      s: c.schedule,
      ...(c.cronExpression ? { cron: c.cronExpression } : {}),
      ...(c.sourceTable ? { source: c.sourceTable } : {}),
      ...(c.dateColumn ? { dateCol: c.dateColumn } : {}),
    }));
    return { d, dashboards, topics: [], cadences: cads };
  }

  /** The bytes the file name hashes and the asset publisher writes: FormulaFile.serialize, the one implementation. The spread turns the struct into the object type the jsii map parameter takes. */
  public static compactJson(body: FormulaPayloadBody): string {
    return FormulaFile.serialize({ ...body });
  }

  /** FormulaFile.fileName(dashboardName, body): `<slug>-<12 hex>.json`, the name QsFormulaTable accepts and the widget fetches. */
  public static fileName(dashboardName: string, body: FormulaPayloadBody): string {
    return FormulaFile.fileName(dashboardName, { ...body });
  }

  private constructor() {}
}

export interface OverviewSheetProps {
  readonly dashboard: DashboardSpec;
  readonly datasetId: string;
  /** A heading above the dashboard title. */
  readonly brandTitle?: string;
  readonly logoUrl?: string;
  /** Reasons N/A appears; rendered as one banner. */
  readonly naReasons?: string[];
  /** When given, the Data Dictionary heading and the KaTeX widget are appended. */
  readonly formulaJsonFilename?: string;
  readonly sheetKey?: string;
}

/**
 * The generated first sheet: logo, title block, description, sheet list, optional N/A banner,
 * optional data dictionary widget. Props go in the constructor and toSheet() is called on the
 * instance.
 */
export class OverviewSheet {
  /** Substituted with the deployed logo URL by the static-asset step (`QuickSightDashboardProps.placeholders` in `@cfq/cdk`, an ordinary placeholders key, not a reserved one); left for the CLI user otherwise. */
  public static readonly LOGO_URL_PLACEHOLDER: string = '${logo_html_url}';
  /** The generated sheet's explicit id. A user sheet named "Overview" derives `sheet-overview-<8 hex>`, so the two never collide; the family builder refuses a repeated sheet id anyway. */
  public static readonly SHEET_ID: string = 'sheet-overview-generated';

  private readonly p: OverviewSheetProps;

  constructor(props: OverviewSheetProps) {
    this.p = props;
  }

  /** Builds the sheet from the props; each call returns a new QsSheet with fresh visuals. */
  public toSheet(): QsSheet {
    const p = this.p;
    let n = 0;
    const tb = (content: string): TextBoxRef => ({
      sheetTextBoxId: `tb-${String(++n).padStart(4, '0')}`,
      content,
    });
    const logo = new QsCustomContent({
      url: p.logoUrl ?? OverviewSheet.LOGO_URL_PLACEHOLDER,
      datasetId: p.datasetId,
    });
    const sheetLines = p.dashboard.sheets
      .map(
        (s) =>
          `  <block>• <b>${escTitle(s.title)}</b>${s.description ? ` - ${escTitle(s.description)}` : ''}</block>\n`,
      )
      .join('');
    const brand = p.brandTitle
      ? `  <block align="center">\n    <inline font-size="40px"><b>${escTitle(p.brandTitle)}</b></inline>\n  </block>\n  <br/>\n`
      : '';
    const title = tb(
      `<text-box>\n${brand}  <block align="center">\n    <inline font-size="24px">${escTitle(p.dashboard.title)}</inline>\n  </block>\n</text-box>`,
    );
    const desc = tb(
      `<text-box>\n  <block><inline font-size="14px">${escTitle(p.dashboard.description)}</inline></block>\n</text-box>`,
    );
    const sheets = tb(
      `<text-box>\n  <block><inline font-size="14px"><b>Sheets</b></inline></block>\n${sheetLines}</text-box>`,
    );
    const visuals = [logo];
    const textBoxes = [title, desc, sheets];
    const layout = new QsGridLayout()
      .placeAt(LayoutRef.visual(logo), 9, 0, 18, 5)
      .placeAt(LayoutRef.textBox(title), 0, 5, 36, 3)
      .placeAt(LayoutRef.textBox(desc), 0, 8, 20, 3)
      .placeAt(LayoutRef.textBox(sheets), 20, 8, 16, 3);
    let row = 11;
    if (p.naReasons?.length) {
      const banner = tb(
        `<text-box><block align="center"><inline font-size="13px" color="Accent">N/A refers to fields from items which are ${escTitle(p.naReasons.join(' or '))}.</inline></block></text-box>`,
      );
      textBoxes.push(banner);
      layout.placeAt(LayoutRef.textBox(banner), 2, 11, 32, 2);
      row = 13;
    }
    if (p.formulaJsonFilename) {
      const heading = tb(
        '<text-box><block align="center"><inline font-size="18px"><b>Data Dictionary</b></inline></block></text-box>',
      );
      textBoxes.push(heading);
      layout.placeAt(LayoutRef.textBox(heading), 0, row, 36, 2);
      row += 2;
      // The file is named FormulaFile.fileName(dashboard.name, body), so the dashboard name is the widget's stable key.
      const widget = new QsFormulaTable({
        jsonFilename: p.formulaJsonFilename,
        formulaName: p.dashboard.name,
        datasetId: p.datasetId,
      });
      visuals.push(widget);
      layout.placeAt(LayoutRef.visual(widget), 0, row, 36, 21);
    }
    // The logo is a content visual with the empty key (ordinal 0); the widget's key is the dashboard name, so it is ordinal 0 of its own key and a formula edit, which changes the hashed file name, moves no visual.
    return new QsSheet({
      name: 'Overview',
      visuals,
      layout,
      textBoxes,
      sheetKey: p.sheetKey ?? OVERVIEW_SHEET_KEY,
      sheetId: OverviewSheet.SHEET_ID,
    });
  }
}
