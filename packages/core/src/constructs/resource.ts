// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { Construct } from 'constructs';
import type { ResourcePermission } from '../generated';
import { quoted, underCredentials } from '../rules/quote';
import { walk } from '../rules/walk';
import type { ColumnSchema, RuleFinding } from '../types';
import type { QuickSightApp } from './app';
import { datasetPlaceholders, resolveIdentity, resourceArn, withoutOpaquePieces } from './arn';
import type { ResolvedIdentity } from './arn';
import { Permissions } from './permissions';
import { requirePlainJson, toApiJson } from './serialize';

/**
 * The brand `QuickSightApp`'s constructor sets on itself and the `app` getter below tests for. A type-only import of
 * `QuickSightApp` plus this marker keeps `resource.ts` -> `app.ts` off the runtime import graph: `app.ts` value-imports this
 * file (for the `isQuickSightResource` brand test in `resources()`) and, once the synthesizer exists, `manifest.ts`, which
 * value-imports the definition resource and so this file; a value import of `app.ts` here would close that loop.
 */
export const APP_MARKER = Symbol.for('@cfq/core.QuickSightApp');

/**
 * The brand the BASE constructor stamps on every resource: an own property keyed by
 * `Symbol.for('@cfq/core.QuickSightResource')`. A `Symbol.for` key is shared by every copy of `@cfq/core` in the process, so the
 * brand test holds where `instanceof` fails (a monorepo consumer with two versions, a jsii runtime beside a direct import): a
 * real resource of the other copy would otherwise be refused with the non-resource text. A module-private const, outside the
 * jsii surface; the public test is the static `QuickSightResource.isQuickSightResource()`.
 */
const RESOURCE_BRAND = Symbol.for('@cfq/core.QuickSightResource');

export enum ResourceType {
  DATA_SOURCE = 'DataSource',
  DATA_SET = 'DataSet',
  ANALYSIS = 'Analysis',
  DASHBOARD = 'Dashboard',
  THEME = 'Theme',
  TOPIC = 'Topic',
  FOLDER = 'Folder',
  REFRESH_SCHEDULE = 'RefreshSchedule',
  TOPIC_V2 = 'TopicV2',
  SPACE = 'Space',
  FLOW = 'Flow',
}

/**
 * The length of `value` in code points. The service bounds names, descriptions and ids in characters, and a JavaScript string's
 * `length` counts UTF-16 units, so a name of 2,048 emoji (4,096 units) would be refused here and accepted by the service, and a
 * name of 513 characters that is 1,025 units would be refused under a 1,024 limit it satisfies. Module-level and not exported
 * from the package index, so it is outside the jsii surface.
 */
export function charLength(value: string): number {
  return [...value].length;
}

/**
 * The resource id pattern per resource type, from the Create pages of the API reference
 * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateDashboard.html and the Analysis and Theme pages): a
 * DashboardId, AnalysisId and ThemeId are 1 to 512 characters of `[\w\-]`. The CreateDataSource and CreateDataSet pages state
 * no pattern for their id, so those types keep any non-empty string; Folder, Topic, TopicV2, Space and RefreshSchedule check
 * their own ids in their constructors.
 */
const RESOURCE_ID_PATTERN_LITERAL = /^[\w-]*$/;
const RESOURCE_ID_MAX = 512;
const RESOURCE_ID_PATTERN_TYPES: readonly ResourceType[] = [
  ResourceType.DASHBOARD,
  ResourceType.ANALYSIS,
  ResourceType.THEME,
];

/**
 * Where a key sits, as a refusal names it: the pointer of the key's member, cut at 200
 * characters. At or below a `Credentials` member the key itself reads `<redacted>`, so its text
 * is not printed.
 */
function keyPathShown(path: string): string {
  if (!underCredentials(path)) {
    return quoted(path, '');
  }
  return `${quoted(path.slice(0, path.lastIndexOf('/')), '')}/<redacted>`;
}

/** Where a refusal says the text sits: the key's pointer or the value's pointer. */
function locationOf(path: string, isKey: boolean): string {
  return isKey ? `in the key at ${keyPathShown(path)}` : `at ${quoted(path, '')}`;
}

export enum CliOperation {
  CREATE = 'create',
  UPDATE = 'update',
}

/** The `{ Type, Properties }` shape as a jsii struct; the template writer emits the capitalized keys. `cfnType`, not `type` (a Go reserved word). */
export interface CfnResource {
  readonly cfnType: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  readonly properties: { [key: string]: any };
}

