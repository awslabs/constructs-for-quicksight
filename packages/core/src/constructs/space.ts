// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { Construct } from 'constructs';
import { InAppDataSetArnError } from '../errors';
import { SpaceResourceType } from '../generated';
import { validateResourceProperties } from '../generated/validators';
import type { QuickSightApp } from './app';
import {
  DATASET_PLACEHOLDER_PREFIX,
  inAppResourceOrSubPathId,
  judgeArnOfKind,
  resourceKindOfArn,
} from './arn';
import type { AppIdentity } from './arn';
import { charLength, CliOperation, QuickSightResource, ResourceType } from './resource';
import type { QuickSightResourceProps } from './resource';
import { describeInstance, isPlainObject, toApiBody, toApiJson } from './serialize';

/**
 * One QuickSight resource attached to a Space, written as a `SpaceResource` of the CloudFormation schema (`ResourceArn` and
 * `ResourceType`). A binding is a plain object, an object literal: an instance of a class is refused, because a copy of it would
 * lose the members it holds as getters.
 */
export interface SpaceResourceBinding {
  /**
   * `TOPIC`, `DASHBOARD`, `KNOWLEDGE_BASE`, `ACTION_CONNECTOR` or `DATA_SET`: the five values of the registry schema and of the
   * UpdateSpaceResources request
   * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_SpaceResourceOperation.html).
   */
  readonly resourceType: string;
  /**
   * Exactly one of `resource` and `resourceArn`. A construct of this app: a `DataSet` for `DATA_SET`, a `Dashboard` for
   * `DASHBOARD`, a `Topic` or a `TopicV2` for `TOPIC`. It adds a `dependsOn` edge, so the resource is created first, and it is
   * written with its own arn. `KNOWLEDGE_BASE` and `ACTION_CONNECTOR` have no construct: give `resourceArn`.
   */
  readonly resource?: QuickSightResource;
  /**
   * The resource by arn, written as given. An arn that names a DataSet, a Dashboard or a Topic of this app, or something below
   * one (a dashboard's `dashboard/<id>/version/<n>`), is refused with `InAppDataSetArnError`, because an arn written by hand adds no
   * `dependsOn` edge and no `DependsOn`: bind the resource with `resource`. The refusal comes from the constructor when the
   * resource is already in the app, and from `synth()` when it is built later; the CDK adapter makes the same judgment, with the
   * same text, when it is built and again when the CDK app synthesizes. What an arn names is read from the declared
   * `resourceType` (`DATA_SET` reads `dataset/<id>`, `DASHBOARD` reads `dashboard/<id>` and `TOPIC` reads `topic/<id>`), and an arn
   * whose resource segment is `dataset/`, `dashboard/` or `topic/` must be given under the type that segment stands for: the
   * constructor refuses another `resourceType` (a dataset arn under `TOPIC`, say), with the entry's index, the type and the
   * segment, because the in-app check would otherwise never read it. Under one of those three types any other value is refused
   * too, with the entry's index and the type: an arn of another kind (an analysis arn under `DASHBOARD`), a bare id or another
   * service's arn would attach the resource under the wrong `resourceType`, as a `resource` of the wrong kind would. A value that
   * is one whole CDK token or one whole dynamic reference is not known yet and is written as given. A `KNOWLEDGE_BASE` or an
   * `ACTION_CONNECTOR` arn is never judged, because nothing of this app stands for either.
   */
  readonly resourceArn?: string;
}

export interface SpaceProps extends QuickSightResourceProps {
  /**
   * Display name, 1 to 128 characters: the bound of the registry schema and of the synth-time validator. The CreateSpace page
   * allows 1000 (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateSpace.html). Both the page and the schema
   * require it, so a space with no name is refused here.
   */
  readonly name: string;
  /** At most 512 characters, the bound of the registry schema and of the validator; the CreateSpace page allows 1000. */
  readonly description?: string;
  /**
   * The QuickSight resources attached to the space, in the order given. The template carries them as `Resources`, and `cfq plan`
   * and `cfq apply` attach them with UpdateSpaceResources after the create (see `Space`). An empty list is written as given.
   */
  readonly resources?: SpaceResourceBinding[];
}

