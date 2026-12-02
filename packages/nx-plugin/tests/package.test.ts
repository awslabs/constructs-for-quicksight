// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as api from '../src';
import dashboardDefault, {
  DEFAULT_DIRECTORY,
  dashboardGenerator,
} from '../src/generators/dashboard/generator';
import type { DashboardGeneratorSchema } from '../src/generators/dashboard/schema';
import initDefault, {
  CDK_PEER_DEPENDENCIES,
  CORE_PEER_DEPENDENCIES,
  initGenerator,
} from '../src/generators/init/generator';
import type { InitGeneratorSchema } from '../src/generators/init/schema';
import { PACKAGE_ROOT } from '../src/package-info';

const REPO = join(PACKAGE_ROOT, '..', '..');
const read = (...parts: string[]): string => readFileSync(join(PACKAGE_ROOT, ...parts), 'utf8');
const readJson = <T>(...parts: string[]): T => JSON.parse(read(...parts)) as T;

interface Manifest {
  name: string;
  version: string;
  license: string;
  repository: { type: string; url: string; directory?: string };
  main: string;
  types: string;
  generators: string;
  files: string[];
  engines: { node: string };
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

interface Schema {
  cli: string;
  type: string;
  required: string[];
  additionalProperties: boolean;
  properties: Record<string, { type: string; default?: unknown; $default?: unknown }>;
}

const manifest = readJson<Manifest>('package.json');
const core = JSON.parse(
  readFileSync(join(REPO, 'packages', 'core', 'package.json'), 'utf8'),
) as Manifest;
const cdk = JSON.parse(
  readFileSync(join(REPO, 'packages', 'cdk', 'package.json'), 'utf8'),
) as Manifest;
const root = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')) as Manifest;

describe('package.json', () => {
  test('names the package and carries the version, license and home of @cfq/core', () => {
    expect(manifest.name).toBe('@cfq/nx-plugin');
    expect(manifest.version).toBe(core.version);
    expect(manifest.version).toBe(cdk.version);
    expect(manifest.license).toBe(core.license);
    expect(manifest.repository.url).toBe(core.repository.url);
    expect(manifest.repository.directory).toBe('packages/nx-plugin');
    expect(manifest.engines.node).toBe(root.engines.node);
  });

  test('points main and types at the build output and generators at generators.json', () => {
    expect(manifest.main).toBe('lib/index.js');
    expect(manifest.types).toBe('lib/index.d.ts');
    expect(manifest.generators).toBe('./generators.json');
    expect(existsSync(join(PACKAGE_ROOT, 'generators.json'))).toBe(true);
  });

  test('publishes the build output, the templates, generators.json and NOTICE', () => {
    expect(manifest.files).toEqual(['lib', 'files', 'generators.json', 'NOTICE']);
  });

  test('depends on @nx/devkit at one exact release and on nothing else', () => {
    expect(Object.keys(manifest.dependencies ?? {})).toEqual(['@nx/devkit']);
    expect(manifest.dependencies?.['@nx/devkit']).toMatch(/^24\.\d+\.\d+$/);
  });

  test('keeps nx in devDependencies, at the version of @nx/devkit, and out of every other section', () => {
    expect(manifest.devDependencies?.nx).toBe(manifest.dependencies?.['@nx/devkit']);
    expect(manifest.peerDependencies).toBeUndefined();
    expect(manifest.optionalDependencies).toBeUndefined();
    expect(manifest.dependencies).not.toHaveProperty('nx');
  });
});

describe('generators.json', () => {
  const collection = readJson<{
    generators: Record<string, { factory: string; schema: string; description: string }>;
  }>('generators.json');

  test('lists init and dashboard', () => {
    expect(Object.keys(collection.generators).sort()).toEqual(['dashboard', 'init']);
  });

  test.each(['init', 'dashboard'])(
    '%s points at its built factory and schema, and has sources',
    (id) => {
      const entry = collection.generators[id];
      expect(entry.factory).toBe(`./lib/generators/${id}/generator`);
      expect(entry.schema).toBe(`./lib/generators/${id}/schema.json`);
      expect(entry.description).not.toBe('');
      // The built lib/ mirrors src/, so each built path has a source beside it.
      expect(existsSync(join(PACKAGE_ROOT, 'src', 'generators', id, 'generator.ts'))).toBe(true);
      expect(existsSync(join(PACKAGE_ROOT, 'src', 'generators', id, 'schema.json'))).toBe(true);
    },
  );

  test('each factory module exports its generator as the default export, which is what nx loads', () => {
    expect(initDefault).toBe(initGenerator);
    expect(dashboardDefault).toBe(dashboardGenerator);
    expect(api.initGenerator).toBe(initGenerator);
    expect(api.dashboardGenerator).toBe(dashboardGenerator);
  });
});

describe('schema.json files', () => {
  // A key added to or dropped from an options interface stops these records from compiling, so the
  // schema and the interface cannot drift apart without `yarn lint` saying so.
  const INIT_OPTIONS: Record<keyof InitGeneratorSchema, true> = {
    project: true,
    withCdk: true,
    version: true,
    checkout: true,
  };
  const DASHBOARD_OPTIONS: Record<keyof DashboardGeneratorSchema, true> = {
    name: true,
    project: true,
    directory: true,
    withTest: true,
  };

  const init = readJson<Schema>('src', 'generators', 'init', 'schema.json');
  const dashboard = readJson<Schema>('src', 'generators', 'dashboard', 'schema.json');

  test.each([
    ['init', init],
    ['dashboard', dashboard],
  ])('%s is an nx schema that refuses unknown options', (_id, schema) => {
    expect(schema.cli).toBe('nx');
    expect(schema.type).toBe('object');
    expect(schema.additionalProperties).toBe(false);
  });

  test('init declares the options of its interface, and requires project', () => {
    expect(Object.keys(init.properties).sort()).toEqual(Object.keys(INIT_OPTIONS).sort());
    expect(init.required).toEqual(['project']);
    expect(init.properties.withCdk.default).toBe(true);
    expect(init.properties.version).not.toHaveProperty('default');
    // A default for either would make the other one refused on every run, since the two cannot be given together.
    expect(init.properties.checkout).not.toHaveProperty('default');
  });

  test('dashboard declares the options of its interface, takes the name as the first positional argument, and requires name and project', () => {
    expect(Object.keys(dashboard.properties).sort()).toEqual(Object.keys(DASHBOARD_OPTIONS).sort());
    expect(dashboard.required).toEqual(['name', 'project']);
    expect(dashboard.properties.name.$default).toEqual({ $source: 'argv', index: 0 });
    expect(dashboard.properties.directory.default).toBe(DEFAULT_DIRECTORY);
    expect(dashboard.properties.withTest.default).toBe(true);
  });
});

describe('peer dependencies the init generator expects', () => {
  test('@cfq/core declares the ones the generator lists for it, and no other', () => {
    expect(CORE_PEER_DEPENDENCIES).toEqual(core.peerDependencies);
  });

  test('@cfq/cdk declares the ones the generator lists for it, and @cfq/core, which init adds itself', () => {
    const { '@cfq/core': coreRange, ...others } = cdk.peerDependencies ?? {};
    expect(coreRange).toBeDefined();
    expect(CDK_PEER_DEPENDENCIES).toEqual(others);
  });
});

describe('templates', () => {
  const construct = read('files', 'construct', '__fileName__.ts__tmpl__');
  const testTemplate = read('files', 'test', '__fileName__.test.ts__tmpl__');

  /** The EJS tags of a template that are not a plain `<%= name %>` of one of the three names generateFiles is given. */
  const unexpectedTags = (text: string): string[] =>
    (text.match(/<%[\s\S]*?%>/g) ?? []).filter(
      (tag) => !/^<%= (?:className|fileName|title) %>$/.test(tag),
    );

  test('hold only the three substitutions the generator passes', () => {
    expect(unexpectedTags(construct)).toEqual([]);
    expect(unexpectedTags(testTemplate)).toEqual([]);
    expect(construct).toContain('<%= className %>');
    expect(construct).toContain('<%= fileName %>');
    expect(construct).toContain('<%= title %>');
    expect(testTemplate).toContain('<%= className %>');
    expect(testTemplate).toContain('<%= fileName %>');
  });

  test('the tag scan finds a misspelled name and every other EJS form (planted control)', () => {
    expect(unexpectedTags('<%= className %> <%= fileName %> <%= title %>')).toEqual([]);
    expect(unexpectedTags('<%= classname %> <%- fileName %> <% if (x) { %> <%= title%>')).toEqual([
      '<%= classname %>',
      '<%- fileName %>',
      '<% if (x) { %>',
      '<%= title%>',
    ]);
  });

  /** The program that docs/quickstart.md shows: the one block of TypeScript that builds the app. */
  function quickstartProgram(): string {
    const page = readFileSync(join(REPO, 'docs', 'quickstart.md'), 'utf8');
    const blocks = [...page.matchAll(/```typescript\n([\s\S]*?)\n```/g)]
      .map((found) => found[1])
      .filter((block) => block.includes('new QuickSightApp('));
    expect(blocks).toHaveLength(1);
    return blocks[0];
  }

  /** The names a program imports from @cfq/core, sorted. */
  function coreImports(program: string): string[] {
    const found = /import \{([^}]*)\} from '@cfq\/core';/.exec(program);
    if (found === null) {
      throw new Error('the program has no import from @cfq/core');
    }
    return found[1]
      .split(',')
      .map((name) => name.trim())
      .filter((name) => name !== '')
      .sort();
  }

  /** Each use of an imported name, with the members it is followed by (`DataPrepV2.builder`, `generated.LayoutElementType.VISUAL`), and of `app.<member>`. */
  function apiUses(program: string): string[] {
    const uses = new Set<string>();
    for (const name of [...coreImports(program), 'app']) {
      for (const found of program.matchAll(new RegExp(`\\b${name}(?:\\.[A-Za-z_]\\w*)*`, 'g'))) {
        uses.add(found[0]);
      }
    }
    return [...uses].sort();
  }

  test('the program template imports what docs/quickstart.md imports from @cfq/core, and calls the same API', () => {
    const quickstart = quickstartProgram();
    expect(coreImports(construct)).toEqual(coreImports(quickstart));
    expect(apiUses(construct)).toEqual(apiUses(quickstart));
    expect(apiUses(quickstart)).toContain('DataPrepV2.builder');
    expect(apiUses(quickstart)).toContain('generated.LayoutElementType.VISUAL');
    expect(apiUses(quickstart)).toContain('app.synth');
  });

  test('the readers see a change in the imports and in the calls (planted control)', () => {
    const sample = "import { A, B } from '@cfq/core';\nA.make(B.x);\napp.synth();";
    expect(coreImports(sample)).toEqual(['A', 'B']);
    expect(apiUses(sample)).toEqual(['A', 'A.make', 'B', 'B.x', 'app.synth']);
    expect(coreImports(sample.replace('B }', 'B, C }'))).not.toEqual(coreImports(sample));
    expect(apiUses(sample.replace('A.make', 'A.build'))).not.toEqual(apiUses(sample));
  });
});

