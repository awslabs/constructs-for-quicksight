// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '../../../..');
const MEAS_DIR = path.join(ROOT, 'docs/measurements');

// One table row of MEAS-INDEX.md. The file is prettier-formatted, so every column is padded with
// spaces to the width of its longest cell. The id is MEAS-<n>, or MEAS-<n>.r<k> for a
// re-measurement of that question.
const INDEX_ROW = /^\| (MEAS-\d+(?:\.r\d+)?) +\| .+ \| +(open|recorded|partial) +\|$/gm;
const ROW_LINE = new RegExp(INDEX_ROW.source);

function indexRows(text: string): Array<{ id: string; status: string }> {
  return Array.from(text.matchAll(INDEX_ROW)).map((m) => ({ id: m[1], status: m[2] }));
}

// The question cell of each index row, by id.
function indexQuestions(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of text.matchAll(/^\| (MEAS-\d+(?:\.r\d+)?) +\| (.+?) +\| /gm)) {
    out.set(m[1], m[2]);
  }
  return out;
}

// A table line that names a measurement but is not a row indexRows reads (a status typo, an id such
// as MEAS-4b): indexRows drops it silently, so the test below names it.
function unparsedRows(text: string): string[] {
  return text.split('\n').filter((l) => l.startsWith('| MEAS-') && !ROW_LINE.test(l));
}

// The sub-question letters an index question names: "(a)", "(e1, e2)", "(a-d)" or "(a to d)". A range expands; the letter of a token
// such as e1 is its first character.
export function questionLetters(question: string): string[] {
  const letters = new Set<string>();
  for (const group of question.matchAll(/\(([a-z]\d*(?:(?:, | to |-)[a-z]\d*)*)\)/g)) {
    const parts = group[1].split(/(, | to |-)/);
    for (let i = 0; i < parts.length; i += 2) {
      const from = parts[i][0];
      letters.add(from);
      const joiner = parts[i + 1];
      if ((joiner === ' to ' || joiner === '-') && parts[i + 2] !== undefined) {
        for (let c = from.charCodeAt(0); c <= parts[i + 2].charCodeAt(0); c += 1) {
          letters.add(String.fromCharCode(c));
        }
      }
    }
  }
  return [...letters];
}

// The letters a Conclusion line leads with: "a, v2.", "a to d, v3.", "b1, b2, b3.", "e1." A line that leads with anything else (a
// numbered item, a sentence) answers no lettered sub-question.
function conclusionLeads(conclusion: string): Array<{ letters: string[]; line: string }> {
  const out: Array<{ letters: string[]; line: string }> = [];
  for (const line of conclusion.split('\n')) {
    const lead = line.match(/^([a-z]\d*(?:(?:, | to )[a-z]\d*)*)(?:, v[23])?\./);
    if (!lead) continue;
    const letters = new Set<string>();
    const parts = lead[1].split(/(, | to )/);
    for (let i = 0; i < parts.length; i += 2) {
      letters.add(parts[i][0]);
      if (parts[i + 1] === ' to ' && parts[i + 2] !== undefined) {
        for (let c = parts[i][0].charCodeAt(0); c <= parts[i + 2][0].charCodeAt(0); c += 1) {
          letters.add(String.fromCharCode(c));
        }
      }
    }
    out.push({ letters: [...letters], line });
  }
  return out;
}

const VERDICT =
  /\b(ACCEPTED|REJECTED)\b|NOT MEASURED|\b(accepts?|accepted|refuses|refused|rejected)\b/i;
const REQUEST_ID =
  /RequestIds?\b[^\n]*`[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`/;
// An answer line of the Response section: it leads with a sub-question token ("a.", "b1, b2.", "a-string, v2.", "3.") or is the
// single unlettered answer, and it states ACCEPTED or REJECTED.
const ANSWER_LINE =
  /^(?:[a-z0-9][\w-]*(?:(?:, | to )[a-z0-9][\w-]*)*\. )(?=.*\b(?:ACCEPTED|REJECTED)\b)/;

/**
 * What a record has to carry, one problem per missing piece: every answer line of the Response section names a service RequestId
 * (a bare word "measured" is not one); every sub-question letter the index names has a Conclusion line that leads with it and states
 * a verdict; an index row marked `partial` has a NOT MEASURED line in its Conclusion, and one marked `recorded` has none.
 */