// The service's SpaceId pattern (CreateSpace page, https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateSpace.html):
// 1 to 256 characters of `[0-9a-zA-Z-_=.+]`. The class is written with the dash last, so it cannot be read as the range `Z-_`.
// The registry schema states the length only.
const SPACE_ID = /^[0-9a-zA-Z_=.+-]+$/;

const RESOURCE_TYPES: readonly string[] = Object.values(SpaceResourceType);

interface ConstructKind {
  /** The core types that stand for the kind: a `Topic` and a `TopicV2` are both a `topic/<id>` arn, so either is a `TOPIC`. */
  readonly accepts: readonly ResourceType[];
  /** The arn segment of the kind, `<kind>/<id>`. */
  readonly arnKind: string;
  /** How the refusal of a wrong `resource:` names it. */
  readonly noun: string;
  /** How the refusal of an in-app arn names it. */
  readonly inApp: string;
}

/**
 * The resource types that have a construct: the core types that stand for each, the arn segment each is written with, and how the
 * two refusals name it. The one table the constructor and `synth()` both read.
 */
const BOUND_BY_CONSTRUCT = new Map<string, ConstructKind>([
  [
    SpaceResourceType.DATA_SET,
    {
      accepts: [ResourceType.DATA_SET],
      arnKind: 'dataset',
      noun: 'a DataSet construct',
      inApp: 'DataSet',
    },
  ],
  [
    SpaceResourceType.DASHBOARD,
    {
      accepts: [ResourceType.DASHBOARD],
      arnKind: 'dashboard',
      noun: 'a Dashboard construct',
      inApp: 'Dashboard',
    },
  ],
  [
    SpaceResourceType.TOPIC,
    {
      accepts: [ResourceType.TOPIC, ResourceType.TOPIC_V2],
      arnKind: 'topic',
      noun: 'a Topic or TopicV2 construct',
      inApp: 'Topic',
    },
  ],
]);

/** A `resourceArn` written by hand that names a resource of the app: where it is, which resource, and what to do instead. */
interface InAppResourceArn {
  /** The member path, `resources[<i>].resourceArn`. */
  readonly member: string;
  /** The `resourceId` of the resource the arn names. */
  readonly id: string;
  /** The remedy sentence of the refusal. */
  readonly remedy: string;
}

/**
 * The first entry of `entries` whose `resourceArn`, given by hand, names a DataSet, a Dashboard or a Topic or TopicV2 among
 * `inTree`, or something below one, or undefined. The one check behind every refusal of such an arn, reached through
 * `Space._inAppArnRefusal`: the constructor passes the resources the tree holds when the space is built, `synth()` and the CDK
 * adapter the whole app, so a resource built after the space is caught there. An entry with a `resource` is the remedy and is
 * never judged, a type with no construct is never judged, and a placeholder is skipped (it is refused by the constructor). The
 * match is `inAppResourceOrSubPathId` on the arn segment of the declared type, which reads an app that lacks its account or its
 * region by the id alone (the account and the region are compared only when the app knows both).
 *
 * Internal: this file's barrel entry names `Space`, `SpaceProps` and `SpaceResourceBinding` only, so this is outside the jsii
 * surface. It is reached through `Space._inAppArnRefusal` alone.
 */
function findInAppResourceArn(
  entries: readonly SpaceResourceBinding[],
  inTree: readonly QuickSightResource[],
  identity: AppIdentity,
): InAppResourceArn | undefined {
  for (const [i, entry] of entries.entries()) {
    const kind = BOUND_BY_CONSTRUCT.get(entry.resourceType);
    const arn = entry.resourceArn;
    if (
      entry.resource !== undefined ||
      kind === undefined ||
      typeof arn !== 'string' ||
      arn.startsWith(DATASET_PLACEHOLDER_PREFIX)
    ) {
      continue;
    }
    const id = inAppResourceOrSubPathId(arn, kind.arnKind, identity);
    if (
      id !== undefined &&
      inTree.some((r) => kind.accepts.includes(r.resourceType) && r.resourceId === id)
    ) {
      const member = `resources[${i}].resourceArn`;
      return { member, id, remedy: `use \`resource:\` for an in-app ${kind.inApp}` };
    }
  }
  return undefined;
}

