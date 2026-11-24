// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { git as runGit, historyProblem } from './helpers/git-history';
import { parseTipAllowlist as parseAllowlist, readTipAllowlist } from './helpers/tip-allowlist';

const root = join(__dirname, '..');
const pagePath = 'docs/validated-runs.md';

/** Runs git in the repository; a failure is a status, never a throw. */
function git(...args: string[]): { status: number | null; stdout: string } {
  return runGit(root, ...args);
}

const page = existsSync(join(root, pagePath)) ? readFileSync(join(root, pagePath), 'utf8') : '';

/** True for a Markdown table line that is neither the header nor the rule line. */
function isDataRow(line: string): boolean {
  return (
    line.startsWith('|') && !/^\|[\s:|-]+\|$/.test(line) && !/^\|\s*(date|cell)\s*\|/i.test(line)
  );
}

/** The data rows of every Markdown table in a page. */
function dataRows(text: string): string[] {
  return text.split('\n').filter(isDataRow);
}

/** One table of the page: the tip its `Tip <sha>` heading line names and the data rows under it. */
interface Table {
  readonly headingTip: string | undefined;
  /** The prose from the `Tip` line to the table, on one line. */
  readonly intro: string;
  readonly rows: string[];
}

/**
 * The tables of a page, each paired with the tip named by the nearest `Tip \`<sha>\`` line above it. The
 * expected tips come from the page itself, so a new run adds a heading and a table and nothing here changes.
 */
function tablesOf(text: string): Table[] {
  const tables: Table[] = [];
  let headingTip: string | undefined;
  let intro = '';
  let introOpen = false;
  let current: string[] | undefined;
  for (const line of text.split('\n')) {
    const heading = line.match(/^Tip `([0-9a-f]{40})`/);
    if (line.startsWith('|')) {
      current ??= [];
      if (isDataRow(line)) current.push(line);
      continue;
    }
    if (current !== undefined) tables.push({ headingTip, intro, rows: current });
    current = undefined;
    if (heading !== null) {
      headingTip = heading[1];
      intro = line;
      introOpen = true;
    } else if (line.trim() === '' || line.startsWith('#')) {
      introOpen = false;
    } else if (introOpen) {
      intro = `${intro} ${line.trim()}`;
    }
  }
  if (current !== undefined) tables.push({ headingTip, intro, rows: current });
  return tables;
}

const countWords: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};

/**
 * Where a table's prose states "The <n> cells, including <a ... cell> and <a ... cell> that the table does
 * not list", the stated count must equal the table's rows plus the unlisted cells the sentence names.
 */
function cellCountProblems(tables: Table[]): string[] {
  const problems: string[] = [];
  for (const table of tables) {
    const stated = table.intro.match(
      /\bThe (\w+) cells, including (.+?) that the table does not list/,
    );
    if (stated === null) continue;
    const count = countWords[stated[1]] ?? Number.NaN;
    const unlisted = stated[2].split(/,| and /).filter((item) => /^\s*an? .+ cell\s*$/.test(item));
    if (count !== table.rows.length + unlisted.length) {
      problems.push(
        `${table.headingTip} states ${count} cells but its table has ${table.rows.length} rows and names ${unlisted.length} unlisted cells`,
      );
    }
  }
  return problems;
}

const allowlist = readTipAllowlist();

/** What is wrong with the tips of a page's tables, with the commit check and the allowlist injected. */
function tipProblems(
  tables: Table[],
  allowed: Map<string, string>,
  isAncestor: (tip: string) => boolean,
): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const table of tables) {
    if (table.headingTip === undefined) {
      problems.push('a table has no `Tip <sha>` line above it');
      continue;
    }
    if (seen.has(table.headingTip)) problems.push(`${table.headingTip} heads two tables`);
    seen.add(table.headingTip);
    for (const row of table.rows) {
      const tip = row.match(/\b[0-9a-f]{40}\b/)?.[0];
      if (tip === undefined) problems.push(`no 40-hex tip: ${row}`);
      else if (tip !== table.headingTip)
        problems.push(`${tip} is under the heading ${table.headingTip}`);
    }
    if (!isAncestor(table.headingTip) && !allowed.has(table.headingTip)) {
      problems.push(`${table.headingTip} is not an ancestor of HEAD and is not in the allowlist`);
    }
  }
  for (const [token, description] of allowed) {
    if (description === '') problems.push(`allowlist token ${token} has no description`);
  }
  return problems;
}

