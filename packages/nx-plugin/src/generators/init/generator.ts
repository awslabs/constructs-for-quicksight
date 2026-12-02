// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  formatFiles,
  globAsync,
  installPackagesTask,
  joinPathFragments,
  logger,
  readJson,
  readNxJson,
  updateJson,
  type GeneratorCallback,
  type Tree,
} from '@nx/devkit';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { PACKAGE_ROOT, pluginVersion, readVersion } from '../../package-info';
import { readExistingProject } from '../../project';
import { assertReleaseVersion } from '../../validate';
import { atLeast, lowestVersion } from '../../version-spec';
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
  'aws-cdk-lib': '^2.278.0',
  constructs: '^10.5.0',
};

/**
 * What each peer warning says of its range. The ranges are the plugin's own: tests/package.test.ts keeps them
 * equal to the peer dependencies of packages/core and packages/cdk in the repository that the plugin was built
 * from, and a release that `version` pins may declare other ranges.
 */
const RANGE_SOURCE = 'in the source this plugin was built from';

/** The URL of the npm tarball of `@cfq/<name>` that the GitHub Release of `version` carries. */
export function releaseAssetUrl(name: 'core' | 'cdk', version: string): string {
  return `${RELEASE_BASE_URL}/v${version}/cfq-${name}-${version}.tgz`;
}

/** Where the packages of one run come from. */
interface Source {
  /** How a message names it: `release 1.1.0`, or the checkout and its path. */
  readonly label: string;
  /** The value of the entry of each package. */
  readonly urls: Readonly<Record<'@cfq/core' | '@cfq/cdk', string>>;
}

/** The assets that the GitHub Release of `version` carries. */
function releaseSource(version: string): Source {
  return {
    label: `release ${version}`,
    urls: {
      '@cfq/core': releaseAssetUrl('core', version),
      '@cfq/cdk': releaseAssetUrl('cdk', version),
    },
  };
}

/** The templates of the dashboard generator, relative to the package root. What `dashboard` writes is cut from them. */
const TEMPLATE_FILES = [
  join('files', 'construct', '__fileName__.ts__tmpl__'),
  join('files', 'test', '__fileName__.test.ts__tmpl__'),
];

/**
 * The tarball that `yarn workspace @cfq/<name> package:js` writes in a checkout, where docs/install.md names it
 * too. Its name carries the version in the package.json of that package.
 */
function checkoutTarball(checkout: string, name: 'core' | 'cdk'): string {
  const manifest = join(checkout, 'packages', name, 'package.json');
  if (!existsSync(manifest)) {
    throw new Error(
      `"${checkout}" is not a checkout of constructs-for-quicksight: ${manifest} does not exist.`,
    );
  }
  const version = readVersion(manifest);
  return join(checkout, 'packages', name, 'dist', 'js', `${name}@${version}.jsii.tgz`);
}

/**
 * Refuses a checkout whose dashboard templates are not this plugin's own. `dashboard` writes a program cut
 * from those templates, and the packages that program runs against are the ones of the checkout that has the
 * same templates: the packages of another commit may not fit it.
 */
function assertSameTemplates(checkout: string): void {
  for (const file of TEMPLATE_FILES) {
    const theirs = join(checkout, 'packages', 'nx-plugin', file);
    const mine = readFileSync(join(PACKAGE_ROOT, file));
    if (!existsSync(theirs) || !mine.equals(readFileSync(theirs))) {
      throw new Error(
        `${theirs} is not the ${file} of this plugin, so the packages built in ${checkout} may not fit the dashboards that this plugin writes. Install the plugin from that checkout, at its current commit, and run init again.`,
      );
    }
  }
}

/**
 * The tarballs that a checkout built, as `file:` entries. The path has to be absolute, because a relative one
 * would depend on the directory that nx was started in. The tarballs of @cfq/cdk are needed only when
 * `withCdk` is on, though its URL is read either way, to compare it with an entry that an earlier run wrote.
 */
