// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '../../../..');
const SRC = path.join(ROOT, 'packages/core/src');
const MEAS_DIR = path.join(ROOT, 'docs/measurements');

// A citation of a measurement names its status in the index's own words, so a reader can tell what
// the service has been asked from what a rule merely hopes: `measured (MEAS-n)` for a recorded
// row, `requested (MEAS-n)` for an open row whose request is written, `docs reading (MEAS-n)` for
// a rule that rests on the public documentation while the request waits. A sub-question letter
// (`MEAS-10d`) and a re-measurement row (`MEAS-3.r2`) are part of the citation.
const STATUS_CITATION = /(measured|requested|docs reading) \((MEAS-\d+(?:\.r\d+)?)[a-z0-9]*\)/g;

// The forms that may hold a MEAS id without a status word: a conditional clause that waits for a
// record, a string constant that names the row, and a path to a record file.
const UNTIL_CLAUSE = /until MEAS-\d+(?:\.r\d+)?[a-z0-9]* records/g;
const QUOTED_CONSTANT = /'MEAS-\d+(?:\.r\d+)?'/g;
const RECORD_PATH = /MEAS-\d+(?:\.r\d+)?\.md/g;

const ANY_CITATION = /MEAS-(\d+)(?:\.r\d+)?/g;

function indexStatusFrom(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of text.matchAll(
    /^\| (MEAS-\d+(?:\.r\d+)?) +\| .+ \| +(open|recorded|partial) +\|$/gm,
  )) {
    out.set(m[1], m[2]);
  }
  return out;
}

function indexStatus(): Map<string, string> {
  return indexStatusFrom(fs.readFileSync(path.join(MEAS_DIR, 'MEAS-INDEX.md'), 'utf8'));
}

// A `partial` row has a record whose Conclusion holds a NOT MEASURED cell: a cell it did measure is
// cited as measured, a cell it did not reach rests on the public documentation.
function allowedWords(status: string | undefined): string[] {
  if (status === 'recorded') return ['measured'];
  if (status === 'partial') return ['measured', 'docs reading'];
  return ['requested', 'docs reading'];
}

// The status citations whose word the index row does not allow.
function wrongWords(text: string, status: Map<string, string>): string[] {
  const bad: string[] = [];
  for (const m of text.matchAll(STATUS_CITATION)) {
    if (!allowedWords(status.get(m[2])).includes(m[1])) {
      bad.push(`'${m[0]}' but ${m[2]} is ${status.get(m[2])}`);
    }
  }
  return bad;
}

// The MEAS ids a line cites in none of the allowed forms (a bare `per MEAS-5`, `(MEAS-9)`).
function bareCitations(line: string): string[] {
  const rest = line
    .replace(STATUS_CITATION, '')
    .replace(UNTIL_CLAUSE, '')
    .replace(QUOTED_CONSTANT, '')
    .replace(RECORD_PATH, '');
  return [...rest.matchAll(ANY_CITATION)].map((m) => m[0]);
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) out.push(...sourceFiles(p));
    else if (f.name.endsWith('.ts')) out.push(p);
  }
  return out;
}

// Phrases that state a service behavior as established. Each is a claim the index row must back
// with the status `recorded`; while the row is open the text says `requested` or `docs reading`.
const OVERCLAIMS: RegExp[] = [
  /confirmed by MEAS-/,
  /MEAS-\d+[a-z0-9]* confirms/,
  /MEAS-\d+[a-z0-9]* records the API/,
  /\bmeasured, MEAS-/i,
  /\bMeasured, not published/,
  /\(measured\)/,
  /so the record is the citation/,
  // A present-tense verb of record after a bare citation ("MEAS-6 records the shape", "MEAS-8 measures
  // each function", "what MEAS-8 records") states a result the open row does not hold. "until MEAS-n
  // records ..." and "MEAS-n would record ..." are conditional and stay allowed.
  /(?<!until )MEAS-\d+[a-z0-9]* (records|lists|confirms|measures|states)\b/,
  /\bwhat MEAS-\d+[a-z0-9]* (records|lists|measures)\b/,
];

