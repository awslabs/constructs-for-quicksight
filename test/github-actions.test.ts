import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

// The rules the GitHub Actions workflows under .github/workflows are held to, in the manner of test/gitlab-ci.test.ts and
// test/ci-supply-chain.test.ts: a reader function per rule that returns the problems it finds, proven on planted good and bad
// input (a rule that cannot fail is documentation), then run over every workflow file. A new workflow file is read by every
// rule the moment it lands; nothing here names a file except where a rule is about one.

const root = join(__dirname, '..');
const WORKFLOWS = '.github/workflows';
const read = (path: string): string => readFileSync(join(root, path), 'utf8');

/** The `defaults.run` block of a workflow or a job: the shell and the directory every `run` step starts in. */
interface Defaults {
  readonly run?: { readonly shell?: unknown; readonly 'working-directory'?: unknown };
}

interface Step {
  readonly name?: string;
  readonly uses?: string;
  readonly run?: string;
  readonly with?: Readonly<Record<string, unknown>>;
  readonly env?: Readonly<Record<string, unknown>>;
  /** The keys that change whether a step runs, where it runs, or whether its failure counts. */
  readonly if?: unknown;
  readonly 'continue-on-error'?: unknown;
  readonly 'working-directory'?: unknown;
  readonly shell?: unknown;
}

interface WorkflowJob {
  readonly if?: unknown;
  readonly needs?: string | string[];
  readonly 'runs-on'?: unknown;
  readonly 'continue-on-error'?: unknown;
  readonly secrets?: unknown;
  readonly defaults?: Defaults;
  readonly permissions?: unknown;
  readonly environment?: unknown;
  readonly container?: unknown;
  readonly services?: Readonly<Record<string, unknown>>;
  readonly uses?: string;
  readonly env?: Readonly<Record<string, unknown>>;
  readonly steps?: Step[];
}

interface Workflow {
  readonly on?: unknown;
  readonly permissions?: unknown;
  readonly env?: Readonly<Record<string, unknown>>;
  readonly defaults?: Defaults;
  readonly jobs: Readonly<Record<string, WorkflowJob>>;
}

/** A workflow as GitHub reads it: YAML 1.2, in which `on` stays an ordinary key. */
const parseWorkflow = (text: string): Workflow => parse(text) as Workflow;

/** Every workflow file as [file name, text], by name. */
function workflowFiles(): [string, string][] {
  return readdirSync(join(root, WORKFLOWS))
    .filter((name) => /\.ya?ml$/.test(name))
    .sort()
    .map((name): [string, string] => [name, read(`${WORKFLOWS}/${name}`)]);
}

const files = workflowFiles();
const textOf = (name: string): string => {
  const found = files.find(([file]) => file === name);
  if (found === undefined) throw new Error(`${WORKFLOWS}/${name} does not exist`);
  return found[1];
};
const ci = parseWorkflow(textOf('ci.yml'));
const release = parseWorkflow(textOf('release.yml'));
// `merge: true` as test/gitlab-ci.test.ts reads the file: GitLab applies YAML merge keys, the yaml package's default does not.
const gitlab = parse(read('.gitlab-ci.yml'), { merge: true }) as Record<string, unknown> & {
  readonly variables: Readonly<Record<string, unknown>>;
};

/** The jobs of ci.yml. lint and test are one job with build here; every other name is the job of .gitlab-ci.yml of that name. */
const CI_JOBS: string[] = [
  'build-lint-test',
  'drift-check',
  'schema-drift',
  'schema-gen-test',
  'jsii-dry',
  'dep-audit',
  'secret-scan',
  'scrub-generic',
  'dotnet-target-gate',
  'cfn-lint',
  'sast',
  'pacmak',
  'adapter-python',
  'smoke-typescript',
  'smoke-python',
  'smoke-java',
  'smoke-dotnet',
  'smoke-go',
  'smoke-compare',
  'widgets-browser',
];
const RELEASE_JOBS: string[] = ['verify-tag', 'build-release', 'github-release', 'publish-pypi'];

/** The two jobs a `schedule` event may start, as in .gitlab-ci.yml: advisories and secrets are what a calendar can change. */
const SCANNERS: string[] = ['dep-audit', 'secret-scan'];

/**
 * The only jobs that may hold a write permission, by workflow file: the gated release jobs. github-release writes the
 * release (contents) and publish-pypi mints the OIDC identity PyPI trusts (id-token). Everything else reads.
 */
const GATED_WRITES: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  'release.yml': { 'github-release': ['contents'], 'publish-pypi': ['id-token'] },
};

/** The tool versions and checksums that ci.yml repeats from the top-level variables of .gitlab-ci.yml. */
const TOOL_KEYS: string[] = [
  'UV_VERSION',
  'UV_INSTALLER_SHA256',
  'OSV_SCANNER_VERSION',
  'OSV_SCANNER_SHA256',
  'GITLEAKS_VERSION',
  'GITLEAKS_SHA256',
];

const needsOf = (job: WorkflowJob | undefined): string[] =>
  job === undefined || job.needs === undefined
    ? []
    : Array.isArray(job.needs)
      ? job.needs
      : [job.needs];

/** The jobs `id` needs, directly or through the jobs it needs, each once. */
function upstreamJobs(workflow: Workflow, id: string, seen: string[] = []): string[] {
  for (const need of needsOf(workflow.jobs[id])) {
    if (!seen.includes(need)) {
      seen.push(need);
      upstreamJobs(workflow, need, seen);
    }
  }
  return seen;
}

/** True when `id` needs `target` directly or through the jobs it needs. */
const dependsOn = (workflow: Workflow, id: string, target: string): boolean =>
  upstreamJobs(workflow, id).includes(target);

