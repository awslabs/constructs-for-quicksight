// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

interface Manifest {
  readonly name: string;
  readonly license?: string;
  readonly private?: boolean;
  readonly files?: string[];
  readonly workspaces?: { readonly packages: string[] };
}

const root = join(__dirname, '..');
const read = (rel: string): Buffer => readFileSync(join(root, rel));
const readManifest = (dir: string): Manifest =>
  JSON.parse(read(join(dir, 'package.json')).toString('utf8')) as Manifest;

/** The directories the root package.json `workspaces.packages` globs name (`dir/*` or a plain directory). */
function workspaceDirs(): string[] {
  const globs = readManifest('.').workspaces?.packages ?? [];
  const dirs: string[] = [];
  for (const glob of globs) {
    if (glob.endsWith('/*')) {
      const parent = glob.slice(0, -2);
      for (const entry of readdirSync(join(root, parent), { withFileTypes: true })) {
        if (entry.isDirectory() && existsSync(join(root, parent, entry.name, 'package.json'))) {
          dirs.push(`${parent}/${entry.name}`);
        }
      }
    } else {
      dirs.push(glob);
    }
  }
  return dirs.sort();
}

/**
 * Every package.json the repository tracks outside node_modules: the workspaces, the root and
 * tools/jsii-dry. The smoke manifest is a workspace, so it is included.
 */
const manifestDirs = (): string[] => ['.', ...workspaceDirs(), 'tools/jsii-dry'];

describe('LICENSE and NOTICE files', () => {
  const publishable = workspaceDirs().filter((dir) => readManifest(dir).private !== true);

  test('the publishable workspaces are the ones whose package.json is not private', () => {
    expect(publishable).toEqual([
      'adapters/typescript/common',
      'adapters/typescript/drizzle',
      'adapters/typescript/prisma',
      'adapters/typescript/typeorm',
      'packages/cdk',
      'packages/cli',
      'packages/core',
      'packages/mcp',
      'packages/nx-plugin',
      'packages/widgets',
    ]);
  });

  test.each(['LICENSE', 'NOTICE'])(
    'every publishable workspace carries a byte copy of the root %s',
    (file) => {
      const rootBytes = read(file);
      const wrong = publishable.filter((dir) => {
        const path = join(dir, file);
        return !existsSync(join(root, path)) || !read(path).equals(rootBytes);
      });
      expect(wrong).toEqual([]);
    },
  );

  test('a workspace that lists its published files lists NOTICE (npm adds LICENSE on its own)', () => {
    const missing = publishable.filter((dir) => {
      const files = readManifest(dir).files;
      return files !== undefined && !files.includes('NOTICE');
    });
    expect(missing).toEqual([]);
  });

  test('the Go modules carry byte copies of LICENSE and NOTICE (Go has no manifest field)', () => {
    for (const module of ['cfq-ent', 'cfq-gorm', 'cfqwire']) {
      for (const file of ['LICENSE', 'NOTICE']) {
        const path = `adapters/go/${module}/${file}`;
        expect(existsSync(join(root, path))).toBe(true);
        expect(read(path).equals(read(file))).toBe(true);
      }
    }
  });
});

describe('license fields', () => {
  test('every package.json names Apache-2.0', () => {
    const wrong = manifestDirs().filter((dir) => readManifest(dir).license !== 'Apache-2.0');
    expect(wrong).toEqual([]);
  });

  test('the Java adapter pom declares the Apache-2.0 license', () => {
    const pom = read('adapters/java/cfq-jpa/pom.xml').toString('utf8');
    expect(pom).toMatch(
      /<licenses>\s*<license>\s*<name>Apache-2\.0<\/name>\s*<url>https:\/\/www\.apache\.org\/licenses\/LICENSE-2\.0\.txt<\/url>/,
    );
  });

  test('the .NET adapter props declare the Apache-2.0 license expression', () => {
    const props = read('adapters/dotnet/Cfq.EfCore/Directory.Build.props').toString('utf8');
    expect(props).toContain('<PackageLicenseExpression>Apache-2.0</PackageLicenseExpression>');
  });
});

