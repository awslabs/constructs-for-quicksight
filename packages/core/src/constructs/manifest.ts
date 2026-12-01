// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { duplicateResourceIdText, fileStem, shortenFileName, writePrivate } from '../assembly';
import {
  PENDING_SIDECAR,
  RUN_SIDECAR,
  asciiLower,
  checkEntryFileNames,
  isPlainManifestName,
  isRefusedOutdir,
  isReservedName,
  manifestNotRecognized,
  parseManifestFile,
} from '../assembly/reader';
import {
  CaseFoldCollisionError,
  DependencyCycleError,
  InAppDataSetArnError,
  ValidationError,
} from '../errors';
import { RuleSeverity } from '../types';
import type { ColumnSchema, RuleFinding } from '../types';
import type { QuickSightApp } from './app';
import { DATASET_PLACEHOLDER_PREFIX, inAppDataSetId } from './arn';
import type { AppIdentity } from './arn';
import type { DataSet } from './data-set';
import type { DataSource } from './data-source';
import { declarationMember } from './definition-resource';
import type { DefinitionResource } from './definition-resource';
import type { RefreshSchedule } from './refresh-schedule';
import { CliOperation, ResourceType } from './resource';
import type { QuickSightResource } from './resource';
import type { Space } from './space';
import type { Topic } from './topic';
import type { TopicV2 } from './topic-v2';

export interface CloudAssembly {
  readonly directory: string;
  readonly manifest: Manifest;
  readonly warnings: RuleFinding[];
}

export interface Manifest {
  /** The documented constant 1 (jsii has no literal types); a reader refuses any other value. */
  readonly version: number;
  /** What the app was built with, so `cfq plan` reads account, region and partition from the assembly. */
  readonly identity?: AppIdentity;
  readonly resources: ManifestEntry[];
  /** `false` in the interim manifest of a run in progress, `true` in the finished one; absent in a manifest written before the member existed. A reader refuses `false`. */
  readonly complete?: boolean;
}

export interface ManifestFiles {
  /** Percent-encoded construct path plus suffix, relative to the assembly; readers open these, never a re-derived name. */
  readonly cliInput: string;
  readonly template: string;
  readonly permissionsCliInput?: string;
}

/** How a dashboard or analysis binds one dataset identifier: exactly one of the two is set. A named struct, because jsii carries no inline object type in a map value. */
export interface ManifestDataSetBinding {
  /** The `resourceId` of a DataSet entry of the same manifest. */
  readonly resourceId?: string;
  /** An external dataset's arn, as declared. */
  readonly dataSetArn?: string;
}

export interface ManifestEntry {
  readonly constructPath: string;
  /** `resourceType`, not `type` (a Go reserved word); the manifest.json key is `resourceType` too. */
  readonly resourceType: ResourceType;
  readonly resourceId: string;
  readonly files: ManifestFiles;
  /** Construct paths of the resources that must exist first, one entry per resource, sorted by construct path (ordinal). It is the sorted set of the resource's dependencies, not the order they appear in the manifest. */
  readonly dependsOn: string[];
  readonly findings: RuleFinding[];
  /** Dashboard and Analysis entries only: every DataSetIdentifier the declarations carry, mapped to its binding; the manifest.json key is `datasets`. */
  readonly datasets?: { [identifier: string]: ManifestDataSetBinding };
  /** DataSet entries only, and only when `DataSet.schemaForRules()` is DEFINED: that value (`outputColumns()`, the DataPrep output schema in canonical order; a refused chain throws before any entry is written), which `cfq validate --assembly` reads as the dataset's schema; ABSENT, never `[]`, when it is undefined (a raw physical table whose columns cannot be read), so a reader tells "unknown" from "no columns"; the manifest.json key is `outputColumns`. */
  readonly outputColumns?: ColumnSchema[];
}

/** A binary min-heap on the path string (ordinal, by UTF-16 code unit): the ready set of `orderResources`. */
class PathHeap {
  private readonly items: string[] = [];

  public get size(): number {
    return this.items.length;
  }

  public push(path: string): void {
    const a = this.items;
    let i = a.push(path) - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (a[parent] <= path) {
        break;
      }
      a[i] = a[parent];
      i = parent;
    }
    a[i] = path;
  }

  public pop(): string {
    const a = this.items;
    const top = a[0];
    const last = a.pop() as string;
    if (a.length > 0) {
      let i = 0;
      for (;;) {
        let child = 2 * i + 1;
        if (child >= a.length) {
          break;
        }
        if (child + 1 < a.length && a[child + 1] < a[child]) {
          child += 1;
        }
        if (last <= a[child]) {
          break;
        }
        a[i] = a[child];
        i = child;
      }
      a[i] = last;
    }
    return top;
  }
}

/**
 * Kahn's algorithm over `dependencies()`; among the ready nodes the lexically smallest construct path goes first (ordinal, by
 * UTF-16 code unit), so the order is the same on every run and in every runtime. A cycle is refused with the cycle's paths in
 * order.
 */
