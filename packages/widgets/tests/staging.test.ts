// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vm from 'node:vm';
import { FormulaFile } from '@cfq/core';
import {
  FORMULA_PATTERN_MARKER,
  LINEAGE_PAGE,
  VENDOR_DIR,
  WIDGET_PAGE,
  contentHash12,
  cspHash,
  cspMeta,
  externalScripts,
  injectFormulaPattern,
  inlineScripts,
  parsePolicy,
  rehashInlineScriptPolicy,
  stage,
  theInlineScript,
} from '../src';
import { ASSETS_DIR, stageFrom } from '../src/assets';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-widgets-stage-'));

describe('stage()', () => {
  test("writes the widget with the pattern injected and the viewer byte for byte, under static/ named by the written bytes' content hash, and an empty formulas/", () => {
    const out = tmp();
    const staged = stage(out);
    const widget = Buffer.from(
      rehashInlineScriptPolicy(injectFormulaPattern(fs.readFileSync(WIDGET_PAGE, 'utf8'))),
      'utf8',
    );
    const lineage = fs.readFileSync(LINEAGE_PAGE);
    expect(staged).toEqual({
      widget: `katex-${contentHash12(widget)}.html`,
      lineage: `lineage-${contentHash12(lineage)}.html`,
    });
    expect(fs.readFileSync(path.join(out, 'static', staged.widget))).toEqual(widget);
    expect(fs.readFileSync(path.join(out, 'static', staged.lineage))).toEqual(lineage);
    expect(fs.readdirSync(path.join(out, 'formulas'))).toEqual([]);
    // The injection is the one difference between the asset and the staged widget.
    expect(fs.readFileSync(WIDGET_PAGE, 'utf8').split(FORMULA_PATTERN_MARKER)).toHaveLength(2);
    expect(widget.toString('utf8')).not.toContain(FORMULA_PATTERN_MARKER);
    expect(contentHash12(widget)).not.toBe(contentHash12(fs.readFileSync(WIDGET_PAGE)));
  });

  test("the staged widget's built allowlist regex is FormulaFile.PATTERN, read from the regex in a vm, not from the HTML text", () => {
    const out = tmp();
    const staged = stage(out);
    const html = fs.readFileSync(path.join(out, 'static', staged.widget), 'utf8');
    // A top-level const is in the context's global lexical scope, not a property of the context
    // object, so a second runInContext in the same context reads it.
    const context = vm.createContext({ document: { addEventListener() {} }, console });
    vm.runInContext(theInlineScript(html), context, { filename: staged.widget });
    const re = vm.runInContext('FORMULA_RE', context) as RegExp;
    expect(re.source).toBe(FormulaFile.PATTERN);
    expect(re.flags).toBe('');
    expect(re.test('a-0123456789ab.json')).toBe(true);
    expect(re.test('a-0123456789abXjson')).toBe(false);
    // Control: the text form would have passed with the backslash lost, which is why the regex is read.
    expect(html).toContain(`new RegExp(${JSON.stringify(FormulaFile.PATTERN)})`);
  });

  test('a CSP meta that allows the inline script by hash is rehashed after injection (the widget carries one, and stage() applies this to it)', () => {
    const html = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' 'sha256-stale'"><script>const FORMULA_RE = new RegExp(${FORMULA_PATTERN_MARKER});</script>`;
    const staged = rehashInlineScriptPolicy(injectFormulaPattern(html));
    expect(parsePolicy(cspMeta(staged)!)['script-src']).toEqual([
      "'self'",
      cspHash(inlineScripts(staged)[0]),
    ]);
    expect(cspHash(inlineScripts(staged)[0])).not.toBe(cspHash(inlineScripts(html)[0]));
    expect(rehashInlineScriptPolicy('<p>no policy</p>')).toBe('<p>no policy</p>');
    expect(
      rehashInlineScriptPolicy(
        '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'"><script>1</script>',
      ),
    ).toContain('content="default-src \'none\'"');
    expect(() =>
      rehashInlineScriptPolicy(
        '<meta http-equiv="Content-Security-Policy" content="script-src \'sha256-a\' \'sha256-b\'"><script>1</script>',
      ),
    ).toThrow(/one sha256 source/);
  });

  test('every src and href in both pages resolves to a staged file', () => {
    const out = tmp();
    stage(out);
    for (const page of [WIDGET_PAGE, LINEAGE_PAGE]) {
      const html = fs.readFileSync(page, 'utf8');
      const refs = [
        ...externalScripts(html),
        ...Array.from(html.matchAll(/\bhref="([^"]+)"/g), (m) => m[1]),
      ];
      expect(refs.length).toBeGreaterThan(0);
      for (const ref of refs) {
        expect([ref, fs.existsSync(path.join(out, 'static', ref))]).toEqual([ref, true]);
      }
    }
  });

  test('the staged tree is exactly the two pages, the vendored files and formulas/', () => {
    const out = tmp();
    const staged = stage(out);
    const walk = (dir: string, prefix = ''): string[] =>
      fs
        .readdirSync(dir, { withFileTypes: true })
        .flatMap((e) =>
          e.isDirectory()
            ? walk(path.join(dir, e.name), `${prefix}${e.name}/`)
            : [`${prefix}${e.name}`],
        );
    const vendored = walk(VENDOR_DIR).map((rel) => `static/${rel}`);
    expect(walk(out).sort()).toEqual(
      [...vendored, `static/${staged.widget}`, `static/${staged.lineage}`].sort(),
    );
  });

  test("the KaTeX stylesheet's fonts are beside it", () => {
    const out = tmp();
    stage(out);
    const css = fs.readFileSync(path.join(out, 'static', 'katex', 'katex.min.css'), 'utf8');
    const fonts = Array.from(css.matchAll(/url\((fonts\/[^)]+?\.woff2)\)/g), (m) => m[1]);
    expect(fonts.length).toBeGreaterThan(0);
    for (const font of fonts) {
      expect(fs.existsSync(path.join(out, 'static', 'katex', font))).toBe(true);
    }
  });

  test('refuses when a vendored file does not match the manifest, writing nothing; the package assets are never written', () => {
    const work = tmp();
    const vendorDir = path.join(work, 'vendor');
    const manifestPath = path.join(work, 'vendor-manifest.json');
    fs.cpSync(VENDOR_DIR, vendorDir, { recursive: true });
    fs.copyFileSync(path.join(ASSETS_DIR, 'vendor-manifest.json'), manifestPath);
    // Control: the untouched copy stages.
    expect(() =>
      stageFrom(path.join(work, 'control-out'), { vendorDir, manifestPath }),
    ).not.toThrow();
    fs.appendFileSync(path.join(vendorDir, 'd3.min.js'), '\n// tampered');
    const out = path.join(work, 'out');
    expect(() => stageFrom(out, { vendorDir, manifestPath })).toThrow(
      /d3\.min\.js does not match assets\/vendor-manifest\.json; run yarn workspace @cfq\/widgets vendor/,
    );
    expect(fs.existsSync(path.join(out, 'static'))).toBe(false);
  });
});
