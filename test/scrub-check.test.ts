// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { spawnBash } from './support/bash';
import {
  charmaps,
  cOrder,
  createLocaleHost,
  eLower,
  eUpper,
  expectedFold,
  foldGuardProblem,
  foldProbeLine,
  foldsOnHost,
  hostC,
  hostChosen,
  hostLocaleListing,
  hostNonC,
  probedLocales,
  seenLocales,
  type Observe,
} from './support/locale-host';

const repoRoot = join(__dirname, '..');
const script = 'scripts/scrub-check.sh';
const denylist = 'scripts/scrub-denylist.txt';
const localList = 'scripts/scrub-denylist.local.txt';

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});
// The fake-host harness is shared with test/release-check.test.ts.
const { stubLocaleEnv, noLocaleEnv, fakeHost } = createLocaleHost((dir) => dirs.push(dir));

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  }
}

// Stand-in project terms for the project-term pass. The real list is the owner's and is never
// committed; these two words stand for it in the throwaway repositories below.
const projectTerm = 'exampleprojectname';
const otherProjectTerm = 'otherprojectname';
// The private list's format: terms, plus the one `# sample: <text>` directive whose text a term
// matches (the selftest plants that text, never a term).
const localListBody = `# stand-in project terms for test/scrub-check.test.ts\n# sample: ${projectTerm}\n\\b${projectTerm}\\b\n`;

/**
 * A throwaway git repository holding the real script and denylist plus the given files, all tracked,
 * then the given untracked files. By default it also gets an untracked stand-in local project-term
 * list, so the project-term pass runs and a clean repository exits 0; pass `null` to leave it out.
 */
function repoWith(
  files: Record<string, string | Buffer>,
  untracked: Record<string, string> = {},
  localTerms: string | null = localListBody,
): string {
  const dir = mkdtempSync(join(tmpdir(), 'cfq-scrub-'));
  dirs.push(dir);
  git(dir, 'init', '-q');
  mkdirSync(join(dir, 'scripts'));
  cpSync(join(repoRoot, script), join(dir, script));
  cpSync(join(repoRoot, denylist), join(dir, denylist));
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  git(dir, 'add', '-A');
  for (const [name, body] of Object.entries(untracked)) {
    writeFileSync(join(dir, name), body);
  }
  if (localTerms !== null) {
    writeFileSync(join(dir, localList), localTerms);
  }
  return dir;
}

/** A term file outside every repository: the shape of CFQ_SCRUB_DENYLIST's value, a path. */
function termsFileWith(body: string | Buffer): string {
  const dir = mkdtempSync(join(tmpdir(), 'cfq-terms-'));
  dirs.push(dir);
  const path = join(dir, 'terms.txt');
  writeFileSync(path, body);
  return path;
}

/**
 * Runs the check with CFQ_SCRUB_DENYLIST unset unless `env` sets it, so the host's own value never leaks in. A name that `env`
 * maps to undefined is left out of the run's environment, as spawnSync leaves it out.
 */
