// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { Construct } from 'constructs';
import {
  DuplicateDatasetIdentifierError,
  InAppDataSetArnError,
  InvalidDatasetIdentifierError,
} from '../errors';
import { ValidationStrategyMode } from '../generated';
import type { ValidationStrategy } from '../generated';
import { RuleSeverity } from '../types';
import type { ColumnSchema, RuleDocRow, RuleFinding } from '../types';
import { CFQ_DATASET_008 } from '../rules/dataset/CFQ-DATASET-008';
import { declaredIdentifiers } from '../rules/dataset/scopes';
import { DATASET_PLACEHOLDER_PREFIX, datasetPlaceholder, inAppDataSetId } from './arn';
import type { QuickSightApp } from './app';
import type { DataSet } from './data-set';
import { charLength, CliOperation, QuickSightResource, ResourceType } from './resource';
import type { QuickSightResourceProps } from './resource';
import { toApiJson } from './serialize';
import type { Theme } from './theme';

/**
 * How a Dashboard or Analysis names a dataset: exactly one of `dataSet` and `dataSetArn`. A DataSet reference is written as the
 * `${cfq:dataset:<identifier>}` placeholder until a resolver fills it. The identifier is user-chosen and portable across stages;
 * it defaults to the DataSet construct's id and is required with `dataSetArn`; it matches `^[A-Za-z0-9._-]{1,128}$`. It is the
 * DataSetIdentifier in the definition and the key of the enclosing resource's manifest `datasets` map, and it need not equal
 * `dataSet.resourceId`.
 */
export interface DataSetDeclaration {
  readonly identifier?: string;
  readonly dataSet?: DataSet;
  readonly dataSetArn?: string;
}

/**
 * What a declarations reader returns: a `DataSetDeclaration` with its identifier filled in (the default applied), so a consumer
 * never writes `d.identifier!`. Exactly one of `dataSet` and `dataSetArn`, as on the input struct. A DataSet lists its bound
 * parents in this shape too: `identifier` is the source table id and `dataSetArn` is never set.
 */
export interface ResolvedDataSetDeclaration {
  readonly identifier: string;
  readonly dataSet?: DataSet;
  readonly dataSetArn?: string;
}

/**
 * The substitution token a Dashboard replaces with its own console URL, so a dashboard can link to itself across sheets. Only a
 * Dashboard substitutes it: an Analysis refuses it, in its definition and in a `placeholders` value, because no public page gives
 * an analysis console URL, and the refusal points the user to a token of their own through `placeholders`. A file-level export
 * the barrel never re-exports.
 */
export const SELF_URL_PLACEHOLDER = '${dashboard_self_url}';

/** The identifier character rule; it also keeps `${cfq:dataset:<identifier>}` parseable. */
export const DATASET_IDENTIFIER = /^[A-Za-z0-9._-]{1,128}$/;

/** The shape of a `placeholders` key: `${name}`. Nothing else is a token, so a key cannot spell a member name or a hand-written arn. */
const PLACEHOLDER_KEY = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/;

/**
 * `value` with every token of `replacements` replaced inside its string values, in ONE pass over each string (an alternation of
 * the escaped tokens, longest first), so a replacement is never scanned again and the order of the keys decides nothing. Keys of
 * objects are never rewritten, and a member whose value is undefined is left out as JSON would leave it. The input is the
 * serialized definition, a plain tree of objects, arrays and scalars.
 */
function substituteValues(
  value: unknown,
  pattern: RegExp,
  replacements: Map<string, string>,
): unknown {
  if (typeof value === 'string') {
    return value.replace(pattern, (token) => replacements.get(token) ?? token);
  }
  if (Array.isArray(value)) {
    return value.map((entry) => substituteValues(entry, pattern, replacements));
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, member]) => member !== undefined)
        .map(([key, member]) => [key, substituteValues(member, pattern, replacements)]),
    );
  }
  return value;
}

/**
 * Per resource, the identifiers whose declaration the DEFINITION carried (no props entry named them), kept beside the instance
 * so the synth pass can spell the same member path the constructor did without a public jsii member and without reaching into
 * props. A WeakMap, so a collected resource takes its entry with it.
 */
const CARRIED_IDENTIFIERS = new WeakMap<DefinitionResource, Set<string>>();

/**
 * The member path of the declaration `identifier` on `resource`, where its arn is written:
 * `dataSets[<identifier>].dataSetArn` for a `props.dataSets` entry, and
 * `definition.DataSetIdentifierDeclarations[<identifier>].DataSetArn` for one the definition carried. A file-level export the
 * barrel never re-exports; the constructor and the synth pass both spell the InAppDataSetArnError member through it, so the two
 * throw sites cannot drift.
 */
export function declarationMember(resource: DefinitionResource, identifier: string): string {
  return CARRIED_IDENTIFIERS.get(resource)?.has(identifier)
    ? `definition.DataSetIdentifierDeclarations[${identifier}].DataSetArn`
    : `dataSets[${identifier}].dataSetArn`;
}

