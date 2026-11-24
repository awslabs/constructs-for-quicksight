// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  FormulaJson,
  WIDGET_PAGE,
  cspHash,
  cspMeta,
  injectFormulaPattern,
  inlineScripts,
  inlineStyles,
  parsePolicy,
  rehashInlineScriptPolicy,
  sha256Hex,
  stage,
  theInlineScript,
} from '../src';
import { graph } from './fixtures/graph';
import { runPage, tableSearch } from './harness';

const PATH = '../formulas/metrics-0123456789ab.json';
const page = () => fs.readFileSync(WIDGET_PAGE, 'utf8');

describe('theme values from the page URL', () => {
  test('a url() value sets no property, whichever of the five names carries it', async () => {
    for (const name of ['bg', 'fg', 'accent', 'accent_fg', 'size']) {
      const result = await runPage({
        search: `?${name}=${encodeURIComponent('url(javascript:alert(1))')}`,
      });
      expect(result.root_vars).toEqual({});
    }
  });

  test('a value of 65 characters sets nothing, and the longest value the color grammar admits sets the property', async () => {
    const long = '#' + 'a'.repeat(64);
    const longest = 'rgba(' + '1,'.repeat(20) + ')';
    expect(long).toHaveLength(65);
    expect(longest).toHaveLength(46);
    const refused = await runPage({ search: `?bg=${encodeURIComponent(long)}` });
    expect(refused.root_vars).toEqual({});
    const admitted = await runPage({ search: `?bg=${encodeURIComponent(longest)}` });
    expect(admitted.root_vars).toEqual({ '--bg': longest });
  });

  test('a valid color or size sets its property, each under its own name', async () => {
    const result = await runPage({
      search:
        '?bg=%23112233&fg=navy&accent=rgb(1%2C2%2C3)&accent_fg=hsla(10%2C20%25%2C30%25%2C0.5)&size=1.5em',
    });
    expect(result.root_vars).toEqual({
      '--bg': '#112233',
      '--fg': 'navy',
      '--accent': 'rgb(1,2,3)',
      '--accent-fg': 'hsla(10,20%,30%,0.5)',
      '--size': '1.5em',
    });
  });

  test('a color grammar miss and a size grammar miss are refused', async () => {
    const misses: [string, string][] = [
      ['bg', 'blue;background:url(x)'],
      ['bg', 'var(--fg)'],
      ['bg', '#12'],
      ['fg', 'ab'],
      ['size', '100vw'],
      ['size', '1234px'],
      ['size', 'calc(1px+1px)'],
      ['size', '12'],
    ];
    for (const [name, value] of misses) {
      const result = await runPage({ search: `?${name}=${encodeURIComponent(value)}` });
      expect([name, value, result.root_vars]).toEqual([name, value, {}]);
    }
  });

  test('a color is not a size and a size is not a color', async () => {
    const result = await runPage({ search: '?size=%23112233&bg=1.5em' });
    expect(result.root_vars).toEqual({});
  });
});

describe('trust is off on every katex.render call', () => {
  const expectTrustOff = (calls: string[], options: unknown[]) => {
    expect(calls.length).toBeGreaterThan(0);
    expect(options).toHaveLength(calls.length);
    for (const option of options) {
      expect(option).toEqual({ displayMode: false, throwOnError: false, trust: false });
    }
  };

  test('table mode', async () => {
    const table = FormulaJson.table({
      title: 'Metrics',
      columns: ['Name', 'Formula'],
      katexColumns: [1],
      rows: [['Link', '\\href{https://example.com}{x}']],
    });
    const result = await runPage({ search: tableSearch(PATH), fetch: { [PATH]: table } });
    expectTrustOff(result.katex_calls, result.katex_options);
  });

  test('tree mode', async () => {
    const tree = FormulaJson.fromSheet(graph, 'sales', 'Sales dictionary');
    const result = await runPage({ search: tableSearch(PATH), fetch: { [PATH]: tree } });
    expectTrustOff(result.katex_calls, result.katex_options);
  });

  test('pipeline mode', async () => {
    const pipeline = FormulaJson.pipeline(graph, 'sales');
    const result = await runPage({
      search: tableSearch(PATH),
      fetch: { [PATH]: pipeline },
      d3: 'recording',
    });
    expectTrustOff(result.katex_calls, result.katex_options);
  });

  test('the page holds three katex.render calls and each one names trust: false', () => {
    const script = theInlineScript(page());
    const calls = script.match(/katex\.render\([^\n]*\)/g) ?? [];
    expect(calls).toHaveLength(3);
    for (const call of calls) expect(call).toContain('trust: false');
  });
});