export function orderResources(resources: QuickSightResource[]): QuickSightResource[] {
  const byPath = new Map(resources.map((r) => [r.node.path, r] as const));
  const deps = new Map<string, string[]>();
  const indegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const r of resources) {
    const d = r.dependencies().map((x) => x.node.path);
    deps.set(r.node.path, d);
    indegree.set(r.node.path, d.length);
    for (const p of d) {
      const list = dependents.get(p);
      if (list === undefined) {
        dependents.set(p, [r.node.path]);
      } else {
        list.push(r.node.path);
      }
    }
  }
  const ordered: QuickSightResource[] = [];
  const ready = new PathHeap();
  for (const [p, n] of indegree) {
    if (n === 0) {
      ready.push(p);
    }
  }
  while (ready.size > 0) {
    const next = ready.pop();
    ordered.push(byPath.get(next) as QuickSightResource);
    for (const dependent of dependents.get(next) ?? []) {
      const n = (indegree.get(dependent) as number) - 1;
      indegree.set(dependent, n);
      if (n === 0) {
        ready.push(dependent);
      }
    }
  }
  if (ordered.length < resources.length) {
    const stuck = [...indegree.entries()].filter(([, n]) => n > 0).map(([p]) => p);
    throw new DependencyCycleError(findCycle(deps, stuck));
  }
  return ordered;
}

/**
 * Walks from the lexically first stuck node along stuck dependencies until a node repeats. Bounded: every step adds a node not
 * yet seen from the finite stuck set. Every stuck node has at least one stuck dependency (its indegree never reached zero
 * because a dependency was never popped, and a dependency never popped is stuck), so the step is always defined.
 */
function findCycle(deps: Map<string, string[]>, stuck: string[]): string[] {
  const stuckSet = new Set(stuck);
  const seen: string[] = [];
  const seenSet = new Set<string>();
  let cur = [...stuck].sort()[0];
  while (!seenSet.has(cur)) {
    seen.push(cur);
    seenSet.add(cur);
    const next = [...(deps.get(cur) ?? [])].sort().find((d) => stuckSet.has(d));
    cur = next as string;
  }
  return [...seen.slice(seen.indexOf(cur)), cur];
}

/**
 * The logical id of the one resource in a per-resource template. CloudFormation spells a logical id with ASCII letters and
 * digits only, and a resource id may hold a dash, an underscore or a dot (and a non-ASCII letter), so the id is its ASCII letters
 * and digits (the first 200, which keeps the id far under the 255-character limit) followed by the first 8 hex of the sha256 of
 * the whole resource id. The hash keeps two ids that fold to one alphanumeric string (`a.b`, `a-b`, `ab`) apart. The real id is
 * in the properties (`DataSourceId` and the like); the logical id only names the entry.
 */
function logicalId(resourceId: string): string {
  return (
    resourceId.replace(/[^A-Za-z0-9]/g, '').slice(0, 200) +
    createHash('sha256').update(resourceId).digest('hex').slice(0, 8)
  );
}

/**
 * Branches on `resourceType` and not on `instanceof`: `QuickSightApp.resources()` walks by the resource brand, so a Dashboard
 * of a second loaded copy of the package is in the list and must take the same paths as one of this copy.
 */
function isDefinitionResource(r: QuickSightResource): r is DefinitionResource {
  return r.resourceType === ResourceType.DASHBOARD || r.resourceType === ResourceType.ANALYSIS;
}

/**
 * Validates every resource and renders every file's bytes IN MEMORY, throwing before the caller touches the directory, so a
 * refused synth writes nothing. `files` is the writer's private hand-off, keyed by file name; every key ends in a literal
 * suffix, so no user text is ever a bare key of it.
 */