/** The members of an entry that its copy has to carry: a member held on the entry's prototype is not copied. */
const ENTRY_MEMBERS: readonly string[] = ['resourceType', 'resource', 'resourceArn'];

/** What reading one entry gave: its copy, or the sentence (after `resources[<i>]: `) that refuses it. */
type EntryRead = { readonly copy: SpaceResourceBinding } | { readonly refusal: string };

/**
 * Reads one caller-supplied entry: the shape check and the copy. Pure, and every read of the entry is made here and nowhere else,
 * so the caller can hold all of them to one guard: a getter, a proxy trap or a revoked proxy that throws on any of them is the
 * caller's to refuse, by name.
 *
 * An entry that is not an object is refused first. So is one that is not a plain object, named by `describeInstance` (the one
 * naming the serializer uses): an instance of a class holds its members as getters on the prototype, which a copy leaves behind.
 * `isPlainObject` admits an object whose prototype has no prototype of its own (any realm's `Object.prototype` is one, and so is
 * an object made with `Object.create(null)` that holds members), so a member the entry answers to but does not own is asked for
 * by name: the copy would drop it, and the refusal would read "got undefined" where the entry is a shape.
 */
function readEntry(entry: unknown): EntryRead {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
    return {
      refusal:
        'an entry must be an object with a resourceType and exactly one of resource or resourceArn',
    };
  }
  if (
    !isPlainObject(entry) ||
    ENTRY_MEMBERS.some(
      (member) => member in entry && !Object.prototype.hasOwnProperty.call(entry, member),
    )
  ) {
    return {
      refusal: `an entry must be a plain object, not ${describeInstance(entry)}; give its resourceType and its resource or resourceArn in an object literal`,
    };
  }
  return { copy: { ...(entry as unknown as SpaceResourceBinding) } };
}

/** Whether `resource` is a QuickSightResource of one of the core types that stand for `kind`. */
function isResourceOfKind(resource: unknown, kind: ConstructKind): boolean {
  return (
    QuickSightResource.isQuickSightResource(resource) &&
    kind.accepts.includes((resource as QuickSightResource).resourceType)
  );
}

/** The text of a thrown value for a refusal: an Error's message, else the value as a string, else a fixed phrase when even that throws. */
function whyOf(detail: unknown): string {
  try {
    return detail instanceof Error ? detail.message : String(detail);
  } catch {
    return 'a value that cannot be shown was thrown';
  }
}

/**
 * A space: `AWS::QuickSight::Space`, created by CreateSpace and updated by UpdateSpace.
 *
 * - CreateSpace takes the space id, a name and a description, and UpdateSpace takes a name and a description
 *   (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateSpace.html and API_UpdateSpace.html). Both bodies are
 *   flat and neither takes resources, permissions or tags, so the create request and the update request are the same two
 *   members and no table reshapes or respells them. UpdateSpace requires neither member; this class always writes the name.
 * - The grants are one separate request, `toPermissionsCliInput()`, which is UpdateSpacePermissions
 *   (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_UpdateSpacePermissions.html). The resources are another,
 *   UpdateSpaceResources (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_UpdateSpaceResources.html), which takes
 *   `AddResources` and `RemoveResources`: `cfq plan` and `cfq apply` send `AddResources` only, after the create or the update,
 *   with the resources the template declares (for a space that exists, the ones it does not hold yet), so a resource removed from
 *   this construct stays attached. The tags are the one member no request of this package sends: CreateSpace and UpdateSpace take
 *   none, and the TagResource page lists no space among the resources it tags (data set, data source, dashboard, template, topic
 *   and user; https://docs.aws.amazon.com/quicksight/latest/APIReference/API_TagResource.html), so `cfq plan` says it will not
 *   send them, and the template, whose CloudFormation resource has `Tags` as a property, is their one writer.
 * - `SpaceId` and `AwsAccountId` are create-only in the registry schema.
 * - The arn is `arn:<partition>:quicksight:<region>:<account>:space/<SpaceId>`: the Arn pattern of the registry schema, and the
 *   `space` resource type of the Service Authorization Reference
 *   (https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonquicksight.html).
 */
export class Space extends QuickSightResource {
  public readonly name: string;

