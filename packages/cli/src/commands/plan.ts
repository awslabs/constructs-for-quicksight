// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';
import { ListDashboardVersionsCommand } from '@aws-sdk/client-quicksight';
import type { QuickSightClient } from '@aws-sdk/client-quicksight';
import type { Command } from 'commander';
import { ResourceType } from '@cfq/core';
import type { ManifestEntry } from '@cfq/core';
import { readAssembly } from '../assembly/readAssembly';
import { createAwsContext } from '../aws/context';
import {
  asResourceStatus,
  describeResource,
  listSpaceResources,
  refuseOtherTopicKind,
} from '../aws/describe';
import type { AttachedResource, DescribeResult } from '../aws/describe';
import { refuseUnplannable, RESOURCE_OPS } from '../aws/resourceOps';
import { CliExitError, refuse } from '../errors';
import { checkBindingArn, checkBindingShape, resolvePlaceholders } from '../placeholders';
import type { DatasetBindings, Identity } from '../placeholders';
import { decideSteps, failedStatusNote, refuseUnsettled, unsentTagsNote } from '../plan/decide';
import type { LatestVersion, StepInputs } from '../plan/decide';
import type { Plan, PlanStep } from '../plan/types';
import {
  resourceIdOf,
  toPermissionsInput,
  toResourcesInput,
  toUpdateInput,
  unsentTagKeys,
  withoutAttached,
} from '../plan/updateInput';
import { confineInputs, emitInputs, planDigest, staleInputs, writePlan } from '../plan/writePlan';
import { silentIo, ioOf } from '../run';
import type { Io } from '../run';

/**
 * `out` defaults to `<assembly>/cfq.plan.json` and must end in `.plan.json`. `emitInputs` is the
 * `--emit-inputs` directory: a strict subdirectory of the assembly through `confinePath` (which creates
 * nothing), created only when that test succeeds, and cleared of an earlier run's files or refused. An `out` that
 * lies inside that directory is refused up front: the directory is cleared and refilled, and the plan file is not
 * one of its files.
 */
export interface PlanOptions {
  assembly: string;
  out?: string;
  region?: string;
  profile?: string;
  emitInputs?: string;
}

/** `<assembly>/cfq.plan.json`: inside the directory the gitignore line covers, one per assembly. */
export function defaultPlanPath(assembly: string): string {
  return path.join(path.resolve(assembly), 'cfq.plan.json');
}

/** The refusal for an `--out` outside the `*.plan.json` gitignore pattern. */
export const OUT_SUFFIX_MESSAGE =
  '--out must end in .plan.json (the gitignore guidance covers *.plan.json)';

/**
 * The entry's `datasets` map, checked before any of its bodies are resolved, every binding whether or not a placeholder
 * reads it: each sets exactly one of `resourceId` and `dataSetArn`; a `resourceId` binding must name a DataSet entry
 * of this manifest, else the ARN `cfq plan` would build names a dataset that does not exist; a `dataSetArn` binding
 * must be a dataset ARN in the partition, region and account the plan runs under. Each of those would otherwise
 * surface at apply, the stage the plan exists to beat.
 */
function bindingsOf(
  entry: ManifestEntry,
  dataSetIds: ReadonlySet<string>,
  identity: Identity,
): DatasetBindings {
  const map = entry.datasets ?? {};
  const where = `manifest.json: ${entry.constructPath} `;
  for (const [identifier, binding] of Object.entries(map)) {
    checkBindingShape(identifier, binding, where);
    if (binding.resourceId !== undefined && !dataSetIds.has(binding.resourceId)) {
      refuse(
        `manifest.json: ${entry.constructPath} datasets["${identifier}"].resourceId "${binding.resourceId}" names no DataSet entry in the manifest`,
      );
    }
    if (binding.dataSetArn !== undefined) {
      checkBindingArn(identifier, binding.dataSetArn, identity, where);
    }
  }
  return map;
}