export function synthesize(
  app: QuickSightApp,
): CloudAssembly & { readonly files: { [name: string]: unknown } } {
  const ordered = orderResources(app.resources());
  // Every FINAL file name (stem plus suffix) is claimed once, by the construct path that writes it, before any rule runs, so one
  // mistake has one message shape and nothing is rendered for a name that is taken. The claim is over the name after ASCII
  // lowercasing, so it also refuses a repeat that only a case-insensitive file system sees; equal folded stems always give equal
  // `.cli-input.json` names, so it subsumes a check of the stems alone. `Warehouse` with permissions writes
  // `Warehouse.permissions.cli-input.json`, which is also the request of the construct `Warehouse.permissions`: two bodies for one
  // name though no two stems are equal.
  const claimed = new Map<string, string>();
  const claim = (path: string, name: string): void => {
    const key = name.replace(/[A-Z]/g, (c) => c.toLowerCase());
    const prior = claimed.get(key);
    if (prior !== undefined) {
      throw new CaseFoldCollisionError([prior, path], name);
    }
    claimed.set(key, path);
  };
  const permissionsOf = new Map<QuickSightResource, { [key: string]: unknown } | undefined>();
  for (const r of ordered) {
    // The one file name at both call sites (synth here, `cfq plan --emit-inputs` in the cli): encode, then shorten.
    const stem = shortenFileName(fileStem(r.node.path));
    claim(r.node.path, `${stem}.cli-input.json`);
    claim(r.node.path, `${stem}.template.json`);
    const perms = r.toPermissionsCliInput();
    permissionsOf.set(r, perms);
    if (perms) {
      claim(r.node.path, `${stem}.permissions.cli-input.json`);
    }
  }
  // The in-app-arn check again, over the whole app and over every member that names a DataSet by arn or id, before the rules
  // run, as the cycle and case-fold refusals are. Construction compared a Dashboard's or Analysis's dataSetArn declarations
  // against the DataSets the tree held at that moment, so a DataSet constructed after the resource that names it is caught
  // here, with the same class and message (`<constructPath> <member>: use \`dataSet:\` ...`; the member is spelled by the same
  // `declarationMember` the constructor used, so a definition-carried declaration names the definition). A Topic's
  // TopicDataSet.dataSetArn and a TopicV2's TopicV2DataSet.dataSetArn (each by its trailing `dataset/<id>`), a RefreshSchedule's
  // public `dataSetId` (set for a bare id only; no dependsOn signal is read) and a DataSet chain's parent arns (read from the
  // serialized definition: a v3 SourceTableMap entry's DataSet.DataSetArn, the parent sitting under the generated member
  // `DataSet` beside `PhysicalTableId`, for the source table ids the DataSet does not bind; a raw v2 LogicalTableMap entry's
  // Source.DataSetArn) have no construction-time check and are checked here only, the member path standing in for the
  // declaration identifier. "Names a DataSet" is the match rule, `inAppDataSetId`: the trailing id, plus the arn's account and
  // region under a complete identity, so a same-id arn elsewhere is external and passes. A placeholder is not an arn and is
  // skipped; a `dataSet:` reference adds the dependsOn edge and is the remedy in every case, never refused; a bound v3 parent's
  // resolved arn names an in-app DataSet by design and is SKIPPED by source table id, the identifiers the DataSet's public
  // boundParents() lists.
  const dataSetIds = new Set(
    ordered.filter((r) => r.resourceType === ResourceType.DATA_SET).map((r) => r.resourceId),
  );
  const inAppId = (arn: unknown): string | undefined => {
    if (typeof arn !== 'string' || arn.startsWith(DATASET_PLACEHOLDER_PREFIX)) {
      return undefined;
    }
    const id = inAppDataSetId(arn, app.identity);
    return id !== undefined && dataSetIds.has(id) ? id : undefined;
  };
  for (const r of ordered) {
    const path = r.node.path;
    if (isDefinitionResource(r)) {
      for (const d of r.declarations()) {
        const id = inAppId(d.dataSetArn);
        if (id !== undefined) {
          throw new InAppDataSetArnError(
            d.identifier,
            id,
            path,
            declarationMember(r, d.identifier),
          );
        }
      }
    } else if (r.resourceType === ResourceType.TOPIC) {
      // What is judged is what is RENDERED, as the DataSet branch below judges its `toDefinition()`: the arn each entry is written
      // with. A `dataSet:` reference is written with the data set's own arn and is the remedy, never refused; `dataSets` is the
      // construct's copy of its checked list, read only to tell a reference from an arn given by hand.
      const topic = r as Topic;
      const rendered = (topic.toDefinition().DataSets ?? []) as Array<{ DatasetArn?: unknown }>;
      for (const [i, d] of topic.dataSets.entries()) {
        if (d.dataSet !== undefined) {
          continue;
        }
        const id = inAppId(rendered[i]?.DatasetArn);
        if (id !== undefined) {
          throw new InAppDataSetArnError(
            `dataSets[${i}].dataSetArn`,
            id,
            path,
            `dataSets[${i}].dataSetArn`,
          );
        }
      }
    } else if (r.resourceType === ResourceType.TOPIC_V2) {
      // The same judgment as a Topic's, over what a TopicV2 renders: the arn each `dataSets` entry is written with, a `dataSet:`
      // reference being written with the data set's own arn and never refused. A relation endpoint is not read here: a relation
      // adds no edge of its own, and the TopicV2 constructor refuses any endpoint that is not one of those arns, so an endpoint that
      // names a DataSet of this app is the arn of a `dataSet:` entry (which orders it first) or of a hand-written entry, which this
      // pass refuses as that entry.
      const topic = r as TopicV2;
      const rendered = (topic.toDefinition().DataSets ?? []) as Array<{ DataSetArn?: unknown }>;
      for (const [i, d] of topic.dataSets.entries()) {
        if (d.dataSet !== undefined) {
          continue;
        }
        const id = inAppId(rendered[i]?.DataSetArn);
        if (id !== undefined) {
          throw new InAppDataSetArnError(
            `dataSets[${i}].dataSetArn`,
            id,
            path,
            `dataSets[${i}].dataSetArn`,
          );
        }
      }
    } else if (r.resourceType === ResourceType.SPACE) {
      // The Space constructor's own check, over the whole app: the constructor judged the resources the tree held when the space
      // was built, so a data set, dashboard or topic built after it, which a hand-written arn names, is caught here. A `resource:`
      // reference is written with the construct's own arn and is the remedy, never refused; a knowledge base or an action
      // connector has no construct, so an arn of either names nothing of this app. The arn of a version or another path below a
      // resource names the resource too. The judgment is the Space's own, `_inAppArnRefusal`, the one the constructor and the CDK
      // adapter make as well, so the three agree on what an arn names, by the id alone in an app that lacks its account or its region.
      // Branches on `resourceType` like the rest of this file, so a SPACE that is not this copy's `Space` (a second loaded copy of
      // the package, or a subclass of the protected base that claims the type) may lack the method, and the call would fail with a
      // bare TypeError. Such a resource is refused by name here, as a foreign DataSource is below.
      if (typeof (r as Partial<Space>)._inAppArnRefusal !== 'function') {
        throw new Error(`${r.node.path}: claims Space but is not this package's Space`);
      }
      const refusal = (r as Space)._inAppArnRefusal(app);
      if (refusal !== undefined) {
        throw refusal;
      }
    } else if (r.resourceType === ResourceType.REFRESH_SCHEDULE) {
      // The public member is set for a bare id only (undefined for a schedule bound through `dataSet:`), so it is the one
      // signal read; a bare id has no account or region and is matched by the id alone.
      const s = r as RefreshSchedule;
      if (s.dataSetId !== undefined && dataSetIds.has(s.dataSetId)) {
        throw new InAppDataSetArnError('dataSetId', s.dataSetId, path, 'dataSetId');
      }
    } else if (r.resourceType === ResourceType.DATA_SET) {
      // The parents a chain names by hand, in the shape the request carries them (the IDataPrep interface gives no other view of its
      // sources). A bound parent renders as the parent's real arn under a complete identity, so every source table id the public
      // boundParents() lists is SKIPPED; the hazard is the hand-written arn under an UNBOUND source table id.
      const def = r.toDefinition();
      const bound = new Set((r as DataSet).boundParents().map((d) => d.identifier));
      const sources = (def.DataPrepConfiguration?.SourceTableMap ?? {}) as {
        [sourceTableId: string]: { DataSet?: { DataSetArn?: unknown } };
      };
      for (const [sourceTableId, src] of Object.entries(sources)) {
        if (bound.has(sourceTableId)) {
          continue;
        }
        const id = inAppId(src?.DataSet?.DataSetArn);
        if (id !== undefined) {
          const member = `SourceTableMap[${sourceTableId}].DataSet.DataSetArn`;
          throw new InAppDataSetArnError(member, id, path, member);
        }
      }
      // A v2 Source cannot bind, so its remedy is its own.
      const logical = (def.LogicalTableMap ?? {}) as {
        [key: string]: { Source?: { DataSetArn?: unknown } };
      };
      for (const [key, table] of Object.entries(logical)) {
        const id = inAppId(table?.Source?.DataSetArn);
        if (id !== undefined) {
          const member = `LogicalTableMap[${key}].Source.DataSetArn`;
          throw new InAppDataSetArnError(
            member,
            id,
            path,
            member,
            InAppDataSetArnError.V2_SOURCE_REMEDY,
          );
        }
      }
    }
  }
  // Two resources that write one AWS resource are two requests for one resource, and the second create would fail after the first
  // had changed AWS. The rule is the one `QuickSightStack` runs too, because a stack never calls `synth()`: a resourceId is the id of
  // one resource of one type, except that a Topic and a TopicV2 write one arn and that a RefreshSchedule's id is scoped to its data
  // set (`@cfq/core/assembly`, ../assembly/resource-ids).
  const duplicate = duplicateResourceIdText(ordered);
  if (duplicate !== undefined) {
    throw new Error(duplicate);
  }
  // Every resource that carries no definition (the DataSets included) is validated before any Dashboard or Analysis, so a
  // refused chain is collected as the DataSet's own finding before a definition resource builds its rule context; the
  // definition resources then read a bound DataSet's refusal through the public getter and add CFQ-DATASET-009. The
  // topological order already puts every BOUND DataSet first (the dependsOn edge), so the split covers only a DataSet no
  // resource binds. Either way it is a performance choice and not a correctness dependency: a DataSet simulates at most once,
  // by whichever of validate(), outputColumns() or dataPrepRefusal runs first, and the getter simulates itself.
  const findingsOf = new Map<QuickSightResource, RuleFinding[]>();
  for (const r of [
    ...ordered.filter((x) => !isDefinitionResource(x)),
    ...ordered.filter((x) => isDefinitionResource(x)),
  ]) {
    findingsOf.set(r, r.validate());
  }
  // The synth-only pass: `synth()` always writes the create request beside the template, so what that request cannot hold is
  // refused here, with the other synth refusals, and never in the resource's own target-neutral `validate()`.
  for (const r of ordered) {
    if (r.resourceType !== ResourceType.DATA_SOURCE) {
      continue;
    }
    // Branches on `resourceType` like the rest of this file, so a DATA_SOURCE that is not this copy's `DataSource` (a second loaded
    // copy of the package, or a subclass of the protected base that claims the type) may lack the method. Such a resource would get
    // none of the synth-only CFQ-DATASOURCE checks while claiming the type that carries them, so it is refused by name here rather
    // than written with a create request nothing has checked.
    if (typeof (r as Partial<DataSource>)._synthFindings !== 'function') {
      throw new Error(`${r.node.path}: claims DataSource but is not this package's DataSource`);
    }
    findingsOf.set(r, [
      ...(findingsOf.get(r) as RuleFinding[]),
      ...(r as DataSource)._synthFindings(),
    ]);
  }
  const validated = ordered.map((r) => ({
    resource: r,
    findings: findingsOf.get(r) as RuleFinding[],
  }));
  const findings = validated.flatMap((v) => v.findings);
  const errors = findings.filter((f) => f.severity === RuleSeverity.ERROR);
  if (errors.length > 0) {
    throw new ValidationError(errors);
  }
  const files: { [name: string]: unknown } = {};
  const entries: ManifestEntry[] = validated.map(({ resource: r, findings: own }) => {
    // The names were claimed above, so one body can never replace another under the same key of `files`.
    const stem = shortenFileName(fileStem(r.node.path));
    const cliInput = `${stem}.cli-input.json`;
    const template = `${stem}.template.json`;
    const permissionsCliInput = `${stem}.permissions.cli-input.json`;
    files[cliInput] = r.toCliInput(CliOperation.CREATE);
    const cfn = r.toCloudFormation();
    files[template] = {
      Resources: { [logicalId(r.resourceId)]: { Type: cfn.cfnType, Properties: cfn.properties } },
    };
    const perms = permissionsOf.get(r);
    const manifestFiles: ManifestFiles = perms
      ? { cliInput, template, permissionsCliInput }
      : { cliInput, template };
    if (perms) {
      files[permissionsCliInput] = perms;
    }
    const entry: ManifestEntry = {
      constructPath: r.node.path,
      resourceType: r.resourceType,
      resourceId: r.resourceId,
      files: manifestFiles,
      dependsOn: r
        .dependencies()
        .map((d) => d.node.path)
        .sort(),
      findings: own,
    };
    // A Dashboard or Analysis entry maps each declaration identifier to its binding (an unbound placeholder never gets here:
    // toCliInput refused it above). A DataSet entry carries its output schema and, when its v3 chain binds a parent through
    // ParentDataSet.dataSet, the same map keyed by SOURCE TABLE ID with `{ resourceId }` of the parent entry, written from the
    // DataSet's public boundParents(), so cfq plan fills a DataSet body as it fills a Dashboard's (QuickSightStack reads
    // boundParents() itself and never this map). Other types carry neither member. The maps hold user text as keys, so they have
    // no prototype: an identifier of `__proto__` is an own key that JSON.stringify writes.
    if (isDefinitionResource(r)) {
      const datasets: { [identifier: string]: ManifestDataSetBinding } = Object.create(null);
      for (const d of r.declarations()) {
        datasets[d.identifier] = d.dataSet
          ? { resourceId: d.dataSet.resourceId }
          : { dataSetArn: d.dataSetArn as string };
      }
      return { ...entry, datasets };
    }
    if (r.resourceType === ResourceType.DATA_SET) {
      const parents = (r as DataSet).boundParents();
      // The member is written only when the schema is DEFINED: undefined means the columns cannot be read, and the manifest says
      // so by leaving the member out, never by writing [] (a refused chain never gets here: synth threw above).
      const schema = (r as DataSet).schemaForRules();
      const withColumns: ManifestEntry =
        schema === undefined ? entry : { ...entry, outputColumns: schema };
      if (parents.length === 0) {
        return withColumns;
      }
      const datasets: { [sourceTableId: string]: ManifestDataSetBinding } = Object.create(null);
      for (const d of parents) {
        datasets[d.identifier] = { resourceId: (d.dataSet as DataSet).resourceId };
      }
      return { ...withColumns, datasets };
    }
    return entry;
  });
  const manifest: Manifest = { version: 1, identity: app.identity, resources: entries };
  return {
    directory: app.outdir,
    manifest,
    warnings: findings.filter((f) => f.severity === RuleSeverity.WARNING),
    files,
  };
}