export interface DefinitionResourceProps extends QuickSightResourceProps {
  /** Display name, 1 to 2048 characters. */
  readonly name: string;
  /**
   * The dataset declarations, the one mapping every resolver uses: a `dataSet` entry binds its identifier to that construct (the
   * manifest writes `{ resourceId }`), a `dataSetArn` entry binds it to an external dataset as given. A declaration the
   * definition carries itself with the `${cfq:dataset:<identifier>}` placeholder (or no ARN) is bound only by an entry here;
   * with none it stays a placeholder for rule CFQ-DATASET-004.
   */
  readonly dataSets?: DataSetDeclaration[];
  readonly theme?: Theme;
  readonly themeArn?: string;
  /**
   * Tokens replaced inside the string VALUES of the serialized definition (for example `${katex_widget_url}` with the published
   * widget URL), in one pass: a replacement is literal text and is never substituted again, and member names are never touched.
   * A key is shaped `${name}`, the name made of letters, digits and underscores with no digit first, so it cannot spell a member
   * name or a hand-written arn. A key that appears in the dataset arn of a declaration, or in a Dashboard's console URL, is
   * refused at construction: neither is ever substituted. The `${dashboard_self_url}` token is a Dashboard's own: it is replaced
   * with the console URL of the dashboard, in the definition and inside a value here (expanded before the one pass, so the URL is
   * never scanned again), so it is not a key. An Analysis, which has no console URL to give, refuses it in its definition and in
   * a value; write a token of your own here instead.
   */
  readonly placeholders?: { [name: string]: string };
  /** Default `{ mode: 'STRICT' }`. */
  readonly validationStrategy?: ValidationStrategy;
  readonly folderArns?: string[];
}

/** A `dataSetIdentifierDeclarations` entry as the camelCase definition struct carries it. A file-level export the barrel never re-exports, and in no exported signature. */
export interface RawDeclaration {
  readonly identifier?: string;
  readonly dataSetArn?: string;
}

/** The construct path a child of `scope` named `id` will have (what `node.path` reads after `super()`), for a message raised before `super()` runs. */
function pathOf(scope: Construct, id: string): string {
  return scope.node.path ? `${scope.node.path}/${id}` : id;
}

/**
 * The identifier an entry of `dataSets` declares: its own, else the construct id of its DataSet. Read without a throw from an
 * entry that is no object or whose `dataSet` is no resource (undefined for those), because the base constructor refuses such an
 * entry by name once the node exists and this runs before it.
 */
function declaredIdentifier(d: unknown): string | undefined {
  if (d === null || typeof d !== 'object') {
    return undefined;
  }
  const entry = d as { identifier?: string; dataSet?: unknown };
  return (
    entry.identifier ??
    (QuickSightResource.isQuickSightResource(entry.dataSet)
      ? (entry.dataSet as DataSet).node.id
      : undefined)
  );
}

/**
 * The one array the base constructor takes: `props.dataSets` as given, then one `{ identifier, dataSetArn }` per
 * DataSetIdentifierDeclaration the definition carries whose identifier no props entry names (an absent or placeholder arn is
 * written as the identifier's own `${cfq:dataset:<identifier>}`, a real arn as given; the definition's text is judged against
 * the kept bindings at construction and again at `toDefinition()`). A definition declaration whose identifier a props entry
 * names is the entry's to bind and is not repeated here. Analysis and Dashboard call it in their `super(...)` argument list, so
 * it runs before `super()` and reads no `this`, and its refusals are plain errors (no node exists yet, so none can be left in the
 * tree). A file-level export the barrel never re-exports.
 */
export function gatherDeclarations(
  scope: Construct,
  id: string,
  props: DefinitionResourceProps,
  definition: { dataSetIdentifierDeclarations?: RawDeclaration[] },
): DataSetDeclaration[] {
  const explicit = props.dataSets ?? [];
  const named = new Set(explicit.map(declaredIdentifier));
  const carried: DataSetDeclaration[] = [];
  // A repeat among the definition's own entries is refused here whether or not a props entry names the identifier: a definition
  // that declares `Orders` twice while `dataSets` binds `Orders` would otherwise skip both silently, and the base's check, which
  // sees one gathered array, could not tell.
  const seen = new Set<string>();
  for (const r of definition.dataSetIdentifierDeclarations ?? []) {
    if ((r as unknown) === null || typeof r !== 'object') {
      throw new Error(
        `${pathOf(scope, id)}: a dataSetIdentifierDeclaration in the definition must be an object`,
      );
    }
    if (!r.identifier) {
      throw new Error(
        `${pathOf(scope, id)}: a dataSetIdentifierDeclaration in the definition has no identifier`,
      );
    }
    // Only `undefined` is an absent arn: a `null` or a non-string is refused by name, where `startsWith` on it would be a TypeError.
    if (r.dataSetArn !== undefined && typeof r.dataSetArn !== 'string') {
      throw new Error(
        `${pathOf(scope, id)}: the definition declares dataset "${r.identifier}" with a dataSetArn that is not a string`,
      );
    }
    if (seen.has(r.identifier)) {
      throw new DuplicateDatasetIdentifierError(
        r.identifier,
        `${pathOf(scope, id)}: dataset identifier "${r.identifier}" is declared twice`,
      );
    }
    seen.add(r.identifier);
    if (named.has(r.identifier)) {
      continue;
    }
    const real = r.dataSetArn !== undefined && !r.dataSetArn.startsWith(DATASET_PLACEHOLDER_PREFIX);
    carried.push({
      identifier: r.identifier,
      dataSetArn: real ? r.dataSetArn : datasetPlaceholder(r.identifier),
    });
  }
  return [...explicit, ...carried];
}

