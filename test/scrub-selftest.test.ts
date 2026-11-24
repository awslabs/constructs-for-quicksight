// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(__dirname, '..');
const run = (env: NodeJS.ProcessEnv) =>
  spawnSync('bash', ['scripts/scrub-selftest.sh'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });

test('with a project-term source the self-test proves all eight checks fire', () => {
  // A made-up list stands in for the private one, so this test needs neither a CFQ_SCRUB_DENYLIST file nor the local file.
  // Its FIRST entry has the shape the private list's first entry has (the internal component name, which no committed
  // file carries in any form): the neutral stand-in CFQ_SCRUB_COMPONENT_NAME, never the term. The default is not
  // ExampleCodename, a word documentation may spell, because check 6 scans docs/ with this list.
  // Its `# sample:` line is what the self-test plants, never a term.
  const standIn = process.env.CFQ_SCRUB_COMPONENT_NAME ?? 'PLANTED-COMPONENT-NAME-2a7c';
  const dir = mkdtempSync(join(tmpdir(), 'cfq-scrub-'));
  const terms = join(dir, 'terms.txt');
  writeFileSync(
    terms,
    `# stand-in project terms for the self-test\n# sample: ${standIn}\n${standIn}\nPLANTED-PROJECT-TERM-9c1e\n`,
  );
  const r = run({ CFQ_SCRUB_DENYLIST: terms });
  expect(r.stderr).toBe('');
  expect(r.stdout).toContain(`scrub-selftest: project terms from ${terms}`);
  expect(r.stdout).toContain('scrub-selftest: 8 checks passed');
  expect(r.stdout).not.toContain(standIn); // the sample text is never echoed
  expect(r.stdout).not.toContain('PLANTED-PROJECT-TERM-9c1e'); // nor any term of the list
  expect(r.status).toBe(0);
});

test('without a readable project-term source the generic checks run and the self-test skips with exit 3, never 0', () => {
  // The variable is set to a path that does not exist, so the local-file fallback is not consulted and the
  // result does not depend on whether this machine has scripts/scrub-denylist.local.txt.
  const r = run({ CFQ_SCRUB_DENYLIST: join(tmpdir(), 'cfq-scrub-absent', 'terms.txt') });
  expect(r.status).toBe(3);
  expect(r.stdout).toContain('scrub-selftest: 7 generic checks passed');
  expect(r.stderr).toContain('scrub-selftest: skipped: the project-term check');
  expect(r.stderr).toContain('a skip is not a pass');
  expect(r.stdout).not.toContain('8 checks passed');
});

test('a project-term source with no `# sample:` line is a tooling error, exit 2', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfq-scrub-'));
  const terms = join(dir, 'terms.txt');
  writeFileSync(terms, '# no sample directive here\nPLANTED-PROJECT-TERM-9c1e\n');
  const r = run({ CFQ_SCRUB_DENYLIST: terms });
  expect(r.status).toBe(2);
  expect(r.stderr).toContain("has no '# sample: <text>' line");
  expect(r.stdout).not.toContain('checks passed');
});