function checkoutSource(checkout: string, withCdk: boolean): Source {
  if (!isAbsolute(checkout)) {
    throw new Error(
      `"${checkout}" is not an absolute path. Pass the full path of the checkout, such as /path/to/constructs-for-quicksight.`,
    );
  }
  const tarballs = {
    '@cfq/core': checkoutTarball(checkout, 'core'),
    '@cfq/cdk': checkoutTarball(checkout, 'cdk'),
  };
  assertSameTemplates(checkout);
  const needed = [tarballs['@cfq/core']];
  if (withCdk) {
    needed.push(tarballs['@cfq/cdk']);
  }
  const missing = needed.filter((file) => !existsSync(file));
  if (missing.length > 0) {
    throw new Error(
      `Missing in the checkout: ${missing.join(', ')}. Build the tarballs there, as the "Build the packages" section of docs/install.md says (yarn workspace @cfq/core package:js, and for @cfq/cdk also yarn workspace @cfq/widgets vendor and yarn workspace @cfq/cdk package:js), and run init again.`,
    );
  }
  return {
    label: `the checkout ${checkout}`,
    urls: {
      '@cfq/core': `file:${tarballs['@cfq/core']}`,
      '@cfq/cdk': `file:${tarballs['@cfq/cdk']}`,
    },
  };
}

/**
 * The source that the options name: the checkout, or the Release of `version`. Exactly one of them has to be
 * given, because each says where the packages come from. There is no default release: no release attaches
 * the plugin tarball yet, so a plugin always comes from a checkout, and the Release that has the version of
 * the plugin holds other packages than that checkout built, so the version of the plugin names the right
 * release only by accident.
 */
function sourceOf(options: InitGeneratorSchema, withCdk: boolean): Source {
  if (options.checkout === undefined) {
    if (options.version === undefined) {
      throw new Error(
        `Say where @cfq/core and @cfq/cdk come from. Pass checkout, the absolute path of the checkout that this plugin was installed from (--checkout=/path/to/constructs-for-quicksight), so that the dependencies point at the tarballs it built and match this plugin, or pass version, the release to pin (--version=1.0.0, its tag without the v). The version of this plugin, ${pluginVersion()}, is not a default: it names the right release only when the plugin came from that release, and no release attaches the plugin tarball yet, so a plugin comes from a checkout.`,
      );
    }
    assertReleaseVersion(options.version);
    return releaseSource(options.version);
  }
  if (options.version !== undefined) {
    throw new Error(
      'Pass version or checkout, not both: version names the assets of a GitHub Release, and checkout names the tarballs that a checkout built.',
    );
  }
  return checkoutSource(options.checkout, withCdk);
}

/** The sections in which a package.json can list a package. */
const LISTING_SECTIONS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
] as const;

/** The sections whose entry the generator sets to a URL. */
type SettableSection = 'dependencies' | 'devDependencies';

/** The sections that an earlier run of this generator can have written an entry into. */
const SETTABLE_SECTIONS: readonly SettableSection[] = ['dependencies', 'devDependencies'];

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

/** The part of the workspace package.json that lists the workspace members. */
interface WorkspaceManifest {
  workspaces?: unknown;
}

/** The globs that list the workspace members, with the file and the field or list that holds them. */
interface WorkspaceGlobs {
  readonly file: string;
  readonly what: string;
  readonly globs: readonly string[];
}

/** The package.json that receives the dependencies, and why that file and not the other one. */
interface ManifestChoice {
  readonly path: string;
  readonly reason: string;
}

/** The globs of a `workspaces` field: the list itself, or the `packages` list of the object form. */
function workspacesGlobs(workspaces: unknown): string[] {
  let list = workspaces;
  if (typeof workspaces === 'object' && workspaces !== null && !Array.isArray(workspaces)) {
    list = (workspaces as { packages?: unknown }).packages;
  }
  return Array.isArray(list) ? list.filter((glob) => typeof glob === 'string') : [];
}

/** A YAML scalar without its quotes. */
function unquoted(value: string): string {
  const text = value.trim();
  const quote = text.charAt(0);
  if ((quote === "'" || quote === '"') && text.length > 1 && text.endsWith(quote)) {
    return text.slice(1, -1);
  }
  return text;
}

/**
 * The entries of the `packages` list in the text of a pnpm-workspace.yaml: a block list below the key, or
 * a list in brackets on the line of the key. It reads nothing else of the YAML, and a list in brackets
 * that runs over several lines is not read, so a project it names counts as not covered.
 */