/**
 * ABSTRACT: its constructor does not end with `_assertSameAppOrRefuse()`; the concrete Dashboard and Analysis constructors do, as
 * their last statement, and the every-concrete-class test skips this base.
 */
export abstract class DefinitionResource extends QuickSightResource {
  /** The synthesizer's own finding, not an IRule: a declaration binds a DataSet the simulator refused. */
  public static readonly BOUND_DATASET_REFUSED_RULE_ID: string = 'CFQ-DATASET-009';
  /** The docs/rules.md row for that id, passed to the rules table as an extra row (it is outside the one-test-file-per-rule check, so the row names its test file). */
  public static readonly SYNTH_RULE_ROWS: RuleDocRow[] = Object.freeze([
    {
      id: DefinitionResource.BOUND_DATASET_REFUSED_RULE_ID,
      severity: RuleSeverity.ERROR,
      summary:
        'a Dashboard or Analysis declaration binds a DataSet whose DataPrep chain the simulator refused; the DataSet carries the refusal, this finding names the cause on the resource',
      testFile: 'packages/core/test/constructs/manifest.test.ts',
    },
  ]) as RuleDocRow[];

  public readonly name: string;
  /** @internal Not a public member: `_`-prefixed and stripped from the jsii assembly. */
  protected readonly _baseProps: DefinitionResourceProps;
  /** The resolved declarations, kept once at construction; `declarations()` returns a copy. */
  private readonly resolved: ResolvedDataSetDeclaration[];
  /** The `folderArns` the constructor checked, copied, and the ones a create request carries. */
  private readonly checkedFolderArns: readonly string[] | undefined;

