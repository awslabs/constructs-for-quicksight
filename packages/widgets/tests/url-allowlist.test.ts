// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import { FormulaFile } from '@cfq/core/formula';
import {
  FORMULAS_PREFIX,
  FORMULA_FILE_RE,
  FORMULA_PATTERN_MARKER,
  FormulaJson,
  WIDGET_PAGE,
  injectFormulaPattern,
  theInlineScript,
} from '../src';
import { runPage, tableSearch } from './harness';

/** The page's gate: the exact prefix, then FORMULA_FILE_RE over the remainder. */
const gate = (value: string) =>
  value.startsWith(FORMULAS_PREFIX) && FORMULA_FILE_RE.test(value.slice(FORMULAS_PREFIX.length));

/** Appears nowhere in the page or in any real formula file. */
const REFUSAL_TOKEN = 'zqtoken';
const VALID = `${FORMULAS_PREFIX}${REFUSAL_TOKEN}-0123456789ab.json`;
const REFUSAL_MESSAGE = 'This page only displays formula files published with the dashboards.';

/** A string of the named code points, so this file stays ASCII. */
const cp = (...points: number[]) => String.fromCodePoint(...points);

/** Values outside ../formulas/<slug>-<12 hex>.json, as the page reads them (decoded once). */
const TABLE_REFUSALS: Record<string, string> = {
  // Somewhere other than the deployed formula files.
  'data-url': `data:application/json,{"columns":["${REFUSAL_TOKEN}"],"katex_columns":[0],"rows":[["\\\\textsf{${REFUSAL_TOKEN}}"]]}`,
  'other-origin': `https://other.example/formulas/${REFUSAL_TOKEN}-0123456789ab.json`,
  'other-origin-holding-a-valid-path': `https://other.example/../formulas/${REFUSAL_TOKEN}-0123456789ab.json`,
  'protocol-relative': `//other.example/formulas/${REFUSAL_TOKEN}-0123456789ab.json`,
  'protocol-relative-holding-a-valid-path': `//other.example/../formulas/${REFUSAL_TOKEN}-0123456789ab.json`,
  'root-absolute': `/formulas/${REFUSAL_TOKEN}-0123456789ab.json`,
  'root-absolute-holding-a-valid-path': `/static/../formulas/${REFUSAL_TOKEN}-0123456789ab.json`,
  'extra-dot-dot': `../../formulas/${REFUSAL_TOKEN}-0123456789ab.json`,
  'leaves-formulas': `../formulas/../static/${REFUSAL_TOKEN}-0123456789ab.json`,
  'leaves-formulas-after-a-valid-name': `${VALID}/../../static/${REFUSAL_TOKEN}.json`,
  // A valid value with something after it.
  'query-after-json': `${VALID}?${REFUSAL_TOKEN}=1`,
  'fragment-after-json': `${VALID}#${REFUSAL_TOKEN}`,
  'trailing-newline': `${VALID}\n`,
  'line-before-a-valid-value': `${REFUSAL_TOKEN}\n${VALID}`,
  'leading-space': ` ${VALID}`,
  'trailing-space': `${VALID} `,
  // Case.
  'uppercase-name': `../formulas/${REFUSAL_TOKEN.toUpperCase()}-0123456789ab.json`,
  'uppercase-hash': `../formulas/${REFUSAL_TOKEN}-0123456789AB.json`,
  'uppercase-directory': `../FORMULAS/${REFUSAL_TOKEN}-0123456789ab.json`,
  'uppercase-extension': `../formulas/${REFUSAL_TOKEN}-0123456789ab.JSON`,
  // Percent-encoding left in the value after the one decoding URLSearchParams does.
  'percent-encoded-dots': `%2e%2e/formulas/${REFUSAL_TOKEN}-0123456789ab.json`,
  'percent-encoded-slashes': `..%2fformulas%2f${REFUSAL_TOKEN}-0123456789ab.json`,
  'double-encoded-dots': `%252e%252e/formulas/${REFUSAL_TOKEN}-0123456789ab.json`,
  'percent-encoded-name-letter': '../formulas/%7aqtoken-0123456789ab.json',
  // Backslash separators, which a URL parser treats as "/" for https.
  backslashes: `..\\formulas\\${REFUSAL_TOKEN}-0123456789ab.json`,
  'backslash-then-slash': `..\\formulas/${REFUSAL_TOKEN}-0123456789ab.json`,
  'slash-then-backslash': `../formulas\\${REFUSAL_TOKEN}-0123456789ab.json`,
  // Lookalikes: full-width and division punctuation, Cyrillic letters, a full-width digit, and
  // two letters (KELVIN SIGN, LATIN SMALL LETTER LONG S) that match k and s under /iu.
  // Each is built from the named code point(s).
  // U+FF0E FULLWIDTH FULL STOP, twice.
  'fullwidth-full-stops': `${cp(0xff0e, 0xff0e)}/formulas/${REFUSAL_TOKEN}-0123456789ab.json`,
  // U+FF0E FULLWIDTH FULL STOP in place of the dot before json.
  'fullwidth-full-stop-before-json': `../formulas/${REFUSAL_TOKEN}-0123456789ab${cp(0xff0e)}json`,
  // U+2215 DIVISION SLASH, twice.
  'division-slashes': `..${cp(0x2215)}formulas${cp(0x2215)}${REFUSAL_TOKEN}-0123456789ab.json`,
  // U+FF0F FULLWIDTH SOLIDUS after the dots.
  'fullwidth-solidus': `..${cp(0xff0f)}formulas/${REFUSAL_TOKEN}-0123456789ab.json`,
  // U+043E CYRILLIC SMALL LETTER O in the directory name.
  'cyrillic-o-in-directory': `../f${cp(0x043e)}rmulas/${REFUSAL_TOKEN}-0123456789ab.json`,
  // U+0435 CYRILLIC SMALL LETTER IE in the file name.
  'cyrillic-e-in-name': `../formulas/zqtok${cp(0x0435)}n-0123456789ab.json`,
  // U+0430 CYRILLIC SMALL LETTER A in the hash.
  'cyrillic-a-in-hash': `../formulas/${REFUSAL_TOKEN}-0123456789${cp(0x0430)}b.json`,
  // U+FF10 FULLWIDTH DIGIT ZERO opening the hash.
  'fullwidth-digit-in-hash': `../formulas/${REFUSAL_TOKEN}-${cp(0xff10)}123456789ab.json`,
  // U+212A KELVIN SIGN in the file name.
  'kelvin-sign-in-name': `../formulas/zqto${cp(0x212a)}en-0123456789ab.json`,
  // U+017F LATIN SMALL LETTER LONG S ending the file name.
  'long-s-in-name': `../formulas/${REFUSAL_TOKEN}${cp(0x017f)}-0123456789ab.json`,
  // Not the shape at all.
  'no-hash': `../formulas/${REFUSAL_TOKEN}.json`,
  'short-hash': `../formulas/${REFUSAL_TOKEN}-0123456789a.json`,
  'empty-name': '../formulas/-0123456789ab.json',
  'dot-in-name': '../formulas/zq.token-0123456789ab.json',
  // An underscore is outside the pinned FormulaFile.PATTERN's classes.
  'underscore-in-name': `../formulas/${REFUSAL_TOKEN}_x-0123456789ab.json`,
  // The must-not-match case: with the pattern's one backslash lost, "\." would read as "." and this would match.
  'missing-dot-before-json': '../formulas/a-0123456789abXjson',
  empty: '',
  'whitespace-only': '   ',
};

