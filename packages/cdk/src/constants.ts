// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QuickSightApp } from '@cfq/core';

/**
 * The package's string constants, as statics: jsii puts only classes, interfaces and enums into the
 * assembly, so a module-level `export const` would never reach the Python, Java, .NET or Go targets.
 */
export class CdkConstants {
  /** Key prefix of the widget HTML and its vendored libraries. The widget resolves `../formulas/` against it. */
  public static readonly STATIC_PREFIX = 'static/';
  /** Key prefix of the per-dashboard formula JSON files the KaTeX widget fetches. */
  public static readonly FORMULAS_PREFIX = 'formulas/';
  /** Replaced by `StaticAssets.widgetUrl`. Appears in `CustomContentVisual.ChartConfiguration.ContentUrl`. */
  public static readonly KATEX_WIDGET_URL_PLACEHOLDER = '${katex_widget_url}';
  /** Replaced by `StaticAssets.lineageViewerUrl`; the lineage payload follows it in the URL fragment. */
  public static readonly LINEAGE_VIEWER_URL_PLACEHOLDER = '${lineage_viewer_url}';
  /** Replaced by `StaticAssets.formulasBaseUrl`, for a `ContentUrl` that names a formula file by absolute URL. */
  public static readonly FORMULAS_BASE_URL_PLACEHOLDER = '${formulas_base_url}';
  /** Replaced by the dashboard's own console URL, for cross-sheet links in text boxes. */
  public static readonly DASHBOARD_SELF_URL_PLACEHOLDER = '${dashboard_self_url}';
  /** Core's default console URL pattern (`${region}`, `${partition}`, `${account}`, `${id}`), re-exported with the same value. */
  public static readonly DEFAULT_CONSOLE_URL_PATTERN: string =
    QuickSightApp.DEFAULT_CONSOLE_URL_PATTERN;

  private constructor() {}
}