/**
 * A request body must name the account the credentials are for: a body that names another account, or none, would
 * otherwise write a plan that `cfq apply` refuses (its own check of every body), or an account the service refuses
 * after earlier steps changed AWS. `file` is the assembly file the body came from.
 */
function requireAccount(body: Record<string, unknown>, account: string, file: string): void {
  const named = Object.hasOwn(body, 'AwsAccountId') ? body['AwsAccountId'] : undefined;
  if (named === undefined || named === null) {
    refuse(`${file}: carries no AwsAccountId; the credentials account is ${account}`);
  }
  if (named !== account) {
    refuse(
      `${file}: AwsAccountId is ${JSON.stringify(named)}; the credentials account is ${account}`,
    );
  }
}

/** The real path of a file's directory: the deepest existing ancestor through `realpath`, the missing tail rejoined. */
function realParentOf(file: string): string {
  let existing = path.dirname(file);
  const tail: string[] = [];
  while (!fs.existsSync(existing)) {
    const up = path.dirname(existing);
    if (up === existing) break;
    tail.unshift(path.basename(existing));
    existing = up;
  }
  return path.join(fs.realpathSync.native(existing), ...tail);
}

/**
 * Whether the real path `dir` is `root` or lies under it. The default file systems of macOS and Windows ignore case, and
 * `realpath` does not rewrite a missing tail, so `Inputs` and `inputs` are told apart by the strings there although
 * they will be one directory once made: on those platforms the test ignores case, and the extra refusal it can give on
 * a case-sensitive volume is harmless.
 */
function isAtOrUnder(dir: string, root: string): boolean {
  const ignoreCase = process.platform === 'darwin' || process.platform === 'win32';
  const d = ignoreCase ? dir.toLowerCase() : dir;
  const r = ignoreCase ? root.toLowerCase() : root;
  return d === r || d.startsWith(`${r}${path.sep}`);
}

/**
 * The refusal for a plan file whose directory is the `--emit-inputs` directory, read from the file system after the plan
 * is written: the directory's device and inode against the plan file's directory, which no spelling of a path can
 * hide. It runs before `emitInputs` clears the directory, so the clearing never removes or trips over the plan. A
 * directory that does not exist yet is nothing to clear and passes. The plan file stays where it was written.
 */
export function refuseSameDirectory(planFile: string, inputsDir: string): void {
  let inputs: fs.Stats;
  try {
    inputs = fs.statSync(inputsDir);
  } catch {
    return;
  }
  const planDir = fs.statSync(path.dirname(planFile));
  if (planDir.dev === inputs.dev && planDir.ino === inputs.ino) {
    refuse(
      `--out ${planFile} and the --emit-inputs directory ${inputsDir} are one directory; the plan file was written and the directory was not cleared; choose an --out outside it`,
    );
  }
}

/**
 * The newest version of a dashboard, read from every page of its version list: the highest version number, whatever
 * order the service lists them in. Undefined when the list holds no version. The describe call the plan makes first
 * returns the published version, which an update in flight does not replace until it is published. A theme is not
 * listed: `DescribeTheme` without a version number describes the latest version. The refusals this function raises
 * itself (a repeated page token, a status outside the documented set) are `CliExitError`s the caller passes on
 * unchanged; the caller wraps only what the SDK throws.
 */
async function newestVersion(
  client: QuickSightClient,
  accountId: string,
  resourceId: string,
  where: string,
): Promise<LatestVersion | undefined> {
  let newest: LatestVersion | undefined;
  const seen = new Set<string>();
  let token: string | undefined;
  do {
    const out = await client.send(
      new ListDashboardVersionsCommand({
        AwsAccountId: accountId,
        DashboardId: resourceId,
        MaxResults: 100,
        NextToken: token,
      }),
    );
    const rows: ReadonlyArray<{ VersionNumber?: number; Status?: string }> =
      out.DashboardVersionSummaryList ?? [];
    token = out.NextToken;
    for (const row of rows) {
      if (typeof row.VersionNumber !== 'number') continue;
      if (newest === undefined || row.VersionNumber > newest.versionNumber) {
        newest = {
          versionNumber: row.VersionNumber,
          status: asResourceStatus(row.Status, `${where} version ${row.VersionNumber}`),
        };
      }
    }
    if (token !== undefined) {
      if (seen.has(token)) refuse(`${where}: the version list repeats its page token`);
      seen.add(token);
    }
  } while (token !== undefined);
  return newest;
}