  /**
   * `declarations` is the PUBLIC struct array `DataSetDeclaration[]` the subclass gathered: `props.dataSets` as given, plus one
   * `{ identifier, dataSetArn }` per DataSetIdentifierDeclaration the definition carries that no props entry names
   * (`gatherDeclarations` builds it). The base resolves every identifier (the construct-id default), runs the construction-time
   * checks (identifier shape, duplicate identifier, in-app arn) over the one array and keeps the result as `declarations()`; the
   * subclass keeps no second copy. Every refusal goes through `_refuse`, so a refused construction leaves no node in the tree.
   * Never a `ReadonlyArray<T>` and never an unexported type here: jsii carries neither in a signature.
   */
  protected constructor(
    scope: Construct,
    id: string,
    resourceType: ResourceType,
    props: DefinitionResourceProps,
    declarations: DataSetDeclaration[],
  ) {
    super(scope, id, resourceType, props);
    const p = this.node.path;
    if (typeof props.name !== 'string' || props.name.length < 1 || charLength(props.name) > 2048) {
      this._refuse(new Error(`${p}: name must be 1 to 2048 characters`));
    }
    if (props.theme !== undefined && props.themeArn !== undefined) {
      this._refuse(new Error(`${p}: at most one of theme or themeArn`));
    }
    // A theme is a Theme construct: any other value (a DataSet, an empty object, a `null`, which is not absent) would be read as
    // a theme and its arn written into the request.
    if (props.theme !== undefined) {
      const theme = props.theme as unknown;
      if (
        !QuickSightResource.isQuickSightResource(theme) ||
        (theme as QuickSightResource).resourceType !== ResourceType.THEME
      ) {
        this._refuse(new Error(`${p}: theme must be a Theme construct; give theme: or themeArn:`));
      }
    }
    // An empty themeArn would be left out of the request without a word, so it is refused by name (a `null` is not absent).
    if (props.themeArn !== undefined) {
      if (typeof props.themeArn !== 'string') {
        this._refuse(new Error(`${p}: themeArn must be a string`));
      } else if (props.themeArn.length === 0) {
        this._refuse(new Error(`${p}: themeArn must not be empty; give an arn or omit it`));
      }
    }
    // An empty array would be written as an empty member: refused by name, like the empty string above. The CreateDashboard and
    // CreateAnalysis pages say FolderArns: "Maximum number of 1 item"
    // (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateDashboard.html,
    // https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateAnalysis.html), so a second arn is refused here.
    this._refuseOptionalArray('folderArns', props.folderArns, 1, 'folder arn');
    // The self URL token is a Dashboard's own (it substitutes it itself; an Analysis refuses it), and an empty key would match
    // between every two characters of a string: both are refused. So is a key that is not shaped `${name}`, which would rewrite a
    // member name or a hand-written arn.
    for (const key of Object.keys(props.placeholders ?? {})) {
      if (key === '') {
        this._refuse(new Error(`${p}: placeholders: a key must not be empty`));
      }
      if (key === SELF_URL_PLACEHOLDER) {
        this._refuse(
          new Error(
            `${p}: placeholders: "${SELF_URL_PLACEHOLDER}" is reserved; a Dashboard substitutes it itself and an Analysis refuses it, so choose a token of your own`,
          ),
        );
      }
      if (!PLACEHOLDER_KEY.test(key)) {
        this._refuse(
          new Error(
            `${p}: placeholders: key "${key}" must be shaped \${name}, with letters, digits and underscores only and no digit first`,
          ),
        );
      }
    }
    const seen = new Set<string>();
    // The identifier is the declaration's; it defaults to the construct id and is required with dataSetArn. `dataSets[<i>]` in a
    // message is the position in the array. An entry is definition-carried when its identifier is named by no `props.dataSets`
    // entry (the rule `gatherDeclarations` uses), whatever its position, so a subclass that builds the array itself cannot
    // misplace it; a carried entry always holds an identifier and an arn (its own placeholder when the definition gave none),
    // and its member path in an InAppDataSetArnError names the definition, where the arn is written.
    const named = new Set((props.dataSets ?? []).map(declaredIdentifier));
    const carried = new Set<string>();
    CARRIED_IDENTIFIERS.set(this, carried);
    this.resolved = declarations.map((d, i) => {
      // Only `undefined` is absent: an entry that is no object, a `dataSet` that is no resource and a `dataSetArn` that is no
      // string are each refused by name, where a read of `null.startsWith` or `{}.node.id` would be a TypeError past the undo.
      const entry = d as unknown;
      if (entry === null || typeof entry !== 'object') {
        this._refuse(
          new Error(
            `${p}: dataSets[${i}]: an entry must be an object with exactly one of dataSet or dataSetArn`,
          ),
        );
      }
      const label = d.identifier ? ` "${d.identifier}"` : '';
      if (
        d.dataSet !== undefined &&
        (!QuickSightResource.isQuickSightResource(d.dataSet) ||
          d.dataSet.resourceType !== ResourceType.DATA_SET)
      ) {
        this._refuse(
          new Error(`${p}: dataSets[${i}]${label}: dataSet must be a DataSet construct`),
        );
      }
      if (d.dataSetArn !== undefined && typeof d.dataSetArn !== 'string') {
        this._refuse(new Error(`${p}: dataSets[${i}]${label}: dataSetArn must be a string`));
      }
      if ((d.dataSet === undefined) === (d.dataSetArn === undefined)) {
        this._refuse(
          new Error(
            `${p}: dataSets[${i}]${label}: exactly one of dataSet or dataSetArn is required`,
          ),
        );
      }
      if (d.dataSetArn !== undefined && !d.identifier) {
        this._refuse(
          new Error(
            `${p}: dataSets[${i}]: identifier is required with dataSetArn (there is no construct to default it from)`,
          ),
        );
      }
      const identifier = d.identifier ?? d.dataSet!.node.id;
      const fromProps = named.has(identifier);
      if (!fromProps) {
        carried.add(identifier);
      }
      const placeholder =
        d.dataSetArn !== undefined && d.dataSetArn.startsWith(DATASET_PLACEHOLDER_PREFIX);
      // Only a declaration the definition carried holds a placeholder: on a props entry it would point this identifier at another
      // dataset's binding silently.
      if (fromProps && placeholder) {
        this._refuse(
          new Error(
            `${p}: dataSets[${i}] "${identifier}": dataSetArn must be a real arn, not the dataset placeholder ${d.dataSetArn}; bind a DataSet with dataSet:`,
          ),
        );
      }
      const real = d.dataSetArn !== undefined && !placeholder;
      this.checkDeclaration(identifier, seen, real ? d.dataSetArn : undefined);
      return { ...d, identifier };
    });
    this.name = props.name;
    // The placeholders and the validation strategy are copied, so a map changed after the checks above ran changes nothing that is
    // rendered; the checked `folderArns` are kept apart below.
    this._baseProps = {
      ...props,
      placeholders: this._snapshot('placeholders', props.placeholders) as
        { [name: string]: string } | undefined,
      validationStrategy: this._snapshot('validationStrategy', props.validationStrategy) as
        ValidationStrategy | undefined,
    };
    // A value is substituted as text, so a number, an object or a null would be written as `1`, `[object Object]` or `null`: each is
    // refused by name. Checked on the copy above, after the plain-data rule has refused a function or a symbol.
    for (const [key, value] of Object.entries(this._baseProps.placeholders ?? {})) {
      if (typeof value !== 'string') {
        this._refuse(new Error(`${p}: placeholders: the value of "${key}" must be a string`));
      }
    }
    // The checked values, rendered from, so a props array changed after construction changes nothing.
    this.checkedFolderArns = props.folderArns === undefined ? undefined : [...props.folderArns];
    // The concrete Dashboard and Analysis constructors end with `_assertSameAppOrRefuse()`, which judges
    // referencedResources() (this class's override: super's list, the bound declarations' DataSets, then the theme, read from
    // the private `resolved` and `_baseProps` set here), so a `dataSet:` declaration or a theme of another QuickSightApp is
    // refused at construction with the base's one foreign-app text.
  }