export interface QuickSightResourceProps {
  /** The service-side id (`DashboardId`, `DataSetId`, ...). Required; nothing derives it from the construct path. */
  readonly resourceId: string;
  readonly permissions?: ResourcePermission[];
  readonly tags?: { [key: string]: string };
}

export abstract class QuickSightResource extends Construct {
  /**
   * The BRAND test: true when `x` is an object carrying the own property the base constructor stamps on every instance. Public
   * and jsii-visible, so a consumer in any target can ask the same question; the one test `assertSameApp()` and
   * `QuickSightApp.resources()` use for "is this a resource", never `instanceof`.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  public static isQuickSightResource(x: any): boolean {
    return (
      x !== null && typeof x === 'object' && Object.prototype.hasOwnProperty.call(x, RESOURCE_BRAND)
    );
  }

  public readonly resourceType: ResourceType;
  public readonly resourceId: string;
  /**
   * The grants, a new copy of what is rendered on every read: the array is frozen (a `push` throws a TypeError) and the grants
   * are plain objects, so a jsii consumer can read them. A grant a consumer edits belongs to that read alone: it changes nothing
   * the construct renders and nothing a later read returns, so this view always equals the rendering.
   */
  public get permissions(): ResourcePermission[] {
    return Object.freeze(Permissions.merge(this.renderedPermissions)) as ResourcePermission[];
  }
  /** The tags, a copy taken at construction and frozen: an edit throws a TypeError. */
  public readonly tags: { [key: string]: string };
  /**
   * The grants every rendering writes: a deep copy taken at construction, so nothing done to the caller's grant objects
   * afterwards reaches a rendering, and the source of every read of `permissions`.
   */
  private readonly renderedPermissions: ResourcePermission[];
  /** The tags every rendering writes: a second copy taken at construction, as for the grants. */
  private readonly renderedTags: { [key: string]: string };

  protected constructor(
    scope: Construct,
    id: string,
    resourceType: ResourceType,
    props: QuickSightResourceProps,
  ) {
    super(scope, id);
    // `super(scope, id)` has put this node in the tree; a refusal below takes it out again (see `_refuse`).
    try {
      // Only a non-empty string is an id: undefined, null and a number each draw the one text instead of a TypeError or a
      // number written into the request.
      if (typeof props.resourceId !== 'string' || props.resourceId.length === 0) {
        throw new Error(`${this.node.path}: resourceId must not be empty`);
      }
      // An unresolved CDK token (`${Token[...]}`) or dynamic reference stands for text that does not exist yet, so only the
      // literal text around one is judged, and the length bound is read on that literal text; the service checks the resolved id.
      const literalId = withoutOpaquePieces(props.resourceId);
      if (
        RESOURCE_ID_PATTERN_TYPES.includes(resourceType) &&
        (literalId.length > RESOURCE_ID_MAX || !RESOURCE_ID_PATTERN_LITERAL.test(literalId))
      ) {
        throw new Error(
          `${this.node.path}: resourceId must be 1 to ${RESOURCE_ID_MAX} characters of letters, digits, underscores and dashes`,
        );
      }
      this.resourceType = resourceType;
      this.resourceId = props.resourceId;
      // `Permissions.merge` copies every entry and its action list, so the caller's grant objects are not shared. Every
      // rendering reads this copy, and so does every read of `permissions`.
      this.renderedPermissions = Permissions.merge(props.permissions ?? []);
      const tagCopy = { ...(props.tags ?? {}) };
      this.renderedTags = { ...tagCopy };
      this.tags = Object.freeze(tagCopy);
    } catch (error) {
      this._refuse(error);
    }
    // The brand: an own property, stamped on every instance, that isQuickSightResource() reads.
    Object.defineProperty(this, RESOURCE_BRAND, { value: true });
    // The BASE constructor NEVER calls assertSameApp(): a subclass's fields, and the referencedResources() override that reads
    // them, are not set until super() has returned (TypeScript runs field initializers after it), so only the concrete class's
    // own constructor can make the call, as its last statement.
  }

  /**
   * @internal Not a public member: a refused construction leaves no node. `super(scope, id)` has already added this node to the
   * construct tree, so a constructor that then refuses its input (the base's own checks, `_assertSameAppOrRefuse()`, a concrete class's
   * checks) would leave a half-built resource that `QuickSightApp.resources()` lists and synth renders, and a retry under the
   * same id would fail with "There is already a Construct with name". This takes the node out of its parent and rethrows `error`
   * as it is, so a constructor refuses with `this._refuse(new SomeError(...))` and the caught error is the one it threw.
   * Called from a constructor only: a refusal on a later READ (`dependencies()`) is a failed check, and the node stays.
   */
  protected _refuse(error: unknown): never {
    this.node.scope?.node.tryRemoveChild(this.node.id);
    throw error;
  }