/** The bytes `synth` writes into the assembly's `.gitignore`. */
const GITIGNORE_BYTES = '*\n';

/** The one text for a directory the user owns or another tool wrote: the remedy names the two places `outdir` is set. */
function notOurDirectory(directory: string): Error {
  return new Error(
    `${directory} exists and holds no manifest.json; choose another outdir (QuickSightAppProps.outdir or CFQ_OUTDIR) or remove it yourself`,
  );
}

/** An entry `synth` never removes, whoever named it: the plan `cfq plan` wrote into the assembly and its apply result. */
const KEPT_ENTRY = /\.plan\.json$|\.apply\.json$/;

/** A dead run's temporary: the name shape the private writer makes. The one glob-shaped removal of the clearing step. */
const TEMPORARY_LEFTOVER = /^\.cfq-.*\.tmp$/;

// The sidecar's name, the path-safety predicates, `asciiLower`, `unfinishedAssemblyText`, the manifest parser and the consumer
// reader are defined in ../assembly/reader (a leaf that imports only fs and path) and reached by consumers through
// `@cfq/core/assembly` only (never `src/index.ts`, so none is in the `.jsii` assembly): `@cfq/cli` reads the same names and the
// same text instead of keeping copies that would drift.

/** The one text for an entry of the assembly directory that a run would have to write over and is not a regular file. */
function notRegularFile(directory: string, name: string): Error {
  return new Error(`${directory}/${name} exists and is not a regular file; remove it yourself`);
}