function scrub(dir: string, args: string[] = [], env: NodeJS.ProcessEnv = {}): Run {
  const base: NodeJS.ProcessEnv = { ...process.env };
  delete base.CFQ_SCRUB_DENYLIST;
  const result = spawnSync('bash', [script, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...base, ...env },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const realGrep = spawnSync('sh', ['-c', 'command -v grep'], { encoding: 'utf8' }).stdout.trim();

/**
 * Environment for a grep stub first on PATH. It hands every call to the real grep,
 * the preflight probe `-qP a` included, except a call whose argument string holds `failOn` and not
 * `skip`: that one exits 2, as a grep that could not run does. Each case names the call it breaks by a
 * piece of the arguments that only that call carries.
 */
function stubGrepEnv(failOn: string, skip = ''): Record<string, string> {
  const stubDir = mkdtempSync(join(tmpdir(), 'cfq-stub-'));
  dirs.push(stubDir);
  const body = [
    '#!/bin/sh',
    `case "$*" in '-qP a') exec "$STUB_REAL_GREP" "$@" ;; esac`,
    'case "$*" in',
    '  *"$STUB_FAIL_MATCH"*)',
    '    if [ -z "$STUB_FAIL_SKIP" ]; then exit 2; fi',
    '    case "$*" in *"$STUB_FAIL_SKIP"*) ;; *) exit 2 ;; esac ;;',
    'esac',
    'exec "$STUB_REAL_GREP" "$@"',
    '',
  ].join('\n');
  writeFileSync(join(stubDir, 'grep'), body);
  chmodSync(join(stubDir, 'grep'), 0o755);
  return {
    PATH: `${stubDir}:${process.env.PATH ?? ''}`,
    STUB_REAL_GREP: realGrep,
    STUB_FAIL_MATCH: failOn,
    STUB_FAIL_SKIP: skip,
  };
}

/** The script text with one exact piece replaced; throws when the piece is not there exactly once. */
function mutate(source: string, from: string, to: string): string {
  const parts = source.split(from);
  if (parts.length !== 2) {
    throw new Error(`mutation anchor found ${parts.length - 1} times: ${from}`);
  }
  return parts.join(to);
}

// A UTF-8 byte order mark, built from its code point: a literal escape in this file would be
// materialized into the character by an editor.
const bom = String.fromCharCode(0xfeff);
// A test-only project term, spelled inside a host label and an address alias (assembled: this file is
// a tracked file that `yarn scrub-check` scans, and both are internal-domain tokens).
const hostWithTerm = ['zzprojectterm-dash', 'a2z', 'com'].join('.');
const addressWithTerm = ['zzprojectterm@a2z', 'com'].join('.');

const componentName = process.env.CFQ_SCRUB_COMPONENT_NAME ?? 'ExampleCodename'; // the real term lives only in the private list
const internalHost = ['internal', 'a2z', 'com'].join('.');
const trackerHost = ['issues', 'amazon', 'com'].join('.');
// A host that ENDS in an allowed host and is not one: assembled, because this file is a tracked file
// that `yarn scrub-check` scans, and the token is a HOST token under amazon.com that no allow line admits.
const nearAllowedHost = ['internal', 'aws', 'amazon', 'com'].join('.');
// The regional console host as a document spells it behind a region placeholder: the extractor cannot
// see the region label, so the HOST token is `quicksight.aws.amazon.com` (the sixth allow line). And a
// sibling host under the same domain that no allow line admits. Both assembled for the same reason.
const placeholderConsoleHost = ['{{region}}', 'quicksight', 'aws', 'amazon', 'com'].join('.');
const siblingHost = ['internal', 'amazon', 'com'].join('.');
// Two EMAIL tokens under the four domains (an address whose domain is
// under them is flagged unless it is the Code of Conduct allow line): one at an allowed host, one at
// the bare apex with another local part. Assembled for the same reason.
const addressAtAllowedHost = ['x@aws', 'amazon', 'com'].join('.');
const addressAtApex = ['other@amazon', 'com'].join('.');
// The two bare apexes the documents name: neither is a HOST token (no label before the registrable
// domain), so neither is flagged, and this file may spell them.
const apexLine =
  'The rule covers hosts under amazon.com and a2z.com; the bare apex is not a host token.';
// A non-placeholder id: 444455556666 is in the documented placeholder set the shape excludes,
// so it cannot be the plant.
const accountId = ['9876', '5432', '1098'].join('');
// Allowed text (the public console host); written in full because the check must pass it.
const consoleLine =
  'The console is https://us-east-1.quicksight.aws.amazon.com/sn/dashboards/abc.\n';
// The must-flag set for the account-id key shape, each with the non-placeholder id; the selftest
// fixture repeats these lines. The `jsii.String` line is the dialect control: the shape's
// `[^0-9\n]` admits the `n` of `String` only as a PCRE class, so this line fires under
// `git grep -P` and never under `-E`.
const accountKeyLines = [
  `awsAccountId: "${accountId}"`,
  `accountId: ${accountId}`,
  `aws_account_id=${accountId}`,
  `.awsAccountId("${accountId}")`,
  `AwsAccountId: jsii.String("${accountId}")`,
  `CDK_DEFAULT_ACCOUNT=${accountId}`,
];
/** The two stderr lines of a clean run over N files that read the local list. */
const quietStderr = (n: number): string =>
  `scrub-check: scanned ${n} tracked files\nscrub-check: project terms: ${localList}\n`;
const skippedLine = 'scrub-check: project terms: none; the project-term pass is skipped (exit 3)';

describe('scripts/scrub-check.sh', () => {
  test('passes a repository whose only tracked files are the script and the denylist, counts the files it read and names the project-term source', () => {
    const dir = repoWith({});
    const run = scrub(dir);
    // The denylist is excluded, so the script is the one tracked file scanned.
    expect(run.stderr).toBe(quietStderr(1));
    expect(run.stdout).toBe('');
    expect(run.status).toBe(0);
  });

  test('passes clean prose, documentation placeholders, the copyright line, the bare apexes, the public hosts and a component-name stand-in', () => {
    // The component-name line is the generic pass's must-not-flag case for that term: the name is the
    // private list's first entry and the committed denylist carries it in no form, so the generic pass
    // is quiet here; with CFQ_SCRUB_COMPONENT_NAME set the owner's local run proves the same of the
    // real word. The project-term pass that does flag it is the local-list case below, over its own
    // stand-in. `--project-terms /dev/null` keeps this a generic-pass run (an empty list, exit 0 or 1).
    const dir = repoWith({
      'notes.md': [
        'Account 123456789012 and account 111122223333 are documentation placeholders.',
        'Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.',
        `the ${componentName} service`,
        apexLine,
        'Contact opensource-codeofconduct@amazon.com with questions.',
        consoleLine.trim(),
        'Docs: https://docs.aws.amazon.com/quicksight/latest/APIReference/Welcome.html',
        'Report: https://aws.amazon.com/security/vulnerability-reporting/',
        'Console: https://console.aws.amazon.com/quicksight/home',
      ].join('\n'),
    });
    expect(scrub(dir, ['--project-terms', '/dev/null']).status).toBe(0);
  });

  test('an allow line matches a whole host token, never a bare suffix', () => {
    // The extractor reads the whole dotted
    // name as one HOST token, so a host that ends in an allowed host is a different token and is
    // still flagged; an allow line that stripped its suffix would hide it.
    const dir = repoWith({ 'a.md': `See https://${nearAllowedHost}/x\n` });
    expect(scrub(dir).status).toBe(1);
  });

  test('admits the regional console host behind a region placeholder', () => {
    const dir = repoWith({
      'a.md': `See https://${placeholderConsoleHost}/sn/dashboards/x\n`,
    });
    const run = scrub(dir, ['--project-terms', '/dev/null']);
    expect(run.stdout).toBe('');
    expect(run.status).toBe(0);
  });

  test('flags a sibling host under the same domain beside the placeholder console host', () => {
    const dir = repoWith({
      'b.md': `https://${placeholderConsoleHost}/x and https://${siblingHost}/y\n`,
    });
    const run = scrub(dir, ['--project-terms', '/dev/null']);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('b.md:1:');
  });

  test('the generic pass reports nothing over docs/ and CODE_OF_CONDUCT.md as committed', () => {
    // The must-not-flag set: the documentation tree and the Code of Conduct as committed, so a page
    // that spells something the generic pass flags fails here. `--project-terms /dev/null` is a
    // readable EMPTY list, so the project-term pass runs over zero terms and the generic pass alone
    // decides: the run is 0, never 3, and independent of the owner's local list. Check 6 of
    // scripts/scrub-selftest.sh scans the same set; the allow lines and the bare apexes are exercised by the
    // clean-prose case above and by test/fixtures/scrub/negative.txt.
    const run = scrub(repoRoot, ['--project-terms', '/dev/null', 'docs', 'CODE_OF_CONDUCT.md']);
    expect(run.stdout).toBe('');
    expect(run.stderr).toContain('scrub-check: project terms: --project-terms /dev/null');
    expect(run.status).toBe(0);
  });

  test('flags an internal host in any letter case', () => {
    const dir = repoWith({ 'a.ts': `const x = 'https://${trackerHost.toUpperCase()}/x';\n` });
    expect(scrub(dir).status).toBe(1);
  });

  test('does not flag a near-miss of the host shape', () => {
    // An unescaped dot would match any character; the denylist writes dots as [.].
    const dir = repoWith({ 'a.ts': "const x = 'fooXamazonXcom';\n" });
    expect(scrub(dir).status).toBe(0);
  });

  test('flags an internal host family', () => {
    const dir = repoWith({ 'a.md': `See https://${internalHost}/page\n` });
    expect(scrub(dir).status).toBe(1);
  });

  test('flags an EMAIL token under the four domains, at an allowed host or at the bare apex', () => {
    // The allow lines are host tokens, so an address at an allowed
    // host is its own EMAIL token and is flagged; the Code of Conduct address is the one EMAIL allow
    // line, and another local part at the same apex is flagged by the address shape (the apex alone,
    // in `apexLine`, is no token and passes).
    expect(scrub(repoWith({ 'a.md': `mail ${addressAtAllowedHost} first\n` })).status).toBe(1);
    const atApex = scrub(repoWith({ 'b.md': `${apexLine}\nmail ${addressAtApex} instead\n` }));
    expect(atApex.status).toBe(1);
    expect(atApex.stdout).toContain('b.md:2:');
    expect(atApex.stdout).not.toContain('b.md:1:');
  });

  test('flags a non-placeholder account id inside an ARN', () => {
    const dir = repoWith({ 'a.md': `arn:aws:iam::${accountId}:role/x\n` });
    const run = scrub(dir);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('a.md:1:');
    expect(run.stderr).toContain('account id in context');
  });

  test.each(accountKeyLines)(
    'flags a non-placeholder account id after an account key: %s',
    (line) => {
      const dir = repoWith({ 'a.md': `${line}\n` });
      const run = scrub(dir);
      expect(run.status).toBe(1);
      expect(run.stdout).toContain('a.md:1:');
    },
  );

  test('does not flag a bare twelve-digit number, nor a documented placeholder in context', () => {
    // A bare number is not a match (derived 12-hex ids are
    // all-decimal about 0.36% of the time); the placeholders are excluded even inside an ARN or key.
    const dir = repoWith({
      'a.md': [
        `acct${accountId}`,
        `https://${accountId}.signin.example/console`,
        `${accountId}`,
        'arn:aws:iam::444455556666:role/x',
        'awsAccountId: "123456789012"',
        'CDK_DEFAULT_ACCOUNT=111122223333',
      ].join('\n'),
    });
    expect(scrub(dir).status).toBe(0);
  });

  test('scans tracked files only', () => {
    const dir = repoWith({}, { 'scratch.md': `https://${trackerHost}/x\n` });
    expect(scrub(dir).status).toBe(0);
  });

  test('fails closed when the denylist is missing, by default or by --denylist', () => {
    const dir = repoWith({});
    rmSync(join(dir, denylist));
    const run = scrub(dir);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('scrub-denylist.txt is missing');
    const named = scrub(dir, ['--denylist', 'scripts/other.txt']);
    expect(named.status).toBe(2);
    expect(named.stderr).toContain('scripts/other.txt is missing');
  });

  test('excludes test/fixtures/scrub/ unless --include-fixtures is given', () => {
    const dir = repoWith({ 'test/fixtures/scrub/positive.txt': `https://${trackerHost}/x\n` });
    const quiet = scrub(dir);
    expect(quiet.status).toBe(0);
    expect(quiet.stderr).toBe(quietStderr(1));
    const loud = scrub(dir, ['--include-fixtures']);
    expect(loud.status).toBe(1);
    expect(loud.stdout).toContain('test/fixtures/scrub/positive.txt:1:');
    expect(loud.stderr).toContain('scanned 2 tracked files');
  });

  test('a pathspec narrows the scan to the tracked files it names', () => {
    const dir = repoWith({
      'clean.md': 'nothing here\n',
      'docs/leak.md': `https://${trackerHost}/x\n`,
    });
    expect(scrub(dir).status).toBe(1);
    const narrowed = scrub(dir, ['clean.md']);
    expect(narrowed.status).toBe(0);
    expect(narrowed.stderr).toBe(quietStderr(1));
    expect(scrub(dir, ['docs']).status).toBe(1);
  });

  test('--denylist reads another list, whose allow lines keep the public console host clean', () => {
    // A term that would match the console host, plus the allow line the real denylist carries.
    const withAllow = [
      'amazon[.]com',
      '![a-z]{2}(-[a-z]+)+-\\d+[.]quicksight[.]aws[.]amazon[.]com',
      '',
    ].join('\n');
    const dir = repoWith({
      'scripts/alt-denylist.txt': withAllow,
      'a.md': consoleLine,
      'b.md': `https://us-east-1.quicksight.aws.amazon.com/sn/ beside https://${trackerHost}/x\n`,
    });
    const run = scrub(dir, ['--denylist', 'scripts/alt-denylist.txt']);
    // a.md holds only allowed text; b.md still matches once the allowed text is removed.
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('b.md:1:');
    expect(run.stdout).not.toContain('a.md:');
    // Control: the same term with no allow line flags the console host.
    const control = repoWith({ 'scripts/alt-denylist.txt': 'amazon[.]com\n', 'a.md': consoleLine });
    expect(scrub(control, ['--denylist', 'scripts/alt-denylist.txt']).status).toBe(1);
  });

  test('refuses an unknown option as a usage error', () => {
    const dir = repoWith({});
    const run = scrub(dir, ['--bogus']);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('unknown option --bogus');
    expect(run.stderr).toContain('usage:');
  });

  test('exits 3, skipped, when no project-term source exists, and says so', () => {
    const dir = repoWith({ 'clean.md': 'nothing here\n' }, {}, null);
    const run = scrub(dir);
    expect(run.status).toBe(3);
    expect(run.stdout).toBe('');
    expect(run.stderr).toBe(`scrub-check: scanned 2 tracked files\n${skippedLine}\n`);
  });

  test('--project-terms /dev/null is an empty list, not an unavailable source: the pass runs over zero terms and exits 0', () => {
    // "Unavailable" is the absence of a source, exit 3 above;
    // a readable empty file is a source holding zero terms, so a pipeline cannot obtain the allowed
    // skip by pointing the option at an empty file.
    const dir = repoWith({ 'clean.md': 'nothing here\n' }, {}, null);
    const run = scrub(dir, ['--project-terms', '/dev/null']);
    expect(run.status).toBe(0);
    expect(run.stdout).toBe('');
    expect(run.stderr).toBe(
      'scrub-check: scanned 2 tracked files\nscrub-check: project terms: --project-terms /dev/null\n',
    );
    expect(run.stderr).not.toContain(skippedLine);
  });

  test('a generic match outranks the skip: exit 1, and the skip is still reported', () => {
    const dir = repoWith({ 'a.md': `https://${trackerHost}/x\n` }, {}, null);
    const run = scrub(dir);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('a.md:1:');
    expect(run.stderr).toContain(skippedLine);
  });

  test('reads project terms from the local list and reports a hit by position, never by text', () => {
    const dir = repoWith({ 'a.md': `built for ${projectTerm} dashboards\n` });
    const run = scrub(dir);
    expect(run.status).toBe(1);
    // The output is `path:line:term-index`, the 1-based line of the term in the
    // private list (the directive line is line 2 of the stand-in list, the term line 3), and neither
    // the term nor the matched line on either stream.
    expect(run.stdout).toBe('a.md:1:3\n');
    expect(run.stdout).not.toContain(projectTerm);
    expect(run.stderr).toContain(`scrub-check: project terms: ${localList}`);
    expect(run.stderr).toContain('scrub-check: project term matched: term 3 of the list');
    expect(run.stderr).not.toContain(projectTerm);
    // The whole-word term passes a word that merely contains it.
    const clean = repoWith({ 'b.md': `an ${projectTerm}xyz suffix\n` });
    expect(scrub(clean).status).toBe(0);
  });

  test('a whole-word term flags a short identifier in code and passes a longer identifier built on it', () => {
    // The stand-in is a synthetic three-letter name with the shape of a reducer's running value. It is not a word,
    // so it needs no splitting and cannot match ordinary prose in the script's messages.
    const shortName = 'zzq';
    const listBody = `# stand-in\n# sample: ${shortName}\n\\b${shortName}\\b\n`;
    const declared = repoWith({ 'a.ts': `const ${shortName} = 1;\n` }, {}, listBody);
    const declaredRun = scrub(declared);
    expect(declaredRun.status).toBe(1);
    expect(declaredRun.stdout).toBe('a.ts:1:3\n');
    expect(declaredRun.stdout).not.toContain(shortName);
    // The stand-in is no ordinary word, so the term cannot appear in the script's messages either.
    expect(declaredRun.stderr).not.toContain(shortName);
    const reducer = repoWith(
      { 'b.ts': `list.reduce((${shortName}, item) => ${shortName} + item);\n` },
      {},
      listBody,
    );
    const reducerRun = scrub(reducer);
    expect(reducerRun.status).toBe(1);
    expect(reducerRun.stdout).toBe('b.ts:1:3\n');
    // Longer identifiers that start with the term hold a word character next to it, so no boundary sits there.
    const longer = repoWith(
      { 'c.ts': `const ${shortName}ount = 1;\nconst ${shortName}_total = 2;\n` },
      {},
      listBody,
    );
    expect(scrub(longer).status).toBe(0);
  });

  test('CFQ_SCRUB_DENYLIST names the project-term file and wins over the local list', () => {
    const variableFile = termsFileWith(`\\b${otherProjectTerm}\\b\n`);
    const env = { CFQ_SCRUB_DENYLIST: variableFile };
    const flagged = repoWith({ 'a.md': `${otherProjectTerm}\n` });
    const run = scrub(flagged, [], env);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(
      `scrub-check: project terms: CFQ_SCRUB_DENYLIST (${variableFile})`,
    );
    // The local list is not read while the variable is set.
    const notRead = repoWith({ 'a.md': `${projectTerm}\n` });
    expect(scrub(notRead, [], env).status).toBe(0);
  });

  test('a CFQ_SCRUB_DENYLIST that names a missing file is a tooling error, not a skip', () => {
    const dir = repoWith({});
    const run = scrub(dir, [], { CFQ_SCRUB_DENYLIST: join(dir, 'no-such-file.txt') });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('CFQ_SCRUB_DENYLIST names');
    expect(run.stderr).toContain('which is missing');
  });

  test('--project-terms FILE wins over the variable and the local list, and a missing FILE exits 2', () => {
    const variableFile = termsFileWith(`\\b${otherProjectTerm}\\b\n`);
    const env = { CFQ_SCRUB_DENYLIST: variableFile };
    const dir = repoWith({
      'scripts/alt-terms.txt': '\\bthirdprojectname\\b\n',
      'a.md': `thirdprojectname and ${otherProjectTerm} and ${projectTerm}\n`,
    });
    const run = scrub(dir, ['--project-terms', 'scripts/alt-terms.txt'], env);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(
      'scrub-check: project terms: --project-terms scripts/alt-terms.txt',
    );
    // One project-term hit, the named list's; the variable's and the local list's terms were not read.
    expect(run.stderr.match(/project term matched/g)).toHaveLength(1);
    expect(run.stdout).toBe('a.md:1:1\n');
    const missing = scrub(dir, ['--project-terms', 'scripts/none.txt'], env);
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain('scripts/none.txt is missing');
  });

  test('refuses a tracked scripts/scrub-denylist.local.txt and scans nothing', () => {
    const dir = repoWith({ [localList]: localListBody }, {}, null);
    const run = scrub(dir);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain(`${localList} is tracked; it must stay untracked`);
    expect(run.stdout).toBe('');
  });

  test('prints only the matched text of a generic hit, never the rest of its line', () => {
    // The whole line can hold text that is private on its own (an internal URL whose
    // path carries a project term), and CI logs are read by people outside the project. The output
    // shape is `path:line:` plus the match of the shape.
    const dir = repoWith({ 'a.md': `see https://${internalHost}/page neutralextraword here\n` });
    const run = scrub(dir, ['--project-terms', '/dev/null']);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain(`a.md:1:${internalHost}`);
    expect(run.stdout).not.toContain('neutralextraword');
    expect(run.stdout).not.toContain('see https');
  });

  test('a project term that is not a valid pattern exits 2 naming its index, and no stream carries the term', () => {
    // Git prints the pattern in its own compile error, so the check validates each
    // term silently and reports only the 1-based line of the list.
    const dir = repoWith({ 'a.md': 'nothing here\n' });
    const run = scrub(dir, ['--project-terms', termsFileWith('\\bokterm\\b\n(\n')]);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('scrub-check: project term 2 is not a valid pattern');
    expect(run.stdout).not.toContain('(');
    expect(run.stderr).not.toContain('(');
  });

  test('exits 2 when grep cannot run PCRE, never 0 or 3', () => {
    // A grep that exits 2 read as "no match" everywhere, so a missing PCRE passed
    // silently. The stub is written here, first on PATH.
    const stubDir = mkdtempSync(join(tmpdir(), 'cfq-stub-'));
    dirs.push(stubDir);
    writeFileSync(join(stubDir, 'grep'), '#!/bin/sh\nexit 2\n');
    chmodSync(join(stubDir, 'grep'), 0o755);
    const dir = repoWith({ 'a.md': `https://${trackerHost}/x\n` });
    const run = scrub(dir, [], { PATH: `${stubDir}:${process.env.PATH ?? ''}` });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('scrub-check: PCRE grep or sed /I unavailable');
  });

  test('reads a CRLF term list: a trailing carriage return does not hide the term', () => {
    // `read -r` keeps the \r, so a list saved on Windows matched nothing (fail-open).
    const crlfList = `# stand-in\r\n\\b${projectTerm}\\b\r\n`;
    const dir = repoWith({ 'a.md': `built for ${projectTerm} dashboards\n` }, {}, crlfList);
    const run = scrub(dir);
    expect(run.status).toBe(1);
    expect(run.stdout).toBe('a.md:1:2\n');
  });

  test('a generic match that a project term also matches prints [project term N], never its text', () => {
    // The host and email shapes match a whole label or address, and an internal label or a mail alias
    // is where a project term sits, so the printed match would carry the term into a CI log. The list
    // is a test-only file with one test-only term.
    const dir = repoWith({
      'a.md': `see https://${hostWithTerm}/x\n`,
      'b.md': `mail ${addressWithTerm} now\n`,
    });
    const terms = termsFileWith('# stand-in\n\\bzzprojectterm\\b\n');
    const run = scrub(dir, ['--project-terms', terms]);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('a.md:1:[project term 2]\n');
    expect(run.stdout).toContain('b.md:1:[project term 2]\n');
    // The project pass reports the same lines by index, as before.
    expect(run.stdout).toContain('a.md:1:2\n');
    expect(run.stdout).not.toContain('zzprojectterm');
    expect(run.stderr).not.toContain('zzprojectterm');
    // An empty project list screens nothing: the match prints as it did. (With NO list at all the
    // print is masked; see the next test.)
    const emptyList = scrub(dir, ['--project-terms', '/dev/null']);
    expect(emptyList.stdout).toContain(`a.md:1:${hostWithTerm}\n`);
  });

  test('with no project list a generic host or email match prints masked, never the raw token, and a loaded list keeps the screened print', () => {
    // The project list is the Protected CFQ_SCRUB_DENYLIST, which a merge-request pipeline from an
    // unprotected branch never receives, so the screen above compares against an EMPTY list there
    // and the raw token reached the log where a leak shows up first. With no list (the exit 3 path)
    // the host keeps its registered domain and loses every label before it; the address loses its
    // local part and every label of its domain but the last.
    const dir = repoWith(
      {
        'a.md': `see https://${hostWithTerm}/x\n`,
        'b.md': `mail ${addressWithTerm} now\n`,
      },
      {},
      null,
    );
    const run = scrub(dir);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('a.md:1:[masked].a2z.com\n');
    expect(run.stdout).toContain('b.md:1:[masked]@[masked].com\n');
    expect(run.stdout).not.toContain('zzprojectterm');
    expect(run.stderr).not.toContain('zzprojectterm');
    expect(run.stderr).toContain(skippedLine);
    // With a list loaded the screened print stays: a term hit prints [project term N], a clean host prints as itself.
    const listed = repoWith({ 'c.md': `see https://${internalHost}/x\n` });
    expect(scrub(listed).stdout).toContain(`c.md:1:${internalHost}\n`);
  });

  test('the account-id match is screened through the project list like the generic one', () => {
    // The account-id pass prints up to 24 characters of context between the key and the id, so a
    // project term inside that context would reach the log. The planted term is the test-only
    // `zzprojectterm`.
    const dir = repoWith({
      'a.md': `account zzprojectterm ${accountId}\n`,
      'b.md': `account ${accountId}\n`,
    });
    const terms = termsFileWith('# stand-in\n\\bzzprojectterm\\b\n');
    const run = scrub(dir, ['--project-terms', terms]);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('a.md:1:[project term 2]\n');
    // The control line carries no term: its match still prints.
    expect(run.stdout).toContain(`b.md:1:account ${accountId}\n`);
    expect(run.stdout).not.toContain('zzprojectterm');
    expect(run.stderr).not.toContain('zzprojectterm');
  });

  test('with no project list the account-id pass prints a masked shape, never the key context or the first eight digits', () => {
    // The match carries up to 24 characters of context between the key and the id, and with no
    // list there is nothing to screen it against. The digits themselves are the source
    // application's private id, so the print is a fixed shape that carries the last four only.
    // With a list the screened full match stays (see the previous test).
    const dir = repoWith(
      {
        'a.md': `account zzprojectterm ${accountId}\n`,
        'b.md': `arn:aws:iam::${accountId}:role/x\n`,
      },
      {},
      null,
    );
    const run = scrub(dir);
    expect(run.status).toBe(1);
    const lastFour = accountId.slice(-4);
    expect(run.stdout).toContain(`a.md:1:[account id ending ${lastFour}]\n`);
    expect(run.stdout).toContain(`b.md:1:[arn account id ending ${lastFour}]\n`);
    for (const stream of [run.stdout, run.stderr]) {
      expect(stream).not.toContain(accountId.slice(0, 8));
      expect(stream).not.toContain(accountId);
      expect(stream).not.toContain('zzprojectterm');
    }
  });

  test.each(['C', 'C.UTF-8'])(
    'refuses a UTF-16 list and a list whose line 1 is not valid UTF-8, exit 2, under LC_ALL=%s',
    (locale) => {
      // The BOM strip handles UTF-8 only. A UTF-16LE list (PowerShell `>`, Out-File) keeps
      // `\xFF\xFE` on line 1 and a NUL after every character, which `grep -P` compiled as literal
      // bytes in the C locale, so term 1 never matched and the outcome depended on the locale.
      const dir = repoWith({ 'a.md': `built for ${projectTerm} dashboards\n` });
      const env = { LC_ALL: locale };
      const utf16 = Buffer.concat([
        Buffer.from([0xff, 0xfe]),
        Buffer.from(`\\b${projectTerm}\\b\n`, 'utf16le'),
      ]);
      const wide = scrub(dir, ['--project-terms', termsFileWith(utf16)], env);
      expect(wide.status).toBe(2);
      expect(wide.stderr).toContain('NUL byte');
      expect(wide.stdout).toBe('');
      // No NUL, but line 1 starts with a byte that is not valid UTF-8 (a Latin-1 save); a
      // non-ASCII line 1 that IS valid is accepted (the next test).
      const latin1 = Buffer.concat([Buffer.from([0xe9]), Buffer.from(`\\b${projectTerm}\\b\n`)]);
      const high = scrub(dir, ['--project-terms', termsFileWith(latin1)], env);
      expect(high.status).toBe(2);
      expect(high.stderr).toContain('line 1 of the project list');
      expect(high.stdout).toBe('');
      expect(high.stderr).not.toContain(projectTerm);
      // The UTF-8 byte order mark is still stripped, so a list that starts with one runs.
      const bommed = scrub(
        dir,
        ['--project-terms', termsFileWith(`${bom}\\b${projectTerm}\\b\n`)],
        env,
      );
      expect(bommed.status).toBe(1);
      expect(bommed.stdout).toBe('a.md:1:1\n');
    },
  );

  test.each(['C', 'C.UTF-8'])(
    'checks the whole list for valid UTF-8: accepts a non-ASCII letter on line 1, refuses a Windows-1252 byte on line 5 by line number, under LC_ALL=%s',
    (locale) => {
      // A first-byte probe would refuse a valid UTF-8 list whose line 1 starts with a non-ASCII
      // letter and miss an invalid byte on any later line, which compiles as a raw byte under the
      // C locale and never matches (fail-open).
      const dir = repoWith({ 'a.md': `built for ${projectTerm} dashboards\n` });
      const env = { LC_ALL: locale };
      const eAcute = String.fromCharCode(0xc9);
      const accepted = scrub(
        dir,
        ['--project-terms', termsFileWith(`${eAcute}|\\b${projectTerm}\\b\n`)],
        env,
      );
      expect(accepted.status).toBe(1);
      expect(accepted.stdout).toBe('a.md:1:1\n');
      // Line 5 holds the single byte 0xe9, the Windows-1252 spelling of a letter, inside a comment: refused, line named, bytes not.
      const latin1 = Buffer.concat([
        Buffer.from(`# stand-in\n\\b${projectTerm}\\b\n# a\n# b\n# caf`),
        Buffer.from([0xe9]),
        Buffer.from('\n'),
      ]);
      const refused = scrub(dir, ['--project-terms', termsFileWith(latin1)], env);
      expect(refused.status).toBe(2);
      expect(refused.stderr).toContain('line 5 of the project list');
      expect(refused.stdout).toBe('');
      expect(refused.stderr).not.toContain(projectTerm);
      // One oracle: the grep -P line pattern decides on every host; iconv is not consulted.
      expect(readFileSync(join(repoRoot, script), 'utf8')).not.toContain('iconv');
    },
  );

  // The scripts are documented to run on bash 3.2 (macOS /bin/bash), where the first no-list
  // account hit died with `bad substitution` on a case-conversion expansion. Each entry is one
  // construct bash 3.2 does not have.
  const bash4Only: [string, RegExp][] = [
    ['case-conversion expansion', /\$\{[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?(,,?|\^\^?)/],
    ['transform expansion', /\$\{[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?@[QEPAaUuLK]/],
    ['case fall-through terminator', /;;?&/],
    ['pipe-stderr operator', /\|&/],
    ['associative array', /\b(declare|local|typeset)\s+-[A-Za-z]*A/],
    ['mapfile or readarray', /\b(mapfile|readarray)\b/],
    ['[[ -v test', /\[\[\s+-v\b/],
    // Four more shapes bash 3.2 lacks (append-both-streams redirect, 4.0; coprocess, 4.0;
    // nameref, 4.3; negative array subscript, 4.2).
    ['append-both-streams redirect', /&>>/],
    ['coprocess', /\bcoproc\b/],
    ['nameref', /\b(declare|local|typeset)\s+-[A-Za-z]*n/],
    ['negative array subscript', /\$\{[A-Za-z_][A-Za-z0-9_]*\[-[0-9]+\]/],
    // Also: global declare, 4.2; stepped brace range, 4.0; the single-bracket variable test, 4.2;
    // wait for any job, 4.3.
    ['declare -g', /\b(declare|local|typeset)\s+-[A-Za-z]*g/],
    ['stepped brace range', /\{[0-9]+\.\.[0-9]+\.\.[0-9]+\}/],
    ['[ -v test', /(^|[^[])\[\s+-v\b/],
    ['wait -n', /\bwait\s+-[A-Za-z]*n/],
  ];
  function bash4Findings(text: string): string[] {
    const found: string[] = [];
    for (const [i, line] of text.split('\n').entries()) {
      for (const [label, shape] of bash4Only) {
        if (shape.test(line)) {
          found.push(`line ${i + 1}: ${label}`);
        }
      }
    }
    return found;
  }

  test('the detector flags each bash-4-only construct and passes the bash-3.2 spelling of the same code', () => {
    const planted = [
      'if [[ ${text,,} == arn:* ]]; then :; fi',
      'x=${text^^}',
      'y=${text@Q}',
      'case $a in x) :;& y) :;; esac',
      'cmd |& tee log',
      'declare -A table',
      'mapfile -t rows < f',
      'readarray -t rows < f',
      'if [[ -v name ]]; then :; fi',
      'cmd &>> log',
      'coproc worker { :; }',
      'declare -n ref=name',
      'local -n ref=name',
      'last=${rows[-1]}',
      'declare -g counter=0',
      'for i in {1..9..2}; do :; done',
      'if [ -v name ]; then :; fi',
      'wait -n',
    ];
    expect(bash4Findings(planted.join('\n'))).toHaveLength(planted.length);
    const safe = [
      'if [[ $text == [Aa][Rr][Nn]:* ]]; then :; fi',
      'terms=(${terms[@]+"${terms[@]}"})',
      'for i in "${!project_list[@]}"; do :; done',
      'n=${#paths[@]}',
      'x=${line#!}; y=${bad%%:*}; z=${digits: -4}',
      'case $a in x) :;; esac',
      'cmd >> log 2>&1; cmd &> log',
      'declare -a rows; local -r fixed=1',
      'first=${rows[0]}; last=${rows[${#rows[@]}-1]}',
      'declare -a rows; for i in {1..9}; do :; done; wait; wait "$pid"',
      'if [ -n "$name" ] && [[ $x == *-v* ]]; then :; fi',
    ];
    expect(bash4Findings(safe.join('\n'))).toEqual([]);
  });

  test.each(['scripts/scrub-check.sh', 'scripts/release-check.sh'])(
    '%s uses no construct that bash 3.2 lacks, and a finding names its line',
    (file) => {
      expect(bash4Findings(readFileSync(join(repoRoot, file), 'utf8'))).toEqual([]);
    },
  );

  // A non-ASCII term is valid UTF-8 and was accepted, but the term greps ran in byte mode with
  // ASCII-only case folding, so `É` never matched `é` in the tree (fail-open). A project list that
  // holds a non-ASCII term runs the project-term passes under the first UTF-8 locale that folds
  // case (C.UTF-8, C.utf8, the ambient UTF-8 charmap, then the entries of `locale -a`), else it is
  // refused.
  // The fake-host harness (the locale and grep stand-ins, the observer, the host probes) is
  // test/support/locale-host.ts, shared with test/release-check.test.ts; the tests of the harness
  // itself are below, after the cases that use it.
  const scrubTools = ['bash', 'git', 'grep', 'sed', 'wc', 'tr', 'mktemp', 'rm'];
  // The project-term pass only: the generic pass runs under LC_ALL=C whatever the list holds.
  const watchTermGreps: Observe = { tool: 'git', when: projectTerm };
  const watchEveryGitGrep: Observe = { tool: 'git', when: 'grep -I -z -n' };

  test.each(['C', 'C.UTF-8'])(
    'a list with a non-ASCII term folds case over the tree, or is refused on a host where no UTF-8 locale does: É in the list hits é in a file, under LC_ALL=%s',
    (locale) => {
      const dir = repoWith({ 'a.md': `caf${eLower} au lait\n` });
      const run = scrub(dir, ['--project-terms', termsFileWith(`${eUpper}\n`)], { LC_ALL: locale });
      // The expectation is derived the way the real-machine case below derives its own: where
      // some candidate folds case on this machine the term hits; where none does (no C.UTF-8 or
      // C.utf8 that loads, no listed UTF-8 locale) the list is refused. Under CFQ_EXPECT_FOLD (the
      // CI test job) the refusal arm fails and the choice must equal it.
      console.info(
        `scrub-check fold arm under LC_ALL=${locale}: chosen ${hostChosen() ?? 'none (refusal)'}`,
      );
      expect(foldGuardProblem(hostChosen(), expectedFold())).toBeNull();
      if (hostChosen() === null) {
        expect(run.status).toBe(2);
        expect(run.stderr).toContain('no UTF-8 locale on this host folds case');
        expect(run.stdout).toBe('');
      } else {
        expect(run.status).toBe(1);
        expect(run.stdout).toBe('a.md:1:1\n');
      }
    },
  );

  test('a list with a non-ASCII byte is refused when no UTF-8 locale is installed, naming the line; the other lists are not', () => {
    const dir = repoWith({ 'a.md': `caf${eLower} au lait ${projectTerm}\n` });
    // A fake host where no UTF-8 locale folds case (C.UTF-8 and C.utf8 are candidates whatever
    // `locale -a` lists, so only a host whose probe fails for every candidate can refuse; the real
    // machine's own locales decide nothing here).
    const none = fakeHost([]);
    const refused = scrub(dir, ['--project-terms', termsFileWith(`# a\n# b\n${eUpper}\n`)], none);
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain('non-ASCII terms need a UTF-8 locale on this host');
    expect(refused.stderr).toContain('line 3 of the project list');
    expect(refused.stdout).toBe('');
    expect(refused.stderr).not.toContain(eUpper);
    // An empty `locale -a` is the same refusal.
    const empty = scrub(dir, ['--project-terms', termsFileWith(`${eUpper}\n`)], {
      ...stubLocaleEnv('', undefined, []),
      LC_ALL: 'C',
    });
    expect(empty.status).toBe(2);
    expect(empty.stderr).toContain('non-ASCII terms need a UTF-8 locale on this host');
    // Controls: an ASCII-only list needs no locale, and a UTF-8 byte order mark on line 1 is stripped, not a non-ASCII byte.
    const ascii = scrub(dir, ['--project-terms', termsFileWith(`\\b${projectTerm}\\b\n`)], none);
    expect(ascii.status).toBe(1);
    expect(ascii.stdout).toBe('a.md:1:1\n');
    const bommed = scrub(
      dir,
      ['--project-terms', termsFileWith(`${bom}\\b${projectTerm}\\b\n`)],
      none,
    );
    expect(bommed.status).toBe(1);
    expect(bommed.stdout).toBe('a.md:1:1\n');
    // Either spelling of the UTF-8 C locale admits the list, whatever `locale -a` lists: glibc
    // spells it `C.utf8`, other systems `C.UTF-8`. The real machine must hold the name for the É
    // to hit é, so the run is on the real grep for the one the host folds under and on the fake
    // probe for the other.
    for (const name of ['C.utf8', 'C.UTF-8']) {
      const ok = scrub(dir, ['--project-terms', termsFileWith(`${eUpper}\n`)], fakeHost([name]));
      expect([name, ok.stderr.includes('need a UTF-8 locale')]).toEqual([name, false]);
      expect([name, ok.status]).toEqual([name, foldsOnHost(name) ? 1 : 0]);
    }
  });

  // ONE candidate order on every host, whether or not a `locale` command exists: C.UTF-8,
  // C.utf8, the ambient UTF-8 charmap (LC_ALL, then LC_CTYPE, then LANG, as the C library reads
  // them), then every `locale -a` entry ending in .UTF-8 or .utf8 (a `locale -a` that exits
  // non-zero contributes nothing); a name is tried once; the first that passes the case-folding
  // probe wins; none passing is the refusal. The table runs on a FAKE host (a grep stub answers
  // the probe from `folds` and logs each probe), so the order is pinned the same on the development host,
  // the CI image (C, C.utf8, POSIX only) and a laptop; the git stub shows which LC_ALL the
  // project-term passes saw. The real machine's own locales are tested in the real-host case
  // below.
  type Order = [
    name: string,
    listing: string,
    folds: string[],
    vars: Record<string, string>,
    probed: string[],
    chosen: string | null,
  ];
  test.each<Order>([
    [
      'only en_US.UTF-8 is listed (macOS)',
      'C\nen_US.UTF-8\nPOSIX\n',
      ['en_US.UTF-8'],
      {},
      [...cOrder, 'en_US.UTF-8'],
      'en_US.UTF-8',
    ],
    [
      'C.utf8 folds: it wins over a listed en_US.UTF-8',
      'en_US.UTF-8\nC.utf8\n',
      ['C.utf8', 'en_US.UTF-8'],
      {},
      cOrder,
      'C.utf8',
    ],
    [
      'C.UTF-8 folds: the first probe wins over a listed de_DE.utf8',
      'de_DE.utf8\nC.UTF-8\n',
      ['C.UTF-8', 'de_DE.utf8'],
      {},
      ['C.UTF-8'],
      'C.UTF-8',
    ],
    [
      'the first of two listed non-C entries',
      'de_DE.utf8\nen_US.UTF-8\n',
      ['de_DE.utf8', 'en_US.UTF-8'],
      {},
      [...cOrder, 'de_DE.utf8'],
      'de_DE.utf8',
    ],
    [
      'a non-UTF-8 charmap is never probed',
      'en_US.ISO-8859-1\nen_US.UTF-8\n',
      ['en_US.ISO-8859-1', 'en_US.UTF-8'],
      {},
      [...cOrder, 'en_US.UTF-8'],
      'en_US.UTF-8',
    ],
    [
      'only non-UTF-8 charmaps are listed: refused',
      'C\nen_US.ISO-8859-1\nPOSIX\n',
      ['en_US.ISO-8859-1'],
      {},
      cOrder,
      null,
    ],
    [
      'a listed name that does not fold is skipped',
      'xx_XX.UTF-8\nde_DE.utf8\n',
      ['de_DE.utf8'],
      {},
      [...cOrder, 'xx_XX.UTF-8', 'de_DE.utf8'],
      'de_DE.utf8',
    ],
    [
      'a listed name that does not fold, with none left: refused',
      'xx_XX.UTF-8\n',
      [],
      {},
      [...cOrder, 'xx_XX.UTF-8'],
      null,
    ],
    [
      'a listed name already tried is probed once',
      'C.utf8\nen_US.UTF-8\n',
      ['en_US.UTF-8'],
      {},
      [...cOrder, 'en_US.UTF-8'],
      'en_US.UTF-8',
    ],
    [
      'the ambient UTF-8 charmap comes before the listing',
      'en_US.UTF-8\n',
      ['fr_FR.UTF-8', 'en_US.UTF-8'],
      { LC_ALL: 'fr_FR.UTF-8' },
      [...cOrder, 'fr_FR.UTF-8'],
      'fr_FR.UTF-8',
    ],
    [
      'LC_CTYPE outranks LANG as the ambient charmap',
      'C\n',
      ['de_DE.utf8', 'en_US.UTF-8'],
      charmaps('', 'de_DE.utf8', 'en_US.UTF-8'),
      [...cOrder, 'de_DE.utf8'],
      'de_DE.utf8',
    ],
    [
      'LC_ALL=C outranks a UTF-8 LANG: LANG is no candidate (the same with or without a locale command)',
      'C\nPOSIX\n',
      ['en_US.UTF-8'],
      charmaps('C', '', 'en_US.UTF-8'),
      cOrder,
      null,
    ],
    [
      'an ambient charmap that is a fixed candidate is probed once',
      'C\n',
      [],
      { LC_ALL: 'C.UTF-8' },
      cOrder,
      null,
    ],
  ])('candidate order, %s', (_name, listing, folds, vars, probed, chosen) => {
    const dir = repoWith({ 'a.md': `built for ${projectTerm} dashboards\n` });
    const env = { ...fakeHost(folds, listing, watchTermGreps), ...vars };
    const run = scrub(
      dir,
      ['--project-terms', termsFileWith(`${eUpper}|\\b${projectTerm}\\b\n`)],
      env,
    );
    expect(probedLocales(env)).toEqual(probed);
    if (chosen === null) {
      expect(run.status).toBe(2);
      expect(run.stderr).toContain('non-ASCII terms need a UTF-8 locale on this host');
      expect(run.stderr).toContain('no UTF-8 locale on this host folds case');
      expect(run.stdout).toBe('');
      expect(seenLocales(env)).toEqual([]);
    } else {
      expect(run.stderr).not.toContain('non-ASCII terms need a UTF-8 locale');
      expect(run.status).toBe(1);
      expect(run.stdout).toBe('a.md:1:1\n');
      const seen = seenLocales(env);
      expect(seen.length).toBeGreaterThan(0);
      expect(new Set(seen)).toEqual(new Set([chosen]));
    }
  });

  test('a `locale -a` that exits non-zero contributes no candidate, however much it printed', () => {
    const dir = repoWith({ 'a.md': `built for ${projectTerm} dashboards\n` });
    const env = fakeHost(['en_US.UTF-8']);
    const stubDir = (env.PATH ?? '').split(':')[0];
    writeFileSync(join(stubDir, 'locale'), '#!/bin/sh\nprintf "en_US.UTF-8\\n"\nexit 1\n');
    const run = scrub(
      dir,
      ['--project-terms', termsFileWith(`${eUpper}|\\b${projectTerm}\\b\n`)],
      env,
    );
    expect(probedLocales(env)).toEqual(cOrder);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('no UTF-8 locale on this host folds case');
    // The refusal says why the installed locales were never listed.
    expect(run.stderr).toContain(
      '(each candidate failed a case-folding probe); locale -a exited non-zero, so the installed locales were not listed)',
    );
  });

  // The same on the machine that runs the tests, with ITS locales. The expected name is derived
  // from the host's own `locale -a` (the first C.UTF-8, C.utf8 or listed .UTF-8/.utf8 entry that
  // passes a probe this test runs itself, the same é/É grep the script runs), so the case is
  // green on the development host (a non-C locale is installed), on the CI image (C.utf8 only) and on a host
  // with no UTF-8 locale (the refusal path is asserted instead of the run). The stub lists what
  // the host's `locale -a` listed, '' after a non-zero exit, as the derivation does; and the test
  // has ONE title on every machine: the arm this host takes is decided inside it, from what
  // hostNonC() and hostC() return, and logged.
  test('on this host the passes run under the first of C.UTF-8, C.utf8 and the listed UTF-8 locales that folds case, or the list is refused', () => {
    const dir = repoWith({ 'a.md': `caf${eLower} au lait ${projectTerm}\n` });
    const list = termsFileWith(`${eUpper}|\\b${projectTerm}\\b\n`);
    const nonC = hostNonC();
    const cName = hostC();
    const arm =
      nonC !== null
        ? `a non-C UTF-8 locale (${nonC})`
        : cName !== null
          ? `only ${cName}`
          : 'no UTF-8 locale';
    const chosen = hostChosen();
    console.info(`scrub-check real-host arm on this host: ${arm}; chosen ${chosen ?? 'none'}`);
    expect(foldGuardProblem(chosen, expectedFold())).toBeNull();
    const env = { ...stubLocaleEnv(hostLocaleListing(), watchTermGreps), LC_ALL: 'C' };
    const run = scrub(dir, ['--project-terms', list], env);
    if (chosen === null) {
      expect([arm, run.status]).toEqual([arm, 2]);
      expect(run.stderr).toContain('no UTF-8 locale on this host folds case');
    } else {
      expect([arm, run.status]).toEqual([arm, 1]);
      expect(run.stdout).toBe('a.md:1:1\n');
      expect(new Set(seenLocales(env))).toEqual(new Set([chosen]));
    }
    // With a non-C locale installed: when the C names do not fold (a fake probe says so), that
    // locale carries a REAL fold.
    if (nonC !== null) {
      const viaNonC = scrub(
        dir,
        ['--project-terms', termsFileWith(`${eUpper}\n`)],
        fakeHost([nonC], `C\n${nonC}\nPOSIX\n`),
      );
      expect(viaNonC.status).toBe(1);
      expect(viaNonC.stdout).toBe('a.md:1:1\n');
    }
  });

  // The fake probe answers exactly the call the script makes (arguments and stdin; see
  // test/support/locale-host.ts), so the script's probe is pinned here byte for byte, and a copy
  // whose probe is weakened to `a` against `A` is shown NOT to be answered by the fake host (its
  // probe log stays empty), where the committed script's is.
  test('the case-folding probe is a lower-case e-acute against an upper-case one under the candidate locale (static)', () => {
    expect(readFileSync(join(repoRoot, script), 'utf8')).toContain(foldProbeLine);
  });

  test('a copy of the script whose probe is weakened to a against A is not answered by the fake host', () => {
    const dir = repoWith({ 'a.md': `built for ${projectTerm} dashboards\n` });
    const list = termsFileWith(`${eUpper}|\\b${projectTerm}\\b\n`);
    const committedEnv = fakeHost(['C.UTF-8']);
    expect(scrub(dir, ['--project-terms', list], committedEnv).status).toBe(1);
    expect(probedLocales(committedEnv)).toEqual(['C.UTF-8']);
    writeFileSync(
      join(dir, script),
      mutate(
        readFileSync(join(repoRoot, script), 'utf8'),
        foldProbeLine,
        "printf '%s\\n' a | LC_ALL=$1 grep -q -i -P A 2>/dev/null",
      ),
    );
    const weakEnv = fakeHost(['C.UTF-8']);
    scrub(dir, ['--project-terms', list], weakEnv);
    expect(probedLocales(weakEnv)).toEqual([]);
  });

  // The CI `test` job sets CFQ_EXPECT_FOLD to the locale the scripts must choose on its image, so
  // a runner image that loses its UTF-8 locale turns the real-host cases red instead of taking
  // the refusal arm in silence.
  test('CFQ_EXPECT_FOLD: unset or empty expects nothing; set, the host choice must equal it and the refusal arm fails (planted controls)', () => {
    expect(expectedFold({})).toBeNull();
    expect(expectedFold({ CFQ_EXPECT_FOLD: '' })).toBeNull();
    expect(expectedFold({ CFQ_EXPECT_FOLD: 'C.UTF-8' })).toBe('C.UTF-8');
    expect(foldGuardProblem('C.UTF-8', null)).toBeNull();
    expect(foldGuardProblem(null, null)).toBeNull();
    expect(foldGuardProblem('C.UTF-8', 'C.UTF-8')).toBeNull();
    expect(foldGuardProblem('C.utf8', 'C.UTF-8')).toContain('choose C.utf8');
    expect(foldGuardProblem(null, 'C.UTF-8')).toContain('no UTF-8 locale');
  });

  // The tests of the shared harness itself (test/support/locale-host.ts), run once, here.
  test('the fake probe reads all of its stdin before it answers, so a large writer is not cut off by SIGPIPE; a reader that exits at once is (control)', () => {
    const env = fakeHost(['C.utf8']);
    const stubDir = (env.PATH ?? '').split(':')[0];
    const early = join(stubDir, 'early');
    writeFileSync(early, '#!/bin/sh\nexit 0\n');
    chmodSync(early, 0o755);
    // 100000 bytes are more than a pipe holds, so a reader that exits without reading makes the writer die of SIGPIPE (status 141).
    // PIPESTATUS gives each stage's own status, so the answer of the last stage cannot hide it.
    const stages = (reader: string): string[] => {
      const shellEnv: NodeJS.ProcessEnv = { ...process.env, ...env, LC_ALL: 'C.utf8' };
      // spawnBash refuses an environment that holds BASH_ENV, and the shell reads no startup file, so the test process's is left out.
      delete shellEnv.BASH_ENV;
      const result = spawnBash(
        [
          '-c',
          `head -c 100000 /dev/zero | tr '\\0' a | "$0" -q -i -P "$1"; echo "\${PIPESTATUS[*]}"`,
          reader,
          eUpper,
        ],
        { env: shellEnv },
      );
      return result.stdout.trim().split(' ');
    };
    expect(stages(join(stubDir, 'grep')).slice(0, 2)).toEqual(['0', '0']);
    expect(stages(early)[1]).toBe('141');
  });

  test('the fake probe answers only the exact probe (arguments and stdin); any other call goes to the real grep', () => {
    const env = fakeHost(['C.utf8']);
    const wrapper = join((env.PATH ?? '').split(':')[0], 'grep');
    const call = (args: string[], input: string, locale = 'C.utf8'): number | null =>
      spawnSync(wrapper, args, {
        input,
        encoding: 'utf8',
        env: { ...process.env, ...env, LC_ALL: locale },
      }).status;
    expect(call(['-q', '-i', '-P', eUpper], `${eLower}\n`)).toBe(0);
    expect(call(['-q', '-i', '-P', eUpper], `${eLower}\n`, 'C')).toBe(1);
    // Weakened arguments, or the exact arguments with other input: the real grep decides, and nothing matches here where a probe
    // matched by its flags alone would have said yes.
    expect(call(['-q', '-i', '-P', 'a'], 'b\n')).toBe(1);
    expect(call(['-q', '-i', '-P', eUpper], 'b\n')).toBe(1);
    expect(call(['-q', '-i', '-P', 'a'], 'A\n')).toBe(0);
    expect(probedLocales(env)).toEqual(['C.utf8', 'C']);
  });

  test('the harness refuses an observed tool it does not model, in both environment builders', () => {
    const unmodeled = { tool: 'sed' as never, when: 'x' };
    expect(() => stubLocaleEnv('', unmodeled)).toThrow('models an observed grep or git, not sed');
    expect(() => noLocaleEnv(['bash'], unmodeled)).toThrow(
      'models an observed grep or git, not sed',
    );
  });

  test('an observer on grep and a fake probe share one wrapper, so the probe is answered and the watched call is logged', () => {
    const env = fakeHost(['C.utf8'], 'C\nPOSIX\n', { tool: 'grep', when: 'needle' });
    const wrapper = join((env.PATH ?? '').split(':')[0], 'grep');
    const run = (args: string[], input: string): number | null =>
      spawnSync(wrapper, args, {
        input,
        encoding: 'utf8',
        env: { ...process.env, ...env, LC_ALL: 'C.utf8' },
      }).status;
    expect(run(['-q', '-i', '-P', eUpper], `${eLower}\n`)).toBe(0);
    expect(run(['-q', 'needle'], 'hay\n')).toBe(1);
    expect(probedLocales(env)).toEqual(['C.utf8']);
    expect(seenLocales(env)).toEqual(['C.utf8']);
  });

  // The locale choice and BYTE_ESCAPE are copied between the two scripts until a sourced
  // scripts/lib/term-locale.sh lands. Until then the copies must not drift: this reads the pieces
  // both scripts carry verbatim and compares them after the message prefix is swapped.
  function localeBlocks(text: string): string[] {
    const piece = (from: string, to: string): string => {
      const start = text.indexOf(from);
      const end = text.indexOf(to, start);
      if (start < 0 || end < 0) {
        throw new Error(`locale block anchors not found: ${from}`);
      }
      return text.slice(start, end + to.length);
    };
    return [
      piece('folds_case() {\n', '\n}\n'),
      piece("  utf8_locale=''\n", '  done <<<"$candidates"\n'),
      piece("BYTE_ESCAPE='", "'\n"),
    ];
  }

  test('the locale-choice blocks of the two scripts are identical after the message prefix is swapped (a drift detector until a sourced lib lands)', () => {
    const swap = (text: string): string => text.split('release-check:').join('scrub-check:');
    const scrubBlocks = localeBlocks(
      readFileSync(join(repoRoot, 'scripts/scrub-check.sh'), 'utf8'),
    );
    const releaseText = readFileSync(join(repoRoot, 'scripts/release-check.sh'), 'utf8');
    // A slice that came out empty would compare equal to another empty one.
    expect(scrubBlocks.map((block) => block.length).every((length) => length > 100)).toBe(true);
    expect(localeBlocks(releaseText).map(swap)).toEqual(scrubBlocks);
    // Control: one byte of difference in a copy is seen.
    const drifted = mutate(releaseText, 'add_candidate C.utf8\n', 'add_candidate C.utf9\n');
    expect(localeBlocks(drifted).map(swap)).not.toEqual(scrubBlocks);
  });

  test('with no locale command (musl, busybox) a UTF-8 charmap in LC_ALL, LC_CTYPE or LANG is accepted, else the refusal names the missing command', () => {
    const dir = repoWith({ 'a.md': `built for ${projectTerm} dashboards\n` });
    const list = termsFileWith(`${eUpper}|\\b${projectTerm}\\b\n`);
    // The effective charmap is the first non-empty of LC_ALL, LC_CTYPE, LANG, as the C library
    // reads them. C.UTF-8 and C.utf8 are tried first here too, so a host with GNU grep and no
    // `locale` binary is usable through C.UTF-8, and the charmap variables come after them on the
    // fake host's probe.
    const accepted: [string, string[], Record<string, string>, string[], string][] = [
      [
        'C.UTF-8 loads: no locale command is needed',
        ['C.UTF-8'],
        charmaps('', '', ''),
        ['C.UTF-8'],
        'C.UTF-8',
      ],
      ['C.utf8 loads', ['C.utf8'], charmaps('', '', ''), cOrder, 'C.utf8'],
      [
        'LANG',
        ['en_US.UTF-8'],
        charmaps('', '', 'en_US.UTF-8'),
        [...cOrder, 'en_US.UTF-8'],
        'en_US.UTF-8',
      ],
      [
        'LC_CTYPE over LANG',
        ['de_DE.utf8'],
        charmaps('', 'de_DE.utf8', 'C'),
        [...cOrder, 'de_DE.utf8'],
        'de_DE.utf8',
      ],
      [
        'LC_ALL over both',
        ['fr_FR.UTF-8'],
        charmaps('fr_FR.UTF-8', 'C', 'C'),
        [...cOrder, 'fr_FR.UTF-8'],
        'fr_FR.UTF-8',
      ],
    ];
    for (const [name, folds, vars, probed, expected] of accepted) {
      const env = noLocaleEnv(scrubTools, watchTermGreps, folds);
      const run = scrub(dir, ['--project-terms', list], { ...env, ...vars });
      expect([name, run.status, run.stderr.includes('need a UTF-8 locale')]).toEqual([
        name,
        1,
        false,
      ]);
      expect(run.stdout).toBe('a.md:1:1\n');
      expect([name, new Set(seenLocales(env))]).toEqual([name, new Set([expected])]);
      expect([name, probedLocales(env)]).toEqual([name, probed]);
    }
    // Refused: no candidate folds case. A UTF-8 name that no variable carries is never probed (the fake host would accept it).
    const refused: [string, Record<string, string>][] = [
      ['no variable names a charmap', charmaps('', '', '')],
      ['a non-UTF-8 LANG', charmaps('', '', 'C')],
      ['LC_ALL=C outranks a UTF-8 LANG', charmaps('C', '', 'en_US.UTF-8')],
    ];
    for (const [name, vars] of refused) {
      const env = noLocaleEnv(scrubTools, undefined, ['en_US.UTF-8']);
      const run = scrub(dir, ['--project-terms', list], { ...env, ...vars });
      expect([name, probedLocales(env)]).toEqual([name, cOrder]);
      expect([name, run.status]).toEqual([name, 2]);
      expect(run.stderr).toContain('non-ASCII terms need a UTF-8 locale on this host');
      expect(run.stderr).toContain('the locale command is not installed');
      expect(run.stderr).not.toContain('locale -a lists');
      expect(run.stdout).toBe('');
    }
    // Control: an ASCII-only list needs no locale command at all.
    const ascii = scrub(dir, ['--project-terms', termsFileWith(`\\b${projectTerm}\\b\n`)], {
      ...noLocaleEnv(scrubTools),
      ...charmaps('', '', ''),
    });
    expect(ascii.status).toBe(1);
    expect(ascii.stdout).toBe('a.md:1:1\n');
  });

  // Only a TERM line counts as "the list holds a non-ASCII byte". A comment, the `# sample:`
  // directive and an allow line do not, so a UTF-8 comment no longer refuses the list on a host
  // that lists no UTF-8 locale.
  test('a UTF-8 comment, sample directive or allow line is accepted on a host with no UTF-8 locale; a non-ASCII term still names its own line', () => {
    const dir = repoWith({ 'a.md': `built for ${projectTerm} dashboards\n` });
    const none = fakeHost([]);
    const accented = String.fromCharCode(0xe9);
    const list = `# caf${accented} notes\n# sample: caf${accented}\n!caf${accented}[.]example\n\\b${projectTerm}\\b\n`;
    const run = scrub(dir, ['--project-terms', termsFileWith(list)], none);
    expect(run.stderr).not.toContain('non-ASCII terms need a UTF-8 locale');
    expect(run.status).toBe(1);
    expect(run.stdout).toBe('a.md:1:4\n');
    // The same comment above a non-ASCII TERM: refused, and the line named is the term's (line 2), not the comment's.
    const refused = scrub(
      dir,
      ['--project-terms', termsFileWith(`# caf${accented}\n${eUpper}\n`)],
      none,
    );
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain('line 2 of the project list');
    expect(refused.stderr).not.toContain('line 1 of the project list');
  });

  // The non-ASCII test used to tolerate a byte order mark at the start of ANY line, which was
  // sound only because the byte-order-mark refusal ran first. The mark is now stripped from line
  // 1 only, before the test, so a mark on a later line is a non-ASCII byte whatever the refusal
  // does. The planted copy disarms that refusal (the order the test pins).
  test('a byte order mark on a later line counts as non-ASCII even when the byte-order-mark refusal is disarmed', () => {
    const joined = `\\b${projectTerm}\\b\n# second file\n${bom}\\b${otherProjectTerm}\\b\n`;
    const none = fakeHost([]);
    const committed = scrub(repoWith({ 'a.md': 'nothing here\n' }), [
      '--project-terms',
      termsFileWith(joined),
    ]);
    expect(committed.status).toBe(2);
    expect(committed.stderr).toContain('byte order mark');
    const planted = repoWith({ 'a.md': 'nothing here\n' });
    writeFileSync(
      join(planted, script),
      mutate(
        readFileSync(join(repoRoot, script), 'utf8'),
        '! { [ "$bom_line" -eq 1 ] && [ "$bom_off" -eq 0 ]; }',
        '[ "$bom_line" -eq 0 ]',
      ),
    );
    const run = scrub(planted, ['--project-terms', termsFileWith(joined)], none);
    expect(run.status).toBe(2);
    expect(run.stderr).not.toContain('byte order mark');
    expect(run.stderr).toContain('non-ASCII terms need a UTF-8 locale on this host');
    expect(run.stderr).toContain('line 3 of the project list');
    // Line 1's mark is still stripped, not counted: the same host accepts a list that starts with one.
    const first = scrub(
      planted,
      ['--project-terms', termsFileWith(`${bom}\\b${projectTerm}\\b\n`)],
      none,
    );
    expect(first.status).toBe(0);
  });

  test.each(['C', 'C.UTF-8'])(
    'refuses a UTF-8 byte order mark on any line but the first, naming the line, under LC_ALL=%s',
    (locale) => {
      // A list made by concatenating files carries one BOM per file; the one mid-list is bytes in front of its term, which then
      // matches nothing (fail-open). Line 1's BOM is still stripped.
      const dir = repoWith({ 'a.md': `built for ${projectTerm} dashboards\n` });
      const env = { LC_ALL: locale };
      const joined = `\\b${projectTerm}\\b\n# second file\n${bom}\\b${otherProjectTerm}\\b\n`;
      const run = scrub(dir, ['--project-terms', termsFileWith(joined)], env);
      expect(run.status).toBe(2);
      expect(run.stderr).toContain('line 3 of the project list');
      expect(run.stderr).toContain('byte order mark');
      expect(run.stdout).toBe('');
      expect(run.stderr).not.toContain(otherProjectTerm);
      // A BOM on line 1 and another on line 2: line 2 is the one named.
      const both = scrub(dir, ['--project-terms', termsFileWith(`${bom}# a\n${bom}# b\n`)], env);
      expect(both.status).toBe(2);
      expect(both.stderr).toContain('line 2 of the project list');
      const first = scrub(
        dir,
        ['--project-terms', termsFileWith(`${bom}\\b${projectTerm}\\b\n`)],
        env,
      );
      expect(first.status).toBe(1);
      expect(first.stdout).toBe('a.md:1:1\n');
      // `cat a.txt b.txt` where a.txt lacks a final newline puts the second file's mark in the
      // MIDDLE of a line, which the line-start check passed; the mark is refused anywhere but the
      // first three bytes of line 1.
      const glued = `\\b${projectTerm}\\b${bom}\\b${otherProjectTerm}\\b\n`;
      const mid = scrub(dir, ['--project-terms', termsFileWith(glued)], env);
      expect(mid.status).toBe(2);
      expect(mid.stderr).toContain('line 1 of the project list');
      expect(mid.stderr).toContain('byte order mark');
      expect(mid.stdout).toBe('');
      const later = scrub(
        dir,
        ['--project-terms', termsFileWith(`# a\n# b${bom}\n\\b${projectTerm}\\b\n`)],
        env,
      );
      expect(later.status).toBe(2);
      expect(later.stderr).toContain('line 2 of the project list');
    },
  );

  // In PCRE UTF mode `\xHH` is a CODE POINT, so a term spelled with a byte escape stops matching
  // the moment another line puts the list under a UTF-8 locale. Under a UTF-8 locale such a term
  // is refused by line; an ASCII list keeps its byte escapes.
  test('a byte escape in a term is refused under a UTF-8 locale and accepted under C', () => {
    const dir = repoWith({ 'a.md': `caf${eLower} au lait\n` });
    const escaped = 'caf\\xC3\\xA9';
    // A literal non-ASCII term that occurs nowhere in the tree: it puts the list under a UTF-8 locale and matches nothing itself.
    const forcing = String.fromCharCode(0x416);
    const refused = scrub(dir, ['--project-terms', termsFileWith(`${escaped}\n${forcing}\n`)], {
      LC_ALL: 'C',
    });
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain('line 1 of the project list');
    expect(refused.stderr).toContain('byte escape');
    expect(refused.stderr).toContain('write the character itself');
    expect(refused.stdout).toBe('');
    for (const spelling of ['caf\\x{E9}', 'caf\\x{0100}', 'caf\\xe9']) {
      const run = scrub(dir, ['--project-terms', termsFileWith(`${spelling}\n${forcing}\n`)], {
        LC_ALL: 'C',
      });
      expect([spelling, run.status]).toEqual([spelling, 2]);
    }
    // Not byte escapes: ASCII escapes, in either form, and a literal character.
    for (const ok of ['caf\\x41', 'caf\\x{41}', 'caf\\x7F']) {
      const run = scrub(dir, ['--project-terms', termsFileWith(`${ok}\n${forcing}\n`)], {
        LC_ALL: 'C',
      });
      expect([ok, run.status]).toEqual([ok, 0]);
    }
    // Under C (an ASCII list) the escaped term still matches the bytes, as before.
    const ascii = scrub(dir, ['--project-terms', termsFileWith(`${escaped}\n`)], { LC_ALL: 'C' });
    expect(ascii.status).toBe(1);
    expect(ascii.stdout).toBe('a.md:1:1\n');
  });

  // An octal escape `\200`-`\377` and `\o{...}` at or above 0x80 are code points under a UTF-8
  // locale just as `\x80`+ are; `\101`-`\177` and `\o{41}` are ASCII and pass. Only an escape
  // preceded by an EVEN number of backslashes is one (`\\xC3` is a literal backslash followed by
  // xC3). Leading zeros in `\x{...}` and `\o{...}` do not hide the value. The run is on a fake
  // host whose C.utf8 folds case, so a refusal here is the byte-escape refusal and nothing else.
  test('octal and \\o{} byte escapes are refused under a UTF-8 locale, ASCII ones pass, an escaped backslash is no escape, an ASCII list keeps them', () => {
    const dir = repoWith({ 'a.md': `caf${eLower} au lait\n` });
    const forcing = String.fromCharCode(0x416);
    const env = fakeHost(['C.utf8'], 'C\nC.utf8\nPOSIX\n');
    const run = (term: string): Run =>
      scrub(dir, ['--project-terms', termsFileWith(`${term}\n${forcing}\n`)], env);
    const refused = [
      'caf\\303\\251',
      'caf\\200',
      'caf\\377',
      'caf\\o{200}',
      'caf\\o{0377}',
      'caf\\o{1000}',
      'caf\\x{0080}', // leading zeros
      'caf\\x{00E9}',
    ];
    for (const term of refused) {
      const result = run(term);
      expect([term, result.status, result.stderr.includes('byte escape')]).toEqual([term, 2, true]);
      expect(result.stderr).toContain('line 1 of the project list');
      expect(result.stdout).toBe('');
    }
    const accepted = [
      'caf\\101',
      'caf\\177',
      'caf\\o{41}',
      'caf\\o{177}',
      'caf\\o{0100}',
      'caf\\x{0041}',
    ];
    for (const term of accepted) {
      const result = run(term);
      expect([term, result.status]).toEqual([term, 0]);
      expect(result.stderr).not.toContain('byte escape');
    }
    // An ASCII list runs under C and keeps its octal escapes: the bytes match.
    const ascii = scrub(dir, ['--project-terms', termsFileWith('caf\\303\\251\n')], env);
    expect(ascii.status).toBe(1);
    expect(ascii.stdout).toBe('a.md:1:1\n');
  });

  test('an escape counts only after an even number of backslashes: \\\\xC3 is a literal backslash and passes, \\\\\\xC3 is an escape and is refused', () => {
    const dir = repoWith({ 'a.md': `caf${eLower} au lait\n` });
    const forcing = String.fromCharCode(0x416);
    const env = fakeHost(['C.utf8'], 'C\nC.utf8\nPOSIX\n');
    const run = (term: string): Run =>
      scrub(dir, ['--project-terms', termsFileWith(`${term}\n${forcing}\n`)], env);
    const refused = [
      'caf\\\\\\xC3', // three backslashes: an odd count, so the x is an escape
      'caf\\\\\\303',
      'caf\\\\\\x{E9}',
      'caf\\\\\\\\\\xC3', // five
    ];
    for (const term of refused) {
      const result = run(term);
      expect([term, result.status, result.stderr.includes('byte escape')]).toEqual([term, 2, true]);
    }
    const accepted = [
      'caf\\\\xC3', // two backslashes: a literal backslash, then xC3
      'caf\\\\303',
      'caf\\\\x{E9}',
      'caf\\\\\\\\xC3', // four
    ];
    for (const term of accepted) {
      const result = run(term);
      expect([term, result.status]).toEqual([term, 0]);
      expect(result.stderr).not.toContain('byte escape');
    }
  });

  // The non-ASCII trigger belongs to PROJECT term lines. The generic pass always runs under C, so
  // a non-ASCII GENERIC term selected a UTF-8 locale it never used, matched nothing
  // case-insensitively, and on a C-only host refused the run for the wrong reason. A non-ASCII
  // generic term is refused outright, by line; a UTF-8 comment or allow line in the generic list
  // is not a term.
  test('a non-ASCII generic term is refused by line on any host; a UTF-8 generic comment or allow line is accepted; the project list is unchanged', () => {
    const files = {
      'a.md': `caf${eLower} au lait\n`,
      'scripts/alt-denylist.txt': `# caf${eLower} notes\n!caf${eLower}[.]example\n${eUpper}\n`,
    };
    const dir = repoWith(files);
    // Whatever the host lists: the refusal is the generic one, naming line 3, and never prints the term.
    for (const env of [fakeHost(['C.utf8'], 'C\nC.utf8\nPOSIX\n'), fakeHost([], 'C\nPOSIX\n')]) {
      const run = scrub(dir, ['--denylist', 'scripts/alt-denylist.txt'], env);
      expect(run.status).toBe(2);
      expect(run.stderr).toContain(
        'scrub-check: generic denylist line 3: non-ASCII term; the generic list holds ASCII shapes',
      );
      expect(run.stderr).not.toContain('non-ASCII terms need a UTF-8 locale');
      expect(run.stderr).not.toContain(eUpper);
      expect(run.stdout).toBe('');
    }
    // Controls: the same list without the term line, on a host with no UTF-8 locale, runs (UTF-8 comment and allow lines are not terms),
    // and a non-ASCII PROJECT term still needs a locale and still folds case when there is one.
    const clean = repoWith({
      ...files,
      'scripts/alt-denylist.txt': `# caf${eLower} notes\n!caf${eLower}[.]example\nnomatchinthis[t]ree\n`,
    });
    const none = fakeHost([], 'C\nPOSIX\n');
    const ok = scrub(clean, ['--denylist', 'scripts/alt-denylist.txt'], none);
    expect(ok.status).toBe(0);
    const plain = repoWith({ 'a.md': `caf${eLower} au lait\n` });
    const refusedProject = scrub(plain, ['--project-terms', termsFileWith(`${eUpper}\n`)], none);
    expect(refusedProject.status).toBe(2);
    expect(refusedProject.stderr).toContain('non-ASCII terms need a UTF-8 locale on this host');
    const foldedProject = scrub(
      plain,
      ['--project-terms', termsFileWith(`${eUpper}\n`)],
      fakeHost(['C.utf8'], 'C\nC.utf8\nPOSIX\n'),
    );
    // The hit needs the host's real library to fold under the name the fake probe chose.
    expect(foldedProject.status).toBe(foldsOnHost('C.utf8') ? 1 : 0);
    expect(foldedProject.stdout).toBe(foldsOnHost('C.utf8') ? 'a.md:1:1\n' : '');
  });

  test('the committed generic denylist holds no non-ASCII byte (a planted control does)', () => {
    const nonAscii = (bytes: Buffer): number => bytes.filter((byte) => byte >= 0x80).length;
    expect(nonAscii(readFileSync(join(repoRoot, denylist)))).toBe(0);
    expect(nonAscii(Buffer.from(`caf${eLower}\n`, 'utf8'))).toBe(2);
  });

  // The UTF-8 locale belongs to the PROJECT-TERM commands only. The generic pass, the allow filter
  // and the account-id pass stay under LC_ALL=C: in UTF mode the account window `[^0-9\n]{0,24}`
  // would count characters, not bytes.
  test('a non-ASCII project list leaves the generic and account-id passes under the C locale', () => {
    const quote = String.fromCharCode(0x201d);
    const dir = repoWith({
      'a.md': `accountId:${quote.repeat(9)}${accountId}\n`,
      'b.md': `accountId:${quote.repeat(7)}${accountId}\n`,
    });
    const env = fakeHost(['C.utf8'], 'C\nC.utf8\n', watchEveryGitGrep);
    const run = scrub(dir, ['--project-terms', termsFileWith(`${eUpper}\n`)], env);
    // 9 quotes are 27 bytes: past the 24-byte window under C (a match under a UTF-8 locale); 7 are 21 bytes, inside it.
    expect(run.stdout).toContain('b.md:1:');
    expect(run.stdout).not.toContain('a.md');
    expect(run.status).toBe(1);
    const seen = seenLocales(env);
    expect(seen).toContain('C');
    expect(seen.filter((value) => value !== 'C')).toEqual(['C.utf8']);
  });

  // The octal class of BYTE_ESCAPE covers a leading 2 to 7, so \400-\777 (never a byte; U+0100
  // and up in PCRE UTF mode) is refused like \x{100}+ and \o{400}+ (a leading 8 or 9 is no octal
  // digit). Same fake host as the octal-escape cases above.
  test('\\400 to \\777 are refused under a UTF-8 locale with the other code-point spellings; \\177 and a literal backslash before 400 pass', () => {
    const dir = repoWith({ 'a.md': `caf${eLower} au lait\n` });
    const forcing = String.fromCharCode(0x416);
    const env = fakeHost(['C.utf8'], 'C\nC.utf8\nPOSIX\n');
    const run = (term: string): Run =>
      scrub(dir, ['--project-terms', termsFileWith(`${term}\n${forcing}\n`)], env);
    for (const term of ['caf\\400', 'caf\\777', 'caf\\512', 'caf\\\\\\400']) {
      const result = run(term);
      expect([term, result.status, result.stderr.includes('byte escape')]).toEqual([term, 2, true]);
      expect(result.stderr).toContain('line 1 of the project list');
      expect(result.stdout).toBe('');
    }
    for (const term of ['caf\\177', 'caf\\101', 'caf\\\\400']) {
      const result = run(term);
      expect([term, result.status]).toEqual([term, 0]);
      expect(result.stderr).not.toContain('byte escape');
    }
  });

  test('an allow line of the private list that is not a valid pattern exits 2 naming its list line, with no pattern text', () => {
    // A clean tree used to exit 0 here, because only the project terms were validated and the allow
    // test ran only on a token hit. The bad line is the private list's second.
    const dir = repoWith({ 'a.md': 'nothing here\n' });
    const run = scrub(dir, ['--project-terms', termsFileWith(`\\b${projectTerm}\\b\n!(\n`)]);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain(
      'scrub-check: allow pattern on line 2 of the project list is not a valid pattern',
    );
    expect(run.stdout).toBe('');
    expect(run.stderr).not.toContain('(');
    // A bad allow line does not reach the allow test on a token hit either.
    const hit = repoWith({ 'b.md': `see https://${internalHost}/x\n` });
    const withHit = scrub(hit, ['--project-terms', termsFileWith('!(\n')]);
    expect(withHit.status).toBe(2);
    expect(withHit.stderr).toContain(
      'allow pattern on line 1 of the project list is not a valid pattern',
    );
    expect(withHit.stderr).not.toContain('allow-pattern test');
  });

  test('strips a UTF-8 byte order mark on line 1 of the list, and the comment half discriminates', () => {
    // A BOM in front of the first term made it match nothing: the term never fired.
    const flagged = repoWith(
      { 'a.md': `built for ${projectTerm} dashboards\n` },
      {},
      `${bom}\\b${projectTerm}\\b\n`,
    );
    const run = scrub(flagged);
    expect(run.status).toBe(1);
    expect(run.stdout).toBe('a.md:1:1\n');
    // A BOM in front of a comment is a comment, not term 1. The plain half (`# stand-in`) passes
    // on a script without the strip too, because a BOM-prefixed comment compiled as a pattern
    // that matched nothing. Two shapes that do not: a comment that is an invalid pattern (read as
    // term 1 it exits 2) and a comment whose text matches a line of the tree (read as term 1 it
    // prints a.md:1:1). Each runs on the committed script and, as the control, on a copy with the
    // strip line removed, which must differ.
    const invalid = repoWith(
      { 'a.md': `built for ${projectTerm} dashboards\n` },
      {},
      `${bom}# (\n\\b${projectTerm}\\b\n`,
    );
    const second = scrub(invalid);
    expect(second.status).toBe(1);
    expect(second.stdout).toBe('a.md:1:2\n');
    const matching = repoWith(
      { 'a.md': `${bom}# dashboards\n` },
      {},
      `${bom}# dashboards\n\\b${projectTerm}\\b\n`,
    );
    const third = scrub(matching);
    expect(third.stdout).toBe('');
    expect(third.status).toBe(0);
    // The copy drops the strip, so the BOM (valid UTF-8, which the whole-list check admits)
    // reaches the comment test the way it did before the strip existed.
    const unstripped = mutate(
      readFileSync(join(repoRoot, script), 'utf8'),
      `if [ "$n" -eq 1 ]; then line=\${line#$'\\xEF\\xBB\\xBF'}; fi`,
      ':',
    );
    writeFileSync(join(invalid, script), unstripped);
    expect(scrub(invalid).status).toBe(2);
    writeFileSync(join(matching, script), unstripped);
    const control = scrub(matching);
    expect(control.status).toBe(1);
    expect(control.stdout).toBe('a.md:1:1\n');
  });

  test('keeps the line number of a hit in a file whose name holds a colon', () => {
    // `IFS=: read` split `a:b.md:3:text` into path `a` and line `b.md`; git grep -z ends the path and
    // the line number with a NUL each.
    const dir = repoWith({
      'a:b.md': `see https://${internalHost}/p\n`,
      'c:d.md': `built for ${projectTerm} dashboards\n`,
    });
    const run = scrub(dir);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain(`a:b.md:1:${internalHost}\n`);
    expect(run.stdout).toContain('c:d.md:1:3\n');
  });

  // Every grep call that can come back with a status of 2 is its own branch. Each case breaks one
  // call through the stub, expects exit 2 with the step, the term index and path:line on stderr,
  // and then plants the pre-fix shape in a copy of the script (the guard swallowing the failure)
  // and expects that copy NOT to exit 2, so the case is red when a guard reverts.
  const anchorToken = '[ "$rc" -le 1 ] || tool_error "token extraction" "$where"';
  const anchorAllow = '*) tool_error "the allow-pattern test" "$where" ;;';
  const anchorTerm = '*) tool_error "the term test" "$where" ;;';
  const anchorPrint = '[ "$rc" -le 1 ] || tool_error "the match print" "$where"';
  const anchorScreen = '*) tool_error "the project-term screen" "$where" ;;';
  const anchorAccount = '*) tool_error "the account-id filter" "$where" ;;';
  const anchorUtf8 = '*) tool_error "the UTF-8 test of the $label list" ;;';
  const anchorBom = '*) tool_error "the byte-order-mark test of the $label list" ;;';
  const hostFiles = { 'a.md': `see https://${internalHost}/p\n` };
  const termFiles = { 'a.md': `built for ${projectTerm} dashboards\n` };
  const branchCases: {
    name: string;
    files: Record<string, string>;
    failOn: string;
    skip: string;
    step: RegExp;
    from: string;
    to: string;
  }[] = [
    {
      name: 'the token extraction',
      files: hostFiles,
      failOn: '(?<![a-z0-9_%+-])',
      skip: '',
      step: /token extraction failed on denylist term \d+ at a\.md:1 \(the check could not run\)/,
      from: anchorToken,
      to: ':',
    },
    {
      name: 'the allow-pattern test',
      files: hostFiles,
      failOn: '-q -i -P -e ^(?:',
      skip: '',
      step: /the allow-pattern test failed on denylist term \d+ at a\.md:1 /,
      from: anchorAllow,
      to: '*) continue ;;',
    },
    {
      name: 'the term test',
      files: termFiles,
      failOn: `-q -i -P -e \\b${projectTerm}`,
      skip: '',
      step: /the term test failed on project term 3 at a\.md:1 /,
      from: anchorTerm,
      to: '*) return 1 ;;',
    },
    {
      name: 'the match print',
      files: hostFiles,
      failOn: '-o -i -P -e ',
      skip: '(?<![a-z0-9_%+-])',
      step: /the match print failed on denylist term \d+ at a\.md:1 /,
      from: anchorPrint,
      to: ':',
    },
    {
      name: 'the project-term screen',
      files: hostFiles,
      failOn: `-q -i -P -e \\b${projectTerm}`,
      skip: '',
      step: /the project-term screen failed on denylist term \d+ at a\.md:1 /,
      from: anchorScreen,
      to: '*) ;;',
    },
    {
      name: 'the account-id filter',
      files: { 'a.md': `arn:aws:iam::${accountId}:role/x\n` },
      failOn: '-q -P -e 000000000000|111111111111|111122223333',
      skip: '',
      step: /the account-id filter failed on the account-id pass at a\.md:1 \(the check could not run\)/,
      from: anchorAccount,
      to: '*) ;;',
    },
    // The greps of the list checks. Each is told apart by a piece of its pattern that no other
    // call carries: the byte ranges of the UTF-8 line pattern, the anchored byte order mark.
    {
      name: 'the UTF-8 test of the list',
      files: termFiles,
      failOn: '\\xC2-\\xDF',
      skip: '',
      step: /the UTF-8 test of the generic list failed \(the check could not run\)/,
      from: anchorUtf8,
      to: '*) ;;',
    },
    {
      name: 'the byte-order-mark test of the list',
      files: termFiles,
      failOn: '-n -b -o -P \\xEF\\xBB\\xBF',
      skip: '',
      step: /the byte-order-mark test of the generic list failed \(the check could not run\)/,
      from: anchorBom,
      to: '*) ;;',
    },
    // The non-ASCII test is not a grep (it is a `case` on each term line, in the read loop), so it
    // has no exit-2 branch and no stub case; the two list checks above do.
  ];
  test.each(branchCases)(
    'exits 2 when grep fails in $name, and the swallowing form of that guard would not',
    ({ files, failOn, skip, step, from, to }) => {
      const env = stubGrepEnv(failOn, skip);
      const run = scrub(repoWith(files), [], env);
      expect(run.stderr).toMatch(step);
      expect(run.status).toBe(2);
      // The planted pre-fix shape: the same scenario, the guard replaced.
      const planted = repoWith(files);
      writeFileSync(
        join(planted, script),
        mutate(readFileSync(join(repoRoot, script), 'utf8'), from, to),
      );
      expect(scrub(planted, [], env).status).not.toBe(2);
    },
  );
});

describe('scripts/scrub-check.sh: account-id spellings, paths, binaries and the whole tree', () => {
  // Every id and host below is assembled from fragments: this file is itself a tracked file the whole-tree
  // run reads.
  const hyphenated = ['9876', '5432', '1098'].join('-');
  const govRegion = ['us', 'gov', 'west', '1'].join('-');
  const cnRegion = ['cn', 'north', '1'].join('-');
  const placeholderOnly = ['1111', '2222', '3333'].join('-');
  const nonRegionConsoleHost = ['gamma', 'quicksight', 'aws', 'amazon', 'com'].join('.');
  const hyphenatedNonRegionConsoleHost = [
    'internal-beta',
    'quicksight',
    'aws',
    'amazon',
    'com',
  ].join('.');
  const ecrHost = `https://${accountId}.dkr.ecr.us-east-1.amazonaws.com/repo`;
  const noProjectList = ['--project-terms', '/dev/null'];

  test('the generic pass reads exactly the planted positives of a fixture tree and none of its negatives', () => {
    const dir = repoWith({
      'positive-id.md': `accountId: ${accountId}\n`,
      'positive-hyphen.md': `Account ID: ${hyphenated}\n`,
      'positive-host.md': `see https://${internalHost}/p\n`,
      'negative-cfn.md': `accountId: ${['$', '{AWS::AccountId}'].join('')}\n`,
      'negative-placeholder.md': 'accountId: "111122223333"\n',
      'negative-hyphen-placeholder.md': `Account ID: ${placeholderOnly}\n`,
      'negative-long-run.md': `accountId: ${accountId}9\n`,
      'negative-card.md': `account ${hyphenated}-7654\n`,
    });
    const run = scrub(dir, noProjectList);
    expect(run.status).toBe(1);
    const flagged = run.stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split(':')[0])
      .sort();
    expect(flagged).toEqual(['positive-host.md', 'positive-hyphen.md', 'positive-id.md']);
  });

  test.each([
    `accounts: ${accountId}`,
    `ACCOUNT_IDS=${accountId}`,
    `awsAccountIds: ["${accountId}"]`,
    `aws_account_ids=${accountId}`,
    `Account ID: ${hyphenated}`,
    `accountId: ${hyphenated}`,
    ecrHost,
    `${govRegion}:${accountId}`,
    `${cnRegion}:${accountId}`,
  ])('flags a non-placeholder account id in the spelling %s, once', (line) => {
    const dir = repoWith({ 'a.md': `${line}\n` });
    const run = scrub(dir, noProjectList);
    expect(run.status).toBe(1);
    expect(run.stdout.split('\n').filter(Boolean)).toHaveLength(1);
    expect(run.stdout).toContain('a.md:1:');
    expect(run.stderr).toContain('account id in context');
  });

  test('a placeholder hyphenated id, a placeholder host label and a bare hyphenated number are not findings', () => {
    const dir = repoWith({
      'a.md': [
        `Account ${placeholderOnly} is a documentation placeholder`,
        'accountId: "12345678-1234-1234-1234-123456789abc"',
        hyphenated,
        'https://123456789012.dkr.ecr.us-east-1.amazonaws.com/x',
      ].join('\n'),
    });
    expect(scrub(dir, noProjectList).status).toBe(0);
  });

  test('a placeholder in the region slot of an ARN does not hide a non-placeholder id in the account slot', () => {
    const dir = repoWith({
      'a.md': `arn:aws:iam:111122223333:${accountId}:role/x\n`,
      'b.md': 'awsAccountId: "111122223333"\n',
    });
    const run = scrub(dir, noProjectList);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('a.md:1:');
    expect(run.stdout).not.toContain('b.md');
  });

  test('without a project list the hyphenated and host spellings print masked, with the last four digits only', () => {
    const dir = repoWith(
      {
        'c.md': `Account ID: ${hyphenated}\n`,
        'd.md': `${ecrHost}\n`,
      },
      {},
      null,
    );
    const run = scrub(dir);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('c.md:1:[account id ending 1098]');
    expect(run.stdout).toContain('d.md:1:[account id ending 1098]');
    for (const text of [accountId, hyphenated, accountId.slice(0, 8), '9876-5432']) {
      expect(run.stdout + run.stderr).not.toContain(text);
    }
  });

  test('a host under the regional console domain whose label is not a region is flagged, and the region labels of every partition are not', () => {
    const dir = repoWith({
      'a.md': `See https://${nonRegionConsoleHost}/sn/x\n`,
      'b.md': `See https://${hyphenatedNonRegionConsoleHost}/sn/y\n`,
    });
    const run = scrub(dir, noProjectList);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('a.md:1:');
    expect(run.stdout).toContain('b.md:1:');
    const control = repoWith({
      'c.md': [
        'https://us-east-1.quicksight.aws.amazon.com/sn/x',
        'https://eu-west-1.quicksight.aws.amazon.com/sn/x',
        `https://${govRegion}.quicksight.aws.amazon.com/sn/x`,
        `https://${cnRegion}.quicksight.aws.amazon.com/sn/x`,
      ].join('\n'),
    });
    const quiet = scrub(control, noProjectList);
    expect(quiet.stdout).toBe('');
    expect(quiet.status).toBe(0);
  });

  test('every committed host shape spells its registrable domain literally, so the masked print names nothing the committed list does not', () => {
    const lines = readFileSync(join(repoRoot, denylist), 'utf8')
      .split('\n')
      .filter((line) => line !== '' && !line.startsWith('#') && !line.startsWith('!'))
      .filter((line) => !line.includes('@'));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect([line, /\[\.\][a-z0-9-]+\[\.\][a-z0-9-]+$/.test(line)]).toEqual([line, true]);
    }
    // Controls: a literal-domain shape passes the test, a wildcard-domain shape does not.
    expect(/\[\.\][a-z0-9-]+\[\.\][a-z0-9-]+$/.test('[a-z0-9-]+[.]a2z[.]com')).toBe(true);
    expect(
      /\[\.\][a-z0-9-]+\[\.\][a-z0-9-]+$/.test('host-[a-z0-9-]+[.][a-z0-9-]+[.][a-z0-9-]+'),
    ).toBe(false);
  });

  test('a tracked path that matches a generic shape is reported with line 0, even when its name holds a colon and its contents are clean', () => {
    const dir = repoWith({
      [`x:y/${internalHost}.md`]: 'clean text\n',
      'docs/notes.md': 'clean text\n',
    });
    const run = scrub(dir, noProjectList);
    expect(run.status).toBe(1);
    expect(run.stdout).toBe(`x:y/${internalHost}.md:0:${internalHost}\n`);
    expect(run.stderr).toContain('matched a tracked path');
    // Controls: a pathspec that leaves the file out, and an untracked file of the same name.
    expect(scrub(dir, [...noProjectList, 'docs']).status).toBe(0);
    const untracked = repoWith({}, { [`${internalHost}.md`]: 'clean\n' });
    expect(scrub(untracked, noProjectList).status).toBe(0);
  });

  test('a project term in a tracked path is reported by position and never printed', () => {
    const dir = repoWith({ [`src/${projectTerm}-widget.ts`]: 'export const x = 1;\n' });
    const run = scrub(dir);
    expect(run.status).toBe(1);
    expect(run.stdout).toBe('src/[project term 3]-widget.ts:0:3\n');
    expect((run.stdout + run.stderr).includes(projectTerm)).toBe(false);
  });

  test('an allowed host token in a file name passes', () => {
    const dir = repoWith({ 'docs/us-east-1.quicksight.aws.amazon.com': 'clean\n' });
    expect(scrub(dir, noProjectList).status).toBe(0);
  });

  test('a path that holds two different project terms prints neither, by position', () => {
    const dir = repoWith(
      { [`src/${projectTerm}-${otherProjectTerm}.ts`]: 'export const x = 1;\n' },
      {},
      `${localListBody}\\b${otherProjectTerm}\\b\n`,
    );
    const run = scrub(dir);
    expect(run.status).toBe(1);
    const text = run.stdout + run.stderr;
    expect(text.includes(projectTerm)).toBe(false);
    expect(text.includes(otherProjectTerm)).toBe(false);
    for (const line of run.stdout.split('\n').filter((l) => l !== '')) {
      expect(line).toMatch(/^src\/\[project term \d\]-\[project term \d\]\.ts:0:\d$/);
    }
  });

  test('overlapping terms print the placeholder, never a suffix', () => {
    const dir = repoWith(
      { [`src/${projectTerm}zzsuffix.ts`]: 'export const x = 1;\n' },
      {},
      `# stand-in project terms\n# sample: ${projectTerm}\n${projectTerm}\n${projectTerm}zzsuffix\n`,
    );
    const run = scrub(dir);
    expect(run.status).toBe(1);
    const text = run.stdout + run.stderr;
    expect(text.includes(projectTerm)).toBe(false);
    expect(text.includes('zzsuffix')).toBe(false);
    for (const line of run.stdout.split('\n').filter((l) => l !== '')) {
      expect(line).toMatch(/^\[path holds project term \d\]:0:\d$/);
    }
  });

  test('a path that holds one project term twice, in two cases, prints neither occurrence', () => {
    const upper = projectTerm.toUpperCase();
    const dir = repoWith({ [`src/${projectTerm}-${upper}.ts`]: 'export const x = 1;\n' });
    const run = scrub(dir);
    expect(run.status).toBe(1);
    const text = run.stdout + run.stderr;
    expect(text.includes(projectTerm)).toBe(false);
    expect(text.includes(upper)).toBe(false);
  });

  test('a non-ASCII project term in a path prints by position under LC_ALL=C, never the raw path', () => {
    const dir = repoWith({ [`caf${eLower}.md`]: 'clean\n' });
    const run = scrub(dir, ['--project-terms', termsFileWith(`${eUpper}\n`)], { LC_ALL: 'C' });
    if (hostChosen() === null) {
      expect(run.status).toBe(2);
      return;
    }
    expect(run.status).toBe(1);
    expect(run.stdout).toBe('caf[project term 1].md:0:1\n');
    expect(run.stdout.includes(eLower)).toBe(false);
  });

  test('a tool failure while a project term matches a path names the term and never the path', () => {
    const dir = repoWith({ [`src/${projectTerm}-widget.ts`]: 'export const x = 1;\n' });
    const run = scrub(dir, [], stubGrepEnv('(?<![a-z0-9_%+-])'));
    expect(run.status).toBe(2);
    expect((run.stdout + run.stderr).includes(projectTerm)).toBe(false);
    expect(run.stderr).toContain('the check could not run');
  });

  test('a tracked binary file is skipped, listed with its sha256, left out of the scanned count and exits 4', () => {
    const body = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from(`built for ${projectTerm} dashboards\n`, 'utf16le'),
    ]);
    const digest = createHash('sha256').update(body).digest('hex');
    const dir = repoWith({ 'notes.bin': body, 'clean.md': 'nothing here\n' });
    const run = scrub(dir);
    expect(run.status).toBe(4);
    expect(run.stdout).toBe('');
    expect(run.stderr).toContain('scrub-check: scanned 2 tracked files\n');
    expect(run.stderr).toContain('scrub-check: skipped 1 tracked binary file(s), not scanned');
    expect(run.stderr).toContain(`scrub-check: binary not scanned: notes.bin sha256 ${digest}\n`);
    expect(run.stderr).toContain('exit 4');
    // Control: with only text files no census line is printed and the run is clean.
    const clean = scrub(repoWith({ 'clean.md': 'nothing here\n' }));
    expect(clean.stderr).not.toContain('binary');
    expect(clean.status).toBe(0);
  });

  test('a match outranks a skipped project list, which outranks an unscanned binary: 1, then 3, then 4', () => {
    const binary = Buffer.from([0xff, 0xfe, 0x00, 0x41]);
    const hit = repoWith({ 'b.bin': binary, 'a.md': `built for ${projectTerm} dashboards\n` });
    expect(scrub(hit).status).toBe(1);
    const skipped = repoWith({ 'b.bin': binary, 'a.md': 'nothing here\n' }, {}, null);
    expect(scrub(skipped).status).toBe(3);
  });

  test('the generic pass reports nothing over every tracked file of this repository as committed', () => {
    // No pathspec: the whole tracked tree, API.md, the denylist and the fixtures excluded by the
    // script. An empty project list keeps the run independent of the owner's local list.
    const run = scrub(repoRoot, noProjectList);
    expect(run.stdout).toBe('');
    expect(run.stderr).toMatch(/scrub-check: scanned [1-9]\d* tracked files/);
    expect(run.stderr).toContain('scrub-check: project terms: --project-terms /dev/null');
    expect(run.status).toBe(0);
  });

  test('every spelling scrub-selftest.sh plants for the account-id key shape is also in its loop of expected files', () => {
    // The generic pass must stay a superset of the self-test's planted set: a plant the loop does not name is
    // never checked, and a name the plants do not create can never be flagged.
    const text = readFileSync(join(repoRoot, 'scripts/scrub-selftest.sh'), 'utf8');
    const planted = [...text.matchAll(/>"\$tmp2\/([a-z0-9-]+)\.txt"/g)].map((m) => m[1]).sort();
    const loop = /for f in ([a-z0-9 -]+); do/.exec(text);
    expect(planted.length).toBeGreaterThan(6);
    expect(loop).not.toBeNull();
    const looped = (loop?.[1] ?? '').split(' ').sort();
    expect(planted.filter((name) => name !== 'placeholder')).toEqual(looped);
  });
});

describe('scripts/scrub-check.sh: the round-1 account-id arms stay in force', () => {
  // The control for the later arm additions: one planted file per existing arm, built from fragments
  // so this tracked file carries no live shape. A new arm must not make any of these stop firing.
  const hyphenated = ['9876', '5432', '1098'].join('-');
  const noProjectList = ['--project-terms', '/dev/null'];
  const planted: Record<string, string> = {
    'arm-arn.md': `arn:aws:iam::${accountId}:role/x\n`,
    'arm-key.md': `accountId: ${accountId}\n`,
    'arm-key-hyphen.md': `Account ID: ${hyphenated}\n`,
    'arm-cdk.md': `CDK_DEFAULT_ACCOUNT=${accountId}\n`,
    'arm-region.md': `us-east-1:${accountId}\n`,
    'arm-host.md': `https://${accountId}.dkr.ecr.us-east-1.amazonaws.com/repo\n`,
  };

  test('the six round-1 arms still fire', () => {
    const run = scrub(repoWith(planted), noProjectList);
    expect(run.status).toBe(1);
    const flagged = run.stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split(':')[0])
      .sort();
    expect(flagged).toEqual(Object.keys(planted).sort());
    expect(run.stderr).toContain('account id in context');
    // Control: the same six shapes with the documentation placeholder are quiet.
    const quiet: Record<string, string> = {};
    for (const [name, text] of Object.entries(planted)) {
      quiet[name] = text
        .split(accountId)
        .join('111122223333')
        .split(hyphenated)
        .join('1111-2222-3333');
    }
    expect(scrub(repoWith(quiet), noProjectList).status).toBe(0);
  });
});

describe('scripts/scrub-check.sh: owner and number spellings of the account key', () => {
  const noProjectList = ['--project-terms', '/dev/null'];
  const flaggedNames = (run: { stdout: string }): string[] =>
    run.stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split(':')[0])
      .sort();

  test('an ownerAccountId key with a twelve-digit id is a finding', () => {
    const planted: Record<string, string> = {
      'owner-camel.md': `ownerAccountId: ${accountId}\n`,
      'owner-snake.md': `owner_account_id = "${accountId}"\n`,
      'owner-json.md': `{"OwnerAccountId": "${accountId}"}\n`,
    };
    const run = scrub(repoWith(planted), noProjectList);
    expect(run.status).toBe(1);
    expect(flaggedNames(run)).toEqual(Object.keys(planted).sort());
    // The same keys with the documentation placeholder are quiet.
    const quiet: Record<string, string> = {};
    for (const [name, text] of Object.entries(planted)) {
      quiet[name] = text.split(accountId).join('111122223333');
    }
    expect(scrub(repoWith(quiet), noProjectList).status).toBe(0);
  });

  test('an accountNumber / account_number key with a twelve-digit id is a finding', () => {
    const planted: Record<string, string> = {
      'number-camel.md': `accountNumber: ${accountId}\n`,
      'number-snake.md': `account_number = "${accountId}"\n`,
      'number-aws.md': `awsAccountNumber: "${accountId}"\n`,
    };
    const run = scrub(repoWith(planted), noProjectList);
    expect(run.status).toBe(1);
    expect(flaggedNames(run)).toEqual(Object.keys(planted).sort());
    const quiet: Record<string, string> = {};
    for (const [name, text] of Object.entries(planted)) {
      quiet[name] = text.split(accountId).join('111122223333');
    }
    expect(scrub(repoWith(quiet), noProjectList).status).toBe(0);
  });

  test('CDK_DEPLOY_ACCOUNT= with a twelve-digit id is a finding', () => {
    const planted: Record<string, string> = {
      'deploy-env.md': `CDK_DEPLOY_ACCOUNT=${accountId}\n`,
      'deploy-export.sh': `export CDK_DEPLOY_ACCOUNT=${accountId}\n`,
      'default-env.md': `CDK_DEFAULT_ACCOUNT=${accountId}\n`,
    };
    const run = scrub(repoWith(planted), noProjectList);
    expect(run.status).toBe(1);
    expect(flaggedNames(run)).toEqual(Object.keys(planted).sort());
    const quiet: Record<string, string> = {};
    for (const [name, text] of Object.entries(planted)) {
      quiet[name] = text.split(accountId).join('111122223333');
    }
    expect(scrub(repoWith(quiet), noProjectList).status).toBe(0);
  });

  test('a bare "AWS" principal with a twelve-digit id is a finding', () => {
    const planted: Record<string, string> = {
      'principal-bare.json': `{"Principal": {"AWS": "${accountId}"}}\n`,
      'principal-spaced.json': `{ "AWS" : "${accountId}" }\n`,
      'principal-arn.json': `{"AWS": "arn:aws:iam::${accountId}:root"}\n`,
    };
    const run = scrub(repoWith(planted), noProjectList);
    expect(run.status).toBe(1);
    expect(flaggedNames(run)).toEqual(Object.keys(planted).sort());
    const quiet: Record<string, string> = {};
    for (const [name, text] of Object.entries(planted)) {
      quiet[name] = text.split(accountId).join('111122223333');
    }
    expect(scrub(repoWith(quiet), noProjectList).status).toBe(0);
  });

  test('an SQS queue URL carrying an account id is a finding', () => {
    const planted: Record<string, string> = {
      'queue-https.md': `https://sqs.us-east-1.amazonaws.com/${accountId}/jobs\n`,
      'queue-env.sh': `QUEUE_URL=sqs.eu-west-2.amazonaws.com/${accountId}/jobs.fifo\n`,
      'queue-gov.md': `https://sqs.us-gov-west-1.amazonaws.com/${accountId}/jobs\n`,
    };
    const run = scrub(repoWith(planted), noProjectList);
    expect(run.status).toBe(1);
    expect(flaggedNames(run)).toEqual(Object.keys(planted).sort());
    const quiet: Record<string, string> = {};
    for (const [name, text] of Object.entries(planted)) {
      quiet[name] = text.split(accountId).join('111122223333');
    }
    expect(scrub(repoWith(quiet), noProjectList).status).toBe(0);
  });

  test('a URL-encoded ARN carrying an account id is a finding', () => {
    const planted: Record<string, string> = {
      'encoded-role.md': `https://example.test/home?arn=arn%3Aaws%3Aiam%3A%3A${accountId}%3Arole%2Fdeploy\n`,
      'encoded-lower.md': `link: arn%3aaws%3asns%3Aus-east-1%3a${accountId}%3atopic\n`,
      'encoded-root.json': `{"Principal": "arn%3Aaws%3Aiam%3A%3A${accountId}%3Aroot"}\n`,
    };
    const run = scrub(repoWith(planted), noProjectList);
    expect(run.status).toBe(1);
    expect(flaggedNames(run)).toEqual(Object.keys(planted).sort());
    const quiet: Record<string, string> = {};
    for (const [name, text] of Object.entries(planted)) {
      quiet[name] = text.split(accountId).join('111122223333');
    }
    expect(scrub(repoWith(quiet), noProjectList).status).toBe(0);
  });

  test('an account key on one line and the id on the next is a finding at the id line', () => {
    const planted: Record<string, string> = {
      'window-yaml.yml': `deploy:\n  accountId:\n    "${accountId}"\n`,
      'window-json.json': `{\n  "ownerAccountId":\n  "${accountId}"\n}\n`,
      'window-md.md': `Account ID:\n${accountId}\n`,
    };
    const run = scrub(repoWith(planted), noProjectList);
    expect(run.status).toBe(1);
    expect(flaggedNames(run)).toEqual(Object.keys(planted).sort());
    // The report names the line that holds the id, not the key line, in the existing screened shape.
    expect(run.stdout).toContain('window-md.md:2:[account id ending ');
    expect(run.stdout).toContain('window-yaml.yml:3:[account id ending ');
    expect(run.stdout).not.toContain(accountId);
    const quiet: Record<string, string> = {};
    for (const [name, text] of Object.entries(planted)) {
      quiet[name] = text.split(accountId).join('111122223333');
    }
    expect(scrub(repoWith(quiet), noProjectList).status).toBe(0);
  });

  test('the documentation placeholders stay quiet under every new arm', () => {
    const placeholders = [
      '000000000000',
      '111111111111',
      '111122223333',
      '123456789012',
      '444455556666',
      '777788889999',
    ];
    const files: Record<string, string> = {};
    placeholders.forEach((id, index) => {
      files[`owner-${index}.md`] = `ownerAccountId: ${id}\n`;
      files[`number-${index}.md`] = `account_number = "${id}"\n`;
      files[`deploy-${index}.md`] = `CDK_DEPLOY_ACCOUNT=${id}\n`;
      files[`principal-${index}.json`] = `{"Principal": {"AWS": "${id}"}}\n`;
      files[`principal-arn-${index}.json`] = `{"AWS": "arn:aws:iam::${id}:root"}\n`;
      files[`queue-${index}.md`] = `https://sqs.us-east-1.amazonaws.com/${id}/jobs\n`;
      files[`encoded-${index}.md`] = `arn%3Aaws%3Aiam%3A%3A${id}%3Arole%2Fdeploy\n`;
      files[`window-${index}.md`] = `Account ID:\n${id}\n`;
    });
    const run = scrub(repoWith(files), noProjectList);
    expect([run.status, run.stdout]).toEqual([0, '']);
    // Control: the same files with a non-placeholder id are all flagged, so the quiet run is not a dead scan.
    const live: Record<string, string> = {};
    for (const [name, text] of Object.entries(files)) {
      live[name] = placeholders.reduce((acc, id) => acc.split(id).join(accountId), text);
    }
    const loud = scrub(repoWith(live), noProjectList);
    expect(loud.status).toBe(1);
    expect(flaggedNames(loud)).toEqual(Object.keys(live).sort());
  });

  test('a bare twelve-digit number with no key context stays quiet', () => {
    const files: Record<string, string> = {
      'bare-line.md': `${accountId}\n`,
      'bare-prose.md': `The job processed ${accountId} rows in total.\n`,
      'bare-after-prose.md': `Totals follow.\n${accountId}\n`,
      'bare-assignment.md': `count = ${accountId}\n`,
      'bare-path.md': `https://example.test/${accountId}/jobs\n`,
    };
    const run = scrub(repoWith(files), noProjectList);
    expect([run.status, run.stdout]).toEqual([0, '']);
    // Control: the same number under a key on the line above is flagged by the window arm.
    const keyed = scrub(repoWith({ 'keyed.md': `accountId:\n${accountId}\n` }), noProjectList);
    expect(keyed.status).toBe(1);
  });
});

describe('scripts/scrub-check.sh: key prefixes, principal forms and the window edge cases', () => {
  const noProjectList = ['--project-terms', '/dev/null'];
  const placeholder = '111122223333';
  const flaggedNames = (run: { stdout: string }): string[] =>
    run.stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split(':')[0])
      .sort();
  /** Every planted file is flagged with the live id and quiet with the placeholder; both runs are checked. */
  const flaggedAndQuiet = (planted: Record<string, string>): void => {
    const run = scrub(repoWith(planted), noProjectList);
    expect(run.status).toBe(1);
    expect(flaggedNames(run)).toEqual(Object.keys(planted).sort());
    const quiet: Record<string, string> = {};
    for (const [name, text] of Object.entries(planted)) {
      quiet[name] = text.split(accountId).join(placeholder);
    }
    expect(scrub(repoWith(quiet), noProjectList).status).toBe(0);
  };

  test('any letter prefix on the account key is a finding: source, target, principal, cross, destination, resource owner', () => {
    flaggedAndQuiet({
      'source.md': `sourceAccountId: ${accountId}\n`,
      'target.md': `targetAccountId = "${accountId}"\n`,
      'principal.md': `{"principalAccountId": "${accountId}"}\n`,
      'cross.md': `crossAccountId: ${accountId}\n`,
      'destination.md': `DestinationAccountId: ${accountId}\n`,
      'resource-owner.md': `resourceOwnerAccountId: ${accountId}\n`,
      'resource-owner-snake.md': `resource_owner_account_id = ${accountId}\n`,
      'cross-number.md': `cross_account_number: ${accountId}\n`,
    });
  });

  test('a word that only contains the letters of the key, with more letters after them, is not a key', () => {
    const run = scrub(
      repoWith({
        'accounting.md': `accounting figures ${accountId}\n`,
        'accountable.md': `accountable owner ${accountId}\n`,
      }),
      noProjectList,
    );
    expect([run.status, run.stdout]).toEqual([0, '']);
  });

  test('a bare "AWS" principal in array and YAML forms is a finding', () => {
    flaggedAndQuiet({
      'array.json': `{"Principal": {"AWS": ["${accountId}"]}}\n`,
      'array-spaced.json': `{"Principal": {"AWS" : [ "${accountId}", "111122223333" ]}}\n`,
      'array-arn.json': `{"Principal": {"AWS": ["arn:aws:iam::${accountId}:root"]}}\n`,
      'yaml-bare.yml': `Principal:\n  AWS: ${accountId}\n`,
      'yaml-quoted.yml': `Principal:\n  AWS: "${accountId}"\n`,
      'single-line-first.json': `{"AWS": ["${accountId}", "111122223333"]}\n`,
    });
  });

  test('a word that ends in the letters AWS is not a principal key', () => {
    const run = scrub(repoWith({ 'noaws.md': `NOTAWS: ${accountId}\n` }), noProjectList);
    expect([run.status, run.stdout]).toEqual([0, '']);
  });

  test('a principal array wrapped after the bracket is found by the window arm at the id line', () => {
    const planted: Record<string, string> = {
      'wrapped.json': `{\n  "Principal": {\n    "AWS": [\n      "${accountId}"\n    ]\n  }\n}\n`,
      'wrapped.yml': `Principal:\n  AWS:\n    - ${accountId}\n`,
    };
    const run = scrub(repoWith(planted), noProjectList);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('wrapped.json:4:[account id ending ');
    expect(run.stdout).toContain('wrapped.yml:3:[account id ending ');
    const quiet: Record<string, string> = {};
    for (const [name, text] of Object.entries(planted)) {
      quiet[name] = text.split(accountId).join(placeholder);
    }
    expect(scrub(repoWith(quiet), noProjectList).status).toBe(0);
  });

  test('the window pass: a key line that holds a digit opens no window', () => {
    // A digit before the key on its line (a list number, a step) makes it a numbered label, not a value-less key.
    const digitKey = scrub(
      repoWith({ 'digit-key.md': `Step 3 account:\n${accountId}\n` }),
      noProjectList,
    );
    expect([digitKey.status, digitKey.stdout]).toEqual([0, '']);
    // Control: without the digit the same key and id are adjacent and flagged.
    const adjacent = scrub(
      repoWith({ 'adjacent.md': `Step account:\n${accountId}\n` }),
      noProjectList,
    );
    expect(adjacent.status).toBe(1);
  });

  test('the window pass: an id two lines below the key is not adjacent and stays quiet', () => {
    const run = scrub(
      repoWith({
        'gap.md': `account:\nsome text\n${accountId}\nmore\naccount:\nx\nx\n${accountId}\n`,
      }),
      noProjectList,
    );
    expect([run.status, run.stdout]).toEqual([0, '']);
  });

  test('the window pass: hits in later groups and later files keep their path (the group separator is stripped)', () => {
    const run = scrub(
      repoWith({
        'a.md': `account:\n${accountId}\nfiller\nfiller\nfiller\nAccount ID:\n${accountId}\n`,
        'b.md': `intro\naccountNumber:\n${accountId}\n`,
        'c.md': `owner_account_id:\n${accountId}\n`,
      }),
      noProjectList,
    );
    expect(run.status).toBe(1);
    expect(
      run.stdout
        .split('\n')
        .filter(Boolean)
        .map((l) => l.split(':').slice(0, 2).join(':')),
    ).toEqual(['a.md:2', 'a.md:7', 'b.md:3', 'c.md:2']);
  });

  test('the window pass: an ARN, queue URL or encoded ARN on the line after a key is reported once, by the single-line arm', () => {
    const lines = {
      'arn.yml': `Principal:\n  AWS:\n    - arn:aws:iam::${accountId}:root\n`,
      'queue.yml': `account:\n  https://sqs.us-east-1.amazonaws.com/${accountId}/jobs\n`,
      'encoded.md': `account:\narn%3Aaws%3Aiam%3A%3A${accountId}%3Aroot\n`,
      'region.md': `account:\nus-east-1:${accountId}\n`,
    };
    const run = scrub(repoWith(lines), noProjectList);
    expect(run.status).toBe(1);
    // One output line per planted file: the single-line arm's, with no second line from the window pass.
    expect(flaggedNames(run)).toEqual(Object.keys(lines).sort());
    // Control: a bare id on the line after the key is still a window finding.
    const bare = scrub(repoWith({ 'bare.yml': `account:\n  ${accountId}\n` }), noProjectList);
    expect(flaggedNames(bare)).toEqual(['bare.yml']);
  });

  test('key prefixes that hold a digit (s3_, ec2) are account keys, in the single-line and the window arms', () => {
    flaggedAndQuiet({
      's3.md': `s3_account_id = "${accountId}"\n`,
      'ec2.md': `ec2AccountId: ${accountId}\n`,
      'owner.md': `S3BucketOwnerAccountId: "${accountId}"\n`,
      'window.md': `ec2AccountId:\n  ${accountId}\n`,
    });
    // Control: a word that merely ends in "account" digits-first is not a key with an id after it.
    expect(scrub(repoWith({ 'n.md': `2accounting ${accountId}\n` }), noProjectList).status).toBe(0);
  });

  test('the window pass: a key line whose next line holds its own key leaves the id to the single-line arms', () => {
    const run = scrub(
      repoWith({ 'chain.md': `account:\naccountId: ${accountId}\n` }),
      noProjectList,
    );
    expect(run.status).toBe(1);
    // One finding, from the single-line arm at line 2 (the window pass adds none for the same id line).
    expect(run.stdout.split('\n').filter(Boolean)).toHaveLength(1);
  });
});

describe('scripts/scrub-check.sh: a quoted-local-part email is one EMAIL token', () => {
  // Assembled: this file is a tracked file that `yarn scrub-check` scans.
  const quotedHost = ['ok', 'amazon', 'com'].join('.');
  const quotedEmail = `"first_last"@${quotedHost}`;
  const termList = (allow: string): string[] => [
    '[a-z0-9-]+[.]amazon[.]com',
    ...(allow === '' ? [] : [`!${allow}`]),
    '',
  ];

  test('a quoted-local-part email is a finding', () => {
    // The host behind the @ is allowed; the quoted address is not, so it must be read as one token
    // and flagged. Before the quoted shape existed the host was read alone, allowed and removed,
    // and the address passed.
    const dir = repoWith({
      'scripts/alt-denylist.txt': termList('ok[.]amazon[.]com').join('\n'),
      'a.md': `mail ${quotedEmail} soon\n`,
    });
    const run = scrub(dir, ['--denylist', 'scripts/alt-denylist.txt']);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('a.md:1:');
    // Control: the bare host on its own line is still allowed.
    const control = repoWith({
      'scripts/alt-denylist.txt': termList('ok[.]amazon[.]com').join('\n'),
      'b.md': `see ${quotedHost} here\n`,
    });
    expect(scrub(control, ['--denylist', 'scripts/alt-denylist.txt']).stdout).not.toContain(
      'b.md:',
    );
  });

  test('a quoted email on the allow list passes as a whole token and an internal host beside it still flags', () => {
    const allow = '"first_last"@ok[.]amazon[.]com';
    const dir = repoWith({
      'scripts/alt-denylist.txt': termList(allow).join('\n'),
      'a.md': `mail ${quotedEmail} soon\n`,
      'b.md': `mail ${quotedEmail} and https://${trackerHost}/x\n`,
    });
    const run = scrub(dir, ['--denylist', 'scripts/alt-denylist.txt']);
    expect(run.status).toBe(1);
    expect(run.stdout).not.toContain('a.md:');
    expect(run.stdout).toContain('b.md:1:');
  });
});

describe('scripts/scrub-check.sh: the API.md exclusion names the two generated files', () => {
  const noProjectList = ['--project-terms', '/dev/null'];
  const hostLine = `See https://${internalHost}/docs for details.\n`;

  test('a planted host in a hand-written API.md is a finding', () => {
    const run = scrub(repoWith({ 'packages/other/API.md': hostLine }), noProjectList);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('packages/other/API.md');
  });

  test('the two generated API.md files stay excluded', () => {
    const run = scrub(
      repoWith({ 'packages/core/API.md': hostLine, 'packages/cdk/API.md': hostLine }),
      noProjectList,
    );
    expect(run.stdout).toBe('');
    expect(run.status).toBe(0);
  });
});

describe('scripts/scrub-check.sh: list paths, printed paths, the allow test and the account-id window', () => {
  // The terms, hosts and ids below are planted test-only text. Every host is under the reserved .test domain or is one of the
  // a2z.com hosts above, and each is assembled from fragments: this file is a tracked file that `yarn scrub-check` scans.
  const noProjectList = ['--project-terms', '/dev/null'];
  const testHost = (...labels: string[]): string => [...labels, 'example', 'test'].join('.');
  const otherInternalHost = ['zzother', 'a2z', 'com'].join('.');
  const lastFour = accountId.slice(-4);
  const usageLine = '# Usage: scripts/scrub-check.sh [--denylist FILE]';

  /**
   * The script run by `bash` through spawnBash with the given words, stdin and working directory, CFQ_SCRUB_DENYLIST unset, and
   * BASH_ENV unset as well, since spawnBash refuses it.
   */
  function scrubWith(
    dir: string,
    argv: string[],
    options: { input?: string; cwd?: string } = {},
  ): Run {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.CFQ_SCRUB_DENYLIST;
    delete env.BASH_ENV;
    const result = spawnBash(argv, { cwd: options.cwd ?? dir, env, input: options.input });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  /** A repository with a tracked file whose path holds the bytes given (one of them not UTF-8) and an untracked local list. */
  function repoWithBytePath(pathBytes: Buffer[], body: string, localTerms: string): string {
    const dir = repoWith({}, {}, null);
    // The path stays bytes end to end: a string path would be written back as UTF-8.
    const path = Buffer.concat([Buffer.from(`${dir}/`), ...pathBytes]);
    mkdirSync(path.subarray(0, path.lastIndexOf(0x2f)), { recursive: true });
    writeFileSync(path, body);
    git(dir, 'add', '-A');
    // Written after the add, so the list stays untracked: the check refuses a tracked local list.
    writeFileSync(join(dir, localList), localTerms);
    return dir;
  }

  test('--help prints the whole comment block above the code, past the blank line after the license header', () => {
    const run = scrub(repoWith({}), ['--help']);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(usageLine);
    expect(run.stdout).toContain('# Exit:  0 no match;');
    expect(run.stdout).toContain(
      'the working tree or one that cannot be read; each named on stderr',
    );
    expect(run.stdout).toContain(
      '2 a usage error, a run outside a repository or in one git cannot open',
    );
    // The block ends where the code starts.
    expect(run.stdout).not.toContain('set -euo pipefail');
    expect(run.stdout.split('\n').length).toBeGreaterThan(50);
  });

  test('--help from a subdirectory, by a relative path to the script, reads the script itself', () => {
    const dir = repoWith({ 'sub/notes.md': 'nothing here\n' });
    const run = scrubWith(dir, ['../scripts/scrub-check.sh', '--help'], { cwd: join(dir, 'sub') });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(usageLine);
  });

  test('a list named by a relative path outside the repository is read, and no exclude of it stops git', () => {
    const outside = termsFileWith('zzoutsideterm\n');
    const dir = repoWith({ 'a.md': 'a zzoutsideterm here\n' });
    const path = relative(dir, outside);
    expect(path.startsWith('..')).toBe(true);
    const generic = scrub(dir, ['--denylist', path, ...noProjectList]);
    expect([generic.status, generic.stdout]).toEqual([1, 'a.md:1:zzoutsideterm\n']);
    const project = scrub(dir, ['--project-terms', path]);
    expect([project.status, project.stdout]).toEqual([1, 'a.md:1:1\n']);
  });

  test('a tracked list whose name holds glob characters leaves out only itself, never the files the name matches as a pattern', () => {
    const dir = repoWith({
      'lists/t[12].txt': 'zzglobterm\n',
      'lists/t1.txt': 'one zzglobterm\n',
      'lists/t2.txt': 'two zzglobterm\n',
    });
    const run = scrub(dir, ['--denylist', 'lists/t[12].txt', ...noProjectList]);
    expect(run.stdout).toBe('lists/t1.txt:1:zzglobterm\nlists/t2.txt:1:zzglobterm\n');
    // The script and the two files are read; the list itself and the committed denylist are left out.
    expect(run.stderr).toContain('scrub-check: scanned 3 tracked files\n');
    expect(run.status).toBe(1);
  });

  test('the scanned count holds the files the passes read; a symlink, a submodule and a missing file are named, and the run exits 4', () => {
    const dir = repoWith({
      'clean.md': 'nothing here\n',
      'empty.md': '',
      'gone.md': 'removed below\n',
    });
    symlinkSync('zzlinktarget.txt', join(dir, 'link.md'));
    git(dir, 'add', 'link.md');
    // The gitlink id is as long as this repository's object ids: 40 hex digits under SHA-1, 64 under SHA-256.
    const blob = spawnSync('git', ['hash-object', 'clean.md'], { cwd: dir, encoding: 'utf8' });
    expect(blob.status).toBe(0);
    const gitlink = '1'.repeat(blob.stdout.trim().length);
    git(dir, 'update-index', '--add', '--cacheinfo', `160000,${gitlink},sub`);
    rmSync(join(dir, 'gone.md'));
    const run = scrub(dir);
    // Read: the script, clean.md and the empty file, which git grep reads and finds no line in; the committed denylist is excluded.
    expect(run.stderr).toContain('scrub-check: scanned 3 tracked files\n');
    expect(run.stderr).not.toContain('not read: empty.md');
    expect(run.stderr).toContain('scrub-check: not read: link.md (a symlink');
    expect(run.stderr).toContain('scrub-check: not read: sub (a submodule');
    expect(run.stderr).toContain('scrub-check: not read: gone.md (missing from the working tree');
    expect(run.stdout).toBe('');
    expect(run.status).toBe(4);
  });

  test('a path that is not read is named with its project term hidden', () => {
    const dir = repoWith({ 'clean.md': 'nothing here\n' });
    symlinkSync('zzlinktarget.txt', join(dir, `${projectTerm}-link.md`));
    // Only the planted link is staged: `git add -A` would also stage the stand-in local list, which the check refuses as tracked.
    git(dir, 'add', `${projectTerm}-link.md`);
    const run = scrub(dir);
    expect(run.stderr).toContain('scrub-check: not read: [project term 3]-link.md (a symlink');
    expect((run.stdout + run.stderr).includes(projectTerm)).toBe(false);
  });

  test('a path with three merge stages is one file of the scanned count', () => {
    const dir = repoWith({ 'conf.md': 'nothing here\n' });
    const blob = spawnSync('git', ['hash-object', '-w', 'conf.md'], { cwd: dir, encoding: 'utf8' });
    expect(blob.status).toBe(0);
    git(dir, 'update-index', '--force-remove', 'conf.md');
    const stages = [1, 2, 3].map((n) => `100644 ${blob.stdout.trim()} ${n}\tconf.md\n`).join('');
    const indexInfo = spawnSync('git', ['update-index', '--index-info'], {
      cwd: dir,
      encoding: 'utf8',
      input: stages,
    });
    expect(indexInfo.status).toBe(0);
    const run = scrub(dir);
    expect(run.stderr).toContain('scrub-check: scanned 2 tracked files\n');
    expect([run.status, run.stdout]).toEqual([0, '']);
  });

  test('a project list given as a pipe or a socket is refused, never read as an empty list', () => {
    const dir = repoWith({ 'a.md': 'a zzpipeterm here\n' }, {}, null);
    const viaSubstitution = scrubWith(dir, [
      '-c',
      `bash ${script} --project-terms <(printf '%s\\n' '\\bzzpipeterm\\b')`,
    ]);
    expect(viaSubstitution.status).toBe(2);
    expect(viaSubstitution.stderr).toContain('is a pipe');
    // /dev/stdin fed by a shell pipe.
    const viaPipe = scrubWith(dir, [
      '-c',
      `printf '%s\\n' '\\bzzpipeterm\\b' | bash ${script} --project-terms /dev/stdin`,
    ]);
    expect(viaPipe.status).toBe(2);
    expect(viaPipe.stderr).toContain('is a pipe');
    // /dev/stdin fed by the input option, which node hands the child as a socket, not a pipe.
    const viaSocket = scrubWith(dir, [script, '--project-terms', '/dev/stdin'], {
      input: '\\bzzpipeterm\\b\n',
    });
    expect(viaSocket.status).toBe(2);
    expect(viaSocket.stderr).toContain('can be read only once');
    // Control: the same list as a file finds the term.
    const asFile = scrub(dir, ['--project-terms', termsFileWith('\\bzzpipeterm\\b\n')]);
    expect([asFile.status, asFile.stdout]).toEqual([1, 'a.md:1:1\n']);
  });

  test('a list line of blanks, or a comment indented by blanks, is skipped and is never a term', () => {
    const list = '# stand-in\n   \n\t\n  # an indented comment\n\\bzzrealterm\\b\n';
    // a.md holds the blanks of the spaces line, b.md the text of the indented comment, d.md the tab of the tab line.
    const dir = repoWith({
      'a.md': 'a   b\n',
      'b.md': 'x  # an indented comment\n',
      'c.md': 'built for zzrealterm\n',
      'd.md': 'a\tb\n',
    });
    const run = scrub(dir, ['--project-terms', termsFileWith(list)]);
    expect([run.status, run.stdout]).toEqual([1, 'c.md:1:5\n']);
  });

  test('each allow line is tested alone: an inline option or a numbered backreference of one line changes no other line', () => {
    const list = [
      '[a-z0-9-]+[.]corp[.]example[.]test',
      '!(?-i)aa[.]corp[.]example[.]test',
      '!bb[.]corp[.]example[.]test',
      '!(x)\\1[.]corp[.]example[.]test',
      '!(y)\\1[.]corp[.]example[.]test',
      '',
    ].join('\n');
    const dir = repoWith({
      'scripts/alt-denylist.txt': list,
      'a.md': `see https://${testHost('BB', 'corp')}/x\n`,
      'b.md': `see https://${testHost('yy', 'corp')}/x\n`,
    });
    const run = scrub(dir, ['--denylist', 'scripts/alt-denylist.txt', ...noProjectList]);
    expect([run.status, run.stdout]).toEqual([0, '']);
    // Control: a host that no allow line admits is still flagged.
    const control = repoWith({
      'scripts/alt-denylist.txt': list,
      'c.md': `see https://${testHost('zz', 'corp')}/x\n`,
    });
    const flagged = scrub(control, ['--denylist', 'scripts/alt-denylist.txt', ...noProjectList]);
    expect(flagged.status).toBe(1);
  });

  test('an allowed quoted address is removed as literal text: a bar, a slash, a star or a bracket in its local part removes nothing else and breaks nothing', () => {
    const list = ['!"[^"]+"@h[.]example[.]test', ''].join('\n');
    const terms = termsFileWith('# stand-in\n\\bxzzsecret\\b\n');
    const dir = repoWith({
      'scripts/alt-denylist.txt': list,
      'a.md': `mail "x|y"@${testHost('h')} and "xzzsecret"@${testHost('corp')}\n`,
      'c.md': `mail "a/b"@${testHost('h')} about xzzsecret\n`,
      'd.md': `mail "a*b[c"@${testHost('h')} about xzzsecret\n`,
      // The only term in e.md sits inside an allowed address, so removing the address leaves no hit.
      'e.md': `mail "xzzsecret"@${testHost('h')} now\n`,
    });
    const run = scrub(dir, ['--denylist', 'scripts/alt-denylist.txt', '--project-terms', terms]);
    expect([run.status, run.stdout]).toEqual([1, 'a.md:1:2\nc.md:1:2\nd.md:1:2\n']);
    expect((run.stdout + run.stderr).includes('xzzsecret')).toBe(false);
  });

  const whereCases: {
    name: string;
    files: Record<string, string>;
    failOn: string;
    at: string;
  }[] = [
    {
      name: 'a content pass',
      files: { [`src/${projectTerm}-notes.md`]: `see https://${internalHost}/p\n` },
      failOn: '(?<![a-z0-9_%+-])',
      at: 'src/[project term 3]-notes.md:1',
    },
    {
      name: 'the account-id pass',
      files: { [`src/${projectTerm}-ids.md`]: `arn:aws:iam::${accountId}:role/x\n` },
      failOn: '-q -P -e 000000000000|111111111111|111122223333',
      at: 'src/[project term 3]-ids.md:1',
    },
    {
      name: 'the account-id window pass',
      files: { [`src/${projectTerm}-window.md`]: `accountId:\n${accountId}\n` },
      failOn: '-P -e arn:[^:]*:[^:]*',
      at: 'src/[project term 3]-window.md:2',
    },
  ];
  test.each(whereCases)(
    'a tool failure in $name names the path of the hit with its project term hidden',
    ({ files, failOn, at }) => {
      // Only src/ is scanned, so the planted file is the first path the stubbed call reaches (the script's own comment lines would
      // otherwise open an account-id window before it).
      const run = scrub(repoWith(files), ['src'], stubGrepEnv(failOn));
      expect(run.status).toBe(2);
      expect(run.stderr).toContain(` at ${at} (the check could not run)`);
      expect((run.stdout + run.stderr).includes(projectTerm)).toBe(false);
    },
  );

  test('a hit in a file whose path holds a project term prints the path with the term hidden, in every pass', () => {
    const dir = repoWith({
      [`src/${projectTerm}-a.md`]: `see https://${internalHost}/p\n`,
      [`src/${projectTerm}-b.md`]: `built for ${projectTerm} dashboards\n`,
      [`src/${projectTerm}-c.md`]: `arn:aws:iam::${accountId}:role/x\n`,
      [`src/${projectTerm}-d.md`]: `accountId:\n${accountId}\n`,
    });
    const run = scrub(dir);
    expect(run.status).toBe(1);
    expect((run.stdout + run.stderr).includes(projectTerm)).toBe(false);
    // The generic, project, account-id and window hits, each at its content line.
    expect(run.stdout).toContain(`src/[project term 3]-a.md:1:${internalHost}\n`);
    expect(run.stdout).toContain('src/[project term 3]-b.md:1:3\n');
    expect(run.stdout).toContain('src/[project term 3]-c.md:1:');
    expect(run.stdout).toContain(`src/[project term 3]-d.md:2:[account id ending ${lastFour}]\n`);
  });

  test('with no project list a path that holds two internal hosts prints both masked, on every line that names it', () => {
    const dir = repoWith(
      { [`docs/${internalHost}/${otherInternalHost}/notes.md`]: `see https://${internalHost}/p\n` },
      {},
      null,
    );
    const run = scrub(dir);
    expect(run.status).toBe(1);
    for (const host of [internalHost, otherInternalHost]) {
      expect(run.stdout.includes(host)).toBe(false);
      expect(run.stderr.includes(host)).toBe(false);
    }
    // The content line and the path lines, all with the path masked.
    expect(run.stdout).toContain('docs/[masked].a2z.com/[masked].a2z.com/notes.md:1:');
    expect(run.stdout).toContain('docs/[masked].a2z.com/[masked].a2z.com/notes.md:0:');
  });

  test('with no project list a binary file whose name holds an internal host is named with the host masked', () => {
    const dir = repoWith(
      { [`docs/${internalHost}/blob.bin`]: Buffer.from([0xff, 0xfe, 0x00, 0x41]) },
      {},
      null,
    );
    const run = scrub(dir);
    expect(run.stderr).toContain('scrub-check: binary not scanned: docs/[masked].a2z.com/blob.bin');
    expect((run.stdout + run.stderr).includes(internalHost)).toBe(false);
  });

  test('under a UTF-8 term locale the project path pass reads a path that holds a byte that is not UTF-8, and the generic path pass hides its project term', () => {
    const dir = repoWithBytePath(
      [Buffer.from('docs/caf'), Buffer.from([0xe9]), Buffer.from(`-zzterm16/${internalHost}/n.md`)],
      'clean\n',
      `${eUpper}zzunused\n\\bzzterm16\\b\n`,
    );
    const run = scrub(dir, [], { LC_ALL: 'C' });
    if (hostChosen() === null) {
      expect(run.status).toBe(2);
      expect(run.stderr).toContain('no UTF-8 locale on this host folds case');
      return;
    }
    expect(run.status).toBe(1);
    // The project path pass's line for the path and the generic path pass's line for the host in it, the term hidden in each
    // (stdout is read as UTF-8, so a line is matched from the hyphen after the byte that is not UTF-8).
    expect(run.stdout).toContain(`-[project term 2]/${internalHost}/n.md:0:2\n`);
    expect(run.stdout).toContain(`-[project term 2]/${internalHost}/n.md:0:${internalHost}\n`);
    expect((run.stdout + run.stderr).includes('zzterm16')).toBe(false);
  });

  test('under a UTF-8 term locale the project path pass reads a path that holds a byte that is not UTF-8, and every path after it', () => {
    const dir = repoWithBytePath(
      [Buffer.from('docs/caf'), Buffer.from([0xe9]), Buffer.from('-zzterm17.md')],
      'clean\n',
      `${eUpper}zzunused\n\\bzzterm17\\b\n`,
    );
    writeFileSync(join(dir, 'docs', 'zzterm17-second.md'), 'clean\n');
    git(dir, 'add', 'docs/zzterm17-second.md');
    const run = scrub(dir, [], { LC_ALL: 'C' });
    if (hostChosen() === null) {
      expect(run.status).toBe(2);
      expect(run.stderr).toContain('no UTF-8 locale on this host folds case');
      return;
    }
    expect(run.status).toBe(1);
    expect(run.stdout.split('\n').filter((line) => line.endsWith(':0:2'))).toHaveLength(2);
    expect((run.stdout + run.stderr).includes('zzterm17')).toBe(false);
  });

  test('the generic path pass names a project list line in its overlap placeholder, never a line of the generic list', () => {
    const generic = ['# one', '# two', '# three', '# four', '# five', 'zzgen[a-z]+', ''].join('\n');
    const local = '# stand-in project terms\n# sample: zzterm18\nzzterm18\nzzterm18zzsuffix\n';
    const dir = repoWith(
      {
        'scripts/alt-denylist.txt': generic,
        'src/zzgenpath-zzterm18zzsuffix.ts': 'export const x = 1;\n',
      },
      {},
      local,
    );
    const run = scrub(dir, ['--denylist', 'scripts/alt-denylist.txt']);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('[path holds project term 3]:0:zzgenpath\n');
    expect(run.stdout).not.toContain('[path holds project term 6]');
  });

  test('with a project list loaded, the generic path pass prints a path whose project term has nothing to cut out as its placeholder', () => {
    // A zero-width project line: it matches the path, and there is no text of its match to cut out of the path.
    const local = '# stand-in project terms\n(?=zzwidth19)\n';
    // The generic match is a host, a text to print.
    const withHost = repoWith({ [`docs/zzwidth19/${internalHost}/n.md`]: 'clean\n' }, {}, local);
    const hostRun = scrub(withHost);
    expect(hostRun.status).toBe(1);
    expect(hostRun.stdout).toContain(`[path holds project term 2]:0:${internalHost}\n`);
    expect((hostRun.stdout + hostRun.stderr).includes('zzwidth19')).toBe(false);
    // The generic match is zero-width too, so the line holds no text after the path.
    const withEmpty = repoWith(
      { 'scripts/alt-denylist.txt': '(?=zzgen19)\n', 'docs/zzwidth19-zzgen19.md': 'clean\n' },
      {},
      local,
    );
    const emptyRun = scrub(withEmpty, ['--denylist', 'scripts/alt-denylist.txt']);
    expect(emptyRun.status).toBe(1);
    expect(emptyRun.stdout).toContain('[path holds project term 2]:0:\n');
    expect((emptyRun.stdout + emptyRun.stderr).includes('zzwidth19')).toBe(false);
  });

  test('a generic match that holds an ampersand prints its path as it is', () => {
    const dir = repoWith({ 'scripts/alt-denylist.txt': 'zz&zz\n', 'docs/zz&zz.md': 'clean\n' });
    const run = scrub(dir, ['--denylist', 'scripts/alt-denylist.txt', ...noProjectList]);
    expect([run.status, run.stdout]).toEqual([1, 'docs/zz&zz.md:0:zz&zz\n']);
  });

  test('the window pass reads a bare id beside a placeholder ARN on the line after the key', () => {
    const body = `{\n  "AWS": [\n    "arn:aws:iam::123456789012:root", "${accountId}"\n  ]\n}\n`;
    const run = scrub(repoWith({ 'principal.json': body }), noProjectList);
    expect([run.status, run.stdout]).toEqual([
      1,
      `principal.json:3:[account id ending ${lastFour}]\n`,
    ]);
  });

  test('the window pass reads an id whose own line names the account after it', () => {
    const body = `accounts:\n  - ${accountId} # prod account\n`;
    const run = scrub(repoWith({ 'accounts.yml': body }), noProjectList);
    expect([run.status, run.stdout]).toEqual([
      1,
      `accounts.yml:2:[account id ending ${lastFour}]\n`,
    ]);
  });

  test('an id the account-id pass reports on the line after a key is printed once, never again by the window pass', () => {
    const body = `accounts:\n  arn:aws:iam::${accountId}:role/x\n`;
    const run = scrub(repoWith({ 'accounts.yml': body }), noProjectList);
    expect(run.status).toBe(1);
    const lines = run.stdout.split('\n').filter((line) => line.startsWith('accounts.yml:2:'));
    expect(lines).toHaveLength(1);
  });

  test('with no project list a generic match that carries a URL scheme or a quoted local part prints its host masked', () => {
    const generic = [
      'https?://[a-z0-9.-]+[.]corp[.]example[.]test',
      '"[^"]+"@[a-z0-9.-]*corp[.]example[.]test',
      '',
    ].join('\n');
    const dir = repoWith(
      {
        'scripts/alt-denylist.txt': generic,
        'a.md': `see https://${testHost('x', 'corp')}/a\n`,
        'b.md': `mail "alice"@${testHost('corp')} now\n`,
      },
      {},
      null,
    );
    const run = scrub(dir, ['--denylist', 'scripts/alt-denylist.txt']);
    expect([run.status, run.stdout]).toEqual([
      1,
      'a.md:1:https://[masked].example.test\nb.md:1:[masked]@[masked].test\n',
    ]);
  });

  test('with no project list a path that holds an address under a subdomain prints the address masked whole, the host term read first', () => {
    // The host shape comes first in the list, as in the committed list, and its match lies inside the address's match.
    const generic = [
      '[a-z0-9-]+[.]corp[.]example[.]test',
      '[a-z0-9._%+-]+@[a-z0-9.-]+[.]example[.]test',
      '',
    ].join('\n');
    const host = testHost('build', 'corp');
    const dir = repoWith(
      {
        'scripts/alt-denylist.txt': generic,
        [`docs/zzlocal20@${host}/notes.md`]: `see https://${host}/p\n`,
      },
      {},
      null,
    );
    const run = scrub(dir, ['--denylist', 'scripts/alt-denylist.txt']);
    expect(run.status).toBe(1);
    expect((run.stdout + run.stderr).includes('zzlocal20')).toBe(false);
    // The content line and the two path lines, the address masked whole in each.
    const shown = 'docs/[masked]@[masked].test/notes.md';
    expect(run.stdout).toContain(`${shown}:1:[masked].example.test\n`);
    expect(run.stdout).toContain(`${shown}:0:[masked].example.test\n`);
    expect(run.stdout).toContain(`${shown}:0:[masked]@[masked].test\n`);
  });

  test('a hit in a file whose path holds a project term with nothing to cut out names the path by its placeholder', () => {
    // A zero-width project line matches the path, and the path screen stores the placeholder for it.
    const local = '# stand-in project terms\n(?=zzwidth21)\n';
    const files = { 'docs/zzwidth21/n.md': `see https://${internalHost}/p\n` };
    const run = scrub(repoWith(files, {}, local));
    expect(run.status).toBe(1);
    expect(run.stdout).toContain(`[path holds project term 2]:1:${internalHost}\n`);
    expect((run.stdout + run.stderr).includes('zzwidth21')).toBe(false);
    // The planted pre-fix shape: without the placeholder branch the path screen stores the path as it is.
    const from = 'if [ "$hidden_leak" -eq 1 ] || [ "$hidden_count" -eq 0 ]; then';
    const to = 'if [ "$hidden_leak" -eq 1 ]; then';
    const planted = repoWith(files, {}, local);
    writeFileSync(
      join(planted, script),
      mutate(readFileSync(join(repoRoot, script), 'utf8'), from, to),
    );
    expect(scrub(planted).stdout).toContain('zzwidth21');
  });

  test('under a UTF-8 term locale a hit in a file whose path holds a byte that is not UTF-8 prints the path with its project term hidden', () => {
    const parts = [Buffer.from('docs/caf'), Buffer.from([0xe9]), Buffer.from('-zzterm22/n.md')];
    const terms = `${eUpper}zzunused\n\\bzzterm22\\b\n`;
    const body = `see https://${internalHost}/p\n`;
    const run = scrub(repoWithBytePath(parts, body, terms), [], { LC_ALL: 'C' });
    if (hostChosen() === null) {
      expect(run.status).toBe(2);
      expect(run.stderr).toContain('no UTF-8 locale on this host folds case');
      return;
    }
    expect(run.status).toBe(1);
    // stdout is read as UTF-8, so the line is matched from the hyphen after the byte that is not UTF-8.
    expect(run.stdout).toContain(`-[project term 2]/n.md:1:${internalHost}\n`);
    expect((run.stdout + run.stderr).includes('zzterm22')).toBe(false);
    // The planted pre-fix shape: without -a the path screen's grep drops the record that is not UTF-8, and the hit names the path raw.
    const from = 'LC_ALL=$term_locale grep -a -z -i -P -e';
    const to = 'LC_ALL=$term_locale grep -z -i -P -e';
    const planted = repoWithBytePath(parts, body, terms);
    writeFileSync(
      join(planted, script),
      mutate(readFileSync(join(repoRoot, script), 'utf8'), from, to),
    );
    expect(scrub(planted, [], { LC_ALL: 'C' }).stdout).toContain('zzterm22');
  });

  test('--help prints the usage text from a directory outside any repository, and a run there exits 2', () => {
    const outside = mkdtempSync(join(tmpdir(), 'cfq-outside-'));
    dirs.push(outside);
    // A repository above the directory is not looked for either, and git's message is matched in its English text.
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_CEILING_DIRECTORIES: dirname(outside),
      LC_ALL: 'C',
    };
    delete env.CFQ_SCRUB_DENYLIST;
    delete env.GIT_DIR;
    delete env.GIT_WORK_TREE;
    const options = { cwd: outside, encoding: 'utf8' as const, env };
    const help = spawnSync('bash', [join(repoRoot, script), '--help'], options);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain(usageLine);
    const run = spawnSync('bash', [join(repoRoot, script)], options);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('not a git repository');
    expect(run.stderr).toContain('scrub-check: git cannot open a repository here');
  });

  test('with no project list the census notices name the exit the run takes, 3, never 4', () => {
    const dir = repoWith(
      { 'clean.md': 'nothing here\n', 'blob.bin': Buffer.from([0xff, 0xfe, 0x00, 0x41]) },
      {},
      null,
    );
    symlinkSync('zzlinktarget.txt', join(dir, 'link.md'));
    git(dir, 'add', 'link.md');
    const run = scrub(dir);
    expect(run.status).toBe(3);
    expect(run.stderr.split('a run that finds nothing else exits 3, never 0')).toHaveLength(3);
    expect(run.stderr).not.toContain('exits 4');
    expect(run.stderr).toContain(
      'the working tree, not a regular file there, or one that cannot be read)',
    );
  });

  test('with submodule.recurse on, a submodule is named once, its files are not read, and the paths after it are', () => {
    const sub = mkdtempSync(join(tmpdir(), 'cfq-sub-'));
    dirs.push(sub);
    git(sub, 'init', '-q');
    writeFileSync(join(sub, 'inner.md'), `see https://${internalHost}/p\n`);
    git(sub, 'add', 'inner.md');
    // Assembled: this file is scanned, and an address spelled out in it would be read as one.
    const email = ['user.email', ['t', 'example.test'].join('@')].join('=');
    const config = ['-c', 'user.name=t', '-c', email, '-c', 'commit.gpgsign=false'];
    git(sub, ...config, 'commit', '-q', '-m', 'x');
    const dir = repoWith({ 'a.md': 'nothing here\n', 'z.md': 'nothing here\n' });
    // A relative URL: .gitmodules is scanned, and an absolute temporary path in it could hold any word.
    git(dir, '-c', 'protocol.file.allow=always', 'submodule', 'add', relative(dir, sub), 'mod');
    git(dir, 'config', 'submodule.recurse', 'true');
    const run = scrub(dir);
    expect(run.stderr).toContain('scrub-check: not read: mod (a submodule');
    expect(run.stderr).toContain('scrub-check: skipped 1 tracked path(s) that no pass reads');
    expect(run.stderr).not.toContain('not read: z.md');
    expect(run.stdout).toBe('');
    expect(run.status).toBe(4);
  });

  test('a tracked file that cannot be read is named with its project term hidden, and git never names it', () => {
    const locked = `docs/${projectTerm}-locked.md`;
    const dir = repoWith({ [locked]: 'nothing here\n', 'clean.md': 'nothing here\n' });
    chmodSync(join(dir, locked), 0o000);
    const run = scrub(dir);
    chmodSync(join(dir, locked), 0o644);
    expect((run.stdout + run.stderr).includes(projectTerm)).toBe(false);
    expect(run.stdout).toContain('docs/[project term 3]-locked.md:0:3\n');
    expect(run.status).toBe(1);
    // A file mode does not stop root, which reads the file; for anyone else the census names it.
    if (process.getuid?.() !== 0) {
      expect(run.stderr).toContain(
        'scrub-check: not read: docs/[project term 3]-locked.md (in the working tree but not read',
      );
    }
  });

  test('a path that holds a line break, a term cut out of it and a term that spans the break, prints as its placeholder', () => {
    const local = '# stand-in project terms\nzzalpha23\nzzfoo23\\szzbar23\n';
    const run = scrub(repoWith({ 'docs/zzalpha23/zzfoo23\nzzbar23.md': 'clean\n' }, {}, local));
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('[path holds project term 2]:0:2\n');
    expect(run.stdout).toContain('[path holds project term 3]:0:3\n');
    expect((run.stdout + run.stderr).includes('zzfoo23')).toBe(false);
    expect((run.stdout + run.stderr).includes('zzbar23')).toBe(false);
  });

  test('a path that holds a line break is flagged by a project term that matches across the break', () => {
    const local = '# stand-in project terms\nzzfoo24\\szzbar24\n';
    const run = scrub(repoWith({ 'docs/zzfoo24\nzzbar24.md': 'clean\n' }, {}, local));
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('[path holds project term 2]:0:2\n');
    expect((run.stdout + run.stderr).includes('zzfoo24')).toBe(false);
  });

  test('a failed generic grep prints only the fatal lines of git, never an earlier line that names a tracked path', () => {
    // A git stand-in first on PATH: the content grep of the planted term prints the two lines a real git prints when it could not
    // read one tracked file and then died on a regex runtime limit, and exits 128. Every other call goes to the real git.
    const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
    const fatal = 'fatal: pcre2_match failed with error code -47: match limit exceeded';
    const unread = `error: failed to stat 'docs/${projectTerm}-locked.md': Permission denied`;
    const stubDir = mkdtempSync(join(tmpdir(), 'cfq-stub-'));
    dirs.push(stubDir);
    const body = [
      '#!/bin/sh',
      'case "$*" in',
      "  *'-e zzfatal26'*)",
      `    printf '%s\\n' "${unread}" '${fatal}' >&2`,
      '    exit 128 ;;',
      'esac',
      `exec '${realGit}' "$@"`,
      '',
    ].join('\n');
    writeFileSync(join(stubDir, 'git'), body);
    chmodSync(join(stubDir, 'git'), 0o755);
    const dir = repoWith({
      'scripts/alt-denylist.txt': 'zzfatal26\n',
      'clean.md': 'nothing here\n',
    });
    const env = { PATH: `${stubDir}:${process.env.PATH ?? ''}` };
    const run = scrub(dir, ['--denylist', 'scripts/alt-denylist.txt'], env);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain(`${fatal}\n`);
    expect(run.stderr).toContain('scrub-check: git grep failed (exit 128) on denylist term 1');
    expect((run.stdout + run.stderr).includes(projectTerm)).toBe(false);
  });

  test('a generic term that does not compile fails with the compile error git prints, which names only the pattern', () => {
    const dir = repoWith({
      'scripts/alt-denylist.txt': 'zz(bad26\n',
      'clean.md': 'nothing here\n',
    });
    const run = scrub(dir, ['--denylist', 'scripts/alt-denylist.txt']);
    expect(run.status).toBe(2);
    expect(run.stderr).toMatch(/^fatal: .*zz\(bad26/m);
    expect(run.stderr).toContain('scrub-check: git grep failed (exit 128) on denylist term 1');
  });

  test('in a repository git refuses to open, the run exits 2 and shows the reason git gives', () => {
    // The variable git's own tests set: git then reads the repository as owned by another user and refuses it. A safe.directory
    // entry in the system or global config, GIT_CONFIG_PARAMETERS or GIT_CONFIG_COUNT would let git open it anyway, and git opens the
    // repository GIT_DIR names without that check, so the run carries none of them; git's reason is matched in its English text.
    const env: NodeJS.ProcessEnv = {
      GIT_TEST_ASSUME_DIFFERENT_OWNER: '1',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_PARAMETERS: undefined,
      GIT_CONFIG_COUNT: undefined,
      GIT_DIR: undefined,
      LC_ALL: 'C',
    };
    const run = scrub(repoWith({ 'clean.md': 'nothing here\n' }), [], env);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('dubious ownership');
    expect(run.stderr).toContain('scrub-check: git cannot open a repository here');
  });

  test('a path argument outside the repository fails with the explanation git gives', () => {
    // git's explanation is matched in its English text.
    const run = scrub(repoWith({ 'clean.md': 'nothing here\n' }), ['..'], { LC_ALL: 'C' });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('is outside repository');
  });
});
