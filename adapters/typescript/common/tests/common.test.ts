// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { QsType, type TableSchema } from '@cfq/core';
import { canonicalOrder, PACKAGE_NAME, toJSON, UnmappedColumnTypeError } from '../src';

describe('UnmappedColumnTypeError', () => {
  it('carries the message and the three fields', () => {
    const err = new UnmappedColumnTypeError('orders', 'payload', 'bytea');
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('UnmappedColumnTypeError');
    expect([err.table, err.column, err.ormType]).toEqual(['orders', 'payload', 'bytea']);
    expect(err.message).toBe(
      'unmapped column type: table "orders", column "payload", source type "bytea"',
    );
  });
});

describe('canonicalOrder', () => {
  it('puts the primary key first in key order, then the rest sorted by name', () => {
    expect(canonicalOrder(['weight_kg', 'sku', 'id', 'in_stock', 'status'], ['id'])).toEqual([
      'id',
      'in_stock',
      'sku',
      'status',
      'weight_kg',
    ]);
  });

  it('ignores a key name that is not among the names', () => {
    expect(canonicalOrder(['b', 'a'], ['ghost', 'a'])).toEqual(['a', 'b']);
  });

  it('keeps a repeated key name once', () => {
    expect(canonicalOrder(['a', 'b'], ['a', 'a'])).toEqual(['a', 'b']);
  });

  it('keeps a composite key in key order, not name order', () => {
    expect(canonicalOrder(['b', 'a', 'tenant_id', 'item_id'], ['tenant_id', 'item_id'])).toEqual([
      'tenant_id',
      'item_id',
      'a',
      'b',
    ]);
  });

  it('sorts ordinally by UTF-16 code unit: uppercase, underscore, lowercase, then non-ASCII', () => {
    // Z is 0x5A, _ is 0x5F, a is 0x61, é is U+00E9. A case-folding or locale-aware sort fails this.
    expect(canonicalOrder(['écart', 'Zeta', 'alpha', '_under'], [])).toEqual([
      'Zeta',
      '_under',
      'alpha',
      'écart',
    ]);
  });

  it('compares UTF-16 code units, not code points', () => {
    // U+1F600 is a surrogate pair (D83D DE00) in UTF-16, so by code unit it sorts before U+FF5E (one
    // code unit); by code point U+FF5E would come first. Code-unit order is what Java's compareTo
    // and .NET's StringComparer.Ordinal produce, so a code-point compare
    // (Array.from(s).map(codePointAt)) fails this and the emoji-before-ligature pair.
    const pair = String.fromCodePoint(0x1f600);
    const single = String.fromCharCode(0xff5e);
    expect(canonicalOrder([single, pair], [])).toEqual([pair, single]);
    expect(canonicalOrder(['ﬁll_pct', '📦_count'], [])).toEqual(['📦_count', 'ﬁll_pct']);
  });
});

