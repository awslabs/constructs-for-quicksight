// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ResourceType } from '../../src/constructs/resource';

const repoRoot = join(__dirname, '..', '..', '..', '..');
const read = (name: string): string => readFileSync(join(repoRoot, name), 'utf8');

interface Table {
  readonly header: string[];
  readonly rows: string[][];
}

/** The cells of one pipe-table line, without the outer pipes and with the surrounding blanks trimmed. */
function cellsOf(line: string): string[] {
  return line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((cell) => cell.trim());
}

/** The first pipe table whose header row has a cell for which `isHeader` holds. */
function tableWith(text: string, isHeader: (cell: string) => boolean): Table {
  const lines = text.split('\n');
  const start = lines.findIndex(
    (line, index) =>
      line.trimStart().startsWith('|') &&
      /^\|?[\s:|-]+\|?$/.test(lines[index + 1] ?? '') &&
      cellsOf(line).some(isHeader),
  );
  if (start < 0) throw new Error('no table with the wanted header');
  const rows: string[][] = [];
  for (let i = start + 2; i < lines.length && lines[i].trimStart().startsWith('|'); i++) {
    rows.push(cellsOf(lines[i]));
  }
  return { header: cellsOf(lines[start]), rows };
}

/** A cell with its backticks removed. */
const bare = (cell: string): string => cell.replace(/`/g, '');

const bareResourceType = (cell: string): boolean => bare(cell) === 'ResourceType';
const mentionsResourceType = (cell: string): boolean => /resourcetype/i.test(bare(cell));
const concepts = (): Table => tableWith(read('docs/concepts.md'), mentionsResourceType);
const coreReadme = (): Table => tableWith(read('packages/core/README.md'), mentionsResourceType);

describe('the resource tables in the docs', () => {
  const values = Object.values(ResourceType) as string[];
  const members = Object.keys(ResourceType);

  test('the construct exports eleven resource types', () => {
    expect(values).toHaveLength(11);
    expect(members).toHaveLength(11);
  });

  test('docs/concepts.md lists every resource type value, in the enum order', () => {
    const { rows } = concepts();
    expect(rows.map((row) => bare(row[0]))).toEqual(values);
  });

  test('the core README lists every resource type with its member name, in the enum order', () => {
    const { rows } = coreReadme();
    expect(rows.map((row) => bare(row[0]))).toEqual(values);
    expect(rows.map((row) => bare(row[1]))).toEqual(members);
  });

  test('the two tables do not share the bare header ResourceType', () => {
    for (const table of [concepts(), coreReadme()]) {
      expect(table.header.filter(bareResourceType)).toEqual([]);
    }
  });

  test('the concepts table says its first column is the value manifest.json carries', () => {
    expect(bare(concepts().header[0])).toBe('resourceType in manifest.json');
  });

  test('the core README says its second column holds the member names', () => {
    expect(bare(coreReadme().header[1])).toBe('ResourceType member');
  });

  test('the core README names the relation between a member and its value', () => {
    expect(read('packages/core/README.md')).toMatch(/ResourceType\.DATA_SOURCE[^.]*'DataSource'/);
  });

  test('the table reader rejects a table that lacks a row (planted control)', () => {
    const lines = ['| `ResourceType` | Class |', '| --- | --- |', '| `Topic` | `Topic` |', ''];
    const table = tableWith(lines.join('\n'), bareResourceType);
    expect(table.rows.map((row) => bare(row[0]))).not.toEqual(values);
    expect(table.rows).toHaveLength(1);
  });
});