type Katex = { renderToString(tex: string, options?: { [key: string]: unknown }): string };

function loadKatex(): Katex | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('katex') as Katex;
  } catch {
    return null;
  }
}

const katex = loadKatex();
if (!katex && process.env.CFQ_REQUIRE_KATEX === '1') {
  throw new Error('CFQ_REQUIRE_KATEX=1 but node_modules/katex is absent; run yarn install');
}
const arm = katex ? describe : describe.skip;

arm('a link in a formula through the real KaTeX with the options the page passes', () => {
  const options = { displayMode: false, throwOnError: false, trust: false };

  test('an href renders as its command text in KaTeX error color and never as an anchor', () => {
    const html = katex!.renderToString('\\href{https://example.com}{x}', options);
    expect(html).toContain('<mstyle mathcolor="#cc0000"><mtext>\\href</mtext></mstyle>');
    expect(html).not.toMatch(/<a[\s>]/);
    expect(html).not.toContain('href="');
  });

  test('control: the same formula with trust on renders an anchor', () => {
    const html = katex!.renderToString('\\href{https://example.com}{x}', {
      ...options,
      trust: true,
    });
    expect(html).toContain('href="https://example.com"');
  });
});

describe('the Content-Security-Policy meta tag', () => {
  const policyOf = (html: string) => parsePolicy(cspMeta(html)!);

  test('the page carries one policy that allows only itself and its two inline blocks by hash', () => {
    const policy = policyOf(page());
    expect(Object.keys(policy).sort()).toEqual([
      'base-uri',
      'connect-src',
      'default-src',
      'font-src',
      'form-action',
      'script-src',
      'style-src',
    ]);
    expect(policy['default-src']).toEqual(["'none'"]);
    expect(policy['connect-src']).toEqual(["'self'"]);
    expect(policy['font-src']).toEqual(["'self'"]);
    expect(policy['base-uri']).toEqual(["'none'"]);
    expect(policy['form-action']).toEqual(["'none'"]);
    expect(policy['script-src']).toEqual(["'self'", cspHash(theInlineScript(page()))]);
    expect(policy['style-src']).toEqual(["'self'", cspHash(inlineStyles(page())[0])]);
    expect(inlineStyles(page())).toHaveLength(1);
  });

  test("the staged page's script hash is the hash of the script it carries, with the pattern injected", () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-widgets-csp-'));
    const staged = stage(out);
    const html = fs.readFileSync(path.join(out, 'static', staged.widget), 'utf8');
    const policy = policyOf(html);
    expect(policy['script-src']).toEqual(["'self'", cspHash(inlineScripts(html)[0])]);
    expect(policy['script-src'][1]).not.toBe(cspHash(theInlineScript(page())));
    expect(policy['style-src']).toEqual(["'self'", cspHash(inlineStyles(html)[0])]);
  });

  test('a planted edit to the script changes the staged hash and the page name together', () => {
    const base = rehashInlineScriptPolicy(injectFormulaPattern(page()));
    const planted = rehashInlineScriptPolicy(
      injectFormulaPattern(
        page().replace('var cs = getComputedStyle(root);', 'var cs = getComputedStyle(root); '),
      ),
    );
    expect(planted).not.toBe(base);
    expect(policyOf(planted)['script-src'][1]).toBe(cspHash(inlineScripts(planted)[0]));
    expect(policyOf(planted)['script-src'][1]).not.toBe(policyOf(base)['script-src'][1]);
    expect(sha256Hex(planted)).not.toBe(sha256Hex(base));
  });
});