export function recordProblems(
  id: string,
  question: string,
  status: string,
  text: string,
): string[] {
  const problems: string[] = [];
  const response = text.split('## Response')[1]?.split('## Date')[0] ?? '';
  for (const line of response.split('\n')) {
    if (ANSWER_LINE.test(line) && !REQUEST_ID.test(line)) {
      problems.push(`${id}: an answer line names no RequestId: ${line.slice(0, 60)}`);
    }
  }
  if (!REQUEST_ID.test(response)) problems.push(`${id}: the Response names no RequestId`);
  const conclusion = text.split('## Conclusion')[1] ?? '';
  const leads = conclusionLeads(conclusion);
  for (const letter of questionLetters(question)) {
    const lines = leads.filter((l) => l.letters.includes(letter));
    if (lines.length === 0) {
      problems.push(`${id}: no Conclusion line leads with sub-question ${letter}`);
    } else if (!lines.some((l) => VERDICT.test(l.line))) {
      problems.push(`${id}: the Conclusion line for sub-question ${letter} states no verdict`);
    }
  }
  const hasOpenCell = /NOT MEASURED/.test(conclusion);
  if (status === 'partial' && !hasOpenCell) {
    problems.push(`${id}: marked partial but the Conclusion has no NOT MEASURED line`);
  }
  if (status === 'recorded' && hasOpenCell) {
    problems.push(`${id}: marked recorded but the Conclusion has a NOT MEASURED line`);
  }
  return problems;
}

function baseId(id: string): string {
  return id.replace(/\.r\d+$/, '');
}

function citedIds(dir: string): Set<string> {
  const ids = new Set<string>();
  const walk = (d: string) => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name);
      if (f.isDirectory()) {
        walk(p);
      } else if (f.name.endsWith('.ts')) {
        for (const m of fs.readFileSync(p, 'utf8').matchAll(/MEAS-(\d+)/g)) {
          ids.add(`MEAS-${m[1]}`);
        }
      }
    }
  };
  walk(dir);
  return ids;
}

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) {
      out.push(...filesUnder(p));
    } else {
      out.push(p);
    }
  }
  return out;
}

// A letter is one lowercase letter, then digits (b1) or a hyphenated word (a-string).
const LETTER = /^[a-z](\d+|-[a-z]+)?$/;

// The shape rules of the README's "Request files": a question with no letters and one form is one
// object; a lettered question is an array whose objects all carry a letter; a question with no
// letters asked in both forms is an array of two objects carrying only `form`; a letter and form
// pair appears once.
function shapeProblems(body: unknown): string[] {
  const problems: string[] = [];
  const items = Array.isArray(body) ? body : [body];
  const seen = new Set<string>();
  let lettered = 0;
  const forms: string[] = [];
  items.forEach((item, i) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      problems.push(`item ${i} is not an object`);
      return;
    }
    const o = item as Record<string, unknown>;
    if (typeof o.AwsAccountId !== 'string') problems.push(`item ${i} has no AwsAccountId`);
    if ('letter' in o) {
      lettered += 1;
      if (typeof o.letter !== 'string' || !LETTER.test(o.letter)) {
        problems.push(`item ${i} has the letter ${JSON.stringify(o.letter)}`);
      }
    }
    if ('form' in o) {
      if (o.form !== 'v2' && o.form !== 'v3') {
        problems.push(`item ${i} has the form ${JSON.stringify(o.form)}`);
      } else {
        forms.push(o.form);
      }
    }
    const key = `${String(o.letter)}/${String(o.form)}`;
    if (seen.has(key)) problems.push(`item ${i} repeats the letter and form pair ${key}`);
    seen.add(key);
  });
  if (!Array.isArray(body)) {
    if (lettered > 0 || forms.length > 0) {
      problems.push('a single object carries no letter or form');
    }
    return problems;
  }
  if (lettered > 0 && lettered !== items.length) {
    problems.push('some objects carry a letter and some do not');
  }
  if (lettered === 0 && forms.slice().sort().join(',') !== 'v2,v3') {
    problems.push('an array with no letters holds exactly one v2 and one v3 object');
  }
  return problems;
}