/**
 * Whether one entry of a directory with no `manifest.json` is cfq's. The entry is `lstat`ed and counts only as a REGULAR FILE,
 * so a symlink under any of these names is a user's entry. The name must be a plan file, an apply result, a leftover
 * temporary, or a `.gitignore` whose CONTENT is exactly `*` and one newline, the bytes `synth` writes (a `.gitignore` with
 * another line, or none, is a user's file).
 */
function isCfqOwned(directory: string, name: string): boolean {
  const stat = lstatSync(join(directory, name), { throwIfNoEntry: false });
  if (stat === undefined || !stat.isFile()) {
    return false;
  }
  if (name === '.gitignore') {
    return readFileSync(join(directory, name), 'utf8') === GITIGNORE_BYTES;
  }
  return (
    KEPT_ENTRY.test(asciiLower(name)) ||
    TEMPORARY_LEFTOVER.test(name) ||
    name === PENDING_SIDECAR ||
    name === RUN_SIDECAR
  );
}

/**
 * The manifest READER of the clearing step: the previous `manifest.json` is never trusted as read. It is `lstat`ed first, and
 * anything that is not a regular file (a link, which would be followed to a manifest anywhere, or a directory) is refused with
 * the not-recognized text, never read. A file that does not PARSE as JSON is refused with its own text. A parsed one must carry
 * `version === 1`, a `resources` ARRAY and, for every value under every entry's `files`, a PLAIN BASENAME in the encoder's
 * alphabet that is UNIQUE across the manifest (one name under two entries, or twice under one, is a shape failure), is not
 * RESERVED, and is either ABSENT or a REGULAR FILE by `lstat`. An ABSENT entry is SKIPPED, not refused: a run that died
 * mid-clearing leaves a manifest naming files that are already gone, and the next synth proceeds past them. An entry that
 * EXISTS and is a directory or a symlink fails the check, because the clearing never unlinks through a link. EVERY named entry
 * is validated BEFORE the caller's first unlink, so a bad one stops the whole clearing and the directory is never half-cleared.
 * Returns the entries that are PRESENT and named, for the caller to remove. It removes nothing itself.
 */
