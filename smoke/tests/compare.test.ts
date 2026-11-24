// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  EXPECTED_PATH,
  SMOKE_DIR,
  canonicalize,
  compareFiles,
  escapedNonAscii,
  firstDifference,
  parseArgs,
  resolveSmokePath,
} from '../compare';

function write(dir: string, name: string, value: unknown): string {
  const p = join(dir, name);
  writeFileSync(p, JSON.stringify(value));
  return p;
}

describe('canonicalize', () => {
  it('sorts keys at every depth and keeps array order', () => {
    const a = canonicalize({ b: [{ y: 1, x: 2 }], a: 'z' });
    expect(a).toBe('{\n  "a": "z",\n  "b": [\n    {\n      "x": 2,\n      "y": 1\n    }\n  ]\n}');
  });
  it('treats 1 and 1.0 as the same number', () => {
    expect(canonicalize(JSON.parse('{"n": 1.0}'))).toBe(canonicalize(JSON.parse('{"n": 1}')));
  });
  it('orders keys by UTF-16 code unit, not by locale or case folding', () => {
    // The canonical order is the UTF-16 code unit order of JavaScript's default sort:
    // `Zeta` before `alpha`, ASCII before non-ASCII, and a supplementary-plane name (surrogates D83D DCE6)
    // before a BMP name above the surrogate range (FB01), where a code-point sort would put it after.
    expect(Object.keys(JSON.parse(canonicalize({ alpha: 1, Zeta: 2, Ärger: 3 })))).toEqual([
      'Zeta',
      'alpha',
      'Ärger',
    ]);
    expect(Object.keys(JSON.parse(canonicalize({ ﬁx: 1, '\u{1F4E6}y': 2 })))).toEqual([
      '\u{1F4E6}y',
      'ﬁx',
    ]);
  });
});

describe('firstDifference', () => {
  it('returns undefined for equal values', () => {
    expect(firstDifference({ a: [1, 2] }, { a: [1, 2] })).toBeUndefined();
  });
  it('names the pointer of a changed string', () => {
    expect(firstDifference({ Sheets: [{ Name: 'A' }] }, { Sheets: [{ Name: 'B' }] })).toBe(
      '/Sheets/0/Name',
    );
  });
  it('distinguishes null from an absent member', () => {
    expect(firstDifference({ a: null }, {})).toBe('/a');
  });
  it('distinguishes a number from its string spelling', () => {
    expect(firstDifference({ a: 1 }, { a: '1' })).toBe('/a');
  });
  it('names the array index of a length difference', () => {
    expect(firstDifference({ a: [1, 2] }, { a: [1] })).toBe('/a/1');
  });
});