/** The allowlist entries whose tip heads no table of the page: a listed tip must still head one. */
function staleEntries(tables: Table[], allowed: Map<string, string>): string[] {
  const heading = new Set(tables.map((table) => table.headingTip));
  return [...allowed.keys()]
    .filter((token) => !heading.has(token))
    .map((token) => `allowlist tip ${token} heads no table; remove the entry`);
}

/** Whether a tip is a commit that is an ancestor of HEAD. */
function isAncestorOfHead(tip: string): boolean {
  return (
    git('cat-file', '-e', `${tip}^{commit}`).status === 0 &&
    git('merge-base', '--is-ancestor', tip, 'HEAD').status === 0
  );
}

describe('docs/validated-runs.md', () => {
  const rows = dataRows(page);

  test('the page exists and records at least one run', () => {
    expect(existsSync(join(root, pagePath))).toBe(true);
    expect(rows.length).toBeGreaterThan(0);
  });

  // The shared git helper is pinned by its behavior, not by reading this file's source: the shallow-checkout
  // and shared-helper cases in test/docs-commit-cites.test.ts exercise historyProblem and git directly.

  test('the docs index links the page', () => {
    expect(readFileSync(join(root, 'docs/README.md'), 'utf8')).toContain('(validated-runs.md)');
  });

  test('every row carries an ISO date', () => {
    const undated = rows.filter((row) => !/\|\s*\d{4}-\d{2}-\d{2}\s*\|/.test(row));
    expect(undated).toEqual([]);
  });

  test('every table has a Tip heading, every row carries that tip, and the tip is a commit or allowlisted', () => {
    const history = historyProblem(root, 'tips');
    if (history !== undefined) {
      expect(history).toBe('');
      return;
    }
    expect(tipProblems(tablesOf(page), allowlist, isAncestorOfHead)).toEqual([]);
  });

  test('the page names no account id but the placeholder and no instance id', () => {
    const twelve = (page.match(/(?<!\d)\d{12}(?!\d)/g) ?? []).filter((n) => n !== '123456789012');
    expect(twelve).toEqual([]);
    expect(page).not.toMatch(/\bi-[0-9a-f]{8,17}\b/);
  });

  test('the checks flag a planted account id and a planted instance id', () => {
    const id = ['2109', '8765', '4321'].join('');
    const planted = `account ${id} on i-${['0123', '4567', '89abcdef0'].join('')}`;
    expect(
      (planted.match(/(?<!\d)\d{12}(?!\d)/g) ?? []).filter((n) => n !== '123456789012'),
    ).toEqual([id]);
    expect(planted).toMatch(/\bi-[0-9a-f]{8,17}\b/);
  });

  test('the test file holds no literal 40-hex sha, and the scan finds a planted one', () => {
    const own = readFileSync(__filename, 'utf8');
    expect(own.match(/\b[0-9a-f]{40}\b/g) ?? []).toEqual([]);
    expect(`x ${'ab'.repeat(20)} y`.match(/\b[0-9a-f]{40}\b/g)).toHaveLength(1);
  });
});

