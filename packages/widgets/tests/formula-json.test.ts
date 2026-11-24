// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { FormulaFile } from '@cfq/core';
import { FORMULAS_PREFIX, FORMULA_FILE_RE, FormulaJson, contentHash12 } from '../src';

describe("the re-exports reach core's FormulaFile, the one implementation", () => {
  test('FORMULA_FILE_RE is built from FormulaFile.PATTERN with no flags', () => {
    expect(FORMULA_FILE_RE.source).toBe(FormulaFile.PATTERN);
    expect(FORMULA_FILE_RE.flags).toBe('');
  });

  test('slug, serialize and fileName return what FormulaFile returns', () => {
    const body = { columns: ['Name'], rows: [['x']] };
    expect(FormulaJson.slug('Sales Metrics')).toBe(FormulaFile.slug('Sales Metrics'));
    expect(FormulaJson.serialize(body)).toBe(FormulaFile.serialize(body));
    expect(FormulaJson.fileName('Sales Metrics', body)).toBe(
      FormulaFile.fileName('Sales Metrics', body),
    );
  });
});

describe("FormulaJson.slug (core's FormulaFile.slug, pinned here because the allowlist depends on it)", () => {
  test.each([
    ['Sales Metrics', 'sales-metrics'],
    ['Supply & Demand', 'supply-and-demand'],
    ['vendor_analytics', 'vendor-analytics'],
    ['  Mixed.Case/Name  ', 'mixed-case-name'],
    ['café déjà', 'caf-d-j'],
    ['a'.repeat(60), 'a'.repeat(40)],
    ['x'.repeat(39) + ' y', 'x'.repeat(39)],
  ])('%j becomes %j', (name, slug) => {
    expect(FormulaJson.slug(name)).toBe(slug);
  });

  test('a name with nothing to keep slugs to x, never to an empty string', () => {
    expect(FormulaJson.slug('***')).toBe('x');
    expect(FormulaJson.slug('売上')).toBe('x');
  });

  test('is idempotent over mixed case, spaces, punctuation, non-ASCII and an already-slugged name', () => {
    for (const name of [
      'Sales Metrics',
      'Supply & Demand',
      '  Mixed.Case/Name  ',
      'café déjà',
      '売上',
      'sales-metrics',
      'x',
    ]) {
      expect(FormulaJson.slug(FormulaJson.slug(name))).toBe(FormulaJson.slug(name));
    }
  });
});

describe("FormulaJson.fileName (core's FormulaFile.fileName)", () => {
  const body = { columns: ['Name'], rows: [['x']] };

  test('is <slug>-<first 12 hex of sha256 of the serialized body>.json', () => {
    const expected = `sales-metrics-${contentHash12(FormulaJson.serialize(body))}.json`;
    expect(FormulaJson.fileName('Sales Metrics', body)).toBe(expected);
    expect(FormulaJson.fileName('Sales Metrics', body)).toMatch(/^[a-z0-9-]+-[0-9a-f]{12}\.json$/);
  });

  test('a name with no ASCII alphanumeric gets the x fallback and still matches the pattern', () => {
    expect(FormulaJson.fileName('売上', body)).toMatch(/^x-[0-9a-f]{12}\.json$/);
    expect(FormulaJson.fileName('売上', body)).toBe(
      `x-${contentHash12(FormulaJson.serialize(body))}.json`,
    );
    expect(FORMULA_FILE_RE.test(FormulaJson.fileName('売上', body))).toBe(true);
  });

  test('fileName(x, b) equals fileName(slug(x), b), because slug is idempotent', () => {
    expect(FormulaJson.fileName('Sales Metrics', body)).toBe(
      FormulaJson.fileName(FormulaJson.slug('Sales Metrics'), body),
    );
  });

  test('the hash follows the content, so an edited file gets a new name', () => {
    expect(FormulaJson.fileName('m', body)).not.toBe(
      FormulaJson.fileName('m', { ...body, title: 't' }),
    );
  });

  test('serialize is compact JSON in insertion order; the hash is over exactly these bytes', () => {
    expect(FormulaJson.serialize({ t: 'é' })).toBe('{"t":"\\u00e9"}');
  });

  test("for any name the widget's allowlist accepts the file", () => {
    const names = [
      'Sales Metrics',
      'A&B',
      'Über Dash',
      'x/y\\z',
      '9 lives',
      '_under_',
      'tab\tname',
      '売上',
      'a'.repeat(100),
    ];
    for (const name of names) {
      expect(FORMULA_FILE_RE.test(FormulaJson.fileName(name, body))).toBe(true);
    }
  });
});