  /**
   * Every dataset the definition uses, resolved at construction; every element carries its identifier (the default applied). The
   * explicit `dataSets` entries come first, then each declaration the definition carried that no entry named: one whose ARN was
   * absent or the placeholder stays UNBOUND and keeps the placeholder for rule CFQ-DATASET-004 to report at synth (toCliInput and
   * toCloudFormation refuse it; nothing but a dataSets entry binds an identifier, so nothing is looked up by resourceId or
   * construct id); one with a real ARN is kept as given (the constructor refused one that names an in-app DataSet). A definition
   * declaration an entry names is the entry's to bind, and the concrete constructor judges the definition's text against it
   * (`checkDefinitionDeclarations`, repeated by `toDefinition()` as a guard). Whether a bound DataSet renders as its ARN or as
   * the placeholder is `arnOf`'s call (it depends on the app's identity).
   */
  public declarations(): ResolvedDataSetDeclaration[] {
    return [...this.resolved];
  }

  /**
   * The definition's own `dataSetIdentifierDeclarations` against the kept bindings, at construction and again at render time: a
   * placeholder that spells a different identifier than its declaration is refused, and a real ARN under an identifier a dataSets
   * entry binds must equal what that entry renders to (two statements of one binding must agree; under an incomplete identity the
   * entry renders the placeholder, so a hard-coded real arn differs from it). A declaration the constructor gathered (no entry
   * named it) agrees with itself by construction.
   */
  private checkDefinitionDeclarations(): void {
    const p = this.node.path;
    const byIdentifier = new Map(this.resolved.map((d) => [d.identifier, d] as const));
    for (const r of (this._rawDefinition().dataSetIdentifierDeclarations ??
      []) as RawDeclaration[]) {
      const identifier = r.identifier ?? '';
      const placeholder =
        r.dataSetArn === undefined || r.dataSetArn.startsWith(DATASET_PLACEHOLDER_PREFIX);
      if (
        placeholder &&
        r.dataSetArn !== undefined &&
        r.dataSetArn !== datasetPlaceholder(identifier)
      ) {
        throw new Error(
          `${p}: the definition declares dataset "${identifier}" with the placeholder ${r.dataSetArn}, which names a different identifier`,
        );
      }
      const bound = byIdentifier.get(identifier);
      // A binding to a DataSet of another tree is left to `_assertSameAppOrRefuse()`, which refuses it with the foreign-app text
      // and is the only judge of it: its arn names another app's identity, and under a root that is no QuickSightApp the getter
      // throws a text of its own.
      if (bound?.dataSet !== undefined && bound.dataSet.node.root !== this.node.root) {
        continue;
      }
      if (bound && !placeholder && r.dataSetArn !== this.arnOf(bound)) {
        throw new Error(
          `${p}: dataSets "${identifier}" resolves to ${this.arnOf(bound)} but the definition declares ${r.dataSetArn}`,
        );
      }
    }
  }