  /**
   * The SpaceResourceBinding list as checked at construction, a fresh copy on every read (empty when the prop was omitted): a
   * change to the returned array or to an entry moves nothing the space renders or edges it reads. A `resourceArn` that names a
   * DataSet, a Dashboard or a Topic of the same app, or something below one, is refused with `InAppDataSetArnError` (the member
   * path `resources[<i>].resourceArn`), by the constructor when that resource is already in the tree and by `synth()` when it is
   * built later. A hand-written arn adds no dependsOn edge, so the manifest would not order the resource before the space, which is
   * the order `cfq plan` follows, and the template would carry no `DependsOn`, so CloudFormation could create the space beside it
   * (the CDK adapter makes the same judgment, with the same text); `resource:` is the remedy. A resource listed twice, by
   * construct or by arn, is listed twice here and written once in the template, which holds `Resources` as an unordered set.
   */
  public get resources(): SpaceResourceBinding[] {
    return (this.checked.resources ?? []).map((r) => ({ ...r }));
  }

  /**
   * The values the constructor checked, kept here and rendered from, so a caller that changes the props object, the `resources`
   * array or an entry after construction changes nothing: every check ran on these values.
   */
  private readonly checked: {
    readonly description: string | undefined;
    readonly resources: readonly SpaceResourceBinding[] | undefined;
  };

  constructor(scope: Construct, id: string, props: SpaceProps) {
    super(scope, id, ResourceType.SPACE, props);
    // `super(scope, id, ...)` has put this node in the tree. Every refusal below goes through `_refuse`, so a refused construction
    // leaves no node in the tree, and the one catch after the checks, the base class's own shape (resource.ts), takes the node out
    // for a throw that no check named: nothing the checks read can leave a half-built Space behind.
    try {
      const p = this.node.path;
      // Each prop is read once, and what is checked is what is kept: a props object whose members are getters, or a proxy, answers
      // on every read, so a second read after the checks could hold what the checks never saw. A read that throws (a getter, a
      // proxy trap, a revoked proxy) is refused by name like any other.
      const name = this.readOrRefuse('name', () => props.name as unknown);
      const description = this.readOrRefuse('description', () => props.description as unknown);
      const entries = this.readOrRefuse('resources', () => props.resources as unknown);
      if (!SPACE_ID.test(this.resourceId) || this.resourceId.length > 256) {
        this._refuse(
          new Error(
            `${p}: resourceId "${this.resourceId}" must match ^[0-9a-zA-Z_=.+-]+$ and be at most 256 characters`,
          ),
        );
      }
      // Only `undefined` is absent: a `null` or a value of another type is refused by name.
      if (typeof name !== 'string' || name.length < 1 || charLength(name) > 128) {
        this._refuse(new Error(`${p}: name must be 1 to 128 characters`));
      }
      if (
        description !== undefined &&
        (typeof description !== 'string' || charLength(description) > 512)
      ) {
        this._refuse(new Error(`${p}: description must be a string of at most 512 characters`));
      }
      let bindings: SpaceResourceBinding[] | undefined;
      if (entries !== undefined) {
        // The array test and the length are reads too: a revoked proxy, or a length that throws, is refused by name.
        if (!this.readOrRefuse('resources', () => Array.isArray(entries))) {
          this._refuse(
            new Error(`${p}: resources must be an array of SpaceResourceBinding entries`),
          );
        }
        // An index loop over a length read once, so a hole in a sparse array is read as the undefined entry it is and refused. Each
        // entry is read and copied as it is met, and the copy is what is kept.
        const list = entries as unknown[];
        const count = this.readOrRefuse('resources', () => list.length);
        bindings = [];
        for (let i = 0; i < count; i++) {
          bindings.push(this.copiedEntry(list, i));
        }
      }
      this.name = name as string;
      this.checked = { description: description as string | undefined, resources: bindings };
      // The template carries the grants and the tags, and no request does: the rules judge the definition, which holds neither, so
      // the registry's bounds on the two are held here.
      this.refuseTemplateBounds();
      // The in-app arn check, against the resources the tree holds now: a resource built after this space is `synth()`'s and the
      // CDK adapter's. The app is read only when an arn given by hand has a construct to name, so a space with none keeps working
      // under any root.
      if (
        bindings !== undefined &&
        bindings.some((b) => b.resource === undefined && BOUND_BY_CONSTRUCT.has(b.resourceType))
      ) {
        const refusal = this._inAppArnRefusal(this.appOrRefuse());
        if (refusal !== undefined) {
          this._refuse(refusal);
        }
      }
      // Every concrete constructor ends with the base's _assertSameAppOrRefuse(), which judges referencedResources() (this class's
      // override, read from the field just set), so a SpaceResourceBinding.resource of another QuickSightApp is refused here with
      // the base's one foreign-app text.
      this._assertSameAppOrRefuse();
    } catch (error) {
      // A refusal above has already taken the node out, and taking it out again changes nothing: the error is rethrown as it is.
      this._refuse(error);
    }
  }

