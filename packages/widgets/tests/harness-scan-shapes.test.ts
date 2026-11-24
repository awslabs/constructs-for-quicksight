// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * The vm harness holds neither of the two code shapes a static security scanner reports in it.
 *
 * tests/harness.ts runs the formula page's inline script under node:vm. A scanner that reads it like any other
 * tracked file reports two shapes, although neither line handles untrusted input:
 *
 * - the filename label passed to vm.runInContext alongside the page's script text holds a script tag. vm prints the
 *   label only in stack traces, so plain words do the same job;
 * - the location stand-in is built by copying properties onto an empty-prototype object. An object literal with a
 *   null prototype builds the same object.
 *
 * The scanner is not a dependency of this repository, so these rows read the harness as text and check the two
 * lines directly. They need no browser and no node_modules beyond the test runner.
 *
 * What they do not cover: other scanner rules, and other files. The scan itself decides those.
 */
const HARNESS = path.join(__dirname, 'harness.ts');

/** The filename option of a vm.runInContext call, as written in the source. */
const VM_FILENAME_LABEL = /runInContext\([^;]*?\{\s*filename:\s*(["'`])(.*?)\1/g;

const vmLabels = (text: string): string[] =>
  Array.from(text.matchAll(VM_FILENAME_LABEL), (match) => match[2]);

/** The lines that are code: comment lines, one of which names the copying call, are left out. */
const codeLines = (text: string): string[] =>
  text.split('\n').filter((line) => {
    const t = line.trimStart();
    return !(t.startsWith('//') || t.startsWith('/*') || t.startsWith('*'));
  });

const markupLabels = (text: string): string[] =>
  vmLabels(text).filter((label) => label.includes('<') || label.includes('>'));

const copiesProperties = (text: string): string[] =>
  codeLines(text)
    .filter((line) => line.includes('Object.assign('))
    .map((line) => line.trim());

describe('the harness gives vm a plain-text label', () => {
  const source = fs.readFileSync(HARNESS, 'utf8');

  test('every vm filename label in the harness is plain text', () => {
    const labels = vmLabels(source);
    expect(labels.length).toBeGreaterThan(0);
    expect(markupLabels(source)).toEqual([]);
  });

  test('control: the detector finds a label that holds a script tag', () => {
    const planted = `vm.runInContext(script, context, { filename: '<script>page' });`;
    expect(vmLabels(planted)).toEqual(['<script>page']);
    expect(markupLabels(planted)).toEqual(['<script>page']);
  });

  test('control: the detector reads a label that follows other options on a later line', () => {
    const planted = `vm.runInContext(script, context, {\n    filename: "a > b",\n  });`;
    expect(markupLabels(planted)).toEqual(['a > b']);
  });
});

describe('the location stand-in is a literal', () => {
  const source = fs.readFileSync(HARNESS, 'utf8');

  test('the harness still builds a location stand-in, so this row checks something', () => {
    expect(source).toMatch(/strictObject\(\s*'location'/);
  });

  test('the stand-in has a null prototype from the literal and nothing is built by copying properties', () => {
    expect(source).toContain('__proto__: null');
    expect(copiesProperties(source)).toEqual([]);
  });

  test('control: the detector finds a copy onto an empty-prototype object and ignores a comment that names it', () => {
    const planted = [
      '// builds nothing with Object.assign( here',
      '  * and not with Object.assign( in a doc comment',
      `const loc = Object.assign(Object.create(null), { search });`,
    ].join('\n');
    expect(copiesProperties(planted)).toEqual([
      'const loc = Object.assign(Object.create(null), { search });',
    ]);
  });
});