describe('README.md', () => {
  const readme = read('README.md');

  test("states the Nx versions that @nx/devkit's own peer range accepts", () => {
    const devkit = JSON.parse(readFileSync(require.resolve('@nx/devkit/package.json'), 'utf8')) as {
      version: string;
      peerDependencies: Record<string, string>;
    };
    expect(devkit.version).toBe(manifest.dependencies?.['@nx/devkit']);
    expect(readme).toContain(devkit.peerDependencies.nx);
  });

  test('shows both generators and the checkout route that the plugin installs from', () => {
    expect(readme).toContain('nx g @cfq/nx-plugin:init --project=');
    expect(readme).toContain('nx g @cfq/nx-plugin:dashboard');
    expect(readme).toContain('yarn build');
    expect(readme).toContain('file:/path/to/constructs-for-quicksight/packages/nx-plugin');
    expect(readme).toContain('npm pack');
  });

  // No release attaches the tarball and the release build never packs the plugin, so a Release URL in the
  // README would be a 404. When the release workflow stages the asset, this test is replaced by one that
  // checks the workflow for it.
  test('says that no release attaches the plugin tarball yet, and does not link one', () => {
    const flat = readme.replace(/\s+/g, ' ');
    expect(flat).toContain('No release attaches `cfq-nx-plugin-<version>.tgz` yet');
    expect(readme).not.toContain('releases/download/v<version>/cfq-nx-plugin-<version>.tgz');
  });

  test('warns against nx add, which would resolve the name on the public registry', () => {
    const flat = readme.replace(/\s+/g, ' ');
    expect(flat).toContain('Do not install it with `nx add @cfq/nx-plugin`');
    expect(flat).toContain('`nx add` would resolve it on the public registry');
  });

  // The checkout route builds the two tarballs that init points at, with the commands of the install page, and
  // gives init the checkout. init reads the tarballs at the path that the install page shows for them.
  test('builds the tarballs with the commands of docs/install.md, and passes the checkout to init', () => {
    const page = readFileSync(join(REPO, 'docs', 'install.md'), 'utf8');
    const commands = [
      'yarn install',
      'yarn build',
      'yarn workspace @cfq/widgets vendor',
      'yarn workspace @cfq/core package:js',
      'yarn workspace @cfq/cdk package:js',
    ];
    for (const command of commands) {
      expect(page).toContain(command);
      expect(readme).toContain(command);
    }
    expect(page).toMatch(/packages\/core\/dist\/js\/core@\d+\.\d+\.\d+\.jsii\.tgz/);
    expect(page).toMatch(/packages\/cdk\/dist\/js\/cdk@\d+\.\d+\.\d+\.jsii\.tgz/);
    expect(readme).toContain(
      'nx g @cfq/nx-plugin:init --project=<app> --checkout=/path/to/constructs-for-quicksight',
    );
  });

  // No release attaches the plugin tarball, so the version of the plugin names no release that holds the packages
  // the plugin was built with. init refuses to guess, and the README says so instead of naming a default.
  test('says that init has no default source and refuses a run with neither version nor checkout', () => {
    const flat = readme.replace(/\s+/g, ' ');
    expect(flat).toContain(
      '`init` has no default source: a run with neither `version` nor `checkout` is refused, and the message names `checkout` as the way forward.',
    );
    expect(flat).not.toContain('defaults to the version of the plugin');
    expect(flat).not.toContain('| the plugin version |');
  });
});

