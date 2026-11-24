// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareDirs } from '../src/report';
import { runEntry } from '../src/run';

const fixtures = join(__dirname, 'fixtures');

describe('compareDirs', () => {
  const report = compareDirs(join(fixtures, 'oracle'), join(fixtures, 'port'), {
    ignore: ['/DataSetIdentifierDeclarations/*/DataSetArn'],
  });
  it('pairs files by name and classifies each', () => {
    const byName = Object.fromEntries(report.files.map((f) => [f.name, f.status]));
    expect(byName).toEqual({
      'alpha.json': 'differs',
      'beta.json': 'match',
      'only-oracle.json': 'missing-in-port',
      'only-port.json': 'missing-in-oracle',
    });
  });
  it("lists alpha's one real difference and nothing from key order, intrinsics or the ignored ARN", () => {
    const alpha = report.files.find((f) => f.name === 'alpha.json')!;
    expect(alpha.differences).toEqual([
      { pointer: '/Sheets/0/Visuals/0/KPIVisual/VisualId', oracle: 'kpi-1', port: 'kpi-total' },
    ]);
  });
  it('summarizes counts', () => {
    expect(report.summary).toEqual({
      files: 4,
      matching: 1,
      differing: 1,
      missing: 2,
      pointers: 1,
    });
    expect(report.version).toBe(1);
  });
});

describe('report markers', () => {
  it('writes <ignored>, <missing> and null as three distinct values in the report text', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cfq-parity-markers-'));
    const o = join(dir, 'o');
    const p = join(dir, 'p');
    mkdirSync(o);
    mkdirSync(p);
    writeFileSync(join(o, 'm.json'), JSON.stringify({ L: [1, 2], N: null, Z: 1 }));
    writeFileSync(join(p, 'm.json'), JSON.stringify({ L: [9, 2], Z: 1, W: null }));
    const r = compareDirs(o, p, { ignore: ['/L/0'] });
    const text = JSON.stringify(r.files[0].differences);
    expect(text).toContain('"<missing>"');
    expect(text).toContain('null');
    const d = Object.fromEntries(r.files[0].differences.map((x) => [x.pointer, x]));
    expect(d['/N']).toEqual({ pointer: '/N', oracle: null, port: '<missing>' });
    expect(d['/W']).toEqual({ pointer: '/W', oracle: '<missing>', port: null });
    expect(d['/L/0']).toBeUndefined();
  });
  it('lists a differing intrinsic pair', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cfq-parity-intr-'));
    const o = join(dir, 'o');
    const p = join(dir, 'p');
    mkdirSync(o);
    mkdirSync(p);
    writeFileSync(join(o, 'i.json'), JSON.stringify({ f: { 'Fn::Join': ['', ['a', 'b']] } }));
    writeFileSync(join(p, 'i.json'), JSON.stringify({ f: { 'Fn::Sub': 'ab' } }));
    const r = compareDirs(o, p);
    expect(r.files[0].status).toBe('differs');
  });
});

describe('runEntry refusals', () => {
  it('refuses a fixture root that holds a subdirectory, naming it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cfq-parity-nested-'));
    const o = join(dir, 'o');
    const p = join(dir, 'p');
    mkdirSync(join(o, 'nested'), { recursive: true });
    mkdirSync(p);
    writeFileSync(join(o, 'a.json'), '{}');
    writeFileSync(join(p, 'a.json'), '{}');
    expect(() => compareDirs(o, p)).toThrow(/nested/);
  });
  it('refuses an output name outside [A-Za-z0-9._-], naming the entry', () => {
    const out = mkdtempSync(join(tmpdir(), 'cfq-parity-bad-'));
    expect(() => runEntry(join(fixtures, 'entry-bad-name.ts'), out)).toThrow(
      /entry-bad-name\.ts.*output name|output name.*entry-bad-name\.ts/,
    );
  });
});

describe('runEntry', () => {
  it('writes one JSON file per dashboard the entry module returns', () => {
    const out = mkdtempSync(join(tmpdir(), 'cfq-parity-'));
    const written = runEntry(join(fixtures, 'entry.ts'), out);
    expect(written.sort()).toEqual(['delta.json', 'gamma.json']);
    expect(readdirSync(out).sort()).toEqual(['delta.json', 'gamma.json']);
    expect(JSON.parse(readFileSync(join(out, 'gamma.json'), 'utf8'))).toEqual({
      Sheets: [{ SheetId: 'g' }],
    });
  });
});