describe('FormulaJson.tablePath and contentUrl', () => {
  // Twelve lowercase hex digits, the shape of a content hash.
  const hash = '012345' + '6789ab';
  const file = `metrics-${hash}.json`;

  test('tablePath is ../formulas/<file>, where <file> is what the regex accepts', () => {
    expect(FormulaJson.tablePath(file)).toBe(`../formulas/metrics-${hash}.json`);
    expect(FORMULA_FILE_RE.test(file)).toBe(true);
    expect(FormulaJson.tablePath(file).startsWith(FORMULAS_PREFIX)).toBe(true);
  });

  test('a file name the widget would refuse is refused here, before it reaches a dashboard', () => {
    expect(() => FormulaJson.tablePath(`Metrics-${hash}.json`)).toThrow(
      /does not match the widget's allowlist/,
    );
    expect(() => FormulaJson.tablePath(`metrics-${hash.slice(0, 11)}.json`)).toThrow(/allowlist/);
    expect(() => FormulaJson.tablePath(`../metrics-${hash}.json`)).toThrow(/allowlist/);
    expect(() => FormulaJson.tablePath(`vendor_analytics-${hash}.json`)).toThrow(/allowlist/);
    expect(() => FormulaJson.tablePath(`a-${hash}Xjson`)).toThrow(/allowlist/);
  });

  test('contentUrl is the base, ?table= and the path, with the file name percent-encoded once', () => {
    expect(FormulaJson.contentUrl('${katex_widget_url}', file)).toBe(
      `\${katex_widget_url}?table=../formulas/metrics-${hash}.json`,
    );
    expect(FormulaJson.contentUrl(`https://static.example.test/katex-${hash}.html`, file)).toBe(
      `https://static.example.test/katex-${hash}.html?table=../formulas/metrics-${hash}.json`,
    );
  });

  test("theme colors are appended in the widget's parameter order and must be hex colors or transparent", () => {
    expect(
      FormulaJson.contentUrl('${katex_widget_url}', file, {
        bg: '#FFFFFF',
        fg: '#232F3E',
        accent: '#146EB4',
        accentFg: '#fff',
        size: '1.1em',
      }),
    ).toBe(
      `\${katex_widget_url}?table=../formulas/metrics-${hash}.json&bg=%23FFFFFF&fg=%23232F3E&accent=%23146EB4&accent_fg=%23fff&size=1.1em`,
    );
    expect(FormulaJson.contentUrl('${katex_widget_url}', file, { bg: 'transparent' })).toContain(
      '&bg=transparent',
    );
    expect(() =>
      FormulaJson.contentUrl('${katex_widget_url}', file, { fg: 'blue; color: gray' }),
    ).toThrow(/theme fg .* is not a hex color/);
    expect(() => FormulaJson.contentUrl('${katex_widget_url}', file, { bg: '#12345' })).toThrow(
      /theme bg .* is not a hex color/,
    );
    expect(() => FormulaJson.contentUrl('${katex_widget_url}', file, { size: '12px; x' })).toThrow(
      /theme size/,
    );
  });

  test('a base that already carries a query or a fragment is refused', () => {
    expect(() => FormulaJson.contentUrl('${katex_widget_url}?x=1', file)).toThrow(
      /base .* already carries/,
    );
    expect(() => FormulaJson.contentUrl('https://h.example/a.html#f', file)).toThrow(
      /already carries/,
    );
  });
});

describe('FormulaJson.table', () => {
  test('writes the keys buildTable reads', () => {
    expect(
      FormulaJson.table({
        title: 'Metrics',
        columns: ['Name', 'Formula'],
        katexColumns: [1],
        rows: [['Net', '\\frac{a}{b}']],
      }),
    ).toEqual({
      title: 'Metrics',
      columns: ['Name', 'Formula'],
      katex_columns: [1],
      rows: [['Net', '\\frac{a}{b}']],
    });
    expect(FormulaJson.table({ columns: ['A'], rows: [] })).toEqual({ columns: ['A'], rows: [] });
  });

  test('a row longer than the header is refused, because the widget would drop the extra cells silently', () => {
    expect(() => FormulaJson.table({ columns: ['A'], rows: [['x', 'y']] })).toThrow(
      /row 0 has 2 cells for 1 columns/,
    );
  });

  test('a katex column index outside the header is refused', () => {
    expect(() => FormulaJson.table({ columns: ['A'], katexColumns: [1], rows: [] })).toThrow(
      /katexColumns\[0\] = 1 is outside 0\.\.0/,
    );
  });
});