/**
 * The resources a space already holds, left out of the request that attaches them: the service may refuse to add a resource
 * the space holds, and a space that holds them all needs no step. The read is `ListSpaceResources`, one call; its failure is
 * a refusal named like the describe call's, before any step is chosen. Null when the space holds every resource the request adds.
 */
async function missingResources(
  client: QuickSightClient,
  accountId: string,
  entry: ManifestEntry,
  resourceId: string,
  wanted: object,
): Promise<object | null> {
  let attached: AttachedResource[];
  try {
    attached = await listSpaceResources(client, accountId, resourceId);
  } catch (err) {
    return refuse(
      `${entry.constructPath}: list-${RESOURCE_OPS[entry.resourceType].opSuffix}-resources failed: ${(err as Error).name}: ${(err as Error).message}`,
    );
  }
  return withoutAttached(
    wanted as Record<string, unknown>,
    attached,
    `${entry.constructPath}: the ${RESOURCE_OPS[entry.resourceType].resources} request`,
  );
}

/** A resource with every body resolved, ready to describe. */
interface Resolved {
  readonly entry: ManifestEntry;
  readonly resourceId: string;
  readonly dataSetId: string | undefined;
  readonly inputs: StepInputs;
  /** The keys of the tags the template declares and no request of the plan carries (a space's); empty for every other type. */
  readonly unsentTags: string[];
}

/**
 * What `runPlan` returns: the plan as written, and beside it `notes`, one sentence per construct path: for a resource whose
 * update step is planned over a failed newest version or status, for a type whose row says what the update does not do (a
 * TopicV2's PublishOption), and for a space whose template declares tags that the plan does not send. It is the sentence the run
 * prints in brackets on that step's line, the parts joined by `; ` when more than one applies. `notes` is absent when there is
 * none. It is not part of the plan: it is never written to the plan file and never enters the digest, so a caller that
 * serializes or digests the result takes the plan members only.
 */
export interface PlanResult extends Plan {
  readonly notes?: Readonly<Record<string, string>>;
}