describe('compareFiles', () => {
  it('passes when every file canonicalizes to the expected file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cfq-smoke-'));
    const expected = write(dir, 'expected.json', { a: 1, b: { c: [1, 2] } });
    const p1 = write(dir, 'p1.json', { b: { c: [1, 2] }, a: 1 });
    const p2 = write(dir, 'p2.json', { a: 1.0, b: { c: [1, 2] } });
    expect(() => compareFiles([p1, p2], expected)).not.toThrow();
  });
  it('fails naming the file and pointer of the first difference', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cfq-smoke-'));
    const expected = write(dir, 'expected.json', { a: 1 });
    const bad = write(dir, 'bad.json', { a: 2 });
    expect(() => compareFiles([bad], expected)).toThrow(/bad\.json differs from expected at \/a/);
  });
  it('fails when a file is missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cfq-smoke-'));
    const expected = write(dir, 'expected.json', { a: 1 });
    expect(() => compareFiles([join(dir, 'absent.json')], expected)).toThrow(
      /absent\.json: missing/,
    );
  });
  it('refuses fewer than five inputs when strict', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cfq-smoke-'));
    const expected = write(dir, 'expected.json', { a: 1 });
    const p1 = write(dir, 'p1.json', { a: 1 });
    expect(() => compareFiles([p1], expected, { expectCount: 5 })).toThrow(
      /expected 5 outputs, got 1/,
    );
  });
  it('fails when an output writes a non-ASCII name of the expected file as escapes (a byte check; the parsed values are equal)', () => {
    // The wire-form rule (raw UTF-8, never a backslash-u escape), applied to the smoke outputs: the golden's
    // second sheet name carries a ligature (U+FB01) and an emoji (a surrogate pair), the two tells an escaping writer trips on.
    const dir = mkdtempSync(join(tmpdir(), 'cfq-smoke-'));
    const name = 'Detail ﬁll 📦';
    const expected = write(dir, 'expected.json', { Name: name });
    const escaped = join(dir, 'escaped.json');
    // The same value with every non-ASCII code unit written as a JSON escape, the form Python's default json.dumps emits.
    writeFileSync(
      escaped,
      JSON.stringify({ Name: name }).replace(
        /[^ -~]/g,
        (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
      ),
    );
    // The control: parsed, the two are equal, so only the bytes can tell.
    expect(JSON.parse(readFileSync(escaped, 'utf8'))).toEqual({ Name: name });
    expect(() => compareFiles([escaped], expected)).toThrow(
      /escaped\.json writes a non-ASCII character as the escape \\ufb01 \(3 in the file\)/,
    );
  });
  it('passes a raw non-ASCII value that holds a quote, which the parsed value spells with a backslash', () => {
    // JSON.stringify writes `Détail "EU"` as `"Détail \"EU\""`: the raw character is there, the quotes are escaped, so a
    // check that searched the text for the parsed value would have refused a correct writer.
    const dir = mkdtempSync(join(tmpdir(), 'cfq-smoke-'));
    const value = 'Détail "EU"';
    const expected = write(dir, 'expected.json', { Name: value, 'Clé ✓': 1 });
    const out = write(dir, 'out.json', { 'Clé ✓': 1, Name: value });
    expect(readFileSync(out, 'utf8')).toContain('\\"EU\\"');
    expect(() => compareFiles([out], expected)).not.toThrow();
  });
  it('fails on an escaped non-ASCII KEY as it does on a value', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cfq-smoke-'));
    const expected = write(dir, 'expected.json', { Clé: 1 });
    const out = join(dir, 'key.json');
    writeFileSync(out, '{"Cl\\u00e9": 1}');
    expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual({ Clé: 1 });
    expect(() => compareFiles([out], expected)).toThrow(
      /key\.json writes a non-ASCII character as the escape \\u00e9/,
    );
  });
  it('refuses an empty file list rather than reporting zero matches', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cfq-smoke-'));
    const expected = write(dir, 'expected.json', { a: 1 });
    expect(() => compareFiles([], expected)).toThrow(/no output files given/);
  });
  it('names a missing golden instead of failing inside the read', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cfq-smoke-'));
    const p1 = write(dir, 'p1.json', { a: 1 });
    expect(() => compareFiles([p1], join(dir, 'no-such-golden.json'))).toThrow(
      /no-such-golden\.json: missing \(the golden is written by the seed-golden script\)/,
    );
  });
});