  /**
   * The three construction-time refusals, for one declaration, each through `_refuse`: the identifier shape
   * (InvalidDatasetIdentifierError), a repeat within its list (DuplicateDatasetIdentifierError) and, for a real arn, an in-app
   * DataSet named by hand (InAppDataSetArnError). The match rule is `inAppDataSetId`: the arn is a QuickSight arn that ends in
   * `:dataset/<id>` (one segment, anchored at both ends), that id equals the resourceId of a DataSet of this app and, under a complete identity, the arn's
   * account and region are the app's, so a same-id arn elsewhere is external. A hand-written arn adds no dependsOn edge, so the
   * plan could create this resource before its dataset. The message names this construct's path and the member where the arn is
   * written, through `declarationMember`.
   */
  private checkDeclaration(
    identifier: string,
    seen: Set<string>,
    realArn: string | undefined,
  ): void {
    const p = this.node.path;
    if (!DATASET_IDENTIFIER.test(identifier)) {
      this._refuse(
        new InvalidDatasetIdentifierError(
          identifier,
          `${p}: dataset identifier "${identifier}" must match ^[A-Za-z0-9._-]{1,128}$ (a construct id outside that set needs an explicit identifier)`,
        ),
      );
    }
    if (seen.has(identifier)) {
      this._refuse(
        new DuplicateDatasetIdentifierError(
          identifier,
          `${p}: dataset identifier "${identifier}" is declared twice`,
        ),
      );
    }
    seen.add(identifier);
    if (realArn === undefined) {
      return;
    }
    // The app is read inside the undo: under a root that is no QuickSightApp the getter throws, and that must not leave the node.
    const app = this.appOrRefuse();
    const id = inAppDataSetId(realArn, app.identity);
    if (id === undefined) {
      return;
    }
    for (const r of app.resources()) {
      if (r.resourceType === ResourceType.DATA_SET && r.resourceId === id) {
        this._refuse(
          new InAppDataSetArnError(identifier, id, p, declarationMember(this, identifier)),
        );
      }
    }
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
   * @internal Not a public member: the `placeholders` keys that sit in text this resource writes itself and never substitutes,
   * refused at construction through `_refuse`. The substitution skips nothing it can reach, but two texts are the resource's own
   * and stay as written: the dataset arn of a declaration, and a Dashboard's console URL (an app's `consoleUrlPattern` may carry
   * a token of its own). A key found in either would reach the service as written, so it is refused by name with where it sits.
   * The concrete Dashboard and Analysis constructors call it after their own fields are set.
   */
  protected _refuseUnreachablePlaceholders(): void {
    const placeholders = this._baseProps.placeholders ?? {};
    const keys = Object.keys(placeholders);
    try {
      const p = this.node.path;
      // The self URL token is a Dashboard's own and is replaced inside string values only. It is never replaced in a dataset arn,
      // so a declaration arn that carries it is refused naming where it sits. A placeholder VALUE that carries it is expanded to
      // the console URL before the one pass (see `toDefinition()`), so it is admitted where there is a URL to give; a resource with
      // no console URL (an Analysis) cannot expand it, and the one pass would write the token as it stands, so it is refused.
      for (const d of this.resolved) {
        if (d.dataSetArn?.includes(SELF_URL_PLACEHOLDER)) {
          throw new Error(
            `${p}: the dataset arn of declaration ${d.identifier} carries ${SELF_URL_PLACEHOLDER}, which is never substituted in an arn; write the arn out`,
          );
        }
      }
      for (const [key, value] of Object.entries(placeholders)) {
        if (JSON.stringify(value).includes(SELF_URL_PLACEHOLDER) && this._selfUrl() === undefined) {
          throw new Error(
            `${p}: the value of placeholder ${key} carries ${SELF_URL_PLACEHOLDER}, which this resource cannot substitute because it has no console URL; remove it from the value`,
          );
        }
      }
      if (keys.length === 0) {
        return;
      }
      for (const d of this.resolved) {
        const arn = d.dataSetArn;
        const key = arn === undefined ? undefined : keys.find((k) => arn.includes(k));
        if (key !== undefined) {
          throw new Error(
            `${p}: placeholder ${key} appears in the dataset arn of declaration ${d.identifier}, which is never substituted; write the arn out`,
          );
        }
      }
      const selfUrl = this._selfUrl();
      const inUrl = selfUrl === undefined ? undefined : keys.find((k) => selfUrl.includes(k));
      if (inUrl !== undefined) {
        throw new Error(
          `${p}: placeholder ${inUrl} appears in the console URL of this resource (the app's consoleUrlPattern), which is never substituted; remove it from the pattern or rename the placeholder`,
        );
      }
    } catch (error) {
      this._refuse(error);
    }
  }

  /**
   * @internal Not a public member: `checkDefinitionDeclarations()` for a constructor. The concrete Dashboard and Analysis
   * constructors call it after their own fields are set and before `_assertSameAppOrRefuse()`, so a declaration the definition
   * writes against a binding (a placeholder naming another identifier, a real arn that differs from what a dataSets entry
   * renders to) is refused at construction with the node taken out of the tree, where `toDefinition()` would throw a plain Error
   * at synth. The render-time call stays as a guard.
   */
  protected _refuseBadDeclarations(): void {
    try {
      this.checkDefinitionDeclarations();
    } catch (error) {
      this._refuse(error);
    }
  }

  /** The DataSet constructs this definition references, in declaration order (`Dashboard.datasets()` and `Analysis.datasets()`). */
  public datasets(): DataSet[] {
    return this.declarations().flatMap((d) => (d.dataSet ? [d.dataSet] : []));
  }

