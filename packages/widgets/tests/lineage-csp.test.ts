// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import {
  LINEAGE_PAGE,
  WIDGET_PAGE,
  cspHash,
  cspMeta,
  inlineScripts,
  inlineStyles,
  parsePolicy,
} from '../src';

const PINNED =
  "default-src 'none'; script-src 'self' 'sha256-nSBScJXByPs/j8h/jq9Sr32jeheo6XEFVjuZxLeOmkc='; style-src 'sha256-XUie7JZOLjWk7ehXTFr9gnT63Y1q8vtA4a5cpTMi0yQ='; connect-src 'none'; base-uri 'none'; form-action 'none'";

const page = () => fs.readFileSync(LINEAGE_PAGE, 'utf8');

describe("the lineage viewer's Content-Security-Policy", () => {
  test('is unchanged, character for character', () => {
    expect(cspMeta(page())).toBe(PINNED);
  });

  test('the widget carries its own policy, a different one from the viewer', () => {
    const widget = cspMeta(fs.readFileSync(WIDGET_PAGE, 'utf8'));
    expect(widget).toBeDefined();
    expect(widget).not.toBe(PINNED);
  });

  test('is exactly the directives the page needs', () => {
    const directives = parsePolicy(cspMeta(page())!);
    expect(Object.keys(directives).sort()).toEqual([
      'base-uri',
      'connect-src',
      'default-src',
      'form-action',
      'script-src',
      'style-src',
    ]);
    expect(directives['default-src']).toEqual(["'none'"]);
    expect(directives['connect-src']).toEqual(["'none'"]);
    expect(directives['base-uri']).toEqual(["'none'"]);
    expect(directives['form-action']).toEqual(["'none'"]);
    expect(directives['script-src']).toHaveLength(2);
    expect(directives['script-src']).toContain("'self'");
    expect(directives['style-src']).toHaveLength(1);
  });

  test("the hashes are the browser's hashes of the inline script and the inline style", () => {
    const directives = parsePolicy(cspMeta(page())!);
    expect(directives['script-src']).toContain(cspHash(inlineScripts(page())[0]));
    expect(directives['style-src']).toEqual([cspHash(inlineStyles(page())[0])]);
  });

  test('no source is unsafe-inline, unsafe-eval, a host or a scheme, and no directive relies on what a meta tag ignores', () => {
    const content = cspMeta(page())!;
    expect(content).not.toMatch(/unsafe-inline|unsafe-eval|https?:|data:|blob:|\*/);
    expect(content).not.toMatch(/frame-ancestors|sandbox|report-uri|report-to/);
  });

  test('the meta tag comes before every script, style and link', () => {
    const html = page();
    const metaAt = html.indexOf('<meta http-equiv="Content-Security-Policy"');
    expect(metaAt).toBeGreaterThan(0);
    for (const tag of ['<script', '<style', '<link']) {
      const at = html.indexOf(tag);
      if (at >= 0) expect(at).toBeGreaterThan(metaAt);
    }
  });

  test('control: the hash would catch a one-character edit of the script', () => {
    expect(cspHash(inlineScripts(page())[0] + ' ')).not.toBe(parsePolicy(PINNED)['script-src'][1]);
  });

  test('control: parsePolicy reads directives case-insensitively, skips empty parts, and refuses a repeat', () => {
    expect(parsePolicy("Default-Src 'none'; script-src a b;; ")).toEqual({
      'default-src': ["'none'"],
      'script-src': ['a', 'b'],
    });
    expect(() => parsePolicy("Default-Src 'none'; script-src a b; default-src x")).toThrow(
      /repeated directive default-src/,
    );
  });

  test('control: cspHash is the sha256 base64 form', () => {
    expect(cspHash('')).toBe("'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='");
  });

  test('cspMeta is undefined for a page with no policy and refuses a page with two', () => {
    expect(cspMeta('<html></html>')).toBeUndefined();
    expect(() =>
      cspMeta(page() + '<meta http-equiv="Content-Security-Policy" content="x">'),
    ).toThrow(/at most one Content-Security-Policy meta, found 2/);
  });
});
