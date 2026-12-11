// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { FormulaFile } from '@cfq/core/formula';

/** The package's asset directory, resolved from this file so it is right from src/ and from lib/. */
export const ASSETS_DIR = path.resolve(__dirname, '..', 'assets');
/** The KaTeX formula widget: table, tree and pipeline modes, dispatched on the payload's keys. */
export const WIDGET_PAGE = path.join(ASSETS_DIR, 'katex_widget.html');
/** The D3 dataset lineage viewer: draws the payload carried in its URL fragment. */
export const LINEAGE_PAGE = path.join(ASSETS_DIR, 'lineage_viewer.html');
/** Where scripts/vendor-assets.ts puts katex, d3 and pako, laid out as the pages reference them. */
export const VENDOR_DIR = path.join(ASSETS_DIR, 'vendor');

// A script or style element starts at `<script` or `<style` and ends where its end tag starts,
// `</script` or `</style`, in any letter case, when the name is followed by `>`, `/` or HTML
// whitespace (tab, line feed, form feed, carriage return, space), as an HTML tokenizer reads a tag
// name; so `<script-x>` and `</scripts>` neither open nor close an element. A start tag ends at its
// first `>`, and the rest of an end tag is not read. Not modeled: a quoted attribute value that
// holds `>`, attributes on an end tag, and a script's escaped states (text after `<!--` inside
// it). The pages this package stages hold none of these.
const SCRIPT_RE = /<script(?=[\t\n\f\r />])([^>]*)>([\s\S]*?)<\/script(?=[\t\n\f\r />])/gi;
const STYLE_RE = /<style(?=[\t\n\f\r />])[^>]*>([\s\S]*?)<\/style(?=[\t\n\f\r />])/gi;
const SRC_RE = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;

/** The text of every <script> element without a src attribute, in document order. */
export function inlineScripts(html: string): string[] {
  const out: string[] = [];
  for (const match of html.matchAll(SCRIPT_RE)) {
    if (!SRC_RE.test(match[1])) out.push(match[2]);
  }
  return out;
}

/** The one inline script a page has; a page with any other count is refused. */
export function theInlineScript(html: string): string {
  const scripts = inlineScripts(html);
  if (scripts.length !== 1) {
    throw new Error(`expected exactly one inline <script>, found ${scripts.length}`);
  }
  return scripts[0];
}

/** The text of every <style> element, in document order. */
export function inlineStyles(html: string): string[] {
  return Array.from(html.matchAll(STYLE_RE), (match) => match[1]);
}

/** The src of every external <script>, in document order, as written. */
export function externalScripts(html: string): string[] {
  const out: string[] = [];
  for (const match of html.matchAll(SCRIPT_RE)) {
    const src = SRC_RE.exec(match[1]);
    if (src) out.push(src[1] ?? src[2] ?? src[3]);
  }
  return out;
}

export function sha256Hex(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The first 12 hex digits of sha256: the content hash in staged page names and formula file names. */
export function contentHash12(bytes: Buffer | string): string {
  return sha256Hex(bytes).slice(0, 12);
}

/**
 * The bare token the widget page holds where its formula-file regex goes:
 * `const FORMULA_RE = new RegExp(__CFQ_FORMULA_PATTERN__);`. It is an identifier, never a string,
 * so the injected pattern's backslash is not read as a string escape.
 */
export const FORMULA_PATTERN_MARKER = '__CFQ_FORMULA_PATTERN__';

/**
 * The widget page with its marker replaced by JSON.stringify(pattern), the JavaScript string
 * literal of core's FormulaFile.PATTERN, through a replacer FUNCTION so that no `$&`, `$1` or
 * `$$` in the pattern is expanded by String.prototype.replace. stage() calls this when it writes
 * static/katex-<12hex>.html; the harness calls it so the script it runs is the staged script.
 * Refuses a page whose marker count is not exactly one, writing nothing.
 */
export function injectFormulaPattern(html: string, pattern: string = FormulaFile.PATTERN): string {
  const count = html.split(FORMULA_PATTERN_MARKER).length - 1;
  if (count !== 1)
    throw new Error(`expected exactly one ${FORMULA_PATTERN_MARKER} marker, found ${count}`);
  const literal = JSON.stringify(pattern);
  return html.replace(FORMULA_PATTERN_MARKER, () => literal);
}

const CSP_META_RE = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"\s*\/?>/gi;

/** The content of the page's Content-Security-Policy meta tag; undefined when the page has none (the widget), refused when it has two. */
export function cspMeta(html: string): string | undefined {
  const found = Array.from(html.matchAll(CSP_META_RE), (match) => match[1]);
  if (found.length > 1) {
    throw new Error(`expected at most one Content-Security-Policy meta, found ${found.length}`);
  }
  return found[0];
}

/**
 * The directives of a policy, names lowercased (they are case-insensitive). A browser ignores a
 * repeated directive after its first occurrence, which would make the policy read differently
 * from what it enforces, so a repeat is refused.
 */
export function parsePolicy(content: string): { [directive: string]: string[] } {
  const directives: { [directive: string]: string[] } = {};
  for (const part of content.split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    const name = tokens[0].toLowerCase();
    if (name in directives) {
      throw new Error(`repeated directive ${name}; a browser would ignore the repeat`);
    }
    directives[name] = tokens.slice(1);
  }
  return directives;
}

/** The CSP hash source for an inline element whose text is `text`. */
export function cspHash(text: string): string {
  return "'sha256-" + createHash('sha256').update(text, 'utf8').digest('base64') + "'";
}

/**
 * When a page's CSP meta allows its inline script by hash, recompute that hash over the inline
 * script as the page now stands (after injectFormulaPattern), so the policy still admits the script
 * the browser receives. A page with no CSP meta, or whose script-src carries no sha256 source, is
 * returned unchanged; today that is the widget. Two sha256 sources are refused: the page has one
 * inline script and there is nothing to map a second hash to.
 */
export function rehashInlineScriptPolicy(html: string): string {
  const policy = cspMeta(html);
  if (policy === undefined) return html;
  const sources = parsePolicy(policy)['script-src'] ?? [];
  const hashed = sources.filter((source) => source.startsWith("'sha256-"));
  if (hashed.length === 0) return html;
  if (hashed.length !== 1) {
    throw new Error(`expected one sha256 source in script-src, found ${hashed.length}`);
  }
  const fresh = cspHash(theInlineScript(html));
  const rewritten = policy.split(hashed[0]).join(fresh);
  return html.replace(CSP_META_RE, (tag) => tag.replace(policy, () => rewritten));
}

export interface StagedPages {
  /** katex-<12hex>.html */
  readonly widget: string;
  /** lineage-<12hex>.html */
  readonly lineage: string;
}

/** Where stageFrom reads the vendored libraries and their manifest from. */
export interface StageRoots {
  readonly vendorDir: string;
  readonly manifestPath: string;
}

function walk(dir: string, prefix = ''): string[] {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory()
        ? walk(path.join(dir, entry.name), `${prefix}${entry.name}/`)
        : [`${prefix}${entry.name}`],
    );
}

