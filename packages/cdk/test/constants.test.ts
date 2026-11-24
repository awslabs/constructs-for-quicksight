// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { OverviewSheet, QsFormulaTable, QuickSightApp } from '@cfq/core';
import { CdkConstants } from '../src/constants';

describe('CdkConstants', () => {
  test("carries the two prefixes, the four placeholders and core's console URL pattern as statics", () => {
    expect(CdkConstants.STATIC_PREFIX).toBe('static/');
    expect(CdkConstants.FORMULAS_PREFIX).toBe('formulas/');
    expect(CdkConstants.KATEX_WIDGET_URL_PLACEHOLDER).toBe('${katex_widget_url}');
    expect(CdkConstants.LINEAGE_VIEWER_URL_PLACEHOLDER).toBe('${lineage_viewer_url}');
    expect(CdkConstants.FORMULAS_BASE_URL_PLACEHOLDER).toBe('${formulas_base_url}');
    expect(CdkConstants.DASHBOARD_SELF_URL_PLACEHOLDER).toBe('${dashboard_self_url}');
    expect(CdkConstants.DEFAULT_CONSOLE_URL_PATTERN).toBe(
      QuickSightApp.DEFAULT_CONSOLE_URL_PATTERN,
    );
    expect(CdkConstants.DEFAULT_CONSOLE_URL_PATTERN).toBe(
      'https://${region}.quicksight.${partition}.amazon.com/sn/dashboards/${id}',
    );
  });

  // Core holds the katex placeholder a second time because it cannot import cdk, so the two copies are
  // asserted equal here; the logo placeholder is core's and is an ordinary `placeholders` key, so it must
  // be absent from the reserved set the dashboard adapter refuses.
  test("equals core's QsFormulaTable.KATEX_WIDGET_URL_PLACEHOLDER and reserves no logo placeholder", () => {
    expect(CdkConstants.KATEX_WIDGET_URL_PLACEHOLDER).toBe(
      QsFormulaTable.KATEX_WIDGET_URL_PLACEHOLDER,
    );
    const reserved = [
      CdkConstants.KATEX_WIDGET_URL_PLACEHOLDER,
      CdkConstants.LINEAGE_VIEWER_URL_PLACEHOLDER,
      CdkConstants.FORMULAS_BASE_URL_PLACEHOLDER,
      CdkConstants.DASHBOARD_SELF_URL_PLACEHOLDER,
    ];
    expect(OverviewSheet.LOGO_URL_PLACEHOLDER).toBe('${logo_html_url}');
    expect(reserved).not.toContain(OverviewSheet.LOGO_URL_PLACEHOLDER);
  });
});