describe('toJSON', () => {
  const schema: TableSchema = {
    name: 'order_lines',
    columns: [
      { name: 'order_id', qsType: QsType.INTEGER, nullable: false },
      { name: 'line_no', qsType: QsType.INTEGER, nullable: false, description: 'position' },
    ],
    primaryKey: ['order_id', 'line_no'],
    provenance: { adapter: PACKAGE_NAME, source: 'order_lines' },
  };

  it('emits the wire form in the fixed key order', () => {
    const wire = toJSON(schema);
    expect(Object.keys(wire)).toEqual(['name', 'columns', 'primaryKey', 'provenance']);
    // The wire key is qsType, the jsii member's name, never type.
    expect(Object.keys(wire.columns[1])).toEqual(['name', 'qsType', 'nullable', 'description']);
    expect(wire).toEqual({
      name: 'order_lines',
      columns: [
        { name: 'order_id', qsType: 'INTEGER', nullable: false },
        { name: 'line_no', qsType: 'INTEGER', nullable: false, description: 'position' },
      ],
      primaryKey: ['order_id', 'line_no'],
      provenance: { adapter: '@cfq/adapter-common', source: 'order_lines' },
    });
    expect(JSON.parse(JSON.stringify(wire))).toEqual(wire);
  });

  it('omits an empty primaryKey and an absent provenance', () => {
    const wire = toJSON({
      name: 'events',
      columns: [{ name: 'at', qsType: QsType.DATETIME, nullable: true }],
    });
    expect(wire).toEqual({
      name: 'events',
      columns: [{ name: 'at', qsType: 'DATETIME', nullable: true }],
    });
  });

  it('writes an unset nullable as true', () => {
    // nullable is always written, and unset means nullable.
    const wire = toJSON({ name: 't', columns: [{ name: 'x', qsType: QsType.STRING }] });
    expect(wire.columns[0]).toEqual({ name: 'x', qsType: 'STRING', nullable: true });
  });

  it('omits an empty description', () => {
    // An empty description is omitted, so an ORM that reports a comment as '' and one that reports
    // none give one byte sequence. A one-character description is written.
    const wire = toJSON({
      name: 't',
      columns: [
        { name: 'x', qsType: QsType.STRING, nullable: true, description: '' },
        { name: 'y', qsType: QsType.STRING, nullable: true, description: 'c' },
      ],
    });
    expect(wire.columns[0]).toEqual({ name: 'x', qsType: 'STRING', nullable: true });
    expect(wire.columns[1]).toEqual({
      name: 'y',
      qsType: 'STRING',
      nullable: true,
      description: 'c',
    });
    expect(JSON.stringify(wire)).not.toContain('"description":""');
  });

  it('writes raw UTF-8 and no HTML escaping', () => {
    // The wire writer is JSON.stringify over toJSON's output: non-ASCII as raw UTF-8 (never a
    // backslash-u escape), <, > and & as themselves, a control character as the lowercase-hex
    // escape (U+001F here; the expected six characters are assembled from a backslash and the text
    // u001f so no backslash-u sequence sits in this source), the no-break space U+00A0 raw, the
    // fixed key order, compact. The other adapters' writers produce the same bytes.
    const wire = toJSON({
      name: 'u',
      columns: [
        { name: '📦_count', qsType: QsType.INTEGER, nullable: true },
        { name: 'ﬁll_pct', qsType: QsType.DECIMAL, nullable: true },
        {
          name: 'a<b&c',
          qsType: QsType.STRING,
          nullable: true,
          description: 'x' + String.fromCharCode(0x1f) + String.fromCharCode(0xa0) + 'y',
        },
      ],
    });
    expect(JSON.stringify(wire)).toBe(
      '{"name":"u","columns":[{"name":"📦_count","qsType":"INTEGER","nullable":true},' +
        '{"name":"ﬁll_pct","qsType":"DECIMAL","nullable":true},' +
        '{"name":"a<b&c","qsType":"STRING","nullable":true,"description":"x' +
        '\\' +
        'u001f' +
        String.fromCharCode(0xa0) +
        'y"}]}',
    );
  });
});

describe('repository files', () => {
  // The forbidden names are assembled from parts so this file does not name them itself.
  const forbiddenScript = ['scripts/', 've', 'nue-pyadapter.sh'].join('');
  const forbiddenPaths = [['/opt/', 'fix-', 've', 'nue'].join(''), ['/opt/', 'la', 'ne-'].join('')];

  // Returns one message per offending file: a tracked file with the forbidden script name, or a
  // tracked file whose content names a forbidden path. Content is read through `read`.
  function offenders(files: string[], read: (file: string) => Buffer): string[] {
    const found: string[] = [];
    for (const file of files) {
      if (file === forbiddenScript) {
        found.push(`${file}: forbidden file`);
        continue;
      }
      const bytes = read(file);
      if (bytes.includes(0)) continue;
      const text = bytes.toString('utf8');
      for (const needle of forbiddenPaths) {
        if (text.includes(needle)) found.push(`${file}: names ${needle}`);
      }
    }
    return found;
  }

  it('flags a planted forbidden file and a planted forbidden path (control)', () => {
    const planted = new Map<string, string>([
      [forbiddenScript, '#!/bin/sh\n'],
      ['docs/a.md', `run ${forbiddenPaths[0]}/x\n`],
      ['docs/b.md', `see ${forbiddenPaths[1]}3/y\n`],
      ['docs/clean.md', 'nothing here\n'],
    ]);
    const found = offenders([...planted.keys()], (f) => Buffer.from(planted.get(f) ?? ''));
    expect(found).toEqual([
      `${forbiddenScript}: forbidden file`,
      `docs/a.md: names ${forbiddenPaths[0]}`,
      `docs/b.md: names ${forbiddenPaths[1]}`,
    ]);
  });

  it('tracks no helper script and no file naming a host-local run path', () => {
    const toplevel = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: __dirname,
      encoding: 'utf8',
    });
    const root = toplevel.trim();
    const listing = execFileSync('git', ['ls-files', '-z'], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    const tracked = listing.split('\0').filter((name) => name !== '');
    expect(tracked.length).toBeGreaterThan(100);
    expect(tracked).toContain('scripts/release-check.sh');
    expect(offenders(tracked, (f) => readFileSync(join(root, f)))).toEqual([]);
  });
});