describe('one comparator for all five outputs', () => {
  const expectedValue = {
    Sheets: [{ SheetId: 'overview', Name: 'Overview' }],
    Parameters: { Region: 'ALL', Count: 1 },
  };
  const languages = ['typescript', 'python', 'java', 'dotnet', 'go'];

  function fiveOutputs(dir: string, overrides: Record<string, string> = {}): string[] {
    return languages.map((lang) => {
      const p = join(dir, `${lang}.json`);
      writeFileSync(p, overrides[lang] ?? JSON.stringify(expectedValue));
      return p;
    });
  }

  it('passes five outputs through one path when strict', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cfq-smoke-'));
    const expected = write(dir, 'expected.json', expectedValue);
    expect(() => compareFiles(fiveOutputs(dir), expected, { expectCount: 5 })).not.toThrow();
  });
  it('reads a key-order difference in one output as equal', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cfq-smoke-'));
    const expected = write(dir, 'expected.json', expectedValue);
    const reordered =
      '{"Parameters":{"Count":1,"Region":"ALL"},"Sheets":[{"Name":"Overview","SheetId":"overview"}]}';
    const paths = fiveOutputs(dir, { python: reordered, go: reordered });
    expect(() => compareFiles(paths, expected, { expectCount: 5 })).not.toThrow();
  });
  it('fails a value difference in one output, naming that output and the pointer', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cfq-smoke-'));
    const expected = write(dir, 'expected.json', expectedValue);
    const changed = JSON.stringify({ ...expectedValue, Parameters: { Region: 'EU', Count: 1 } });
    const paths = fiveOutputs(dir, { python: changed });
    expect(() => compareFiles(paths, expected, { expectCount: 5 })).toThrow(
      /python\.json differs from expected at \/Parameters\/Region/,
    );
  });
});

describe('a member named __proto__', () => {
  it('is kept as an own key by canonicalize', () => {
    const parsed = JSON.parse('{"__proto__":1,"a":2}');
    expect(Object.keys(JSON.parse(canonicalize(parsed)))).toEqual(['__proto__', 'a']);
  });
  it('is a reported difference when present on one side only, not a dropped key', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cfq-smoke-'));
    const expected = write(dir, 'expected.json', { a: 1 });
    const actual = join(dir, 'actual.json');
    writeFileSync(actual, '{"a":1,"__proto__":{"x":1}}');
    expect(() => compareFiles([actual], expected)).toThrow(
      /actual\.json differs from expected at \/__proto__/,
    );
  });
  it('compares equal when both sides carry the same member', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cfq-smoke-'));
    const expected = join(dir, 'expected.json');
    const actual = join(dir, 'actual.json');
    writeFileSync(expected, '{"a":1,"__proto__":{"x":1}}');
    writeFileSync(actual, '{"__proto__":{"x":1},"a":1}');
    expect(() => compareFiles([actual], expected)).not.toThrow();
  });
});

describe('escapedNonAscii', () => {
  it('reports every JSON escape above U+007F and nothing else', () => {
    expect(escapedNonAscii('{"a": "\\u00e9\\ufb01\\ud83d\\udce6"}')).toEqual([
      '\\u00e9',
      '\\ufb01',
      '\\ud83d',
      '\\udce6',
    ]);
    expect(escapedNonAscii('{"a": "\\u0041\\u007f"}')).toEqual([]);
    expect(escapedNonAscii('{"a": "plain é raw"}')).toEqual([]);
  });
  it('does not count a backslash that is itself escaped: an even run of backslashes before u is text', () => {
    // `\\u00e9` in the file is the two characters backslash, backslash, then the letters u00e9: a literal backslash
    // followed by text, not an escape. Three backslashes are an escaped backslash and then a real escape.
    expect(escapedNonAscii('{"a": "\\\\u00e9"}')).toEqual([]);
    expect(escapedNonAscii('{"a": "\\\\\\u00e9"}')).toEqual(['\\u00e9']);
    expect(escapedNonAscii('{"a": "\\\\\\\\u00e9"}')).toEqual([]);
  });
});

