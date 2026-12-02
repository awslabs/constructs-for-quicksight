// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  addProjectConfiguration,
  installPackagesTask,
  logger,
  readJson,
  updateJson,
  type Tree,
} from '@nx/devkit';
import { initGenerator } from '../src/generators/init/generator';
import { pluginVersion } from '../src/package-info';
import { snapshot, textOf, workspaceWithApp } from './helpers/workspace';

// The install runs yarn, npm or pnpm in the workspace root, which a test must never do.
jest.mock('@nx/devkit', () => ({
  ...jest.requireActual<typeof import('@nx/devkit')>('@nx/devkit'),
  installPackagesTask: jest.fn(),
}));

interface Manifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

const RELEASES = 'https://github.com/awslabs/constructs-for-quicksight/releases/download';
const install = jest.mocked(installPackagesTask);

/** Lists `workspaces` in the workspace package.json, so the projects below those globs are workspace members. */
function withWorkspaces(tree: Tree, workspaces: unknown): Tree {
  updateJson<Record<string, unknown>>(tree, 'package.json', (json) => ({ ...json, workspaces }));
  return tree;
}

describe('init generator', () => {
  let warn: jest.SpyInstance;
  let info: jest.SpyInstance;

  beforeEach(() => {
    install.mockClear();
    warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
    info = jest.spyOn(logger, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const warnings = (): string[] => warn.mock.calls.map((call) => String(call[0]));
  const infos = (): string[] => info.mock.calls.map((call) => String(call[0]));

  test('adds @cfq/core and @cfq/cdk as the URLs of the Release assets of the given version', async () => {
    const tree = workspaceWithApp();
    await initGenerator(tree, { project: 'app', version: '1.2.3' });
    expect(readJson<Manifest>(tree, 'package.json').dependencies).toEqual({
      '@cfq/core': `${RELEASES}/v1.2.3/cfq-core-1.2.3.tgz`,
      '@cfq/cdk': `${RELEASES}/v1.2.3/cfq-cdk-1.2.3.tgz`,
    });
  });

  test('spells a pre-release version the way its tag does', async () => {
    const tree = workspaceWithApp();
    await initGenerator(tree, { project: 'app', version: '1.1.0-rc.1' });
    expect(readJson<Manifest>(tree, 'package.json').dependencies?.['@cfq/core']).toBe(
      `${RELEASES}/v1.1.0-rc.1/cfq-core-1.1.0-rc.1.tgz`,
    );
  });

  // No release attaches the plugin tarball yet, so a plugin comes from a checkout, and the Release that has its
  // version holds other packages than that checkout built. The version of the plugin is not a default.
  test('refuses a run with neither version nor checkout, names checkout as the way forward, and writes nothing', async () => {
    const tree = workspaceWithApp();
    const before = snapshot(tree);
    const refused = initGenerator(tree, { project: 'app' });
    await expect(refused).rejects.toThrow('--checkout=/path/to/constructs-for-quicksight');
    await expect(refused).rejects.toThrow(
      `The version of this plugin, ${pluginVersion()}, is not a default`,
    );
    await expect(refused).rejects.toThrow('no release attaches the plugin tarball yet');
    expect(snapshot(tree)).toEqual(before);
    expect(install).not.toHaveBeenCalled();
  });

  test('withCdk false adds @cfq/core alone', async () => {
    const tree = workspaceWithApp();
    await initGenerator(tree, { project: 'app', version: '1.0.0', withCdk: false });
    expect(readJson<Manifest>(tree, 'package.json').dependencies).toEqual({
      '@cfq/core': `${RELEASES}/v1.0.0/cfq-core-1.0.0.tgz`,
    });
  });

  test("writes into the project's own package.json when the workspaces cover it, and leaves the workspace's alone", async () => {
    const tree = withWorkspaces(workspaceWithApp(), ['apps/*']);
    tree.write(
      'apps/app/package.json',
      JSON.stringify({ name: 'app', version: '0.0.1', dependencies: { zod: '^3.0.0' } }),
    );
    const workspaceBefore = textOf(tree, 'package.json');
    await initGenerator(tree, { project: 'app', version: '1.0.0' });
    const written = readJson<Manifest & { name: string; version: string }>(
      tree,
      'apps/app/package.json',
    );
    expect(written.name).toBe('app');
    expect(written.version).toBe('0.0.1');
    expect(Object.keys(written.dependencies ?? {})).toEqual(['@cfq/cdk', '@cfq/core', 'zod']);
    expect(textOf(tree, 'package.json')).toBe(workspaceBefore);
    expect(infos()).toEqual([
      'Using apps/app/package.json for the dependencies: the workspaces field of package.json covers apps/app.',
    ]);
  });

  test('keeps the other dependencies and writes the section in sorted order', async () => {
    const tree = workspaceWithApp();
    tree.write(
      'package.json',
      JSON.stringify({ name: 'w', dependencies: { zod: '^3.0.0', alpha: '1.0.0' } }),
    );
    await initGenerator(tree, { project: 'app', version: '1.0.0' });
    expect(readJson<Manifest>(tree, 'package.json').dependencies).toEqual({
      '@cfq/cdk': `${RELEASES}/v1.0.0/cfq-cdk-1.0.0.tgz`,
      '@cfq/core': `${RELEASES}/v1.0.0/cfq-core-1.0.0.tgz`,
      alpha: '1.0.0',
      zod: '^3.0.0',
    });
    expect(Object.keys(readJson<Manifest>(tree, 'package.json').dependencies ?? {})).toEqual([
      '@cfq/cdk',
      '@cfq/core',
      'alpha',
      'zod',
    ]);
  });

  test('updates a package that sits in devDependencies where it is, and moves nothing', async () => {
    const tree = workspaceWithApp();
    tree.write(
      'package.json',
      JSON.stringify({ name: 'w', devDependencies: { '@cfq/core': '1.0.0' } }),
    );
    await initGenerator(tree, { project: 'app', version: '1.0.0' });
    expect(readJson<Manifest>(tree, 'package.json')).toEqual({
      name: 'w',
      dependencies: { '@cfq/cdk': `${RELEASES}/v1.0.0/cfq-cdk-1.0.0.tgz` },
      devDependencies: { '@cfq/core': `${RELEASES}/v1.0.0/cfq-core-1.0.0.tgz` },
    });
  });

  test('refuses a project the workspace does not have, names it, and writes nothing', async () => {
    const tree = workspaceWithApp();
    const before = snapshot(tree);
    await expect(initGenerator(tree, { project: 'nope', version: '1.0.0' })).rejects.toThrow(
      'The Nx project "nope" does not exist. The workspace has: app.',
    );
    expect(snapshot(tree)).toEqual(before);
  });

  test.each(['1.0', 'latest', 'v1.0.0', '1.0.0/../x', '1.0.0?x=1', ' 1.0.0', '1.0.0 ', ''])(
    'refuses the version %j, which is not a release version, and writes nothing',
    async (version) => {
      const tree = workspaceWithApp();
      const before = snapshot(tree);
      await expect(initGenerator(tree, { project: 'app', version })).rejects.toThrow(
        'is not a release version',
      );
      expect(snapshot(tree)).toEqual(before);
    },
  );

  test('refuses a workspace that has no package.json to write to', async () => {
    const tree = workspaceWithApp();
    tree.delete('package.json');
    await expect(initGenerator(tree, { project: 'app', version: '1.0.0' })).rejects.toThrow(
      'there is no package.json to add the dependencies to',
    );
  });

  describe('a second run', () => {
    test('with the same options changes nothing and starts no install', async () => {
      const tree = workspaceWithApp();
      const first = await initGenerator(tree, { project: 'app', version: '1.0.0' });
      await first();
      expect(install).toHaveBeenCalledTimes(1);
      expect(install).toHaveBeenCalledWith(tree, true);

      const afterFirst = snapshot(tree);
      const second = await initGenerator(tree, { project: 'app', version: '1.0.0' });
      await second();
      expect(snapshot(tree)).toEqual(afterFirst);
      expect(install).toHaveBeenCalledTimes(1);
    });

    test('with another version moves both URLs to it and starts an install', async () => {
      const tree = workspaceWithApp();
      await initGenerator(tree, { project: 'app', version: '1.0.0' });
      const again = await initGenerator(tree, { project: 'app', version: '1.1.0' });
      await again();
      expect(readJson<Manifest>(tree, 'package.json').dependencies).toEqual({
        '@cfq/core': `${RELEASES}/v1.1.0/cfq-core-1.1.0.tgz`,
        '@cfq/cdk': `${RELEASES}/v1.1.0/cfq-cdk-1.1.0.tgz`,
      });
      expect(install).toHaveBeenCalledTimes(1);
    });

    test("asks for the install when only the project's own package.json changed", async () => {
      // installPackagesTask skips the install unless the workspace package.json changed or it is told to run.
      const tree = withWorkspaces(workspaceWithApp(), ['apps/*']);
      tree.write('apps/app/package.json', JSON.stringify({ name: 'app' }));
      const workspaceBefore = textOf(tree, 'package.json');
      const callback = await initGenerator(tree, { project: 'app', version: '1.0.0' });
      await callback();
      expect(textOf(tree, 'package.json')).toBe(workspaceBefore);
      expect(install).toHaveBeenCalledWith(tree, true);
    });
  });

  describe('peer dependencies', () => {
    test('warns about each peer that no package.json lists, and adds none of them', async () => {
      const tree = workspaceWithApp();
      await initGenerator(tree, { project: 'app', version: '1.0.0' });
      const messages = warnings();
      expect(messages).toHaveLength(2);
      expect(messages[0]).toContain(
        '"constructs" ^10.5.0 is a peer dependency of @cfq/core and @cfq/cdk',
      );
      expect(messages[1]).toContain('"aws-cdk-lib" ^2.278.0 is a peer dependency of @cfq/cdk');
      for (const message of messages) {
        expect(message).toContain('package.json does not list it');
        expect(message).toContain('does not add peer dependencies');
        // The ranges are the plugin's own, so each warning says where they come from.
        expect(message).toContain(
          'in the source this plugin was built from, and package.json does not list it',
        );
      }
      const manifest = readJson<Manifest>(tree, 'package.json');
      expect(Object.keys(manifest.dependencies ?? {}).sort()).toEqual(['@cfq/cdk', '@cfq/core']);
      expect(manifest.devDependencies).toEqual({});
    });

    test('names both package.json files when the project has its own, as a workspace member', async () => {
      const tree = withWorkspaces(workspaceWithApp(), ['apps/*']);
      tree.write('apps/app/package.json', JSON.stringify({ name: 'app' }));
      await initGenerator(tree, { project: 'app', version: '1.0.0' });
      expect(warnings()[0]).toContain('apps/app/package.json and package.json do not list it');
    });

    test('with withCdk false expects constructs only', async () => {
      const tree = workspaceWithApp();
      await initGenerator(tree, { project: 'app', version: '1.0.0', withCdk: false });
      const messages = warnings();
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain(
        '"constructs" ^10.5.0 is a peer dependency of @cfq/core in the source this plugin was built from,',
      );
    });

    test('stays quiet when the workspace package.json lists the peers, in any section', async () => {
      const listed = {
        name: 'w',
        dependencies: { constructs: '^10.5.0' },
        devDependencies: { 'aws-cdk-lib': '^2.278.0' },
      };
      const quiet = workspaceWithApp();
      quiet.write('package.json', JSON.stringify(listed));
      await initGenerator(quiet, { project: 'app', version: '1.0.0' });
      expect(warnings()).toEqual([]);

      // Control: the same workspace without aws-cdk-lib. The warning path fires, so the quiet above comes from the listing.
      warn.mockClear();
      const missing = workspaceWithApp();
      missing.write('package.json', JSON.stringify({ ...listed, devDependencies: {} }));
      await initGenerator(missing, { project: 'app', version: '1.0.0' });
      expect(warnings()).toHaveLength(1);
      expect(warnings()[0]).toContain('"aws-cdk-lib" ^2.278.0 is a peer dependency of @cfq/cdk');
    });

    test("counts the workspace package.json when the project's own one lacks the peers", async () => {
      const own = JSON.stringify({ name: 'app' });
      const counted = workspaceWithApp();
      counted.write(
        'package.json',
        JSON.stringify({
          name: 'w',
          workspaces: ['apps/*'],
          dependencies: { constructs: '^10.5.0', 'aws-cdk-lib': '^2.278.0' },
        }),
      );
      counted.write('apps/app/package.json', own);
      await initGenerator(counted, { project: 'app', version: '1.0.0' });
      expect(warnings()).toEqual([]);

      // Control: a workspace package.json that lists neither peer. Both package.json files are named in the warnings.
      warn.mockClear();
      const bare = withWorkspaces(workspaceWithApp(), ['apps/*']);
      bare.write('apps/app/package.json', own);
      await initGenerator(bare, { project: 'app', version: '1.0.0' });
      expect(warnings()).toHaveLength(2);
      expect(warnings()[0]).toContain('apps/app/package.json and package.json do not list it');
    });

    test("stays quiet for a peer that the project's own package.json lists", async () => {
      const own = {
        name: 'app',
        peerDependencies: { constructs: '^10.5.0' },
        optionalDependencies: { 'aws-cdk-lib': '^2.278.0' },
      };
      const quiet = withWorkspaces(workspaceWithApp(), ['apps/*']);
      quiet.write('apps/app/package.json', JSON.stringify(own));
      await initGenerator(quiet, { project: 'app', version: '1.0.0' });
      expect(warnings()).toEqual([]);

      // Control: the same project without its optionalDependencies entry is warned about aws-cdk-lib alone.
      warn.mockClear();
      const missing = withWorkspaces(workspaceWithApp(), ['apps/*']);
      const withoutOptional = { name: 'app', peerDependencies: own.peerDependencies };
      missing.write('apps/app/package.json', JSON.stringify(withoutOptional));
      await initGenerator(missing, { project: 'app', version: '1.0.0' });
      expect(warnings()).toHaveLength(1);
      expect(warnings()[0]).toContain('"aws-cdk-lib" ^2.278.0 is a peer dependency of @cfq/cdk');
    });
  });

  describe('a peer dependency that a package.json lists below its range', () => {
    const OLD = { constructs: '^10.0.0', 'aws-cdk-lib': '^2.156.0' };
    const RAISE =
      'which allows versions below that floor. Raise the entry with your package manager; this generator does not change peer dependencies.';
    const UNREAD =
      'This generator cannot compare that spec with ^2.278.0, so it cannot tell whether the entry meets that floor.';

    const FROM = 'in the source this plugin was built from';

    const constructsBelow = (entry: string): string =>
      `"constructs" ^10.5.0 is a peer dependency of @cfq/core and @cfq/cdk ${FROM}, and ${entry}, ${RAISE}`;
    const cdkLibBelow = (entry: string): string =>
      `"aws-cdk-lib" ^2.278.0 is a peer dependency of @cfq/cdk ${FROM}, and ${entry}, ${RAISE}`;
    const cdkLibUnread = (entry: string): string =>
      `"aws-cdk-lib" ^2.278.0 is a peer dependency of @cfq/cdk ${FROM}, and ${entry}. ${UNREAD}`;

    /** A workspace whose package.json is `root`. */
    function workspaceOf(root: object): Tree {
      const tree = workspaceWithApp();
      tree.write('package.json', JSON.stringify(root));
      return tree;
    }

    /** A workspace whose package.json lists constructs at its range and aws-cdk-lib as `spec`. */
    function workspaceListing(spec: string): Tree {
      return workspaceOf({
        name: 'w',
        dependencies: { constructs: '^10.5.0', 'aws-cdk-lib': spec },
      });
    }

    test('warns about a peer listed in devDependencies below its range, and names the spec', async () => {
      const tree = workspaceOf({
        name: 'w',
        dependencies: { constructs: '^10.5.0' },
        devDependencies: { 'aws-cdk-lib': '^2.170.0' },
      });
      await initGenerator(tree, { project: 'app', version: '1.0.0' });
      expect(warnings()).toEqual([
        cdkLibBelow('package.json lists it as ^2.170.0 in devDependencies'),
      ]);
    });

    test("warns about the peers that the workspace package.json lists below their ranges when the project's own one lacks them", async () => {
      const tree = workspaceOf({ name: 'w', workspaces: ['apps/*'], dependencies: OLD });
      tree.write('apps/app/package.json', JSON.stringify({ name: 'app' }));
      await initGenerator(tree, { project: 'app', version: '1.0.0' });
      expect(warnings()).toEqual([
        constructsBelow('package.json lists it as ^10.0.0 in dependencies'),
        cdkLibBelow('package.json lists it as ^2.156.0 in dependencies'),
      ]);
    });

    test("warns about the peers that the project's own package.json lists below their ranges", async () => {
      const own = {
        name: 'app',
        peerDependencies: { constructs: '^10.0.0' },
        optionalDependencies: { 'aws-cdk-lib': '^2.156.0' },
      };
      const tree = withWorkspaces(workspaceWithApp(), ['apps/*']);
      tree.write('apps/app/package.json', JSON.stringify(own));
      await initGenerator(tree, { project: 'app', version: '1.0.0' });
      const file = 'apps/app/package.json';
      expect(warnings()).toEqual([
        constructsBelow(`${file} lists it as ^10.0.0 in peerDependencies`),
        cdkLibBelow(`${file} lists it as ^2.156.0 in optionalDependencies`),
      ]);
    });

    test('warns beside the warning for a kept @cfq entry, in the same run', async () => {
      const tree = workspaceOf({ name: 'w', workspaces: ['apps/*'], devDependencies: OLD });
      const own = { name: 'app', peerDependencies: { '@cfq/core': '^0.9.0' } };
      tree.write('apps/app/package.json', JSON.stringify(own));
      await initGenerator(tree, { project: 'app', version: '1.0.0' });
      const messages = warnings();
      expect(messages).toHaveLength(3);
      expect(messages[0]).toContain('"@cfq/core" is listed in peerDependencies of');
      expect(messages.slice(1)).toEqual([
        constructsBelow('package.json lists it as ^10.0.0 in devDependencies'),
        cdkLibBelow('package.json lists it as ^2.156.0 in devDependencies'),
      ]);
    });

    test.each([
      '2.278.0',
      '^2.278.0',
      '~2.278.0',
      '>=2.278.0',
      '>= 2.278.0',
      '=2.278.0',
      'v2.278.0',
      '2.278.0+build.5',
      '^2.279.0',
      '2.300.1',
    ])('stays quiet when aws-cdk-lib is listed as %s, which meets the range', async (spec) => {
      await initGenerator(workspaceListing(spec), { project: 'app', version: '1.0.0' });
      expect(warnings()).toEqual([]);
    });

    test.each([
      '2.277.9',
      '^2.170.0',
      '~2.277.0',
      '>=2.0.0',
      '^2',
      '2',
      '1.999.0',
      '2.278.0-rc.1',
      '^2.278.0-rc.1',
    ])('warns when aws-cdk-lib is listed as %s, which is below the range', async (spec) => {
      await initGenerator(workspaceListing(spec), { project: 'app', version: '1.0.0' });
      expect(warnings()).toEqual([cdkLibBelow(`package.json lists it as ${spec} in dependencies`)]);
    });

    test.each([
      'latest',
      '*',
      '2.x',
      'workspace:*',
      'https://example.com/aws-cdk-lib-2.278.0.tgz',
      '>=2.278.0 <3.0.0',
      '^2.278.0 || ^3.0.0',
      'npm:aws-cdk-lib@2.278.0',
      '',
    ])('says it could not compare the spec %j, and does not stay silent', async (spec) => {
      await initGenerator(workspaceListing(spec), { project: 'app', version: '1.0.0' });
      expect(warnings()).toEqual([
        cdkLibUnread(`package.json lists it as ${spec} in dependencies`),
      ]);
    });

    test.each([true, 2278, null, ['^2.278.0'], { version: '^2.278.0' }])(
      'says it could not compare the value %j, which is not a string, and does not throw',
      async (value) => {
        const tree = workspaceOf({
          name: 'w',
          dependencies: { constructs: '^10.5.0', 'aws-cdk-lib': value },
        });
        await initGenerator(tree, { project: 'app', version: '1.0.0' });
        expect(warnings()).toEqual([
          cdkLibUnread(`package.json lists it as ${JSON.stringify(value)} in dependencies`),
        ]);
      },
    );

    // npm installs the devDependencies spec of a project and not its dependencies spec, and the other package
    // managers differ, so an entry below the floor draws a warning whichever section it is in and whatever the
    // other entries of the file say.
    test('warns about a devDependencies entry below the range although the dependencies entry meets it', async () => {
      const tree = workspaceOf({
        name: 'w',
        dependencies: { constructs: '^10.5.0', 'aws-cdk-lib': '^2.278.0' },
        devDependencies: { 'aws-cdk-lib': '2.170.0' },
      });
      await initGenerator(tree, { project: 'app', version: '1.0.0' });
      expect(warnings()).toEqual([
        cdkLibBelow('package.json lists it as 2.170.0 in devDependencies'),
      ]);
    });

    test('warns about a dependencies entry below the range although the devDependencies entry meets it', async () => {
      const tree = workspaceOf({
        name: 'w',
        dependencies: { constructs: '^10.5.0', 'aws-cdk-lib': '2.170.0' },
        devDependencies: { 'aws-cdk-lib': '^2.278.0' },
      });
      await initGenerator(tree, { project: 'app', version: '1.0.0' });
      expect(warnings()).toEqual([cdkLibBelow('package.json lists it as 2.170.0 in dependencies')]);
    });

    test('stays quiet about an entry that it cannot read when another entry of the file meets the range', async () => {
      const tree = workspaceOf({
        name: 'w',
        dependencies: { constructs: '^10.5.0', 'aws-cdk-lib': '^2.278.0' },
        peerDependencies: { 'aws-cdk-lib': 'workspace:*' },
      });
      await initGenerator(tree, { project: 'app', version: '1.0.0' });
      expect(warnings()).toEqual([]);
    });

    test('stays quiet when every entry of the file meets the range, in every section that lists it', async () => {
      const tree = workspaceOf({
        name: 'w',
        dependencies: { constructs: '^10.5.0', 'aws-cdk-lib': '^2.278.0' },
        devDependencies: { 'aws-cdk-lib': '2.279.0' },
        peerDependencies: { 'aws-cdk-lib': '>=2.278.0' },
      });
      await initGenerator(tree, { project: 'app', version: '1.0.0' });
      expect(warnings()).toEqual([]);
    });

    test('checks the floor only: a spec above the range, such as ^3.0.0 against ^2.278.0, draws no warning', async () => {
      await initGenerator(workspaceListing('^3.0.0'), { project: 'app', version: '1.0.0' });
      expect(warnings()).toEqual([]);
    });

    /** A workspace whose package.json is `root`, with `app` as a member whose package.json is `own`. */
    function memberOf(root: object, own: object): Tree {
      const tree = workspaceOf({ workspaces: ['apps/*'], ...root });
      tree.write('apps/app/package.json', JSON.stringify(own));
      return tree;
    }

    test("judges the project's own package.json when it lists the peer, and not the workspace one that it replaces", async () => {
      const tree = memberOf(
        { name: 'w', dependencies: { constructs: '^10.5.0', 'aws-cdk-lib': '^2.278.0' } },
        { name: 'app', dependencies: { 'aws-cdk-lib': '2.170.0' } },
      );
      await initGenerator(tree, { project: 'app', version: '1.0.0' });
      expect(warnings()).toEqual([
        cdkLibBelow('apps/app/package.json lists it as 2.170.0 in dependencies'),
      ]);
    });

    test("stays quiet when the project's own entry meets the range and the workspace entry that it replaces does not", async () => {
      const tree = memberOf(
        { name: 'w', dependencies: { constructs: '^10.5.0', 'aws-cdk-lib': '2.170.0' } },
        { name: 'app', dependencies: { 'aws-cdk-lib': '^2.278.0' } },
      );
      await initGenerator(tree, { project: 'app', version: '1.0.0' });
      expect(warnings()).toEqual([]);
    });

    test("judges the workspace package.json for each peer that the project's own one does not list", async () => {
      const tree = memberOf(
        { name: 'w', dependencies: { constructs: '^10.0.0' } },
        { name: 'app', dependencies: { 'aws-cdk-lib': '^2.278.0' } },
      );
      await initGenerator(tree, { project: 'app', version: '1.0.0' });
      expect(warnings()).toEqual([
        constructsBelow('package.json lists it as ^10.0.0 in dependencies'),
      ]);
    });

    test('warns once for each entry when none meets the range', async () => {
      const tree = workspaceOf({
        name: 'w',
        dependencies: { constructs: '^10.5.0', 'aws-cdk-lib': '2.170.0' },
        devDependencies: { 'aws-cdk-lib': 'workspace:*' },
      });
      await initGenerator(tree, { project: 'app', version: '1.0.0' });
      expect(warnings()).toEqual([
        cdkLibBelow('package.json lists it as 2.170.0 in dependencies'),
        cdkLibUnread('package.json lists it as workspace:* in devDependencies'),
      ]);
    });

    test('checks constructs against its range as well, and nothing else when withCdk is false', async () => {
      const tree = workspaceOf({ name: 'w', dependencies: { constructs: '^10.4.9' } });
      await initGenerator(tree, { project: 'app', version: '1.0.0', withCdk: false });
      expect(warnings()).toEqual([
        `"constructs" ^10.5.0 is a peer dependency of @cfq/core ${FROM}, and package.json lists it as ^10.4.9 in dependencies, ${RAISE}`,
      ]);
    });
  });

  describe('an existing @cfq entry', () => {
    const CORE = `${RELEASES}/v1.0.0/cfq-core-1.0.0.tgz`;
    const CDK = `${RELEASES}/v1.0.0/cfq-cdk-1.0.0.tgz`;
    const PEERS = { constructs: '^10.5.0', 'aws-cdk-lib': '^2.278.0' };
    type Sections = Record<string, Record<string, string>>;

    /**
     * A workspace whose project is a member with a package.json that holds `sections`, and whose workspace
     * package.json lists the peers, so that the only warnings of a run are the ones about the @cfq entries.
     */
    function workspaceWith(sections: Sections) {
      const tree = workspaceWithApp();
      tree.write(
        'package.json',
        JSON.stringify({ name: 'w', workspaces: ['apps/*'], devDependencies: PEERS }),
      );
      tree.write('apps/app/package.json', JSON.stringify({ name: 'app', ...sections }));
      return tree;
    }

    /** Runs init for the project and its install callback, and returns the project's package.json after it. */
    const run = async (sections: Sections): Promise<Manifest> => {
      const tree = workspaceWith(sections);
      const callback = await initGenerator(tree, { project: 'app', version: '1.0.0' });
      await callback();
      return readJson<Manifest>(tree, 'apps/app/package.json');
    };

    test('in dependencies is set to the URL where it is', async () => {
      const written = await run({ dependencies: { '@cfq/core': '^0.9.0', zod: '^3.0.0' } });
      expect(written.dependencies).toEqual({ '@cfq/cdk': CDK, '@cfq/core': CORE, zod: '^3.0.0' });
      expect(warnings()).toEqual([]);
      expect(install).toHaveBeenCalledTimes(1);
    });

    test('in devDependencies is set to the URL where it is, with no second entry', async () => {
      const written = await run({ devDependencies: { '@cfq/core': '^0.9.0' } });
      expect(written.devDependencies).toEqual({ '@cfq/core': CORE });
      expect(written.dependencies).toEqual({ '@cfq/cdk': CDK });
      expect(warnings()).toEqual([]);
    });

    test('in peerDependencies is left as it is, with no second entry and one warning', async () => {
      const written = await run({ peerDependencies: { '@cfq/core': '^0.9.0' } });
      expect(written.peerDependencies).toEqual({ '@cfq/core': '^0.9.0' });
      expect(written.dependencies).toEqual({ '@cfq/cdk': CDK });
      const messages = warnings();
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain(
        '"@cfq/core" is listed in peerDependencies of apps/app/package.json',
      );
      expect(messages[0]).toContain('adds no second entry under dependencies');
      expect(messages[0]).toContain(CORE);
    });

    test('in optionalDependencies is left as it is, with no second entry and one warning', async () => {
      const written = await run({ optionalDependencies: { '@cfq/core': '^0.9.0' } });
      expect(written.optionalDependencies).toEqual({ '@cfq/core': '^0.9.0' });
      expect(written.dependencies).toEqual({ '@cfq/cdk': CDK });
      const messages = warnings();
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain(
        '"@cfq/core" is listed in optionalDependencies of apps/app/package.json',
      );
    });

    test('in the workspace package.json, which receives the entries when the project has none', async () => {
      const tree = workspaceWithApp();
      const root = {
        name: 'w',
        devDependencies: PEERS,
        peerDependencies: { '@cfq/core': '^0.9.0' },
      };
      tree.write('package.json', JSON.stringify(root));
      const callback = await initGenerator(tree, { project: 'app', version: '1.0.0' });
      await callback();
      const written = readJson<Manifest>(tree, 'package.json');
      expect(written.peerDependencies).toEqual({ '@cfq/core': '^0.9.0' });
      expect(written.dependencies).toEqual({ '@cfq/cdk': CDK });
      const messages = warnings();
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain('"@cfq/core" is listed in peerDependencies of package.json,');
    });

    test('in peerDependencies and optionalDependencies both is left as it is, with one warning that names both', async () => {
      const written = await run({
        peerDependencies: { '@cfq/core': '^0.9.0' },
        optionalDependencies: { '@cfq/core': '^0.8.0' },
      });
      expect(written.peerDependencies).toEqual({ '@cfq/core': '^0.9.0' });
      expect(written.optionalDependencies).toEqual({ '@cfq/core': '^0.8.0' });
      expect(written.dependencies).toEqual({ '@cfq/cdk': CDK });
      expect(warnings()).toHaveLength(1);
      expect(warnings()[0]).toContain('is listed in peerDependencies and optionalDependencies of');
    });

    test('in dependencies and peerDependencies is set in dependencies, and the peer entry is left as it is', async () => {
      const written = await run({
        dependencies: { '@cfq/core': '^0.9.0' },
        peerDependencies: { '@cfq/core': '^0.9.0' },
      });
      expect(written.dependencies).toEqual({ '@cfq/cdk': CDK, '@cfq/core': CORE });
      expect(written.peerDependencies).toEqual({ '@cfq/core': '^0.9.0' });
      expect(warnings()).toEqual([]);
    });

    test('in devDependencies and peerDependencies is set in devDependencies, and the peer entry is left as it is', async () => {
      const written = await run({
        devDependencies: { '@cfq/core': '^0.9.0' },
        peerDependencies: { '@cfq/core': '^0.9.0' },
      });
      expect(written.devDependencies).toEqual({ '@cfq/core': CORE });
      expect(written.peerDependencies).toEqual({ '@cfq/core': '^0.9.0' });
      expect(written.dependencies).toEqual({ '@cfq/cdk': CDK });
      expect(warnings()).toEqual([]);
    });

    test('of both packages, in peerDependencies and optionalDependencies, changes nothing and warns once for each', async () => {
      const tree = workspaceWith({
        peerDependencies: { '@cfq/core': '^0.9.0' },
        optionalDependencies: { '@cfq/cdk': '^0.9.0' },
      });
      const before = snapshot(tree);
      const callback = await initGenerator(tree, { project: 'app', version: '1.0.0' });
      await callback();
      expect(snapshot(tree)).toEqual(before);
      expect(install).not.toHaveBeenCalled();
      const messages = warnings();
      expect(messages).toHaveLength(2);
      expect(messages[0]).toContain('"@cfq/core" is listed in peerDependencies of');
      expect(messages[1]).toContain('"@cfq/cdk" is listed in optionalDependencies of');
    });

    test('is warned about again, once, by a second run that changes nothing', async () => {
      const tree = workspaceWith({ peerDependencies: { '@cfq/core': '^0.9.0' } });
      const first = await initGenerator(tree, { project: 'app', version: '1.0.0' });
      await first();
      warn.mockClear();
      const afterFirst = snapshot(tree);
      const second = await initGenerator(tree, { project: 'app', version: '1.0.0' });
      await second();
      expect(snapshot(tree)).toEqual(afterFirst);
      expect(warnings()).toHaveLength(1);
    });
  });

  test('serves any project of the workspace, and returns a callback', async () => {
    const tree = withWorkspaces(workspaceWithApp(), ['libs/*']);
    addProjectConfiguration(tree, 'lib', { root: 'libs/lib', projectType: 'library' });
    tree.write('libs/lib/package.json', JSON.stringify({ name: 'lib' }));
    const callback = await initGenerator(tree, { project: 'lib', version: '1.0.0' });
    expect(typeof callback).toBe('function');
    expect(
      Object.keys(readJson<Manifest>(tree, 'libs/lib/package.json').dependencies ?? {}),
    ).toEqual(['@cfq/cdk', '@cfq/core']);
  });

  describe('the package.json that receives the dependencies', () => {
    const BOTH = ['@cfq/cdk', '@cfq/core'];
    const LIBRARY = JSON.stringify({ name: 'lib', version: '0.0.1' });
    const PNPM_BLOCK = ['packages:', "  - 'apps/*'", '  - "libs/*"', ''].join('\n');
    const PNPM_UNINDENTED = [
      '# The members',
      'packages:',
      '- apps/*   # applications',
      "- 'libs/*'",
      'catalog:',
      '  react: ^19.0.0',
      '',
    ].join('\n');
    const PNPM_OTHER = ['packages:', "  - 'packages/*'", "  - 'tools/*'", ''].join('\n');
    const FIELD = 'the workspaces field of package.json';
    const LIST = 'the packages list of pnpm-workspace.yaml';
    const NOT_COVERED =
      'Using package.json for the dependencies: no workspace entry covers libs/lib, so an install at the workspace root would not read libs/lib/package.json, which stays as it is.';

    /** The lockfiles of npm, yarn and bun, whose package managers read the workspaces field and not pnpm-workspace.yaml. */
    const FIELD_LOCKFILES = ['package-lock.json', 'yarn.lock', 'bun.lock', 'bun.lockb'];

    /** What tells the generator that the workspace is a pnpm one: a lockfile of pnpm, or a pnpm-workspace.yaml alone. */
    const PNPM_SIGNALS: [string, string | undefined][] = [
      ['pnpm-lock.yaml', 'pnpm-lock.yaml'],
      ['pnpm-lock.yml', 'pnpm-lock.yml'],
      ['no lockfile, only a pnpm-workspace.yaml', undefined],
    ];

    /**
     * How the workspace tells its package manager which directories are members: package.json and
     * pnpm-workspace.yaml. The package manager that nx.json pins, or without a pin the lockfile that the workspace
     * holds, says which of the two its package manager reads.
     */
    interface Members {
      workspaces?: unknown;
      pnpm?: string;
      lockfile?: string;
      /** The package manager that `cli.packageManager` of nx.json names. */
      pin?: string;
    }

    /** A workspace with the library `lib`, which has a package.json of its own, at `root`. */
    function workspaceWithLibrary(root = 'libs/lib'): Tree {
      const tree = workspaceWithApp();
      addProjectConfiguration(tree, 'lib', { root, projectType: 'library' });
      tree.write(`${root}/package.json`, LIBRARY);
      return tree;
    }

    /** The tree with `members` written into package.json, pnpm-workspace.yaml and nx.json, and the lockfile beside them. */
    function listMembers(tree: Tree, { workspaces, pnpm, lockfile, pin }: Members): Tree {
      if (workspaces !== undefined) {
        withWorkspaces(tree, workspaces);
      }
      if (pnpm !== undefined) {
        tree.write('pnpm-workspace.yaml', pnpm);
      }
      if (lockfile !== undefined) {
        tree.write(lockfile, '# a lockfile\n');
      }
      if (pin !== undefined) {
        updateJson<Record<string, unknown>>(tree, 'nx.json', (json) => ({
          ...json,
          cli: { packageManager: pin },
        }));
      }
      return tree;
    }

    /** The names that the package.json at `path` lists under dependencies. */
    const dependenciesOf = (tree: Tree, path: string): string[] =>
      Object.keys(readJson<Manifest>(tree, path).dependencies ?? {});

    const IN_PACKAGE_JSON: [string, Members][] = [
      ['a workspaces list', { workspaces: ['libs/*'] }],
      ['a workspaces object', { workspaces: { packages: ['libs/*'] } }],
      ['a directory of its own', { workspaces: ['libs/lib'] }],
      ['a glob of any depth', { workspaces: ['libs/**'] }],
      ['a list with a negation of another directory', { workspaces: ['libs/*', '!libs/other'] }],
    ];

    const IN_PNPM_YAML: [string, Members][] = [
      ['a block list', { pnpm: PNPM_BLOCK }],
      ['a block list that is not indented', { pnpm: PNPM_UNINDENTED }],
      ['a list in brackets', { pnpm: "packages: ['apps/*', libs/*]\n" }],
    ];

    const NOT_COVERING: [string, Members][] = [
      ['no workspaces', {}],
      ['a workspaces list of other directories', { workspaces: ['packages/*'] }],
      ['a workspaces object of other directories', { workspaces: { packages: ['packages/*'] } }],
      ['the directory above it', { workspaces: ['libs'] }],
      ['a list with a negation of it', { workspaces: ['libs/*', '!libs/lib'] }],
      ['a workspaces field that is not a list', { workspaces: 'libs/*' }],
      ['a pnpm-workspace.yaml of other directories', { pnpm: PNPM_OTHER }],
      ['a pnpm-workspace.yaml with no packages', { pnpm: 'catalog:\n  react: ^19.0.0\n' }],
    ];

    test.each(NOT_COVERING)(
      "writes the workspace package.json, and not the library's, with %s",
      async (_label, members) => {
        const tree = listMembers(workspaceWithLibrary(), members);
        const callback = await initGenerator(tree, { project: 'lib', version: '1.0.0' });
        await callback();
        expect(textOf(tree, 'libs/lib/package.json')).toBe(LIBRARY);
        expect(readJson<Manifest>(tree, 'package.json').dependencies).toEqual({
          '@cfq/cdk': `${RELEASES}/v1.0.0/cfq-cdk-1.0.0.tgz`,
          '@cfq/core': `${RELEASES}/v1.0.0/cfq-core-1.0.0.tgz`,
        });
        expect(install).toHaveBeenCalledWith(tree, true);
        expect(infos()).toEqual([
          'Using package.json for the dependencies: no workspace entry covers libs/lib, so an install at the workspace root would not read libs/lib/package.json, which stays as it is.',
        ]);
      },
    );

    /** Runs init for the library of a workspace that lists `members`, and checks that its own package.json took the entries. */
    async function expectOwnManifest(members: Members, source: string): Promise<void> {
      const tree = listMembers(workspaceWithLibrary(), members);
      const workspaceBefore = textOf(tree, 'package.json');
      const callback = await initGenerator(tree, { project: 'lib', version: '1.0.0' });
      await callback();
      expect(dependenciesOf(tree, 'libs/lib/package.json')).toEqual(BOTH);
      expect(textOf(tree, 'package.json')).toBe(workspaceBefore);
      expect(install).toHaveBeenCalledWith(tree, true);
      expect(infos()).toEqual([
        `Using libs/lib/package.json for the dependencies: ${source} covers libs/lib.`,
      ]);
    }

    test.each(IN_PACKAGE_JSON)(
      "writes the library's own package.json when package.json has %s that covers it",
      (_label, members) => expectOwnManifest(members, FIELD),
    );

    test.each(IN_PNPM_YAML)(
      "writes the library's own package.json when pnpm-workspace.yaml has %s that covers it",
      (_label, members) => expectOwnManifest(members, LIST),
    );

    test('a glob of one level does not cover a library two levels down, and a glob of any depth does', async () => {
      const level = listMembers(workspaceWithLibrary('libs/team/lib'), { workspaces: ['libs/*'] });
      await initGenerator(level, { project: 'lib', version: '1.0.0' });
      expect(textOf(level, 'libs/team/lib/package.json')).toBe(LIBRARY);
      expect(dependenciesOf(level, 'package.json')).toEqual(BOTH);

      const depth = listMembers(workspaceWithLibrary('libs/team/lib'), { workspaces: ['libs/**'] });
      await initGenerator(depth, { project: 'lib', version: '1.0.0' });
      expect(dependenciesOf(depth, 'libs/team/lib/package.json')).toEqual(BOTH);
      expect(dependenciesOf(depth, 'package.json')).toEqual([]);
    });

    test('a pnpm-workspace.yaml covers the library even when package.json lists other directories', async () => {
      const members = { workspaces: ['packages/*'], pnpm: PNPM_BLOCK };
      const tree = listMembers(workspaceWithLibrary(), members);
      await initGenerator(tree, { project: 'lib', version: '1.0.0' });
      expect(dependenciesOf(tree, 'libs/lib/package.json')).toEqual(BOTH);
      expect(infos()).toEqual([
        `Using libs/lib/package.json for the dependencies: ${LIST} covers libs/lib.`,
      ]);
    });

    test.each(FIELD_LOCKFILES)(
      'with %s, a pnpm-workspace.yaml left in the workspace covers nothing, because only pnpm reads it',
      async (lockfile) => {
        const members = { workspaces: ['packages/*'], pnpm: PNPM_BLOCK, lockfile };
        const tree = listMembers(workspaceWithLibrary(), members);
        await initGenerator(tree, { project: 'lib', version: '1.0.0' });
        expect(textOf(tree, 'libs/lib/package.json')).toBe(LIBRARY);
        expect(dependenciesOf(tree, 'package.json')).toEqual(BOTH);
        expect(infos()).toEqual([NOT_COVERED]);
      },
    );

    test.each(FIELD_LOCKFILES)(
      "with %s, writes the library's own package.json when the workspaces field covers it, whatever a left pnpm-workspace.yaml lists",
      (lockfile) =>
        expectOwnManifest({ workspaces: ['libs/*'], pnpm: PNPM_OTHER, lockfile }, FIELD),
    );

    test.each(PNPM_SIGNALS)(
      'with %s, a workspaces field left in package.json covers nothing, because pnpm does not read it',
      async (_label, lockfile) => {
        const members = { workspaces: ['libs/*'], pnpm: PNPM_OTHER, lockfile };
        const tree = listMembers(workspaceWithLibrary(), members);
        await initGenerator(tree, { project: 'lib', version: '1.0.0' });
        expect(textOf(tree, 'libs/lib/package.json')).toBe(LIBRARY);
        expect(dependenciesOf(tree, 'package.json')).toEqual(BOTH);
        expect(infos()).toEqual([NOT_COVERED]);
      },
    );

    test.each(PNPM_SIGNALS)(
      "with %s, writes the library's own package.json when pnpm-workspace.yaml covers it, whatever a left workspaces field lists",
      (_label, lockfile) =>
        expectOwnManifest({ workspaces: ['packages/*'], pnpm: PNPM_BLOCK, lockfile }, LIST),
    );

    test('lets a yarn.lock outrank a pnpm-lock.yaml, so the workspaces field decides', async () => {
      const members = { workspaces: ['packages/*'], pnpm: PNPM_BLOCK, lockfile: 'pnpm-lock.yaml' };
      const tree = listMembers(workspaceWithLibrary(), members);
      tree.write('yarn.lock', '# a lockfile\n');
      await initGenerator(tree, { project: 'lib', version: '1.0.0' });
      expect(textOf(tree, 'libs/lib/package.json')).toBe(LIBRARY);
      expect(infos()).toEqual([NOT_COVERED]);
    });

    test('lets a pnpm-lock.yaml outrank a package-lock.json, so pnpm-workspace.yaml decides', async () => {
      const members = { workspaces: ['packages/*'], pnpm: PNPM_BLOCK, lockfile: 'pnpm-lock.yaml' };
      const tree = listMembers(workspaceWithLibrary(), members);
      tree.write('package-lock.json', '{}');
      await initGenerator(tree, { project: 'lib', version: '1.0.0' });
      expect(dependenciesOf(tree, 'libs/lib/package.json')).toEqual(BOTH);
      expect(infos()).toEqual([
        `Using libs/lib/package.json for the dependencies: ${LIST} covers libs/lib.`,
      ]);
    });

    /**
     * What nx.json pins in `cli.packageManager` decides whatever lockfile the workspace holds, because Nx runs the
     * install of the pinned package manager. The place that package manager does not read covers nothing.
     */
    const PINNED_NOT_COVERING: [string, Members][] = [
      [
        'a pin of pnpm over a yarn.lock',
        { workspaces: ['libs/*'], pnpm: PNPM_OTHER, lockfile: 'yarn.lock', pin: 'pnpm' },
      ],
      [
        'a pin of pnpm over a package-lock.json',
        { workspaces: ['libs/*'], pnpm: PNPM_OTHER, lockfile: 'package-lock.json', pin: 'pnpm' },
      ],
      ['a pin of pnpm and no pnpm-workspace.yaml', { workspaces: ['libs/*'], pin: 'pnpm' }],
      [
        'a pin of npm over a pnpm-lock.yaml',
        { workspaces: ['packages/*'], pnpm: PNPM_BLOCK, lockfile: 'pnpm-lock.yaml', pin: 'npm' },
      ],
      [
        'a pin of yarn over a pnpm-workspace.yaml and no lockfile',
        { workspaces: ['packages/*'], pnpm: PNPM_BLOCK, pin: 'yarn' },
      ],
      [
        'a pin of bun over a pnpm-lock.yaml',
        { workspaces: ['packages/*'], pnpm: PNPM_BLOCK, lockfile: 'pnpm-lock.yaml', pin: 'bun' },
      ],
    ];

    test.each(PINNED_NOT_COVERING)(
      'with %s, the place that the pinned package manager does not read covers nothing',
      async (_label, members) => {
        const tree = listMembers(workspaceWithLibrary(), members);
        await initGenerator(tree, { project: 'lib', version: '1.0.0' });
        expect(textOf(tree, 'libs/lib/package.json')).toBe(LIBRARY);
        expect(dependenciesOf(tree, 'package.json')).toEqual(BOTH);
        expect(infos()).toEqual([NOT_COVERED]);
      },
    );

    const PINNED_COVERING: [string, Members, string][] = [
      [
        'a pin of pnpm over a yarn.lock',
        { workspaces: ['packages/*'], pnpm: PNPM_BLOCK, lockfile: 'yarn.lock', pin: 'pnpm' },
        LIST,
      ],
      [
        'a pin of yarn over a pnpm-lock.yaml',
        { workspaces: ['libs/*'], pnpm: PNPM_OTHER, lockfile: 'pnpm-lock.yaml', pin: 'yarn' },
        FIELD,
      ],
      [
        'a pin of npm over a pnpm-workspace.yaml and no lockfile',
        { workspaces: ['libs/*'], pnpm: PNPM_OTHER, pin: 'npm' },
        FIELD,
      ],
      // Controls: a pin that names the package manager of the lockfile changes nothing.
      [
        'a pin of pnpm over a pnpm-lock.yaml (control)',
        { workspaces: ['packages/*'], pnpm: PNPM_BLOCK, lockfile: 'pnpm-lock.yaml', pin: 'pnpm' },
        LIST,
      ],
      [
        'a pin of yarn over a yarn.lock (control)',
        { workspaces: ['libs/*'], pnpm: PNPM_OTHER, lockfile: 'yarn.lock', pin: 'yarn' },
        FIELD,
      ],
    ];

    test.each(PINNED_COVERING)(
      "with %s, writes the library's own package.json when the place that the pinned package manager reads covers it",
      (_label, members, source) => expectOwnManifest(members, source),
    );

    test('names the workspace package.json for a project that has no package.json of its own', async () => {
      const tree = workspaceWithApp();
      await initGenerator(tree, { project: 'app', version: '1.0.0' });
      expect(infos()).toEqual([
        'Using package.json for the dependencies: apps/app has no package.json of its own.',
      ]);
    });

    test('names the workspace package.json for a project whose root is the workspace', async () => {
      const tree = workspaceWithApp();
      addProjectConfiguration(tree, 'whole', { root: '.' });
      await initGenerator(tree, { project: 'whole', version: '1.0.0' });
      expect(dependenciesOf(tree, 'package.json')).toEqual(BOTH);
      expect(infos()).toEqual([
        'Using package.json for the dependencies: the project is the workspace root.',
      ]);
    });

    test("falls back to the library's own package.json when the workspace has none", async () => {
      const tree = workspaceWithLibrary();
      tree.delete('package.json');
      await initGenerator(tree, { project: 'lib', version: '1.0.0' });
      expect(dependenciesOf(tree, 'libs/lib/package.json')).toEqual(BOTH);
      expect(infos()).toEqual([
        'Using libs/lib/package.json for the dependencies: the workspace has no package.json.',
      ]);
    });
  });

  describe('withCdk false and an @cfq/cdk entry that an earlier run wrote', () => {
    const FIRST = `${RELEASES}/v1.0.0/cfq-cdk-1.0.0.tgz`;
    const CORE_FIRST = `${RELEASES}/v1.0.0/cfq-core-1.0.0.tgz`;
    const CORE_NEXT = `${RELEASES}/v1.1.0/cfq-core-1.1.0.tgz`;
    const CDK_NEXT = `${RELEASES}/v1.1.0/cfq-cdk-1.1.0.tgz`;

    /** The warnings that say @cfq/cdk is listed in the file that init writes and stays as it is. */
    const cdkWarnings = (): string[] =>
      warnings().filter((message) => message.includes('"@cfq/cdk" is listed as'));

    /** The warnings about entries of the workspace package.json, a file that init does not write when the project has its own. */
    const workspaceWarnings = (): string[] =>
      warnings().filter((message) => message.includes('This generator writes only'));

    /**
     * A workspace that a run at 1.0.0 filled in the workspace package.json, and whose project then became a
     * workspace member: it has a package.json of its own and the workspaces list it.
     */
    async function movedToMember(): Promise<Tree> {
      const tree = workspaceWithApp();
      await initGenerator(tree, { project: 'app', version: '1.0.0' });
      withWorkspaces(tree, ['apps/*']);
      tree.write('apps/app/package.json', JSON.stringify({ name: 'app' }));
      warn.mockClear();
      return tree;
    }

    test('keeps the entry on its release and warns once, naming its spec and the release of the run', async () => {
      const tree = workspaceWithApp();
      await initGenerator(tree, { project: 'app', version: '1.0.0' });
      warn.mockClear();
      const again = { project: 'app', version: '1.1.0', withCdk: false };
      const callback = await initGenerator(tree, again);
      await callback();
      expect(readJson<Manifest>(tree, 'package.json').dependencies).toEqual({
        '@cfq/cdk': FIRST,
        '@cfq/core': CORE_NEXT,
      });
      const messages = cdkWarnings();
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain(
        `"@cfq/cdk" is listed as ${FIRST} in dependencies of package.json.`,
      );
      expect(messages[0]).toContain('this run uses release 1.1.0 for the other packages');
      expect(messages[0]).toContain('Run init again with --withCdk, or edit the entry yourself');
    });

    test('draws no warning when the entry is on the release of the run', async () => {
      const tree = workspaceWithApp();
      await initGenerator(tree, { project: 'app', version: '1.0.0' });
      warn.mockClear();
      await initGenerator(tree, { project: 'app', version: '1.0.0', withCdk: false });
      expect(cdkWarnings()).toEqual([]);
      expect(readJson<Manifest>(tree, 'package.json').dependencies?.['@cfq/cdk']).toBe(FIRST);
    });

    test.each(['devDependencies', 'peerDependencies', 'optionalDependencies'])(
      'names the section when the entry is in %s, and leaves it as it is',
      async (section) => {
        const tree = workspaceWithApp();
        const root = { name: 'w', [section]: { '@cfq/cdk': '^0.9.0' } };
        tree.write('package.json', JSON.stringify(root));
        await initGenerator(tree, { project: 'app', version: '1.0.0', withCdk: false });
        const messages = cdkWarnings();
        expect(messages).toHaveLength(1);
        expect(messages[0]).toContain(
          `"@cfq/cdk" is listed as ^0.9.0 in ${section} of package.json.`,
        );
        expect(readJson(tree, 'package.json')).toMatchObject(root);
      },
    );

    test('stops warning once init is run again with withCdk on, as the warning says, when the entry is in devDependencies', async () => {
      const tree = workspaceWithApp();
      const root = { name: 'w', devDependencies: { '@cfq/cdk': '^0.9.0' } };
      tree.write('package.json', JSON.stringify(root));
      await initGenerator(tree, { project: 'app', version: '1.0.0', withCdk: false });
      const messages = cdkWarnings();
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain('Run init again with --withCdk, or edit the entry yourself');
      await initGenerator(tree, { project: 'app', version: '1.0.0' });
      expect(readJson<Manifest>(tree, 'package.json').devDependencies).toEqual({
        '@cfq/cdk': FIRST,
      });
      warn.mockClear();
      await initGenerator(tree, { project: 'app', version: '1.0.0', withCdk: false });
      expect(cdkWarnings()).toEqual([]);
    });

    test.each(['peerDependencies', 'optionalDependencies'])(
      'advises editing and not a rerun when the entry is in %s, which init keeps as it is with withCdk on',
      async (section) => {
        const tree = workspaceWithApp();
        const root = { name: 'w', [section]: { '@cfq/cdk': '^0.9.0' } };
        tree.write('package.json', JSON.stringify(root));
        await initGenerator(tree, { project: 'app', version: '1.0.0', withCdk: false });
        const messages = cdkWarnings();
        expect(messages).toHaveLength(1);
        expect(messages[0]).toContain(
          'Edit the entry yourself to put @cfq/cdk on the same release',
        );
        expect(messages[0]).not.toContain('Run init again');

        // The rerun that the warning no longer names keeps the entry, so the next run with withCdk off warns again.
        await initGenerator(tree, { project: 'app', version: '1.0.0' });
        expect(readJson<Record<string, unknown>>(tree, 'package.json')[section]).toEqual({
          '@cfq/cdk': '^0.9.0',
        });
        warn.mockClear();
        await initGenerator(tree, { project: 'app', version: '1.0.0', withCdk: false });
        expect(cdkWarnings()).toHaveLength(1);

        // Editing the entry, as the warning says, ends it.
        updateJson<Record<string, unknown>>(tree, 'package.json', (json) => ({
          ...json,
          [section]: { '@cfq/cdk': FIRST },
        }));
        warn.mockClear();
        await initGenerator(tree, { project: 'app', version: '1.0.0', withCdk: false });
        expect(cdkWarnings()).toEqual([]);
      },
    );

    test('advises editing and not a rerun when one of the entries it names is in peerDependencies', async () => {
      const tree = workspaceWithApp();
      const root = {
        name: 'w',
        dependencies: { '@cfq/cdk': FIRST },
        peerDependencies: { '@cfq/cdk': '^0.9.0' },
      };
      tree.write('package.json', JSON.stringify(root));
      await initGenerator(tree, { project: 'app', version: '1.1.0', withCdk: false });
      const messages = cdkWarnings();
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain(
        `"@cfq/cdk" is listed as ${FIRST} in dependencies of package.json and ^0.9.0 in peerDependencies of package.json.`,
      );
      expect(messages[0]).toContain('Edit the entry yourself to put @cfq/cdk on the same release');
      expect(messages[0]).not.toContain('Run init again');
    });

    test('names the entries that an earlier run left in the workspace package.json, which init does not write', async () => {
      const tree = await movedToMember();
      const rootBefore = textOf(tree, 'package.json');
      await initGenerator(tree, { project: 'app', version: '1.1.0', withCdk: false });
      const messages = workspaceWarnings();
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain(
        `package.json lists "@cfq/core" as ${CORE_FIRST} in dependencies and "@cfq/cdk" as ${FIRST} in dependencies.`,
      );
      expect(messages[0]).toContain('This generator writes only apps/app/package.json');
      expect(messages[0]).toContain(
        'Edit the entries in package.json to match release 1.1.0, or remove them there.',
      );
      // Running init again cannot change that file, so the warning does not say to.
      expect(messages[0]).not.toContain('Run init again');
      expect(cdkWarnings()).toEqual([]);
      expect(textOf(tree, 'package.json')).toBe(rootBefore);
      expect(readJson<Manifest>(tree, 'apps/app/package.json').dependencies).toEqual({
        '@cfq/core': CORE_NEXT,
      });
    });

    test('stops warning once the entries are edited to the release of the run, as the warning says', async () => {
      const tree = await movedToMember();
      await initGenerator(tree, { project: 'app', version: '1.1.0', withCdk: false });
      expect(workspaceWarnings()).toHaveLength(1);
      updateJson<Manifest>(tree, 'package.json', (json) => ({
        ...json,
        dependencies: { '@cfq/core': CORE_NEXT, '@cfq/cdk': CDK_NEXT },
      }));
      warn.mockClear();
      await initGenerator(tree, { project: 'app', version: '1.1.0', withCdk: false });
      expect(workspaceWarnings()).toEqual([]);
      expect(cdkWarnings()).toEqual([]);
    });

    test('stops warning once the entries are removed, as the warning says', async () => {
      const tree = await movedToMember();
      await initGenerator(tree, { project: 'app', version: '1.1.0', withCdk: false });
      expect(workspaceWarnings()).toHaveLength(1);
      updateJson<Manifest>(tree, 'package.json', (json) => ({ ...json, dependencies: {} }));
      warn.mockClear();
      await initGenerator(tree, { project: 'app', version: '1.1.0', withCdk: false });
      expect(workspaceWarnings()).toEqual([]);
      expect(cdkWarnings()).toEqual([]);
    });

    test('still names a stale @cfq/core when only the @cfq/cdk entry was edited to the release of the run', async () => {
      const tree = await movedToMember();
      updateJson<Manifest>(tree, 'package.json', (json) => ({
        ...json,
        dependencies: { '@cfq/core': CORE_FIRST, '@cfq/cdk': CDK_NEXT },
      }));
      await initGenerator(tree, { project: 'app', version: '1.1.0', withCdk: false });
      const messages = workspaceWarnings();
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain(
        `package.json lists "@cfq/core" as ${CORE_FIRST} in dependencies. `,
      );
      expect(messages[0]).not.toContain('"@cfq/cdk" as');
    });

    test('stays quiet about a stale @cfq/core when the workspace package.json lists no @cfq/cdk', async () => {
      const tree = await movedToMember();
      updateJson<Manifest>(tree, 'package.json', (json) => ({
        ...json,
        dependencies: { '@cfq/core': CORE_FIRST },
      }));
      await initGenerator(tree, { project: 'app', version: '1.1.0', withCdk: false });
      expect(workspaceWarnings()).toEqual([]);
      expect(cdkWarnings()).toEqual([]);
    });

    test('reads the devDependencies of the workspace package.json as well', async () => {
      const tree = await movedToMember();
      updateJson<Manifest>(tree, 'package.json', (json) => ({
        ...json,
        dependencies: {},
        devDependencies: { '@cfq/cdk': FIRST },
      }));
      await initGenerator(tree, { project: 'app', version: '1.1.0', withCdk: false });
      const messages = workspaceWarnings();
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain(
        `package.json lists "@cfq/cdk" as ${FIRST} in devDependencies.`,
      );
    });

    test.each(['peerDependencies', 'optionalDependencies'])(
      'does not read the %s of the workspace package.json, where an earlier run cannot have written an entry',
      async (section) => {
        const tree = workspaceWithApp();
        const root = { name: 'w', workspaces: ['apps/*'], [section]: { '@cfq/cdk': '^0.9.0' } };
        tree.write('package.json', JSON.stringify(root));
        tree.write('apps/app/package.json', JSON.stringify({ name: 'app' }));
        await initGenerator(tree, { project: 'app', version: '1.1.0', withCdk: false });
        expect(workspaceWarnings()).toEqual([]);
        expect(cdkWarnings()).toEqual([]);
      },
    );

    test('draws no warning for entries of the workspace package.json that are on the release of the run', async () => {
      const tree = await movedToMember();
      await initGenerator(tree, { project: 'app', version: '1.0.0', withCdk: false });
      expect(workspaceWarnings()).toEqual([]);
      expect(cdkWarnings()).toEqual([]);
    });

    test('draws no warning about the workspace package.json when the run writes @cfq/cdk into the project one', async () => {
      const tree = await movedToMember();
      await initGenerator(tree, { project: 'app', version: '1.1.0' });
      expect(workspaceWarnings()).toEqual([]);
      expect(cdkWarnings()).toEqual([]);
    });

    test('draws no warning after the project package.json lists @cfq/cdk on the release of the run, whatever the workspace one lists', async () => {
      const tree = await movedToMember();
      await initGenerator(tree, { project: 'app', version: '1.1.0', withCdk: false });
      // A run with withCdk on writes @cfq/cdk into the project file and leaves the workspace file as it is. The
      // project now takes its own entry, so the next run with withCdk off has nothing to warn about.
      await initGenerator(tree, { project: 'app', version: '1.1.0' });
      warn.mockClear();
      await initGenerator(tree, { project: 'app', version: '1.1.0', withCdk: false });
      expect(workspaceWarnings()).toEqual([]);
      expect(cdkWarnings()).toEqual([]);
      expect(readJson<Manifest>(tree, 'package.json').dependencies).toEqual({
        '@cfq/cdk': FIRST,
        '@cfq/core': CORE_FIRST,
      });
    });

    test('reads the workspace package.json only when the project one lists no @cfq/cdk', async () => {
      const tree = await movedToMember();
      const own = { name: 'app', dependencies: { '@cfq/cdk': '^0.9.0' } };
      tree.write('apps/app/package.json', JSON.stringify(own));
      await initGenerator(tree, { project: 'app', version: '1.1.0', withCdk: false });
      const messages = cdkWarnings();
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain(
        '"@cfq/cdk" is listed as ^0.9.0 in dependencies of apps/app/package.json.',
      );
      expect(workspaceWarnings()).toEqual([]);
    });

    test('leaves out the project package.json that the workspaces stopped listing, though an earlier run wrote entries there', async () => {
      const tree = withWorkspaces(workspaceWithApp(), ['apps/*']);
      tree.write('apps/app/package.json', JSON.stringify({ name: 'app' }));
      await initGenerator(tree, { project: 'app', version: '1.0.0' });
      warn.mockClear();
      // The workspaces stop listing the project, so this run chooses the workspace package.json, and no
      // install reads the project's own one.
      withWorkspaces(tree, []);
      await initGenerator(tree, { project: 'app', version: '1.1.0', withCdk: false });
      expect(cdkWarnings()).toEqual([]);
      expect(workspaceWarnings()).toEqual([]);
    });

    test('does not read a project package.json that no workspace covers, whatever it lists', async () => {
      const tree = workspaceWithApp();
      // A published library whose peer range names @cfq/cdk for its consumers, in a workspace with no members.
      const own = { name: 'lib', peerDependencies: { '@cfq/cdk': '^1.0.0' } };
      tree.write('apps/app/package.json', JSON.stringify(own));
      const callback = await initGenerator(tree, {
        project: 'app',
        version: '1.1.0',
        withCdk: false,
      });
      await callback();
      expect(cdkWarnings()).toEqual([]);
      expect(workspaceWarnings()).toEqual([]);
      expect(readJson(tree, 'apps/app/package.json')).toEqual(own);
    });

    test.each([true, 2278, null, ['^0.9.0'], { version: '^0.9.0' }])(
      'shows the entry as the JSON it was written as when it is %j, which is not a string',
      async (value) => {
        const tree = workspaceWithApp();
        const root = { name: 'w', dependencies: { '@cfq/cdk': value } };
        tree.write('package.json', JSON.stringify(root));
        await initGenerator(tree, { project: 'app', version: '1.0.0', withCdk: false });
        const messages = cdkWarnings();
        expect(messages).toHaveLength(1);
        expect(messages[0]).toContain(
          `"@cfq/cdk" is listed as ${JSON.stringify(value)} in dependencies of package.json.`,
        );
      },
    );
  });
});