  /**
   * @internal Not a public member: the refusal of a `resourceArn` written by hand that names a DataSet, a Dashboard or a Topic or
   * TopicV2 of `app` as it stands now, or something below one, or undefined. The one judgment behind every refusal of such an
   * arn: the constructor makes it over the resources the tree holds when the space is built, `synth()` over the whole app, and the
   * CDK adapter when it is built and again when the CDK app synthesizes, because a stack never calls `synth()`. All three judge by
   * `findInAppResourceArn`, so an app that lacks its account or its region is judged by the id alone, the declared `resourceType`
   * decides what an arn can name, and the error is one class with one text. It returns the error and does not throw it: the caller decides what
   * refusing means (no node in the tree, nothing written, no node in the stack). Underscore-prefixed and tagged internal, so jsii
   * leaves it out of the assembly (as `DataSource._synthFindings`), and still visible to `@cfq/cdk` in the declarations.
   */
  public _inAppArnRefusal(app: QuickSightApp = this.app): InAppDataSetArnError | undefined {
    const named = findInAppResourceArn(this.checked.resources ?? [], app.resources(), app.identity);
    return named === undefined
      ? undefined
      : new InAppDataSetArnError(
          named.member,
          named.id,
          this.node.path,
          named.member,
          named.remedy,
        );
  }

  /** The `SpaceResource` body in the CloudFormation spelling: Name, Description and Resources, flat. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  public toDefinition(): { [key: string]: any } {
    return toApiJson(this.details()) as { [key: string]: unknown };
  }

  protected arnKind(): string {
    return 'space';
  }

  protected idFieldName(): string {
    return 'SpaceId';
  }

  /**
   * @internal CreateSpace takes no Permissions (the API page lists none); the grants go through the separate
   * UpdateSpacePermissions request, `toPermissionsCliInput()`. The template is the other rendering: the CloudFormation resource
   * has a `Permissions` property, so `cfnProperties()` writes the grants itself.
   */
  protected _acceptsInlinePermissions(): boolean {
    return false;
  }

  /**
   * @internal CreateSpace takes no Tags (the API page lists none), so the create request carries none. The CloudFormation
   * resource has a `Tags` property, so `cfnProperties()` writes them itself.
   */
  protected _acceptsTags(): boolean {
    return false;
  }

