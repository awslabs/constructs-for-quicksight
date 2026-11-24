// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

const root = join(__dirname, '..');

const ISSUE_DIR = '.github/ISSUE_TEMPLATE';
const PR_TEMPLATE = '.github/PULL_REQUEST_TEMPLATE.md';
const MR_TEMPLATE = '.gitlab/merge_request_templates/Default.md';
const templates = [
  `${ISSUE_DIR}/config.yml`,
  `${ISSUE_DIR}/bug_report.md`,
  `${ISSUE_DIR}/feature_request.md`,
  PR_TEMPLATE,
  MR_TEMPLATE,
];

function read(rel: string): string {
  return readFileSync(join(root, rel), 'utf8');
}

/** The generic half of the information-boundary scan: one case-insensitive regular expression per line. */
function genericPatterns(): RegExp[] {
  return read('scripts/scrub-denylist.txt')
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.startsWith('#') && !line.startsWith('!'))
    .flatMap((line) => {
      try {
        return [new RegExp(line, 'i')];
      } catch {
        return [];
      }
    });
}

describe('issue and pull request templates', () => {
  test.each(templates)('%s exists', (rel) => {
    expect(existsSync(join(root, rel))).toBe(true);
  });

  test('config.yml disables blank issues and has one contact link to SECURITY.md', () => {
    const config = parse(read(`${ISSUE_DIR}/config.yml`)) as {
      blank_issues_enabled?: unknown;
      contact_links?: Array<{ name?: string; url?: string; about?: string }>;
    };
    expect(config.blank_issues_enabled).toBe(false);
    expect(config.contact_links).toHaveLength(1);
    const link = config.contact_links![0];
    expect(link.url).toMatch(/\/SECURITY\.md$/);
    expect(link.url).toContain('github.com/awslabs/constructs-for-quicksight');
    expect(link.name).toBeTruthy();
    expect(link.about).toBeTruthy();
  });

  test('the merge request template equals the pull request template byte for byte', () => {
    const pr = readFileSync(join(root, PR_TEMPLATE));
    const mr = readFileSync(join(root, MR_TEMPLATE));
    expect(mr.equals(pr)).toBe(true);
  });

  test('the bug template asks for package and version, construct or tool, output text and expected behavior', () => {
    const text = read(`${ISSUE_DIR}/bug_report.md`);
    expect(text).toMatch(/^---\nname: .+\nabout: .+\nlabels: .*\n---\n/);
    expect(text).toMatch(/package/i);
    expect(text).toMatch(/version/i);
    expect(text).toMatch(/construct or tool/i);
    expect(text).toMatch(/synthesi[sz]ed output|finding text/i);
    expect(text).toMatch(/expected behavior/i);
    expect(text).toContain('SECURITY.md');
    // Issue bodies do not rewrite relative links, so the redirect must be absolute.
    expect(text).toContain(
      '(https://github.com/awslabs/constructs-for-quicksight/blob/main/SECURITY.md)',
    );
    expect(text).not.toMatch(/\]\(\.\.?\//);
  });

  test('the feature template asks for the use case and the service feature it maps to', () => {
    const text = read(`${ISSUE_DIR}/feature_request.md`);
    expect(text).toMatch(/^---\nname: .+\nabout: .+\nlabels: .*\n---\n/);
    expect(text).toMatch(/use case/i);
    expect(text).toMatch(/service feature/i);
  });

  test('the pull request template carries the CONTRIBUTING checklist and the license statement', () => {
    const text = read(PR_TEMPLATE);
    expect(text).toMatch(/- \[ \] .*tests?/i);
    expect(text).toMatch(/- \[ \] .*CHANGELOG/);
    expect(text).toMatch(/- \[ \] .*API\.md/);
    expect(text).toMatch(/- \[ \] .*scrub-check/);
    expect(text).toMatch(/Apache License,? (Version )?2\.0|Apache-2\.0/);
    expect(text).toMatch(/inbound/i);
  });

  test.each(templates)('%s names no internal host, address or account id', (rel) => {
    const text = read(rel);
    const patterns = genericPatterns();
    expect(patterns.length).toBeGreaterThan(0);
    for (const pattern of patterns) expect(text).not.toMatch(pattern);
    const accountIds = text.match(/\b\d{12}\b/g) ?? [];
    const allowed = new Set([
      '000000000000',
      '111111111111',
      '111122223333',
      '123456789012',
      '444455556666',
      '777788889999',
    ]);
    for (const id of accountIds) expect(allowed.has(id)).toBe(true);
  });

  test.each(templates)('%s uses straight quotes only', (rel) => {
    const curly = [8216, 8217, 8220, 8221].map((code) => String.fromCharCode(code));
    for (const quote of curly) expect(read(rel)).not.toContain(quote);
  });
});
