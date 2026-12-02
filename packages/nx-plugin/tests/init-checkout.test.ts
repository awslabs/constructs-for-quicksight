// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { logger, readJson } from '@nx/devkit';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { initGenerator } from '../src/generators/init/generator';
import { PACKAGE_ROOT } from '../src/package-info';
import { snapshot, workspaceWithApp } from './helpers/workspace';

// init with a checkout points the dependencies at the tarballs that a checkout of this repository built, so the
// packages come from the same source as the plugin and its dashboard templates. The packages are not part of
// this test: each test lays out a directory like a checkout, with the package.json files of @cfq/core and
// @cfq/cdk, the tarballs that `package:js` writes, and the dashboard templates of this plugin.

interface Manifest {
  dependencies?: Record<string, string>;
}

const RELEASES = 'https://github.com/awslabs/constructs-for-quicksight/releases/download';
const VERSION = '2.0.0';
const TEMPLATES = [
  join('files', 'construct', '__fileName__.ts__tmpl__'),
  join('files', 'test', '__fileName__.test.ts__tmpl__'),
];

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) {
    rmSync(dir, { recursive: true, force: true });
  }
});

interface Layout {
  /** The packages whose tarball exists. */
  readonly built?: readonly ('core' | 'cdk')[];
  /** Whether the checkout holds the dashboard templates, copied from this plugin. */
  readonly templates?: boolean;
}

/** A new directory laid out like a checkout. */
function checkoutWith({ built = ['core', 'cdk'], templates = true }: Layout = {}): string {
  const checkout = mkdtempSync(join(tmpdir(), 'cfq-nx-checkout-'));
  scratch.push(checkout);
  for (const name of ['core', 'cdk'] as const) {
    const directory = join(checkout, 'packages', name);
    mkdirSync(join(directory, 'dist', 'js'), { recursive: true });
    const manifest = { name: `@cfq/${name}`, version: VERSION };
    writeFileSync(join(directory, 'package.json'), JSON.stringify(manifest));
    if (built.includes(name)) {
      writeFileSync(tarball(checkout, name), 'a tarball');
    }
  }
  if (templates) {
    for (const template of TEMPLATES) {
      const copy = join(checkout, 'packages', 'nx-plugin', template);
      mkdirSync(dirname(copy), { recursive: true });
      copyFileSync(join(PACKAGE_ROOT, template), copy);
    }
  }
  return checkout;
}

/** The tarball that `yarn workspace @cfq/<name> package:js` writes in the checkout. */
function tarball(checkout: string, name: 'core' | 'cdk'): string {
  return join(checkout, 'packages', name, 'dist', 'js', `${name}@${VERSION}.jsii.tgz`);
}