function readPreviousManifest(directory: string): string[] {
  const path = join(directory, 'manifest.json');
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined || !stat.isFile()) {
    throw manifestNotRecognized(path);
  }
  const parsed = parseManifestFile(path);
  const present: string[] = [];
  checkEntryFileNames(path, parsed.resources, (name) => {
    const named = lstatSync(join(directory, name), { throwIfNoEntry: false });
    if (named === undefined) {
      return;
    }
    if (!named.isFile()) {
      throw notRegularFile(directory, name);
    }
    present.push(name);
  });
  return present;
}

/**
 * The names a dead run's sidecar lists, for the clearing step: the sidecar is read like the manifest, never trusted. It must
 * be a regular file that parses as `{ version: 1, pending: [names] }`, every name a plain basename in the encoder's alphabet that
 * is not reserved; a name that is a plan or apply file is never removed, whoever listed it. Only the names that are PRESENT as
 * regular files are returned; one that exists and is not a regular file is refused by name. Returns [] when there is no sidecar.
 */
function readPendingSidecar(directory: string): string[] {
  const path = join(directory, PENDING_SIDECAR);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined) {
    return [];
  }
  if (!stat.isFile()) {
    throw notRegularFile(directory, PENDING_SIDECAR);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error(
      `${path} is not valid JSON; remove the directory's cfq files yourself or choose another outdir`,
    );
  }
  const pending = (parsed as { pending?: unknown } | null)?.pending;
  if (
    parsed === null ||
    typeof parsed !== 'object' ||
    (parsed as { version?: unknown }).version !== 1 ||
    !Array.isArray(pending)
  ) {
    throw new Error(
      `${path} found but not recognized; remove the directory's cfq files yourself or choose another outdir`,
    );
  }
  const present: string[] = [];
  for (const name of pending) {
    if (typeof name !== 'string' || !isPlainManifestName(name) || isReservedName(name)) {
      throw new Error(
        `${path} found but not recognized; remove the directory's cfq files yourself or choose another outdir`,
      );
    }
    const named = lstatSync(join(directory, name), { throwIfNoEntry: false });
    if (named === undefined) {
      continue;
    }
    if (!named.isFile()) {
      throw notRegularFile(directory, name);
    }
    present.push(name);
  }
  return present;
}

