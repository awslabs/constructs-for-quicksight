// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { spawnBash } from './support/bash';
import { imageReferenceProblem } from './support/image-rule';

/** An image as GitLab admits it, for `image:` and for a `services:` entry: a string reference, or an object whose `name` is the reference. */
type JobImage = string | { readonly name: string; readonly [key: string]: unknown };

interface Job {
  readonly stage?: string;
  readonly image?: JobImage;
  /** The template(s) the job inherits from, by name; GitLab merges them in order and the job's own keys win. */
  readonly extends?: string | string[];
  /** Every service is an image the job pulls too. */
  readonly services?: JobImage[];
  /** `inherit: { default: false }` opts the job out of the `default:` block, its image, services and before_script included; a list names the keys it still takes, so a list without `image` opts the image out. */
  readonly inherit?: { readonly default?: boolean | string[] };
  readonly before_script?: string[];
  readonly script: string[];
  readonly artifacts?: {
    readonly paths: string[];
    readonly when?: string;
  };
  readonly allow_failure?: boolean | { readonly exit_codes: number[] };
  /** `manual` makes the job start only when a person plays it. */
  readonly when?: string;
  readonly variables?: Record<string, string>;
  readonly rules?: unknown[];
  /** A job name, or the object form `{ job, optional?, artifacts? }` GitLab admits beside it. */
  readonly needs?: (string | { readonly job?: string; readonly [key: string]: unknown })[];
  readonly cache?: {
    readonly key?: { readonly files?: string[]; readonly prefix?: string };
    readonly paths?: string[];
  };
  readonly after_script?: string[];
}

interface Pipeline {
  readonly stages: string[];
  readonly default?: {
    readonly image?: JobImage;
    readonly services?: JobImage[];
    readonly before_script?: string[];
    readonly cache?: Job['cache'];
  };
  /** The file's global `image:`, the oldest spelling of a default image; `default:` is the one this file uses. */
  readonly image?: JobImage;
  readonly services?: JobImage[];
  readonly [job: string]: unknown;
}

// `merge: true`: GitLab reads YAML merge keys (`<<: *anchor`, YAML 1.1 semantics) and applies the merged keys to the job;
// the yaml package's default (YAML 1.2) leaves `<<` an ordinary key, which would hide a merged image from every rule below.
const parsePipeline = (source: string): Pipeline => parse(source, { merge: true }) as Pipeline;
const pipeline = parsePipeline(readFileSync(join(__dirname, '..', '.gitlab-ci.yml'), 'utf8'));
const jobNames = [
  'lint',
  'build',
  'test',
  'drift-check',
  'pacmak',
  'jsii-dry',
  'schema-gen-test',
  'schema-drift',
  'schema-refresh',
  'adapter-python',
  'adapter-java',
  'adapter-dotnet',
  'adapter-go',
  'adapter-typescript',
  'adapter-build',
  'cfn-lint',
  'widgets-browser',
  'release-build',
  'smoke-typescript',
  'smoke-python',
  'smoke-java',
  'smoke-dotnet',
  'smoke-go',
  'smoke-compare',
  'dep-audit',
  'secret-scan',
  'sast',
  'dotnet-target-gate',
  'scrub-generic',
];
const smokeJobs = ['smoke-typescript', 'smoke-python', 'smoke-java', 'smoke-dotnet', 'smoke-go'];
const job = (name: string): Job => pipeline[name] as Job;
const rootPackage = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as {
  scripts: Record<string, string>;
};
const smokePackage = JSON.parse(
  readFileSync(join(__dirname, '..', 'smoke', 'package.json'), 'utf8'),
) as { scripts: Record<string, string> };
/** The names of the workspaces that have a `test` script, in the order the root `workspaces` globs list them. */
function testWorkspaceNames(): string[] {
  const rootDir = join(__dirname, '..');
  const globs = (
    JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8')) as {
      workspaces: { packages: string[] };
    }
  ).workspaces.packages;
  const dirs = globs.flatMap((glob) =>
    glob.endsWith('/*')
      ? readdirSync(join(rootDir, glob.slice(0, -2)))
          .sort()
          .map((entry) => `${glob.slice(0, -2)}/${entry}`)
      : [glob],
  );
  const names: string[] = [];
  for (const dir of dirs) {
    const manifest = join(rootDir, dir, 'package.json');
    if (!existsSync(manifest)) continue;
    const pkg = JSON.parse(readFileSync(manifest, 'utf8')) as {
      name: string;
      scripts?: Record<string, string>;
    };
    if (pkg.scripts !== undefined && Object.hasOwn(pkg.scripts, 'test')) names.push(pkg.name);
  }
  return names;
}

/**
 * What is wrong with a test job's script lines (an empty list when the job runs each workspace's suite as its own jest process,
 * one after the other, core first so its coverage report is written before anything can stop the job, with a `set -e` before
 * the loop so the first failing workspace stops the job, and no worker count on the command line: every jest process takes
 * its bound from the shared jest configuration, which the workspaces test reads).
 */
function testJobProblems(script: string[], workspaces: string[]): string[] {
  const problems: string[] = [];
  const text = script.join('\n');
  if (/\bworkspaces\s+run\s+test\b/.test(text)) {
    problems.push('runs every workspace from one command (workspaces run test)');
  }
  if (/--maxWorkers/.test(text)) {
    problems.push('passes a worker count on the command line (the jest configuration holds it)');
  }
  const calls: { workspace: string; at: number }[] = [];
  for (const m of text.matchAll(/\byarn workspace (@cfq\/[\w-]+) test(?=\s|$)/g)) {
    calls.push({ workspace: m[1], at: m.index ?? 0 });
  }
  const loop =
    /(?:^|\n)set -e\n(?:.*\n)*?\s*for w in ([\w -]+); do\s+yarn workspace "@cfq\/\$w" test\s*;?\s*done/.exec(
      text,
    );
  if (loop === null) {
    problems.push('has no loop over the remaining workspaces behind a set -e');
  } else {
    for (const name of loop[1].trim().split(/\s+/)) {
      calls.push({ workspace: `@cfq/${name}`, at: loop.index });
    }
  }
  const ran = calls.map((c) => c.workspace);
  for (const name of workspaces) {
    if (!ran.includes(name)) problems.push(`never runs ${name}`);
  }
  for (const name of new Set(ran)) {
    if (!workspaces.includes(name)) problems.push(`runs ${name}, which has no test script`);
    if (ran.filter((r) => r === name).length > 1) problems.push(`runs ${name} twice`);
  }
  const ordered = [...calls].sort((a, b) => a.at - b.at).map((c) => c.workspace);
  if (ordered[0] !== '@cfq/core') problems.push('does not run @cfq/core first');
  return problems;
}

/** The label the test job prints beside core's line coverage, and the only text its `coverage:` pattern may match. */
const coverageLabel = 'cfq-core-coverage-lines';

/** Whether every `yarn pacmak` among the lines comes after the widgets vendor step (the cdk tarball bundles widgets' assets/vendor, which only that step writes). */
function vendorsBeforePacmak(lines: string[]): boolean {
  const pacmak = lines.findIndex((l) => /^yarn pacmak\b/.test(l));
  const vendor = lines.findIndex((l) => l === 'yarn workspace @cfq/widgets vendor');
  return pacmak >= 0 && vendor >= 0 && vendor < pacmak;
}

/** The comment block the file opens with: every line from the top up to the first one that is not a comment. */
const headerComment = readFileSync(join(__dirname, '..', '.gitlab-ci.yml'), 'utf8')
  .split('\n')
  .reduce<{ lines: string[]; done: boolean }>(
    (header, line) =>
      header.done || !line.startsWith('#')
        ? { ...header, done: true }
        : { ...header, lines: [...header.lines, line] },
    { lines: [], done: false },
  )
  .lines.join('\n');

/**
 * GitLab's reserved global keywords: a top-level key that is one of these is configuration, a key starting with `.` is a
 * hidden template (never run; a job reaches it through `extends:`), and EVERY other top-level key is a job (GitLab's own
 * rule for the file). The list is GitLab's and moves with its versions; a keyword GitLab adds later
 * reads as a job here, which fails on no image or on an image under the rule, never silently, so
 * the list is extended in the same commit that adopts the keyword.
 */
const GLOBAL_KEYWORDS = new Set([
  'default',
  'include',
  'stages',
  'variables',
  'workflow',
  'spec',
  'image',
  'services',
  'cache',
  'before_script',
  'after_script',
]);
const isJobName = (name: string): boolean => !GLOBAL_KEYWORDS.has(name) && !name.startsWith('.');
/** Every top-level key that is not a reserved global keyword or a hidden template, read as a job. */
const jobEntries = (file: Pipeline = pipeline): [string, Job][] =>
  Object.entries(file)
    .filter(([name]) => isJobName(name))
    .map(([name, value]) => [name, value as Job]);

// The ONE image rule for every job of the file is test/support/image-rule.ts, the rule test/github-actions.test.ts reads over the
// workflows too: a digest-pinned reference on public.ecr.aws, or the one named exception, the .NET SDK image on MCR.

/** An image reference as written: a string is the reference, an `image: { name }` object is read for its name, `undefined` means none was written here, anything else is an unrecognized shape and FAILS. */
function imageName(image: unknown, where: string): string | undefined {
  if (image === undefined) return undefined; // none of its own at this level; the caller resolves the inherited one
  if (typeof image === 'string') return image;
  if (
    typeof image === 'object' &&
    image !== null &&
    typeof (image as { name?: unknown }).name === 'string'
  ) {
    return (image as { name: string }).name;
  }
  throw new Error(`${where}: unrecognized image shape ${JSON.stringify(image)}`);
}

/** The templates a job `extends:`, in GitLab's merge order (a later template's keys override an earlier one's). */
function templatesOf(j: Job): string[] {
  return j.extends === undefined ? [] : Array.isArray(j.extends) ? j.extends : [j.extends];
}

/**
 * The `variables:` a job runs with: GitLab merges the hashes of its `extends:` templates in list order and the job's own
 * hash wins, key by key (unlike the keywords above, which a later level replaces whole).
 */
function effectiveVariables(
  file: Pipeline,
  name: string,
  seen: string[] = [],
): Record<string, string> {
  const j = lookup(file, name, seen);
  const merged: Record<string, string> = {};
  for (const template of templatesOf(j)) {
    Object.assign(merged, effectiveVariables(file, template, [...seen, name]));
  }
  return Object.assign(merged, j.variables);
}

/** The job or template named `name`, or an error naming a template the file lacks or a cycle of `extends:`. */
function lookup(file: Pipeline, name: string, seen: string[]): Job {
  const j = file[name] as Job | undefined;
  if (j === undefined || typeof j !== 'object')
    throw new Error(`${name}: extends a job or template the file does not define`);
  if (seen.includes(name))
    throw new Error(`${name}: extends cycle through ${[...seen, name].join(' -> ')}`);
  return j;
}

/**
 * What the job or template writes for a keyword, or takes through its `extends:` list, and NOTHING from `default:`:
 * `pick` reads the keyword at one level, the walk tries the level itself, then the listed templates LAST TO FIRST (GitLab
 * merges an `extends:` list in order, so a later template's key wins and a template that writes none passes the walk on
 * to the one before it), and `undefined` means no level wrote it. The `default:` block and the global keyword are applied
 * ONCE, by the caller, at the top level (applying them inside the walk let a template with no image of its own answer
 * with the default and hide the image of the template listed before it).
 */
function walk<T>(
  file: Pipeline,
  name: string,
  pick: (j: Job, where: string) => T | undefined,
  seen: string[] = [],
): T | undefined {
  const j = lookup(file, name, seen);
  const own = pick(j, name);
  if (own !== undefined) return own;
  for (const template of [...templatesOf(j)].reverse()) {
    const inherited = walk(file, template, pick, [...seen, name]);
    if (inherited !== undefined) return inherited;
  }
  return undefined;
}

/**
 * True when the job takes `key` from the `default:` block: the `inherit.default` setting is read at the
 * job or, failing that, at the last template that writes one, and the job inherits the key when the setting is absent, `true`,
 * or a list that contains the key; `false`, or a list without the key, opts that key out. The same answer governs the file's
 * global `image:` and `services:`, which GitLab folds into `default:`, so an opted-out job takes neither.
 */
function inheritsDefaultKey(
  file: Pipeline,
  name: string,
  key: 'image' | 'services' | 'before_script',
): boolean {
  const setting = walk(file, name, (j) => j.inherit?.default);
  if (setting === undefined || setting === true) return true;
  if (setting === false) return false;
  return setting.includes(key);
}

/**
 * The image the job RUNS ON: its own `image`,
 * else the image of the templates it `extends:` (the walk above), else, applied once, the `default:` block's image, else the
 * file's global `image:`, EXCEPT that a job which opts its image out (`inherit: { default: false }`, or a list without `image`)
 * takes neither and its image is ABSENT; `undefined` when none of those is written, which GitLab fills with the runner's default image, an unpinned one,
 * so the caller FAILS on it. A job or template that names a template the file lacks, or a cycle of `extends:`, is refused
 * by name.
 */
function effectiveImage(file: Pipeline, name: string): string | undefined {
  const found = walk(file, name, (j, where) => imageName(j.image, where));
  if (found !== undefined || !inheritsDefaultKey(file, name, 'image')) return found;
  return imageName(file.default?.image, 'default') ?? imageName(file.image, 'image');
}

/** The images of the job's `services:` entries, as the job pulls them: its own list, else the templates' (last to first), else, once and unless the job opts its services out, `default.services`, else the global `services:`, else none. */
function effectiveServices(file: Pipeline, name: string): string[] {
  const read = (services: JobImage[] | undefined, where: string): string[] | undefined =>
    services === undefined
      ? undefined
      : services.map((service, i) => imageName(service, `${where} services[${i}]`)!);
  const found = walk(file, name, (j, where) => read(j.services, where));
  if (found !== undefined || !inheritsDefaultKey(file, name, 'services')) return found ?? [];
  return read(file.default?.services, 'default') ?? read(file.services, 'services') ?? [];
}

/** The job's before_script as it runs: its own, else the templates' (last to first), else, once and unless the job opts its before_script out, `default.before_script`, else none. */
function effectiveBeforeScript(file: Pipeline, name: string): string[] {
  const found = walk(file, name, (j) => j.before_script);
  if (found !== undefined || !inheritsDefaultKey(file, name, 'before_script')) return found ?? [];
  return file.default?.before_script ?? [];
}

/** Refuses a reference that is neither a digest-pinned public.ecr.aws reference nor the MCR .NET SDK exception. */
function checkImageReference(reference: string, where: string): void {
  const problem = imageReferenceProblem(reference);
  if (problem !== undefined) throw new Error(`${where}: ${problem}`);
}