  public dataSetArn(identifier: string): string {
    const d = this.declarations().find((x) => x.identifier === identifier);
    if (!d) {
      throw new Error(`${this.node.path}: no dataset declared as "${identifier}"`);
    }
    return this.arnOf(d);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  public toDefinition(): { [key: string]: any } {
    this.checkDefinitionDeclarations();
    const raw: { [key: string]: unknown } = { ...this._rawDefinition() };
    delete raw.dataSetIdentifierDeclarations;
    const serialized = toApiJson({
      ...raw,
      dataSetIdentifierDeclarations: this.declarations().map((d) => ({
        identifier: d.identifier,
        dataSetArn: this.arnOf(d),
      })),
    });
    // The tokens (the user's keys, each shaped `${name}`, and the self URL) are replaced inside string VALUES in one pass: member
    // names are never rewritten and a replacement is not scanned again. No key sits in a declaration's arn or in the console URL:
    // the constructor refuses that (`_refuseUnreachablePlaceholders`). The declarations are still skipped by the walk below, as a
    // guard and not as dead code: `_refuseUnreachablePlaceholders` is an internal member that a subclass in another language
    // cannot call, and without the skip a key inside a declaration arn would be rewritten silently.
    const selfUrl = this._selfUrl();
    // The self URL token is expanded inside the values first, as a library-computed text that holds no token, so the one pass
    // below never scans a replacement and nothing chains. A split and join, so no `$` pattern of String.replace is read.
    const replacements = new Map<string, string>(
      Object.entries(this._baseProps.placeholders ?? {}).map(([key, value]) => [
        key,
        selfUrl === undefined || typeof value !== 'string'
          ? value
          : value.split(SELF_URL_PLACEHOLDER).join(selfUrl),
      ]),
    );
    if (selfUrl !== undefined) {
      replacements.set(SELF_URL_PLACEHOLDER, selfUrl);
    }
    // With no token the pattern is one that matches nothing (an empty alternation would match between every two characters).
    const pattern =
      replacements.size === 0
        ? /(?!)/g
        : new RegExp(
            [...replacements.keys()]
              .sort((a, b) => b.length - a.length)
              .map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
              .join('|'),
            'g',
          );
    const rendered = Object.fromEntries(
      Object.entries(serialized as { [key: string]: unknown })
        .filter(([, member]) => member !== undefined)
        .map(([key, member]) => [
          key,
          key === 'DataSetIdentifierDeclarations'
            ? member
            : substituteValues(member, pattern, replacements),
        ]),
    );
    // A guard on the output: a resource with no console URL to give (an Analysis) must not write the self URL token as it
    // stands. The constructor refuses the token in the definition and in a `placeholders` value, so this cannot happen for a
    // resource built through it; a subclass that skipped those checks is stopped here instead of writing a broken link.
    if (selfUrl === undefined && JSON.stringify(rendered).includes(SELF_URL_PLACEHOLDER)) {
      throw new Error(
        `${this.node.path}: the rendered definition still carries ${SELF_URL_PLACEHOLDER}, which this resource cannot substitute`,
      );
    }
    return rendered;
  }

  /**
   * @internal Not a public member: the console URL of this resource, which `${dashboard_self_url}` becomes, or undefined for a
   * resource with no console URL shape to give (the Analysis: no public page documents one). The public `selfUrl()` is declared
   * on Dashboard alone, so an Analysis gains no extra public member.
   */
  protected _selfUrl(): string | undefined {
    return undefined;
  }

  /** @internal Not a public member: the theme's arn, or the arn string given. */
  protected _themeArnValue(): string | undefined {
    return this._baseProps.theme ? this._baseProps.theme.arn : this._baseProps.themeArn;
  }

  /**
   * This class's edges over the base's (a normal override with the `super` spread, no private per-class list): the bound
   * declarations' DataSets in declaration order, then the theme; read from the private `resolved` and `_baseProps`, the one list
   * both the record and the check read.
   */
  protected referencedResources(): QuickSightResource[] {
    return [
      ...super.referencedResources(),
      ...this.resolved.flatMap((d) => (d.dataSet ? [d.dataSet] : [])),
      ...(this._baseProps.theme ? [this._baseProps.theme] : []),
    ];
  }

  /**
   * Keyed by the declaration identifiers: the bound DataSet's `schemaForRules()` when it is DEFINED. An identifier whose schema
   * is UNKNOWN is LEFT OUT, never written as `[]`: a `dataSet` binding whose `schemaForRules()` is undefined (a raw physical table
   * with no column list), a `dataSet` binding whose DataSet was REFUSED (CFQ-DATASET-009 reports it; its `schemaForRules()` is
   * `[]`, but the context build never reads that), and a `dataSetArn` binding (an external dataset's columns are unknown, and
   * `[]` would read as "a dataset with no columns" and make CFQ-DATASET-002 flag every column reference of every Dashboard or
   * Analysis bound by `dataSetArn`, `cfq import` output included). The column rules read the absence as unknown and take their
   * unknown-schema path, a warning and not an error; only a present key with `[]` means "known, no columns". CFQ-DATASET-004 is
   * untouched by the absence: its known set is `_knownDatasetIdentifiers()`, below. An unbound placeholder declaration is not a
   * key either. `cfq validate --assembly` builds the same keys from the manifest. The map holds no prototype: `__proto__` passes
   * the identifier rule, and a plain object would take it as the prototype.
   */
  protected datasetSchemasForRules(): { [identifier: string]: ColumnSchema[] } {
    const out: { [identifier: string]: ColumnSchema[] } = Object.create(null) as {
      [identifier: string]: ColumnSchema[];
    };
    for (const d of this.declarations()) {
      if (!d.dataSet) {
        continue;
      }
      // Guarded read: a refused DataSet's outputColumns() is never called and its identifier is left out, and validate() adds
      // CFQ-DATASET-009 for it, so no DataPrepStepError escapes synth. The public getter reads the DataSet's one memoized
      // simulation and simulates if nothing has yet, so this is correct in any order.
      if (d.dataSet.dataPrepRefusal) {
        continue;
      }
      const schema = d.dataSet.schemaForRules();
      if (schema !== undefined) {
        out[d.identifier] = schema;
      }
    }
    return out;
  }

  /**
   * @internal `RuleContext.knownDatasetIdentifiers` for a Dashboard or Analysis: the identifiers of its BOUND declarations,
   * whether or not a schema is known for each: a `dataSet` declaration, whose DataSet may be refused or unreadable, and a
   * `dataSetArn` declaration with a real arn. A gathered declaration that is only an unbound `${cfq:dataset:<identifier>}`
   * placeholder (nothing but a `dataSets` entry binds an identifier) is NOT in it, so CFQ-DATASET-004 still flags that
   * placeholder at synth.
   */
  protected _knownDatasetIdentifiers(): string[] {
    return this.declarations()
      .filter(
        (d) => d.dataSet !== undefined || !d.dataSetArn!.startsWith(DATASET_PLACEHOLDER_PREFIX),
      )
      .map((d) => d.identifier);
  }

  /** @internal The base's `_`-prefixed hook returns the protected method above, so the context build reads the member by its public name. */
  protected _datasetSchemasForRules(): { [identifier: string]: ColumnSchema[] } {
    return this.datasetSchemasForRules();
  }

  /**
   * The rule engine's findings plus one CFQ-DATASET-009 per declaration that binds a DataSet the simulator refused:
   * `bound DataSet <resourceId> was refused: <ruleId>` at the declaration's path (its index in the rendered
   * DataSetIdentifierDeclarations, which `toDefinition()` writes in `declarations()` order). synth() validates every DataSet
   * before any definition resource, so the DataSet's own refusal finding precedes this one in the ValidationError it throws.
   * A refused DataSet's schema is left out of the rule context, so CFQ-DATASET-008 would also report that declaration as
   * unchecked; the refusal is the one finding for it, and the unchecked-schema warning at the same declaration is dropped.
   */
  public validate(): RuleFinding[] {
    const bound: RuleFinding[] = [];
    // The dropped finding is named by the rule's exported id, and its path is the one the rule's own helper writes for a declared
    // identifier (the rule reads the same helper), so a renumbered rule or a changed path shape cannot leave this filter matching
    // nothing in silence: the test that binds a refused DataSet fails when the warning comes back.
    const declarations = this.declarations();
    const rulePaths = declaredIdentifiers({
      DataSetIdentifierDeclarations: declarations.map((d) => ({ Identifier: d.identifier })),
    });
    const uncheckedAt = new Set<string>();
    declarations.forEach((d, i) => {
      const refusal = d.dataSet?.dataPrepRefusal;
      if (refusal) {
        bound.push({
          ruleId: DefinitionResource.BOUND_DATASET_REFUSED_RULE_ID,
          severity: RuleSeverity.ERROR,
          path: `/DataSetIdentifierDeclarations/${i}`,
          message: `bound DataSet ${d.dataSet!.resourceId} was refused: ${refusal.ruleId}`,
        });
        // A missing path adds nothing: '' is the path of the engine's own threw and disagreement findings, which must survive.
        const declaredAt = rulePaths.get(d.identifier);
        if (declaredAt !== undefined) uncheckedAt.add(declaredAt);
      }
    });
    const own = super
      .validate()
      .filter((f) => !(f.ruleId === CFQ_DATASET_008.id && uncheckedAt.has(f.path)));
    return [...own, ...bound];
  }

  /** The identifiers bound to a DataSet of the app: the ones a later resolver can fill, so the base class lets their placeholders through (the protected hook). */
  protected boundDatasetIdentifiers(): string[] {
    return this.declarations().flatMap((d) => (d.dataSet ? [d.identifier] : []));
  }

  private identityComplete(): boolean {
    const { awsAccountId, region } = this.app.identity;
    return awsAccountId !== undefined && region !== undefined;
  }

  /**
   * A DataSet reference renders its real ARN only when the app's identity has both account and region; with either unset core
   * cannot build one, so the placeholder stays for the stack adapter or `cfq plan`, each reading the binding from the entry's
   * `datasets` map. The base class lets such a placeholder through because `boundDatasetIdentifiers()` names it. An ARN
   * declaration is returned as given.
   */
  private arnOf(d: ResolvedDataSetDeclaration): string {
    if (!d.dataSet) {
      return d.dataSetArn!;
    }
    return this.identityComplete() ? d.dataSet.arn : datasetPlaceholder(d.identifier);
  }

  /** @internal Not a public member. Members every create and update request of a definition resource carries. */
  protected _commonBody(operation: CliOperation): { [key: string]: unknown } {
    const body: { [key: string]: unknown } = {
      Name: this.name,
      Definition: this.toDefinition(),
      ValidationStrategy: toApiJson(
        this._baseProps.validationStrategy ?? { mode: ValidationStrategyMode.STRICT },
      ),
    };
    const theme = this._themeArnValue();
    if (theme) {
      body.ThemeArn = theme;
    }
    if (operation === CliOperation.CREATE && this.checkedFolderArns) {
      body.FolderArns = [...this.checkedFolderArns];
    }
    return body;
  }

  /** @internal Not a public member. The camelCase definition struct as given; its `dataSetIdentifierDeclarations`, when present, feed `declarations()`. */
  protected abstract _rawDefinition(): { [key: string]: unknown };
}