// The documentation placeholder account ids, read from the one place the scrub check lists them.
function placeholderIds(): string[] {
  const text = fs.readFileSync(path.join(ROOT, 'scripts/scrub-check.sh'), 'utf8');
  const m = text.match(/^PLACEHOLDERS='([0-9|]+)'/m);
  if (!m) throw new Error("scripts/scrub-check.sh has no PLACEHOLDERS='...' line");
  return m[1].split('|');
}

function strayAccountIds(text: string, allowed: string[]): string[] {
  return (text.match(/\b[0-9]{12}\b/g) ?? []).filter((id) => !allowed.includes(id));
}

describe('measurement records', () => {
  const index = fs.readFileSync(path.join(MEAS_DIR, 'MEAS-INDEX.md'), 'utf8');
  const rows = indexRows(index);
  const ids = rows.map((r) => r.id);

  it('reads a padded index row and a re-measurement row, and refuses a status outside open and recorded', () => {
    expect(indexRows('| MEAS-99  | q | c | open   |')).toEqual([{ id: 'MEAS-99', status: 'open' }]);
    expect(indexRows('| MEAS-99.r2 | q | c | recorded |')).toEqual([
      { id: 'MEAS-99.r2', status: 'recorded' },
    ]);
    expect(indexRows('| MEAS-99 | q | c | pending |')).toEqual([]);
  });

  it('names an index line it cannot read as a row', () => {
    const pending = '| MEAS-99 | q | c | pending |';
    const lettered = '| MEAS-4b | q | c | open |';
    const header = '| id | question | cited by | status |';
    expect(unparsedRows(pending)).toEqual([pending]);
    expect(unparsedRows(lettered)).toEqual([lettered]);
    expect(unparsedRows(`| MEAS-99 | q | c | open |\n${header}`)).toEqual([]);
  });

  it('every index line that names a measurement is a row', () => {
    expect(unparsedRows(index)).toEqual([]);
  });

  it('the index lists at least the first eleven questions', () => {
    expect(ids).toEqual(
      expect.arrayContaining(Array.from({ length: 11 }, (_, i) => `MEAS-${i + 1}`)),
    );
  });

  it('a re-measurement row sits beside its original row', () => {
    for (const id of ids) {
      expect(ids).toContain(baseId(id));
    }
  });

  it('every id cited in src/dataprep, src/rules, src/constructs or src/expr is in the index', () => {
    // A directory that does not exist contributes no ids, so the row judges whichever of the
    // trees are present.
    const cited = new Set<string>();
    for (const tree of ['dataprep', 'rules', 'constructs', 'expr']) {
      const abs = path.resolve(__dirname, '../../src', tree);
      if (fs.existsSync(abs)) {
        for (const id of citedIds(abs)) cited.add(id);
      }
    }
    for (const id of cited) {
      expect(ids).toContain(id);
    }
  });

  it('every request body file is an index row (no untracked question)', () => {
    const stems = fs
      .readdirSync(path.join(MEAS_DIR, 'requests'))
      .filter((f) => f.endsWith('.request.json'))
      .map((f) => f.replace(/\.request\.json$/, ''));
    expect(stems.length).toBeGreaterThan(0);
    for (const stem of stems) {
      expect(ids).toContain(stem);
    }
  });

  it('every question has a request body file', () => {
    for (const id of ids) {
      const body = path.join(MEAS_DIR, 'requests', `${baseId(id)}.request.json`);
      expect(fs.existsSync(body)).toBe(true);
    }
  });

  it('flags a request body that breaks the shape rules and passes the shapes the README allows', () => {
    const acct = { AwsAccountId: 'x' };
    expect(shapeProblems(acct)).toEqual([]);
    const a = { ...acct, letter: 'a' };
    expect(shapeProblems([a, { ...acct, letter: 'b1' }])).toEqual([]);
    const v2 = { ...acct, letter: 'a-string', form: 'v2' };
    expect(shapeProblems([v2, { ...v2, form: 'v3' }])).toEqual([]);
    const formV2 = { ...acct, form: 'v2' };
    expect(shapeProblems([formV2, { ...acct, form: 'v3' }])).toEqual([]);
    expect(shapeProblems({ ...acct, letter: 'a' })).not.toEqual([]);
    expect(shapeProblems([a, { ...acct }])).not.toEqual([]);
    expect(shapeProblems([{ ...acct, letter: 'A' }])).not.toEqual([]);
    expect(shapeProblems([{ ...acct, letter: 'a', form: 'v4' }])).not.toEqual([]);
    expect(shapeProblems([a, { ...a }])).not.toEqual([]);
    expect(shapeProblems([formV2, { ...formV2 }])).not.toEqual([]);
    expect(shapeProblems([{ letter: 'a' }])).not.toEqual([]);
    expect(shapeProblems(['a'])).not.toEqual([]);
  });

  it('every request body file is valid JSON that keeps the README shape rules', () => {
    const dir = path.join(MEAS_DIR, 'requests');
    const failures: string[] = [];
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.request.json'))) {
      let body: unknown;
      try {
        body = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      } catch (e) {
        failures.push(`${f}: ${String(e)}`);
        continue;
      }
      for (const p of shapeProblems(body)) failures.push(`${f}: ${p}`);
    }
    expect(failures).toEqual([]);
  });

  it('every recorded row has a record file with the required sections, and no open row has a measured one', () => {
    for (const r of rows) {
      const file = path.join(MEAS_DIR, `${r.id}.md`);
      if (r.status === 'recorded' || r.status === 'partial') {
        const text = fs.readFileSync(file, 'utf8');
        for (const section of [
          '## Question',
          '## Request',
          '## Response',
          '## Date and region',
          '## Conclusion',
        ]) {
          expect(text).toContain(section);
        }
      } else if (fs.existsSync(file)) {
        // An open row may carry the question text already, as long as it records no date: the
        // service has not been asked.
        expect(fs.readFileSync(file, 'utf8')).toMatch(/## Date and region\s+UNMEASURED/);
      }
    }
  });

  it('questions 1 to 14 are recorded: a row marked recorded, a record file with every section, a date and region, and an answer per sub-question', () => {
    const problems: string[] = [];
    for (let n = 1; n <= 14; n += 1) {
      const id = `MEAS-${n}`;
      const row = rows.find((r) => r.id === id);
      if (row?.status !== 'recorded' && row?.status !== 'partial') {
        problems.push(`${id}: the index row is neither recorded nor partial`);
      }
      const file = path.join(MEAS_DIR, `${id}.md`);
      if (!fs.existsSync(file)) {
        problems.push(`${id}: no record file`);
        continue;
      }
      const text = fs.readFileSync(file, 'utf8');
      const date = text.match(/## Date and region\s+([^\n]+)/);
      if (!date || !/^2026-11-03\b/.test(date[1])) {
        problems.push(`${id}: the date and region section does not start with 2026-11-03`);
      }
      if (/UNMEASURED/.test(text)) problems.push(`${id}: still reads UNMEASURED`);
      if (!/ACCEPTED|REJECTED/.test(text)) problems.push(`${id}: no ACCEPTED or REJECTED answer`);
      const conclusion = text.split('## Conclusion')[1] ?? '';
      if (!/ACCEPTED|REJECTED|NOT MEASURED/.test(conclusion)) {
        problems.push(`${id}: the conclusion marks no sub-question`);
      }
      problems.push(
        ...recordProblems(id, indexQuestions(index).get(id) ?? '', row?.status ?? '', text),
      );
    }
    expect(problems).toEqual([]);
  });

  describe('the record check can fail', () => {
    const answered = [
      '## Question',
      '',
      '(a) q (b) q',
      '',
      '## Response',
      '',
      'a. ACCEPTED, HTTP 201, RequestId `88b34dab-124b-4a55-9e8b-e540f6d0200a`.',
      'b. REJECTED, HTTP 400, RequestId `5be43656-a43f-4301-b763-c2a8e335b79d`.',
      '',
      '## Date and region',
      '',
      '2026-11-03, us-east-1.',
      '',
      '## Conclusion',
      '',
      'a. ACCEPTED: the first.',
      'b. REJECTED: the second.',
      '',
    ].join('\n');
    const question = '(a) q (b) q';

    it('passes a record that names an id for every answer and a verdict for every sub-question', () => {
      expect(recordProblems('MEAS-99', question, 'recorded', answered)).toEqual([]);
    });

    it('fails a record whose prose says "measured" and names no RequestId', () => {
      const planted = answered
        .replace(/RequestId `88b34dab-[^`]*`/, 'measured on the service')
        .replace(/RequestId `5be43656-[^`]*`/, 'measured too');
      const problems = recordProblems('MEAS-99', question, 'recorded', planted);
      expect(problems.length).toBeGreaterThan(0);
      expect(problems.join('\n')).toContain('names no RequestId');
    });

    it('fails a record where one answer line names no RequestId although another does', () => {
      const planted = answered.replace(/RequestId `5be43656-[^`]*`/, 'RequestId pending');
      expect(recordProblems('MEAS-99', question, 'recorded', planted).join('\n')).toContain(
        'an answer line names no RequestId',
      );
    });

    it('fails a record that drops the Conclusion line of one sub-question', () => {
      const planted = answered.replace('b. REJECTED: the second.\n', '');
      expect(recordProblems('MEAS-99', question, 'recorded', planted)).toEqual([
        'MEAS-99: no Conclusion line leads with sub-question b',
      ]);
    });

    it('fails a record whose Conclusion line for a sub-question states no verdict', () => {
      const planted = answered.replace('b. REJECTED: the second.', 'b. The second.');
      expect(recordProblems('MEAS-99', question, 'recorded', planted)).toEqual([
        'MEAS-99: the Conclusion line for sub-question b states no verdict',
      ]);
    });

    it('reads the sub-question letters of an index question, ranges and numbered cells included', () => {
      expect(questionLetters('(a-d) x (e1, e2) y (e3)').sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
      expect(questionLetters('(a to c) x (d1)').sort()).toEqual(['a', 'b', 'c', 'd']);
      expect(questionLetters('a question with no lettered part')).toEqual([]);
    });

    it('keeps the partial status for a record with a NOT MEASURED line, and only for one', () => {
      const open = answered.replace('b. REJECTED: the second.', 'b. NOT MEASURED: the second.');
      expect(recordProblems('MEAS-99', question, 'partial', open)).toEqual([]);
      expect(recordProblems('MEAS-99', question, 'recorded', open)).toEqual([
        'MEAS-99: marked recorded but the Conclusion has a NOT MEASURED line',
      ]);
      expect(recordProblems('MEAS-99', question, 'partial', answered)).toEqual([
        'MEAS-99: marked partial but the Conclusion has no NOT MEASURED line',
      ]);
    });
  });

  it('question 7 (a) in the DataPrepConfiguration form is NOT MEASURED, because the service answered HTTP 500 twice', () => {
    const text = fs.readFileSync(path.join(MEAS_DIR, 'MEAS-7.md'), 'utf8');
    expect(text).toContain('NOT MEASURED');
    expect(text).toContain('7df7aeb7-9dbb-45cd-9fcd-bee1ffc2bbeb');
    expect(text).toContain('1d5571fe-8a17-45a7-b69e-8b44ccb68572');
  });

  it('finds a twelve-digit id that is not a documentation placeholder', () => {
    const allowed = placeholderIds();
    const documented = ['123456789012', '111122223333', '444455556666'];
    expect(allowed).toEqual(expect.arrayContaining(documented));
    const stray = '9'.repeat(12);
    expect(strayAccountIds(`arn:aws:iam::${allowed[0]}:role/x`, allowed)).toEqual([]);
    expect(strayAccountIds(`arn:aws:iam::${stray}:role/x`, allowed)).toEqual([stray]);
  });

  it('no file under docs/measurements holds a twelve-digit id that is not a documentation placeholder', () => {
    const allowed = placeholderIds();
    const found: string[] = [];
    for (const file of filesUnder(MEAS_DIR)) {
      for (const id of strayAccountIds(fs.readFileSync(file, 'utf8'), allowed)) {
        found.push(`${path.relative(MEAS_DIR, file)}: ${id}`);
      }
    }
    expect(found).toEqual([]);
  });
});