  /**
   * @internal Not a public member: the check of an optional string prop that
   * the service bounds to 1 to `max` characters, for a constructor, through `_refuse`. Only `undefined` is absent; a `null` or a
   * value of another type, an empty string and a string over `max` are each refused by name. `give` completes the remedy of the
   * empty case ("give a description or omit it").
   */
  protected _refuseOptionalString(
    member: string,
    value: unknown,
    max: number,
    give = 'value',
  ): void {
    if (value === undefined) {
      return;
    }
    const p = this.node.path;
    if (typeof value !== 'string') {
      this._refuse(new Error(`${p}: ${member} must be a string`));
    } else if (value.length === 0) {
      this._refuse(new Error(`${p}: ${member} must not be empty; give a ${give} or omit it`));
    } else if (charLength(value) > max) {
      this._refuse(new Error(`${p}: ${member} must be 1 to ${max} characters`));
    }
  }

  /**
   * @internal Not a public member: the check of an optional array-of-strings prop, for a constructor, through `_refuse`. Only
   * `undefined` is absent. A value that is not an array, an array holding anything but a string, an empty array (it would be
   * written as an empty member) and an empty string entry are each refused by name, and so is an array over `max` entries when
   * the page the caller cites states a maximum. `noun` completes the remedy of the empty case ("give at least one folder arn or
   * omit it") and names the entries in the over-maximum text.
   */
  protected _refuseOptionalArray(
    member: string,
    value: unknown,
    max?: number,
    noun = 'item',
  ): void {
    if (value === undefined) {
      return;
    }
    const p = this.node.path;
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
      this._refuse(new Error(`${p}: ${member} must be an array of strings`));
    } else if (value.length === 0) {
      this._refuse(
        new Error(`${p}: ${member} must not be empty; give at least one ${noun} or omit it`),
      );
    } else if (value.some((entry: string) => entry.length === 0)) {
      this._refuse(
        new Error(`${p}: ${member}[${value.indexOf('')}] must not be empty; remove the entry`),
      );
    } else if (max !== undefined && value.length > max) {
      this._refuse(
        new Error(
          `${p}: ${member} must hold at most ${max} ${noun}${max === 1 ? '' : 's'}, got ${value.length}`,
        ),
      );
    }
  }

  /**
   * @internal Not a public member: a deep copy of plain data taken in a constructor (`structuredClone`), so a caller who changes
   * the object after construction changes nothing that was checked or is rendered. `undefined` stays `undefined`. The value is
   * first held to the one plain-data rule every rendering applies (`requirePlainJson`), so a class instance (whose prototype
   * getters a copy would drop), a Date or a cycle is refused here and not flattened; a value that cannot be copied or read (a
   * function, a throwing getter) is refused too. Both are refused by name through `_refuse`, with the path of the offending
   * value inside the member, where the copy's own error would leave the node in the tree.
   */
  protected _snapshot(member: string, value: unknown): unknown {
    if (value === undefined) {
      return undefined;
    }
    try {
      requirePlainJson(member, value);
      return structuredClone(value);
    } catch (detail) {
      const where = detail instanceof Error ? `; ${detail.message}` : '';
      return this._refuse(
        new Error(
          `${this.node.path}: ${member} must be plain data (objects, arrays and scalars)${where}`,
        ),
      );
    }
  }

  public get app(): QuickSightApp {
    const root = this.node.root;
    // An own property, like the resource brand: `in` would also accept a root that merely inherits the marker from a prototype.
    if (!Object.prototype.hasOwnProperty.call(root, APP_MARKER)) {
      throw new Error(
        `${this.constructor.name} at ${this.node.path}: the construct tree root must be a QuickSightApp`,
      );
    }
    // The brand is the proof that the root is an app; the cast says so to the type checker.
    return root as unknown as QuickSightApp;
  }

  public get arn(): string {
    return resourceArn(this._resolvedIdentity(), this.arnKind(), this.resourceId);
  }

  /** The API/CFN definition body (PascalCase JSON). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  public abstract toDefinition(): { [key: string]: any };

  /** The full request for `aws quicksight create-<type>` or `update-<type> --cli-input-json`. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  public toCliInput(operation: CliOperation): { [key: string]: any } {
    const body: { [key: string]: unknown } = {
      AwsAccountId: this._resolvedIdentity().account,
      [this.idFieldName()]: this.resourceId,
      ...this.requestBody(operation),
    };
    if (operation === CliOperation.CREATE) {
      if (this._acceptsInlinePermissions() && this.renderedPermissions.length > 0) {
        body.Permissions = toApiJson(this.renderedPermissions);
      }
      if (this._acceptsTags() && Object.keys(this.renderedTags).length > 0) {
        body.Tags = this.tagList();
      }
    }
    this.refuseUnresolvedPlaceholder(`the ${operation} request`, body);
    return body;
  }

  /** The request for `aws quicksight update-<type>-permissions`, or undefined when there is nothing to grant. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  public toPermissionsCliInput(): { [key: string]: any } | undefined {
    const grant = this._permissionsGrantFields();
    if (Object.keys(grant).length === 0) {
      return undefined;
    }
    return {
      AwsAccountId: this._resolvedIdentity().account,
      [this.idFieldName()]: this.resourceId,
      ...grant,
    };
  }

  public toCloudFormation(): CfnResource {
    const properties: { [key: string]: unknown } = {
      AwsAccountId: this._resolvedIdentity().account,
      [this.idFieldName()]: this.resourceId,
      ...this.cfnProperties(),
    };
    if (this._acceptsInlinePermissions() && this.renderedPermissions.length > 0) {
      properties.Permissions = toApiJson(this.renderedPermissions);
    }
    if (this._acceptsTags() && Object.keys(this.renderedTags).length > 0) {
      properties.Tags = this.tagList();
    }
    this.refuseUnresolvedPlaceholder('the CloudFormation template', properties);
    return { cfnType: `AWS::QuickSight::${this.resourceType}`, properties };
  }

  /**
   * Resources this one references by construct; the manifest orders them first. Each MUST belong to the same QuickSightApp
   * (the construct tree's root): a dependency on a resource of another app is refused with the one full text
   * `<this path>: depends on <that path>, which belongs to a different QuickSightApp` (`<this path>` this resource's construct
   * path, `<that path>` the foreign resource's), a plain Error (a programming error, not a finding). The check is the one
   * `assertSameApp()`, below, makes, which this method runs on EVERY read WITHOUT the undo a refused construction gets (a read
   * is a check, and the node stays in the tree; idempotent and unmemoized: nothing is cached, so an edge that turns foreign
   * later is refused at the next read), and QuickSightApp.synth() reads dependencies() for every resource, so a user subclass
   * whose constructor skipped the call is refused at synth with the same text and never reaches a resolver. The record this
   * method returns IS `referencedResources()` (the base builds it from that one call and from nothing else, the `null` and
   * `undefined` entries left out), and `assertSameApp()` judges the same list, so the two can never disagree.
   */
  public dependencies(): QuickSightResource[] {
    this.judgeEdges();
    // A Set, so a resource referenced twice is listed once, as a `dependsOn` list carries each resource once. The dependency record
    // IS referencedResources(); a class that returns an edge twice is read as one edge, and the every-class
    // walk compares dependencies() with the same deduplicated list.
    return [...new Set(this.presentReferences())];
  }

  /**
   * The entries of `referencedResources()` that are set: a `null` or `undefined` entry is a subclass field not yet initialized
   * at the time of the package constructor's call (TypeScript runs field initializers after `super()` returns), skipped by the
   * check and left out of that read's record; the next `dependencies()` read sees it set. The one filter both readers share,
   * so the record and the check cannot disagree.
   */
  private presentReferences(): QuickSightResource[] {
    return this.referencedResources().filter((r) => r !== null && r !== undefined);
  }

  /**
   * A protected, jsii-visible member, so a subclass in any target can call it: reads `referencedResources()`,
   * SKIPS every `null` or `undefined` entry, refuses the first remaining entry that is not a QuickSightResource with the
   * pinned text `<this path>: referencedResources() returned a value that is not a QuickSightResource` (a plain Error like the
   * foreign-app text; the type check runs over the whole list BEFORE any root is compared, because a non-resource has no
   * construct tree root to compare), then throws the one full foreign-app text above for the first entry whose construct tree
   * root is not this resource's. A pure check: it throws and changes nothing, so a subclass may call it from an ordinary method
   * at any time (a resource whose edge turned foreign after construction is refused, and stays in the tree). Idempotent and
   * unmemoized: every call re-judges the current edges. The constructors of this package end with
   * `_assertSameAppOrRefuse()`, which judges the same edges and takes the node out of the tree on a refusal. A user subclass of
   * a CONCRETE class whose override reads its own fields is called from the package constructor before those fields are
   * initialized: the unset entries are skipped and the subclass's own last-statement call judges the full list.
   */
  protected assertSameApp(): void {
    this.judgeEdges();
  }

  /**
   * @internal Not a public member: `assertSameApp()` for a constructor. The same check, and on a refusal the node leaves the
   * construct tree before the error is thrown (`_refuse`), so a caught construction error leaves no half-built resource in
   * `QuickSightApp.resources()` and the id can be used again. Every concrete constructor of this package calls it as its LAST
   * statement (after its own fields are set), so a foreign edge is refused at construction whatever member made it. The base
   * constructor never calls it. Constructor only: a later call would drop a live resource from the tree.
   */
  protected _assertSameAppOrRefuse(): void {
    try {
      this.judgeEdges();
    } catch (error) {
      this._refuse(error);
    }
  }

  /** The check `assertSameApp()` and `dependencies()` share: throws, and changes nothing. */
  private judgeEdges(): void {
    const present = this.presentReferences();
    for (const r of present) {
      // The brand test, never `instanceof`: a real resource from a second loaded copy of the package passes here.
      if (!QuickSightResource.isQuickSightResource(r)) {
        throw new Error(
          `${this.node.path}: referencedResources() returned a value that is not a QuickSightResource`,
        );
      }
    }
    for (const r of present) {
      this.refuseForeign(r);
    }
  }

  /** The one foreign-app text; a plain Error, never a CfqError. The roots are compared, the construct tree's own notion of "the same app". */
  private refuseForeign(r: QuickSightResource): void {
    if (r.node.root !== this.node.root) {
      throw new Error(
        `${this.node.path}: depends on ${r.node.path}, which belongs to a different QuickSightApp`,
      );
    }
  }

  public validate(): RuleFinding[] {
    return this.app.rules.run({
      resourceType: this.resourceType,
      resourceId: this.resourceId,
      resource: this,
      definition: this.toDefinition(),
      schema: this.ruleSchema(),
      datasetSchemas: this._datasetSchemasForRules(),
      knownDatasetIdentifiers: this._knownDatasetIdentifiers(),
      app: this.app,
    });
  }

  protected abstract arnKind(): string;
  protected abstract idFieldName(): string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected abstract requestBody(operation: CliOperation): { [key: string]: any };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected abstract cfnProperties(): { [key: string]: any };

  /**
   * The resources this class's own members reference, the ONE place a class lists its edges: what `assertSameApp()` judges and
   * what `dependencies()` is built from. A NORMAL protected override, no private per-class list behind it: the base returns
   * [], and every subclass that adds an edge member returns `[...super.referencedResources(), ...own]`, so a chain of
   * subclasses accumulates its edges and a class with no edge member overrides nothing. Protected and jsii-visible, so a
   * subclass in any target that adds an edge member overrides it the same way and the base's check sees the edge. A `null` or
   * `undefined` entry is skipped by the check and left out of the record.
   */
  protected referencedResources(): QuickSightResource[] {
    return [];
  }

  /** @internal Not a public member: `_`-prefixed and stripped from the jsii assembly. */
  protected _acceptsInlinePermissions(): boolean {
    return true;
  }

  /** @internal Not a public member. */
  protected _acceptsTags(): boolean {
    return true;
  }

  /** @internal Not a public member. */
  protected _permissionsGrantFields(): { [key: string]: unknown } {
    return this.renderedPermissions.length > 0
      ? { GrantPermissions: toApiJson(this.renderedPermissions) }
      : {};
  }

  /**
   * The schema `RuleContext.schema` carries for this resource; undefined on the base. Named apart from DataSet's PUBLIC
   * `schemaForRules()`, because jsii refuses an override that widens a protected member to public; DataSet overrides this hook
   * to return that method.
   */
  protected ruleSchema(): ColumnSchema[] | undefined {
    return undefined;
  }

  /**
   * @internal The base's hook for `RuleContext.datasetSchemas`: the protected
   * `datasetSchemasForRules()` is declared on `DefinitionResource` alone, so the base and `DataSet` carry this `_`-prefixed internal (jsii
   * strips it); `DefinitionResource` overrides it to return its declared method, `DataSet` to return its bound parents'
   * schemas.
   */
  protected _datasetSchemasForRules(): { [identifier: string]: ColumnSchema[] } | undefined {
    return undefined;
  }

  /**
   * @internal The identifiers `RuleContext.knownDatasetIdentifiers` carries for this resource: the ones it binds whether or not
   * a schema is known for each, so `CFQ-DATASET-004` does not flag an identifier whose schema is left out of `datasetSchemas`.
   * The base returns undefined (the rule then reads the keys of `datasetSchemas`); `DefinitionResource` returns its bound
   * declarations' identifiers and `DataSet` its bound parents' source table ids.
   */
  protected _knownDatasetIdentifiers(): string[] | undefined {
    return undefined;
  }

  /**
   * The dataset identifiers this resource binds to a DataSet construct of the app (the identifier is the declaration's, never
   * a resourceId, so only the resource knows the binding). `DefinitionResource` returns the identifiers of its `dataSet`
   * declarations. A protected, jsii-visible hook: a subclass in any target may override it.
   */
  protected boundDatasetIdentifiers(): string[] {
    return [];
  }

  /** @internal Not a public member. The app's identity with `{{account}}` and `{{region}}` where the app has none. */
  protected _resolvedIdentity(): ResolvedIdentity {
    return resolveIdentity(this.app.identity);
  }

  /**
   * A `${cfq:dataset:<identifier>}` placeholder whose identifier this resource binds to no DataSet of the app is left in
   * `toDefinition()` for rule CFQ-DATASET-004 to report at synth. A request or a template is the last stop before the
   * service, so one that still carries such a placeholder is refused here whatever the rule set holds (the standard set is
   * empty until the rule families land). A bound placeholder is not refused: core leaves it when the app has no complete
   * identity, and QuickSightStack or cfq plan fills it from the entry's `datasets` map. The bound set comes from the
   * `boundDatasetIdentifiers()` hook, so this file does not import data-set.ts or definition-resource.ts.
   * Text that starts a placeholder and has no closing brace is refused too:
   * no resolver can fill it.
   */
  private refuseUnresolvedPlaceholder(rendering: string, body: { [key: string]: unknown }): void {
    // The full body rule runs first: every object in it is a plain object or an array (a Date
    // or any other class instance a subclass's requestBody returns is refused, though
    // JSON.stringify would write it as text), no member is a function, a symbol, a bigint, a
    // non-finite number or an undefined array entry, and no object holds itself. Each is refused
    // with the path of the member (JSON.stringify would throw without one, or drop or null the
    // member without a word).
    requirePlainJson(`${this.node.path}: ${rendering}`, body);
    const bound = new Set(this.boundDatasetIdentifiers());
    // Each key and each string is read on its own, so a placeholder never runs on from one into
    // the next, and a message quotes only the key or string that holds it, as a finding does: at
    // most 200 characters, and `<redacted>` under `Credentials`. A member set to undefined is
    // left out of every rendering, so its key is not read.
    walk(body, (value, path, key) => {
      if (typeof key === 'string' && value !== undefined) {
        this.refuseDatasetText(rendering, key, path, true, bound);
      }
      if (typeof value === 'string') {
        this.refuseDatasetText(rendering, value, path, false, bound);
      }
    });
  }

  /** Refuses a key or string of a rendered body that holds an unbound or unclosed placeholder. */
  private refuseDatasetText(
    rendering: string,
    text: string,
    path: string,
    isKey: boolean,
    bound: ReadonlySet<string>,
  ): void {
    const { placeholders, unclosed } = datasetPlaceholders(text);
    // CFQ-DATASET-004 reads string values and not keys, so only a value's message names it.
    const rule = isKey ? '' : ' (rule CFQ-DATASET-004 reports it at synth)';
    for (const { whole, identifier } of placeholders) {
      if (!bound.has(identifier)) {
        const name = underCredentials(path)
          ? quoted(identifier, path)
          : `"${quoted(identifier, path)}"`;
        throw new Error(
          `${this.node.path}: ${rendering} still carries the dataset placeholder ${quoted(whole, path)}; ${name} is not an identifier this resource binds to a DataSet in the app and no real ARN was given${rule}, ${locationOf(path, isKey)}`,
        );
      }
    }
    if (unclosed !== undefined) {
      throw new Error(
        `${this.node.path}: ${rendering} still carries ${quoted(text.slice(unclosed), path)}, which starts a dataset placeholder with no closing brace${rule}, ${locationOf(path, isKey)}`,
      );
    }
  }

  private tagList(): unknown[] {
    return Object.entries(this.renderedTags).map(([k, v]) => ({ Key: k, Value: v }));
  }
}