describe('CHANGELOG.md', () => {
  /** The Unreleased entry of @cfq/nx-plugin in the text of a changelog, on one line, up to the next heading. */
  function entryOf(changelog: string): string {
    const unreleased = changelog.slice(changelog.indexOf('## Unreleased'));
    const section = unreleased.slice(0, unreleased.indexOf('\n## ', 1));
    const entry = section.slice(section.indexOf('### @cfq/nx-plugin'));
    const next = entry.indexOf('\n### ', 1);
    return (next === -1 ? entry : entry.slice(0, next)).replace(/\s+/g, ' ').trim();
  }

  const nxPluginEntry = (): string => entryOf(readFileSync(join(REPO, 'CHANGELOG.md'), 'utf8'));

  test('the entry for the plugin says that it is installed from a checkout, and not from a release asset', () => {
    const entry = nxPluginEntry();
    expect(entry).toContain('install it from a checkout of this repository');
    expect(entry).not.toContain('cfq-nx-plugin-<version>.tgz');
  });

  test('the entry names the checkout option, the membership placement and the warnings that init logs', () => {
    const entry = nxPluginEntry();
    const named = [
      '--checkout',
      'refuses a run with neither option',
      'pnpm-workspace.yaml',
      'below the floor',
      'could not compare',
      '--withCdk=false',
    ];
    expect(named.filter((phrase) => !entry.includes(phrase))).toEqual([]);
  });

  test('the entry reader finds the entry of the plugin and nothing of the next package (planted control)', () => {
    // The entries of two other packages, and of a release, around the entry of the plugin.
    const planted = [
      '## Unreleased',
      '',
      '### @cfq/core',
      '',
      '- An item of the core package.',
      '',
      '### @cfq/nx-plugin',
      '',
      '- The first item of the plugin,',
      '  which runs over two lines.',
      '',
      '### @cfq/widgets',
      '',
      '- An item of the next package.',
      '',
      '## 1.0.0',
      '',
      '### @cfq/nx-plugin',
      '',
      '- An item of a release.',
    ].join('\n');
    expect(entryOf(planted)).toBe(
      '### @cfq/nx-plugin - The first item of the plugin, which runs over two lines.',
    );

    // The entry of the repository starts at its own heading, and no other heading is inside it.
    const entry = nxPluginEntry();
    expect(entry.startsWith('### @cfq/nx-plugin')).toBe(true);
    expect(entry.indexOf('### ', 1)).toBe(-1);
    expect(entry).not.toContain('The prisma, typeorm and drizzle adapters');
  });
});

