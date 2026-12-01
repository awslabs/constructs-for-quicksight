// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  formatFiles,
  installPackagesTask,
  joinPathFragments,
  logger,
  readJson,
  updateJson,
  type GeneratorCallback,
  type Tree,
} from '@nx/devkit';
import { pluginVersion } from '../../package-info';
import { readExistingProject } from '../../project';
import { assertReleaseVersion } from '../../validate';
import type { InitGeneratorSchema } from './schema';

/** The part of a package.json that this generator reads and writes; every other member is left as it is. */
interface PackageManifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

/** Every release serves its assets under this URL plus `/v<version>/`; docs/install.md has the same form. */
const RELEASE_BASE_URL = 'https://github.com/awslabs/constructs-for-quicksight/releases/download';

/**
 * The peer dependencies that @cfq/core declares. @cfq/cdk declares these and one more. Neither list holds
 * @cfq/core itself, which this generator adds. tests/package.test.ts compares both with the package.json
 * files of packages/core and packages/cdk, so a change to a peer range there fails a test here.
 */
export const CORE_PEER_DEPENDENCIES: Readonly<Record<string, string>> = {
  constructs: '^10.5.0',
};

/** The peer dependencies that @cfq/cdk declares, @cfq/core aside. */
export const CDK_PEER_DEPENDENCIES: Readonly<Record<string, string>> = {
  'aws-cdk-lib': '^2.260.0',
  constructs: '^10.5.0',
};

/** The URL of the npm tarball of `@cfq/<name>` that the GitHub Release of `version` carries. */
export function releaseAssetUrl(name: 'core' | 'cdk', version: string): string {
  return `${RELEASE_BASE_URL}/v${version}/cfq-${name}-${version}.tgz`;
}

/** The sections in which a package.json can list a package. */
const LISTING_SECTIONS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
] as const;

function lists(manifest: PackageManifest, name: string): boolean {
  return LISTING_SECTIONS.some((section) => manifest[section]?.[name] !== undefined);
}

/** The sections whose entry the generator sets to a URL. */
type SettableSection = 'dependencies' | 'devDependencies';

/** The sections whose entries the generator leaves as they are. */
const KEPT_SECTIONS = ['peerDependencies', 'optionalDependencies'] as const;
type KeptSection = (typeof KEPT_SECTIONS)[number];

/** What the generator does with one package: set its entry in a section, or keep the entries that hold it. */
type Placement =
  | { readonly kind: 'set'; readonly section: SettableSection }
  | { readonly kind: 'keep'; readonly sections: readonly KeptSection[] };

/**
 * Where `name` goes. The first of dependencies and devDependencies that lists it receives the URL where the
 * entry is, and the generator moves no package between sections. A package that only peerDependencies or
 * optionalDependencies list is kept: those sections say what a consumer must provide, so a second entry
 * under dependencies would contradict them. A package that no section lists goes into dependencies.
 */
function placementOf(manifest: PackageManifest, name: string): Placement {
  if (manifest.dependencies?.[name] !== undefined) {
    return { kind: 'set', section: 'dependencies' };
  }
  if (manifest.devDependencies?.[name] !== undefined) {
    return { kind: 'set', section: 'devDependencies' };
  }
  const sections = KEPT_SECTIONS.filter((section) => manifest[section]?.[name] !== undefined);
  return sections.length > 0
    ? { kind: 'keep', sections }
    : { kind: 'set', section: 'dependencies' };
}

/** One entry the run writes: `name` set to `url` in `section`. */
interface Change {
  readonly name: string;
  readonly url: string;
  readonly section: SettableSection;
}

/** One package whose entries the run keeps, with the URL it would have set and the sections that hold it. */
interface Kept {
  readonly name: string;
  readonly url: string;
  readonly sections: readonly KeptSection[];
}

