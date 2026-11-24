// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { FormulaJson } from '../src';
import { runPage, runScript, tableSearch } from './harness';

const PATH = '../formulas/metrics-0123456789ab.json';

const table = FormulaJson.table({
  title: 'Metrics',
  columns: ['Name', 'Formula'],
  katexColumns: [1],
  rows: [
    ['Net', '\\frac{a}{b}'],
    ['Rate', '\\chipref{Units_Sold}'],
  ],
});

describe('an exception a renderer throws is recorded by constructor name before the page catches it', () => {
  const caught = (renderer: string, error: string) => `
    function ${renderer}() { throw new ${error}; }
    document.addEventListener("DOMContentLoaded", function () {
      try { ${renderer}(); } catch (e) { document.getElementById("table-root").textContent = "caught"; }
    });`;

  test('renderTree: the name and message are kept, the page still handles it, and nothing is uncaught', async () => {
    const result = await runScript({
      script: caught('renderTree', 'RangeError("tree broke")'),
      search: '',
    });
    expect(result.renderer_calls).toEqual(['renderTree']);
    expect(result.tree_exceptions).toEqual([{ name: 'RangeError', message: 'tree broke' }]);
    expect(result.uncaught).toBeNull();
    expect(result.document_text).toContain('caught');
  });

  test('a custom error class is recorded under its own name', async () => {
    const script = `
      class TreeShapeError extends Error {}
      function renderTree() { throw new TreeShapeError("bad shape"); }
      document.addEventListener("DOMContentLoaded", function () { try { renderTree(); } catch (e) {} });`;
    const result = await runScript({ script, search: '' });
    expect(result.tree_exceptions).toEqual([{ name: 'TreeShapeError', message: 'bad shape' }]);
  });

  test('control: another renderer that throws is called and recorded as called, but is not a tree exception', async () => {
    const result = await runScript({
      script: caught('buildTable', 'TypeError("not a tree")'),
      search: '',
    });
    expect(result.renderer_calls).toEqual(['buildTable']);
    expect(result.tree_exceptions).toEqual([]);
  });

  test('control: a renderTree that returns records the call and no exception', async () => {
    const script = `
      function renderTree() { return 1; }
      document.addEventListener("DOMContentLoaded", function () { renderTree(); });`;
    const result = await runScript({ script, search: '' });
    expect(result.renderer_calls).toEqual(['renderTree']);
    expect(result.tree_exceptions).toEqual([]);
  });

  test('the page itself, on a table route, records no tree exception', async () => {
    const result = await runPage({ search: tableSearch(PATH), fetch: { [PATH]: table } });
    expect(result.tree_exceptions).toEqual([]);
  });
});

describe('the color the page sets on each rendered formula', () => {
  test('is the foreground the query gave, once per formula, in document order', async () => {
    const result = await runPage({
      search: `${tableSearch(PATH)}&fg=%23abcdef`,
      fetch: { [PATH]: table },
    });
    expect(result.katex_calls).toHaveLength(2);
    expect(result.katex_colors).toEqual(['#abcdef', '#abcdef']);
    expect(result.document_katex_spans).toBe(2);
  });

  test('is the empty string when no foreground was given, not a missing color', async () => {
    const result = await runPage({ search: tableSearch(PATH), fetch: { [PATH]: table } });
    expect(result.katex_colors).toEqual(['', '']);
  });

  test('is null for a formula the page never colored', async () => {
    const script = `
      document.addEventListener("DOMContentLoaded", function () {
        katex.render("x", document.getElementById("table-root"), {});
      });`;
    const result = await runScript({ script, search: '' });
    expect(result.katex_colors).toEqual([null]);
    expect(result.document_katex_spans).toBe(1);
  });

  test('a page that renders nothing leaves both empty', async () => {
    const result = await runPage({ search: '' });
    expect(result.katex_colors).toEqual([]);
    expect(result.document_katex_spans).toBe(0);
  });
});