/** Values in the shape, for the agreement checks. */
const TABLE_ACCEPTANCES = [
  '../formulas/metrics-0123456789ab.json',
  '../formulas/a-ffffffffffff.json',
  '../formulas/vendor-analytics-0a1b2c3d4e5f.json',
  '../formulas/a-b-c-0000000000ab.json',
  '../formulas/0-123456789abc.json',
];

/** What a test serves at a refused value: a table that would show the token if it were rendered. */
const refusalPayload = () =>
  FormulaJson.table({
    title: REFUSAL_TOKEN,
    columns: [REFUSAL_TOKEN],
    katexColumns: [0],
    rows: [[`\\textsf{${REFUSAL_TOKEN}}`]],
  });

describe("the page's allowlist after injection", () => {
  const script = theInlineScript(injectFormulaPattern(fs.readFileSync(WIDGET_PAGE, 'utf8')));

  test('is FORMULA_FILE_RE, with no flags: the marker is gone and the JSON literal of FormulaFile.PATTERN is in its place', () => {
    expect(script).not.toContain(FORMULA_PATTERN_MARKER);
    expect(script).toContain(
      `const FORMULA_RE = new RegExp(${JSON.stringify(FormulaFile.PATTERN)});`,
    );
    expect(FORMULA_FILE_RE.source).toBe(FormulaFile.PATTERN);
    expect(FORMULA_FILE_RE.flags).toBe('');
  });

  test('the gate (prefix plus FORMULA_FILE_RE) accepts every acceptance and no refusal', () => {
    for (const value of TABLE_ACCEPTANCES) expect(gate(value)).toBe(true);
    for (const [id, value] of Object.entries(TABLE_REFUSALS)) {
      expect([id, gate(value)]).toEqual([id, false]);
    }
  });
});