describe('init with a checkout', () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
    jest.spyOn(logger, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const warnings = (): string[] => warn.mock.calls.map((call) => String(call[0]));

  test('points both packages at the tarballs of the checkout, whose templates are the ones of this plugin', async () => {
    const checkout = checkoutWith();
    const tree = workspaceWithApp();
    await initGenerator(tree, { project: 'app', checkout });
    // The paths are the ones that the install page shows for the tarballs that package:js writes.
    expect(readJson<Manifest>(tree, 'package.json').dependencies).toEqual({
      '@cfq/cdk': `file:${checkout}/packages/cdk/dist/js/cdk@${VERSION}.jsii.tgz`,
      '@cfq/core': `file:${checkout}/packages/core/dist/js/core@${VERSION}.jsii.tgz`,
    });
  });

  test('with withCdk false needs the tarball of @cfq/core alone', async () => {
    const checkout = checkoutWith({ built: ['core'] });
    const tree = workspaceWithApp();
    await initGenerator(tree, { project: 'app', checkout, withCdk: false });
    expect(readJson<Manifest>(tree, 'package.json').dependencies).toEqual({
      '@cfq/core': `file:${tarball(checkout, 'core')}`,
    });
  });

  test('a second run with the same checkout changes nothing', async () => {
    const checkout = checkoutWith();
    const tree = workspaceWithApp();
    await initGenerator(tree, { project: 'app', checkout });
    const afterFirst = snapshot(tree);
    await initGenerator(tree, { project: 'app', checkout });
    expect(snapshot(tree)).toEqual(afterFirst);
  });

  test('moves the entries of an earlier run from a release to the checkout, where they are', async () => {
    const tree = workspaceWithApp();
    await initGenerator(tree, { project: 'app', version: '1.0.0' });
    expect(readJson<Manifest>(tree, 'package.json').dependencies?.['@cfq/core']).toBe(
      `${RELEASES}/v1.0.0/cfq-core-1.0.0.tgz`,
    );
    const checkout = checkoutWith();
    await initGenerator(tree, { project: 'app', checkout });
    expect(readJson<Manifest>(tree, 'package.json').dependencies).toEqual({
      '@cfq/cdk': `file:${tarball(checkout, 'cdk')}`,
      '@cfq/core': `file:${tarball(checkout, 'core')}`,
    });
  });

  test('names the checkout in the warning about an @cfq/cdk entry that stays on a release', async () => {
    const tree = workspaceWithApp();
    await initGenerator(tree, { project: 'app', version: '1.0.0' });
    warn.mockClear();
    const checkout = checkoutWith({ built: ['core'] });
    await initGenerator(tree, { project: 'app', checkout, withCdk: false });
    const messages = warnings().filter((message) => message.includes('"@cfq/cdk" is listed as'));
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(`this run uses the checkout ${checkout} for the other packages`);
  });

  test('refuses a checkout whose dashboard templates are not the ones of this plugin, and writes nothing', async () => {
    const checkout = checkoutWith();
    const changed = join(checkout, 'packages', 'nx-plugin', TEMPLATES[0]);
    writeFileSync(changed, 'a program that this plugin does not write\n');
    const tree = workspaceWithApp();
    const before = snapshot(tree);
    await expect(initGenerator(tree, { project: 'app', checkout })).rejects.toThrow(
      `is not the ${TEMPLATES[0]} of this plugin`,
    );
    expect(snapshot(tree)).toEqual(before);
  });

  test('refuses a checkout that has none of the dashboard templates', async () => {
    const checkout = checkoutWith({ templates: false });
    const tree = workspaceWithApp();
    await expect(initGenerator(tree, { project: 'app', checkout })).rejects.toThrow(
      `is not the ${TEMPLATES[0]} of this plugin`,
    );
  });

  test('refuses a checkout whose tarballs are not built, names them and the commands, and writes nothing', async () => {
    const checkout = checkoutWith({ built: [] });
    const tree = workspaceWithApp();
    const before = snapshot(tree);
    const refused = initGenerator(tree, { project: 'app', checkout });
    await expect(refused).rejects.toThrow(tarball(checkout, 'core'));
    await expect(refused).rejects.toThrow(tarball(checkout, 'cdk'));
    await expect(refused).rejects.toThrow('yarn workspace @cfq/core package:js');
    expect(snapshot(tree)).toEqual(before);
  });

  test('refuses a directory that is not a checkout', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'cfq-nx-empty-'));
    scratch.push(empty);
    await expect(
      initGenerator(workspaceWithApp(), { project: 'app', checkout: empty }),
    ).rejects.toThrow('is not a checkout of constructs-for-quicksight');
  });

  test('refuses a path that is not absolute', async () => {
    await expect(
      initGenerator(workspaceWithApp(), { project: 'app', checkout: 'constructs-for-quicksight' }),
    ).rejects.toThrow('is not an absolute path');
  });

  test('refuses a version and a checkout together, and writes nothing', async () => {
    const checkout = checkoutWith();
    const tree = workspaceWithApp();
    const before = snapshot(tree);
    await expect(
      initGenerator(tree, { project: 'app', checkout, version: '1.0.0' }),
    ).rejects.toThrow('Pass version or checkout, not both');
    expect(snapshot(tree)).toEqual(before);
  });
});
