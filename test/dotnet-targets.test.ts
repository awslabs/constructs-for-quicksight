// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const root = join(__dirname, '..');

/** Every tracked *.csproj, as repository-relative paths. */
function csprojFiles(): string[] {
  const out = execFileSync('git', ['-C', root, 'ls-files', '-z', '--', '*.csproj'], {
    encoding: 'utf8',
  });
  return out.split('\0').filter((p) => p.length > 0);
}

const targetOf = (text: string): string | undefined =>
  /<TargetFramework>([^<]+)<\/TargetFramework>/.exec(text)?.[1];

/**
 * The framework a project builds for: its own TargetFramework, or the one a Directory.Build.props above it
 * sets (MSBuild reads the nearest such file), searched up to the repository root.
 */
function effectiveTarget(csproj: string): string | undefined {
  const own = targetOf(readFileSync(join(root, csproj), 'utf8'));
  if (own !== undefined) return own;
  for (let dir = dirname(csproj); ; dir = dirname(dir)) {
    try {
      const inherited = targetOf(readFileSync(join(root, dir, 'Directory.Build.props'), 'utf8'));
      if (inherited !== undefined) return inherited;
    } catch {
      // no props file at this level
    }
    if (dir === '.') return undefined;
  }
}

const SMOKE = 'smoke/dotnet/Smoke.csproj';

describe('.NET projects', () => {
  const projects = csprojFiles();
  const adapters = projects.filter((p) => p !== SMOKE);

  test('the tree has the smoke project and the adapter projects', () => {
    expect(projects).toEqual(expect.arrayContaining([SMOKE]));
    expect(adapters.length).toBeGreaterThanOrEqual(2);
  });

  test.each(adapters)('%s targets net8.0', (csproj) => {
    expect(effectiveTarget(csproj)).toBe('net8.0');
  });

  // The smoke project is compiled by the CI job that runs on the jsii superchain image, so it targets
  // the major version of the SDK that image carries (named in the comment above the pacmak job), not
  // the adapters' net8.0. Moving the smoke project forward means moving that image first.
  test('the smoke project targets the SDK major the pinned superchain image carries', () => {
    const ci = readFileSync(join(root, '.gitlab-ci.yml'), 'utf8');
    const major = /\.NET (\d+) SDK \(\d+\.\d+\.\d+/.exec(ci)?.[1];
    expect(major).toBeDefined();
    expect(effectiveTarget(SMOKE)).toBe(`net${major}.0`);
  });
});