export async function runPlan(opts: PlanOptions, io: Io = silentIo()): Promise<PlanResult> {
  const planFile = opts.out ?? defaultPlanPath(opts.assembly);
  // The suffix check is the first check on the path, on the string as given, before the assembly is read and
  // before any resolution: the name ends in `.plan.json` and has a stem before it, so a bare `.plan.json`
  // refuses with the same text and the apply-result path can never be the empty stem plus `.apply.json`.
  if (!planFile.endsWith('.plan.json') || path.basename(planFile) === '.plan.json') {
    refuse(OUT_SUFFIX_MESSAGE);
  }
  const asm = readAssembly(opts.assembly);
  // The two credential-bearing outputs are checked before anything is resolved or written, so a refusal
  // leaves nothing on disk and removes nothing: `--out` above; `--emit-inputs` as a strict subdirectory of
  // the assembly (the directory is created later, at the path confinePath returned, which `inputsDir` holds
  // from here on, so a refused one never exists); and a non-empty `--emit-inputs` that holds anything but an
  // earlier run's files.
  const inputsDir =
    opts.emitInputs === undefined ? undefined : confineInputs(asm.directory, opts.emitInputs);
  if (inputsDir !== undefined) {
    // A plan file inside the directory that is cleared and refilled would be written first and then met as a file
    // `cfq plan` did not write: the run would refuse with the plan on disk, and refuse again before STS on the next run.
    if (isAtOrUnder(realParentOf(planFile), inputsDir)) {
      refuse(
        `--out ${planFile} is inside the --emit-inputs directory ${inputsDir}; choose an --out outside it (nothing written)`,
      );
    }
    staleInputs(inputsDir);
  }
  // The manifest identity is read when the app set one: its region is the default, and an account, region or
  // partition that does not match what this run resolved refuses the plan, because the ARNs core wrote at synth
  // name the identity's account and region. The account is always STS GetCallerIdentity's on the resolved
  // credentials, with or without `--profile`: `Plan.account` is what `cfq apply` compares against with the same call.
  const declared = asm.manifest.identity;
  const ctx = await createAwsContext({
    region: opts.region ?? declared?.region,
    profile: opts.profile,
  });
  if (declared?.awsAccountId !== undefined && declared.awsAccountId !== ctx.identity.account) {
    refuse(
      `manifest.json: identity.awsAccountId is ${declared.awsAccountId} but the credentials are for ${ctx.identity.account}`,
    );
  }
  if (declared?.region !== undefined && declared.region !== ctx.identity.region) {
    refuse(
      `manifest.json: identity.region is ${declared.region} but the plan region is ${ctx.identity.region}`,
    );
  }
  if (declared !== undefined && declared.partition !== ctx.identity.partition) {
    refuse(
      `manifest.json: identity.partition is ${declared.partition} but the credentials are in partition ${ctx.identity.partition}`,
    );
  }

  // First stage: resolve every resource (bindings, placeholders, resource id, data set id, update and
  // permissions bodies). Any refusal happens here, before the first QuickSight call.
  const dataSetIds = new Set(
    asm.resources
      .filter((r) => r.entry.resourceType === ResourceType.DATA_SET)
      .map((r) => r.entry.resourceId),
  );
  const resolvedAll: Resolved[] = asm.resources.map((res) => {
    const { entry } = res;
    // A type that is not plannable (a flow) is refused by its type and by the construct path, before the entry's bindings,
    // placeholders and account are resolved: what its request holds, a FlowId included, changes nothing, and nothing has been
    // described yet. (`readAssembly` has already read the request file, so a file that is no JSON object is refused there.)
    refuseUnplannable(entry.resourceType, entry.constructPath);
    const datasets = bindingsOf(entry, dataSetIds, ctx.identity);
    const resolved = resolvePlaceholders(
      res.cliInput,
      ctx.identity,
      entry.files.cliInput,
      datasets,
    );
    requireAccount(resolved, ctx.identity.account, entry.files.cliInput);
    // The synthesizer's permissions request when the manifest names one; else derived from the create input.
    let permissions: Record<string, unknown> | null;
    if (res.permissionsCliInput && entry.files.permissionsCliInput) {
      permissions = resolvePlaceholders(
        res.permissionsCliInput,
        ctx.identity,
        entry.files.permissionsCliInput,
        datasets,
      );
      requireAccount(permissions, ctx.identity.account, entry.files.permissionsCliInput);
    } else {
      permissions = toPermissionsInput(entry.resourceType, resolved);
    }
    const update = toUpdateInput(entry.resourceType, resolved);
    // A space's resources are a member of its template and of no create request, so the request that attaches them is built from
    // the template, with its arns resolved as every other body's are; a type with no such request has none.
    const attach = toResourcesInput(
      entry.resourceType,
      resolved,
      res.template,
      entry.files.template,
    );
    const resources =
      attach === null
        ? null
        : resolvePlaceholders(attach, ctx.identity, entry.files.template, datasets);
    return {
      entry,
      resourceId: resourceIdOf(entry.resourceType, resolved),
      // toUpdateInput has refused a DataSetId that is not a string, so the member is one here.
      dataSetId:
        entry.resourceType === ResourceType.REFRESH_SCHEDULE
          ? (update['DataSetId'] as string)
          : undefined,
      inputs: { create: resolved, update, permissions, resources },
      unsentTags: unsentTagKeys(entry.resourceType, res.template),
    };
  });

  // Second stage: describe each resource and decide its steps. Each chosen step inlines its resolved body;
  // nothing is written beside the plan.
  const steps: PlanStep[] = [];
  const notes = new Map<PlanStep, string>();
  for (const { entry, resourceId, dataSetId, inputs, unsentTags } of resolvedAll) {
    let describe: DescribeResult;
    try {
      describe = await describeResource(ctx.quicksight, entry.resourceType, {
        accountId: ctx.identity.account,
        resourceId,
        dataSetId,
      });
    } catch (err) {
      return refuse(
        `${entry.constructPath}: describe-${RESOURCE_OPS[entry.resourceType].opSuffix} failed: ${(err as Error).name}: ${(err as Error).message}`,
      );
    }
    // A Topic and a TopicV2 write one arn, so an id that names no topic of this construct's kind may name one of the other
    // kind, which this kind's describe call cannot see: ask for it before a create is planned over it.
    if (!describe.exists) {
      await refuseOtherTopicKind(
        ctx.quicksight,
        entry.resourceType,
        { accountId: ctx.identity.account, resourceId },
        entry.constructPath,
      );
    }
    // What the describe result alone refuses (a resource still changing, or DELETED) is said before any version list is
    // read, so a deleted dashboard whose list answers not found is told to choose a new id.
    refuseUnsettled(entry.constructPath, describe);
    // DescribeDashboard returns the published version. An update in flight sits on a newer one, so a dashboard that
    // exists has its version list read too, and the in-flight test reads the newest version. DescribeTheme returns the
    // latest version, so a theme's describe result is already the newest.
    let latest: LatestVersion | undefined;
    if (describe.exists && entry.resourceType === ResourceType.DASHBOARD) {
      try {
        latest = await newestVersion(
          ctx.quicksight,
          ctx.identity.account,
          resourceId,
          entry.constructPath,
        );
      } catch (err) {
        // The listing's own refusals already name the resource and the reason; only what the SDK threw is wrapped.
        if (err instanceof CliExitError) throw err;
        return refuse(
          `${entry.constructPath}: list-${RESOURCE_OPS[entry.resourceType].opSuffix}-versions failed: ${(err as Error).name}: ${(err as Error).message}`,
        );
      }
    }
    // A space that exists may hold some of its resources: only the ones it lacks are added, and none leaves no step.
    const stepInputs: StepInputs =
      describe.exists && entry.resourceType === ResourceType.SPACE && inputs.resources
        ? {
            ...inputs,
            resources: await missingResources(
              ctx.quicksight,
              ctx.identity.account,
              entry,
              resourceId,
              inputs.resources,
            ),
          }
        : inputs;
    const chosen = decideSteps(
      entry.resourceType,
      entry.constructPath,
      describe,
      stepInputs,
      latest,
    );
    // The update step's note: the failed status it is planned over, and what its type's row says the update does not do.
    const update = chosen.find((s) => s.operation === RESOURCE_OPS[entry.resourceType].update);
    const note = [
      failedStatusNote(entry.resourceType, describe, latest),
      RESOURCE_OPS[entry.resourceType].updateNote,
    ]
      .filter((sentence): sentence is string => sentence !== undefined)
      .join('; ');
    if (note !== '' && update !== undefined) notes.set(update, note);
    // The tags the plan does not send are said on the space's first step, beside any note it already has.
    const tagsNote = unsentTagsNote(unsentTags);
    if (tagsNote !== undefined) {
      const first = chosen[0];
      const prior = notes.get(first);
      notes.set(first, prior === undefined ? tagsNote : `${prior}; ${tagsNote}`);
    }
    steps.push(...chosen);
  }

  const body = {
    version: 1 as const,
    account: ctx.identity.account,
    region: ctx.identity.region,
    assembly: asm.directory,
    steps,
  };
  const plan: Plan = { ...body, digest: planDigest(body) };
  // The library writes the plan file, mode 0600, before it returns; the binary and the MCP tool add nothing.
  const { sha256 } = writePlan(plan, planFile);
  if (inputsDir !== undefined) refuseSameDirectory(planFile, inputsDir);
  for (const s of steps) {
    const note = notes.get(s);
    io.stdout(
      `${s.operation}  ${s.constructPath}${s.waitFor ? `  (wait for ${s.waitFor})` : ''}${note === undefined ? '' : `  [${note}]`}\n`,
    );
  }
  io.stdout(`wrote ${planFile} (${steps.length} steps)\n`);
  io.stdout(`plan sha256 ${sha256}  (pin apply with --plan-sha256)\n`);
  if (inputsDir !== undefined) {
    const files = emitInputs(plan, inputsDir);
    io.stdout(
      `wrote ${files.length} file(s) under ${inputsDir} (${files.length - 2} --cli-input-json step files, README.md and .gitignore)\n`,
    );
  }
  if (notes.size === 0) return plan;
  return {
    ...plan,
    notes: Object.fromEntries([...notes].map(([step, note]) => [step.constructPath, note])),
  };
}