describe('@cfq/widgets third-party licenses', () => {
  const thirdParty = (): string => read('packages/widgets/THIRD-PARTY-LICENSES').toString('utf8');
  const vendored = (): string[] =>
    Object.keys(
      (
        JSON.parse(read('packages/widgets/assets/vendor-manifest.json').toString('utf8')) as {
          files: Record<string, string>;
        }
      ).files,
    );

  interface Section {
    readonly name: string;
    readonly version: string;
    readonly licenseLine: string;
    readonly files: string[];
    readonly body: string;
  }

  /** The sections of the file: a rule of 80 "=", then name and version, License:, Files:, the files, a blank line, the text. */
  function sections(): Section[] {
    const chunks = thirdParty()
      .split(/^={80}$\n/m)
      .slice(1);
    return chunks.map((chunk) => {
      const lines = chunk.split('\n');
      const [name, version] = lines[0].split(' ');
      expect(lines[2]).toBe('Files:');
      let end = 3;
      while (lines[end].startsWith('  ')) end++;
      expect(lines[end]).toBe('');
      return {
        name,
        version,
        licenseLine: lines[1].replace(/^License: /, ''),
        files: lines.slice(3, end).map((line) => line.trim()),
        body: lines.slice(end + 1).join('\n'),
      };
    });
  }

  /**
   * The directory of an installed package: the resolution paths of the widgets workspace are
   * searched for `<dir>/<pkg>/package.json`, so a package's `exports` map cannot hide it.
   */
  function installed(pkg: string): { dir: string; version: string; license: string } {
    const req = createRequire(join(root, 'packages/widgets/package.json'));
    for (const base of req.resolve.paths(pkg) ?? []) {
      const dir = join(base, pkg);
      if (existsSync(join(dir, 'package.json'))) {
        const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
          version: string;
          license: string;
        };
        return { dir, version: manifest.version, license: manifest.license };
      }
    }
    throw new Error(`${pkg} is not installed`);
  }

  /** The library a path under assets/vendor/ comes from. */
  const libraryOf = (file: string): string =>
    file === 'katex/pako.min.js' ? 'pako' : file === 'd3.min.js' ? 'd3' : 'katex';

  test('has one section for each of the three vendored libraries', () => {
    expect(sections().map((section) => section.name)).toEqual(['d3', 'katex', 'pako']);
  });

  test('each section names the installed version and the installed license identifier', () => {
    for (const section of sections()) {
      const pkg = installed(section.name);
      expect(section.version).toBe(pkg.version);
      expect(section.licenseLine.startsWith(pkg.license)).toBe(true);
    }
  });

  test('each section carries the installed LICENSE file byte for byte', () => {
    for (const section of sections()) {
      const license = readFileSync(join(installed(section.name).dir, 'LICENSE'), 'utf8').trimEnd();
      expect(section.body.startsWith(license)).toBe(true);
      // d3 and katex ship only their own text; pako's section adds the zlib license it declares.
      if (section.name !== 'pako') expect(section.body.trimEnd()).toBe(license);
    }
  });

  test('each section lists exactly the vendored files that come from its library', () => {
    const all = sections();
    for (const section of all) {
      const expected = vendored().filter((file) => libraryOf(file) === section.name);
      expect([...section.files].sort()).toEqual([...expected].sort());
    }
    expect(all.flatMap((section) => section.files).length).toBe(vendored().length);
  });

  test('carries the zlib license text for pako', () => {
    const pako = sections().find((section) => section.name === 'pako');
    expect(pako?.body).toContain('Jean-loup Gailly and Mark Adler');
  });

  test('is published and NOTICE carries no third-party attribution', () => {
    expect(readManifest('packages/widgets').files).toContain('THIRD-PARTY-LICENSES');
    expect(read('packages/widgets/NOTICE').toString('utf8')).toBe(read('NOTICE').toString('utf8'));
    expect(read('NOTICE').toString('utf8')).not.toContain('THIRD-PARTY');
  });
});