function pnpmWorkspaceGlobs(text: string): string[] {
  const globs: string[] = [];
  let inPackages = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, '');
    const item = /^\s*-\s+(\S.*)$/.exec(line);
    if (inPackages && item !== null) {
      globs.push(unquoted(item[1]));
    } else if (/^\S/.test(line)) {
      const key = /^packages\s*:(.*)$/.exec(line);
      inPackages = key !== null;
      const inline = key?.[1].trim() ?? '';
      if (inline.startsWith('[')) {
        const entries = inline.replace(/^\[|\]$/g, '').split(',');
        globs.push(...entries.map(unquoted));
      }
    }
  }
  return globs.filter((glob) => glob !== '');
}

/** The lockfiles of the package managers that read the workspace members from the `workspaces` field of package.json. */
const WORKSPACES_FIELD_LOCKFILES = ['bun.lock', 'bun.lockb', 'yarn.lock'] as const;

/** The lockfiles of pnpm, which reads the workspace members from pnpm-workspace.yaml. */
const PNPM_LOCKFILES = ['pnpm-lock.yaml', 'pnpm-lock.yml'] as const;

/**
 * Whether the workspace belongs to pnpm. When nx.json pins a package manager in `cli.packageManager`, that
 * one decides, because Nx runs the install that follows with it whatever lockfile the workspace holds.
 * Without a pin, the lockfile that the workspace holds says which package manager installs it, and the first
 * of these decides: bun.lock or bun.lockb, yarn.lock, pnpm-lock.yaml or pnpm-lock.yml, package-lock.json. A
 * workspace with no lockfile counts as pnpm when it has a pnpm-workspace.yaml, which only pnpm reads, and as
 * npm otherwise.
 */
function usesPnpm(tree: Tree): boolean {
  const pinned: string | undefined = readNxJson(tree)?.cli?.packageManager;
  if (pinned !== undefined && pinned !== '') {
    return pinned === 'pnpm';
  }
  if (WORKSPACES_FIELD_LOCKFILES.some((file) => tree.exists(file))) {
    return false;
  }
  if (PNPM_LOCKFILES.some((file) => tree.exists(file))) {
    return true;
  }
  return !tree.exists('package-lock.json') && tree.exists('pnpm-workspace.yaml');
}

/**
 * The globs that list the workspace members, from the one place that the package manager of the workspace
 * reads them: the packages list of pnpm-workspace.yaml for pnpm, the `workspaces` field of package.json for
 * npm, yarn and bun. The other place is not read, because a package manager ignores it: a `workspaces` field
 * that a pnpm workspace still has, or a pnpm-workspace.yaml that an npm or yarn workspace still has, makes
 * no project a member.
 */
function workspaceSource(tree: Tree): WorkspaceGlobs {
  if (usesPnpm(tree)) {
    const text = tree.read('pnpm-workspace.yaml', 'utf-8');
    const globs = text === null ? [] : pnpmWorkspaceGlobs(text);
    return { file: 'pnpm-workspace.yaml', what: 'packages list', globs };
  }
  const { workspaces } = readJson<WorkspaceManifest>(tree, 'package.json');
  return { file: 'package.json', what: 'workspaces field', globs: workspacesGlobs(workspaces) };
}