/**
 * The binary makes a relative `--out` or `--emit-inputs` argument absolute before any check, as
 * `process.cwd() + path.sep + arg`: the shell's meaning of a relative path, by string concatenation and
 * never through `path.resolve`, which would collapse a `..` that confinePath's walk must see and the kernel
 * must resolve. An absolute argument is passed as given. So `runPlan` writes exactly the `out` it receives
 * and confinePath never sees a relative candidate from the binary. This rule is the binary's alone: a shell
 * argument's relative path means the shell's current directory, and a tool argument's does not. The suffix
 * check on `--out` reads the basename of the raw argument, which the concatenation does not change, so it
 * is still the first check on the path.
 */
export function absoluteArg(arg: string): string {
  return path.isAbsolute(arg) ? arg : `${process.cwd()}${path.sep}${arg}`;
}

export function registerPlanCommand(program: Command): void {
  program
    .command('plan')
    .summary('Describe resources and write an ordered create/update plan')
    .description(
      'Describe each resource in an assembly and write an ordered plan of create/update steps. An existing resource gets an update step on every plan, whether or not it changed, and applying a dashboard or theme update adds a new version each time. The plan grants permissions only: a principal removed from the construct keeps its access until you revoke it. It adds the resources of a space only, so a resource removed from the construct stays attached, and it sends none of the tags of a space.',
    )
    .requiredOption('--assembly <dir>', 'cfq.out directory written by cfq synth')
    .option(
      '--out <file>',
      'plan file to write (default: <assembly>/cfq.plan.json; must end in .plan.json): one self-contained file, mode 0600, with every request body inlined; a relative path is taken from the current directory',
    )
    .option(
      '--emit-inputs <dir>',
      "also write the steps in plan order as numbered --cli-input-json files, a publish-step template, a README and a .gitignore into <dir>: a strict subdirectory of the assembly, created if missing, empty or holding only an earlier run's files (mode 0600); --out may not lie inside it; a relative path is taken from the current directory",
    )
    .option(
      '--region <region>',
      'AWS region (default: the manifest identity region, then AWS_REGION)',
    )
    .option('--profile <profile>', 'AWS profile from the default credential chain')
    .action(async (opts: PlanOptions, cmd: Command) => {
      await runPlan(
        {
          ...opts,
          out: opts.out === undefined ? undefined : absoluteArg(opts.out),
          emitInputs: opts.emitInputs === undefined ? undefined : absoluteArg(opts.emitInputs),
        },
        ioOf(cmd),
      );
    });
}
