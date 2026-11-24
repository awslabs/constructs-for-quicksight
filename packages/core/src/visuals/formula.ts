// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { FormulaFile } from '../formula/file';
import { QsCustomContent } from './other';

const FORMULA_FILE = new RegExp(FormulaFile.PATTERN);

export interface QsFormulaTableProps {
  /** `<slug>-<12 hex>.json` (FormulaFile.PATTERN), the only shape the widget fetches from `../formulas/`. */
  readonly jsonFilename: string;
  /**
   * The name that was passed to FormulaFile.fileName to make jsonFilename (the dashboard name in
   * the family builder): the slug source, and this visual's stable key.
   */
  readonly formulaName: string;
  readonly datasetId: string;
  /**
   * The widget's theme query parameters, the five members of `@cfq/widgets`' WidgetTheme (bg, fg,
   * accent, accent_fg, size).
   */
  readonly bg?: string;
  readonly fg?: string;
  readonly accent?: string;
  readonly accentFg?: string;
  readonly size?: string;
  readonly visualId?: string;
}

/**
 * The KaTeX formula and data-dictionary widget, pointed at one formula JSON file. The URL it
 * embeds is what `FormulaJson.contentUrl(base, fileName, theme)` builds in `@cfq/widgets` (same
 * parameters, same order); core cannot import widgets, so the shape is held here too.
 */
export class QsFormulaTable extends QsCustomContent {
  /**
   * Substituted with the deployed widget URL by the static-asset step (`@cfq/cdk`, whose
   * `CdkConstants.KATEX_WIDGET_URL_PLACEHOLDER` carries this value) or left for the CLI user to
   * replace.
   */
  public static readonly KATEX_WIDGET_URL_PLACEHOLDER: string = '${katex_widget_url}';

  public readonly jsonFilename: string;
  public readonly formulaName: string;

  constructor(props: QsFormulaTableProps) {
    // The name is this visual's stable key: an empty one would share the content visuals' empty key
    // and their ordinal counter, and slug('') is 'x', so the file-name check alone would not catch it.
    if (props.formulaName.trim() === '') {
      throw new Error(
        'QsFormulaTable: formulaName must not be empty; pass the name FormulaFile.fileName was given',
      );
    }
    if (!FORMULA_FILE.test(props.jsonFilename)) {
      throw new Error(
        `QsFormulaTable: jsonFilename '${props.jsonFilename}' is not of the shape <slug>-<12 hex>.json the widget fetches`,
      );
    }
    const slug = FormulaFile.slug(props.formulaName);
    // The slug part is everything before the `-<12 hex>.json` tail (18 characters, fixed by
    // PATTERN), compared whole: a prefix test would let 'Sales' pass for 'sales-dash-<hash>.json'.
    if (props.jsonFilename.slice(0, -18) !== slug) {
      throw new Error(
        `QsFormulaTable: jsonFilename '${props.jsonFilename}' was not made from formulaName '${props.formulaName}' (slug '${slug}'); pass the name FormulaFile.fileName was given`,
      );
    }
    let url = `${QsFormulaTable.KATEX_WIDGET_URL_PLACEHOLDER}?table=../formulas/${encodeURIComponent(props.jsonFilename)}`;
    for (const [k, v] of [
      ['bg', props.bg],
      ['fg', props.fg],
      ['accent', props.accent],
      ['accent_fg', props.accentFg],
      ['size', props.size],
    ] as const) {
      if (v) {
        url += `&${k}=${encodeURIComponent(v)}`;
      }
    }
    super({ url, datasetId: props.datasetId, visualId: props.visualId });
    this.jsonFilename = props.jsonFilename;
    this.formulaName = props.formulaName;
  }

  /**
   * Overrides the empty key a bare QsCustomContent has: the formula name, never the content-hashed
   * file name, so two formula tables on one sheet keep distinct ids and a formula edit moves no
   * visual. placeOn hashes this key.
   */
  public override get stableKey(): string {
    return this.formulaName;
  }
}