// Nothing publishes the name @cfq/nx-plugin, so `nx add @cfq/nx-plugin` would resolve it on the public registry and
// fetch a package that someone else owns. No text of this repository may tell the reader to run it. The one
// sentence that names the command says not to, and the scan below leaves that sentence out.
describe('nx add @cfq/nx-plugin', () => {
  const FORBIDDING = 'Do not install it with `nx add @cfq/nx-plugin`';

  /** The places where a text tells the reader to run `nx add @cfq/nx-plugin`, with or without `npx` or a version. */
  function nxAddInstructions(text: string): string[] {
    const flat = text.replace(/\s+/g, ' ').replaceAll(FORBIDDING, '');
    return flat.match(/nx add @cfq\/nx-plugin\S*/g) ?? [];
  }

  /** The Markdown files under `directory`, at any depth. */
  const markdownIn = (directory: string): string[] =>
    readdirSync(directory, { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.md'))
      .map((name) => join(directory, name));

  test('no Markdown text of the plugin, the docs or the repository root tells the reader to run it', () => {
    const files = [
      join(PACKAGE_ROOT, 'README.md'),
      join(REPO, 'README.md'),
      join(REPO, 'CHANGELOG.md'),
      join(REPO, 'RELEASE.md'),
      ...markdownIn(join(REPO, 'docs')),
    ];
    // The docs directory is read: its install page is among the files.
    expect(files).toContain(join(REPO, 'docs', 'install.md'));
    const found = files.flatMap((file) =>
      nxAddInstructions(readFileSync(file, 'utf8')).map((hit) => `${file}: ${hit}`),
    );
    expect(found).toEqual([]);
  });

  test('the scan finds an instruction, however it is written, and allows the sentence that forbids it (planted control)', () => {
    expect(nxAddInstructions('Install it with `nx add @cfq/nx-plugin`.')).toHaveLength(1);
    expect(nxAddInstructions('```bash\nnpx nx add @cfq/nx-plugin@1.0.0\n```')).toEqual([
      'nx add @cfq/nx-plugin@1.0.0',
    ]);
    expect(nxAddInstructions(`${FORBIDDING}: nothing publishes that name yet.`)).toEqual([]);
    // The forbidding sentence wrapped over two lines, and said twice, with one instruction between.
    const wrapped = 'Do not install it with `nx add\n@cfq/nx-plugin`: no.';
    expect(nxAddInstructions(`${wrapped} Run nx add @cfq/nx-plugin. ${wrapped}`)).toEqual([
      'nx add @cfq/nx-plugin.',
    ]);
    // The words nx add alone, as in the second clause of the README's sentence, are not an instruction.
    expect(nxAddInstructions('`nx add` would resolve it on the public registry')).toEqual([]);
  });
});