/** The lines a rule reads for a literal: every line that is not a comment, with its 1-based number. */
function codeLines(text: string): [number, string][] {
  return text
    .split('\n')
    .map((line, index): [number, string] => [index + 1, line])
    .filter(([, line]) => !/^\s*#/.test(line));
}

// ---------------------------------------------------------------------------------------------------------------------
// Rule 1: every `uses:` is pinned at a 40-hex commit sha, and the comment after it names the release the sha is.

const SHA_PINNED = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_./-]+)?@[0-9a-f]{40}$/;
const DOCKER_PINNED = /^docker:\/\/\S+@sha256:[0-9a-f]{64}$/;
const VERSION_COMMENT = /^v\d+(?:\.\d+){0,2}(?:[-+][0-9A-Za-z.-]+)?$/;
const USES_KEY = /^\s*(?:-\s+)?uses:/;
const USES_LINE = /^\s*(?:-\s+)?uses:\s*(['"]?)([^\s'"#]+)\1\s*(?:#\s*(.*?))?\s*$/;

/** The `uses` values of a parsed workflow: each step's, and a job's own when it calls a reusable workflow. */
function usesValues(workflow: Workflow): string[] {
  return Object.values(workflow.jobs).flatMap((job) => [
    ...(job.uses === undefined ? [] : [job.uses]),
    ...(job.steps ?? []).flatMap((step) => (step.uses === undefined ? [] : [step.uses])),
  ]);
}

/** `items` without one occurrence of each entry of `remove`: the multiset difference. */
function withoutEach(items: string[], remove: string[]): string[] {
  const rest = [...items];
  for (const item of remove) {
    const at = rest.indexOf(item);
    if (at >= 0) rest.splice(at, 1);
  }
  return rest;
}

/**
 * The problems of the `uses:` lines of one workflow. The lines are read as text, since the version comment is not in the
 * parsed document, and the references they name are compared with the parsed document's, one for one, so a `uses` written in a
 * form the line reader does not see (a flow mapping), or a `uses:` line that is text inside a block, cannot hide.
 */
function usesProblems(file: string, text: string): string[] {
  const problems: string[] = [];
  const named: string[] = [];
  for (const [number, line] of codeLines(text)) {
    if (!USES_KEY.test(line)) continue;
    const where = `${file}:${number}`;
    const match = USES_LINE.exec(line);
    if (match === null) {
      problems.push(`${where}: cannot read the uses line: ${line.trim()}`);
      continue;
    }
    const reference = match[2];
    named.push(reference);
    if (reference.startsWith('./')) continue; // a local action is part of this checkout
    if (reference.startsWith('docker://')) {
      if (!DOCKER_PINNED.test(reference)) {
        problems.push(`${where}: ${reference} is not pinned by a sha256 digest`);
      }
    } else if (!SHA_PINNED.test(reference)) {
      problems.push(`${where}: ${reference} is not pinned by a 40-hex commit sha`);
    } else if (!VERSION_COMMENT.test(match[3] ?? '')) {
      problems.push(`${where}: ${reference} has no version comment such as "# v1.2.3"`);
    }
  }
  const parsed = usesValues(parseWorkflow(text));
  for (const reference of withoutEach(parsed, named)) {
    problems.push(`${file}: ${reference} is a uses value that no uses line reads`);
  }
  for (const reference of withoutEach(named, parsed)) {
    problems.push(
      `${file}: a uses line names ${reference}, which the parsed workflow does not hold`,
    );
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------------------------------
// Rule 2: every container image is a digest-pinned reference. The same image rule as test/gitlab-ci.test.ts: a digest-pinned
// public.ecr.aws reference (a tag beside the digest is documentation), or the one MCR exception, the .NET SDK image. A tag
// alone is never a pin, and no other registry is admitted.

const digestPinned = /^public\.ecr\.aws\/[a-z0-9/_.-]+(:[A-Za-z0-9._-]+)?@sha256:[0-9a-f]{64}$/;
const mcrDotnetSdk = /^mcr\.microsoft\.com\/dotnet\/sdk(:[A-Za-z0-9._-]+)?@sha256:[0-9a-f]{64}$/;
/** A reference to a registry host the rule knows, wherever it stands in a line. Docker Hub names with no host are caught where they are used. */
const REGISTRY_REF =
  /\b(?:public\.ecr\.aws|mcr\.microsoft\.com|ghcr\.io|docker\.io|quay\.io|gcr\.io|[0-9]{12}\.dkr\.ecr\.[a-z0-9-]+\.amazonaws\.com)\/[A-Za-z0-9._/-]+(?::[A-Za-z0-9._-]+)?(?:@sha256:[0-9a-f]{64})?/g;

/** The options of `docker run`, `create` and `pull` that take the next word as their value; any other option is read as a flag. */
const DOCKER_VALUE_OPTIONS = new Set([
  '--name',
  '--network',
  '--net',
  '--shm-size',
  '--entrypoint',
  '-e',
  '--env',
  '--env-file',
  '-v',
  '--volume',
  '--mount',
  '-p',
  '--publish',
  '-w',
  '--workdir',
  '-u',
  '--user',
  '-l',
  '--label',
  '--add-host',
  '--cap-add',
  '--cap-drop',
  '--security-opt',
  '-m',
  '--memory',
  '--cpus',
  '--platform',
  '--pull',
  '--restart',
  '--tmpfs',
  '--device',
  '-h',
  '--hostname',
  '--ulimit',
  '--log-driver',
  '--log-opt',
  '--group-add',
  '--pid',
  '--ipc',
  '--cgroupns',
  '--stop-signal',
  '--stop-timeout',
  '--health-cmd',
  '--dns',
]);

/** The options before the verb that take the next word as their value, as in `docker --log-level warn run ...`. */
const DOCKER_GLOBAL_VALUE_OPTIONS = new Set([
  '--config',
  '--context',
  '-c',
  '--host',
  '-H',
  '--log-level',
  '-l',
  '--tlscacert',
  '--tlscert',
  '--tlskey',
]);

/** The verbs that name an image, and the ones that name a container or nothing. Any other verb is returned as unread. */
const DOCKER_IMAGE_VERBS = new Set(['run', 'create', 'pull']);
const DOCKER_CONTAINER_VERBS = new Set([
  'logs',
  'stop',
  'rm',
  'kill',
  'wait',
  'inspect',
  'ps',
  'version',
  'info',
]);

/**
 * The image of each `docker run`, `docker create` and `docker pull` in a script: the first word after the options, with or
 * without `container` or `image` after `docker`, global options before the verb, and a `$(`, `<(`, parenthesis, backtick,
 * quote or directory in front of the word `docker`. A backslash-newline continues a command and a comment line is skipped.
 * A word that is not an image (a variable, a `&&`) is
 * returned as it stands, and so is a marker for any other verb (`build`, `compose`) and for docker-compose, so the image rule
 * refuses what the reader cannot read instead of the reader guessing.
 */
function dockerImages(script: string): string[] {
  const images: string[] = [];
  for (const line of script.replace(/\\\r?\n/g, ' ').split('\n')) {
    if (/^\s*#/.test(line)) continue;
    const words = line
      .replace(/\$\(|<\(|`|[()]/g, ' ')
      .trim()
      .split(/\s+/);
    words.forEach((rawWord, at) => {
      // The command word without quotes or a directory in front of it: "docker", 'docker', /usr/bin/docker.
      const word = rawWord
        .replace(/^["']+|["']+$/g, '')
        .split('/')
        .pop();
      if (word === 'docker-compose') {
        images.push('<docker-compose: the image rule reads docker run, create and pull only>');
        return;
      }
      if (word !== 'docker') return;
      let next = at + 1;
      while (next < words.length && words[next].startsWith('-')) {
        next += DOCKER_GLOBAL_VALUE_OPTIONS.has(words[next]) ? 2 : 1;
      }
      if (words[next] === 'container' || words[next] === 'image') next += 1;
      const verb = words[next];
      // No verb, punctuation after `docker` (`command -v docker >/dev/null`), or a verb that names a container.
      if (verb === undefined || !/^[A-Za-z$"']/.test(verb) || DOCKER_CONTAINER_VERBS.has(verb)) {
        return;
      }
      if (!DOCKER_IMAGE_VERBS.has(verb)) {
        images.push(`<docker ${verb}: the image rule reads run, create and pull only>`);
        return;
      }
      next += 1;
      while (next < words.length && words[next].startsWith('-')) {
        next += DOCKER_VALUE_OPTIONS.has(words[next]) ? 2 : 1; // `--name x` takes a word; `--name=x` and a flag do not
      }
      if (next < words.length) images.push(words[next].replace(/^["']|["';&|)]+$/g, ''));
    });
  }
  return images;
}

/** The reference a `container:` or `services:` entry names: a string, or the `image` of the object form; anything else is returned as a marker the rule refuses. */
function imageText(entry: unknown): string | undefined {
  if (entry === undefined) return undefined;
  if (typeof entry === 'string') return entry;
  const image = (entry as { image?: unknown } | null)?.image;
  return typeof image === 'string' ? image : `<unrecognized shape ${JSON.stringify(entry)}>`;
}

/** Every image reference of one workflow with where it was read: container, services, docker commands, and any registry reference in a line. */
function imageReferences(file: string, text: string): [string, string][] {
  const references: [string, string][] = [];
  for (const [id, job] of Object.entries(parseWorkflow(text).jobs)) {
    const container = imageText(job.container);
    if (container !== undefined) references.push([`${file} ${id} container`, container]);
    for (const [name, service] of Object.entries(job.services ?? {})) {
      const reference = imageText(service);
      if (reference !== undefined) references.push([`${file} ${id} services ${name}`, reference]);
    }
    for (const step of job.steps ?? []) {
      const action = step.uses;
      if (action?.startsWith('docker://') === true) {
        references.push([`${file} ${id} docker:// action`, action.slice('docker://'.length)]);
      }
      for (const image of dockerImages(step.run ?? '')) {
        references.push([`${file} ${id} docker command`, image]);
      }
    }
  }
  for (const [number, line] of codeLines(text)) {
    for (const reference of line.match(REGISTRY_REF) ?? []) {
      references.push([`${file}:${number}`, reference]);
    }
  }
  return references;
}

/** The problems of the image references of one workflow; a reference seen twice is judged once. */
function imageProblems(file: string, text: string): string[] {
  const seen = new Set<string>();
  const problems: string[] = [];
  for (const [where, reference] of imageReferences(file, text)) {
    if (seen.has(reference)) continue;
    seen.add(reference);
    if (!digestPinned.test(reference) && !mcrDotnetSdk.test(reference)) {
      problems.push(
        `${where}: image ${reference} is not a digest-pinned public.ecr.aws reference or the mcr.microsoft.com/dotnet/sdk exception`,
      );
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------------------------------
// Rule 3: every runs-on value is a pinned runner image. A `-latest` label moves under the jobs without a commit: GitHub moved
// `ubuntu-latest` to Ubuntu 26.04 in November 2026.

const RUNNER_PINNED =
  /^(?:ubuntu-\d{2}\.\d{2}(?:-arm)?|windows-\d{4}|macos-\d{2}(?:-intel|-large|-xlarge)?)$/;

function runsOnProblems(file: string, text: string): string[] {
  const problems: string[] = [];
  for (const [id, job] of Object.entries(parseWorkflow(text).jobs)) {
    if (job.uses !== undefined) continue; // a call of a reusable workflow runs on that workflow's runners
    const value = job['runs-on'];
    const labels = typeof value === 'string' ? [value] : Array.isArray(value) ? value : undefined;
    if (labels === undefined || labels.length === 0) {
      problems.push(`${file} ${id}: runs-on is absent or not a label: ${JSON.stringify(value)}`);
      continue;
    }
    for (const label of labels) {
      if (typeof label !== 'string' || !RUNNER_PINNED.test(label)) {
        problems.push(
          `${file} ${id}: runs-on ${JSON.stringify(label)} is not a pinned runner image such as ubuntu-24.04`,
        );
      }
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------------------------------
// Rule 4: write permissions appear only in the gated release jobs. The default token is read-only (a top-level block that
// grants no write), a job raises it only where GATED_WRITES says, such a job needs verify-tag, and the job that mints the OIDC
// identity sits behind an environment.

/** The scopes a `permissions:` value grants write on; `write-all` is every scope. */
function writeScopes(permissions: unknown): string[] {
  if (permissions === 'write-all') return ['*'];
  if (typeof permissions === 'object' && permissions !== null) {
    return Object.entries(permissions as Record<string, unknown>)
      .filter(([, level]) => level === 'write')
      .map(([scope]) => scope)
      .sort();
  }
  return [];
}

function permissionProblems(file: string, text: string): string[] {
  const workflow = parseWorkflow(text);
  const problems: string[] = [];
  if (workflow.permissions === undefined) {
    problems.push(`${file}: no top-level permissions block, so the default token applies`);
  }
  const top = writeScopes(workflow.permissions);
  if (top.length > 0)
    problems.push(`${file}: top-level permissions grant write on ${top.join(', ')}`);
  const allowed: Readonly<Record<string, readonly string[]>> = Object.hasOwn(GATED_WRITES, file)
    ? GATED_WRITES[file]
    : {};
  for (const id of Object.keys(allowed)) {
    if (workflow.jobs[id] === undefined) problems.push(`${file}: the gated job ${id} is missing`);
  }
  for (const [id, job] of Object.entries(workflow.jobs)) {
    const granted = writeScopes(job.permissions);
    const expected = [...(Object.hasOwn(allowed, id) ? allowed[id] : [])].sort();
    if (granted.join(',') !== expected.join(',')) {
      problems.push(
        `${file} ${id}: grants write on [${granted.join(', ')}], the gated set is [${expected.join(', ')}]`,
      );
    } else if (granted.length > 0) {
      if (!dependsOn(workflow, id, 'verify-tag')) {
        problems.push(`${file} ${id}: a job with a write permission must need verify-tag`);
      }
      // A status function in an if (always(), failure()) runs a job after the jobs it needs failed or were skipped, and
      // continue-on-error makes a failed job or step count as passed, so neither may stand on the way to a write.
      const hidden = [id, ...upstreamJobs(workflow, id)].filter((jobId) => {
        const upstream = workflow.jobs[jobId];
        return (
          upstream?.if !== undefined ||
          upstream?.['continue-on-error'] !== undefined ||
          (upstream?.steps ?? []).some(
            (step) => step.if !== undefined || step['continue-on-error'] !== undefined,
          )
        );
      });
      if (hidden.length > 0) {
        problems.push(
          `${file} ${id}: a write job and the jobs it needs carry no if or continue-on-error, on a job or a step, but ${hidden.join(', ')} has one; it can run the job after verify-tag failed`,
        );
      }
      if (granted.includes('id-token') && job.environment === undefined) {
        problems.push(`${file} ${id}: id-token write without an environment to gate it`);
      }
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------------------------------
// Rule 5: a `schedule` event starts only the scanner jobs. Every other job excludes the event, and a job with no `if` that needs
// an excluded job is skipped with it. Any other `if` counts as running (a status function in it, always() or failure(), runs a
// job even when the jobs it needs were skipped), so a new condition goes red here until it is written in the form below or the
// job is a scanner.

const EXCLUDES_SCHEDULE =
  /^(?:\$\{\{\s*github\.event_name\s*!=\s*'schedule'\s*\}\}|github\.event_name\s*!=\s*'schedule')$/;

function runsOnSchedule(workflow: Workflow, id: string, path: string[] = []): boolean {
  const job = workflow.jobs[id];
  if (job === undefined || path.includes(id)) return false;
  if (job.if !== undefined) {
    return !(typeof job.if === 'string' && EXCLUDES_SCHEDULE.test(job.if.trim()));
  }
  return needsOf(job).every((need) => runsOnSchedule(workflow, need, [...path, id]));
}

function triggerNames(workflow: Workflow): string[] {
  const on = workflow.on;
  if (typeof on === 'string') return [on];
  if (Array.isArray(on)) return on.map(String);
  if (typeof on === 'object' && on !== null) return Object.keys(on);
  return [];
}

/** The jobs a `schedule` event would start, in file order. */
function scheduledJobs(text: string): string[] {
  const workflow = parseWorkflow(text);
  return Object.keys(workflow.jobs).filter((id) => runsOnSchedule(workflow, id));
}

function scheduleProblems(file: string, text: string): string[] {
  if (!triggerNames(parseWorkflow(text)).includes('schedule')) return [];
  return scheduledJobs(text)
    .filter((id) => !SCANNERS.includes(id))
    .map((id) => `${file}: job ${id} would start on a schedule event but is not a scanner job`);
}

// ---------------------------------------------------------------------------------------------------------------------
// Rules beside the five: checkout leaves no token behind, PyPI is reached by trusted publishing, no workflow runs untrusted
// code with a token, and the tool pins ci.yml repeats stay the ones .gitlab-ci.yml holds.

function checkoutProblems(file: string, text: string): string[] {
  const problems: string[] = [];
  for (const [id, job] of Object.entries(parseWorkflow(text).jobs)) {
    for (const [index, step] of (job.steps ?? []).entries()) {
      if (
        step.uses?.startsWith('actions/checkout@') === true &&
        step.with?.['persist-credentials'] !== false
      ) {
        problems.push(
          `${file} ${id} step ${index}: checkout keeps its token in .git/config; set persist-credentials: false`,
        );
      }
    }
  }
  return problems;
}

/** Every string of a parsed workflow, keys and values, at any depth: what GitHub evaluates. A YAML comment is none of them. */
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap((item) => strings(item));
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([key, inner]) => [key, ...strings(inner)]);
  }
  return [];
}

/** The body of every `${{ ... }}` expression GitHub evaluates in a workflow, in a shell comment of a run block too. */
function expressions(workflow: Workflow): string[] {
  return strings(workflow).flatMap((value) =>
    [...value.matchAll(/\$\{\{([\s\S]*?)\}\}/g)].map((match) => match[1]),
  );
}

function credentialProblems(file: string, text: string): string[] {
  const workflow = parseWorkflow(text);
  const problems: string[] = [];
  for (const expression of expressions(workflow)) {
    if (/\bsecrets\b/i.test(expression)) {
      problems.push(
        `${file}: the expression ${expression.trim()} reads a secret; the workflows use github.token and trusted publishing`,
      );
    }
  }
  for (const [id, job] of Object.entries(workflow.jobs)) {
    if (job.secrets === 'inherit') {
      problems.push(`${file} ${id}: passes every secret on to a called workflow`);
    }
    for (const step of job.steps ?? []) {
      if (step.uses?.startsWith('pypa/gh-action-pypi-publish@') !== true) continue;
      const extra = Object.keys(step.with ?? {}).filter((key) => key !== 'packages-dir');
      if (extra.length > 0) {
        problems.push(
          `${file} ${id}: the PyPI publish step sets ${extra.join(', ')}; trusted publishing takes no credential`,
        );
      }
    }
  }
  return problems;
}

const FORBIDDEN_TRIGGERS = ['pull_request_target', 'workflow_run'];

function triggerProblems(file: string, text: string): string[] {
  return triggerNames(parseWorkflow(text))
    .filter((trigger) => FORBIDDEN_TRIGGERS.includes(trigger))
    .map(
      (trigger) =>
        `${file}: the ${trigger} trigger runs with a token on code the workflow did not review`,
    );
}

/** A download URL that names a tool version as a literal, where the workflows write the version variable. */
const LITERAL_TOOL_VERSION = /\bastral\.sh\/uv\/\d|\/releases\/download\/v?\d/;

/** A run script that sets a tool pin for itself (`UV_VERSION=0.14.0 curl ...`, `export ...`) or writes the file that sets one for later steps. */
const TOOL_PIN_ASSIGNMENT = new RegExp(`\\b(?:${TOOL_KEYS.join('|')})=|\\bGITHUB_ENV\\b`);

/** Every `env` map of a workflow, its own, each job's and each step's, with where it was read. */
function envMaps(workflow: Workflow): [string, Readonly<Record<string, unknown>>][] {
  const maps: [string, Readonly<Record<string, unknown>>][] = [];
  if (workflow.env !== undefined) maps.push(['the workflow', workflow.env]);
  for (const [id, job] of Object.entries(workflow.jobs)) {
    if (job.env !== undefined) maps.push([id, job.env]);
    for (const [index, step] of (job.steps ?? []).entries()) {
      if (step.env !== undefined) maps.push([`${id} step ${index}`, step.env]);
    }
  }
  return maps;
}

function couplingProblems(
  file: string,
  text: string,
  variables: Readonly<Record<string, unknown>>,
  gitlabText: string,
): string[] {
  const problems: string[] = [];
  for (const [where, env] of envMaps(parseWorkflow(text))) {
    for (const [key, value] of Object.entries(env)) {
      if (TOOL_KEYS.includes(key) && value !== variables[key]) {
        problems.push(
          `${file} ${where}: ${key} is ${String(value)}, .gitlab-ci.yml pins ${String(variables[key])}`,
        );
      }
    }
  }
  for (const [id, job] of Object.entries(parseWorkflow(text).jobs)) {
    for (const [index, step] of (job.steps ?? []).entries()) {
      if (TOOL_PIN_ASSIGNMENT.test(step.run ?? '')) {
        problems.push(
          `${file} ${id} step ${index}: a run script sets a tool pin or writes GITHUB_ENV, so it can move a pin the env maps hold`,
        );
      }
    }
  }
  // A digest counts when a line of .gitlab-ci.yml that is not a comment holds it.
  const gitlabCode = codeLines(gitlabText)
    .map(([, line]) => line)
    .join('\n');
  for (const [number, line] of codeLines(text)) {
    if (LITERAL_TOOL_VERSION.test(line)) {
      problems.push(
        `${file}:${number}: a download URL names a literal version; use the version variable`,
      );
    }
    for (const match of line.matchAll(/@sha256:([0-9a-f]{64})/g)) {
      if (!gitlabCode.includes(match[1])) {
        problems.push(`${file}:${number}: the digest ${match[1]} is not one .gitlab-ci.yml pins`);
      }
    }
  }
  return problems;
}

/** The step keys that change whether a step runs, where it runs, or whether its failure counts. */
const MASKING_STEP_KEYS = ['if', 'continue-on-error', 'working-directory', 'shell'] as const;

/**
 * The problems of a job that must run `script`, the script of the job of the same name in .gitlab-ci.yml, as exactly one of
 * its steps: the script is the same text, and neither the step, the job nor the workflow's `defaults` can hide its failure
 * (a shell without -e and pipefail) or move it out of the repository root. The workflow default shell is `bash`, or none.
 */
function portProblems(
  name: string,
  job: WorkflowJob | undefined,
  script: string,
  defaults?: Defaults,
): string[] {
  if (job === undefined) return [`${name}: the job does not exist`];
  const problems: string[] = [];
  if (job.defaults !== undefined) {
    problems.push(
      `${name}: the job sets defaults, which can change the shell or the directory the script runs in`,
    );
  }
  if (defaults?.run?.['working-directory'] !== undefined) {
    problems.push(
      `${name}: the workflow sets a default working-directory, away from the repository root`,
    );
  }
  if (defaults?.run?.shell !== undefined && defaults.run.shell !== 'bash') {
    problems.push(
      `${name}: the workflow default shell is ${String(defaults.run.shell)}, not bash, so the script may run without -e and pipefail`,
    );
  }
  const wanted = script.trimEnd();
  const steps = (job.steps ?? []).filter((step) => (step.run ?? '').trimEnd() === wanted);
  if (steps.length !== 1) {
    problems.push(
      `${name}: ${steps.length} steps run the script of the ${name} job of .gitlab-ci.yml line for line, expected 1`,
    );
  }
  if (job['continue-on-error'] !== undefined) {
    problems.push(
      `${name}: the job sets continue-on-error, so the script cannot fail the workflow`,
    );
  }
  for (const step of steps) {
    for (const key of MASKING_STEP_KEYS) {
      if (step[key] !== undefined) {
        problems.push(
          `${name}: the step sets ${key}, which changes how the script runs or whether its failure counts`,
        );
      }
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------------------------------
// Planted workflows for the controls below.

const RUNNER = 'runs-on: ubuntu-24.04';

/** A workflow of `top` lines and one job per entry of `jobs`, each job's body given as lines. */
function plantedWorkflow(top: string[], jobs: Record<string, string[]>): string {
  const lines = [...top, 'jobs:'];
  for (const [id, body] of Object.entries(jobs)) {
    lines.push(`  ${id}:`, ...body.map((line) => `    ${line}`));
  }
  return `${lines.join('\n')}\n`;
}

/** A one-job workflow whose job body is `lines`, after a pinned runner. */
const plantedJob = (...lines: string[]): string =>
  plantedWorkflow([], { planted: [RUNNER, ...lines] });

/** A one-job workflow with these steps, each given as one line of YAML. */
const plantedSteps = (...steps: string[]): string =>
  plantedJob('steps:', ...steps.map((step) => `  - ${step}`));

/** The jobs of release.yml reduced to what the permission rule reads. */
const GATED_JOBS: Record<string, string[]> = {
  'verify-tag': [RUNNER, 'permissions:', '  contents: read'],
  'github-release': [RUNNER, 'needs: [verify-tag]', 'permissions:', '  contents: write'],
  'publish-pypi': [
    RUNNER,
    'needs: [github-release]',
    'environment: pypi',
    'permissions:',
    '  id-token: write',
  ],
};

describe('the GitHub Actions workflows', () => {
  test('the walkers read the workflows: ci.yml and release.yml parse, each with jobs, and the files together hold more than fifty uses values', () => {
    expect(files.map(([name]) => name)).toEqual(expect.arrayContaining(['ci.yml', 'release.yml']));
    let uses = 0;
    for (const [name, text] of files) {
      const workflow = parseWorkflow(text);
      expect([name, Object.keys(workflow.jobs).length > 0]).toEqual([name, true]);
      uses += usesValues(workflow).length;
    }
    expect(uses).toBeGreaterThan(50);
  });

  test('ci.yml defines exactly the jobs listed here, and release.yml the four release jobs', () => {
    expect(Object.keys(ci.jobs).sort()).toEqual([...CI_JOBS].sort());
    expect(Object.keys(release.jobs)).toEqual(RELEASE_JOBS);
  });

  test('the triggers are the planned ones: ci.yml on pull requests, pushes to main, dispatch and a weekly schedule, release.yml on v* tags and dispatch only', () => {
    expect([...triggerNames(ci)].sort()).toEqual([
      'pull_request',
      'push',
      'schedule',
      'workflow_dispatch',
    ]);
    const on = ci.on as { push?: { branches?: string[] }; schedule?: { cron?: string }[] };
    expect(on.push?.branches).toEqual(['main']);
    expect(on.schedule?.length).toBe(1);
    expect(on.schedule?.[0].cron).toMatch(/^\S+ \S+ \S+ \S+ \S+$/);
    expect([...triggerNames(release)].sort()).toEqual(['push', 'workflow_dispatch']);
    expect((release.on as { push?: { tags?: string[] } }).push?.tags).toEqual(['v*']);
  });

  // Rule 1.
  test('every uses: of every workflow is pinned by a 40-hex commit sha and names its release in a comment', () => {
    for (const [name, text] of files) {
      expect(usesProblems(name, text)).toEqual([]);
    }
  });

  test('the uses reader flags a tag, a branch, a short sha, a missing or wrong version comment, an unpinned docker:// action and a uses it cannot see (planted control)', () => {
    const sha = 'a'.repeat(40);
    const digest = 'b'.repeat(64);
    const problems = (value: string): string[] =>
      usesProblems('planted.yml', plantedSteps(`uses: ${value}`));
    expect(problems(`actions/checkout@${sha} # v7.0.1`)).toEqual([]);
    expect(problems(`actions/cache/restore@${sha} # v6`)).toEqual([]);
    expect(problems(`docker://alpine@sha256:${digest}`)).toEqual([]);
    expect(problems('./.github/actions/local')).toEqual([]);
    expect(problems('actions/checkout@v4 # v4')).toEqual([
      expect.stringContaining('is not pinned by a 40-hex commit sha'),
    ]);
    expect(problems('actions/checkout@main')).toEqual([
      expect.stringContaining('is not pinned by a 40-hex commit sha'),
    ]);
    expect(problems(`actions/checkout@${'a'.repeat(39)} # v4`)).toEqual([
      expect.stringContaining('is not pinned by a 40-hex commit sha'),
    ]);
    expect(problems("'actions/checkout@v4'")).toEqual([
      expect.stringContaining('is not pinned by a 40-hex commit sha'),
    ]);
    expect(problems(`actions/checkout@${sha}`)).toEqual([
      expect.stringContaining('has no version comment'),
    ]);
    expect(problems(`actions/checkout@${sha} # latest`)).toEqual([
      expect.stringContaining('has no version comment'),
    ]);
    expect(problems('docker://alpine:3.20')).toEqual([
      expect.stringContaining('is not pinned by a sha256 digest'),
    ]);
    // A uses in a flow mapping is not a line the reader sees; the parsed document exposes it.
    expect(usesProblems('planted.yml', plantedSteps('{ uses: actions/checkout@v4 }'))).toEqual([
      expect.stringContaining('actions/checkout@v4 is a uses value that no uses line reads'),
    ]);
    // A uses: line that is only text inside a block is read as a line the parsed document does not hold.
    expect(
      usesProblems(
        'planted.yml',
        plantedJob(
          'steps:',
          `  - uses: actions/checkout@${sha} # v7.0.1`,
          '  - run: |',
          '      uses: foo/bar@v1',
        ),
      ),
    ).toEqual([
      expect.stringContaining('foo/bar@v1 is not pinned by a 40-hex commit sha'),
      expect.stringContaining(
        'a uses line names foo/bar@v1, which the parsed workflow does not hold',
      ),
    ]);
  });

  // Rule 2.
  test('every container, services and docker command image, and every registry reference, is a digest-pinned public.ecr.aws reference', () => {
    const references = files.flatMap(([name, text]) => imageReferences(name, text));
    // The superchain image for the language jobs and the Chrome image of widgets-browser, among the references read.
    expect(references.length).toBeGreaterThanOrEqual(7);
    expect(references.map(([, reference]) => reference)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^public\.ecr\.aws\/jsii\/superchain:/),
        expect.stringMatching(/^public\.ecr\.aws\/zebrunner\/chrome:/),
      ]),
    );
    for (const [name, text] of files) {
      expect(imageProblems(name, text)).toEqual([]);
    }
  });

  test('the image reader flags a tag-only image, a Docker Hub or other-registry reference, another MCR image, an unrecognized shape and a docker command with a tag (planted control)', () => {
    const digest = 'c'.repeat(64);
    const pinned = `public.ecr.aws/jsii/superchain:1-bookworm-slim-node22@sha256:${digest}`;
    const problems = (...lines: string[]): string[] =>
      imageProblems('planted.yml', plantedJob(...lines));
    const refused = [expect.stringContaining('is not a digest-pinned public.ecr.aws reference')];
    expect(problems(`container: ${pinned}`)).toEqual([]);
    expect(problems('container:', `  image: ${pinned}`, '  options: --user root')).toEqual([]);
    expect(problems('services:', '  chrome:', `    image: ${pinned}`)).toEqual([]);
    expect(problems(`container: mcr.microsoft.com/dotnet/sdk:8.0@sha256:${digest}`)).toEqual([]);
    expect(
      problems(
        'steps:',
        `  - run: docker run --detach --name c --network host --shm-size 1g ${pinned} --flag`,
      ),
    ).toEqual([]);
    expect(problems('container: node:22')).toEqual(refused);
    expect(problems('container: public.ecr.aws/docker/library/node:22')).toEqual(refused);
    expect(problems('container:', `  image: ghcr.io/x/y@sha256:${digest}`)).toEqual(refused);
    expect(problems('services:', '  db:', '    image: postgres:16')).toEqual(refused);
    expect(problems(`container: mcr.microsoft.com/dotnet/runtime:8.0@sha256:${digest}`)).toEqual(
      refused,
    );
    expect(problems('steps:', '  - run: docker run --detach --name c node:22 sleep 1')).toEqual(
      refused,
    );
    expect(problems('env:', '  IMAGE: ghcr.io/x/y:1')).toEqual(refused);
    expect(problems('container:', '  options: --user root')).toEqual([
      expect.stringContaining('unrecognized shape'),
    ]);
    // A docker:// action is an image too, and so is a docker command in a spelling the plain one hides behind.
    expect(problems('steps:', `  - uses: docker://alpine@sha256:${digest}`)).toEqual(refused);
    expect(problems('steps:', `  - uses: docker://${pinned}`)).toEqual([]);
    expect(problems('steps:', '  - run: docker container run --rm node:22 true')).toEqual(refused);
    expect(problems('steps:', '  - run: docker build -t x .')).toEqual(refused);
  });

  test('the docker command reader finds the image after the options, through continuations, and skips comments and other verbs (planted control)', () => {
    const image = `public.ecr.aws/x/y:1@sha256:${'d'.repeat(64)}`;
    expect(
      dockerImages(
        `docker run --detach --name c --network host --shm-size 1g --entrypoint /bin/sh ${image} -c true`,
      ),
    ).toEqual([image]);
    expect(
      dockerImages(
        ['docker run --init \\', '  --name c \\', '  node:22 \\', '  --flag'].join('\n'),
      ),
    ).toEqual(['node:22']);
    expect(dockerImages('docker run --entrypoint=/bin/sh node:22')).toEqual(['node:22']);
    expect(dockerImages('docker pull "public.ecr.aws/x/y:1"')).toEqual(['public.ecr.aws/x/y:1']);
    expect(dockerImages('docker run "$IMAGE"')).toEqual(['$IMAGE']);
    expect(dockerImages('docker logs c && docker stop c')).toEqual([]);
    expect(dockerImages('# docker run node:22')).toEqual([]);
    // The spellings a plain `docker run` hides behind: a management word, global options, a substitution, a trailing `;`.
    expect(dockerImages('docker container run --rm node:22 true')).toEqual(['node:22']);
    expect(dockerImages('docker image pull node:22')).toEqual(['node:22']);
    expect(dockerImages('docker --log-level warn run node:22 true')).toEqual(['node:22']);
    expect(dockerImages('x="$(docker run node:22 true)"')).toEqual(['node:22']);
    expect(dockerImages('docker pull node:22; true')).toEqual(['node:22']);
    // A verb the reader does not read is returned as a marker, so the image rule refuses it.
    expect(dockerImages('docker build -t x .')).toEqual([
      expect.stringContaining('<docker build:'),
    ]);
    expect(dockerImages('docker compose up -d')).toEqual([
      expect.stringContaining('<docker compose:'),
    ]);
    expect(dockerImages('docker-compose up -d')).toEqual([
      expect.stringContaining('<docker-compose:'),
    ]);
    expect(dockerImages('docker "$VERB" x')).toHaveLength(1);
    // No verb at all, or punctuation after the word: nothing to read.
    expect(dockerImages('command -v docker >/dev/null 2>&1')).toEqual([]);
    expect(dockerImages('docker --version')).toEqual([]);
    expect(dockerImages('docker ps -a')).toEqual([]);
    // Spellings of the command word itself: a subshell, a process substitution, a quoted word, a path.
    expect(dockerImages('(docker run node:22 true)')).toEqual(['node:22']);
    expect(dockerImages('diff <(docker run node:22 cat f) g')).toEqual(['node:22']);
    expect(dockerImages('"docker" run node:22')).toEqual(['node:22']);
    expect(dockerImages('/usr/bin/docker run node:22')).toEqual(['node:22']);
    expect(dockerImages('ls /var/run/docker.sock')).toEqual([]);
  });

  // Rule 3.
  test('every runs-on value is a pinned runner image', () => {
    for (const [name, text] of files) {
      expect(runsOnProblems(name, text)).toEqual([]);
    }
  });

  test('the runs-on reader flags a -latest label, a self-hosted label list, an expression, an object, an absent value and accepts pinned images (planted control)', () => {
    const problems = (...lines: string[]): string[] =>
      runsOnProblems('planted.yml', plantedWorkflow([], { planted: lines }));
    expect(problems('runs-on: ubuntu-24.04')).toEqual([]);
    expect(problems('runs-on: ubuntu-24.04-arm')).toEqual([]);
    expect(problems('runs-on: windows-2022')).toEqual([]);
    expect(problems('runs-on: macos-15')).toEqual([]);
    expect(problems('uses: ./.github/workflows/reusable.yml')).toEqual([]);
    expect(problems('runs-on: ubuntu-latest')).toEqual([
      expect.stringContaining('"ubuntu-latest" is not a pinned runner image'),
    ]);
    expect(problems('runs-on: macos-latest')).toHaveLength(1);
    expect(problems('runs-on: [self-hosted, linux]')).toHaveLength(2);
    expect(problems('runs-on: ${{ matrix.os }}')).toHaveLength(1);
    expect(problems('runs-on:', '  group: builders')).toEqual([
      expect.stringContaining('absent or not a label'),
    ]);
    expect(problems('timeout-minutes: 5')).toEqual([
      expect.stringContaining('absent or not a label'),
    ]);
  });

  // Rule 4.
  test('write permissions appear only in the gated release jobs, and the default token of every workflow is read-only', () => {
    for (const [name, text] of files) {
      expect(permissionProblems(name, text)).toEqual([]);
    }
    expect(ci.permissions).toEqual({ contents: 'read' });
    expect(release.permissions).toEqual({});
    expect(release.jobs['github-release'].permissions).toEqual({ contents: 'write' });
    expect(release.jobs['publish-pypi'].permissions).toEqual({ 'id-token': 'write' });
    expect(release.jobs['publish-pypi'].environment).toBe('pypi');
  });

  test('the permission reader flags a write outside the gated set, a write-all, a missing default block, an ungated or environment-less writer and a renamed gated job (planted control)', () => {
    const gated = (extra: Record<string, string[]> = {}): Record<string, string[]> => ({
      ...GATED_JOBS,
      ...extra,
    });
    expect(
      permissionProblems('release.yml', plantedWorkflow(['permissions: {}'], gated())),
    ).toEqual([]);
    // The same jobs in ci.yml: no job of that file may write.
    expect(
      permissionProblems('ci.yml', plantedWorkflow(['permissions: {}'], gated())),
    ).toHaveLength(2);
    expect(permissionProblems('release.yml', plantedWorkflow([], gated()))).toEqual([
      expect.stringContaining('no top-level permissions block'),
    ]);
    expect(
      permissionProblems('release.yml', plantedWorkflow(['permissions: write-all'], gated())),
    ).toEqual([expect.stringContaining('top-level permissions grant write on *')]);
    expect(
      permissionProblems(
        'release.yml',
        plantedWorkflow(['permissions:', '  contents: write'], gated()),
      ),
    ).toEqual([expect.stringContaining('top-level permissions grant write on contents')]);
    expect(
      permissionProblems(
        'release.yml',
        plantedWorkflow(
          ['permissions: {}'],
          gated({ 'verify-tag': [RUNNER, 'permissions:', '  contents: write'] }),
        ),
      ),
    ).toEqual([expect.stringContaining('verify-tag: grants write on [contents]')]);
    // publish-pypi reaches verify-tag only through github-release, so it is flagged with it.
    expect(
      permissionProblems(
        'release.yml',
        plantedWorkflow(
          ['permissions: {}'],
          gated({ 'github-release': [RUNNER, 'permissions:', '  contents: write'] }),
        ),
      ),
    ).toEqual([
      expect.stringContaining('github-release: a job with a write permission must need verify-tag'),
      expect.stringContaining('publish-pypi: a job with a write permission must need verify-tag'),
    ]);
    // An if with a status function runs a writer after verify-tag failed; the job behind it is flagged with it.
    expect(
      permissionProblems(
        'release.yml',
        plantedWorkflow(
          ['permissions: {}'],
          gated({
            'github-release': [
              RUNNER,
              'needs: [verify-tag]',
              'if: always()',
              'permissions:',
              '  contents: write',
            ],
          }),
        ),
      ),
    ).toEqual([
      expect.stringContaining('github-release: a write job and the jobs it needs carry no if'),
      expect.stringContaining('publish-pypi: a write job and the jobs it needs carry no if'),
    ]);
    // continue-on-error makes a failed verify-tag, or a failed step of it, count as passed, and so does a step-level if
    // with a status function; the writers behind it are flagged.
    for (const verifyTag of [
      [RUNNER, 'permissions:', '  contents: read', 'continue-on-error: true'],
      [
        RUNNER,
        'permissions:',
        '  contents: read',
        'steps:',
        '  - run: git rev-parse HEAD',
        '    continue-on-error: true',
      ],
      [
        RUNNER,
        'permissions:',
        '  contents: read',
        'steps:',
        '  - if: always()',
        '    run: git rev-parse HEAD',
      ],
    ]) {
      expect(
        permissionProblems(
          'release.yml',
          plantedWorkflow(['permissions: {}'], gated({ 'verify-tag': verifyTag })),
        ),
      ).toEqual([
        expect.stringContaining('github-release: a write job and the jobs it needs carry no if'),
        expect.stringContaining('publish-pypi: a write job and the jobs it needs carry no if'),
      ]);
    }
    // A job named like an Object property is an ordinary job.
    expect(
      permissionProblems(
        'release.yml',
        plantedWorkflow(['permissions: {}'], gated({ constructor: [RUNNER] })),
      ),
    ).toEqual([]);
    expect(
      permissionProblems(
        'release.yml',
        plantedWorkflow(
          ['permissions: {}'],
          gated({
            'publish-pypi': [
              RUNNER,
              'needs: [github-release]',
              'permissions:',
              '  id-token: write',
            ],
          }),
        ),
      ),
    ).toEqual([expect.stringContaining('id-token write without an environment')]);
    const renamed = gated();
    renamed['publish-to-pypi'] = renamed['publish-pypi'];
    delete renamed['publish-pypi'];
    expect(
      permissionProblems('release.yml', plantedWorkflow(['permissions: {}'], renamed)),
    ).toEqual([
      expect.stringContaining('the gated job publish-pypi is missing'),
      expect.stringContaining('publish-to-pypi: grants write on [id-token]'),
    ]);
  });

  // Rule 5.
  test('a schedule event starts only the scanner jobs: ci.yml has the one schedule, and every other job excludes the event', () => {
    expect(scheduledJobs(textOf('ci.yml')).sort()).toEqual([...SCANNERS].sort());
    for (const [name, text] of files) {
      expect(scheduleProblems(name, text)).toEqual([]);
      if (name !== 'ci.yml') {
        expect([name, triggerNames(parseWorkflow(text)).includes('schedule')]).toEqual([
          name,
          false,
        ]);
      }
    }
    for (const id of SCANNERS) {
      expect([id, ci.jobs[id].if]).toEqual([id, undefined]);
    }
  });

  test('the schedule reader flags a job that would start on the event, one whose if is a status function, skips a job that needs an excluded one, and reads both spellings of the exclusion (planted control)', () => {
    const top = ['on:', '  schedule:', '    - cron: "0 0 * * 1"'];
    const excluded = "if: github.event_name != 'schedule'";
    const text = plantedWorkflow(top, {
      'dep-audit': [RUNNER],
      'secret-scan': [RUNNER],
      build: [RUNNER, excluded],
      later: [RUNNER, 'needs: [build]'],
      wrapped: [RUNNER, "if: ${{ github.event_name != 'schedule' }}"],
      stray: [RUNNER],
      conditional: [RUNNER, "if: github.event_name == 'push'"],
      gate: [RUNNER, 'needs: [build]', 'if: always()'],
    });
    expect(scheduledJobs(text)).toEqual([
      'dep-audit',
      'secret-scan',
      'stray',
      'conditional',
      'gate',
    ]);
    expect(scheduleProblems('planted.yml', text)).toEqual([
      expect.stringContaining('job stray would start on a schedule event'),
      expect.stringContaining('job conditional would start on a schedule event'),
      expect.stringContaining('job gate would start on a schedule event'),
    ]);
    // Without a schedule trigger no job starts on one.
    expect(
      scheduleProblems('planted.yml', plantedWorkflow(['on: push'], { stray: [RUNNER] })),
    ).toEqual([]);
  });

  // Beside the five.
  test('checkout keeps no token, PyPI is reached by trusted publishing, no secret is read and no workflow runs on pull_request_target or workflow_run', () => {
    for (const [name, text] of files) {
      expect(checkoutProblems(name, text)).toEqual([]);
      expect(credentialProblems(name, text)).toEqual([]);
      expect(triggerProblems(name, text)).toEqual([]);
    }
    // Pull requests build and test code that nobody reviewed yet: a release never starts from one, or from a calendar.
    expect(triggerNames(release)).not.toEqual(expect.arrayContaining(['pull_request']));
    expect(triggerNames(release)).not.toEqual(expect.arrayContaining(['schedule']));
  });

  test('the checkout, credential and trigger readers flag a persisted token, a secret, a password input and a dangerous trigger (planted control)', () => {
    const sha = 'e'.repeat(40);
    const checkout = (withPart: string): string =>
      plantedSteps(`{ uses: actions/checkout@${sha}${withPart} }`);
    expect(
      checkoutProblems('planted.yml', checkout(', with: { persist-credentials: false }')),
    ).toEqual([]);
    expect(checkoutProblems('planted.yml', checkout(''))).toEqual([
      expect.stringContaining('set persist-credentials: false'),
    ]);
    expect(
      checkoutProblems('planted.yml', checkout(', with: { persist-credentials: true }')),
    ).toHaveLength(1);
    expect(credentialProblems('planted.yml', plantedSteps('run: echo hello'))).toEqual([]);
    expect(
      credentialProblems('planted.yml', plantedJob('env:', '  TOKEN: ${{ secrets.TOKEN }}')),
    ).toEqual([expect.stringContaining('reads a secret')]);
    expect(
      credentialProblems('planted.yml', plantedJob('env:', "  TOKEN: ${{ secrets['TOKEN'] }}")),
    ).toEqual([expect.stringContaining('reads a secret')]);
    expect(
      credentialProblems('planted.yml', plantedJob('env:', '  ALL: ${{ toJSON(secrets) }}')),
    ).toEqual([expect.stringContaining('reads a secret')]);
    expect(
      credentialProblems(
        'planted.yml',
        plantedJob('uses: ./.github/workflows/called.yml', 'secrets: inherit'),
      ),
    ).toEqual([expect.stringContaining('passes every secret on to a called workflow')]);
    expect(
      credentialProblems(
        'planted.yml',
        plantedJob("secrets: 'inherit'", 'uses: ./.github/workflows/called.yml'),
      ),
    ).toEqual([expect.stringContaining('passes every secret on to a called workflow')]);
    expect(
      credentialProblems(
        'planted.yml',
        'jobs:\n  planted: { uses: ./called.yml, secrets: inherit }\n',
      ),
    ).toEqual([expect.stringContaining('passes every secret on to a called workflow')]);
    expect(
      credentialProblems('planted.yml', plantedJob('env:', '  TOKEN: ${{ SECRETS.TOKEN }}')),
    ).toEqual([expect.stringContaining('reads a secret')]);
    // GitHub evaluates an expression in a shell comment of a run block; a YAML comment is not evaluated.
    expect(
      credentialProblems(
        'planted.yml',
        plantedJob('steps:', '  - run: |', '      # ${{ secrets.TOKEN }}', '      echo x'),
      ),
    ).toEqual([expect.stringContaining('reads a secret')]);
    expect(
      credentialProblems(
        'planted.yml',
        plantedJob('# ${{ secrets.TOKEN }}', 'steps:', '  - run: echo x'),
      ),
    ).toEqual([]);
    // The word alone is not a read: no expression names it.
    expect(credentialProblems('planted.yml', plantedSteps('name: Scan for secrets'))).toEqual([]);
    expect(
      credentialProblems(
        'planted.yml',
        plantedSteps(`{ uses: pypa/gh-action-pypi-publish@${sha}, with: { packages-dir: dist/ } }`),
      ),
    ).toEqual([]);
    expect(
      credentialProblems(
        'planted.yml',
        plantedSteps(`{ uses: pypa/gh-action-pypi-publish@${sha}, with: { password: x } }`),
      ),
    ).toEqual([expect.stringContaining('sets password')]);
    expect(
      triggerProblems('planted.yml', plantedWorkflow(['on: pull_request_target'], {})),
    ).toEqual([expect.stringContaining('pull_request_target')]);
    expect(
      triggerProblems('planted.yml', plantedWorkflow(['on: [push, workflow_run]'], {})),
    ).toEqual([expect.stringContaining('workflow_run')]);
    expect(
      triggerProblems('planted.yml', plantedWorkflow(['on: [push, pull_request]'], {})),
    ).toEqual([]);
  });

  test('the release jobs run in the order of the plan, and the PyPI job waits behind the pypi environment', () => {
    expect(needsOf(release.jobs['build-release'])).toEqual(['verify-tag']);
    expect([...needsOf(release.jobs['github-release'])].sort()).toEqual([
      'build-release',
      'verify-tag',
    ]);
    expect(needsOf(release.jobs['publish-pypi'])).toEqual(['github-release']);
    expect(dependsOn(release, 'publish-pypi', 'verify-tag')).toBe(true);
    expect(release.jobs['publish-pypi'].environment).toBe('pypi');
  });

  test('the tool versions, checksums and image digests ci.yml and release.yml repeat are the ones .gitlab-ci.yml pins', () => {
    const gitlabText = read('.gitlab-ci.yml');
    const seen = new Set<string>();
    for (const [name, text] of files) {
      expect(couplingProblems(name, text, gitlab.variables, gitlabText)).toEqual([]);
      for (const job of Object.values(parseWorkflow(text).jobs)) {
        for (const key of Object.keys(job.env ?? {})) {
          if (TOOL_KEYS.includes(key)) seen.add(key);
        }
      }
    }
    expect([...seen].sort()).toEqual([...TOOL_KEYS].sort());
  });

  test('the coupling reader flags a tool pin that differs and a digest GitLab does not pin (planted control)', () => {
    const variables = { UV_VERSION: '0.13.6' };
    const digest = 'f'.repeat(64);
    const gitlabText = `image: x@sha256:${digest}`;
    expect(
      couplingProblems(
        'planted.yml',
        plantedJob('env:', "  UV_VERSION: '0.13.6'"),
        variables,
        gitlabText,
      ),
    ).toEqual([]);
    expect(
      couplingProblems(
        'planted.yml',
        plantedJob('env:', "  UV_VERSION: '0.13.7'"),
        variables,
        gitlabText,
      ),
    ).toEqual([expect.stringContaining('UV_VERSION is 0.13.7, .gitlab-ci.yml pins 0.13.6')]);
    expect(
      couplingProblems(
        'planted.yml',
        plantedJob(`container: y@sha256:${digest}`),
        variables,
        gitlabText,
      ),
    ).toEqual([]);
    expect(
      couplingProblems(
        'planted.yml',
        plantedJob(`container: y@sha256:${'0'.repeat(64)}`),
        variables,
        gitlabText,
      ),
    ).toEqual([expect.stringContaining('is not one .gitlab-ci.yml pins')]);
    // A digest that only a comment of .gitlab-ci.yml holds is not pinned there.
    expect(
      couplingProblems(
        'planted.yml',
        plantedJob(`container: y@sha256:${digest}`),
        variables,
        `# image: x@sha256:${digest}`,
      ),
    ).toEqual([expect.stringContaining('is not one .gitlab-ci.yml pins')]);
    // The pin may be overridden at any level: the workflow, a step (a job's own env is the case above).
    expect(
      couplingProblems(
        'planted.yml',
        plantedWorkflow(['env:', "  UV_VERSION: '0.13.7'"], { planted: [RUNNER] }),
        variables,
        gitlabText,
      ),
    ).toEqual([expect.stringContaining('the workflow: UV_VERSION is 0.13.7')]);
    expect(
      couplingProblems(
        'planted.yml',
        plantedJob('steps:', '  - run: echo x', '    env:', "      UV_VERSION: '0.14.0'"),
        variables,
        gitlabText,
      ),
    ).toEqual([expect.stringContaining('planted step 0: UV_VERSION is 0.14.0')]);
    // A literal version in a download URL stands beside the variable and can drift from it.
    const url = (path: string): string => plantedSteps(`run: curl -LsSf https://${path}`);
    expect(
      couplingProblems('planted.yml', url('astral.sh/uv/0.13.6/install.sh'), variables, gitlabText),
    ).toEqual([expect.stringContaining('a download URL names a literal version')]);
    expect(
      couplingProblems(
        'planted.yml',
        url('github.com/o/r/releases/download/v1.2.3/x'),
        variables,
        gitlabText,
      ),
    ).toEqual([expect.stringContaining('a download URL names a literal version')]);
    expect(
      couplingProblems(
        'planted.yml',
        url('astral.sh/uv/${UV_VERSION}/install.sh'),
        variables,
        gitlabText,
      ),
    ).toEqual([]);
    expect(
      couplingProblems(
        'planted.yml',
        url('github.com/o/r/releases/download/v${TOOL_VERSION}/x'),
        variables,
        gitlabText,
      ),
    ).toEqual([]);
    // A run script can move a pin for itself or for later steps: an assignment, an export, or the environment file.
    for (const script of [
      'UV_VERSION=0.14.0 curl -LsSf https://astral.sh/uv/${UV_VERSION}/install.sh',
      'export OSV_SCANNER_VERSION=9.9.9',
      'echo "GITLEAKS_VERSION=9.9.9" >> "$GITHUB_ENV"',
    ]) {
      expect(
        couplingProblems('planted.yml', plantedSteps(`run: ${script}`), variables, gitlabText),
      ).toEqual([expect.stringContaining('a run script sets a tool pin or writes GITHUB_ENV')]);
    }
    expect(
      couplingProblems(
        'planted.yml',
        plantedSteps('run: echo "${UV_VERSION}"'),
        variables,
        gitlabText,
      ),
    ).toEqual([]);
  });

  test.each(['drift-check', 'schema-drift', 'dotnet-target-gate', 'scrub-generic'])(
    'the %s job runs the script of the job of the same name in .gitlab-ci.yml, line for line, and nothing hides its failure',
    (name) => {
      // The scripts that test/ci-supply-chain.test.ts runs from .gitlab-ci.yml (the net8.0 gate, the generic scrub) are the
      // ones the workflow runs, and the two regeneration jobs are exact ports.
      const expected = (gitlab[name] as { script: string[] }).script.join('\n').trimEnd();
      expect(expected.length).toBeGreaterThan(0);
      expect(portProblems(name, ci.jobs[name], expected, ci.defaults)).toEqual([]);
    },
  );

  test('the port reader flags a script one line off, a step or job that hides the failure, and a missing job (planted control)', () => {
    const script = ['set -e', 'echo one', 'echo two'].join('\n');
    const job = (...lines: string[]): WorkflowJob =>
      parseWorkflow(plantedJob(...lines)).jobs.planted;
    const run = ['  - run: |', '      set -e', '      echo one', '      echo two'];
    // `extra` is a key of the step, written after the script at the step's own indentation.
    const stepWith = (extra: string): string[] => ['steps:', ...run, `    ${extra}`];
    expect(portProblems('p', job('steps:', ...run), script)).toEqual([]);
    expect(
      portProblems(
        'p',
        job('steps:', '  - run: |', '      set -e', '      echo one', '      echo three'),
        script,
      ),
    ).toEqual([expect.stringContaining('0 steps run the script')]);
    expect(portProblems('p', job('steps:', ...run, ...run), script)).toEqual([
      expect.stringContaining('2 steps run the script'),
    ]);
    expect(portProblems('p', job(...stepWith('if: always()')), script)).toEqual([
      expect.stringContaining('the step sets if'),
    ]);
    expect(portProblems('p', job(...stepWith('continue-on-error: true')), script)).toEqual([
      expect.stringContaining('the step sets continue-on-error'),
    ]);
    expect(portProblems('p', job(...stepWith('working-directory: sub')), script)).toEqual([
      expect.stringContaining('the step sets working-directory'),
    ]);
    expect(portProblems('p', job(...stepWith('shell: bash {0}')), script)).toEqual([
      expect.stringContaining('the step sets shell'),
    ]);
    expect(portProblems('p', job('continue-on-error: true', 'steps:', ...run), script)).toEqual([
      expect.stringContaining('the job sets continue-on-error'),
    ]);
    expect(portProblems('p', undefined, script)).toEqual(['p: the job does not exist']);
    // The defaults block can drop -e and pipefail (a shell of `bash {0}`) or move the directory, at the job or the workflow.
    expect(
      portProblems(
        'p',
        job('defaults:', '  run:', "    shell: 'bash {0}'", 'steps:', ...run),
        script,
      ),
    ).toEqual([expect.stringContaining('the job sets defaults')]);
    expect(
      portProblems('p', job('steps:', ...run), script, { run: { shell: 'bash {0}' } }),
    ).toEqual([expect.stringContaining('the workflow default shell is bash {0}, not bash')]);
    expect(
      portProblems('p', job('steps:', ...run), script, { run: { 'working-directory': 'sub' } }),
    ).toEqual([expect.stringContaining('the workflow sets a default working-directory')]);
    expect(portProblems('p', job('steps:', ...run), script, { run: { shell: 'bash' } })).toEqual(
      [],
    );
  });
});