describe('tips derived from the page headings', () => {
  const tipA = 'a1'.repeat(20);
  const tipB = 'b2'.repeat(20);
  const planted = (rowTip: string): string =>
    [
      `Tip \`${tipA}\`, run on 2026-01-01.`,
      '',
      '| date | tip |',
      '| --- | --- |',
      `| 2026-01-01 | ${rowTip} |`,
      '',
    ].join('\n');
  const never = (): boolean => false;
  const always = (): boolean => true;

  test('a page whose rows match their heading passes when the tip is a commit', () => {
    expect(tipProblems(tablesOf(planted(tipA)), new Map(), always)).toEqual([]);
  });

  test('a row naming another sha than its heading is a problem', () => {
    const problems = tipProblems(tablesOf(planted(tipB)), new Map(), always);
    expect(problems).toEqual([`${tipB} is under the heading ${tipA}`]);
  });

  test('a table with no Tip heading is a problem', () => {
    const text = ['| date | tip |', '| --- | --- |', `| 2026-01-01 | ${tipA} |`].join('\n');
    expect(tipProblems(tablesOf(text), new Map(), always)).toEqual([
      'a table has no `Tip <sha>` line above it',
    ]);
  });

  test('a tip that is not a commit fails unless the allowlist names it with a description', () => {
    const tables = tablesOf(planted(tipA));
    expect(tipProblems(tables, new Map(), never)).toEqual([
      `${tipA} is not an ancestor of HEAD and is not in the allowlist`,
    ]);
    const listed = parseAllowlist(
      `${tipA} development tip, the run never ran on the squash commit\n`,
    );
    expect(tipProblems(tables, listed, never)).toEqual([]);
  });

  test('the one allowlist parser refuses a token that is not 40 lowercase hex characters', () => {
    for (const token of ['a1b2c3d', tipA.toUpperCase(), `${tipA}a`]) {
      expect(() => parseAllowlist(`${token} development tip\n`)).toThrow(/not 40 lowercase hex/);
    }
    expect([...parseAllowlist(`${tipA} development tip\n\n`).keys()]).toEqual([tipA]);
  });

  test('a listed tip that heads no table is a stale entry, and a listed tip that heads one is not', () => {
    const tables = tablesOf(planted(tipA));
    const listed = parseAllowlist(`${tipA} development tip\n${tipB} development tip\n`);
    expect(staleEntries(tables, listed)).toEqual([
      `allowlist tip ${tipB} heads no table; remove the entry`,
    ]);
    expect(staleEntries(tables, parseAllowlist(`${tipA} development tip\n`))).toEqual([]);
    expect(staleEntries(tables, new Map())).toEqual([]);
  });

  test('the committed allowlist has no stale entry', () => {
    expect(staleEntries(tablesOf(page), allowlist)).toEqual([]);
  });

  test('an allowlist line without a description is a problem', () => {
    expect(tipProblems(tablesOf(planted(tipA)), parseAllowlist(`${tipA}\n`), never)).toEqual([
      `allowlist token ${tipA} has no description`,
    ]);
  });

  test('two tables under one heading tip are a problem', () => {
    const text = `${planted(tipA)}\n${planted(tipA)}`;
    expect(tipProblems(tablesOf(text), new Map(), always)).toEqual([`${tipA} heads two tables`]);
  });

  test('the committed page has more than one table, each with its own tip', () => {
    const tips = tablesOf(page).map((table) => table.headingTip);
    expect(tips.length).toBeGreaterThan(1);
    expect(new Set(tips).size).toBe(tips.length);
  });
});

describe('docs/validated-runs.md cell counts', () => {
  const tipA = 'a1'.repeat(20);
  const planted = (intro: string, rowCount: number): string =>
    [
      `Tip \`${tipA}\`, run on 2026-01-01. ${intro}`,
      '',
      '| date | tip |',
      '| --- | --- |',
      ...Array.from({ length: rowCount }, () => `| 2026-01-01 | ${tipA} |`),
      '',
    ].join('\n');

  test('a stated cell count equals the table rows plus the named unlisted cells', () => {
    const text = planted(
      'The seven cells, including a setup cell and a re-send cell that the table does not list, ran.',
      5,
    );
    expect(cellCountProblems(tablesOf(text))).toEqual([]);
  });

  test('a stated count that differs from rows plus unlisted cells is a problem', () => {
    const text = planted(
      'The six cells, including a setup cell and a re-send cell that the table does not list, ran.',
      5,
    );
    expect(cellCountProblems(tablesOf(text))).toEqual([
      `${tipA} states 6 cells but its table has 5 rows and names 2 unlisted cells`,
    ]);
  });

  test('a count that wraps across lines is read, and an unlisted cell left out is a problem', () => {
    const text = planted(
      'The seven cells, including a setup cell\nthat the table does not list, ran.',
      5,
    );
    expect(cellCountProblems(tablesOf(text))).toEqual([
      `${tipA} states 7 cells but its table has 5 rows and names 1 unlisted cells`,
    ]);
  });

  test('a table whose prose states no count is not checked', () => {
    expect(cellCountProblems(tablesOf(planted('The cells ran.', 5)))).toEqual([]);
  });

  test('the committed page has no cell-count problem and states a count at least once', () => {
    expect(cellCountProblems(tablesOf(page))).toEqual([]);
    expect(tablesOf(page).some((table) => /\bThe \w+ cells, including\b/.test(table.intro))).toBe(
      true,
    );
  });

  test('every table names the command as documented for each cell', () => {
    for (const table of tablesOf(page)) {
      expect(table.rows.length).toBeGreaterThan(0);
    }
    const headers = page.split('\n').filter((line) => /^\|\s*date\s*\|/i.test(line));
    expect(headers.length).toBeGreaterThan(1);
    for (const header of headers) expect(header).toMatch(/\|\s*command as documented\s*\|/);
  });
});