describe('the page refuses every value outside the shape', () => {
  for (const [id, value] of Object.entries(TABLE_REFUSALS)) {
    test(id, async () => {
      const result = await runPage({
        search: tableSearch(value),
        fetch: { [value]: refusalPayload() },
      });
      expect(result.fetch_calls).toEqual([]);
      expect(result.error_boxes).toEqual([['Failed to load formula table', REFUSAL_MESSAGE]]);
      expect(result.tables).toBe(0);
      expect(result.body_class).toBe('');
      expect(result.document_text).not.toContain(REFUSAL_TOKEN);
    });
  }

  test('control: the same page fetches and renders the token at a valid value', async () => {
    const result = await runPage({
      search: tableSearch(VALID),
      fetch: { [VALID]: refusalPayload() },
    });
    expect(result.fetch_calls).toEqual([VALID]);
    expect(result.tables).toBe(1);
    expect(result.document_text).toContain(REFUSAL_TOKEN);
  });
});

describe('the page fetches every value in the shape, unchanged, and nothing else', () => {
  for (const value of TABLE_ACCEPTANCES) {
    test(value, async () => {
      const result = await runPage({
        search: tableSearch(value),
        fetch: { [value]: FormulaJson.table({ columns: ['x'], rows: [] }) },
      });
      expect(result.fetch_calls).toEqual([value]);
      expect(result.error_boxes).toEqual([]);
    });
  }

  test('only the first table value is read when several are given', async () => {
    const other = TABLE_ACCEPTANCES[1];
    const result = await runPage({
      search: tableSearch(VALID, other),
      fetch: { [VALID]: refusalPayload(), [other]: refusalPayload() },
    });
    expect(result.fetch_calls).toEqual([VALID]);
  });
});

describe('the emitter and the page agree', () => {
  test('every file name the emitter writes is a value the page fetches', async () => {
    const body = FormulaJson.table({ columns: ['x'], rows: [] });
    for (const name of ['Sales Metrics', 'A&B', 'Weird/Name\\here', 'x'.repeat(80)]) {
      const value = FormulaJson.tablePath(FormulaJson.fileName(name, body));
      const result = await runPage({ search: tableSearch(value), fetch: { [value]: body } });
      expect(result.fetch_calls).toEqual([value]);
    }
  });
});