describe('.gitlab-ci.yml', () => {
  test.each(jobNames)('defines job %s with a script and a known stage', (name) => {
    expect(job(name)).toBeDefined();
    expect(Array.isArray(job(name).script)).toBe(true);
    expect(job(name).script.length).toBeGreaterThan(0);
    expect(pipeline.stages).toContain(job(name).stage);
  });

  test('every job runs on an EFFECTIVE image that is a digest-pinned public.ecr.aws reference or the one MCR exception, every services image is one too, and no job runs on an absent image', () => {
    // Over EVERY job in the file, not only the first few: a job appended later with an image of its
    // own (`adapter-python` on the default Node image, `adapter-go` on
    // `public.ecr.aws/docker/library/golang:1.26@sha256:...`, the Java job, and the .NET job on the
    // one MCR exception) is held to the same rule the moment it lands, so a tag-only image, a bare
    // Docker Hub reference or another registry anywhere in the pipeline is red here, as is an image
    // whose shape the reader does not recognize. The read is the job's EFFECTIVE image (its own,
    // else the templates it extends, else default.image, else the global image:), so a job that
    // names no image of its own is judged on the one it inherits and never read as "no image,
    // nothing to check"; every `services:` image is judged too (the `widgets-browser` job runs
    // Chrome as a `services:` container from a non-official public.ecr.aws image under its
    // publisher's alias, so that entry is what this loop reads); and a job whose effective image is
    // ABSENT, which GitLab would run on the runner's default, unpinned image, is red.
    const jobs = jobEntries();
    expect(jobs.length).toBeGreaterThanOrEqual(jobNames.length);
    for (const [name] of jobs) {
      const reference = effectiveImage(pipeline, name);
      expect([name, reference !== undefined]).toEqual([name, true]);
      expect(() => checkImageReference(reference!, name)).not.toThrow();
      for (const service of effectiveServices(pipeline, name)) {
        expect(() => checkImageReference(service, `${name} services`)).not.toThrow();
      }
    }
    // The default image is what most jobs resolve to; it is read on its own too, so a default that drifts is named as such.
    expect(() =>
      checkImageReference(imageName(pipeline.default?.image, 'default')!, 'default'),
    ).not.toThrow();
  });

  test('the effective image resolves through extends, default and the global image, reads services, and is absent when nothing is written', () => {
    // The inheritance shapes, each on a literal file so a later loosening of effectiveImage or
    // effectiveServices goes red: an own image, one taken through `extends:` (the LAST listed template wins, as GitLab
    // merges them), one inherited from `default:`, one from the global `image:`, a `services:` list of a string and an
    // `{ name }` object, a service list inherited from a template, and a job with no image anywhere, which is ABSENT.
    const digest = 'b'.repeat(64);
    const ref = (name: string): string => `public.ecr.aws/x/${name}@sha256:${digest}`;
    const file: Pipeline = {
      stages: ['test'],
      default: { image: ref('default'), before_script: [] },
      '.first': { image: ref('first'), script: ['true'] },
      '.second': { image: ref('second'), services: [ref('template-service')], script: ['true'] },
      '.bare': { script: ['true'] },
      own: { image: ref('own'), script: ['true'] },
      viaOneTemplate: { extends: '.first', script: ['true'] },
      viaTwoTemplates: { extends: ['.first', '.second'], script: ['true'] },
      viaBareTemplate: { extends: '.bare', script: ['true'] },
      viaFirstThenBare: { extends: ['.first', '.bare'], script: ['true'] },
      viaDefault: { script: ['true'] },
      withServices: {
        services: [ref('svc'), { name: ref('svc-object'), alias: 'chrome' }],
        script: ['true'],
      },
      servicesViaTemplate: { extends: '.second', script: ['true'] },
    };
    expect(effectiveImage(file, 'own')).toBe(ref('own'));
    expect(effectiveImage(file, 'viaOneTemplate')).toBe(ref('first'));
    expect(effectiveImage(file, 'viaTwoTemplates')).toBe(ref('second'));
    expect(effectiveImage(file, 'viaBareTemplate')).toBe(ref('default'));
    // A template that writes no image passes the walk on to the one listed before it; the default applies once, at the top
    // (an earlier walk answered with the default from inside `.bare` and lost `.first`'s image).
    expect(effectiveImage(file, 'viaFirstThenBare')).toBe(ref('first'));
    expect(effectiveImage(file, 'viaDefault')).toBe(ref('default'));
    expect(effectiveServices(file, 'withServices')).toEqual([ref('svc'), ref('svc-object')]);
    expect(effectiveServices(file, 'servicesViaTemplate')).toEqual([ref('template-service')]);
    expect(effectiveServices(file, 'own')).toEqual([]);
    expect(jobEntries(file).map(([name]) => name)).toEqual([
      'own',
      'viaOneTemplate',
      'viaTwoTemplates',
      'viaBareTemplate',
      'viaFirstThenBare',
      'viaDefault',
      'withServices',
      'servicesViaTemplate',
    ]);
    const globalOnly: Pipeline = {
      stages: ['test'],
      image: ref('global'),
      orphan: { script: ['true'] },
    };
    expect(effectiveImage(globalOnly, 'orphan')).toBe(ref('global'));
    const nothing: Pipeline = {
      stages: ['test'],
      orphan: { script: ['true'] },
      '.loop': { extends: '.loop', script: ['true'] },
      viaLoop: { extends: '.loop', script: ['true'] },
      viaGhost: { extends: '.ghost', script: ['true'] },
    };
    expect(effectiveImage(nothing, 'orphan')).toBeUndefined();
    expect(() => effectiveImage(nothing, 'viaLoop')).toThrow('extends cycle');
    expect(() => effectiveImage(nothing, 'viaGhost')).toThrow('does not define');
    // A services entry of an unrecognized shape fails like an image of one.
    const badService: Pipeline = {
      stages: ['test'],
      default: { image: ref('default') },
      j: { services: [{ alias: 'x' } as unknown as JobImage], script: ['true'] },
    };
    expect(() => effectiveServices(badService, 'j')).toThrow('unrecognized image shape');
  });

  test('a hidden template is no job, a job with inherit default false has no default image, services or before_script, and an extends list merges in order', () => {
    // One group per rule on a literal file, so a later loosening of jobEntries, walk or
    // inheritsDefaultKey goes red: (1) a `.`-prefixed key with no image of its own is a template, read only when a job extends it,
    // never judged as a job; (2) `inherit: { default: false }`, at the job or on a template it extends, leaves the image ABSENT
    // (the caller then fails on it), the services empty and the before_script empty, while an image the job writes itself stays;
    // (3) an `extends:` list is merged in order, so the last template that writes an image wins and a bare one passes the walk on.
    const digest = 'c'.repeat(64);
    const ref = (name: string): string => `public.ecr.aws/x/${name}@sha256:${digest}`;
    const install = ['yarn install --frozen-lockfile'];
    const file: Pipeline = {
      stages: ['test'],
      default: {
        image: ref('default'),
        services: [ref('default-service')],
        before_script: install,
      },
      '.bare': { script: ['true'] },
      '.first': { image: ref('first'), script: ['true'] },
      '.second': { image: ref('second'), script: ['true'] },
      '.optOut': { inherit: { default: false }, script: ['true'] },
      '.optIn': { inherit: { default: true }, script: ['true'] },
      throughBare: { extends: '.bare', script: ['true'] },
      optedOut: { inherit: { default: false }, script: ['true'] },
      optedOutViaTemplate: { extends: '.optOut', script: ['true'] },
      optedOutThenOptedIn: { extends: ['.optOut', '.optIn'], script: ['true'] },
      optedOutWithOwnImage: { inherit: { default: false }, image: ref('own'), script: ['true'] },
      firstThenSecond: { extends: ['.first', '.second'], script: ['true'] },
      secondThenFirst: { extends: ['.second', '.first'], script: ['true'] },
      firstThenBare: { extends: ['.first', '.bare'], script: ['true'] },
    };
    expect(jobEntries(file).map(([name]) => name)).toEqual([
      'throughBare',
      'optedOut',
      'optedOutViaTemplate',
      'optedOutThenOptedIn',
      'optedOutWithOwnImage',
      'firstThenSecond',
      'secondThenFirst',
      'firstThenBare',
    ]);
    expect(effectiveImage(file, 'throughBare')).toBe(ref('default'));
    expect(effectiveImage(file, 'optedOut')).toBeUndefined();
    expect(effectiveImage(file, 'optedOutViaTemplate')).toBeUndefined();
    expect(effectiveImage(file, 'optedOutThenOptedIn')).toBe(ref('default'));
    expect(effectiveImage(file, 'optedOutWithOwnImage')).toBe(ref('own'));
    expect(effectiveServices(file, 'throughBare')).toEqual([ref('default-service')]);
    expect(effectiveServices(file, 'optedOut')).toEqual([]);
    expect(effectiveBeforeScript(file, 'throughBare')).toEqual(install);
    expect(effectiveBeforeScript(file, 'optedOut')).toEqual([]);
    expect(effectiveBeforeScript(file, 'optedOutViaTemplate')).toEqual([]);
    expect(effectiveImage(file, 'firstThenSecond')).toBe(ref('second'));
    expect(effectiveImage(file, 'secondThenFirst')).toBe(ref('first'));
    expect(effectiveImage(file, 'firstThenBare')).toBe(ref('first'));
  });

  test('a job inherits the image when inherit default is absent, true or a list that contains image, and a list without image leaves it ABSENT', () => {
    // The list form of `inherit: { default }`. The earlier reader opted out on `false`
    // alone, so `inherit: { default: [services] }` kept the default image the job does not take, and the pipeline test above
    // read a pinned image where GitLab runs the runner's unpinned default. Each setting is proven on a literal file: the
    // image is ABSENT (the pipeline test then fails the job) exactly when the list leaves `image` out.
    const digest = 'd'.repeat(64);
    const ref = (name: string): string => `public.ecr.aws/x/${name}@sha256:${digest}`;
    const file: Pipeline = {
      stages: ['test'],
      default: {
        image: ref('default'),
        services: [ref('default-service')],
        before_script: ['yarn install --frozen-lockfile'],
      },
      '.servicesOnly': { inherit: { default: ['services'] }, script: ['true'] },
      absent: { script: ['true'] },
      explicitTrue: { inherit: { default: true }, script: ['true'] },
      listWithImage: { inherit: { default: ['image', 'before_script'] }, script: ['true'] },
      listWithoutImage: { inherit: { default: ['services', 'before_script'] }, script: ['true'] },
      emptyList: { inherit: { default: [] }, script: ['true'] },
      listViaTemplate: { extends: '.servicesOnly', script: ['true'] },
      listWithoutImageOwnImage: {
        inherit: { default: ['services'] },
        image: ref('own'),
        script: ['true'],
      },
    };
    expect(effectiveImage(file, 'absent')).toBe(ref('default'));
    expect(effectiveImage(file, 'explicitTrue')).toBe(ref('default'));
    expect(effectiveImage(file, 'listWithImage')).toBe(ref('default'));
    expect(effectiveImage(file, 'listWithoutImage')).toBeUndefined();
    expect(effectiveImage(file, 'emptyList')).toBeUndefined();
    expect(effectiveImage(file, 'listViaTemplate')).toBeUndefined();
    expect(effectiveImage(file, 'listWithoutImageOwnImage')).toBe(ref('own'));
    // The same list governs the other two keys, each by its own name.
    expect(effectiveServices(file, 'listWithoutImage')).toEqual([ref('default-service')]);
    expect(effectiveServices(file, 'listWithImage')).toEqual([]);
    expect(effectiveBeforeScript(file, 'listWithoutImage')).toEqual([
      'yarn install --frozen-lockfile',
    ]);
    expect(effectiveBeforeScript(file, 'listViaTemplate')).toEqual([]);
  });

  test('the deprecated top-level image: key is folded into default, so an opted-out job takes it no more than default.image', () => {
    // GitLab folds a top-level `image:` into `default:`, so the inherit rule governs it
    // too. A job with `inherit: { default: false }` (or a list without `image`) on a file whose only image is the top-level
    // one has NO image, and the pipeline test above fails it; a job that inherits still takes the top-level image.
    const digest = 'e'.repeat(64);
    const ref = (name: string): string => `public.ecr.aws/x/${name}@sha256:${digest}`;
    const file: Pipeline = {
      stages: ['test'],
      image: ref('global'),
      services: [ref('global-service')],
      inherits: { script: ['true'] },
      optedOut: { inherit: { default: false }, script: ['true'] },
      optedOutByList: { inherit: { default: ['services'] }, script: ['true'] },
      optedOutWithOwnImage: { inherit: { default: false }, image: ref('own'), script: ['true'] },
    };
    expect(effectiveImage(file, 'inherits')).toBe(ref('global'));
    expect(effectiveImage(file, 'optedOut')).toBeUndefined();
    expect(effectiveImage(file, 'optedOutByList')).toBeUndefined();
    expect(effectiveImage(file, 'optedOutWithOwnImage')).toBe(ref('own'));
    expect(effectiveServices(file, 'inherits')).toEqual([ref('global-service')]);
    expect(effectiveServices(file, 'optedOut')).toEqual([]);
    expect(effectiveServices(file, 'optedOutByList')).toEqual([ref('global-service')]);
  });

  test('the image reader fails on a tag-only image, a Docker Hub or other-registry reference, another MCR image and an unrecognized shape', () => {
    // The refusals the rule above rests on, each proven on a literal so a later loosening of the two patterns or of
    // imageName goes red; the digest is a placeholder of the right length, the shape is what is under test.
    const digest = 'a'.repeat(64);
    expect(() =>
      checkImageReference(
        `public.ecr.aws/docker/library/node:22.22.3-bookworm@sha256:${digest}`,
        'ok',
      ),
    ).not.toThrow();
    expect(() =>
      checkImageReference(`public.ecr.aws/docker/library/golang:1.22@sha256:${digest}`, 'ok'),
    ).not.toThrow();
    expect(() =>
      checkImageReference(`public.ecr.aws/jsii/superchain@sha256:${digest}`, 'ok'),
    ).not.toThrow();
    expect(() =>
      checkImageReference(`mcr.microsoft.com/dotnet/sdk:8.0@sha256:${digest}`, 'ok'),
    ).not.toThrow();
    expect(() =>
      checkImageReference('public.ecr.aws/docker/library/node:22.22.3-bookworm', 'tag only'),
    ).toThrow('not a digest-pinned');
    expect(() => checkImageReference(`golang:1.22@sha256:${digest}`, 'docker hub')).toThrow(
      'not a digest-pinned',
    );
    expect(() =>
      checkImageReference(`docker.io/library/golang:1.22@sha256:${digest}`, 'docker hub'),
    ).toThrow('not a digest-pinned');
    expect(() => checkImageReference(`ghcr.io/x/y@sha256:${digest}`, 'other registry')).toThrow(
      'not a digest-pinned',
    );
    expect(() =>
      checkImageReference(
        `mcr.microsoft.com/dotnet/runtime:8.0@sha256:${digest}`,
        'another MCR image',
      ),
    ).toThrow('not a digest-pinned');
    expect(
      imageName({ name: `public.ecr.aws/x/y@sha256:${digest}`, entrypoint: [''] }, 'object'),
    ).toBe(`public.ecr.aws/x/y@sha256:${digest}`);
    expect(imageName(undefined, 'none written here')).toBeUndefined();
    expect(() => imageName({ entrypoint: [''] }, 'nameless object')).toThrow(
      'unrecognized image shape',
    );
    expect(() => imageName(42, 'number')).toThrow('unrecognized image shape');
  });

  test('installs with a frozen lockfile before every job', () => {
    // Over every job's EFFECTIVE before_script, resolved the way its image is (its own, else the templates', else the
    // default block's unless the job opts out with `inherit: { default: false }`), so a job
    // that overrides before_script or opts out of the default and installs nothing frozen is red, not skipped. A job whose
    // frozen install is its own script line writes a before_script of its own.
    expect(frozenInstallViolations(pipeline)).toEqual([]);
    expect(pipeline.default?.before_script?.join('\n')).toContain('yarn install --frozen-lockfile');
  });

  /**
   * The jobs whose effective before_script lacks the frozen yarn install. A job that runs no yarn, npm, npx or node at all
   * (its effective before_script and script hold none of those words, as the adapter jobs on the Maven, .NET SDK and Go
   * images) has nothing to install and is exempt; a job that runs one of them without the frozen yarn install stays a violation.
   */
  function frozenInstallViolations(file: Pipeline): string[] {
    return jobEntries(file)
      .map(([name]) => name)
      .filter((name) => {
        const lines = [
          ...effectiveBeforeScript(file, name),
          ...(walk(file, name, (j) => j.script) ?? []),
        ];
        // The same word list as the adapter row: a job that runs npm, npx or node has dependencies to install as much as one that runs yarn.
        if (!lines.some((line) => /\b(yarn|npm|npx|node)\b/.test(line))) return false;
        return !effectiveBeforeScript(file, name)
          .join('\n')
          .includes('yarn install --frozen-lockfile');
      });
  }

  test('the frozen-install rule exempts a job that runs no yarn and still fails a job that runs yarn without the flag (planted controls)', () => {
    const planted = parsePipeline(
      [
        'stages: [test]',
        'default:',
        '  before_script: [yarn install --frozen-lockfile]',
        'inherits: { stage: test, script: [yarn test] }',
        'noYarn:',
        '  stage: test',
        '  inherit: { default: false }',
        '  script: [mvn test]',
        'yarnNoFlag:',
        '  stage: test',
        '  inherit: { default: false }',
        '  script: [yarn test]',
        'yarnOwnInstall:',
        '  stage: test',
        '  inherit: { default: false }',
        '  before_script: [yarn install --frozen-lockfile]',
        '  script: [yarn test]',
        'yarnLooseInstall:',
        '  stage: test',
        '  inherit: { default: false }',
        '  before_script: [yarn install]',
        '  script: [echo ok]',
        'npmNoInstall:',
        '  stage: test',
        '  inherit: { default: false }',
        '  script: [npm test]',
        'nodeNoInstall:',
        '  stage: test',
        '  inherit: { default: false }',
        '  script: [node build.js]',
        '',
      ].join('\n'),
    );
    expect(frozenInstallViolations(planted)).toEqual([
      'yarnNoFlag',
      'yarnLooseInstall',
      'npmNoInstall',
      'nodeNoInstall',
    ]);
  });

  describe('the adapter jobs', () => {
    const adapterJobs = ['adapter-java', 'adapter-dotnet', 'adapter-go'];

    test('adapters is a stage after package, and each adapter job runs there over the pacmak artifact', () => {
      expect(pipeline.stages).toContain('adapters');
      expect(pipeline.stages.indexOf('adapters')).toBeGreaterThan(
        pipeline.stages.indexOf('package'),
      );
      for (const name of adapterJobs) {
        expect([name, job(name).stage]).toEqual([name, 'adapters']);
        expect([name, job(name).needs]).toEqual([name, ['pacmak']]);
      }
    });

    test('each adapter job opts out of the default block, runs no yarn and is interruptible', () => {
      for (const name of adapterJobs) {
        const j = job(name);
        expect([name, j.inherit]).toEqual([name, { default: false }]);
        expect([name, (j as { interruptible?: boolean }).interruptible]).toEqual([name, true]);
        expect(effectiveBeforeScript(pipeline, name)).toEqual([]);
        expect([name, j.script.some((line) => /\byarn\b|\bnode\b|\bnpm\b/.test(line))]).toEqual([
          name,
          false,
        ]);
      }
    });

    test('each adapter job reads the core version with node-free shell from the committed package.json and checks the pacmak artifact is present', () => {
      for (const name of adapterJobs) {
        const script = job(name).script.join('\n');
        expect(script).toContain('CORE_VERSION');
        expect(script).toContain('packages/core/package.json');
        expect(script).toContain('test -d "packages/core/dist"');
        // The version comes from the top-level `"version"` line, taken with sed; `grep -m1` would return the first line that
        // merely contains the word, which a nested key or a description can precede.
        expect(script).not.toMatch(/grep -m1/);
      }
    });

    test('the images are the Maven and Go images on public.ecr.aws and the .NET SDK on MCR, each by digest', () => {
      expect(effectiveImage(pipeline, 'adapter-java')).toMatch(
        /^public\.ecr\.aws\/docker\/library\/maven:3\.9-eclipse-temurin-17@sha256:[0-9a-f]{64}$/,
      );
      expect(effectiveImage(pipeline, 'adapter-dotnet')).toMatch(
        /^mcr\.microsoft\.com\/dotnet\/sdk:8\.0@sha256:[0-9a-f]{64}$/,
      );
      expect(effectiveImage(pipeline, 'adapter-go')).toMatch(
        /^public\.ecr\.aws\/docker\/library\/golang:1\.26@sha256:[0-9a-f]{64}$/,
      );
    });

    test('each adapter job caches its package manager under the project cache directory, and the Java and .NET jobs keep their reports when they fail', () => {
      expect(job('adapter-java').cache?.paths).toEqual(['.cache/m2']);
      expect(job('adapter-dotnet').cache?.paths).toEqual(['.cache/nuget']);
      expect(job('adapter-go').cache?.paths).toEqual(['.cache/gomod']);
      for (const name of ['adapter-java', 'adapter-dotnet']) {
        expect([name, job(name).artifacts?.when]).toEqual([name, 'always']);
      }
    });

    test('the Go job loops over the three modules with the absolute cfqcore replace, tidy, vet and test', () => {
      const script = job('adapter-go').script.join('\n');
      expect(script).toContain('for m in cfqwire cfq-gorm cfq-ent');
      expect(script).toContain(
        'go mod edit -replace "github.com/awslabs/constructs-for-quicksight-go/cfqcore=$CI_PROJECT_DIR/packages/core/dist/go/cfqcore"',
      );
      expect(script).toContain('go mod tidy');
      expect(script).toContain('go vet ./...');
      expect(script).toContain('go test ./...');
    });

    test('the Java and .NET jobs run the install and test commands their READMEs document, each on one line', () => {
      const java = job('adapter-java').script;
      expect(java.some((l) => l.startsWith('mvn -q install:install-file '))).toBe(true);
      expect(java.some((l) => l.includes('-Dcfq.core.version="${CORE_VERSION}" test'))).toBe(true);
      const dotnet = job('adapter-dotnet').script;
      expect(dotnet.some((l) => l.startsWith('dotnet nuget list source --configfile '))).toBe(true);
      expect(
        dotnet.some(
          (l) =>
            l.startsWith('dotnet test adapters/dotnet/Cfq.EfCore/Cfq.EfCore.sln ') &&
            !l.includes('\n'),
        ),
      ).toBe(true);
    });
  });

  test('the root scripts are what the jobs run', () => {
    expect(job('lint').script).toContain('yarn lint');
    expect(job('build').script).toContain('yarn build');
    // The test job spells `yarn test` out (the root jest run, then every workspace's test script, one workspace and one jest
    // process at a time); each jest process takes its worker count from the jest configuration. The next rows pin that shape.
    expect(job('test').script).toContain('./node_modules/.bin/jest --config jest.config.js');
    expect(rootPackage.scripts.test).toBe(
      'jest --config jest.config.js && yarn workspaces run test',
    );
  });

  test('the jobs that may fail are exactly the two manual jobs; every other job fails the pipeline', () => {
    // schema-refresh and release-build are manual, and a manual job written inside `rules:` blocks the pipeline unless it
    // may fail. Read over every job of the file, so a job that gains `allow_failure` later is named here or fails this row.
    const allowed: Record<string, Job['allow_failure']> = {
      'schema-refresh': true,
      'release-build': true,
    };
    for (const [name, j] of jobEntries()) {
      // Read the way GitLab resolves it: the job's own key, else a template's through extends:, and every rules[] entry
      // can carry its own allow_failure, which this row refuses on any job.
      expect([name, walk(pipeline, name, (x) => x.allow_failure)]).toEqual([name, allowed[name]]);
      const ruleFailure = (j.rules ?? []).filter(
        (rule) => typeof rule === 'object' && rule !== null && 'allow_failure' in rule,
      );
      expect([name, ruleFailure]).toEqual([name, []]);
    }
    // Planted controls: a template's allow_failure and a rule-level allow_failure are both seen by the reads above.
    const planted = parsePipeline(
      [
        'stages: [test]',
        '.soft: { allow_failure: true }',
        'viaTemplate: { stage: test, extends: .soft, script: [true] }',
        'viaRule: { stage: test, script: [true], rules: [{ if: $X, allow_failure: true }] }',
        '',
      ].join('\n'),
    );
    expect(walk(planted, 'viaTemplate', (x) => x.allow_failure)).toBe(true);
    expect(
      (planted.viaRule as Job).rules?.filter(
        (r) => typeof r === 'object' && r !== null && 'allow_failure' in r,
      ),
    ).toHaveLength(1);
  });

  test('the test list names every job of the file, so a new job gets its rows the moment it lands', () => {
    expect(
      jobEntries()
        .map(([name]) => name)
        .sort(),
    ).toEqual([...jobNames].sort());
  });

  test('the header comment names every job of the file under its stage', () => {
    // The file's first comment block is its inventory. A job it does not name is one a reader of the header would not
    // know runs; the name is matched as a whole word (`test` is not found inside `schema-gen-test`).
    expect(headerComment.length).toBeGreaterThan(0);
    for (const [name] of jobEntries()) {
      const named = new RegExp(`(^|[^A-Za-z0-9-])${name}([^A-Za-z0-9-]|$)`, 'm').test(
        headerComment,
      );
      expect([name, named]).toEqual([name, true]);
    }
  });

  /**
   * The header's inventory as a stage -> jobs map. The inventory is the run of lines that holds one `stage (job, job, ...)`
   * entry per stage of the file; each stage is looked up as its own word followed by a parenthesis.
   */
  function headerInventory(header: string, stages: string[]): Record<string, string[]> {
    const text = header
      .split('\n')
      .map((line) => line.replace(/^# ?/, ''))
      .join(' ');
    const map: Record<string, string[]> = {};
    for (const stage of stages) {
      const entry = new RegExp(`(?:^|[\\s,])${stage} \\(([^)]*)\\)`).exec(text);
      map[stage] =
        entry === null
          ? []
          : entry[1]
              .split(/,\s*/)
              .filter((s) => s !== '')
              .sort();
    }
    return map;
  }

  test('the header inventory lists every job under exactly the stage the job is written in', () => {
    // A name that appears only in prose, or inside a path, does not count: the inventory is parsed into a stage -> jobs map
    // and compared exactly with the stage each job resolves to.
    const expected: Record<string, string[]> = {};
    for (const stage of pipeline.stages) expected[stage] = [];
    for (const [name] of jobEntries()) {
      const stage = walk(pipeline, name, (j) => j.stage);
      expect([name, stage !== undefined]).toEqual([name, true]);
      expected[stage!].push(name);
    }
    for (const stage of pipeline.stages) expected[stage].sort();
    expect(headerInventory(headerComment, pipeline.stages)).toEqual(expected);
    // Planted controls: a job dropped from its stage, a job under the wrong stage, and a job named only in prose are all different maps.
    const text = [
      '# Stages and their jobs (a path test/x.ts is not a job):',
      '# check (a), build (b, c), test (d)',
      '# prose names d and c',
    ].join('\n');
    expect(headerInventory(text, ['check', 'build', 'test'])).toEqual({
      check: ['a'],
      build: ['b', 'c'],
      test: ['d'],
    });
    expect(headerInventory(text, ['check', 'build', 'test'])).not.toEqual({
      check: ['a'],
      build: ['b'],
      test: ['c', 'd'],
    });
    expect(headerInventory('# test/x.ts reads this comment', ['test'])).toEqual({ test: [] });
  });

  /**
   * The root scripts (`yarn <name>`, with or without `-s`) the given lines run, read in every job that runs at the repository
   * root (a job whose before_script changes directory, as jsii-dry does, runs another package's scripts). `yarn install`,
   * `yarn workspace` and `yarn workspaces` are yarn's own commands, not scripts.
   */
  function rootScriptsRun(file: Pipeline): [string, string][] {
    const found: [string, string][] = [];
    for (const [name] of jobEntries(file)) {
      if (effectiveBeforeScript(file, name).some((l) => /^cd /.test(l))) continue;
      const lines = [
        ...effectiveBeforeScript(file, name),
        ...(walk(file, name, (j) => j.script) ?? []),
      ];
      for (const line of lines) {
        for (const m of line.matchAll(/\byarn\s+(?:-s\s+)?([A-Za-z][\w:.-]*)/g)) {
          if (!['install', 'workspace', 'workspaces'].includes(m[1])) found.push([name, m[1]]);
        }
      }
    }
    return found;
  }

  /** The scripts of every yarn workspace, by package name, read from the workspace package.json files. */
  const workspaceScripts: Record<string, Record<string, string>> = {};
  for (const dir of [
    ...['packages', 'adapters/typescript'].flatMap((parent) =>
      readdirSync(join(__dirname, '..', parent), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => `${parent}/${entry.name}`),
    ),
    'smoke',
    'tools/parity',
  ]) {
    const file = join(__dirname, '..', dir, 'package.json');
    if (!existsSync(file)) continue;
    const manifest = JSON.parse(readFileSync(file, 'utf8')) as {
      name: string;
      scripts?: Record<string, string>;
    };
    workspaceScripts[manifest.name] = manifest.scripts ?? {};
  }

  /** The `yarn workspace @cfq/<name> [run] <script>` calls of every job, as [job, workspace, script]. */
  function workspaceScriptsRun(file: Pipeline): [string, string, string][] {
    const found: [string, string, string][] = [];
    for (const [name] of jobEntries(file)) {
      const lines = [
        ...effectiveBeforeScript(file, name),
        ...(walk(file, name, (j) => j.script) ?? []),
      ];
      for (const line of lines) {
        for (const m of line.matchAll(
          /\byarn\s+workspace\s+(@cfq\/[\w-]+)\s+(?:run\s+)?([A-Za-z][\w:.-]*)/g,
        )) {
          found.push([name, m[1], m[2]]);
        }
      }
    }
    return found;
  }

  test('every root script a job runs is a script of the root package.json, and every workspace script one of that workspace', () => {
    // `drift-check` runs `yarn gen:rules-table` and `release-build` runs `yarn release:build`: each is a root script, not only
    // a task of packages/core, or the job fails with "Command not found".
    const run = rootScriptsRun(pipeline);
    expect(run.map(([, s]) => s)).toEqual(
      expect.arrayContaining(['gen:rules-table', 'release:build']),
    );
    // Own-property reads: `in` would also accept the prototype names `constructor` and `toString`.
    for (const [name, script] of run) {
      expect([name, script, Object.hasOwn(rootPackage.scripts, script)]).toEqual([
        name,
        script,
        true,
      ]);
    }
    for (const [name, j] of jobEntries()) {
      for (const line of j.script) {
        for (const m of line.matchAll(/\byarn workspace @cfq\/smoke run ([\w:.-]+)/g)) {
          expect([name, m[1], Object.hasOwn(smokePackage.scripts, m[1])]).toEqual([
            name,
            m[1],
            true,
          ]);
        }
      }
    }
    // Every `yarn workspace @cfq/<name> <script>` line of every job names a script of that workspace's own package.json.
    const workspaceCalls = workspaceScriptsRun(pipeline);
    expect(workspaceCalls.length).toBeGreaterThan(0);
    expect(workspaceCalls.map(([, workspace]) => workspace)).toEqual(
      expect.arrayContaining([
        '@cfq/widgets',
        '@cfq/cdk',
        '@cfq/schema-gen',
        '@cfq/adapter-common',
      ]),
    );
    for (const [name, workspace, script] of workspaceCalls) {
      const scripts = workspaceScripts[workspace];
      expect([name, workspace, scripts !== undefined]).toEqual([name, workspace, true]);
      expect([name, workspace, script, Object.hasOwn(scripts, script)]).toEqual([
        name,
        workspace,
        script,
        true,
      ]);
    }
    // Planted controls: a script the workspace does not define, a prototype name and an unknown workspace are all found.
    const plantedCalls = parsePipeline(
      [
        'stages: [test]',
        'a: { stage: test, script: [yarn workspace @cfq/core no-such-script] }',
        'b: { stage: test, script: [yarn workspace @cfq/core run constructor] }',
        '',
      ].join('\n'),
    );
    const plantedProblems = workspaceScriptsRun(plantedCalls).filter(
      ([, workspace, script]) => !Object.hasOwn(workspaceScripts[workspace] ?? {}, script),
    );
    expect(plantedProblems.map(([, , script]) => script)).toEqual([
      'no-such-script',
      'constructor',
    ]);
    // The root `gen:rules-table` reaches the core task, whose script file is committed.
    expect(rootPackage.scripts['gen:rules-table']).toBe('yarn workspace @cfq/core gen:rules-table');
    expect(existsSync(join(__dirname, '..', 'packages', 'core', 'scripts', 'rules-table.js'))).toBe(
      true,
    );
    const corePackage = JSON.parse(
      readFileSync(join(__dirname, '..', 'packages', 'core', 'package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };
    expect(corePackage.scripts['gen:rules-table']).toBeDefined();
    // Planted control: a script no package.json defines is found.
    const planted = parsePipeline(
      [
        'stages: [test]',
        'runs: { stage: test, script: [yarn -s no-such-script, yarn install] }',
        '',
      ].join('\n'),
    );
    expect(rootScriptsRun(planted)).toEqual([['runs', 'no-such-script']]);
  });

  test('release-build is manual on the default branch, may fail so it never blocks a pipeline, needs nothing and packages on the superchain image', () => {
    const j = job('release-build');
    expect(j.stage).toBe('package');
    expect(j.needs).toEqual([]);
    expect(j.allow_failure).toBe(true);
    expect(j.when).toBeUndefined();
    // A schedule pipeline on the default branch must not offer it: only the audit jobs respond to a schedule.
    expect(j.rules).toEqual([
      { if: '$CI_PIPELINE_SOURCE == "schedule"', when: 'never' },
      { if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH', when: 'manual' },
    ]);
    expect(imageName(j.image, 'release-build')).toContain('public.ecr.aws/jsii/superchain:');
    expect(j.script).toEqual(['yarn release:build']);
    expect(j.artifacts?.paths).toEqual(['packages/core/dist/', 'packages/cdk/dist/']);
    // No job lists it in needs: a manual job that has not run would hold its dependents.
    for (const [name] of jobEntries()) {
      const needs = (walk(pipeline, name, (x) => x.needs) ?? []).map((n) =>
        typeof n === 'string' ? n : n.job,
      );
      expect([name, needs.includes('release-build')]).toEqual([name, false]);
    }
  });

  test('the test job is the one that runs core, carries its coverage report even when it fails, and no other job runs core twice', () => {
    const j = job('test');
    expect(j.stage).toBe('test');
    expect(j.needs).toEqual(['build']);
    // The same runs as the root `yarn test` script, in the same order, behind the widgets vendor step. Each jest process is
    // bounded to an integer worker count (jest's default is one worker per core less one: an out-of-memory kill on a large
    // runner), and the bound lives in the jest configuration the local run reads too (test/workspaces.test.ts), so no line
    // here carries a flag. The workspaces run one at a time, as their own jest processes, and the pod asks for more memory
    // than the runner's default. The line directly after core's suite prints core's coverage figure under a label the
    // `coverage:` pattern reads, found by that label and not by its position.
    const printAt = j.script.findIndex((l) => l.includes(coverageLabel));
    const coreAt = j.script.indexOf('yarn workspace @cfq/core test');
    expect(coreAt).toBe(2);
    expect(printAt).toBe(coreAt + 1);
    expect(j.script.filter((l) => !l.includes(coverageLabel)).slice(0, 4)).toEqual([
      'yarn workspace @cfq/widgets vendor',
      './node_modules/.bin/jest --config jest.config.js',
      'yarn workspace @cfq/core test',
      'yarn workspace @cfq/cdk test',
    ]);
    expect(j.script).toHaveLength(6);
    expect(rootPackage.scripts.test).toBe(
      'jest --config jest.config.js && yarn workspaces run test',
    );
    expect(j.script.some((l) => /--maxWorkers/.test(l))).toBe(false);
    expect(j.variables).toMatchObject({
      KUBERNETES_MEMORY_REQUEST: '6Gi',
      KUBERNETES_MEMORY_LIMIT: '8Gi',
    });
    const workspaces = testWorkspaceNames();
    expect(workspaces.length).toBeGreaterThanOrEqual(12);
    expect(workspaces).toEqual(expect.arrayContaining(['@cfq/core', '@cfq/cdk', '@cfq/widgets']));
    expect(testJobProblems(j.script, workspaces)).toEqual([]);
    // Planted controls: each way of getting this wrong is found.
    // (the coverage print line is left out of these copies: it is not one of the suite runs)
    const real = j.script.filter((l) => !l.includes(coverageLabel));
    const loopAt = real.findIndex((l) => l.includes('for w in'));
    expect(loopAt).toBe(4);
    const head = real.slice(0, 4);
    const mutants: [string, string[]][] = [
      ['one command for every workspace', [...real.slice(0, 2), 'yarn workspaces run test']],
      [
        'a worker count on the command line',
        real.map((l) => l.replace('cdk test', 'cdk test --maxWorkers=2')),
      ],
      ['cdk before core', [real[0], real[1], real[3], real[2], real[4], real[5]]],
      ['a workspace missing from the loop', [...head, real[4].replace(' parity', ''), real[5]]],
      ['no set -e before the loop', [...head, real[4].replace('set -e\n', ''), real[5]]],
      [
        'a worker count in the loop',
        [...head, real[4].replace(' test\n', ' test --maxWorkers=4\n'), real[5]],
      ],
    ];
    for (const [label, script] of mutants) {
      expect([label, testJobProblems(script, workspaces).length > 0]).toEqual([label, true]);
    }
    // The vendor step comes before any line that runs the cdk suites (StaticAssets throws when assets/vendor is absent, and
    // the widgets package's own pretest step, the only other writer of it, runs after cdk).
    const vendor = j.script.indexOf('yarn workspace @cfq/widgets vendor');
    const firstSuite = j.script.findIndex((l) => /yarn workspace @cfq\/c(ore|dk) test/.test(l));
    expect(vendor).toBeGreaterThanOrEqual(0);
    expect(firstSuite).toBeGreaterThan(vendor);
    expect(j.script.some((l) => /\byarn build\b/.test(l))).toBe(false);
    // The report path is the file jest writes: core's jest configuration names the directory and the cobertura reporter.
    const coreJest = (
      JSON.parse(
        readFileSync(join(__dirname, '..', 'packages', 'core', 'package.json'), 'utf8'),
      ) as { jest: { coverageDirectory: string; coverageReporters: string[] } }
    ).jest;
    expect(coreJest.coverageReporters).toContain('cobertura');
    expect(
      (
        j.artifacts as {
          reports?: { coverage_report?: { path?: string } };
        }
      ).reports?.coverage_report?.path,
    ).toBe(`packages/core/${coreJest.coverageDirectory}/cobertura-coverage.xml`);
    // The job prints one coverage table per workspace and GitLab reads the last match of a `coverage:` pattern, so a generic
    // pattern would report another workspace's figure. The job prints core's figure under a unique label, and
    // the pattern matches only that label (the next row runs the line and reads the figure back through the pattern).
    expect(pipeline.coverage).toBeUndefined();
    // No job but `test` runs core's suite.
    for (const [name, other] of jobEntries().filter(([n]) => n !== 'test')) {
      const runsCore = other.script.some((l) => /\byarn workspace @cfq\/core test\b/.test(l));
      expect([name, runsCore]).toEqual([name, false]);
    }
    expect(j.artifacts?.when).toBe('always');
    expect(
      (
        j.artifacts as {
          reports?: { coverage_report?: { coverage_format?: string; path?: string } };
        }
      ).reports?.coverage_report,
    ).toEqual({
      coverage_format: 'cobertura',
      path: 'packages/core/coverage/cobertura-coverage.xml',
    });
  });

  test('the test job prints core coverage under a unique label right after core, and the coverage pattern reads only that label', () => {
    const j = job('test') as Job & { coverage?: string };
    // The print line is found by its label, directly after core's suite, so a workspace that fails later cannot remove it.
    const labelled = j.script.filter((l) => l.includes(coverageLabel));
    expect(labelled).toHaveLength(1);
    const last = labelled[0];
    expect(j.script.indexOf(last)).toBe(j.script.indexOf('yarn workspace @cfq/core test') + 1);
    // An after_script copy covers a failure of core's own suite: same print, and it cannot fail the job.
    const afterCopy = (j.after_script ?? []).filter((l) => l.includes(coverageLabel));
    expect(afterCopy).toHaveLength(1);
    expect(afterCopy[0]).toMatch(/\|\| true$/);
    expect(afterCopy[0]).toContain(last);
    const coreJest = (
      JSON.parse(
        readFileSync(join(__dirname, '..', 'packages', 'core', 'package.json'), 'utf8'),
      ) as { jest: { coverageDirectory: string; coverageReporters: string[] } }
    ).jest;
    // The figure comes from the json-summary reporter's file, which sits beside the Cobertura report in core's coverage directory.
    expect(coreJest.coverageReporters).toContain('json-summary');
    expect(last).toContain(`packages/core/${coreJest.coverageDirectory}/coverage-summary.json`);
    expect(last).toContain(coverageLabel);
    const pattern = j.coverage;
    expect(pattern).toMatch(/^\/.+\/$/);
    expect(pattern).toContain(coverageLabel);
    const reads = new RegExp(pattern!.slice(1, -1));

    // Each line runs in a bash that reads no startup file, as the job's shell does: GitLab Runner pipes the job script to bash and
    // names shell, parallels, virtualbox and ssh as the executors that load a shell profile (https://docs.gitlab.com/runner/shells/,
    // "Shell profile loading"), and this pipeline runs on the Kubernetes executor. spawnBash starts it with --noprofile --norc.
    const run = (summary: string | null): { status: number | null; stdout: string } => {
      const dir = mkdtempSync(join(tmpdir(), 'cfq-coverage-line-'));
      try {
        if (summary !== null) {
          mkdirSync(join(dir, 'packages', 'core', coreJest.coverageDirectory), { recursive: true });
          writeFileSync(
            join(dir, 'packages', 'core', coreJest.coverageDirectory, 'coverage-summary.json'),
            summary,
          );
        }
        const ran = spawnBash(['-c', last], {
          cwd: dir,
          env: { PATH: process.env.PATH ?? '' },
        });
        return { status: ran.status, stdout: ran.stdout };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    // The line, run over a planted summary, prints a line the pattern reads back as the figure.
    const printed = run(JSON.stringify({ total: { lines: { pct: 87.5 } } }));
    expect(printed.status).toBe(0);
    expect(reads.exec(printed.stdout)?.[1]).toBe('87.5');
    expect(reads.exec(run(JSON.stringify({ total: { lines: { pct: 100 } } })).stdout)?.[1]).toBe(
      '100',
    );
    // Nothing else in the job log matches: a jest coverage table of any workspace, the echoed command itself, and a line
    // that names another label.
    const table = [
      'File      | % Stmts | % Branch | % Funcs | % Lines |',
      'All files |   90.12 |     80.5 |    91.3 |   90.12 |',
      ' src/expr |    95.4 |       90 |     100 |    95.4 |',
    ].join('\n');
    expect(reads.test(table)).toBe(false);
    expect(reads.test(`$ ${last}`)).toBe(false);
    expect(reads.test('cfq-cdk-coverage-lines 50%')).toBe(false);
    // Planted controls: a missing summary fails the job (a green job with no figure would hide a dropped reporter), and the
    // generic pattern the job used to avoid does read the table.
    expect(run(null).status).not.toBe(0);
    expect(/All files\s*\|\s*([\d.]+)/.exec(table)?.[1]).toBe('90.12');
    // The after_script copy exits 0 with no summary (core's suite failed before it wrote one) and prints the same line when there is one.
    const dir = mkdtempSync(join(tmpdir(), 'cfq-coverage-after-'));
    try {
      const none = spawnBash(['-c', afterCopy[0]], {
        cwd: dir,
        env: { PATH: process.env.PATH ?? '' },
      });
      expect(none.status).toBe(0);
      expect(none.stdout).toBe('');
      mkdirSync(join(dir, 'packages', 'core', coreJest.coverageDirectory), { recursive: true });
      writeFileSync(
        join(dir, 'packages', 'core', coreJest.coverageDirectory, 'coverage-summary.json'),
        JSON.stringify({ total: { lines: { pct: 61.5 } } }),
      );
      const some = spawnBash(['-c', afterCopy[0]], {
        cwd: dir,
        env: { PATH: process.env.PATH ?? '' },
      });
      expect(some.status).toBe(0);
      expect(reads.exec(some.stdout)?.[1]).toBe('61.5');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('the widgets vendor step runs before yarn pacmak in the pacmak job and in release:build', () => {
    // The cdk tarball bundles @cfq/widgets, whose assets/vendor only the vendor step writes: without it every published
    // artifact ships a widgets package that cannot stage its assets, and the artifact check has nothing to complain about
    // unless it reads the manifest.
    const release = rootPackage.scripts['release:build'].split('&&').map((s) => s.trim());
    expect(vendorsBeforePacmak(release)).toBe(true);
    expect(release.indexOf('yarn build')).toBeLessThan(
      release.indexOf('yarn workspace @cfq/widgets vendor'),
    );
    const pacmak = job('pacmak').script;
    expect(vendorsBeforePacmak(pacmak)).toBe(true);
    expect(pacmak.indexOf('yarn build')).toBeLessThan(
      pacmak.indexOf('yarn workspace @cfq/widgets vendor'),
    );
    // Any other job that runs yarn pacmak by itself carries the same order.
    for (const [name, other] of jobEntries()) {
      if (other.script.some((l) => /^yarn pacmak\b/.test(l))) {
        expect([name, vendorsBeforePacmak(other.script)]).toEqual([name, true]);
      }
    }
    // Planted controls: no vendor step, the step after pacmak, and a vendor step of another workspace.
    expect(vendorsBeforePacmak(['yarn build', 'yarn pacmak'])).toBe(false);
    expect(vendorsBeforePacmak(['yarn pacmak', 'yarn workspace @cfq/widgets vendor'])).toBe(false);
    expect(vendorsBeforePacmak(['yarn workspace @cfq/core vendor', 'yarn pacmak'])).toBe(false);
    expect(vendorsBeforePacmak(['yarn workspace @cfq/widgets vendor', 'yarn pacmak'])).toBe(true);
  });

  describe('the smoke jobs', () => {
    test('smoke is the last stage, the TypeScript job runs on the build artifacts and the four others on the pacmak artifacts and the superchain image', () => {
      expect(pipeline.stages[pipeline.stages.length - 1]).toBe('smoke');
      for (const name of [...smokeJobs, 'smoke-compare']) {
        expect([name, job(name).stage]).toEqual([name, 'smoke']);
      }
      expect(job('smoke-typescript').needs).toEqual(['build']);
      expect(job('smoke-typescript').image).toBeUndefined();
      for (const name of smokeJobs.filter((n) => n !== 'smoke-typescript')) {
        expect([name, job(name).needs]).toEqual([name, ['pacmak']]);
        expect(imageName(job(name).image, name)).toContain('public.ecr.aws/jsii/superchain:');
      }
      expect(job('smoke-compare').needs).toEqual(smokeJobs);
      expect(job('smoke-compare').script[0]).toBe('yarn workspace @cfq/smoke run compare:all');
    });

    test('every smoke job keeps its two outputs as artifacts when it fails, so a failed compare leaves the files to read', () => {
      for (const name of smokeJobs) {
        const lang = name.replace('smoke-', '');
        expect([name, job(name).artifacts?.when]).toEqual([name, 'always']);
        expect([name, job(name).artifacts?.paths]).toEqual([
          name,
          [`smoke/out/${lang}/definition.json`, `smoke/out/${lang}/error-name.json`],
        ]);
      }
    });

    test('smoke-python installs uv through the checked installer, as the other four uv jobs do', () => {
      // The version and the installer's sha256 are the top-level variables (asserted in the uv rows below), not literals of this
      // job; the order download, check, run is asserted for every uv job in the row that lists them.
      const script = job('smoke-python').script;
      expect(script.some((l) => /\bpip3?\s+install\b/.test(l))).toBe(false);
      expect(script).toContain('uv --version');
      expect(script.indexOf('uv --version')).toBeLessThan(
        script.indexOf('yarn workspace @cfq/smoke run smoke:python'),
      );
    });

    test('smoke-go gates on a Go toolchain of 1.22 or later before it runs the program', () => {
      const script = job('smoke-go').script;
      const gate = script.findIndex((l) => l.includes("grep -E 'go1\\.(2[2-9]|[3-9][0-9])\\b'"));
      expect(gate).toBeGreaterThanOrEqual(0);
      expect(script.indexOf('yarn workspace @cfq/smoke run smoke:go')).toBeGreaterThan(gate);
    });
  });

  test('build and drift-check start at once, and pacmak waits for build, lint, test, drift-check, jsii-dry, schema-gen-test and schema-drift', () => {
    // Without `needs:` a job waits for every job of the earlier stages; build and drift-check write `needs: []` so that
    // neither waits for another stage.
    expect(job('build').needs).toEqual([]);
    expect(job('drift-check').needs).toEqual([]);
    // pacmak is the heaviest job (superchain image, Maven and NuGet egress, week-long artifacts),
    // so it waits for the jobs that prove the commit. jsii-dry
    // (the dry compile of the core declarations, a test-stage check) is one of them, so it is on the list too.
    // schema-gen-test and schema-drift are test-stage checks of the same kind. schema-refresh is
    // manual and may never run, and a `needs` entry on a manual job that has not run holds the
    // dependent, so it is never listed.
    // Every entry is the object form with `artifacts: false`: pacmak runs `yarn build` itself, and the build job's lib/ files,
    // written by the runner's helper container, made yarn's bin-link chmod fail with EPERM on the superchain image's user
    // (the first public run). The row pins the shape: the same jobs in the same order, none of them downloading artifacts.
    expect(job('pacmak').needs).toEqual(
      ['build', 'lint', 'test', 'drift-check', 'jsii-dry', 'schema-gen-test', 'schema-drift'].map(
        (name) => ({ job: name, artifacts: false }),
      ),
    );
  });

  test('pacmak restores no artifact before its install, and builds what it packages itself', () => {
    const j = job('pacmak');
    for (const entry of j.needs ?? []) {
      expect(typeof entry).toBe('object');
      expect((entry as { artifacts?: unknown }).artifacts).toBe(false);
    }
    // Nothing the build job writes is read before `yarn build` runs, so dropping the download loses nothing.
    expect(j.script.indexOf('yarn build')).toBeGreaterThanOrEqual(0);
    // The job logs the user it runs as (the template's before_script), so a recurrence is read from the log and not guessed.
    expect(effectiveBeforeScript(pipeline, 'pacmak')).toContain('id');
    // Planted control: the jobs that do restore build's artifacts are the ones on the default Node image, which run as the helper's user.
    expect(
      jobEntries()
        .filter(([, other]) => (other.needs ?? []).some((n) => n === 'build'))
        .map(([name]) => name)
        .sort(),
    ).toEqual(expect.arrayContaining(['lint', 'test']));
  });

  /**
   * Whether the lines hand the checkout to the job's own user before the first install: a `sudo -n chown -R` of the project
   * directory to `$(id -u):$(id -g)` that comes before the first `yarn install`.
   */
  function ownsCheckoutBeforeInstall(lines: string[]): boolean {
    const install = lines.findIndex((l) => /\byarn install\b/.test(l));
    const chown = lines.findIndex((l) =>
      /^sudo -n chown -R "\$\(id -u\):\$\(id -g\)" "\$CI_PROJECT_DIR"$/.test(l),
    );
    return install >= 0 && chown >= 0 && chown < install;
  }

  /** The names of the jobs whose effective image is the jsii superchain image, in file order. */
  const superchainJobs = (file: Pipeline): string[] =>
    jobEntries(file)
      .map(([name]) => name)
      .filter((name) =>
        (effectiveImage(file, name) ?? '').startsWith('public.ecr.aws/jsii/superchain'),
      );

  /** The superchain jobs whose effective before_script does not take ownership of the checkout before its install. */
  const superchainWithoutOwnership = (file: Pipeline): string[] =>
    superchainJobs(file).filter(
      (name) => !ownsCheckoutBeforeInstall(effectiveBeforeScript(file, name)),
    );

  test('every job on the superchain image takes ownership of the checkout before its frozen install, because that image user does not own what the runner wrote', () => {
    // yarn v1's link step chmods the target file of every workspace bin link. The runner's helper writes the checkout as another
    // uid and the superchain image runs as uid 1001 (the image's own passwordless sudo is the way to take the files over), so
    // the chmod of a committed file (tools/parity/bin/cfq-parity, the target of node_modules/.bin/cfq-parity) failed with EPERM
    // in pacmak and again in the four smoke jobs. The defect belongs to the image, so the rule is read per image: every job whose
    // effective image is the superchain one, whatever its name. The other jobs run as root on the Node image, where chmod always succeeds.
    expect(superchainJobs(pipeline)).toEqual([
      'pacmak',
      'smoke-python',
      'smoke-java',
      'smoke-dotnet',
      'smoke-go',
      'release-build',
    ]);
    expect(superchainWithoutOwnership(pipeline)).toEqual([]);
    for (const name of superchainJobs(pipeline)) {
      const before = effectiveBeforeScript(pipeline, name);
      // The install still links bins (no --ignore-scripts) and is the frozen install with the shared yarn cache folder.
      const install = before.filter((l) => /\byarn install\b/.test(l));
      expect([name, install]).toEqual([
        name,
        ['yarn install --frozen-lockfile --cache-folder .yarn-cache'],
      ]);
      expect([name, before.some((l) => /--ignore-scripts/.test(l))]).toEqual([name, false]);
      // The user is recorded in the log, so a recurrence is read from it.
      expect([name, before.includes('id')]).toEqual([name, true]);
    }
    // One hidden template holds the lines, and each of those jobs takes it; the two jobs that run jsii-pacmak add the memory template.
    for (const name of superchainJobs(pipeline)) {
      const expected = ['pacmak', 'release-build'].includes(name)
        ? ['.superchain-checkout', '.jsii-pacmak-memory']
        : ['.superchain-checkout'];
      expect([name, templatesOf(job(name))]).toEqual([name, expected]);
    }
    // pacmak still restores no artifact; the template's before_script records the user, so its script does not.
    const j = job('pacmak');
    expect(j.script).not.toContain('id');
    for (const entry of j.needs ?? []) {
      expect((entry as { artifacts?: unknown }).artifacts).toBe(false);
    }
    // Planted controls: a superchain job that takes no template ('bare'), one whose template installs before its chown
    // ('late'), and one that takes the template ('owned', which passes) are told apart; a job on the Node image is not a superchain job.
    const superchain =
      'public.ecr.aws/jsii/superchain:1-bookworm-slim-node22@sha256:' + 'a'.repeat(64);
    const planted = parsePipeline(
      [
        'stages: [test]',
        'default:',
        '  image: public.ecr.aws/docker/library/node:22@sha256:' + 'b'.repeat(64),
        '  before_script: [yarn install --frozen-lockfile]',
        '.own:',
        '  before_script:',
        '    - sudo -n chown -R "$(id -u):$(id -g)" "$CI_PROJECT_DIR"',
        '    - yarn install --frozen-lockfile',
        '.late:',
        '  before_script:',
        '    - yarn install --frozen-lockfile',
        '    - sudo -n chown -R "$(id -u):$(id -g)" "$CI_PROJECT_DIR"',
        'bare:',
        '  stage: test',
        `  image: ${superchain}`,
        '  script: [true]',
        'owned:',
        '  stage: test',
        '  extends: .own',
        `  image: ${superchain}`,
        '  script: [true]',
        'late:',
        '  stage: test',
        '  extends: .late',
        `  image: ${superchain}`,
        '  script: [true]',
        'onNode:',
        '  stage: test',
        '  script: [true]',
        '',
      ].join('\n'),
    );
    expect(superchainJobs(planted)).toEqual(['bare', 'owned', 'late']);
    expect(superchainWithoutOwnership(planted)).toEqual(['bare', 'late']);
    // Planted controls: no chown, the chown after the install, a chown of another path, and a chown without sudo are all refused.
    const frozen = 'yarn install --frozen-lockfile';
    const takeOver = 'sudo -n chown -R "$(id -u):$(id -g)" "$CI_PROJECT_DIR"';
    const otherPath = 'sudo -n chown -R "$(id -u):$(id -g)" /tmp';
    const noSudo = 'chown -R "$(id -u):$(id -g)" "$CI_PROJECT_DIR"';
    expect(ownsCheckoutBeforeInstall([frozen])).toBe(false);
    expect(ownsCheckoutBeforeInstall([frozen, takeOver])).toBe(false);
    expect(ownsCheckoutBeforeInstall([otherPath, frozen])).toBe(false);
    expect(ownsCheckoutBeforeInstall([noSudo, frozen])).toBe(false);
    expect(ownsCheckoutBeforeInstall([takeOver, frozen])).toBe(true);
    // The default before_script (the Node image, root) takes no ownership step, so the rule belongs to the superchain jobs.
    expect(ownsCheckoutBeforeInstall(pipeline.default?.before_script ?? [])).toBe(false);
  });

  test('the test job clones the full history, because the docs-commit-cites test resolves cited commit ids against it', () => {
    // The instance default is a 20-commit shallow clone, in which a cited commit that exists on the remote is not found.
    const clonesFullHistory = (file: Pipeline): boolean =>
      effectiveVariables(file, 'test').GIT_DEPTH === '0';
    expect(clonesFullHistory(pipeline)).toBe(true);
    // Planted controls: the same job without the variable, and with a depth, is found.
    const { GIT_DEPTH: removed, ...others } = job('test').variables ?? {};
    expect(removed).toBe('0');
    const withVariables = (variables: Record<string, string>): Pipeline => ({
      ...pipeline,
      test: { ...job('test'), variables },
    });
    expect(clonesFullHistory(withVariables(others))).toBe(false);
    expect(clonesFullHistory(withVariables({ ...others, GIT_DEPTH: '20' }))).toBe(false);
  });

  test('every job that runs jsii-pacmak sets its own container memory request and limit, because the Go packaging step was OOMKilled under the default', () => {
    // The Go target of @cfq/cdk ended with "Error in container build: exit code: 137, reason: 'OOMKilled'" after both
    // earlier targets packaged. The Kubernetes executor takes a per-job request and limit where the runner admits an override;
    // the request is not above the limit, and the limit stays within the build container's documented ceiling.
    // `yarn release:build` runs the same jsii-pacmak on the same image, so a job is picked by what its script runs, not by its name.
    const ceilingGi = 64;
    const runsPacmak = (j: Job): boolean =>
      j.script.some((l) => /^yarn (pacmak|release:build)\b/.test(l));
    const gibOf = (vars: Record<string, string> | undefined, key: string): number | undefined => {
      const m = /^(\d+)Gi$/.exec(vars?.[key] ?? '');
      return m ? Number(m[1]) : undefined;
    };
    const memoryProblems = (vars: Record<string, string> | undefined): string[] => {
      const request = gibOf(vars, 'KUBERNETES_MEMORY_REQUEST');
      const limit = gibOf(vars, 'KUBERNETES_MEMORY_LIMIT');
      const problems: string[] = [];
      if (request === undefined) problems.push('request missing');
      if (limit === undefined) problems.push('limit missing');
      if (request !== undefined && limit !== undefined && request > limit)
        problems.push('request above limit');
      if (limit !== undefined && limit > ceilingGi) problems.push('limit above ceiling');
      return problems;
    };
    /** The names of the jobs that run jsii-pacmak and carry a memory problem, with the problems. */
    const pacmakJobProblems = (file: Pipeline): [string, string[]][] =>
      jobEntries(file)
        .filter(([, j]) => runsPacmak(j))
        .map(([name]): [string, string[]] => [name, memoryProblems(effectiveVariables(file, name))])
        .filter(([, problems]) => problems.length > 0);
    const pacmakJobs = jobEntries()
      .filter(([, j]) => runsPacmak(j))
      .map(([name]) => name);
    expect(pacmakJobs).toEqual(['pacmak', 'release-build']);
    expect(pacmakJobProblems(pipeline)).toEqual([]);
    for (const name of pacmakJobs) {
      const request = gibOf(effectiveVariables(pipeline, name), 'KUBERNETES_MEMORY_REQUEST');
      expect([name, request]).toEqual([name, 12]);
    }
    // Planted control: a job with `yarn pacmak` and no memory template is found, and one that extends the template is not.
    const planted = parsePipeline(
      [
        'stages: [package]',
        '.mem:',
        '  variables:',
        "    KUBERNETES_MEMORY_REQUEST: '12Gi'",
        "    KUBERNETES_MEMORY_LIMIT: '16Gi'",
        'bare:',
        '  stage: package',
        '  script: [yarn pacmak]',
        'viaRelease:',
        '  stage: package',
        '  script: [yarn release:build]',
        'covered:',
        '  stage: package',
        '  extends: .mem',
        '  script: [yarn pacmak]',
        'other:',
        '  stage: package',
        '  script: [yarn build]',
        '',
      ].join('\n'),
    );
    expect(pacmakJobProblems(planted)).toEqual([
      ['bare', ['request missing', 'limit missing']],
      ['viaRelease', ['request missing', 'limit missing']],
    ]);
    // Planted controls: neither variable, only one, request above limit, limit above the ceiling, and a correct pair.
    expect(memoryProblems(undefined)).toEqual(['request missing', 'limit missing']);
    expect(memoryProblems({ KUBERNETES_MEMORY_LIMIT: '16Gi' })).toEqual(['request missing']);
    expect(memoryProblems({ KUBERNETES_MEMORY_REQUEST: '12Gi' })).toEqual(['limit missing']);
    expect(
      memoryProblems({ KUBERNETES_MEMORY_REQUEST: '20Gi', KUBERNETES_MEMORY_LIMIT: '16Gi' }),
    ).toEqual(['request above limit']);
    expect(
      memoryProblems({ KUBERNETES_MEMORY_REQUEST: '12Gi', KUBERNETES_MEMORY_LIMIT: '128Gi' }),
    ).toEqual(['limit above ceiling']);
    expect(
      memoryProblems({ KUBERNETES_MEMORY_REQUEST: '12Gi', KUBERNETES_MEMORY_LIMIT: '16Gi' }),
    ).toEqual([]);
  });

  /** Every string of a parsed pipeline, keys and values, at any depth: a job, a hidden template, `default:` and `variables:` alike. */
  function pipelineStrings(node: unknown): string[] {
    if (typeof node === 'string') return [node];
    if (Array.isArray(node)) return node.flatMap(pipelineStrings);
    if (typeof node === 'object' && node !== null) {
      return Object.entries(node).flatMap(([key, value]) => [key, ...pipelineStrings(value)]);
    }
    return [];
  }

  /** Whether any part of the parsed pipeline names the private project-term list variable. */
  const readsDenylistVariable = (file: Pipeline): boolean =>
    pipelineStrings(file).some((s) => s.includes('CFQ_SCRUB_DENYLIST'));

  test('no job, template or global block reads CFQ_SCRUB_DENYLIST, and the file does not name it anywhere', () => {
    // The public pipeline carries no project-term gate: the private list is applied outside it, so nothing the file
    // runs may depend on a CI/CD variable that holds that list.
    expect(readsDenylistVariable(pipeline)).toBe(false);
    // The raw text covers comments, which the parsed pipeline drops.
    const raw = readFileSync(join(__dirname, '..', '.gitlab-ci.yml'), 'utf8');
    expect(raw).not.toContain('CFQ_SCRUB_DENYLIST');
    // The one job named for the scrub scan is scrub-generic. It runs the generic pass only (`--generic-only`) and never reads
    // the private list, whatever the runner's environment holds.
    expect(jobEntries().filter(([name]) => /scrub/.test(name))).toEqual([
      ['scrub-generic', pipeline['scrub-generic']],
    ]);
    // Planted controls: a job script, a job variable, a hidden template, the default block, a global variable and a
    // key are each found by the read above.
    const plant = (yaml: string[]): boolean =>
      readsDenylistVariable(parsePipeline(['stages: [test]', ...yaml, ''].join('\n')));
    expect(plant(['a: { stage: test, script: ["yarn x $CFQ_SCRUB_DENYLIST"] }'])).toBe(true);
    expect(
      plant(['a: { stage: test, script: [x], variables: { V: "${CFQ_SCRUB_DENYLIST}" } }']),
    ).toBe(true);
    expect(plant(['.t: { before_script: ["cat $CFQ_SCRUB_DENYLIST"] }'])).toBe(true);
    expect(plant(['default: { before_script: ["cat $CFQ_SCRUB_DENYLIST"] }'])).toBe(true);
    expect(plant(['variables: { CFQ_SCRUB_DENYLIST: x }'])).toBe(true);
    // And a pipeline that does not name it is not flagged.
    expect(plant(['a: { stage: test, script: [x] }'])).toBe(false);
  });

  /** The top-level keys of a parsed pipeline that name the information-boundary scan or its self-test, jobs and hidden templates alike. */
  const scrubPairNames = (file: Pipeline): string[] =>
    Object.keys(file).filter((name) => /scrub/i.test(name));

  test('scrub-generic is the only job or template named for the scrub scan, and the docs say the project-term scan runs by hand', () => {
    // The scan, scripts/scrub-check.sh, and its self-test run outside this pipeline: before a push and before a
    // release. A job under either name, or under a name that only contains the word, would bring them back.
    // The only name is scrub-generic, the generic pass; the pair itself (scrub-check, scrub-selftest) has no job.
    expect(scrubPairNames(pipeline)).toEqual(['scrub-generic']);
    expect(scrubPairNames(pipeline)).not.toContain('scrub-check');
    expect(scrubPairNames(pipeline)).not.toContain('scrub-selftest');
    // Planted controls: each spelling of the pair, a hidden template and a longer name are found; a pipeline
    // without one is not flagged.
    const plant = (yaml: string[]): string[] =>
      scrubPairNames(parsePipeline(['stages: [test]', ...yaml, ''].join('\n')));
    expect(plant(['scrub-check: { stage: test, script: [x] }'])).toEqual(['scrub-check']);
    expect(plant(['scrub-selftest: { stage: test, script: [x] }'])).toEqual(['scrub-selftest']);
    expect(plant(['.scrub-base: { before_script: [x] }'])).toEqual(['.scrub-base']);
    expect(plant(['Scrub_Everything: { stage: test, script: [x] }'])).toEqual(['Scrub_Everything']);
    expect(plant(['a: { stage: test, script: [x] }'])).toEqual([]);
    // The root README names no CI job for the scrub scan: the scan is described as a script run by hand.
    const readme = readFileSync(join(__dirname, '..', 'README.md'), 'utf8');
    expect(readme).not.toMatch(/scrub check and self-test/);
    expect(readme).not.toMatch(/CI runs\b/);
  });

  test('the parser reads YAML merge keys the way GitLab does, so an image taken through <<: is judged', () => {
    // GitLab applies `<<: *anchor` (YAML 1.1 merge keys); the yaml package's defaults do not, so a
    // job that got a tag-only image through a merge key looked image-less to the rule and inherited
    // the pinned default instead.
    const pinned = `public.ecr.aws/x/default@sha256:${'f'.repeat(64)}`;
    const merged = parsePipeline(
      [
        'stages: [test]',
        'default:',
        `  image: ${pinned}`,
        '.node: &node',
        '  image: public.ecr.aws/docker/library/node:22.22.3-bookworm',
        'viaMerge:',
        '  <<: *node',
        '  script: [ "true" ]',
        '',
      ].join('\n'),
    );
    const reference = effectiveImage(merged, 'viaMerge');
    expect(reference).toBe('public.ecr.aws/docker/library/node:22.22.3-bookworm');
    expect(() => checkImageReference(reference!, 'viaMerge')).toThrow('not a digest-pinned');
  });

  test('lint and test run after build and receive its compiled output', () => {
    // `yarn lint` type-checks a plain package whose tests import `@cfq/core`, which resolves
    // through core's `exports` to lib/, so with no build output the first cross-package import is
    // a TS2307; the two jobs therefore need `build` and its lib/ and .jsii artifacts.
    // The adapter workspaces resolve @cfq/adapter-common through its lib/, and the root `test` and `lint` jobs run every
    // workspace, so build's artifacts carry the adapters' lib/ as well. The adapter-typescript job (below) runs four of those
    // same workspaces again on purpose: it gives each adapter family its own pipeline row on a merge request.
    expect(job('build').artifacts?.paths).toEqual([
      'packages/*/lib/',
      'packages/*/.jsii',
      'adapters/typescript/*/lib/',
    ]);
    expect(job('lint').needs).toEqual(['build']);
    expect(job('test').needs).toEqual(['build']);
  });

  test('drift-check regenerates, builds, and fails on any diff or untracked file', () => {
    const script = job('drift-check').script;
    expect(script.indexOf('yarn projen')).toBeGreaterThanOrEqual(0);
    expect(script.indexOf('yarn build')).toBeGreaterThan(script.indexOf('yarn projen'));
    expect(script.indexOf('git diff --exit-code')).toBeGreaterThan(script.indexOf('yarn build'));
    expect(script.join('\n')).toContain('git status --porcelain');
    // docs/rules.md is regenerated between the build and the diff, through the root script.
    expect(script.indexOf('yarn gen:rules-table')).toBeGreaterThan(script.indexOf('yarn build'));
    expect(script.indexOf('yarn gen:rules-table')).toBeLessThan(
      script.indexOf('git diff --exit-code'),
    );
  });

  test('drift-check regenerates THIRD-PARTY-LICENSES with the widgets vendor step before the diff', () => {
    const script = job('drift-check').script;
    const vendor = script.indexOf('yarn workspace @cfq/widgets vendor');
    expect(vendor).toBeGreaterThan(script.indexOf('yarn build'));
    expect(vendor).toBeLessThan(script.indexOf('git diff --exit-code'));
  });

  test('pacmak builds first, then packages every jsii target, on the jsii superchain image', () => {
    const script = job('pacmak').script;
    expect(imageName(job('pacmak').image, 'pacmak')).toContain('public.ecr.aws/jsii/superchain:');
    expect(script.indexOf('yarn pacmak')).toBeGreaterThan(script.indexOf('yarn build'));
    expect(job('pacmak').artifacts?.paths).toEqual(['packages/core/dist/', 'packages/cdk/dist/']);
  });

  test('adapter-python runs the Python adapter suite against the pacmak wheel, and again against the wheel of adapter-build, on the default image', () => {
    const j = job('adapter-python');
    expect(j.stage).toBe('adapters');
    expect(pipeline.stages.indexOf('adapters')).toBeGreaterThan(pipeline.stages.indexOf('package'));
    // It takes the artifacts of both: the core wheel of pacmak, and the adapter files of the build that a release runs.
    expect(j.needs).toEqual([
      { job: 'pacmak', artifacts: true },
      { job: 'adapter-build', artifacts: true },
    ]);
    expect(j.image).toBeUndefined();
    expect(j.before_script).toBeUndefined();
    const script = j.script;
    // Each anchor is asserted present first: an absent one reads -1, and every later index is greater than -1.
    const uvVersion = script.indexOf('uv --version');
    const enter = script.indexOf('cd adapters/python/cfq-sqlalchemy');
    const wheel = script.findIndex((l) => l.includes('cfq_core-*.whl'));
    expect(uvVersion).toBeGreaterThanOrEqual(0);
    expect(enter).toBeGreaterThanOrEqual(0);
    expect(wheel).toBeGreaterThanOrEqual(0);
    expect(enter).toBeGreaterThan(uvVersion);
    expect(wheel).toBeGreaterThan(enter);
    // The suite runs twice: the editable install first, then the shipped wheel in a second environment, whose pytest is the last
    // line and runs with CFQ_SHIPPED_WHEEL=1, which makes the conftest of the suite check from inside pytest that the package under
    // test is the wheel's. test/github-actions.test.ts holds the lines of both runs to the text of ci.yml.
    expect(script).toContain('uv run --no-sync pytest -q -ra');
    expect(script[script.length - 1]).toBe('CFQ_SHIPPED_WHEEL=1 .venv-shipped/bin/pytest -q -ra');
    // The build that a release runs is the adapter-build job's: this job waits for pacmak, so it does not build.
    expect(script.filter((l) => /^uv build\b/.test(l))).toEqual([]);
  });

  test('adapter-build builds the Python adapter with its hashed build requirements on the default image, waits for nothing and leaves out a schedule pipeline', () => {
    const j = job('adapter-build');
    expect(j.stage).toBe('test');
    expect(j.needs).toEqual([]);
    // The default image and interruptibility alone, as sast takes them: no yarn install, no cache, no services, and no
    // interpreter is downloaded, so the build runs on the python3 of the image.
    expect(j.inherit).toEqual({ default: ['image', 'interruptible'] });
    expect(j.image).toBeUndefined();
    expect(j.before_script).toBeUndefined();
    expect(j.variables).toEqual({ UV_PYTHON_DOWNLOADS: 'never' });
    expect(j.rules).toEqual([
      { if: '$CI_PIPELINE_SOURCE == "schedule"', when: 'never' },
      { if: '$CI_COMMIT_BRANCH || $CI_COMMIT_TAG' },
    ]);
    // The build is the last line, after uv is installed and its version printed, from the repository root, where the paths of the
    // command (the constraints file, the adapter) resolve. test/github-actions.test.ts holds its text to the one of release.yml
    // and ci.yml.
    const script = j.script;
    const uvVersion = script.indexOf('uv --version');
    expect(uvVersion).toBeGreaterThanOrEqual(0);
    expect(script).toHaveLength(uvVersion + 2);
    expect(script[script.length - 1]).toContain(
      'uv build --require-hashes --build-constraints tools/adapter-build-constraints.txt',
    );
    expect(script.some((l) => /^cd\b/.test(l))).toBe(false);
    // What the build wrote is kept for adapter-python, for a week, as the other artifacts of the file are.
    expect(j.artifacts).toEqual({ expire_in: '1 week', paths: ['adapter-dist/'] });
  });

  test('adapter-typescript runs the four adapter suites then the four lints on the default image from build artifacts, a separate row beside the root jobs that run them too', () => {
    const j = job('adapter-typescript');
    expect(j.stage).toBe('test');
    expect(j.needs).toEqual(['build']);
    expect(j.image).toBeUndefined();
    expect(j.cache).toBeUndefined();
    expect(j.before_script).toBeUndefined();
    const packages = ['adapter-common', 'adapter-prisma', 'adapter-drizzle', 'adapter-typeorm'];
    expect(j.script).toEqual([
      ...packages.map((p) => `yarn workspace @cfq/${p} test`),
      ...packages.map((p) => `yarn workspace @cfq/${p} lint`),
    ]);
  });

  test('jsii-dry compiles the committed stub with warnings as errors', () => {
    const script = job('jsii-dry').script.join('\n');
    expect(script).toContain('--fail-on-warnings');
  });

  test('jsii-dry installs only the stub: its own before_script replaces the default root install', () => {
    // The default before_script runs a full root `yarn install` the stub does not use; the job writes its own, which
    // keeps the frozen lockfile (the rule above reads the effective before_script) and goes into the stub directory.
    expect(job('jsii-dry').before_script).toEqual([
      'node --version && yarn --version',
      'cd tools/jsii-dry',
      'yarn install --frozen-lockfile --cache-folder ../../.yarn-cache',
    ]);
    expect(effectiveBeforeScript(pipeline, 'jsii-dry').join('\n')).not.toContain(
      'yarn install --frozen-lockfile --cache-folder .yarn-cache',
    );
  });

  /**
   * Every place a script line can live: each job and each hidden template (a top-level object that is not a global keyword,
   * so a template a job takes through `extends:` is read at the template), the `default:` block, and the top-level
   * before_script and after_script (the legacy global spelling, as `(top)`). The string rule and the no-write rule
   * share it, so the two read the same set of places.
   */
  function scriptHolders(file: Pipeline): [string, Record<string, unknown>][] {
    const holders: [string, Record<string, unknown>][] = [];
    for (const [name, value] of Object.entries(file)) {
      if (GLOBAL_KEYWORDS.has(name) || typeof value !== 'object' || value === null) continue;
      holders.push([name, value as Record<string, unknown>]);
    }
    if (file.default !== undefined) {
      holders.push(['default', file.default as Record<string, unknown>]);
    }
    holders.push(['(top)', file as Record<string, unknown>]);
    return holders;
  }

  /**
   * The script lists of one holder, by the key they are reported under: `script`, `before_script`, `after_script` and
   * `hooks.pre_get_sources_script` (a job's or the `default:` block's hook that runs before the repository is fetched).
   */
  function scriptLists(holder: Record<string, unknown>): [string, unknown[]][] {
    const found: [string, unknown[]][] = [];
    for (const key of ['script', 'before_script', 'after_script']) {
      const list = holder[key];
      if (Array.isArray(list)) found.push([key, list]);
    }
    const hooks = holder['hooks'];
    if (typeof hooks === 'object' && hooks !== null && !Array.isArray(hooks)) {
      const list = (hooks as Record<string, unknown>)['pre_get_sources_script'];
      if (Array.isArray(list)) found.push(['hooks.pre_get_sources_script', list]);
    }
    return found;
  }

  /**
   * The `place.key[i]` entries whose `script`, `before_script`, `after_script` or `hooks.pre_get_sources_script` entry is not a
   * string (the top-level before_script and after_script count, as `(top)`). An unquoted `echo "x: y"` entry is a one-key
   * mapping in YAML, which GitLab rejects. (A template's entries are read at the template.)
   */
  function nonStringScriptEntries(file: Pipeline): string[] {
    const holders = scriptHolders(file);
    const found: string[] = [];
    for (const [name, holder] of holders) {
      for (const [key, list] of scriptLists(holder)) {
        list.forEach((entry, i) => {
          if (typeof entry !== 'string') found.push(`${name}.${key}[${i}]`);
        });
      }
    }
    return found;
  }

  test('every script, before_script and after_script entry is a string', () => {
    expect(nonStringScriptEntries(pipeline)).toEqual([]);
    // Planted control on a scratch string, never the committed file: an unquoted `: ` entry parses as a mapping.
    const planted = parsePipeline(
      [
        'stages: [test]',
        'bad:',
        '  stage: test',
        '  script:',
        '    - echo fine',
        '    - echo "x: y"',
        '  before_script:',
        '    - echo "a: b"',
        '  after_script:',
        '    - echo "c: d"',
        'after_script:',
        '  - echo "e: f"',
        '',
      ].join('\n'),
    );
    expect(nonStringScriptEntries(planted)).toEqual([
      'bad.script[1]',
      'bad.before_script[0]',
      'bad.after_script[0]',
      '(top).after_script[0]',
    ]);
  });

  test('jsii-dry has its own cache key on the stub lockfile, so it does not race the root cache', () => {
    const cache = job('jsii-dry').cache;
    expect(cache?.key?.files).toEqual(['tools/jsii-dry/yarn.lock']);
    expect(cache?.paths).toEqual(['.yarn-cache/']);
    // `cache:key:files` hashes the commits that last changed the listed files, so one commit touching both lockfiles
    // (a squash merge, a jsii bump) would make the two keys equal; the prefix keeps them apart by shape.
    expect(cache?.key?.prefix).toBe('jsii-dry');
    expect(pipeline.default?.cache?.key?.prefix).toBeUndefined();
  });

  test('jsii-dry starts at once', () => {
    // The jsii-dry stub is not a workspace and needs nothing the build job produces, so like build and drift-check it
    // writes `needs: []`.
    expect(job('jsii-dry').needs).toEqual([]);
  });

  test('pacmak lists every artifact by name and byte count after packaging, on the same image', () => {
    // The job's log is the record of what each of the five targets produced.
    const script = job('pacmak').script;
    const listing = script.findIndex((l) =>
      l.includes('find packages/core/dist packages/cdk/dist'),
    );
    expect(listing).toBeGreaterThan(script.indexOf('yarn pacmak'));
    expect(script[listing]).toContain('-printf');
    expect(script[listing]).toContain('%s');
    expect(script[listing]).toContain('%p');
  });

  test('the test job names the locale its image must fold case under and requires the real KaTeX, so those cases fail instead of taking the refusal or skip arm', () => {
    // The Node image is Debian bookworm: both scripts probe C.UTF-8 first and glibc resolves it, so the scripts choose C.UTF-8.
    // CFQ_REQUIRE_KATEX makes the widgets package's real-KaTeX test fail, not skip, when node_modules/katex is absent on this
    // image: a skip in CI would read as a pass for a test that proves the vendored page renders real KaTeX.
    expect(job('test').variables).toMatchObject({
      CFQ_EXPECT_FOLD: 'C.UTF-8',
      CFQ_REQUIRE_KATEX: '1',
    });
  });

  test('the test job runs the whole widgets suite under the KaTeX flag, so the gate in the widgets jest configuration binds there', () => {
    // The gate (packages/widgets/tests/katex-gate.ts) fails a jest run that carries CFQ_REQUIRE_KATEX=1 when the vm or the
    // real-KaTeX arm did not run. It can only bind in a job that sets the flag AND runs the widgets suite with no file
    // selection, which is this one: the loop runs `yarn workspace "@cfq/$w" test` for widgets with nothing after `test`.
    const script = job('test').script.join('\n');
    expect(job('test').variables?.CFQ_REQUIRE_KATEX).toBe('1');
    expect(script).toMatch(/for w in [^\n]*\bwidgets\b[^\n]*; do/);
    expect(script).toMatch(/yarn workspace "@cfq\/\$w" test\n/);
    expect(script).not.toMatch(/yarn workspace (?:"@cfq\/\$w"|@cfq\/widgets) test [^\n]/);
  });

  test('widgets-browser requires the browser arm and names only the browser test file, so it does not carry the KaTeX flag', () => {
    // That job runs tests/browser.test.ts alone, where the vm and real-KaTeX arms never run. CFQ_REQUIRE_KATEX=1 there
    // would fail every run at the gate's check, and CFQ_REQUIRE_BROWSER=1 is what binds the browser arm.
    const j = job('widgets-browser');
    expect(j.variables?.CFQ_REQUIRE_BROWSER).toBe('1');
    expect(j.variables?.CFQ_REQUIRE_KATEX).toBeUndefined();
    const runs = j.script.filter((l) => l.includes('yarn workspace @cfq/widgets test'));
    expect(runs).toEqual(['yarn workspace @cfq/widgets test tests/browser.test.ts']);
  });

  describe('the schema-gen jobs', () => {
    test('schema-gen-test builds, runs the unit tests, then the jsii test, and keeps the jsii log on failure', () => {
      const j = job('schema-gen-test');
      expect(j.stage).toBe('test');
      expect(j.needs).toEqual([]);
      expect(j.script).toEqual([
        'yarn workspace @cfq/schema-gen build',
        'yarn workspace @cfq/schema-gen test',
        'yarn workspace @cfq/schema-gen test:jsii',
      ]);
      expect(j.artifacts?.when).toBe('on_failure');
      expect(j.artifacts?.paths).toEqual(['packages/core/jsii-compile.log']);
    });

    test('schema-drift builds, checks, checks the function catalog drift between the check and the regeneration, and then fails on any changed or untracked file under the generated paths', () => {
      const j = job('schema-drift');
      expect(j.needs).toEqual([]);
      const s = j.script;
      const build = s.indexOf('yarn workspace @cfq/schema-gen build');
      const check = s.indexOf('yarn workspace @cfq/schema-gen generate --check');
      const generate = s.indexOf('yarn workspace @cfq/schema-gen generate');
      const status = s.findIndex((l) => l.includes('git status --porcelain'));
      expect(build).toBe(0);
      expect(check).toBeGreaterThan(build);
      expect(generate).toBeGreaterThan(check);
      const functions = s.indexOf('yarn workspace @cfq/schema-gen check:functions-drift');
      expect(functions).toBeGreaterThan(check);
      expect(functions).toBeLessThan(generate);
      expect(status).toBeGreaterThan(generate);
      // The status read covers the generated directory (a stray file is untracked, which `git diff` does not see), the schemas
      // and the two function catalog files.
      expect(s[status]).toContain(
        'git status --porcelain -- packages/core/src/generated packages/schema-gen/schemas packages/core/src/expr/functions.json packages/core/src/expr/functions.ts',
      );
      expect(s[status]).toContain('exit 1');
      // No scratch --out: the job checks the committed directory itself.
      expect(s.join('\n')).not.toContain('--out');
    });

    test('schema-refresh is manual, may fail, has no rules and no needs, fetches before it generates, and keeps its output as artifacts', () => {
      const j = job('schema-refresh');
      expect(j.when).toBe('manual');
      expect(j.allow_failure).toBe(true);
      expect(j.needs).toEqual([]);
      expect(j.rules).toBeUndefined();
      // The whole script, so a deleted build line or a reordered step is red: build, fetch, then generate with its output
      // (the refusal message included) kept in a log the artifact lists. `set -eo pipefail` makes a refusal fail the job.
      expect(j.script).toEqual([
        'yarn workspace @cfq/schema-gen build',
        'yarn workspace @cfq/schema-gen fetch',
        'yarn workspace @cfq/schema-gen generate 2>&1 | tee schema-refresh.generate.log',
      ]);
      // The main case is a refused upstream shape, which stops `script` after the fetch. `after_script` runs after a failed
      // `script` in the same tree, so the intent-to-add (no commit) that lets the diffstat see new files, the diffstat and
      // the version-file diff are written exactly when they matter most.
      expect(j.after_script).toEqual([
        'git add -N -- packages/core/src/generated packages/schema-gen/schemas',
        'git diff --stat -- packages/core/src/generated packages/schema-gen/schemas | tee schema-refresh.diffstat.log',
        'git diff -- packages/core/src/generated/SCHEMA_VERSIONS.json',
      ]);
      // Only `when: always` keeps what was fetched and the logs when the job fails.
      expect(j.artifacts?.when).toBe('always');
      expect(j.artifacts?.paths).toContain('schema-refresh.generate.log');
      expect(j.artifacts?.paths).toContain('schema-refresh.diffstat.log');
      expect(j.artifacts?.paths).toContain('packages/core/src/generated/');
      expect(j.artifacts?.paths).toContain('packages/schema-gen/schemas/');
    });

    // A `commit` or `push` word anywhere after `git` inside one simple command (up to the next `;`, `&`, `|` or newline), so no
    // option grammar is parsed (`-P`, `-q`, `-c k="v w"`, `--git-dir X`, `subtree`); plus `glab mr` and a merge_request option.
    // A deny rule may over-match (`git log --grep push` is read as a push); a committed line it
    // flags is decided by hand, not by a regex edit.
    const WRITE_LINE = /\bgit\b[^;&|\n]*\s(?:commit|push)\b|merge_request|\bglab\s+mr\b/;

    /**
     * The `place.key[i]: line` entries whose text commits, pushes or opens a merge request, in the places `scriptHolders` and
     * `scriptLists` read. No job of this file writes to the repository: the refresh job's output is an artifact a person commits.
     */
    function repositoryWrites(file: Pipeline): string[] {
      const found: string[] = [];
      for (const [place, holder] of scriptHolders(file)) {
        for (const [key, list] of scriptLists(holder)) {
          list.forEach((line, i) => {
            if (WRITE_LINE.test(String(line))) found.push(`${place}.${key}[${i}]: ${String(line)}`);
          });
        }
      }
      return found;
    }

    test('no job commits, pushes or opens a merge request, in any place a script lives (planted controls)', () => {
      expect(repositoryWrites(pipeline)).toEqual([]);
      const planted = parsePipeline(
        [
          'stages: [test]',
          '.tpl:',
          '  script:',
          '    - git -c user.name=ci -c user.email=ci@x commit -am x',
          'viaTemplate:',
          '  extends: .tpl',
          '  stage: test',
          '  script: [echo ok]',
          'pushes:',
          '  stage: test',
          '  script:',
          '    - git push origin HEAD',
          'commits:',
          '  stage: test',
          '  script:',
          '    - git commit -am refresh',
          'opens:',
          '  stage: test',
          '  script:',
          '    - git push -o merge_request.create',
          'inDir:',
          '  stage: test',
          '  script:',
          '    - git -C packages/core push',
          'glab:',
          '  stage: test',
          '  script:',
          '    - glab mr create --fill',
          'quoted:',
          '  stage: test',
          '  script:',
          '    - git -c "user.name=a b" --no-pager commit -m x',
          'pagerOff:',
          '  stage: test',
          '  script:',
          '    - git -P push origin HEAD',
          'gitDir:',
          '  stage: test',
          '  script:',
          '    - git --git-dir sub push',
          'quotedValue:',
          '  stage: test',
          '  script:',
          '    - git -c user.name="a b" commit -am x',
          'twoConfigs:',
          '  stage: test',
          '  script:',
          '    - git -c user.name="CI Bot" -c user.email=ci@x commit -m x',
          'quiet:',
          '  stage: test',
          '  script:',
          '    - git -q push',
          'subtree:',
          '  stage: test',
          '  script:',
          '    - git subtree push --prefix=packages origin main',
          'singleQuoted:',
          '  stage: test',
          '  script:',
          "    - git -c user.name='CI Bot' commit -m x",
          'workTree:',
          '  stage: test',
          '  script:',
          '    - git --work-tree . commit -am x',
          'shortP:',
          '  stage: test',
          '  script:',
          '    - git -p push',
          'hooked:',
          '  stage: test',
          '  hooks:',
          '    pre_get_sources_script:',
          '      - git push origin HEAD',
          '  script: [echo ok]',
          'fine:',
          '  stage: test',
          '  script:',
          '    - git status --porcelain',
          '    - git status | grep push',
          '    - echo commit && git status',
          '    - git log --oneline -3',
          '    - git diff --stat -- packages | tee diffstat.log',
          '    - git add -N -- packages',
          '    - git diff --stat',
          'default:',
          '  before_script:',
          '    - git push',
          '  hooks:',
          '    pre_get_sources_script:',
          '      - git push --force',
          'after_script:',
          '  - git push --force',
          '',
        ].join('\n'),
      );
      expect(repositoryWrites(planted)).toEqual([
        '.tpl.script[0]: git -c user.name=ci -c user.email=ci@x commit -am x',
        'pushes.script[0]: git push origin HEAD',
        'commits.script[0]: git commit -am refresh',
        'opens.script[0]: git push -o merge_request.create',
        'inDir.script[0]: git -C packages/core push',
        'glab.script[0]: glab mr create --fill',
        'quoted.script[0]: git -c "user.name=a b" --no-pager commit -m x',
        'pagerOff.script[0]: git -P push origin HEAD',
        'gitDir.script[0]: git --git-dir sub push',
        'quotedValue.script[0]: git -c user.name="a b" commit -am x',
        'twoConfigs.script[0]: git -c user.name="CI Bot" -c user.email=ci@x commit -m x',
        'quiet.script[0]: git -q push',
        'subtree.script[0]: git subtree push --prefix=packages origin main',
        "singleQuoted.script[0]: git -c user.name='CI Bot' commit -m x",
        'workTree.script[0]: git --work-tree . commit -am x',
        'shortP.script[0]: git -p push',
        'hooked.hooks.pre_get_sources_script[0]: git push origin HEAD',
        'default.before_script[0]: git push',
        'default.hooks.pre_get_sources_script[0]: git push --force',
        '(top).after_script[0]: git push --force',
      ]);
    });

    test('the planted option-with-an-argument case is one the retired grammar-based pattern missed', () => {
      // The retired pattern consumed `-c`/`-C` arguments and `--long[=value]` options and then needed commit or push, so a long option
      // with a separate argument ended the match. `--git-dir .git push` could not show that: the argument `.git` holds the word git,
      // and the pattern matched again from there. `--git-dir sub push` has no second git word.
      // A bare argument can't start with a quote: quoted ones read one way, so a miss is linear.
      const retired =
        /\bgit\b(?:\s+-[cC]\s*(?:"[^"]*"|'[^']*'|[^\s"']\S*)|\s+--[\w-]+(?:=\S+)?)*\s+(?:commit|push)\b|merge_request|\bglab\s+mr\b/;
      expect(retired.test('git --git-dir .git push')).toBe(true);
      // `-C sub` is consumed by the `-c`/`-C` arm, so it was matched too.
      expect(retired.test('git -C sub push')).toBe(true);
      expect(retired.test('git --git-dir sub push')).toBe(false);
      expect(WRITE_LINE.test('git --git-dir sub push')).toBe(true);
    });
  });

  describe('the browser job, the tool installs, the repeated builds and the header', () => {
    /** The text of the Chrome service's command: the forwarder program and the line that starts Chrome. */
    const chromeCommand = (): string => {
      const service = job('widgets-browser').services?.[0] as { command?: string[] } | undefined;
      return (service?.command ?? []).join('\n');
    };

    /** True when the forwarder waits for Chrome's port before it binds its own: a retry loop that opens 9223, called ahead of start_server. */
    function waitsForChromeBeforeBinding(program: string): boolean {
      const wait =
        /async def wait_for_chrome\(\):[\s\S]*?(?=\n\s*async def |\n\s*asyncio\.run)/.exec(
          program,
        )?.[0];
      if (wait === undefined) return false;
      const retries =
        wait.includes('while True') &&
        wait.includes('open_connection("127.0.0.1", 9223)') &&
        wait.includes('asyncio.sleep');
      const called = program.indexOf('await wait_for_chrome()');
      const bound = program.indexOf('asyncio.start_server');
      return retries && called >= 0 && bound > called;
    }

    test('widgets-browser names the browser by the IP address of the service alias, not by the alias', () => {
      // Chrome's DevTools HTTP handler answers 500 to a Host header that is neither localhost nor an IP address, and the
      // forwarder copies bytes, so the Host header is the one in the URL the harness uses.
      const j = job('widgets-browser');
      expect(j.variables?.CFQ_BROWSER_URL).toBeUndefined();
      expect(JSON.stringify(j.script)).not.toMatch(/https?:\/\/chrome[:/"]/);
      const resolve = j.script.findIndex((l) => l.includes('getent ahostsv4 chrome'));
      const exported = j.script.findIndex((l) =>
        /^export CFQ_BROWSER_URL="http:\/\/\$\{chrome_ip\}:9222"$/.test(l),
      );
      const run = j.script.findIndex((l) => l.includes('tests/browser.test.ts'));
      expect(resolve).toBeGreaterThanOrEqual(0);
      // An alias that does not resolve stops the job with a message, before the URL is built.
      expect(j.script[resolve + 1]).toContain('test -n "$chrome_ip"');
      expect(j.script[resolve + 1]).toContain('exit 1');
      expect(exported).toBeGreaterThan(resolve + 1);
      expect(run).toBeGreaterThan(exported);
      expect(j.variables?.CFQ_REQUIRE_BROWSER).toBe('1');
    });

    test("widgets-browser names this container's own address as the only one the arm's server binds", () => {
      // The browser runs in the service container and cannot reach this container's loopback, and the harness serves a
      // remote browser outside its loopback on the one address CFQ_BROWSER_SERVER_HOST names, never on every interface.
      const j = job('widgets-browser');
      // A job variable would be fixed text; the address is this container's, read when the script runs.
      expect(j.variables?.CFQ_BROWSER_SERVER_HOST).toBeUndefined();
      const resolve = j.script.findIndex((l) => l.includes('getent ahostsv4 "$(hostname)"'));
      const exported = j.script.findIndex((l) =>
        /^export CFQ_BROWSER_SERVER_HOST="\$\{server_ip\}"$/.test(l),
      );
      const url = j.script.findIndex((l) => l.startsWith('export CFQ_BROWSER_URL='));
      const run = j.script.findIndex((l) => l.includes('tests/browser.test.ts'));
      expect(resolve).toBeGreaterThanOrEqual(0);
      expect(j.script[resolve]).toMatch(/^server_ip="\$\(getent ahostsv4 /);
      // A host name that does not resolve stops the job with a message, before the variable is set.
      expect(j.script[resolve + 1]).toContain('test -n "$server_ip"');
      expect(j.script[resolve + 1]).toContain('exit 1');
      expect(exported).toBeGreaterThan(resolve + 1);
      expect(url).toBeGreaterThanOrEqual(0);
      expect(run).toBeGreaterThan(exported);
      expect(run).toBeGreaterThan(url);
      // No line of the job gives the variable a wildcard address.
      const wildcard = /CFQ_BROWSER_SERVER_HOST=["']?(?:0\.0\.0\.0|::|\[::\])/;
      expect(j.script.filter((l) => wildcard.test(l))).toEqual([]);
      // Planted controls: the pattern finds the spellings it refuses and passes the job's own line.
      expect(wildcard.test('export CFQ_BROWSER_SERVER_HOST="0.0.0.0"')).toBe(true);
      expect(wildcard.test('export CFQ_BROWSER_SERVER_HOST=::')).toBe(true);
      expect(wildcard.test('export CFQ_BROWSER_SERVER_HOST="${server_ip}"')).toBe(false);
    });

    test("widgets-browser stops before it sets the variable when this container's host name resolves to loopback", () => {
      // getent reads /etc/hosts, which can map a host name to an address in 127.0.0.0/8. The browser in the service container
      // cannot reach this container's loopback, and the harness refuses such a value for it, so the job names the cause first.
      const j = job('widgets-browser');
      const resolve = j.script.findIndex((l) => l.includes('getent ahostsv4 "$(hostname)"'));
      const refuse = j.script.findIndex((l) => l.startsWith('case "$server_ip" in 127.*)'));
      const exported = j.script.findIndex((l) =>
        /^export CFQ_BROWSER_SERVER_HOST="\$\{server_ip\}"$/.test(l),
      );
      expect(resolve).toBeGreaterThanOrEqual(0);
      expect(refuse).toBeGreaterThan(resolve);
      expect(exported).toBeGreaterThan(refuse);
      // The job's lines from the empty check to the export, run with a planted address in place of getent's answer.
      const lines = j.script.slice(resolve + 1, exported + 1).join('\n');
      // The lines run in a bash that reads no startup file, as the job's shell does on the Kubernetes executor
      // (https://docs.gitlab.com/runner/shells/, "Shell profile loading"); spawnBash starts it with --noprofile --norc.
      const run = (address: string): { status: number | null; stdout: string } => {
        const ran = spawnBash(['-c', `${lines}\necho "set=$CFQ_BROWSER_SERVER_HOST"`], {
          env: { PATH: process.env.PATH ?? '', server_ip: address },
        });
        return { status: ran.status, stdout: ran.stdout };
      };
      // A loopback address stops the lines with a message that names it, and the variable is never set.
      for (const address of ['127.0.0.1', '127.0.1.1']) {
        const ran = run(address);
        expect([address, ran.status, ran.stdout.includes('set=')]).toEqual([address, 1, false]);
        expect(ran.stdout).toContain(address);
      }
      // The job's own kind of address, one on the per-build network, passes to the export.
      const passed = run('172.18.0.3');
      expect(passed.status).toBe(0);
      expect(passed.stdout).toContain('set=172.18.0.3');
      // Planted control: an empty answer stops at the check before the refusal, so the run reads the job's lines.
      expect(run('').status).toBe(1);
    });

    test('the Chrome forwarder binds its port only after Chrome accepts a connection, so the health check means Chrome is up', () => {
      const program = chromeCommand();
      expect(program).toContain('asyncio.start_server(handle, "0.0.0.0", 9222)');
      expect(waitsForChromeBeforeBinding(program)).toBe(true);
      // Planted controls: the same program with the wait removed, with the wait after the bind, and with a wait that does not retry.
      expect(waitsForChromeBeforeBinding(program.replace('await wait_for_chrome()', 'pass'))).toBe(
        false,
      );
      expect(
        waitsForChromeBeforeBinding(
          program
            .replace('await wait_for_chrome()\n', '')
            .replace('await server.serve_forever()', 'await wait_for_chrome()'),
        ),
      ).toBe(false);
      expect(waitsForChromeBeforeBinding(program.replace('while True', 'if True'))).toBe(false);
      const service = job('widgets-browser').services?.[0] as {
        variables?: Record<string, string>;
      };
      expect(service.variables?.HEALTHCHECK_TCP_PORT).toBe('9222');
    });

    /** The YAML text of the file with its comment lines removed, for rules about what a script may spell. */
    const codeOnly = readFileSync(join(__dirname, '..', '.gitlab-ci.yml'), 'utf8')
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('#'))
      .join('\n');
    const pipedInstaller = /curl[^\n|]*\|\s*(?:ba)?sh\b/;
    /** A line that puts uv on the machine: the installer script run, or a pip install that names uv. */
    const installsUv = (line: string): boolean =>
      line === 'sh "$HOME/uv-install.sh"' || /\bpip3?\s+install\b[^\n]*\buv\b/.test(line);
    const uvJobs = ['cfn-lint', 'adapter-build', 'adapter-python', 'smoke-python', 'sast'];

    test('the uv version and the sha256 of its installer are written once, as top-level variables, and no job spells a uv version of its own', () => {
      const variables = pipeline.variables as Record<string, string> | undefined;
      expect(variables?.UV_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
      expect(variables?.UV_INSTALLER_SHA256).toMatch(/^[0-9a-f]{64}$/);
      expect(codeOnly).not.toMatch(/astral\.sh\/uv\/\d/);
      expect(codeOnly).not.toMatch(/\buv==\d/);
      expect(codeOnly).not.toMatch(/\buv\/\d+\.\d+/);
      // Planted controls: each spelling the rule refuses is found by the same patterns.
      expect('curl https://astral.sh/uv/0.13.5/install.sh | sh').toMatch(/astral\.sh\/uv\/\d/);
      expect('pip install uv==0.13.6').toMatch(/\buv==\d/);
    });

    test('the jobs that run the uv installer download it to a file, check its sha256, and only then run it; nothing pipes curl into a shell', () => {
      expect(codeOnly).not.toMatch(pipedInstaller);
      expect('curl -LsSf https://example.test/x.sh | sh').toMatch(pipedInstaller);
      expect('curl -LsSf -o "$HOME/x.sh" https://example.test/x.sh').not.toMatch(pipedInstaller);
      for (const name of uvJobs) {
        const lines = [
          ...effectiveBeforeScript(pipeline, name),
          ...(walk(pipeline, name, (j) => j.script) ?? []),
        ];
        const download = lines.findIndex(
          (l) =>
            l.includes('curl ') &&
            l.includes('-o "$HOME/uv-install.sh"') &&
            l.includes('https://astral.sh/uv/${UV_VERSION}/install.sh'),
        );
        const check = lines.findIndex(
          (l) =>
            l.includes('${UV_INSTALLER_SHA256}  $HOME/uv-install.sh') && l.includes('sha256sum -c'),
        );
        const run = lines.findIndex((l) => l === 'sh "$HOME/uv-install.sh"');
        expect([name, download >= 0]).toEqual([name, true]);
        expect([name, check > download]).toEqual([name, true]);
        expect([name, run > check]).toEqual([name, true]);
      }
    });

    test('every job that puts uv on the machine does it through the checked installer, and the header names exactly those jobs', () => {
      const installing = jobEntries()
        .filter(([name]) =>
          [
            ...effectiveBeforeScript(pipeline, name),
            ...(walk(pipeline, name, (j) => j.script) ?? []),
          ].some(installsUv),
        )
        .map(([name]) => name)
        .sort();
      expect(installing).toEqual([...uvJobs].sort());
      // No pip install of uv anywhere (an unchecked download from the package index).
      expect(codeOnly).not.toMatch(/\bpip3?\s+install\b[^\n]*\buv\b/);
      expect(codeOnly).not.toMatch(/-m pip install\b[^\n]*\buv\b/);
      // Each of them reads the sha256 variable, in a check that sits between the download and the run.
      for (const name of installing) {
        const lines = [
          ...effectiveBeforeScript(pipeline, name),
          ...(walk(pipeline, name, (j) => j.script) ?? []),
        ];
        expect([name, lines.some((l) => l.includes('${UV_INSTALLER_SHA256}'))]).toEqual([
          name,
          true,
        ]);
      }
      // The header's list of the jobs that install uv is the same set.
      const named = /jobs that install uv \(([^)]*)\)/.exec(headerComment)?.[1];
      expect(named).toBeDefined();
      expect(
        named!
          .split(/,\s*/)
          .map((n) => n.trim())
          .sort(),
      ).toEqual(installing);
      // Planted controls: both spellings the rule refuses are found.
      expect(installsUv('python3 -m pip install --quiet --user uv=="${UV_VERSION}"')).toBe(true);
      expect(installsUv('pip install uv')).toBe(true);
      expect(installsUv('pip install uvicorn-extras')).toBe(false);
      expect(installsUv('sh "$HOME/uv-install.sh"')).toBe(true);
    });

    /** The requirement names of a hashed requirements file that carry no sha256, and the hashes that are not 64 hex digits. */
    function hashProblems(text: string): string[] {
      const problems: string[] = [];
      let current: { name: string; hashes: number } | undefined;
      const close = (): void => {
        if (current !== undefined && current.hashes === 0)
          problems.push(`${current.name} has no hash`);
      };
      for (const raw of text.split('\n')) {
        const line = raw.trim();
        if (line === '' || line.startsWith('#')) continue;
        const requirement = /^([A-Za-z0-9_.-]+)==\S+/.exec(line);
        const hash = /^--hash=sha256:([0-9a-f]*)(?: \\)?$/.exec(line);
        if (requirement !== null) {
          close();
          current = { name: requirement[1], hashes: 0 };
        } else if (hash !== null) {
          if (hash[1].length !== 64) problems.push(`${current?.name ?? '?'} has a malformed hash`);
          if (current !== undefined) current.hashes += 1;
        } else {
          problems.push(`unrecognized line: ${line.slice(0, 40)}`);
        }
      }
      close();
      return problems;
    }

    test('cfn-lint and everything it depends on come from a requirements file that pins versions and hashes, installed with hashes required', () => {
      const lines = effectiveBeforeScript(pipeline, 'cfn-lint');
      const install = lines.find((l) => l.includes('uv pip install'));
      expect(install).toContain('--require-hashes');
      expect(install).toContain('--no-deps');
      expect(install).toContain('-r tools/cfn-lint-requirements.txt');
      expect(lines.findIndex((l) => l.includes('uv pip install'))).toBeGreaterThan(
        lines.findIndex((l) => l.includes('uv venv')),
      );
      expect(lines).toContain('export PATH="$HOME/cfn-lint-venv/bin:$PATH"');
      // The file lists every package by hand-checked hashes and the install skips dependency resolution, so a gap in it is
      // found at install time: pip's consistency check names a missing package, and a version read proves the tool starts.
      const installAt = lines.findIndex((l) => l.includes('uv pip install'));
      const checkAt = lines.indexOf('uv pip check --python "$HOME/cfn-lint-venv"');
      const pathAt = lines.indexOf('export PATH="$HOME/cfn-lint-venv/bin:$PATH"');
      const versionAt = lines.indexOf('cfn-lint --version');
      expect(checkAt).toBeGreaterThan(installAt);
      expect(versionAt).toBeGreaterThan(Math.max(checkAt, pathAt));
      // The job pins no version of its own: the file is the one place.
      expect(lines.some((l) => /cfn-lint==/.test(l))).toBe(false);
      const text = readFileSync(
        join(__dirname, '..', 'tools', 'cfn-lint-requirements.txt'),
        'utf8',
      );
      expect(text).toMatch(/^cfn-lint==\d+\.\d+\.\d+ \\$/m);
      expect(hashProblems(text)).toEqual([]);
      // Planted controls: a requirement with no hash, and a hash of the wrong length, are found.
      expect(hashProblems('a==1.0\nb==2.0 \\\n    --hash=sha256:' + '0'.repeat(64) + '\n')).toEqual(
        ['a has no hash'],
      );
      expect(hashProblems('a==1.0 \\\n    --hash=sha256:abc\n')).toEqual([
        'a has a malformed hash',
      ]);
    });

    test('release:build compiles each package once and drift-check builds the schema generator once', () => {
      // `yarn build` already compiles @cfq/cdk and builds @cfq/schema-gen; a second call after it repeats the compile.
      expect(rootPackage.scripts.build).toContain('yarn workspace @cfq/cdk compile');
      expect(rootPackage.scripts.build).toContain('yarn workspace @cfq/schema-gen build');
      expect(rootPackage.scripts['release:build'].split('&&').map((s) => s.trim())).toEqual([
        'yarn build',
        'yarn workspace @cfq/widgets vendor',
        'yarn pacmak',
        'yarn release:check packages/core',
        'yarn release:check packages/cdk',
      ]);
      const drift = job('drift-check').script;
      expect(drift.filter((l) => l === 'yarn build')).toHaveLength(1);
      expect(drift).not.toContain('yarn workspace @cfq/schema-gen build');
    });

    test('the header names the jobs that need build and the jobs that install nothing with yarn', () => {
      const needsBuild = jobEntries()
        .filter(([, j]) =>
          (j.needs ?? []).some(
            (n) => n === 'build' || (typeof n === 'object' && n.job === 'build'),
          ),
        )
        .map(([name]) => name)
        .filter((name) => name !== 'pacmak')
        .sort();
      const clause = /^# ([^\n]+)\n# need build and receive/m.exec(headerComment)?.[1];
      expect(clause).toBeDefined();
      expect(clause!.split(/,\s*|\s+and\s+/).sort()).toEqual(needsBuild);
      const noDefault = jobEntries()
        .filter(([, j]) => j.inherit?.default === false)
        .map(([name]) => name)
        .sort();
      expect(noDefault).toEqual(['adapter-dotnet', 'adapter-go', 'adapter-java']);
      expect(headerComment).toContain('adapter-java, adapter-dotnet and adapter-go write');
      expect(headerComment).not.toContain('Every job installs with a frozen lockfile');
    });

    test('the widgets contributor guide names the CI browser endpoint as the resolved address, and the vendor comment says the local chain', () => {
      // The service alias answers 500 to a DevTools request (Chrome refuses a Host header that is neither localhost nor an IP
      // address), so the guide must not send a reader to the alias URL the job no longer uses.
      const readme = readFileSync(
        join(__dirname, '..', 'packages', 'widgets', 'CONTRIBUTING.md'),
        'utf8',
      );
      expect(readme).not.toMatch(/https?:\/\/chrome:9222/);
      expect(readme).toContain('IP address');
      const ci = readFileSync(join(__dirname, '..', '.gitlab-ci.yml'), 'utf8');
      expect(ci).toContain('the same step as the local chain');
      expect(ci).not.toMatch(/venue chain/);
      // Planted control: the alias URL is what the pattern finds.
      expect('use http://chrome:9222 here').toMatch(/https?:\/\/chrome:9222/);
    });
  });
});
