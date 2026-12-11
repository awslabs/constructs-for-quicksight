// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';
import { FormulaFile } from '@cfq/core';
import {
  FORMULA_PATTERN_MARKER,
  LINEAGE_PAGE,
  WIDGET_PAGE,
  contentHash12,
  externalScripts,
  injectFormulaPattern,
  inlineScripts,
  inlineStyles,
  sha256Hex,
  theInlineScript,
} from '../src';

const widget = () => fs.readFileSync(WIDGET_PAGE, 'utf8');
const viewer = () => fs.readFileSync(LINEAGE_PAGE, 'utf8');

/**
 * Every tag of `page` whose text starts with `opening` (letter case ignored), up to and with
 * its first `>`.
 */
function tagsFrom(page: string, opening: string): string[] {
  const tags: string[] = [];
  for (let at = page.indexOf('<'); at !== -1; at = page.indexOf('<', at + 1)) {
    if (page.slice(at, at + opening.length).toLowerCase() !== opening) continue;
    const end = page.indexOf('>', at);
    tags.push(end === -1 ? page.slice(at) : page.slice(at, end + 1));
  }
  return tags;
}

/** How many times `ch` occurs in `text`. */
function count(text: string, ch: string): number {
  return text.split(ch).length - 1;
}

describe('the formula widget page', () => {
  test('has exactly one inline script, which declares the formula-file allowlist from the injection marker', () => {
    const scripts = inlineScripts(widget());
    expect(scripts).toHaveLength(1);
    expect(scripts[0]).toContain(`const FORMULA_RE = new RegExp(${FORMULA_PATTERN_MARKER});`);
    expect(theInlineScript(widget())).toBe(scripts[0]);
  });

  test('holds the marker once, as a bare token outside any string literal, and no regex literal', () => {
    const script = theInlineScript(widget());
    expect(FORMULA_PATTERN_MARKER).toBe('__CFQ_FORMULA_PATTERN__');
    expect(script.split(FORMULA_PATTERN_MARKER)).toHaveLength(2);
    expect(script).not.toMatch(/['"`]__CFQ_FORMULA_PATTERN__/);
    expect(script).not.toContain('var FORMULA_FILE = /');
    expect(script).toContain('"../formulas/"');
  });

  test('loads KaTeX and D3 from beside itself, deferred, and nothing else', () => {
    expect(externalScripts(widget())).toEqual(['katex/katex.min.js', 'd3.min.js']);
    expect(widget()).toContain('<link rel="stylesheet" href="katex/katex.min.css">');
    expect(widget().match(/<script\b[^>]*\bsrc=/g)).toHaveLength(2);
    expect(widget().match(/<link\b/g)).toHaveLength(1);
  });

  test('every external script tag has defer and neither async nor a type attribute', () => {
    const tags = widget().match(/<script\b[^>]*\bsrc=[^>]*>/g) ?? [];
    expect(tags).toHaveLength(2);
    for (const tag of tags) {
      expect(tag).toMatch(/\bdefer\b/);
      expect(tag).not.toMatch(/\b(async|type)\b/);
    }
  });

  test("carries the one added line that maps the source layer name onto the page's redshift key, once, right after the pipeline payload is read", () => {
    const script = theInlineScript(widget());
    const mapping =
      'ds.forEach(function(d) { d.steps.forEach(function(s) { if (s.layer === "source") s.layer = "redshift"; }); });';
    expect(script.split(mapping)).toHaveLength(2);
    expect(script).toContain(`var ds = P.d;\n  ${mapping}\n`);
  });
});

describe('the lineage viewer page', () => {
  test('has exactly one inline script and one inline style', () => {
    expect(inlineScripts(viewer())).toHaveLength(1);
    expect(inlineStyles(viewer())).toHaveLength(1);
  });

  test('loads d3 and then pako from beside itself, with no async, defer, type or nomodule', () => {
    expect(externalScripts(viewer())).toEqual(['d3.min.js', 'katex/pako.min.js']);
    for (const tag of viewer().match(/<script\b[^>]*\bsrc=[^>]*>/g) ?? []) {
      expect(tag).not.toMatch(/\b(async|defer|type|nomodule)\b/);
    }
  });
});

describe('the parsers are not vacuous', () => {
  test('an inline script and an external one are told apart', () => {
    const html =
      '<script src="a.js"></script><script>var x = 1;</script><script src=\'b.js\' defer></script>';
    expect(inlineScripts(html)).toEqual(['var x = 1;']);
    expect(externalScripts(html)).toEqual(['a.js', 'b.js']);
  });

  test('an end tag may carry whitespace, a slash or attributes after its name', () => {
    const html = [
      '<script>a</script >',
      '<script>b</script\t\n bar>',
      '<script>c</script foo="bar">',
      '<script>d</SCRIPT>',
      '<script>e</script/>',
    ].join('');
    expect(inlineScripts(html)).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  test('a name that only starts with script does not end the element', () => {
    expect(inlineScripts('<script>x</scripts>y</script>')).toEqual(['x</scripts>y']);
    expect(inlineScripts('<script>x</script-x>y</script>')).toEqual(['x</script-x>y']);
  });

  test('only HTML whitespace after the name ends the element', () => {
    // A no-break space or a vertical tab after the name makes a longer name, not an end tag.
    expect(inlineScripts('<script>a</script\xa0>b</script>')).toEqual(['a</script\xa0>b']);
    expect(inlineScripts('<script>a</script\x0b>b</script>')).toEqual(['a</script\x0b>b']);
    // A form feed or a carriage return does end the name.
    expect(inlineScripts('<script>a</script\f>b</script>')).toEqual(['a']);
    expect(inlineScripts('<script>a</script\r\n>b</script>')).toEqual(['a']);
  });

  test('externalScripts reads elements whose end tag carries more than the name', () => {
    const html = '<script src="a.js"></script ><script src=\'b.js\'></script foo="bar">';
    expect(externalScripts(html)).toEqual(['a.js', 'b.js']);
  });

  test('an end tag ends the element even when its attributes hold another tag', () => {
    expect(inlineScripts('<script>a</script <b>c</script>')).toEqual(['a']);
    expect(inlineScripts('<script>a</script <b><script>b</script>')).toEqual(['a', 'b']);
  });

  test('a style element ends at its end tag in the same forms as a script', () => {
    const html = '<style>a</style ><style>b</style foo="bar"><style>c</STYLE><style>d</style/>';
    expect(inlineStyles(html)).toEqual(['a', 'b', 'c', 'd']);
    expect(inlineStyles('<style>x</styles>y</style>')).toEqual(['x</styles>y']);
  });

  test('a name that only starts with script or style does not open an element', () => {
    const html = '<script-loader></script-loader><script src="a.js"></script>';
    expect(inlineScripts('<script-x>a</script>')).toEqual([]);
    expect(inlineScripts(html)).toEqual([]);
    expect(externalScripts(html)).toEqual(['a.js']);
    expect(inlineStyles('<style-guide>x</style-guide><style>y</style>')).toEqual(['y']);
  });

  test('neither page holds what the parsers do not model: a quoted > in a start tag, more than the name in an end tag, or a comment opener in its inline script', () => {
    for (const page of [widget(), viewer()]) {
      // A start tag ends at its first `>`, so a tag whose quotes are balanced there holds no
      // quoted `>`.
      const starts = [...tagsFrom(page, '<script'), ...tagsFrom(page, '<style')];
      expect(starts.length).toBeGreaterThan(0);
      for (const tag of starts) {
        expect([tag, count(tag, '"') % 2, count(tag, "'") % 2]).toEqual([tag, 0, 0]);
      }
      // An end tag is read only to its name, so each must be the name and `>` alone.
      const ends = [...tagsFrom(page, '</script'), ...tagsFrom(page, '</style')];
      expect(ends.length).toBeGreaterThan(0);
      for (const tag of ends) {
        expect(['</script>', '</style>']).toContain(tag.toLowerCase());
      }
      const scripts = inlineScripts(page);
      expect(scripts).toHaveLength(1);
      expect(scripts[0]).not.toContain('<!--');
    }
  });

  test('theInlineScript refuses zero or two inline scripts', () => {
    expect(() => theInlineScript('<script src="a.js"></script>')).toThrow(
      /exactly one inline <script>, found 0/,
    );
    expect(() => theInlineScript('<script>1</script><script>2</script>')).toThrow(/found 2/);
  });

  test('sha256Hex is the hash a browser computes, and contentHash12 is its first 12 hex digits', () => {
    const emptySha256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
    expect(sha256Hex('')).toBe(emptySha256);
    expect(sha256Hex(Buffer.from(''))).toBe(emptySha256);
    expect(contentHash12('')).toBe(emptySha256.slice(0, 12));
    expect(contentHash12('')).toMatch(/^[0-9a-f]{12}$/);
  });

  test('injectFormulaPattern writes JSON.stringify(pattern) through a replacer function: the backslash is kept, $-sequences are not expanded, and the marker count is checked', () => {
    expect(injectFormulaPattern(`new RegExp(${FORMULA_PATTERN_MARKER})`)).toBe(
      `new RegExp(${JSON.stringify(FormulaFile.PATTERN)})`,
    );
    expect(JSON.stringify(FormulaFile.PATTERN)).toContain('\\\\.json');
    expect(injectFormulaPattern(`x ${FORMULA_PATTERN_MARKER} y`, 'a$&b$1')).toBe('x "a$&b$1" y');
    expect(() => injectFormulaPattern('no marker')).toThrow(
      /exactly one __CFQ_FORMULA_PATTERN__ marker, found 0/,
    );
    expect(() =>
      injectFormulaPattern(`${FORMULA_PATTERN_MARKER} ${FORMULA_PATTERN_MARKER}`),
    ).toThrow(/found 2/);
  });
});

describe("neither page carries a term on the repository's scrub denylist", () => {
  // scripts/scrub-denylist.txt is committed and holds only generic shapes, one case-insensitive
  // regex per line, # comments allowed, and "!" lines that allow what an earlier line would match
  // (the public documentation hosts). The project-specific terms are never committed: they come
  // from the file the environment variable CFQ_SCRUB_DENYLIST names, else the untracked
  // scripts/scrub-denylist.local.txt. `yarn scrub-check`, run by hand, reads the same sources over
  // every tracked file (exit 3, never a pass, when the project terms are missing); this test runs them
  // over the two pages by name so a failure points at the page and the line.
  const scripts = path.resolve(__dirname, '..', '..', '..', 'scripts');
  const lines = (file: string) =>
    fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'));
  // The lists are written for scripts/scrub-check.sh, which runs them with grep -P. A line may
  // open with PCRE inline flags such as (?i), which a JavaScript RegExp rejects; every regex here
  // already runs case-insensitively, so the leading flag group is dropped and the rest is PCRE
  // that JavaScript also reads (\b, \d, lookbehind, [^0-9\n]).
  const jsSource = (line: string) => line.replace(/^(?:\(\?[a-zA-Z]+\))+/, '');
  const generic = lines(path.join(scripts, 'scrub-denylist.txt'));
  const deny = generic
    .filter((line) => !line.startsWith('!'))
    .map((line) => new RegExp(jsSource(line), 'gi'));
  // Anchored the way scripts/scrub-check.sh anchors them: an allow line admits a whole hit only.
  const allow = generic
    .filter((line) => line.startsWith('!'))
    .map((line) => new RegExp(`^(?:${jsSource(line.slice(1))})$`, 'i'));
  const projectSource =
    process.env.CFQ_SCRUB_DENYLIST || path.join(scripts, 'scrub-denylist.local.txt');
  const projectTerms = fs.existsSync(projectSource)
    ? lines(projectSource).map((line) => new RegExp(jsSource(line), 'gi'))
    : null;

  /** Every match of a deny regex that no allow line covers. */
  const offenders = (text: string, patterns: RegExp[]) =>
    patterns
      .flatMap((pattern) => Array.from(text.matchAll(pattern), (match) => match[0]))
      .filter((hit) => !allow.some((ok) => ok.test(hit)));

  test('the committed denylist holds generic shapes and at least one allow line', () => {
    expect(deny.length).toBeGreaterThan(0);
    expect(allow.length).toBeGreaterThan(0);
  });

  test.each(deny.map((pattern) => pattern.source))(
    'generic shape %s matches nothing in either page',
    (source) => {
      const pattern = new RegExp(source, 'gi');
      expect(offenders(widget(), [pattern])).toEqual([]);
      expect(offenders(viewer(), [pattern])).toEqual([]);
    },
  );

  test('control: the generic pass flags a planted internal host and lets a public documentation host through', () => {
    // Built from fragments so that this file does not hold the host it plants.
    const planted = ['internal-host', 'amazon', 'com'].join('.');
    expect(offenders(`see ${planted} now`, deny).length).toBeGreaterThan(0);
    expect(offenders('read docs.aws.amazon.com first', deny)).toEqual([]);
  });

  // "A skip is never a pass" is the rule of `yarn scrub-check`, which exits 3 without the
  // project terms; here the block is skipped, with the two sources named, so a developer without
  // the local file still runs the rest of the suite.
  const projectArm = projectTerms ? describe : describe.skip;
  if (!projectTerms) {
    console.warn(
      `project-term scan skipped: neither CFQ_SCRUB_DENYLIST nor ${path.join(scripts, 'scrub-denylist.local.txt')} exists; run \`yarn scrub-check\` with a list present before a push`,
    );
  }
  projectArm('the project terms', () => {
    test('the source is not empty, and no term matches either page', () => {
      expect(projectTerms!.length).toBeGreaterThan(0);
      expect(offenders(widget(), projectTerms!)).toEqual([]);
      expect(offenders(viewer(), projectTerms!)).toEqual([]);
    });

    test('control: the first project term would be seen', () => {
      const first = projectTerms![0];
      const planted = first.source.replace(/\\b|[\^$]/g, '').replace(/\\(.)/g, '$1');
      expect(offenders(`x ${planted} y`, [first]).length).toBeGreaterThan(0);
    });
  });
});

describe('the package root', () => {
  test('loads when the constructs peer of @cfq/core is absent, because it imports only core/formula', () => {
    jest.isolateModules(() => {
      // virtual: the mock must not need the module on disk, because the jsii packages keep their own copy of
      // constructs (workspaces.nohoist) and the root has none.
      jest.doMock(
        'constructs',
        () => {
          throw new Error("Cannot find module 'constructs'");
        },
        { virtual: true },
      );
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        expect(() => require('../src')).not.toThrow();
      } finally {
        jest.dontMock('constructs');
      }
    });
  });
});