/**
 * Removes the `.cfq-*.tmp` leftovers of a directory the clearing step has accepted as cfq's: the temporaries the private
 * writer leaves behind in a crashed run, `synth`'s own or the cli's. The directory is cfq's by now and concurrent runs on it are
 * unsupported, so a leftover is a dead run's. Only regular files go: a link or a directory that happens to carry the name is
 * not a temporary the writer made. `*.plan.json` and `*.apply.json` are never removed.
 */
function sweepTemporaries(directory: string): void {
  for (const name of readdirSync(directory)) {
    if (TEMPORARY_LEFTOVER.test(name) && lstatSync(join(directory, name)).isFile()) {
      unlinkSync(join(directory, name));
    }
  }
}

/**
 * Refuses, by name, an entry the run is about to write that exists and is not a regular file (a directory, a link). It runs
 * inside the clearing step before the first unlink: the clearing only ever unlinks regular files, so the answer is the same
 * before and after it, and asking first means a refusal removes nothing.
 */
function refuseNonRegular(directory: string, names: readonly string[]): void {
  for (const name of names) {
    const present = lstatSync(join(directory, name), { throwIfNoEntry: false });
    if (present !== undefined && !present.isFile()) {
      throw notRegularFile(directory, name);
    }
  }
}

/**
 * CLEARING before a write. `synth` never removes the assembly directory wholesale, so a directory the user named by mistake is
 * never emptied and what another tool keeps in the assembly survives.
 *
 * - A missing directory is created by the caller, and an EMPTY one is admitted.
 * - So is one whose entries are ONLY cfq-owned (`isCfqOwned`: a plan written into a not-yet-synthesized assembly directory is
 *   the shape): the plan and apply files stay, the temporaries are swept.
 * - One that holds a `manifest.json` is the previous run's. It is read through `readPreviousManifest`, and only the entries
 *   that manifest's `files` named AND that are present are unlinked (a `*.plan.json` or `*.apply.json` never, whoever named
 *   it), then the `.cfq-*.tmp` leftovers. The list comes from the manifest and never from a glob over the directory; the one
 *   glob-shaped removal is the sweep over cfq's own temporary name shape. The old `manifest.json` is never unlinked: the
 *   caller renames a new one over it.
 * - A NON-EMPTY directory with no `manifest.json` and an entry that is not cfq-owned is a directory the user owns or another
 *   tool wrote. It is REFUSED with the one text, nothing removed and nothing written (a plain Error: a user error, not a
 *   finding).
 *
 * Nothing in this step removes a directory, recurses, or touches a path outside the reader's returned list and the sweep.
 */
function clearPreviousRun(
  directory: string,
  writing: readonly string[],
  announce: (alsoPending: readonly string[]) => void,
): void {
  if (!existsSync(directory)) {
    return;
  }
  // A regular file (or any other non-directory) at the path is refused with its own text, nothing removed and nothing
  // written, where the directory read would draw the operating system's ENOTDIR.
  if (!statSync(directory).isDirectory()) {
    throw new Error(
      `QuickSightApp.synth: outdir "${directory}" exists and is not a directory; give a directory path`,
    );
  }
  const entries = readdirSync(directory);
  if (entries.length === 0) {
    return;
  }
  if (!entries.includes('manifest.json')) {
    if (entries.every((name) => isCfqOwned(directory, name))) {
      // A dead run's sidecar lists what that run was about to write: those names go too (a sidecar is cfq's own file).
      const dead = readPendingSidecar(directory);
      refuseNonRegular(directory, writing);
      for (const name of dead) {
        if (!KEPT_ENTRY.test(asciiLower(name))) {
          unlinkSync(join(directory, name));
        }
      }
      sweepTemporaries(directory);
      return;
    }
    throw notOurDirectory(directory);
  }
  // Both lists, and every name the run will write, are validated before the first unlink, so a bad entry stops the whole
  // clearing and a refused run leaves the previous assembly as it was.
  const named = readPreviousManifest(directory);
  const orphans = readPendingSidecar(directory);
  refuseNonRegular(directory, writing);
  // The previous manifest still says `complete: true` and stays until the new one is renamed over it, so the sidecar that makes
  // a reader refuse the directory is written BEFORE the first unlink, listing the files about to go as well as the new run's.
  announce([...named, ...orphans]);
  for (const name of new Set([...named, ...orphans])) {
    if (!KEPT_ENTRY.test(asciiLower(name))) {
      unlinkSync(join(directory, name));
    }
  }
  // The previous run's sidecar describes files that are about to go; the new run writes its own after the final manifest.
  const previousRun = lstatSync(join(directory, RUN_SIDECAR), { throwIfNoEntry: false });
  if (previousRun !== undefined && previousRun.isFile()) {
    unlinkSync(join(directory, RUN_SIDECAR));
  }
  sweepTemporaries(directory);
}