describe('parseArgs', () => {
  it('reads --expect-five as the count of five', () => {
    const parsed = parseArgs(['--expect-five', '/abs/a.json']);
    expect(parsed.expectCount).toBe(5);
    expect(parsed.files).toEqual(['/abs/a.json']);
  });
  it('leaves the count unset without the flag', () => {
    expect(parseArgs(['/abs/a.json']).expectCount).toBeUndefined();
  });
  it('refuses an unknown flag by name instead of dropping it', () => {
    expect(() => parseArgs(['--expect=5', '/abs/a.json'])).toThrow(
      /unknown flag --expect=5; the one flag is --expect-five/,
    );
    expect(() => parseArgs(['--Expect-Five', '/abs/a.json'])).toThrow(/unknown flag --Expect-Five/);
  });
  it('refuses an empty file list', () => {
    expect(() => parseArgs([])).toThrow(/no output files given/);
    expect(() => parseArgs(['--expect-five'])).toThrow(/no output files given/);
  });
  it('reads a bare -- as the end of the options, as the usage line shows it', () => {
    // yarn classic strips the `--` of `yarn workspace @cfq/smoke run compare -- out/x.json`; a caller that runs tsx
    // directly passes it through. Both read the same file, and a `--` word after it is a file name, never a flag.
    expect(parseArgs(['--', '/abs/a.json'])).toEqual({
      files: ['/abs/a.json'],
      expectCount: undefined,
    });
    expect(parseArgs(['--expect-five', '--', '/abs/a.json'])).toEqual({
      files: ['/abs/a.json'],
      expectCount: 5,
    });
    expect(parseArgs(['--', '--expect-five']).files).toEqual([join(SMOKE_DIR, '--expect-five')]);
    expect(() => parseArgs(['--'])).toThrow(/no output files given/);
  });
  it('resolves a relative path against the smoke directory and keeps an absolute one', () => {
    expect(parseArgs(['out/go/definition.json']).files).toEqual([
      join(SMOKE_DIR, 'out', 'go', 'definition.json'),
    ]);
    expect(resolveSmokePath('out/x.json')).toBe(resolve(SMOKE_DIR, 'out/x.json'));
    expect(resolveSmokePath('/abs/x.json')).toBe('/abs/x.json');
    expect(EXPECTED_PATH).toBe(join(SMOKE_DIR, 'expected', 'definition.json'));
  });
});

describe('the compare CLI', () => {
  // The CLI is run as CI runs it, through tsx, from two working directories: the smoke directory and the repository
  // root. tsx is a devDependency of this workspace, hoisted to the root node_modules by yarn.
  const tsxBin = [
    join(SMOKE_DIR, 'node_modules', '.bin', 'tsx'),
    join(SMOKE_DIR, '..', 'node_modules', '.bin', 'tsx'),
  ].find((p) => existsSync(p));
  function cli(
    args: string[],
    cwd: string,
  ): { status: number | null; stderr: string; stdout: string } {
    if (tsxBin === undefined) throw new Error('tsx binary not found under node_modules/.bin');
    const r = spawnSync(tsxBin, [join(SMOKE_DIR, 'compare.ts'), ...args], {
      cwd,
      encoding: 'utf8',
    });
    return { status: r.status, stderr: r.stderr, stdout: r.stdout };
  }
  it('exits 1 with no file arguments instead of printing zero matches', () => {
    const r = cli([], SMOKE_DIR);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/smoke compare: no output files given/);
    expect(r.stdout).not.toMatch(/outputs match/);
  });
  it('exits 1 naming an unknown flag, so a mistyped --expect=5 never turns the five-output check off', () => {
    const r = cli(['--expect=5', 'out/typescript/definition.json'], SMOKE_DIR);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/smoke compare: unknown flag --expect=5/);
  });
  it('takes a bare -- before the file as the end of the options, so the usage line runs as written', () => {
    const r = cli(['--', 'out/no-such-language/definition.json'], SMOKE_DIR);
    expect(r.status).toBe(1);
    expect(r.stderr).not.toMatch(/unknown flag/);
    expect(r.stderr).toMatch(/no-such-language\/definition\.json: missing/);
  });
  it('reads expected/ and out/ from the smoke directory when run from the repository root', () => {
    // The first path the CLI reports is under the smoke directory, never under the working directory: either the
    // golden (absent until it is seeded) or the named output, both resolved against SMOKE_DIR.
    const root = resolve(SMOKE_DIR, '..');
    const r = cli(['out/no-such-language/definition.json'], root);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(
      new RegExp(`^smoke compare: ${SMOKE_DIR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`),
    );
    expect(r.stderr).not.toContain(`${root}/out/`);
  });
});