describe('parity with the page it was pulled from', () => {
  // The sha256 of the source page at its recorded revision. Only the digest is kept here.
  const SOURCE_SHA256 = '3da27f8a681ea083cd40b888d495a3e3d1fc292aca1e44fa38b3d3a1bd4eebb0';

  const SOURCE_POLICY =
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'self' 'sha256-E9DTnI6NA8ENbX1pHdYZlfO63zS+vl3MDdwVpht0zq8='; style-src 'self' 'sha256-sifH1U9dbcWjnRwhTz4fPc4ufeL1COAhUh/FJ/YLxmk='; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'\">";
  const SOURCE_FILE_LINE =
    'var FORMULA_FILE = /^\\.\\.\\/formulas\\/[a-z0-9_-]+-[0-9a-f]{12}\\.json$/;';
  const SOURCE_CHECK_LINE = '  if (!FORMULA_FILE.test(tablePath)) {';
  const OWN_FILE_LINE = 'const FORMULA_RE = new RegExp(__CFQ_FORMULA_PATTERN__);';
  const OWN_CHECK_LINE =
    '  if (!(tablePath.indexOf("../formulas/") === 0 && FORMULA_RE.test(tablePath.slice("../formulas/".length)))) {';
  const OWN_SOURCE_LAYER_LINE =
    '  ds.forEach(function(d) { d.steps.forEach(function(s) { if (s.layer === "source") s.layer = "redshift"; }); });\n';

  const once = (text: string, needle: string): void => {
    expect([needle, text.split(needle).length - 1]).toEqual([needle, 1]);
  };

  // The linear scanner that replaced two backtracking patterns (prepareLatex on a long run of unclosed openers cost
  // O(openers x length)). Reversing these sites gives back the source page's patterns, so the digest above still pins
  // everything else on the page.
  const SCANNER_START = '/* Replaces each `opener ... }` group';
  const SCANNER_END = '  return out + tex.substring(pos);\n}\n\n';
  const OWN_CHIP_CALL = String.raw`  return replaceBraced(tex, "\\chipref{", function (name) {`;
  const SOURCE_CHIP_CALL = String.raw`  return tex.replace(/\\chipref\{((?:\\[\^~]\{\}|[^}])+)\}/g, function (_, name) {`;
  const OWN_TEXT_CALL = String.raw`  return replaceBraced(tex, "\\text{", function (inner) {`;
  const SOURCE_TEXT_CALL = String.raw`  return tex.replace(/\\text\{((?:\\[\^~]\{\}|[^}])+)\}/g, function (_, inner) {`;
  const OWN_ESC_COMMENT = String.raw`   (the {} of \^{}) is consumed with the escape: both callers scan with replaceBraced, which
   takes \^{} and \~{} as a single token, so the group does not end at the escape's closing
   brace, the text after it is escaped too, and no stray {} is left in the output. The scan is
   linear in the length of the text however many openers are unclosed (see replaceBraced). */`;
  const SOURCE_ESC_COMMENT = String.raw`   (the {} of \^{}) is consumed with the escape: both callers' patterns accept \^{} and \~{} as a
   single token (their alternation is why their capture is not a plain [^}]+), so the group does
   not end at the escape's closing brace, the text after it is escaped too, and no stray {} is
   left in the output. */`;

  test('the page equals the source page except at the documented sites', () => {
    let text = page();
    const metaLine = /<meta http-equiv="Content-Security-Policy"[^\n]*\n/.exec(text);
    expect(metaLine).not.toBeNull();
    text = text.replace(metaLine![0], () => SOURCE_POLICY + '\n');
    for (const own of [
      OWN_FILE_LINE,
      OWN_CHECK_LINE,
      OWN_SOURCE_LAYER_LINE,
      OWN_CHIP_CALL,
      OWN_TEXT_CALL,
      OWN_ESC_COMMENT,
      SCANNER_START,
    ]) {
      once(text, own);
    }
    const scannerFrom = text.indexOf(SCANNER_START);
    const scannerTo = text.indexOf(SCANNER_END, scannerFrom) + SCANNER_END.length;
    expect(scannerTo).toBeGreaterThan(scannerFrom + SCANNER_END.length);
    text = (text.slice(0, scannerFrom) + text.slice(scannerTo))
      .replace(OWN_FILE_LINE, () => SOURCE_FILE_LINE)
      .replace(OWN_CHECK_LINE, () => SOURCE_CHECK_LINE)
      .replace(OWN_SOURCE_LAYER_LINE, () => '')
      .replace(OWN_CHIP_CALL, () => SOURCE_CHIP_CALL)
      .replace(OWN_TEXT_CALL, () => SOURCE_TEXT_CALL)
      .replace(OWN_ESC_COMMENT, () => SOURCE_ESC_COMMENT);
    expect(sha256Hex(text)).toBe(SOURCE_SHA256);
  });

  test('the documented sites are the only differences: the own marker, the own allowlist test and the source layer line', () => {
    const script = theInlineScript(page());
    expect(script).not.toContain('var FORMULA_FILE');
    expect(script).not.toContain('FORMULA_FILE.test');
    once(script, '__CFQ_FORMULA_PATTERN__');
  });
});
