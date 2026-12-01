// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { addProjectConfiguration, installPackagesTask, logger, readJson } from '@nx/devkit';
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

describe('init generator', () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    install.mockClear();
    warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const warnings = (): string[] => warn.mock.calls.map((call) => String(call[0]));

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

  test("pins the plugin's own version when no version is given", async () => {
    const tree = workspaceWithApp();
    await initGenerator(tree, { project: 'app' });
    const version = pluginVersion();
    expect(version).toMatch(/^\d+\.\d+\.\d+/);
    expect(readJson<Manifest>(tree, 'package.json').dependencies).toEqual({
      '@cfq/core': `${RELEASES}/v${version}/cfq-core-${version}.tgz`,
      '@cfq/cdk': `${RELEASES}/v${version}/cfq-cdk-${version}.tgz`,
    });
  });

  test('withCdk false adds @cfq/core alone', async () => {
    const tree = workspaceWithApp();
    await initGenerator(tree, { project: 'app', version: '1.0.0', withCdk: false });
    expect(readJson<Manifest>(tree, 'package.json').dependencies).toEqual({
      '@cfq/core': `${RELEASES}/v1.0.0/cfq-core-1.0.0.tgz`,
    });
  });

  test("writes into the project's own package.json when it has one, and leaves the workspace's alone", async () => {
    const tree = workspaceWithApp();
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
      const tree = workspaceWithApp();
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
        '"constructs" ^10.0.0 is a peer dependency of @cfq/core and @cfq/cdk',
      );
      expect(messages[1]).toContain('"aws-cdk-lib" ^2.156.0 is a peer dependency of @cfq/cdk');
      for (const message of messages) {
        expect(message).toContain('package.json does not list it');
        expect(message).toContain('does not add peer dependencies');
      }
      const manifest = readJson<Manifest>(tree, 'package.json');
      expect(Object.keys(manifest.dependencies ?? {}).sort()).toEqual(['@cfq/cdk', '@cfq/core']);
      expect(manifest.devDependencies).toEqual({});
    });

    test('names both package.json files when the project has its own', async () => {
      const tree = workspaceWithApp();
      tree.write('apps/app/package.json', JSON.stringify({ name: 'app' }));
      await initGenerator(tree, { project: 'app', version: '1.0.0' });
      expect(warnings()[0]).toContain('apps/app/package.json and package.json do not list it');
    });

    test('with withCdk false expects constructs only', async () => {
      const tree = workspaceWithApp();
      await initGenerator(tree, { project: 'app', version: '1.0.0', withCdk: false });
      const messages = warnings();
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain('"constructs" ^10.0.0 is a peer dependency of @cfq/core,');
    });

    test('stays quiet when the workspace package.json lists the peers, in any section', async () => {
      const listed = {
        name: 'w',
        dependencies: { constructs: '^10.5.0' },
        devDependencies: { 'aws-cdk-lib': '^2.170.0' },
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
      expect(warnings()[0]).toContain('"aws-cdk-lib" ^2.156.0 is a peer dependency of @cfq/cdk');
    });

    test("counts the workspace package.json when the project's own one lacks the peers", async () => {
      const own = JSON.stringify({ name: 'app' });
      const counted = workspaceWithApp();
      counted.write(
        'package.json',
        JSON.stringify({
          name: 'w',
          dependencies: { constructs: '^10.0.0', 'aws-cdk-lib': '^2.156.0' },
        }),
      );
      counted.write('apps/app/package.json', own);
      await initGenerator(counted, { project: 'app', version: '1.0.0' });
      expect(warnings()).toEqual([]);

      // Control: a workspace package.json that lists neither peer. Both package.json files are named in the warnings.
      warn.mockClear();
      const bare = workspaceWithApp();
      bare.write('apps/app/package.json', own);
      await initGenerator(bare, { project: 'app', version: '1.0.0' });
      expect(warnings()).toHaveLength(2);
      expect(warnings()[0]).toContain('apps/app/package.json and package.json do not list it');
    });

    test("stays quiet for a peer that the project's own package.json lists", async () => {
      const own = {
        name: 'app',
        peerDependencies: { constructs: '^10.0.0' },
        optionalDependencies: { 'aws-cdk-lib': '^2.156.0' },
      };
      const quiet = workspaceWithApp();
      quiet.write('apps/app/package.json', JSON.stringify(own));
      await initGenerator(quiet, { project: 'app', version: '1.0.0' });
      expect(warnings()).toEqual([]);

      // Control: the same project without its optionalDependencies entry is warned about aws-cdk-lib alone.
      warn.mockClear();
      const missing = workspaceWithApp();
      const withoutOptional = { name: 'app', peerDependencies: own.peerDependencies };
      missing.write('apps/app/package.json', JSON.stringify(withoutOptional));
      await initGenerator(missing, { project: 'app', version: '1.0.0' });
      expect(warnings()).toHaveLength(1);
      expect(warnings()[0]).toContain('"aws-cdk-lib" ^2.156.0 is a peer dependency of @cfq/cdk');
    });
  });

  describe('an existing @cfq entry', () => {
    const CORE = `${RELEASES}/v1.0.0/cfq-core-1.0.0.tgz`;
    const CDK = `${RELEASES}/v1.0.0/cfq-cdk-1.0.0.tgz`;
    const PEERS = { constructs: '^10.0.0', 'aws-cdk-lib': '^2.156.0' };
    type Sections = Record<string, Record<string, string>>;

    /**
     * A workspace whose project has a package.json with `sections`, and whose workspace package.json lists the
     * peers, so that the only warnings of a run are the ones about the @cfq entries.
     */
    function workspaceWith(sections: Sections) {
      const tree = workspaceWithApp();
      tree.write('package.json', JSON.stringify({ name: 'w', devDependencies: PEERS }));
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
    const tree = workspaceWithApp();
    addProjectConfiguration(tree, 'lib', { root: 'libs/lib', projectType: 'library' });
    tree.write('libs/lib/package.json', JSON.stringify({ name: 'lib' }));
    const callback = await initGenerator(tree, { project: 'lib', version: '1.0.0' });
    expect(typeof callback).toBe('function');
    expect(
      Object.keys(readJson<Manifest>(tree, 'libs/lib/package.json').dependencies ?? {}),
    ).toEqual(['@cfq/cdk', '@cfq/core']);
  });
});