  /** The base's edges plus every SpaceResourceBinding.resource, read from the field the constructor set. */
  protected referencedResources(): QuickSightResource[] {
    return [
      ...super.referencedResources(),
      ...(this.checked?.resources ?? []).flatMap((r) => (r.resource ? [r.resource] : [])),
    ];
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected requestBody(_operation: CliOperation): { [key: string]: any } {
    // CreateSpace and UpdateSpace take the same Name and Description. The API-side pass of the generated tables is the identity
    // today, and a future SpaceResource row takes effect with no change here.
    return toApiBody('Space', { name: this.name, description: this.checked.description });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected cfnProperties(): { [key: string]: any } {
    // The template carries the resources, the grants and the tags, which the base leaves out because the create request has
    // none of them.
    const body = toApiJson(this.details()) as { [key: string]: unknown };
    if (this.permissions.length > 0) {
      body.Permissions = toApiJson(this.permissions);
    }
    const tags = Object.entries(this.tags);
    if (tags.length > 0) {
      body.Tags = tags.map(([Key, Value]) => ({ Key, Value }));
    }
    return body;
  }

  /** `this.app` for a constructor: a root that is no QuickSightApp refuses through `_refuse`, with the getter's own text. */
  private appOrRefuse(): QuickSightApp {
    try {
      return this.app;
    } catch (error) {
      return this._refuse(error);
    }
  }

  /**
   * One read of caller-supplied data: a getter, a proxy trap or a revoked proxy that throws is refused by name, through `_refuse`,
   * so the node leaves the tree like it does for any other refusal.
   */
  private readOrRefuse<T>(what: string, read: () => T): T {
    try {
      return read();
    } catch (detail) {
      return this._refuse(
        new Error(`${this.node.path}: ${what} could not be read: ${whyOf(detail)}`),
      );
    }
  }

  /**
   * One `resources` entry as the constructor keeps it: a copy, taken before anything is judged. Every read of the caller's list
   * and of the entry (the index, the shape, the prototype, the members) is made inside one guard, by `readEntry`, so a getter or a
   * proxy trap that throws is refused by name and the node leaves the tree. An entry that is no object is refused first, and so is
   * one that is not a plain object: an instance of a class holds its members as getters on the prototype, which a copy leaves
   * behind, so it would pass every check on its own reads and be kept empty. The members are read once, by the copy, and every
   * check below reads the copy, so the entry that is judged is the entry that is rendered.
   */
  private copiedEntry(list: readonly unknown[], i: number): SpaceResourceBinding {
    const at = `${this.node.path}: resources[${i}]`;
    let read: EntryRead;
    try {
      read = readEntry(list[i]);
    } catch (detail) {
      return this._refuse(new Error(`${at}: an entry could not be read: ${whyOf(detail)}`));
    }
    if ('refusal' in read) {
      return this._refuse(new Error(`${at}: ${read.refusal}`));
    }
    this.refuseResource(read.copy, i);
    return read.copy;
  }

  /** The refusals of one `resources` entry, through `_refuse`; `e` is the copy `copiedEntry` took. */
  private refuseResource(e: SpaceResourceBinding, i: number): void {
    const at = `${this.node.path}: resources[${i}]`;
    const type = e.resourceType as unknown;
    if (typeof type !== 'string' || !RESOURCE_TYPES.includes(type)) {
      const shown = typeof type === 'string' ? `"${type}"` : type === null ? 'null' : typeof type;
      this._refuse(
        new Error(`${at}: resourceType must be one of ${RESOURCE_TYPES.join(', ')}, got ${shown}`),
      );
    }
    const bound = BOUND_BY_CONSTRUCT.get(type as string);
    // Only `undefined` is absent: a `null`, a non-resource and a resource of another type (a Theme of this very app) are each
    // refused by name, where the reference's arn would be written as the ResourceArn of a resource of the wrong kind.
    const resource = e.resource as unknown;
    if (resource !== undefined) {
      if (bound === undefined) {
        this._refuse(new Error(`${at}: ${String(type)} has no construct; give resourceArn`));
      } else if (
        !this.readOrRefuse(`resources[${i}].resource`, () => isResourceOfKind(resource, bound))
      ) {
        this._refuse(
          new Error(`${at}: resource must be ${bound.noun} for resourceType ${String(type)}`),
        );
      }
    }
    const arn = e.resourceArn as unknown;
    if (arn !== undefined && typeof arn !== 'string') {
      this._refuse(new Error(`${at}: resourceArn must be a string`));
    }
    if ((resource === undefined) === (arn === undefined)) {
      this._refuse(new Error(`${at}: exactly one of resource or resourceArn is required`));
    }
    if (typeof arn === 'string') {
      if (arn.length === 0) {
        this._refuse(
          new Error(
            `${at}: resourceArn must not be empty; give an arn${bound === undefined ? '' : ' or use resource:'}`,
          ),
        );
      }
      // A placeholder arn is a definition resource's: nothing resolves it for a Space, so it would reach the template as written.
      if (arn.startsWith(DATASET_PLACEHOLDER_PREFIX)) {
        this._refuse(
          new Error(
            `${at}: resourceArn must be a real arn, not the dataset placeholder ${arn}; bind a DataSet with resource:`,
          ),
        );
      }
      // The arn is a reference of its own kind whatever the entry says: a `dataset/`, `dashboard/` or `topic/` arn is that resource,
      // so another `resourceType` would hide a reference the in-app check never reads (it reads the segment of the declared type).
      // The kinds are the table the check reads and the parse is the check's own (`resourceIdWithSubPath`), whatever account and
      // region the arn names; an arn of any other kind is refused for its kind below.
      const segment = resourceKindOfArn(
        arn,
        [...BOUND_BY_CONSTRUCT.values()].map((kind) => kind.arnKind),
      );
      const expected = [...BOUND_BY_CONSTRUCT].find(([, kind]) => kind.arnKind === segment)?.[0];
      if (expected !== undefined && expected !== type) {
        this._refuse(
          new Error(
            `${at}: resourceType ${String(type)} does not match resourceArn, whose resource segment is "${segment}/": a "${segment}/" arn is resourceType ${expected}`,
          ),
        );
      }
      // A type that has a construct reads one kind of arn, so the arn must be one, as a `resource:` must be a construct of that
      // kind: an analysis arn under DASHBOARD, a bare id or another service's arn would be attached under the wrong ResourceType.
      // The shape is `judgeArnOfKind`'s, with a path below the id admitted; a value that is one whole token or one whole dynamic
      // reference is not known yet and is written as given.
      if (bound !== undefined && judgeArnOfKind(arn, bound.arnKind, true) === 'bad') {
        this._refuse(
          new Error(
            `${at}: resourceArn must be a ${bound.arnKind} arn for resourceType ${String(type)}`,
          ),
        );
      }
    }
  }

  /**
   * The registry's bounds on the two members that are not in the create request (the grants and the tags), through the generated
   * validator of the type, as the template renders them: at most 200 tags, and 1 to 20 actions in a grant (the Space variants).
   * CFQ-SCHEMA-001 judges `toDefinition()`, which holds neither, and the create and update requests take neither (the grants go
   * out as UpdateSpacePermissions), so without this a template CloudFormation would refuse synthesizes clean. The identity
   * members of the object judged are placeholders that satisfy their own bounds, and only the violations under `/Tags` and
   * `/Permissions` are read.
   */
  private refuseTemplateBounds(): void {
    // A member is judged when the template writes it, by the test `cfnProperties()` makes: an empty grant list or tag list is
    // left out there, so it is left out here too, and a minimum the schema puts on either list cannot refuse a space whose
    // template carries no such member.
    const permissions = this.permissions;
    const tags = Object.entries(this.tags);
    const violations = validateResourceProperties('Space', {
      AwsAccountId: '000000000000',
      SpaceId: 'x',
      Name: 'x',
      ...(permissions.length > 0 ? { Permissions: toApiJson(permissions) } : {}),
      ...(tags.length > 0 ? { Tags: tags.map(([Key, Value]) => ({ Key, Value })) } : {}),
    }).filter((v) => v.path.startsWith('/Tags') || v.path.startsWith('/Permissions'));
    if (violations.length > 0) {
      this._refuse(
        new Error(
          `${this.node.path}: the template's ${violations[0].path} is outside the registry schema's bounds: ${violations[0].message}`,
        ),
      );
    }
  }

  /** The SpaceResource members in the camelCase model spelling, from the values the constructor checked. */
  private details(): { [key: string]: unknown } {
    // A resource listed twice, by construct or by arn, is written once, at the place of its first listing: the registry schema
    // holds `Resources` as an unordered set (`insertionOrder: false`), so a repeat is the same member, and `dependencies()` lists a
    // resource once for the same reason.
    const seen = new Set<string>();
    return {
      name: this.name,
      description: this.checked.description,
      // The arn written is the reference's own; a `resource:` is read here, so a placeholder identity is filled as for any arn.
      resources: this.checked.resources?.flatMap((r) => {
        const resourceArn = r.resource ? r.resource.arn : r.resourceArn;
        const key = JSON.stringify([r.resourceType, resourceArn]);
        if (seen.has(key)) {
          return [];
        }
        seen.add(key);
        return [{ resourceArn, resourceType: r.resourceType }];
      }),
    };
  }
}