/**
 * Writes the assembly. Everything is validated and every file's bytes are rendered in memory by `synthesize` before the
 * directory is touched, so a refused synth leaves the filesystem as it was. The directory is then cleared by
 * `clearPreviousRun`, which `lstat`s every name the run is about to write BEFORE its first unlink: one that exists and is not a
 * regular file (a directory, a link) is refused by name with nothing removed and nothing written, so the previous assembly stays
 * byte for byte. The completion signal is explicit and is not the manifest alone: a sidecar `.cfq-pending.json` listing the
 * names the run is about to write, and the previous run's files about to be removed, is written before the first unlink (so the
 * previous manifest, still `complete: true`, is never left beside half-removed files with no sidecar), then the manifest with an EMPTY `resources` list and `complete: false` over
 * any old `manifest.json` (the finished manifest carries `complete: true`; `readAssemblyManifest` refuses the interim one, so a
 * crashed assembly never reads as a finished synth of an empty app; never the previous run's manifest beside this run's bodies, and never a
 * reader binding placeholders from a stale `datasets` map), then the `.gitignore` (the one line `*`, so the assembly is
 * ignored whatever `outdir` is named) and every resource file, then the full `manifest.json` LAST, and then the sidecar is
 * removed. So `manifest.json` is written last, and a run that dies at any point leaves the sidecar: the next synth's clearing
 * removes the names it lists (the orphans of the dead run), and a reader that finds the sidecar refuses the assembly as half
 * written. Every file goes through `writePrivate`, so nothing is written through a link.
 *
 * Two synths into one outdir at once are unsupported, and are detected rather than prevented: no lock file is used (a stale
 * lock from a killed run would block every later synth, and consumers in other jsii languages share no lock primitive). After
 * the final manifest the run writes `manifest.run.json`, a per-run nonce and the sha256 of the bytes it wrote for
 * `manifest.json` and each resource file. `readAssemblyManifest` re-hashes those files and refuses a directory in which a file
 * is not the one the sidecar names, which is what the files of two interleaved runs look like.
 */
export function writeAssembly(app: QuickSightApp, directory: string): CloudAssembly {
  const { files, manifest, warnings } = synthesize(app);
  // `QuickSightApp` refuses an empty outdir at construction; the empty string stays here as the second line of defense.
  if (isRefusedOutdir(directory)) {
    throw new Error(`QuickSightApp.synth: refusing to write the assembly into "${directory}"`);
  }
  const bodyNames = Object.keys(files);
  const writeSidecar = (alsoPending: readonly string[]): void =>
    writePrivate(
      join(directory, PENDING_SIDECAR),
      JSON.stringify(
        { version: 1, pending: [...new Set([...bodyNames, ...alsoPending])] },
        null,
        2,
      ) + '\n',
    );
  clearPreviousRun(
    directory,
    ['manifest.json', '.gitignore', PENDING_SIDECAR, RUN_SIDECAR, ...bodyNames],
    writeSidecar,
  );
  mkdirSync(directory, { recursive: true });
  writeSidecar([]);
  writePrivate(
    join(directory, 'manifest.json'),
    JSON.stringify({ ...manifest, resources: [], complete: false }, null, 2) + '\n',
  );
  writePrivate(join(directory, '.gitignore'), GITIGNORE_BYTES);
  const bodyHashes: { [name: string]: string } = {};
  for (const [name, body] of Object.entries(files)) {
    const text = JSON.stringify(body, null, 2) + '\n';
    bodyHashes[name] = createHash('sha256').update(text).digest('hex');
    writePrivate(join(directory, name), text);
  }
  const finalManifest = JSON.stringify({ ...manifest, complete: true }, null, 2) + '\n';
  writePrivate(join(directory, 'manifest.json'), finalManifest);
  const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
  const hashes: { [name: string]: string } = { 'manifest.json': sha256(finalManifest) };
  for (const name of bodyNames) {
    hashes[name] = bodyHashes[name];
  }
  writePrivate(
    join(directory, RUN_SIDECAR),
    JSON.stringify({ version: 1, run: randomBytes(8).toString('hex'), files: hashes }, null, 2) +
      '\n',
  );
  try {
    unlinkSync(join(directory, PENDING_SIDECAR));
  } catch (e) {
    // The other run of a concurrent pair removed it first; the run sidecar is what makes a reader refuse that directory.
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw e;
    }
  }
  return { directory, manifest, warnings };
}