describe('measurement records the page reports', () => {
  const meas = (name: string): string => join(root, 'docs/measurements', name);
  const read = (name: string): string =>
    existsSync(meas(name)) ? readFileSync(meas(name), 'utf8') : '';
  const index = read('MEAS-INDEX.md');
  const rowOf = (id: string): string =>
    index.split('\n').find((line) => line.startsWith(`| ${id} `)) ?? '';

  const sentOn = '2026-11-04';
  const sentAt = '13:42Z';
  const requestId = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g;

  /** What is missing from a measured record: a status, a date, or one RequestId per send. */
  function recordProblems(
    text: string,
    row: string,
    sends: number,
    date: string,
    hour: string,
  ): string[] {
    const problems: string[] = [];
    if (!/\| recorded +\|$/.test(row)) problems.push('index row is not recorded');
    if (/UNMEASURED/.test(text)) problems.push('record still reads UNMEASURED');
    if (!new RegExp(`## Date and region\\s+${date}`).test(text))
      problems.push(`date is not ${date}`);
    if (/\d{2}:\d{2}Z/.test(text) && !new RegExp(`## Date and region[^#]*${hour}`).test(text))
      problems.push(`send hour is not ${hour}`);
    const response = text.split('## Response')[1]?.split('## Date and region')[0] ?? '';
    const ids = new Set(response.match(requestId) ?? []);
    if (ids.size !== sends) problems.push(`response holds ${ids.size} RequestIds, not ${sends}`);
    if (/request ids are left out/i.test(text)) problems.push('record says the ids are left out');
    return problems;
  }

  test('MEAS-15 and MEAS-17 are recorded with their responses, RequestIds and a date', () => {
    expect(recordProblems(read('MEAS-15.md'), rowOf('MEAS-15'), 3, sentOn, sentAt)).toEqual([]);
    expect(recordProblems(read('MEAS-17.md'), rowOf('MEAS-17'), 1, sentOn, sentAt)).toEqual([]);
    expect(read('MEAS-15.md')).toContain('CONTEXTUAL_INVALID_ARGUMENT_TYPE');
  });

  test('a record with no RequestId, an open row or a placeholder date is a problem', () => {
    const id = '123e4567-e89b-42d3-a456-426614174000';
    const done = [
      '## Response',
      `REJECTED, RequestId \`${id}\``,
      '## Date and region',
      '2026-11-04, us-east-1.',
    ].join('\n\n');
    expect(recordProblems(done, '| MEAS-9 | q | c | recorded |', 1, sentOn, sentAt)).toEqual([]);
    expect(recordProblems(done, '| MEAS-9 | q | c | open     |', 1, sentOn, sentAt)).toEqual([
      'index row is not recorded',
    ]);
    expect(recordProblems(done.replace(id, 'none'), '| x | recorded |', 1, sentOn, sentAt)).toEqual(
      ['response holds 0 RequestIds, not 1'],
    );
    expect(
      recordProblems(done.replace(sentOn, 'UNMEASURED'), '| x | recorded |', 1, sentOn, sentAt),
    ).toEqual(['record still reads UNMEASURED', `date is not ${sentOn}`]);
  });

  test('the date and send time a record must carry are arguments, not constants', () => {
    const id = '123e4567-e89b-42d3-a456-426614174000';
    const done = [
      '## Response',
      `REJECTED, RequestId \`${id}\``,
      '## Date and region',
      '2026-11-05, 09:15Z, us-east-1.',
    ].join('\n\n');
    const row = '| MEAS-9 | q | c | recorded |';
    expect(recordProblems(done, row, 1, '2026-11-05', '09:15Z')).toEqual([]);
    expect(recordProblems(done, row, 1, '2026-11-04', '09:15Z')).toEqual([
      'date is not 2026-11-04',
    ]);
    expect(recordProblems(done, row, 1, '2026-11-05', '13:42Z')).toEqual([
      'send hour is not 13:42Z',
    ]);
  });

  test('the MEAS-15 question cites the refusal of NOT over a numeric operand, not an admission', () => {
    const text = read('MEAS-15.md');
    const question = text.split('## Question')[1]?.split('## Request')[0] ?? '';
    expect(question).toContain('packages/core/src/expr/type-inference.ts');
    expect(question).not.toMatch(/numeric operand as BOOLEAN/);
    expect(question).not.toMatch(/NULL, BOOLEAN or numeric operand/);
    expect(question).toMatch(/refuses `NOT` over a numeric operand/);
    expect(question).toContain('CFQ-EXPR-014');
    expect(question).toContain('CFQ-DATAPREP-006');
    expect(text).toMatch(/refuses `NOT` over a numeric operand/);
  });

  test('the MEAS-17 record and index row cite aliases.ts for the alias rule, not the builder', () => {
    const text = read('MEAS-17.md');
    expect(text).toContain('packages/core/src/dataprep/v3/aliases.ts');
    expect(text).toContain('assertDistinctAliases');
    expect(text).not.toContain('v3/builder.ts');
    expect(text).toMatch(/Whether it stays as a repository rule or is lifted is open/);
    expect(rowOf('MEAS-17')).toContain('packages/core/src/dataprep/v3/aliases.ts');
    expect(rowOf('MEAS-17')).not.toContain('v3/builder.ts');
  });

  test('MEAS-16 has a record that says the question was not reached, and its row stays open', () => {
    expect(existsSync(meas('MEAS-16.md'))).toBe(true);
    expect(rowOf('MEAS-16')).toMatch(/\| open +\|$/);
    expect(read('MEAS-16.md')).toMatch(/NOT MEASURED/);
    expect(read('MEAS-16.md')).toMatch(/## Date and region\s+UNMEASURED/);
  });
});

/**
 * The newest run's section: the lines from the last `## ` heading above the first table's `Tip` line up to
 * the next `## ` heading. The first table of the page is the newest.
 */
function newestSection(text: string): { heading: string; body: string } {
  const lines = text.split('\n');
  const tipLine = lines.findIndex((line) => /^Tip `[0-9a-f]{40}`/.test(line));
  let start = tipLine;
  while (start > 0 && !lines[start].startsWith('## ')) start -= 1;
  let end = tipLine + 1;
  while (end < lines.length && !lines[end].startsWith('## ')) end += 1;
  return { heading: lines[start] ?? '', body: lines.slice(start, end).join('\n') };
}

describe('docs/validated-runs.md newest table', () => {
  const tables = tablesOf(page);
  const newest = tables[0];
  const cells = ['build', 'integration arm', 'quickstart', 'CDK route', 'measurement program'];
  const datesOf = (table: Table): string[] =>
    table.rows.map((row) => row.split('|').map((cell) => cell.trim())[1]);

  test('the first table is a strict descendant of every other table tip that is a commit', () => {
    const history = historyProblem(root, 'tips');
    if (history !== undefined) {
      expect(history).toBe('');
      return;
    }
    const first = newest.headingTip ?? '?';
    expect(isAncestorOfHead(first) || allowlist.has(first)).toBe(true);
    for (const table of tables.slice(1)) {
      const tip = table.headingTip ?? '?';
      if (git('cat-file', '-e', `${tip}^{commit}`).status !== 0) continue;
      expect(tip).not.toBe(first);
      expect(git('merge-base', '--is-ancestor', tip, first).status).toBe(0);
    }
  });

  test('no later table carries a later date than the first', () => {
    const newestDate = datesOf(newest)[0];
    for (const table of tables.slice(1)) {
      for (const date of datesOf(table)) expect(date <= newestDate).toBe(true);
    }
  });

  test('it has one row per documented cell, each with a result and a wall time', () => {
    const rows = newest.rows.map((row) => row.split('|').map((cell) => cell.trim()));
    expect(rows.map((cols) => cols[4])).toEqual(cells);
    for (const cols of rows) {
      expect(cols[1]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(cols[2]).toBe('us-east-1');
      expect(cols[3]).toBe(newest.headingTip);
      expect(cols[6]).not.toBe('');
      expect(cols[7]).toMatch(/\d+ ?(s|min)/);
    }
    expect(new Set(datesOf(newest)).size).toBe(1);
  });

  test('its section heading names its tip and its rows date', () => {
    const shape = /^## Run on ([0-9a-f]{8}) \((\d{4}-\d{2}-\d{2})\)$/;
    const heading = newestSection(page).heading.match(shape);
    expect(heading).not.toBeNull();
    expect(newest.headingTip?.startsWith(heading?.[1] ?? '?')).toBe(true);
    expect(datesOf(newest)).toEqual(newest.rows.map(() => heading?.[2]));
  });

  test('its intro states a cell count that the table and the unlisted cells meet', () => {
    expect(newest.intro).toMatch(/\bThe \w+ cells, including .+ that the table does not list/);
    expect(cellCountProblems([newest])).toEqual([]);
  });

  test('the page holds at least six tables', () => {
    expect(tables.length).toBeGreaterThanOrEqual(6);
  });
});

describe('docs/validated-runs.md run headings', () => {
  const sections = page.split(/^(?=## )/m).filter((section) => section.startsWith('## Run on '));
  const shape = /^## Run on ([0-9a-f]{8}) \((\d{4}-\d{2}-\d{2})\)$/;

  test('the first run section is the first table of the page', () => {
    expect(sections.length).toBeGreaterThan(1);
    expect(page.indexOf(sections[0])).toBe(page.indexOf('\n## ') + 1);
    expect(sections[0].match(/^Tip `([0-9a-f]{40})`/m)?.[1]).toBe(tablesOf(page)[0].headingTip);
  });

  test('every run heading names the tip and the date of the table under it', () => {
    for (const section of sections) {
      const heading = section.split('\n')[0];
      const match = heading.match(shape);
      expect(match).not.toBeNull();
      const tip = section.match(/^Tip `([0-9a-f]{40})`, run on (\d{4}-\d{2}-\d{2})/m);
      expect(tip?.[1].startsWith(match?.[1] ?? '?')).toBe(true);
      expect(tip?.[2]).toBe(match?.[2]);
      const rowDates = tablesOf(section)[0].rows.map((row) => row.split('|')[1].trim());
      expect(new Set(rowDates)).toEqual(new Set([match?.[2]]));
    }
  });

  test('every run subsection names the same tip, and no heading or sentence names a position', () => {
    for (const section of sections) {
      const prefix = (section.split('\n')[0].match(shape) ?? [])[1];
      const subs = section.split('\n').filter((line) => line.startsWith('### '));
      expect(subs.length).toBeGreaterThan(0);
      for (const sub of subs) expect(sub.endsWith(` on ${prefix}`)).toBe(true);
    }
    expect(page).not.toMatch(/\b(latest tip|previous tip|tip before)\b/);
  });

  test('a planted position-named heading does not match the heading shape', () => {
    expect('## Run on the latest tip').not.toMatch(shape);
    expect('## Run on 2ae84358 (2026-11-05)').toMatch(shape);
  });
});

describe('docs/validated-runs.md run on fcd4dc91', () => {
  const sections = page.split(/^(?=## )/m).filter((section) => section.startsWith('## Run on '));
  const raw = sections.find((s) => s.startsWith('## Run on fcd4dc91 (2026-11-06)')) ?? '';
  const table = tablesOf(raw)[0];
  /** The section's prose on one line, so a sentence that wraps is still found. */
  const section = raw.replace(/\s+/g, ' ');

  test('the section exists, is the first run on the page and heads a table of five cells', () => {
    expect(raw).not.toBe('');
    expect(sections[0]).toBe(raw);
    expect(table?.headingTip?.startsWith('fcd4dc91')).toBe(true);
    expect(table?.rows).toHaveLength(5);
    expect(section).toContain('The seven cells, including a setup cell and a re-send cell');
    expect(section).toContain('10 min 46 s of wall clock');
  });

  test('its table carries the measured wall times of the report', () => {
    const wall = (table?.rows ?? []).map((row) => row.split('|')[7].trim());
    expect(wall).toEqual(['54 s', '23.4 s', '14 s (apply)', '71 s', '7 min 05 s']);
  });

  test('its subsections carry the measured figures', () => {
    expect(section).toContain('3 tests passed in 23.4 s');
    expect(section).toContain('OBSERVED update-dashboard version 2 status CREATION_SUCCESSFUL');
    expect(section).toContain('--plan-sha256');
    expect(section).toContain('100 sends, 34 accepted, 65 rejected and 1 not measured');
    expect(section).toContain('299 s');
    expect(section).toMatch(/\bcdk destroy\b.*\b24 s\b/s);
  });

  test('it compares the run with the run of 9816680b and keeps MEAS-16 open', () => {
    expect(section).toMatch(/the run of\s+`9816680b[0-9a-f]{32}`/);
    expect(section).toContain('The MEAS-16 row stays open');
  });

  test('the environment line names the aws-cdk CLI version of this run', () => {
    expect(page).toContain('aws-cdk CLI 2.1148.0');
  });
});

describe('docs/validated-runs.md run on 9816680b', () => {
  const sections = page.split(/^(?=## )/m).filter((section) => section.startsWith('## Run on '));
  const raw = sections.find((s) => s.startsWith('## Run on 9816680b (2026-11-06)')) ?? '';
  const table = tablesOf(raw)[0];
  /** The section's prose on one line, so a sentence that wraps is still found. */
  const section = raw.replace(/\s+/g, ' ');

  test('the section exists and heads a table of five cells', () => {
    expect(raw).not.toBe('');
    expect(table?.headingTip?.startsWith('9816680b')).toBe(true);
    expect(table?.rows).toHaveLength(5);
    expect(section).toContain('The seven cells, including a setup cell and a re-send cell');
    expect(section).toContain('14 min 27 s of wall clock');
  });

  test('its table carries the measured wall times of the report', () => {
    const wall = (table?.rows ?? []).map((row) => row.split('|')[7].trim());
    expect(wall).toEqual(['53 s', '76.4 s', '11 s (apply)', '70 s', '10 min 19 s']);
  });

  test('its subsections carry the measured figures', () => {
    expect(section).toContain('3 tests passed in 76.4 s');
    expect(section).toContain('OBSERVED update-dashboard version 2 status CREATION_SUCCESSFUL');
    expect(section).toContain('2026-11-06');
    expect(section).toContain('--plan-sha256');
    expect(section).toContain('100 sends, 34 accepted, 65 rejected and 1 not measured');
    expect(section).toContain('490 s');
    expect(section).toMatch(/\bcdk destroy\b.*\b24 s\b/s);
  });

  test('it compares the run with the run of 2ae84358 and keeps MEAS-16 open', () => {
    expect(section).toMatch(/the run of\s+`2ae84358[0-9a-f]{32}`/);
    expect(section).toContain('The MEAS-16 row stays open');
  });

  test('the environment line names the aws-cdk CLI version of this run', () => {
    expect(page).toContain('aws-cdk CLI 2.1148.0');
  });
});

describe('docs/validated-runs.md --emit-inputs file list', () => {
  const lines = newestSection(page)
    .body.split('\n')
    .filter((line) => line.includes('--emit-inputs cfq.out/inputs'));

  test('the newest run states the file list, the .gitignore the command writes included', () => {
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/README\.md,? (and|a) .*\.gitignore/);
  });
});

describe('packages/cli/tests/integration/README.md', () => {
  const readme = readFileSync(join(root, 'packages/cli/tests/integration/README.md'), 'utf8');

  test('no longer says that no run has been observed', () => {
    expect(readme).not.toMatch(/No run against a real account/);
  });

  test('states the observed dashboard version status and cites the page', () => {
    expect(readme).toContain('CREATION_SUCCESSFUL');
    expect(readme).toContain('validated-runs.md');
  });
});

describe('RELEASE.md', () => {
  const release = readFileSync(join(root, 'RELEASE.md'), 'utf8');

  test('step 4 names the validated-runs page, its test and its allowlist', () => {
    const step = release.split('\n').find((line) => line.startsWith('4. Re-point')) ?? '';
    const block = release.slice(release.indexOf(step), release.indexOf('5. Tag the squash'));
    expect(block).toContain('docs/validated-runs.md');
    expect(block).toContain('test/validated-runs.test.ts');
    expect(block).toContain('test/validated-runs.allowlist.txt');
    expect(block).toContain('test/docs-commit-cites.test.ts');
  });
});