/**
 * stage() with the vendored tree and its manifest named by the caller, so a test can tamper with
 * a copy instead of the package's own assets/vendor. Not exported from the package root.
 */
export function stageFrom(outDir: string, roots: StageRoots): StagedPages {
  const { vendorDir, manifestPath } = roots;
  if (!fs.existsSync(vendorDir) || !fs.existsSync(manifestPath)) {
    throw new Error('assets/vendor is not populated; run yarn workspace @cfq/widgets vendor');
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    files: Record<string, string>;
  };
  const onDisk = walk(vendorDir).sort();
  if (onDisk.join('\n') !== Object.keys(manifest.files).sort().join('\n')) {
    throw new Error(
      'assets/vendor does not hold exactly the files in assets/vendor-manifest.json; run yarn workspace @cfq/widgets vendor',
    );
  }
  for (const rel of onDisk) {
    if (sha256Hex(fs.readFileSync(path.join(vendorDir, rel))) !== manifest.files[rel]) {
      throw new Error(
        `assets/vendor/${rel} does not match assets/vendor-manifest.json; run yarn workspace @cfq/widgets vendor`,
      );
    }
  }
  const widget = Buffer.from(
    rehashInlineScriptPolicy(injectFormulaPattern(fs.readFileSync(WIDGET_PAGE, 'utf8'))),
    'utf8',
  );
  const lineage = fs.readFileSync(LINEAGE_PAGE);
  const names: StagedPages = {
    widget: `katex-${contentHash12(widget)}.html`,
    lineage: `lineage-${contentHash12(lineage)}.html`,
  };
  const staticDir = path.join(outDir, 'static');
  fs.mkdirSync(staticDir, { recursive: true });
  fs.mkdirSync(path.join(outDir, 'formulas'), { recursive: true });
  // nosemgrep: fs-remove-or-write-non-literal-path -- a content-hash file name under static/ of the output directory
  fs.writeFileSync(path.join(staticDir, names.widget), widget);
  // nosemgrep: fs-remove-or-write-non-literal-path -- a content-hash file name under static/ of the output directory
  fs.writeFileSync(path.join(staticDir, names.lineage), lineage);
  for (const rel of onDisk) {
    const dest = path.join(staticDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(vendorDir, rel), dest);
  }
  return names;
}

/**
 * Lay the pages and their libraries out as they are deployed: `static/` holds the two pages, named
 * by content hash, and every vendored file at the path the pages reference; `formulas/` is the
 * sibling directory the widget reaches with `../formulas/`. The widget is written with core's
 * FormulaFile.PATTERN injected at its marker (and its CSP meta rehashed, if it ever has one), so
 * the hash in its name is over the injected bytes; the viewer is written byte for byte. Refuses
 * before writing anything when the vendored tree is missing or differs from the manifest, or when
 * the widget's marker count is not one.
 */
export function stage(outDir: string): StagedPages {
  return stageFrom(outDir, {
    vendorDir: VENDOR_DIR,
    manifestPath: path.join(ASSETS_DIR, 'vendor-manifest.json'),
  });
}