/** The glob of the package.json files that a workspace glob lists: the glob of the directories, plus the file name. */
function manifestGlob(pattern: string): string {
  const directory = pattern.replace(/^\.\//, '').replace(/\/+$/, '');
  return `${directory}/package.json`;
}

/**
 * Whether the workspace globs list the package.json at `manifest`. A glob that starts with an exclamation
 * mark takes the files it matches out of the others.
 */
async function coversManifest(
  tree: Tree,
  globs: readonly string[],
  manifest: string,
): Promise<boolean> {
  const included = globs.filter((glob) => !glob.startsWith('!'));
  const excluded = globs.filter((glob) => glob.startsWith('!'));
  if (included.length === 0) {
    return false;
  }
  const members = await globAsync(tree, included.map(manifestGlob));
  if (!members.includes(manifest)) {
    return false;
  }
  if (excluded.length === 0) {
    return true;
  }
  const excludedGlobs = excluded.map((glob) => manifestGlob(glob.slice(1)));
  return !(await globAsync(tree, excludedGlobs)).includes(manifest);
}

/**
 * The package.json that receives the dependencies. The project's own is used only where the package
 * manager installs it as a workspace member, because an install at the workspace root reads no other
 * nested package.json. The members are the ones that the workspace's own package manager lists (see
 * workspaceSource), and nothing a different package manager would read counts. In every other case the
 * workspace package.json receives them.
 */
async function chooseManifest(tree: Tree, projectRoot: string): Promise<ManifestChoice> {
  const own = joinPathFragments(projectRoot, 'package.json');
  const hasOwn = tree.exists(own);
  if (!hasOwn && !tree.exists('package.json')) {
    throw new Error(
      `Neither ${own} nor the workspace package.json exists, so there is no package.json to add the dependencies to.`,
    );
  }
  if (own === 'package.json') {
    return { path: own, reason: 'the project is the workspace root' };
  }
  if (!hasOwn) {
    return { path: 'package.json', reason: `${projectRoot} has no package.json of its own` };
  }
  if (!tree.exists('package.json')) {
    return { path: own, reason: 'the workspace has no package.json' };
  }
  const { file, what, globs } = workspaceSource(tree);
  if (await coversManifest(tree, globs, own)) {
    return { path: own, reason: `the ${what} of ${file} covers ${projectRoot}` };
  }
  return {
    path: 'package.json',
    reason: `no workspace entry covers ${projectRoot}, so an install at the workspace root would not read ${own}, which stays as it is`,
  };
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
 * A spec as a message shows it: a string as it is, and any other value as the JSON that it was read from.
 * The manifest types say that every spec is a string, but a package.json can hold any JSON value there.
 */
function showSpec(spec: unknown): string {
  return typeof spec === 'string' ? spec : JSON.stringify(spec);
}

/**
 * Warns, once, when `withCdk` is false and the package.json that this run writes lists `@cfq/cdk` on another
 * release than the one of this run, in any section. withCdk false is an instruction not to manage that
 * package, so the entry stays as it is, and the warning says which spec it stays on: without it,
 * `@cfq/core` would move to the new release and `@cfq/cdk` would stay on the old one with no sign of it. An
 * entry that already holds the URL of this run's release is on the same release as the other packages, so it
 * draws no warning. This file is the one that init writes. Editing the entry puts `@cfq/cdk` on the release
 * of the run in every case, but running init again with `withCdk` on sets only an entry of dependencies or
 * devDependencies and keeps one of peerDependencies or optionalDependencies as it is, so the warning says to
 * run init again only when every entry it names is in the first two sections.
 *
 * A file that lists no `@cfq/cdk` at all leaves the project to take it from the workspace package.json, so
 * that file is read instead, by warnAboutWorkspaceEntries. When this file lists `@cfq/cdk`, the project
 * takes that entry before any other, and the entries of the workspace file are not what it installs.
 */
function warnAboutLeftCdk(tree: Tree, manifestPath: string, source: Source): void {
  const manifest = readJson<PackageManifest>(tree, manifestPath);
  if (LISTING_SECTIONS.every((section) => manifest[section]?.['@cfq/cdk'] === undefined)) {
    warnAboutWorkspaceEntries(tree, manifestPath, source);
    return;
  }
  const current = source.urls['@cfq/cdk'];
  const held: string[] = [];
  const sections: (typeof LISTING_SECTIONS)[number][] = [];
  for (const section of LISTING_SECTIONS) {
    const spec: unknown = manifest[section]?.['@cfq/cdk'];
    if (spec !== undefined && spec !== current) {
      held.push(`${showSpec(spec)} in ${section} of ${manifestPath}`);
      sections.push(section);
    }
  }
  if (held.length > 0) {
    const rerunClears = sections.every(
      (section) => section === 'dependencies' || section === 'devDependencies',
    );
    const remedy = rerunClears
      ? 'Run init again with --withCdk, or edit the entry yourself, to put @cfq/cdk on the same release.'
      : 'Edit the entry yourself to put @cfq/cdk on the same release: init keeps the entries of peerDependencies and optionalDependencies as they are, with or without --withCdk.';
    logger.warn(
      `"@cfq/cdk" is listed as ${held.join(' and ')}. withCdk is false, so this generator leaves that entry as it is, while this run uses ${source.label} for the other packages, and the two may end on different releases. ${remedy}`,
    );
  }
}

/** The packages whose entries this generator writes, in the order that a message lists them. */
const ADDED_PACKAGES = ['@cfq/core', '@cfq/cdk'] as const;

/**
 * Warns, once, about the `@cfq/core` and `@cfq/cdk` entries of the workspace package.json that are not on the
 * release of this run, when this run writes a project's own package.json that lists no `@cfq/cdk`. An
 * earlier run wrote them when the project was not yet a workspace member, and the install still reads them:
 * the project takes `@cfq/cdk` from the workspace file, with the `@cfq/core` that sits there, while its own
 * file gets the `@cfq/core` of this run, so the program may load two releases of `@cfq/core`. Both packages
 * are named in one warning, because a stale `@cfq/core` beside an `@cfq/cdk` that is up to date splits the
 * releases as well.
 *
 * This run writes the project's file only, so the warning says that the generator does not write the
 * workspace file and to edit or remove the entries there. It never says to run init again, which cannot
 * change that file. Nothing is warned about unless the workspace file lists `@cfq/cdk`: without it there
 * is no `@cfq/cdk` for a stale `@cfq/core` to be paired with.
 *
 * Only dependencies and devDependencies are read, the sections that init writes into. Nothing is read when
 * this run writes the workspace file itself or when the workspace has none. A project package.json that no
 * workspace entry covers is never read: no install reads it, so its entries cannot put two releases on one
 * install, and nothing that init does could clear a warning about them.
 */
function warnAboutWorkspaceEntries(tree: Tree, manifestPath: string, source: Source): void {
  const workspace = 'package.json';
  if (manifestPath === workspace || !tree.exists(workspace)) {
    return;
  }
  const manifest = readJson<PackageManifest>(tree, workspace);
  if (SETTABLE_SECTIONS.every((section) => manifest[section]?.['@cfq/cdk'] === undefined)) {
    return;
  }
  const held: string[] = [];
  for (const name of ADDED_PACKAGES) {
    for (const section of SETTABLE_SECTIONS) {
      const spec: unknown = manifest[section]?.[name];
      if (spec !== undefined && spec !== source.urls[name]) {
        held.push(`"${name}" as ${showSpec(spec)} in ${section}`);
      }
    }
  }
  if (held.length > 0) {
    logger.warn(
      `${workspace} lists ${held.join(' and ')}. This generator writes only ${manifestPath}, so the entries of ${workspace} stay as they are, and the project may load two releases of these packages: the ones listed in ${workspace} and the ones of ${source.label}, which this run uses. Edit the entries in ${workspace} to match ${source.label}, or remove them there.`,
    );
  }
}

/** A package.json that was read, with its path. */
interface ReadManifest {
  readonly path: string;
  readonly manifest: PackageManifest;
}

/**
 * One entry for a package: the file that holds it, the section, and the spec as the file holds it. The
 * manifest types say that a spec is a string, but nothing checked what the file contains, so whatever reads
 * `spec` checks its type first.
 */
interface Listing {
  readonly path: string;
  readonly section: (typeof LISTING_SECTIONS)[number];
  readonly spec: unknown;
}

/** Every entry for `name` in the package.json files, in file order and section order. */
function listingsOf(manifests: readonly ReadManifest[], name: string): Listing[] {
  const listings: Listing[] = [];
  for (const { path, manifest } of manifests) {
    for (const section of LISTING_SECTIONS) {
      const spec: unknown = manifest[section]?.[name];
      if (spec !== undefined) {
        listings.push({ path, section, spec });
      }
    }
  }
  return listings;
}

/**
 * Warns about the entries of one package.json for a peer dependency whose specs reach below the floor of the
 * expected range. This is a floor check: it compares the lowest version that a spec allows with the lowest
 * version of the range, so `^3.0.0` against `^2.278.0` draws no warning. A file that lists a package in more
 * than one section has no single entry that every package manager installs (npm takes the devDependencies
 * spec over the dependencies one), so each entry that is below the floor draws a warning that names its
 * spec, and an entry that meets the floor does not clear the others. An entry that this generator cannot read
 * as a version, such as a URL, a tag, a `workspace:` spec or a value that is not a string, draws a warning
 * that it could not compare it when no entry of the file that can be read meets the floor: a peer that
 * nothing in the file shows to be met is not passed over without a word.
 */
function warnAboutListedPeer(
  peer: { name: string; range: string; owners: string },
  listings: readonly Listing[],
): void {
  const floor = lowestVersion(peer.range);
  if (floor === undefined) {
    return;
  }
  const verdicts = listings.map((listing) => ({
    listing,
    lowest: typeof listing.spec === 'string' ? lowestVersion(listing.spec) : undefined,
  }));
  const meets = verdicts.some(({ lowest }) => lowest !== undefined && atLeast(lowest, floor));
  const head = `"${peer.name}" ${peer.range} is a peer dependency of ${peer.owners} ${RANGE_SOURCE}`;
  for (const { listing, lowest } of verdicts) {
    const entry = `${listing.path} lists it as ${showSpec(listing.spec)} in ${listing.section}`;
    if (lowest === undefined) {
      if (!meets) {
        logger.warn(
          `${head}, and ${entry}. This generator cannot compare that spec with ${peer.range}, so it cannot tell whether the entry meets that floor.`,
        );
      }
    } else if (!atLeast(lowest, floor)) {
      logger.warn(
        `${head}, and ${entry}, which allows versions below that floor. Raise the entry with your package manager; this generator does not change peer dependencies.`,
      );
    }
  }
}

/**
 * Warns about each peer dependency that neither the package.json the dependencies went into nor the
 * workspace package.json lists, and about each one that the nearest of them lists below its range. The
 * nearest file is the one that received the dependencies when it lists the peer in any section, and the
 * workspace one when it does not: a project takes its own entry before the workspace's, so an entry of the
 * workspace file that the project's own entry replaces is not the version the project gets. A package the
 * workspace root lists is visible to a project below it, so it is not missing. Nothing is added or
 * changed: a peer's version is the application's choice.
 */
function warnAboutPeers(tree: Tree, manifestPath: string, withCdk: boolean): void {
  const paths = manifestPath === 'package.json' ? [manifestPath] : [manifestPath, 'package.json'];
  const manifests = paths
    .filter((path) => tree.exists(path))
    .map((path) => ({ path, manifest: readJson<PackageManifest>(tree, path) }));
  const verb = paths.length > 1 ? 'do' : 'does';
  for (const peer of expectedPeers(withCdk)) {
    const nearest = manifests
      .map((one) => listingsOf([one], peer.name))
      .find((listings) => listings.length > 0);
    if (nearest !== undefined) {
      warnAboutListedPeer(peer, nearest);
    } else {
      logger.warn(
        `"${peer.name}" ${peer.range} is a peer dependency of ${peer.owners} ${RANGE_SOURCE}, and ${paths.join(' and ')} ${verb} not list it. Add it with your package manager; this generator does not add peer dependencies.`,
      );
    }
  }
}

/**
 * Adds `@cfq/core`, and `@cfq/cdk` unless `withCdk` is false, to the dependencies of one package.json as
 * the URLs of the npm tarballs attached to one GitHub Release, or, with `checkout`, as `file:` entries for
 * the tarballs that a checkout of this repository built. That file is the project's own
 * package.json when the workspace's package manager installs it as a workspace member, and the
 * workspace package.json in every other case; one log line names the file and says why. An entry that
 * already holds the URL is left alone, so a second run with the same options changes nothing and starts
 * no install. An existing entry in dependencies or devDependencies is set where it is. A package that
 * only peerDependencies or optionalDependencies list is left as it is, with a warning, and gets no
 * second entry. Peer dependencies are never added or changed: the generator warns about each one that is
 * missing and about each one that is listed below its range.
 */
export async function initGenerator(
  tree: Tree,
  options: InitGeneratorSchema,
): Promise<GeneratorCallback> {
  const withCdk = options.withCdk ?? true;
  const source = sourceOf(options, withCdk);
  const project = readExistingProject(tree, options.project);

  const choice = await chooseManifest(tree, project.root);
  const manifestPath = choice.path;
  logger.info(`Using ${manifestPath} for the dependencies: ${choice.reason}.`);
  const assets: Record<string, string> = { '@cfq/core': source.urls['@cfq/core'] };
  if (withCdk) {
    assets['@cfq/cdk'] = source.urls['@cfq/cdk'];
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
  if (!withCdk) {
    warnAboutLeftCdk(tree, manifestPath, source);
  }
  warnAboutPeers(tree, manifestPath, withCdk);
  await formatFiles(tree);

  // installPackagesTask looks at the workspace package.json only, so it is told to install when only a
  // project's own package.json changed.
  return changes.length > 0 ? () => installPackagesTask(tree, true) : () => undefined;
}

export default initGenerator;
