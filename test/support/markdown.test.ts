// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { fencesOf, flat, sectionOf, subsectionOf } from './markdown';

// The readers of test/support/markdown.ts cut a document at its headings and fences. These tests run them on a planted document.

const doc = [
  '# Title',
  '',
  'intro',
  '',
  '## Alpha',
  '',
  'alpha text',
  '',
  '### First',
  '',
  'one',
  '',
  '### Second',
  '',
  'two',
  '',
  '## Beta',
  '',
  'beta text',
  '',
].join('\n');

describe('the markdown readers of the release tests', () => {
  test('a section runs to the next heading of its level, the last one to the end, and a heading that is not there gives the empty string (planted control)', () => {
    expect(sectionOf(doc, 'Alpha')).toBe(
      'Alpha\n\nalpha text\n\n### First\n\none\n\n### Second\n\ntwo\n',
    );
    expect(sectionOf(doc, 'Beta')).toBe('Beta\n\nbeta text\n');
    expect(sectionOf(doc, 'Gamma')).toBe('');
    // The title is a heading of the first level and is no section.
    expect(sectionOf(doc, 'Title')).toBe('');
  });

  test('a subsection runs to the next heading of the third level, the last one to the end of its section, and a heading that is not there gives the empty string', () => {
    const alpha = sectionOf(doc, 'Alpha');
    expect(subsectionOf(alpha, 'First')).toBe('First\n\none\n');
    expect(subsectionOf(alpha, 'Second')).toBe('Second\n\ntwo\n');
    expect(subsectionOf(alpha, 'Third')).toBe('');
    // A subsection is found in the section it is asked of and in no other.
    expect(subsectionOf(sectionOf(doc, 'Beta'), 'First')).toBe('');
  });

  test('white space of any run is one space, so that a wrapped sentence is one string', () => {
    expect(flat('a\n  b\t\tc   d')).toBe('a b c d');
    expect(flat('')).toBe('');
  });

  test('every fenced block is read whatever language its fence names, and the text between the fences is none (planted control)', () => {
    const text = [
      'before',
      '```sh',
      'echo one',
      '```',
      'between',
      '```',
      'plain',
      '```',
      '```ts-node',
      'two lines',
      'of code',
      '```',
      'after',
      '',
    ].join('\n');
    expect(fencesOf(text)).toEqual(['echo one\n', 'plain\n', 'two lines\nof code\n']);
    expect(fencesOf('no fence here')).toEqual([]);
  });
});