/** The section with `name` set to `value`, keys in the order npm and yarn write them. */
function withEntry(
  section: Record<string, string> | undefined,
  name: string,
  value: string,
): Record<string, string> {
  const entries = Object.entries({ ...section, [name]: value });
  return Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** The package.json that receives the dependencies: the project's own, else the workspace's. */
function manifestPathOf(tree: Tree, projectRoot: string): string {
  const own = joinPathFragments(projectRoot, 'package.json');
  if (tree.exists(own)) {
    return own;
  }
  if (tree.exists('package.json')) {
    return 'package.json';
  }
  throw new Error(
    `Neither ${own} nor the workspace package.json exists, so there is no package.json to add the dependencies to.`,
  );
}

/** The peer dependencies the added packages expect, each with the packages that declare it. */
function expectedPeers(withCdk: boolean): { name: string; range: string; owners: string }[] {
  const found = new Map<string, { range: string; owners: string[] }>();
  const add = (owner: string, peers: Readonly<Record<string, string>>): void => {
    for (const [name, range] of Object.entries(peers)) {
      const entry = found.get(name) ?? { range, owners: [] };
      entry.owners.push(owner);
      found.set(name, entry);
    }
  };
  add('@cfq/core', CORE_PEER_DEPENDENCIES);
  if (withCdk) {
    add('@cfq/cdk', CDK_PEER_DEPENDENCIES);
  }
  return [...found].map(([name, { range, owners }]) => ({
    name,
    range,
    owners: owners.join(' and '),
  }));
}

/**
 * Warns, once for each kept package, which sections hold it. The entries stay as they are and no second entry
 * is added: whether a package leaves peerDependencies or optionalDependencies is the application's choice.
 */
function warnAboutKeptEntries(manifestPath: string, kept: readonly Kept[]): void {
  for (const { name, url, sections } of kept) {
    logger.warn(
      `"${name}" is listed in ${sections.join(' and ')} of ${manifestPath}, so this generator leaves that entry as it is and adds no second entry under dependencies. To use ${url}, change the entry yourself.`,
    );
  }
}

/**
 * Warns about each peer dependency that neither the package.json the dependencies went into nor the
 * workspace package.json lists. A package the workspace root lists is visible to a project below it, so
 * it is not missing. Nothing is added: a peer's version is the application's choice.
 */
function warnAboutMissingPeers(tree: Tree, manifestPath: string, withCdk: boolean): void {
  const paths = manifestPath === 'package.json' ? [manifestPath] : [manifestPath, 'package.json'];
  const manifests = paths
    .filter((path) => tree.exists(path))
    .map((path) => readJson<PackageManifest>(tree, path));
  const verb = paths.length > 1 ? 'do' : 'does';
  for (const { name, range, owners } of expectedPeers(withCdk)) {
    if (manifests.some((manifest) => lists(manifest, name))) {
      continue;
    }
    logger.warn(
      `"${name}" ${range} is a peer dependency of ${owners}, and ${paths.join(' and ')} ${verb} not list it. Add it with your package manager; this generator does not add peer dependencies.`,
    );
  }
}

/**
 * Adds `@cfq/core`, and `@cfq/cdk` unless `withCdk` is false, to the dependencies of the project's
 * package.json (the workspace package.json when the project has none) as the URLs of the npm tarballs
 * attached to one GitHub Release. An entry that already holds the URL is left alone, so a second run
 * with the same options changes nothing and starts no install. An existing entry in dependencies or
 * devDependencies is set where it is. A package that only peerDependencies or optionalDependencies list
 * is left as it is, with a warning, and gets no second entry.
 */
export async function initGenerator(
  tree: Tree,
  options: InitGeneratorSchema,
): Promise<GeneratorCallback> {
  const version = options.version ?? pluginVersion();
  assertReleaseVersion(version);
  const withCdk = options.withCdk ?? true;
  const project = readExistingProject(tree, options.project);

  const manifestPath = manifestPathOf(tree, project.root);
  const assets: Record<string, string> = { '@cfq/core': releaseAssetUrl('core', version) };
  if (withCdk) {
    assets['@cfq/cdk'] = releaseAssetUrl('cdk', version);
  }

  const manifest = readJson<PackageManifest>(tree, manifestPath);
  const changes: Change[] = [];
  const kept: Kept[] = [];
  for (const [name, url] of Object.entries(assets)) {
    const placement = placementOf(manifest, name);
    if (placement.kind === 'keep') {
      kept.push({ name, url, sections: placement.sections });
    } else if (manifest[placement.section]?.[name] !== url) {
      changes.push({ name, url, section: placement.section });
    }
  }
  if (changes.length > 0) {
    updateJson<PackageManifest>(tree, manifestPath, (current) => {
      for (const { name, url, section } of changes) {
        current[section] = withEntry(current[section], name, url);
      }
      return current;
    });
  }

  warnAboutKeptEntries(manifestPath, kept);
  warnAboutMissingPeers(tree, manifestPath, withCdk);
  await formatFiles(tree);

  // installPackagesTask looks at the workspace package.json only, so it is told to install when only a
  // project's own package.json changed.
  return changes.length > 0 ? () => installPackagesTask(tree, true) : () => undefined;
}

export default initGenerator;
