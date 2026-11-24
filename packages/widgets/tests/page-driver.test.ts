// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { FORMULAS_PREFIX } from '../src';
import {
  REFUSAL_TOKEN,
  pageFetchedOnly,
  refusalPayload,
  runPage,
  stagedWidgetScript,
  tableSearch,
  widgetScript,
} from './harness';
import { recordArm } from './katex-gate';

const VALID = `${FORMULAS_PREFIX}${REFUSAL_TOKEN}-0123456789ab.json`;
const REFUSAL_MESSAGE = 'This page only displays formula files published with the dashboards.';

/** A string of the named code points, so this file stays ASCII. */
const cp = (...points: number[]) => String.fromCodePoint(...points);

describe('tableSearch builds the query the page reads', () => {
  test('one table key per value, each value encoded once', () => {
    expect(tableSearch('a&b=c#d+e')).toBe('?table=a%26b%3Dc%23d%2Be');
    expect(tableSearch('x', 'y z')).toBe('?table=x&table=y%20z');
  });

  test('URLSearchParams decodes every awkward value back to exactly what was given', () => {
    const values = [
      VALID,
      `${VALID}\n`,
      ` ${VALID} `,
      "!'()*~",
      '%2e%2e/formulas/a.json',
      '%252e',
      'a+b',
      '?x=1&y=2#frag',
      `${cp(0xff0e, 0xff0e)}/formulas/a.json`,
      `zqto${cp(0x212a)}en`,
      '',
    ];
    const params = new URLSearchParams(tableSearch(...values));
    expect(params.getAll('table')).toEqual(values);
  });

  test('with no values the query is a bare question mark', () => {
    expect(tableSearch()).toBe('?');
  });
});

describe('the helpers that read a result', () => {
  const withCalls = (calls: string[]) => ({ fetch_calls: calls }) as never;
  const OTHER = '../formulas/other-0123456789ab.json';

  test('pageFetchedOnly is true for exactly one fetch of exactly that value', () => {
    expect(pageFetchedOnly(withCalls([VALID]), VALID)).toBe(true);
  });

  test('pageFetchedOnly is false for no fetch, another value, or a fetch of more than that value', () => {
    expect(pageFetchedOnly(withCalls([]), VALID)).toBe(false);
    expect(pageFetchedOnly(withCalls([OTHER]), VALID)).toBe(false);
    expect(pageFetchedOnly(withCalls([VALID, VALID]), VALID)).toBe(false);
    expect(pageFetchedOnly(withCalls([VALID, OTHER]), VALID)).toBe(false);
  });

  test('the refusal payload shows its token in a rendered table, so a page that fetched it would show it', async () => {
    const result = await runPage({
      search: tableSearch(VALID),
      fetch: { [VALID]: refusalPayload() },
    });
    expect(pageFetchedOnly(result, VALID)).toBe(true);
    expect(result.document_text).toContain(REFUSAL_TOKEN);
  });
});

describe('the staged page, which is what a browser is served', () => {
  const script = stagedWidgetScript();

  test('has the same inline script as the source page with the formula pattern injected', () => {
    expect(script).toBe(widgetScript());
    expect(script).not.toContain('__CFQ_FORMULA_PATTERN__');
  });

  test('fetches a value in the shape, unchanged, and nothing else', async () => {
    const result = await runPage({
      script,
      search: tableSearch(VALID),
      fetch: { [VALID]: refusalPayload() },
    });
    expect(pageFetchedOnly(result, VALID)).toBe(true);
    expect(result.tables).toBe(1);
    expect(result.error_boxes).toEqual([]);
  });

  const refused: Record<string, string> = {
    'data url': `data:application/json,{"columns":["${REFUSAL_TOKEN}"]}`,
    'protocol-relative': `//other.example/formulas/${REFUSAL_TOKEN}-0123456789ab.json`,
    'trailing newline': `${VALID}\n`,
    'uppercase hash': `../formulas/${REFUSAL_TOKEN}-0123456789AB.json`,
    'percent-encoded dots': `%2e%2e/formulas/${REFUSAL_TOKEN}-0123456789ab.json`,
    backslashes: `..\\formulas\\${REFUSAL_TOKEN}-0123456789ab.json`,
    'kelvin sign in the name': `../formulas/zqto${cp(0x212a)}en-0123456789ab.json`,
  };
  for (const [id, value] of Object.entries(refused)) {
    test(`refuses ${id} with the one fixed message, no fetch and no rendering`, async () => {
      const result = await runPage({
        script,
        search: tableSearch(value),
        fetch: { [value]: refusalPayload() },
      });
      expect(result.fetch_calls).toEqual([]);
      expect(result.error_boxes).toEqual([['Failed to load formula table', REFUSAL_MESSAGE]]);
      expect(result.tables).toBe(0);
      expect(result.document_text).not.toContain(REFUSAL_TOKEN);
    });
  }

  test('the vm arm records that it ran, so a required run cannot pass with it skipped', () => {
    recordArm('vm-render');
  });
});