// Files whose citations are held to the three forms: the whole core source, and the rules table
// generated from the rule summaries in it.
const GRAMMAR_DOCS = ['docs/rules.md'];

describe('measurement citations', () => {
  const status = indexStatus();
  const files = sourceFiles(SRC);

  it('reads the index', () => {
    expect(status.size).toBeGreaterThanOrEqual(17);
  });

  it('a status citation uses the word the index row allows', () => {
    const bad: string[] = [];
    for (const file of files) {
      for (const w of wrongWords(fs.readFileSync(file, 'utf8'), status)) {
        bad.push(`${path.relative(ROOT, file)}: ${w}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('every MEAS id in the source and the rules table is cited in one of the three forms', () => {
    const bare: string[] = [];
    const targets = [...files, ...GRAMMAR_DOCS.map((r) => path.join(ROOT, r))];
    for (const file of targets) {
      fs.readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          for (const id of bareCitations(line)) {
            bare.push(`${path.relative(ROOT, file)}:${i + 1}: ${id}`);
          }
        });
    }
    expect(bare).toEqual([]);
  });

  it('no source text states an open measurement as established', () => {
    const hits: string[] = [];
    for (const file of files) {
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, i) => {
        for (const re of OVERCLAIMS) {
          if (re.test(line)) hits.push(`${path.relative(ROOT, file)}:${i + 1}: ${line.trim()}`);
        }
      });
    }
    expect(hits).toEqual([]);
  });

  it('the measurement README and the rules table state no open measurement as established', () => {
    const hits: string[] = [];
    for (const rel of ['docs/measurements/README.md', 'docs/rules.md', 'docs/limitations.md']) {
      const lines = fs.readFileSync(path.join(ROOT, rel), 'utf8').split('\n');
      lines.forEach((line, i) => {
        for (const re of OVERCLAIMS) {
          if (re.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim()}`);
        }
      });
    }
    expect(hits).toEqual([]);
  });

  it('the rules table carries the status word the index row allows', () => {
    const text = fs.readFileSync(path.join(ROOT, 'docs/rules.md'), 'utf8');
    expect(wrongWords(text, status)).toEqual([]);
  });

  it('every MEAS number cited in the source is an index row', () => {
    const unknown: string[] = [];
    for (const file of files) {
      for (const m of fs.readFileSync(file, 'utf8').matchAll(ANY_CITATION)) {
        if (!status.has(`MEAS-${m[1]}`)) unknown.push(`${path.relative(ROOT, file)}: ${m[0]}`);
      }
    }
    expect(unknown).toEqual([]);
  });

  it('flags a planted overclaim and passes the status form', () => {
    expect(OVERCLAIMS.some((re) => re.test('(MEAS-6 records the unrenamed shape)'))).toBe(true);
    expect(OVERCLAIMS.some((re) => re.test('carries what MEAS-8 records'))).toBe(true);
    expect(OVERCLAIMS.some((re) => re.test('refused until MEAS-9 records an acceptance'))).toBe(
      false,
    );
    expect(OVERCLAIMS.some((re) => re.test('the API accepts it, requested (MEAS-2)'))).toBe(false);
    expect(OVERCLAIMS.some((re) => re.test('this is confirmed by MEAS-1'))).toBe(true);
    expect(OVERCLAIMS.some((re) => re.test('this is requested (MEAS-1)'))).toBe(false);
    expect(allowedWords('open')).not.toContain('measured');
    expect(allowedWords('recorded')).toEqual(['measured']);
    expect(allowedWords('partial')).not.toContain('requested');
  });

  it('the positive grammar flags a bare citation through the scan path and passes the forms', () => {
    // Each planted line goes through the same function the scan above uses.
    expect(bareCitations('// per MEAS-5 the service accepts it')).toEqual(['MEAS-5']);
    expect(bareCitations('the shape is refused (MEAS-9)')).toEqual(['MEAS-9']);
    expect(bareCitations('a rename (MEAS-1b) brings it back')).toEqual(['MEAS-1']);
    expect(bareCitations('requested as MEAS-16 (docs/measurements)')).toEqual(['MEAS-16']);
    expect(bareCitations('requested, MEAS-16')).toEqual(['MEAS-16']);
    expect(bareCitations('the shape is refused, measured (MEAS-6)')).toEqual([]);
    expect(bareCitations('rests on docs, requested as (MEAS-15)')).toEqual(['MEAS-15']);
    expect(bareCitations('rests on docs reading (MEAS-15)')).toEqual([]);
    expect(bareCitations('requested (MEAS-17), measured (MEAS-10d)')).toEqual([]);
    expect(bareCitations('measured (MEAS-3.r2)')).toEqual([]);
    expect(bareCitations('every column is listed until MEAS-8 records otherwise')).toEqual([]);
    expect(bareCitations("export const BACKING = 'MEAS-9';")).toEqual([]);
    expect(bareCitations('// see docs/measurements/MEAS-13.md')).toEqual([]);
  });

  it('a wrong status word is flagged through the scan path', () => {
    const planted = indexStatusFrom(
      '| MEAS-1  | q | recorded |\n| MEAS-2  | q | open |\n| MEAS-2.r2  | q | recorded |\n',
    );
    expect(wrongWords('requested (MEAS-1)', planted)).toHaveLength(1);
    expect(wrongWords('measured (MEAS-2)', planted)).toHaveLength(1);
    expect(wrongWords('measured (MEAS-2.r2)', planted)).toEqual([]);
    expect(wrongWords('measured (MEAS-1) and requested (MEAS-2)', planted)).toEqual([]);
  });

  it('the index parser reads the re-measurement row form', () => {
    const rows = indexStatusFrom(
      '| MEAS-3  | q | recorded |\n| MEAS-3.r2  | q | open |\n| MEAS-4  | q | partial |\n',
    );
    expect(rows.get('MEAS-3')).toBe('recorded');
    expect(rows.get('MEAS-3.r2')).toBe('open');
    expect(rows.get('MEAS-4')).toBe('partial');
  });

  it('every index row has a record or a request file', () => {
    const missing: string[] = [];
    for (const id of status.keys()) {
      const record = path.join(MEAS_DIR, `${id}.md`);
      const request = path.join(MEAS_DIR, 'requests', `${id}.request.json`);
      if (!fs.existsSync(record) && !fs.existsSync(request)) missing.push(id);
    }
    expect(missing).toEqual([]);
  });

  it('the limitations page names exactly the open measurement rows', () => {
    const page = fs.readFileSync(path.join(ROOT, 'docs/limitations.md'), 'utf8');
    const clause = /[;.] ([^;.|]*\b(?:is|are) open)\b/.exec(
      page.slice(page.indexOf('MEAS-INDEX.md')),
    );
    expect(clause).not.toBeNull();
    const opening = clause![1].slice(clause![1].lastIndexOf(' and ') + 5);
    const named = new Set<string>();
    for (const m of opening.matchAll(/MEAS-(\d+)(?: to -(\d+))?/g)) {
      const last = Number(m[2] ?? m[1]);
      for (let n = Number(m[1]); n <= last; n++) named.add(`MEAS-${n}`);
    }
    const open = [...status].filter(([, s]) => s === 'open').map(([id]) => id);
    expect([...named].sort()).toEqual(open.sort());
  });

  it('the limitations page names exactly the partial measurement rows', () => {
    const page = fs.readFileSync(path.join(ROOT, 'docs/limitations.md'), 'utf8');
    const clause = /[;.] ([^;.|]*\bpartially \(([^)]*)\))/.exec(
      page.slice(page.indexOf('MEAS-INDEX.md')),
    );
    expect(clause).not.toBeNull();
    const named = [...clause![2].matchAll(/MEAS-\d+/g)].map((m) => m[0]);
    const partial = [...status].filter(([, s]) => s === 'partial').map(([id]) => id);
    expect(named.sort()).toEqual(partial.sort());
  });
});
