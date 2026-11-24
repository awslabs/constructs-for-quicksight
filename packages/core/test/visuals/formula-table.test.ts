// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QsVisual } from '../../src/visuals/base';
import { QsFormulaTable } from '../../src/visuals/formula';

test('its stable key is the formula name passed to FormulaFile.fileName, so two formula tables on one sheet keep distinct ids and a formula edit moves no visual', () => {
  const a = new QsFormulaTable({
    jsonFilename: 'sales-0123456789ab.json',
    formulaName: 'Sales',
    datasetId: 'DS',
  });
  const b = new QsFormulaTable({
    jsonFilename: 'orders-0123456789ab.json',
    formulaName: 'Orders',
    datasetId: 'DS',
  });
  expect(a.stableKey).toBe('Sales'); // readable before placement; the name, never the hashed file name; not the empty key a bare QsCustomContent has
  a.placeOn('sheet-1');
  b.placeOn('sheet-1'); // both ordinal 0: different keys, so no collision
  expect(a.visualId).toBe(QsVisual.deriveIdForKey('sheet-1', 'Sales', 0));
  expect(b.visualId).toBe(QsVisual.deriveIdForKey('sheet-1', 'Orders', 0));
  expect(a.visualId).not.toBe(b.visualId);
  // the same formula after an edit: a new hash, the same name
  const edited = new QsFormulaTable({
    jsonFilename: 'sales-ba9876543210.json',
    formulaName: 'Sales',
    datasetId: 'DS',
  });
  edited.placeOn('sheet-1');
  expect(edited.visualId).toBe(a.visualId); // so a single-visual embed of the formula table survives the edit
  expect(
    () =>
      new QsFormulaTable({
        jsonFilename: 'sales-0123456789ab.json',
        formulaName: 'Orders',
        datasetId: 'DS',
      }),
  ).toThrow(
    /jsonFilename 'sales-0123456789ab.json' was not made from formulaName 'Orders' \(slug 'orders'\)/,
  );
  // the whole slug part must equal the name's slug; a prefix match ('sales' before 'sales-dash') is not enough
  expect(
    () =>
      new QsFormulaTable({
        jsonFilename: 'sales-dash-0123456789ab.json',
        formulaName: 'Sales',
        datasetId: 'DS',
      }),
  ).toThrow(
    /jsonFilename 'sales-dash-0123456789ab.json' was not made from formulaName 'Sales' \(slug 'sales'\)/,
  );
});

test('builds the widget URL with the encoded file name and the optional theme parameters', () => {
  const v = new QsFormulaTable({
    jsonFilename: 'sales-0123456789ab.json',
    formulaName: 'Sales',
    datasetId: 'DS',
    bg: '#1F1F1F',
    accentFg: '#FFF FFF',
    size: '14px',
    visualId: 'f1',
  });
  expect(QsFormulaTable.KATEX_WIDGET_URL_PLACEHOLDER).toBe('${katex_widget_url}');
  expect(v.url).toBe(
    `${QsFormulaTable.KATEX_WIDGET_URL_PLACEHOLDER}?table=../formulas/sales-0123456789ab.json&bg=%231F1F1F&accent_fg=%23FFF%20FFF&size=14px`,
  );
  expect(
    v.toVisual({ sheetId: 's', containerWidthPx: 1920 }).customContentVisual!.chartConfiguration!
      .contentUrl,
  ).toBe(v.url);
});

test('refuses an empty formula name by name, so a formula table never shares the empty key of the content visuals', () => {
  expect(
    () =>
      new QsFormulaTable({ jsonFilename: 'x-0123456789ab.json', formulaName: '', datasetId: 'DS' }),
  ).toThrow(/formulaName must not be empty/);
  expect(
    () =>
      new QsFormulaTable({
        jsonFilename: 'x-0123456789ab.json',
        formulaName: '   ',
        datasetId: 'DS',
      }),
  ).toThrow(/formulaName must not be empty/);
});

test('refuses a file name outside the FormulaFile.PATTERN shape the widget fetches', () => {
  expect(
    () => new QsFormulaTable({ jsonFilename: '../etc/passwd', formulaName: 'x', datasetId: 'DS' }),
  ).toThrow(/<slug>-<12 hex>.json/);
});
