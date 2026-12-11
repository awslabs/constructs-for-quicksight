// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { TimeGranularity, WidgetStatus } from '../generated';
import type {
  CalculatedField,
  ColumnConfiguration,
  DashboardVersionDefinition,
  FilterControl,
  FilterGroup,
  ParameterControl as ParameterControlStruct,
  ParameterDeclaration,
  SheetDefinition,
} from '../generated';
import { DuplicateSheetError } from '../errors';
import { ExpressionTokens, Expressions, Field, Param, Raw, TypeInference } from '../expr';
import type { Expr, ParameterSchema } from '../expr';
import { escapeName } from '../expr/tokens';
import { createSiblingScope, hasNoValueType } from '../expr/type-inference';
import type { SiblingScope } from '../expr/type-inference';
import { textParameterReferences } from '../rules/expr-text';
import { pairReachesDashboard } from '../rules/params/pair-reach';
import { READ_KINDS } from '../rules/params/read-kinds';
import { QsType } from '../types';
import type { ColumnSchema } from '../types';
import { Formats } from '../visuals/formats';
import type { QsSheet } from '../visuals/sheet';
import { CalcFields, topologicalSort } from './calc-fields';
import { DatasetMap } from './dashboard-definition';
import type { DashboardDefinitionBuilder, DashboardSpec } from './dashboard-definition';
import {
  FilterControlType,
  FilterType,
  filterLocator,
  listNames,
  timeRangeParameterPair,
} from './dataset-definition';
import type {
  CalculatedFieldDef,
  DatasetDefinition,
  DatasetSpec,
  FilterSpec,
} from './dataset-definition';
import { ColumnType } from './field-ref';
import {
  FilterBuilder,
  OVERVIEW_SHEET_KEY,
  PARAMETER_TYPES_FOR_FILTER,
  findColumn,
  requireParameterType,
  resolveSheets,
} from './filter-builder';
import type { DatasetView, DatasetsView } from './filter-builder';
import { LabelInjector, buildColumnNameMap, buildOutputColumns } from './label-injector';
import { FormulaPayload, OverviewSheet } from './overview-sheet';
import type { Cadence, FormulaPayloadBody } from './overview-sheet';
import {
  ALLOWED_CONTROLS,
  ParamBuilder,
  RollingDate,
  datasetsNamed,
  effectiveMulti,
} from './param-builder';
import type { ParameterSpec } from './param-builder';
import { ParameterType } from './parameter-ref';

/** The service accepts at most this many sheets in one dashboard; the generated overview counts as one. */
const MAX_SHEETS = 20;

export interface FamilyDashboardOptions {
  readonly cadences?: Cadence[];
  /** Dataset name to the label shown under its source step in the formula payload; absent, the identifier. */
  readonly sourceLabels?: Record<string, string>;
  readonly brandTitle?: string;
  readonly logoUrl?: string;
  /** Dataset name to ARN for the identifier declarations; absent, the `${cfq:dataset:<identifier>}` placeholder is written (not ARN-shaped; the enclosing Dashboard's `dataSets` entry for that identifier, the CDK adapter and the CLI resolve it; one with no entry stays unbound and rule CFQ-DATASET-004 flags it). */
  readonly dataSetArns?: Record<string, string>;
}
/** One dashboard of the family: `name` says which, `definition` is what the `Dashboard` construct takes. */
export interface FamilyDashboardOutput {
  readonly name: string;
  readonly definition: DashboardVersionDefinition;
  readonly formulaPayload: FormulaPayloadBody;
  readonly formulaFileName: string;
  readonly sheets: QsSheet[];
}
/** What one build's generators produced: the per-build dataset copies (with the dashboard's fields injected) and the sheets by key. File-internal: an inline-shaped return would not be jsii-valid on a public member, and nothing outside reads it. */
interface SheetObjects {
  readonly datasets: DatasetMap;
  readonly copies: Record<string, DatasetDefinition>;
  readonly sheets: Record<string, QsSheet>;
}

/** Own-key test for the string-keyed maps below: a name such as `constructor` is not already present. */
function has(map: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(map, key);
}
/** What the dashboard knows about each parameter name that a source declares or a filter makes. */
interface Declared {
  /** The declaration the dashboard builds. A declaration of a pair end that holds no default takes the default of a filter's member. */
  spec: ParameterSpec;
  /** The first source: 'the dashboard', `dataset 'X'` or `the filter on dataset 'X'`. */
  readonly from: string;
  /** Every source that declares it: the dashboard and the datasets that declare it alike. */
  readonly declarers: string[];
  /** The datasets among the declarers. */
  readonly datasets: string[];
  readonly synthesized: boolean;
  /** How many filters made it, when a filter did. */
  feeders: number;
}
/** What the dashboard's own declarations are called in a message. */
const THE_DASHBOARD = 'the dashboard';
/**
 * The default that a default member of a pair filter gives an end that a source declares, or that a Time filter's own `defaultExpression`
 * gives the parameter it binds: the filter (its dataset, its position among that dataset's filters, its column and the sheets and visuals
 * it names), the member, the end, and the default the member gives the end, written the way the filter's own declaration of that end
 * writes it.
 */
interface MemberUse {
  readonly dataset: string;
  readonly filter: number;
  /** The filter's spec, which a refusal of the end's declared type names the filter from. */
  readonly spec: FilterSpec;
  readonly column: string;
  readonly sheets: string[] | undefined;
  /** The visuals the filter names: its group is scoped through them, and a filter that names some never reaches the overview. */
  readonly visuals: string[] | undefined;
  readonly member: 'rangeMinDefaultExpression' | 'rangeMaxDefaultExpression' | 'defaultExpression';
  readonly end: string;
  readonly expression: string;
  readonly defaultDataset: string | undefined;
}
/** The dataset a default reads a column of, when it reads one: the filter's dataset, as the filter's declaration of an end names it. */
function memberDataset(expression: string | undefined, dataset: string): string | undefined {
  return expression !== undefined && RollingDate.isColumn(expression) ? dataset : undefined;
}
/** The defaults a parameter spec holds, each with its kind, in the order a message names them. */
function defaultsHeld(p: ParameterSpec): Array<[string, unknown]> {
  const held: Array<[string, unknown]> = [];
  if (p.defaultValue !== undefined) {
    held.push(['defaultValue', p.defaultValue]);
  }
  if ((p.defaultValues?.length ?? 0) > 0) {
    held.push(['defaultValues', p.defaultValues]);
  }
  if (p.defaultExpression !== undefined) {
    held.push(['defaultExpression', p.defaultExpression]);
  }
  if (p.defaultFromColumn !== undefined) {
    held.push(['defaultFromColumn', p.defaultFromColumn]);
  }
  if (p.dynamic !== undefined) {
    held.push(['dynamic', p.dynamic]);
  }
  return held;
}
/** Whether a parameter spec gives the parameter a default of any kind, which is what lets a parameter with no control be set. */
function declaresDefault(p: ParameterSpec): boolean {
  return defaultsHeld(p).length > 0;
}
/** The declaration of an end, given the default that a filter's member gives the end. */
function withMemberDefault(declared: ParameterSpec, use: MemberUse): ParameterSpec {
  return { ...declared, defaultExpression: use.expression, defaultDataset: use.defaultDataset };
}
/**
 * One end whose default member settles badly: the filters that set it, the declaration of the end, and the other dashboards of the
 * family that read that declaration without the pair, which a change of the declaration moves too.
 */
interface Unsettled {
  readonly end: string;
  readonly uses: MemberUse[];
  readonly declaration: Declared;
  /** Looked up only for an end that is refused, since only a refusal names them: see settleMemberDefaults. */
  readers: Reader[];
}
/**
 * A dashboard of the family that reads a declaration without the pair, the datasets that declare the end and that it holds, and whether
 * it binds the end with a filter of its own.
 */
interface Reader {
  readonly name: string;
  readonly datasets: string[];
  readonly binds: boolean;
}
/**
 * The filters that set members, one clause each, named by dataset and by column (a filter is named by its column, else its title, else
 * its OR group, as every other refusal names one). With
 * `withDatasets`, a default that reads a column is printed with the dataset it reads, which is part of what makes two defaults differ.
 */
function filtersClause(uses: MemberUse[], withDatasets = false): string {
  const keys = [...new Set(uses.map((u) => `${u.dataset}\n${u.filter}`))];
  return listNames(
    keys.map((key) => {
      const own = uses.filter((u) => `${u.dataset}\n${u.filter}` === key);
      const on = ` on '${own[0].column}'`;
      const members = own.map(
        (u) =>
          `${u.member} to ${JSON.stringify(u.expression)}${withDatasets && u.defaultDataset !== undefined ? ` (a column of dataset '${u.defaultDataset}')` : ''}`,
      );
      return `the filter on dataset '${own[0].dataset}'${on} sets ${listNames(members)}`;
    }),
  );
}
/** Who declares an end, as a clause: `the dashboard declares 'EndDate'`, `the dashboard and dataset 'Orders' declare 'EndDate'`. */
function declares(declarers: string[], end: string): string {
  return `${listNames(declarers)} ${declarers.length > 1 ? 'declare' : 'declares'} '${end}'`;
}
/** The defaults a declaration holds, each with its value, and the dataset that a default reading a column names. */
function shownDefaults(spec: ParameterSpec): string[] {
  return defaultsHeld(spec).flatMap(([kind, value]) => [
    `${kind} ${stableText(value)}`,
    ...(kind === 'defaultExpression' && spec.defaultDataset !== undefined
      ? [`defaultDataset '${spec.defaultDataset}'`]
      : []),
  ]);
}
/** The declarations of the unsettled ends, one clause each, with the defaults each holds when the message shows them. */
function ownersClause(ends: Unsettled[], withDefaults: boolean): string {
  return listNames(
    ends.map(({ end, declaration }) => {
      const held = shownDefaults(declaration.spec);
      return `${declares(declaration.declarers, end)}${withDefaults && held.length > 0 ? ` with ${listNames(held)}` : ''}`;
    }),
  );
}
/** Which declaration of an end a message asks to change: the dashboard's, one dataset's, or every one when several declare it alike. */
function whereDeclared(declaration: Declared, end: string): string {
  return declaration.declarers.length > 1
    ? `every declaration of '${end}'`
    : declaration.declarers[0] === THE_DASHBOARD
      ? `the dashboard's declaration of '${end}'`
      : `the declaration of '${end}' on ${declaration.declarers[0]}`;
}
/** The defaults a declaration holds, by kind, as a message names them. */
function heldKinds(declaration: Declared): string {
  return listNames(defaultsHeld(declaration.spec).map(([kind]) => kind));
}
/**
 * The dashboards that read the declaration without this filter and bind the end with a filter of their own, when the declaration has no
 * control. They set the end from the declaration alone: the default it holds is all that sets it there, so taking the default off
 * leaves them with nothing that sets the end, and they are refused for it. A declaration with a control sets the end for them.
 */
function readersLeftUnset({ declaration, readers }: Unsettled): string[] {
  return declaration.spec.control === undefined
    ? readers.filter((r) => r.binds).map((r) => r.name)
    : [];
}
/** The change that keeps those dashboards' end set when the declaration gives up its default: a control on it. */
function controlClause(end: string, unset: string[]): string {
  return `give that declaration a control, so that ${listNames(unset.map((r) => `'${r}'`))} still ${unset.length > 1 ? 'have' : 'has'} something that sets '${end}'`;
}
/**
 * What a message asks of the declaration of an end whose own default differs from the member: remove that default, so that the filter's
 * applies, or make the two equal. It never asks to remove the declaration, which would drop its control and its title. When removing
 * the default would leave a dashboard that reads the declaration with nothing that sets the end, the removal also gives the
 * declaration a control, and the message says so.
 */
function ownRemedy(end: Unsettled): string {
  const { end: name, uses, declaration } = end;
  const { expression, defaultDataset } = uses[0];
  const kinds = defaultsHeld(declaration.spec).map(([kind]) => kind);
  const dataset = defaultDataset ? `, with defaultDataset '${defaultDataset}'` : '';
  const equal =
    kinds.length === 1 && kinds[0] === 'defaultExpression'
      ? `make it equal to ${JSON.stringify(expression)}${dataset}`
      : `replace ${kinds.length > 1 ? 'them' : 'it'} with a defaultExpression equal to ${JSON.stringify(expression)}${dataset}`;
  const unset = readersLeftUnset(end);
  const control = unset.length > 0 ? `, and ${controlClause(name, unset)}` : '';
  return `remove the ${listNames(kinds)} of ${whereDeclared(declaration, name)}, so that the filter's default applies${control}, or ${equal}`;
}
/**
 * The other dashboards of the family that read the declaration of an end that a dataset makes, without the pair, named as changed by a
 * change of that declaration, since the declaration is theirs too. Nothing when no dashboard reads it that way.
 */
function readersSentence({ end, declaration, readers }: Unsettled): string {
  if (readers.length === 0) {
    return '';
  }
  const names = listNames(readers.map((r) => `'${r.name}'`));
  // Only the datasets that a reader holds: the declaration may be on a dataset that no reader has, and that is not what they read.
  const held = declaration.datasets.filter((d) => readers.some((r) => r.datasets.includes(d)));
  const datasets = listNames(held.map((d) => `'${d}'`));
  const several = readers.length > 1;
  return ` ${several ? 'Dashboards' : 'Dashboard'} ${names} ${several ? 'read' : 'reads'} the declaration of '${end}' on dataset${held.length > 1 ? 's' : ''} ${datasets} without this filter, so the change also moves the default of '${end}' on ${several ? 'them' : names}.`;
}
/** A value's JSON text with the members of every nested object in key order, so the order a struct lists its members in (a struct rebuilt across jsii lists them in the assembly's order) never changes the text. */
function stableText(v: unknown): string | undefined {
  return JSON.stringify(v, (_key, value: unknown) =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((k) => [k, (value as Record<string, unknown>)[k]]),
        )
      : value,
  );
}
/** Whether `run` throws. */
function throws(run: () => unknown): boolean {
  try {
    run();
    return false;
  } catch {
    return true;
  }
}
/** The tree that `expression` parses to, or undefined when it does not parse. */
function parsedOrUndefined(expression: string): Expr | undefined {
  try {
    return Expressions.parse(expression);
  } catch {
    return undefined;
  }
}
/** A choice of names for a refusal: "a", "a or b", "a, b, or c". */
function orList(names: readonly string[]): string {
  return names.length < 3
    ? names.join(' or ')
    : `${names.slice(0, -1).join(', ')}, or ${names[names.length - 1]}`;
}
/**
 * The ISO 8601 date-time test that rule CFQ-PARAMS-003 applies to the static default of a DateTime parameter, spelled as the rule spells it
 * (`const ISO` in rules/params/CFQ-PARAMS-003.ts), since the rule keeps its pattern to itself. A test compares the two lines as text.
 */
const ISO = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
/** The type that the expression checks give each type of parameter. */
const QS_TYPE: Record<ParameterType, QsType> = {
  [ParameterType.STRING]: QsType.STRING,
  [ParameterType.INTEGER]: QsType.INTEGER,
  [ParameterType.DECIMAL]: QsType.DECIMAL,
  [ParameterType.DATETIME]: QsType.DATETIME,
};
/** Every subset of `names`, the empty one first. */
function subsetsOf(names: readonly string[]): string[][] {
  return names.reduce<string[][]>(
    (sets, name) => [...sets, ...sets.map((set) => [...set, name])],
    [[]],
  );
}
/**
 * A calculated field that a change of the type of a declaration breaks, with the fields that it reads and that carry its read of the
 * declaration (`through`, R2 of FieldRetyping: the fields of its dataset that it reads in its own text and that carry the declaration, each
 * once, in the order that it reads them, whether or not the field reads the declaration itself; empty when it reads none), and whether its
 * own read of the declaration breaks as well (`itself`, R3: the field reads the declaration itself and through at least one field, and
 * some part of it is refused whatever type each of those fields has, with the declaration's own read credited with that break). A refusal
 * that asks to retype several declarations at once, as it does for the two ends of a pair, names a field for a declaration only when the
 * break of one of its parts is that declaration's (R1): the part is refused once every declaration has the new type while the pass types
 * every part inside it, and some set of the groups of reads that change the part, given their declared types, lets the pass type the
 * part, and the same set without the declaration's own reads and the reads of the fields that carry it, which may leave none, does not;
 * that holds within the bounds of the search, and past them the field is named for more declarations, never fewer (see analyze()). A
 * group is every read of one declaration in the part, or every read of the fields that carry one, and a read of a field that carries
 * several is given its declared type only when every group that it is in is. The rule is stated over groups because a declaration's
 * reads always share one type, and so do the reads of a field that carries it: so a group is the unit that a change can restore, and a
 * set holding some of a declaration's reads names no change that an author can make.
 */
interface BrokenField {
  readonly name: string;
  readonly through: string[];
  readonly itself: boolean;
}
/** What the type pass gives a node: a type, or the typed null that a sibling field fixes. */
type NodeType = QsType | 'NULL';
/**
 * The types that a read of a field may have when its type is not known: a field that the pass cannot type, or a field free to have any
 * type. They are the five that the CHANGELOG names; the pass can give a node BIT or JSON too, through a column read.
 */
const FIELD_TYPES: readonly QsType[] = [
  QsType.STRING,
  QsType.INTEGER,
  QsType.DECIMAL,
  QsType.DATETIME,
  QsType.BOOLEAN,
];
/** The source of a change that no declaration can undo: the type of a read of a field that may have any type. */
const FREE = 'free';
/** The source of a change at a read of the declaration `name` itself. */
const ownRead = (name: string): string => `own:${name}`;
/** The source of a change at a read of a field that carries the declaration `name`. */
const carriedRead = (name: string): string => `carried:${name}`;
const NO_NAMES: ReadonlySet<string> = new Set();
/** The most tuples of types that the typings of one field may try, for one type of the filter. */
const TUPLE_ALLOWANCE = 65_536;
/** The most groups of reads in a part over whose sets a search goes. */
const MAX_GROUPS = 12;
/** What a search throws when it would pass a bound. It is module-private and is caught in analyze() and itself() alone. */
class SearchExhausted extends Error {}
/** What is left of the tuples that the typings of one field, for one type of the filter, may try. */
class Allowance {
  private left = TUPLE_ALLOWANCE;

  /** Takes `count` tuples out of what is left. It throws, before it takes any, when fewer are left. */
  public draw(count: number): void {
    if (count > this.left) {
      throw new SearchExhausted();
    }
    this.left -= count;
  }
}
/**
 * Every choice of a type for each of the fields `names`, the last field changing fastest, made one at a time; the one empty choice when
 * there are none.
 */
function* assignmentsOf(names: readonly string[]): Generator<Map<string, QsType>> {
  const at = names.map(() => 0);
  for (;;) {
    yield new Map(names.map((name, k): [string, QsType] => [name, FIELD_TYPES[at[k]!]!]));
    let i = names.length - 1;
    while (i >= 0 && at[i]! + 1 === FIELD_TYPES.length) {
      at[i] = 0;
      i -= 1;
    }
    if (i < 0) {
      return;
    }
    at[i] = at[i]! + 1;
  }
}
/**
 * Every way to take one item from each of `sets`, in order, the last set changing fastest, made one at a time; none when a set is
 * empty.
 */
function* productOf<T>(sets: ReadonlyArray<readonly T[]>): Generator<T[]> {
  if (sets.some((set) => set.length === 0)) {
    return;
  }
  const at = sets.map(() => 0);
  for (;;) {
    yield sets.map((set, k) => set[at[k]!]!);
    let i = sets.length - 1;
    while (i >= 0 && at[i]! + 1 === sets[i]!.length) {
      at[i] = 0;
      i -= 1;
    }
    if (i < 0) {
      return;
    }
    at[i] = at[i]! + 1;
  }
}
/**
 * A node of a tree that has a value, with the nodes below it that have one. A list, a sort key, a keyword and a list of literals have no
 * value of their own and are typed by what they hold, so what such a node holds counts as held by the node that holds it.
 */
interface ValueNode {
  readonly id: number;
  readonly node: Expr;
  readonly kids: readonly ValueNode[];
}
function valueNodeOf(node: Expr, ids: { next: number }): ValueNode {
  const below = (parent: Expr): Expr[] =>
    parent.children().flatMap((child) => (hasNoValueType(child) ? below(child) : [child]));
  const id = ids.next;
  ids.next += 1;
  return { id, node, kids: below(node).map((kid) => valueNodeOf(kid, ids)) };
}
/**
 * The type that the pass gives `node` when each node in `pins` is read at the type it is given, with every declaration as it is declared
 * (no `paramType`) or with each declaration that the refusal asks to retype given `paramType`; undefined when the pass refuses it.
 */
type NodeTyper = (
  node: Expr,
  paramType: ParameterType | undefined,
  pins: ReadonlyMap<Expr, NodeType>,
) => NodeType | undefined;
const NOTHING_PINNED: ReadonlyMap<Expr, NodeType> = new Map();
/** The nodes of one calculated field's tree that have a value, and the typings that the rules below ask of the pass, each made once. */
class TreeWalk {
  public readonly root: ValueNode;
  private readonly declaredTypes = new Map<number, NodeType | undefined>();
  private readonly readTypes = new Map<string, NodeType | undefined>();
  private readonly nodeTypes = new Map<string, NodeType | undefined>();

  constructor(
    tree: Expr,
    private readonly typer: NodeTyper,
  ) {
    this.root = valueNodeOf(tree, { next: 0 });
  }

  /** The nodes that have no node with a value below them: reads, literals and the like. */
  public leaves(): ValueNode[] {
    const found: ValueNode[] = [];
    const visit = (v: ValueNode): void => {
      if (v.kids.length === 0) {
        found.push(v);
      }
      v.kids.forEach(visit);
    };
    visit(this.root);
    return found;
  }

  /** The type of `v` with every declaration as it is declared. */
  public declared(v: ValueNode): NodeType | undefined {
    if (!this.declaredTypes.has(v.id)) {
      this.declaredTypes.set(v.id, this.typer(v.node, undefined, NOTHING_PINNED));
    }
    return this.declaredTypes.get(v.id);
  }

  /** The type of the leaf `v` with each declaration that the refusal asks to retype given `paramType`. */
  public leafType(v: ValueNode, paramType: ParameterType): NodeType | undefined {
    const key = `${v.id}|${paramType}`;
    if (!this.readTypes.has(key)) {
      this.readTypes.set(key, this.typer(v.node, paramType, NOTHING_PINNED));
    }
    return this.readTypes.get(key);
  }

  /**
   * The type that the pass gives `v` when the nodes with a value below it are read at the types in `kidTypes`, in order. The pass reads
   * nothing of such a node but its type, so the answer does not depend on the declarations, and it is the same for every use of it.
   */
  public typedWith(v: ValueNode, kidTypes: readonly NodeType[]): NodeType | undefined {
    const key = `${v.id}|${kidTypes.join(',')}`;
    if (!this.nodeTypes.has(key)) {
      const pins = new Map(v.kids.map((kid, i): [Expr, NodeType] => [kid.node, kidTypes[i]]));
      this.nodeTypes.set(key, this.typer(v.node, undefined, pins));
    }
    return this.nodeTypes.get(key);
  }
}
/** The choice of a type for each unknown field that a node shares with the rest of the tree. */
type Choice = ReadonlyMap<string, QsType>;
/** How one leaf of a tree stands under a type of the filter. */
interface LeafState {
  /** The types that the leaf may have: one, or every type that a read of a field may have when the pass cannot type the field. */
  readonly types: readonly NodeType[];
  /** The field that an unknown read reads. All the reads of one field are one unknown, with one type. */
  readonly unknown?: string;
  /** Whether the leaf may have another type than the one it has as declared. */
  readonly changed: boolean;
  /** What changes it: a read of a declaration, a read of a field that carries one, or `free`. */
  readonly sources: readonly string[];
}
const UNTYPED: LeafState = { types: [], changed: false, sources: [] };
/** The types that a node may have for one choice of the unknowns that it shares, and whether every choice gave it a type. */
interface Joint {
  readonly types: readonly NodeType[];
  readonly whole: boolean;
}
/**
 * One typing of a calculated field's tree with every declaration that the refusal asks to retype given one type of the filter (the joint
 * retype). `leaves` says how each leaf stands. A node is typed from the types of the nodes with a value below it: the joint types of a
 * node are the types that the pass gives it over every choice of a joint type for each of them, where the reads of one unknown field are
 * one choice, made at the lowest node that holds them all. The tuples that a node's search tries are drawn from `allowance`, which a
 * typing restored from this one shares with it. A part in `declaredParts` has its declared type, with nothing below it typed: a typing
 * restored from this one is given the parts that this one leaves unchanged. In the typing that itself() builds, `checked` is the
 * declaration that itself() checks. Any other typing, one that analyze() builds or one restored from another, has none.
 */
class JointTyping {
  private readonly pending = new Map<number, readonly string[]>();
  private readonly fixed = new Map<number, readonly string[]>();
  private readonly joints = new Map<string, Joint>();
  private readonly changes = new Map<number, boolean>();
  private readonly origins = new Map<number, readonly string[]>();
  private readonly restorations = new Map<string, JointTyping>();
  private unchangedSet: ReadonlySet<number> | undefined;
  private excludedSet: ReadonlySet<number> | undefined;

  constructor(
    private readonly walk: TreeWalk,
    private readonly leaves: ReadonlyMap<number, LeafState>,
    private readonly allowance: Allowance = new Allowance(),
    private readonly declaredParts: ReadonlySet<number> = new Set(),
    private readonly checked?: string,
  ) {
    this.share();
  }

  private leaf(v: ValueNode): LeafState {
    return this.leaves.get(v.id) ?? UNTYPED;
  }

  /**
   * For each node, the unknown fields that it shares with the rest of the tree (`pending`: read in the node and outside it) and the ones
   * that the node is the lowest to hold every read of (`fixed`): the type of such a field is chosen there.
   */
  private share(): void {
    const totals = new Map<string, number>();
    for (const state of this.leaves.values()) {
      if (state.unknown !== undefined) {
        totals.set(state.unknown, (totals.get(state.unknown) ?? 0) + 1);
      }
    }
    const counts = new Map<number, Map<string, number>>();
    const count = (v: ValueNode): void => {
      const here = new Map<string, number>();
      const unknown = v.kids.length === 0 ? this.leaf(v).unknown : undefined;
      if (unknown !== undefined) {
        here.set(unknown, 1);
      }
      for (const kid of v.kids) {
        count(kid);
        for (const [name, n] of counts.get(kid.id) ?? new Map<string, number>()) {
          here.set(name, (here.get(name) ?? 0) + n);
        }
      }
      counts.set(v.id, here);
      const pending: string[] = [];
      const fixed: string[] = [];
      for (const [name, n] of here) {
        if (n < (totals.get(name) ?? 0)) {
          pending.push(name);
        } else if (v.kids.every((kid) => (counts.get(kid.id)?.get(name) ?? 0) < n)) {
          fixed.push(name);
        }
      }
      this.pending.set(v.id, pending);
      this.fixed.set(v.id, v.kids.length > 0 ? fixed : []);
    };
    count(this.walk.root);
  }

  /** The types of `v` for one choice `env` of the unknowns that it shares with the rest of the tree. */
  private joint(v: ValueNode, env: Choice): Joint {
    const shared = this.pending.get(v.id) ?? [];
    const key = `${v.id}|${shared.map((name) => env.get(name) ?? '').join(',')}`;
    let found = this.joints.get(key);
    if (found === undefined) {
      found = v.kids.length === 0 ? this.leafJoint(v, env) : this.innerJoint(v, env);
      this.joints.set(key, found);
    }
    return found;
  }

  private leafJoint(v: ValueNode, env: Choice): Joint {
    const state = this.leaf(v);
    const chosen = state.unknown === undefined ? undefined : env.get(state.unknown);
    return { types: chosen === undefined ? state.types : [chosen], whole: state.types.length > 0 };
  }

  private innerJoint(v: ValueNode, env: Choice): Joint {
    if (this.declaredParts.has(v.id) || !v.kids.some((kid) => this.changed(kid))) {
      // nothing below it changes, or the joint retype leaves it unchanged, so it has its declared type
      const declared = this.walk.declared(v);
      return declared === undefined
        ? { types: [], whole: false }
        : { types: [declared], whole: true };
    }
    // The tuples are those of the types of the kids, one group for each choice of the unknowns that are fixed here. The count of the node is
    // the sum over its groups of the product of the lengths of the lists of the kids, and a group with a kid that has no type counts one, so
    // the choices are bounded too. The count is drawn from the allowance before any tuple is typed, so a node whose count is more than what
    // is left is never typed. A count past the whole allowance can never be drawn, so the choices are not walked past it. Tuples that the
    // pass's cache answers are counted as well.
    const groups: Array<ReadonlyArray<readonly NodeType[]>> = [];
    let count = 0;
    for (const choice of assignmentsOf(this.fixed.get(v.id) ?? [])) {
      const chosen = new Map([...env, ...choice]);
      const sets = v.kids.map((kid) => this.joint(kid, chosen).types);
      const untyped = sets.some((set) => set.length === 0);
      count += untyped ? 1 : sets.reduce((product, set) => product * set.length, 1);
      if (count > TUPLE_ALLOWANCE) {
        throw new SearchExhausted();
      }
      groups.push(sets);
    }
    this.allowance.draw(count);
    const types = new Set<NodeType>();
    let whole = true;
    for (const sets of groups) {
      if (sets.some((set) => set.length === 0)) {
        whole = false;
        continue;
      }
      for (const tuple of productOf(sets)) {
        const type = this.walk.typedWith(v, tuple);
        if (type === undefined) {
          whole = false;
        } else {
          types.add(type);
        }
      }
    }
    return { types: [...types], whole };
  }

  /** The types of `v` over every choice of the unknowns that it shares with the rest of the tree. */
  private jointAll(v: ValueNode): readonly NodeType[] {
    const all = new Set<NodeType>();
    for (const env of assignmentsOf(this.pending.get(v.id) ?? [])) {
      for (const type of this.joint(v, env).types) {
        all.add(type);
      }
    }
    return [...all];
  }

  /**
   * Whether `v` may have another type than its declared one, or none: some choice of the types of the nodes below it gives it another
   * type, or leaves it with none. A node with nothing changed below it has its declared type.
   */
  private changed(v: ValueNode): boolean {
    let found = this.changes.get(v.id);
    if (found === undefined) {
      found = v.kids.length === 0 ? this.leaf(v).changed : this.innerChanged(v);
      this.changes.set(v.id, found);
    }
    return found;
  }

  private innerChanged(v: ValueNode): boolean {
    if (this.declaredParts.has(v.id) || !v.kids.some((kid) => this.changed(kid))) {
      return false;
    }
    const declared = this.walk.declared(v);
    for (const env of assignmentsOf(this.pending.get(v.id) ?? [])) {
      const joint = this.joint(v, env);
      if (!joint.whole || joint.types.length !== 1 || joint.types[0] !== declared) {
        return true;
      }
    }
    return false;
  }

  /** What changes `v`: the sources of the nodes below it that change, or of the leaf itself. A node that does not change has none. */
  private sources(v: ValueNode): readonly string[] {
    let found = this.origins.get(v.id);
    if (found === undefined) {
      if (!this.changed(v)) {
        found = [];
      } else if (v.kids.length === 0) {
        found = this.leaf(v).sources;
      } else {
        found = [...new Set(v.kids.flatMap((kid) => this.sources(kid)))];
      }
      this.origins.set(v.id, found);
    }
    return found;
  }

  /**
   * The nodes with an own break: the pass gives the node no type for any choice, while each node with a value below it has some joint
   * type. The break starts there, and no choice of the types below it undoes it.
   */
  public ownBreaks(): ValueNode[] {
    const found: ValueNode[] = [];
    const visit = (v: ValueNode): void => {
      if (!this.changed(v) || v.kids.length === 0) {
        return;
      }
      if (this.jointAll(v).length === 0 && v.kids.every((kid) => this.jointAll(kid).length > 0)) {
        found.push(v);
      }
      v.kids.forEach(visit);
    };
    visit(this.walk.root);
    return found;
  }

  /**
   * The parts that this typing leaves unchanged, the highest on each path from the root. A typing restored from this one keeps each of them
   * at its declared type: a follow gives the declarations that the refusal asks to retype the new type together, so such a part types as
   * declared, and restoring some of its reads would build a state that no follow gives. The test is this typing's changed(), never the
   * restored typing's, where a restored read no longer changes.
   */
  private unchangedParts(): ReadonlySet<number> {
    if (this.unchangedSet === undefined) {
      const found = new Set<number>();
      const visit = (v: ValueNode): void => {
        if (v.kids.length === 0) {
          return;
        }
        if (this.changed(v)) {
          v.kids.forEach(visit);
        } else {
          found.add(v.id);
        }
      };
      visit(this.walk.root);
      this.unchangedSet = found;
    }
    return this.unchangedSet;
  }

  /**
   * The reads that no kept set restores, besides free reads: in a kid of an own break that a free read changes, the own reads of the
   * checked declaration, when the kid keeps its types with those reads given their declared type (keepsTypes). Such a kid breaks with the
   * field whose read is free, and not with the checked declaration's own read beside that read (CHANGELOG). When their declared type
   * changes the kid's types, those reads set its type, and they are restored as reads anywhere else are, as are the other reads in the
   * kid, of another declaration or of a field that carries one. Own breaks do not nest, since each kid of one has a joint type and a node
   * with an untyped kid has none, so one set serves every own break. A typing that analyze() makes has no free read and no checked
   * declaration.
   */
  private excludedReads(): ReadonlySet<number> {
    if (this.excludedSet === undefined) {
      const found = new Set<number>();
      if (
        this.checked !== undefined &&
        this.walk.leaves().some((leaf) => this.leaf(leaf).sources.includes(FREE))
      ) {
        const read = ownRead(this.checked);
        const addOwnReads = (v: ValueNode, reads: ValueNode[]): void => {
          if (v.kids.length === 0 && this.leaf(v).sources.includes(read)) {
            reads.push(v);
          }
          v.kids.forEach((kid) => addOwnReads(kid, reads));
        };
        for (const own of this.ownBreaks()) {
          for (const kid of own.kids) {
            if (this.sources(kid).includes(FREE)) {
              const reads: ValueNode[] = [];
              addOwnReads(kid, reads);
              if (reads.length > 0 && this.keepsTypes(kid, reads)) {
                reads.forEach((v) => found.add(v.id));
              }
            }
          }
        }
      }
      this.excludedSet = found;
    }
    return this.excludedSet;
  }

  /**
   * Whether `kid` has the same types in a typing where `reads` have their declared type and every other leaf keeps its state here. Like a
   * typing restored from this one, that typing is given the parts that this one leaves unchanged and draws on the allowance of this
   * typing.
   */
  private keepsTypes(kid: ValueNode, reads: readonly ValueNode[]): boolean {
    const leaves = new Map(this.leaves);
    for (const v of reads) {
      const declared = this.walk.declared(v);
      leaves.set(v.id, {
        types: declared === undefined ? [] : [declared],
        changed: false,
        sources: [],
      });
    }
    const typing = new JointTyping(this.walk, leaves, this.allowance, this.unchangedParts());
    const here = new Set(this.jointAll(kid));
    const there = typing.jointAll(kid);
    return there.length === here.size && there.every((type) => here.has(type));
  }

  /**
   * The types of `v` once the groups in `kept` are restored: each changed read whose sources all lie in `kept` is read at its declared
   * type, unless excludedReads() holds it, and every other leaf keeps its state. A part that the joint retype leaves unchanged keeps its
   * declared type. A free read's source is in no group, so it is never restored.
   */
  private restored(v: ValueNode, kept: readonly string[]): readonly NodeType[] {
    return this.restoredBy(kept).jointAll(v);
  }

  /**
   * The typing in which each changed read whose sources all lie in `kept`, and that excludedReads() does not hold, has its declared type
   * and no longer changes, and an unknown read that is restored is no longer unknown. A part that the joint retype leaves unchanged keeps
   * its declared type there. It is made once for each kept set and draws on the allowance of this typing. It runs share() on its own
   * leaves, so an unknown field that is restored at some reads and not at others is shared only where it remains.
   */
  private restoredBy(kept: readonly string[]): JointTyping {
    const key = [...kept].sort().join('\u0001');
    let found = this.restorations.get(key);
    if (found === undefined) {
      const excluded = this.excludedReads();
      const leaves = new Map<number, LeafState>();
      for (const v of this.walk.leaves()) {
        const state = this.leaf(v);
        if (
          state.changed &&
          !excluded.has(v.id) &&
          state.sources.every((source) => kept.includes(source))
        ) {
          const declared = this.walk.declared(v);
          leaves.set(v.id, {
            types: declared === undefined ? [] : [declared],
            changed: false,
            sources: [],
          });
        } else {
          leaves.set(v.id, state);
        }
      }
      found = new JointTyping(this.walk, leaves, this.allowance, this.unchangedParts());
      this.restorations.set(key, found);
    }
    return found;
  }

  /**
   * The groups of reads that change `v`, over whose sets a search goes. A free read is in no group. A part with more than MAX_GROUPS of
   * them is past the bound of the search, which this throws.
   */
  private groupsOf(v: ValueNode): string[] {
    const groups = this.sources(v).filter((source) => source !== FREE);
    if (groups.length > MAX_GROUPS) {
      throw new SearchExhausted();
    }
    return groups;
  }

  /**
   * Whether the own break at `v` is credited to the declaration: some set of the break's groups, restored, lets the pass type `v`, and the
   * same set without the declaration's groups does not. The groups of the declaration are the reads of it and, when `both` is set, the
   * reads of the fields that carry it too.
   */
  public credits(v: ValueNode, declaration: string, both: boolean): boolean {
    const dropped = both
      ? [ownRead(declaration), carriedRead(declaration)]
      : [ownRead(declaration)];
    const repairs = (kept: readonly string[]): boolean => this.restored(v, kept).length > 0;
    return subsetsOf(this.groupsOf(v)).some(
      (kept) => repairs(kept) && !repairs(kept.filter((source) => !dropped.includes(source))),
    );
  }

  /**
   * Whether the declaration is credited with the change of the root, which types under the joint retype with another type than it has as
   * declared: some set of the root's groups, restored, gives the root its declared type, and the same set without the declaration's two
   * groups does not.
   */
  public carries(declaration: string): boolean {
    const root = this.walk.root;
    const declared = this.walk.declared(root);
    if (declared === undefined || !this.changed(root)) {
      return false;
    }
    const dropped = [ownRead(declaration), carriedRead(declaration)];
    const gives = (kept: readonly string[]): boolean =>
      root.kids.length === 0
        ? this.sources(root).every((source) => kept.includes(source))
        : this.restored(root, kept).includes(declared);
    return subsetsOf(this.groupsOf(root)).some(
      (kept) => gives(kept) && !gives(kept.filter((source) => !dropped.includes(source))),
    );
  }
}
/** A declaration of a parameter, as the type pass is given it. */
interface Declaration {
  readonly name: string;
  readonly paramType: ParameterType;
  readonly multiValue: boolean;
}
/** What the rules find out about one calculated field. */
interface FieldFacts {
  readonly walk: TreeWalk;
  /** For each type of the filter, whether the pass refuses the field once each declaration that the refusal asks to retype has the type. */
  readonly broken: ReadonlyMap<ParameterType, boolean>;
  /** The declarations that the field is named for. */
  readonly named: ReadonlySet<string>;
  /** The declarations that the field carries to the fields that read it. */
  readonly carries: ReadonlySet<string>;
  /** Whether the field took the answer that a bound gives (analyze()), by its own search or because a field that it reads did. */
  readonly bounded: boolean;
}
/**
 * The calculated fields of one dataset that a change of the type of the declarations that a refusal asks to retype breaks, for each of the
 * types of the filter. A follow gives those declarations the new type together, so the pass types a field either with every one of them
 * given the type (the joint retype) or with every one as declared, and never with some of them each way. The fields are taken in
 * dependency order, a field after the fields that it reads, and what is found for a field does not depend on which declaration a clause
 * is written for, so one value does for every clause of a refusal.
 */
class FieldRetyping {
  private readonly pass = new TypeInference();
  private readonly fieldsByName = new Map<string, CalculatedFieldDef>();
  private readonly trees = new Map<string, Expr>();
  private readonly columns: ReadonlySet<string>;
  private readonly reading = new Set<string>();
  private readonly facts = new Map<string, FieldFacts | null>();
  private readonly parameters = new Map<string, ParameterSchema[]>();
  private readonly siblings = new Map<string, { [name: string]: Expr }>();
  private readonly scopes = new Map<string, SiblingScope>();

  constructor(
    private readonly schema: ColumnSchema[],
    private readonly fields: readonly CalculatedFieldDef[],
    private readonly declarations: readonly Declaration[],
    private readonly retyped: readonly string[],
    private readonly types: readonly ParameterType[],
  ) {
    // A column of the dataset wins over a field of the same name, as it does for the validators, so a column's name is no field's.
    this.columns = new Set(schema.map((c) => c.name));
    for (const cf of fields) {
      this.fieldsByName.set(cf.name, cf);
      const tree = parsedOrUndefined(cf.expression);
      if (tree !== undefined) {
        this.trees.set(cf.name, tree);
      }
    }
    // The fields that read a declaration that the refusal asks to retype themselves, and then, until no field is added, those that read a
    // field that reads one.
    for (const cf of fields) {
      if (ExpressionTokens.parameterReferences(cf.expression).some((p) => retyped.includes(p))) {
        this.reading.add(cf.name);
      }
    }
    let grown = true;
    while (grown) {
      grown = false;
      for (const cf of fields) {
        if (!this.reading.has(cf.name) && this.readFields(cf).some((r) => this.reading.has(r))) {
          this.reading.add(cf.name);
          grown = true;
        }
      }
    }
  }

  /** The fields of the dataset that a field reads, each once, in the order that it reads them. */
  private readFields(cf: CalculatedFieldDef): string[] {
    const read = [...new Set(ExpressionTokens.columnReferences(cf.expression))];
    return read.filter((r) => r !== cf.name && this.fieldsByName.has(r) && !this.columns.has(r));
  }

  /** The declarations as the pass is given them: each that the refusal asks to retype takes `paramType`, when there is one. */
  private parametersUnder(paramType?: ParameterType): ParameterSchema[] {
    const key = paramType ?? '';
    let found = this.parameters.get(key);
    if (found === undefined) {
      found = this.declarations.map((d) => ({
        name: d.name,
        qsType:
          QS_TYPE[
            paramType !== undefined && this.retyped.includes(d.name) ? paramType : d.paramType
          ],
        multiValue: d.multiValue,
      }));
      this.parameters.set(key, found);
    }
    return found;
  }

  /** The other fields of the dataset as siblings: the field itself is left out, as the validators leave it out. */
  private siblingsOf(name: string): { [name: string]: Expr } {
    let found = this.siblings.get(name);
    if (found === undefined) {
      found = Object.create(null) as { [name: string]: Expr };
      for (const [other, tree] of this.trees) {
        if (other !== name) {
          found[other] = tree;
        }
      }
      this.siblings.set(name, found);
    }
    return found;
  }

  /** The scope that types the siblings of a field once for each state of the declarations. */
  private scopeFor(name: string, paramType?: ParameterType): SiblingScope {
    const key = `${name}|${paramType ?? ''}`;
    let found = this.scopes.get(key);
    if (found === undefined) {
      found = createSiblingScope(this.schema, this.siblingsOf(name));
      this.scopes.set(key, found);
    }
    return found;
  }

  /** The type that the pass gives the whole field, or undefined when it refuses the field. */
  private wholeType(
    cf: CalculatedFieldDef,
    tree: Expr,
    paramType?: ParameterType,
  ): QsType | undefined {
    try {
      return this.pass.infer(
        tree,
        this.schema,
        this.parametersUnder(paramType),
        this.siblingsOf(cf.name),
      );
    } catch {
      return undefined;
    }
  }

  /** The pass, asked for the type of one node of the field's tree. */
  private typerFor(cf: CalculatedFieldDef): NodeTyper {
    return (node, paramType, pins) => {
      try {
        const scope = this.scopeFor(cf.name, paramType);
        return this.pass._inferPinned(
          node,
          this.schema,
          this.parametersUnder(paramType),
          scope,
          pins,
        );
      } catch {
        return undefined;
      }
    };
  }

  /**
   * What is found for a field, or undefined when it is no candidate: a field that reads a declaration that the refusal asks to retype,
   * directly or through other fields, that parses, and that the pass types with every declaration as declared.
   */
  private factsOf(name: string): FieldFacts | undefined {
    if (!this.facts.has(name)) {
      // a field met again while it is being analyzed is a cycle, which the pass refuses as declared
      this.facts.set(name, null);
      const cf = this.fieldsByName.get(name);
      const tree = this.trees.get(name);
      const candidate =
        cf !== undefined &&
        tree !== undefined &&
        this.reading.has(name) &&
        this.wholeType(cf, tree) !== undefined;
      this.facts.set(name, candidate ? this.analyze(cf, tree) : null);
    }
    return this.facts.get(name) ?? undefined;
  }

  /** How each leaf of the field's tree stands once the declarations have the type `paramType`. */
  private leavesOf(
    cf: CalculatedFieldDef,
    walk: TreeWalk,
    paramType: ParameterType,
    free: ReadonlySet<string> = NO_NAMES,
  ): Map<number, LeafState> {
    return new Map(
      walk
        .leaves()
        .map((v): [number, LeafState] => [v.id, this.leafState(cf, walk, v, paramType, free)]),
    );
  }

  /**
   * One leaf. A read of a declaration that the refusal asks to retype has the type, and changes. A read of a field has the type that the
   * pass gives the field, and changes when that is not its declared type, because of the declarations that the field carries; a field that
   * the pass refuses is an unknown read, which may have any type. A read of a field in `free` may have any type too, and nothing restores
   * it. Anything else has its declared type.
   */
  private leafState(
    cf: CalculatedFieldDef,
    walk: TreeWalk,
    v: ValueNode,
    paramType: ParameterType,
    free: ReadonlySet<string>,
  ): LeafState {
    const node = v.node;
    const declared = walk.declared(v);
    if (node instanceof Param) {
      const type = this.parametersUnder(paramType).find((d) => d.name === node.name)?.qsType;
      const changed = this.retyped.includes(node.name) && type !== declared;
      return {
        types: type === undefined ? [] : [type],
        changed,
        sources: changed ? [ownRead(node.name)] : [],
      };
    }
    if (
      node instanceof Field &&
      node.name !== cf.name &&
      !this.columns.has(node.name) &&
      this.trees.has(node.name)
    ) {
      if (free.has(node.name)) {
        return { types: FIELD_TYPES, unknown: node.name, changed: true, sources: [FREE] };
      }
      const carried = [...(this.factsOf(node.name)?.carries ?? [])].map(carriedRead);
      const type = walk.leafType(v, paramType);
      if (type === undefined) {
        return { types: FIELD_TYPES, unknown: node.name, changed: true, sources: carried };
      }
      const changed = type !== declared;
      return { types: [type], changed, sources: changed ? carried : [] };
    }
    // FieldRetyping never meets a Raw here: its trees are parses of each field's stored text (parsedOrUndefined), and the parser makes no
    // Raw node.
    const type = node instanceof Raw ? walk.leafType(v, paramType) : declared;
    return { types: type === undefined ? [] : [type], changed: type !== declared, sources: [] };
  }

  private analyze(cf: CalculatedFieldDef, tree: Expr): FieldFacts {
    const walk = new TreeWalk(tree, this.typerFor(cf));
    const reads = this.readFields(cf);
    // Whether the pass refuses the field is found for every type of the filter before any search, so that a search that passes a bound
    // cannot leave a type out of it: a field that reads this one asks for it (R1, in search()).
    const broken = new Map<ParameterType, boolean>();
    for (const paramType of this.types) {
      broken.set(paramType, this.wholeType(cf, tree, paramType) === undefined);
    }
    // A field that reads a field that took the answer of a bound takes it too, with no search of its own.
    let searched: { named: Set<string>; carries: Set<string> } | undefined;
    if (!reads.some((read) => this.factsOf(read)?.bounded === true)) {
      try {
        searched = this.search(cf, walk, reads, broken);
      } catch (err) {
        if (!(err instanceof SearchExhausted)) {
          throw err;
        }
      }
    }
    // Past either bound, or when the field reads a field that took this answer, the field is named for each declaration in the refusal that
    // it reads, in its own text or through a field that carries it, and it carries each of them. An exact search names no other: a break is
    // credited to a declaration, and a declaration is carried, only through a read of it or of a field that carries it, and a name taken
    // from a read field is one that the read field carries. So this answer can name too many fields, never too few.
    const named = searched?.named ?? this.declarationsRead(cf, reads);
    const carries = new Set(searched?.carries);
    named.forEach((q) => carries.add(q));
    return { walk, broken, named, carries, bounded: searched === undefined };
  }

  /** The declarations that the refusal asks to retype and that a field reads in its own text, or through a field that carries them. */
  private declarationsRead(cf: CalculatedFieldDef, reads: readonly string[]): Set<string> {
    const written = ExpressionTokens.parameterReferences(cf.expression);
    return new Set(
      this.retyped.filter(
        (q) => written.includes(q) || reads.some((read) => this.factsOf(read)?.carries.has(q)),
      ),
    );
  }

  /**
   * R1 and R2 of one field, searched under each type of the filter. A search that passes a bound throws SearchExhausted, and what it found
   * before is dropped by the caller.
   */
  private search(
    cf: CalculatedFieldDef,
    walk: TreeWalk,
    reads: readonly string[],
    broken: ReadonlyMap<ParameterType, boolean>,
  ): { named: Set<string>; carries: Set<string> } {
    const named = new Set<string>();
    const carries = new Set<string>();
    for (const paramType of this.types) {
      const typing = new JointTyping(walk, this.leavesOf(cf, walk, paramType));
      // R1: a field is named for a declaration that is credited with an own break of it, or when it reads a field that the joint retype
      // breaks and that is named for the declaration.
      for (const own of typing.ownBreaks()) {
        for (const q of this.retyped) {
          if (typing.credits(own, q, true)) {
            named.add(q);
          }
        }
      }
      if (broken.get(paramType)) {
        for (const read of reads) {
          const other = this.factsOf(read);
          if (other?.broken.get(paramType)) {
            other.named.forEach((q) => named.add(q));
          }
        }
      } else {
        // R2: a field that types under the joint retype carries a declaration that is credited with the change of its root.
        for (const q of this.retyped) {
          if (typing.carries(q)) {
            carries.add(q);
          }
        }
      }
    }
    return { named, carries };
  }

  /**
   * R3: the field reads the declaration itself when, under some type of the filter, it has an own break that the declaration's own read is
   * credited with, with every read of a field in `through` free to have any type.
   */
  private itself(cf: CalculatedFieldDef, facts: FieldFacts, p: string, through: string[]): boolean {
    if (through.length === 0 || !ExpressionTokens.parameterReferences(cf.expression).includes(p)) {
      return false;
    }
    // When the search passes a bound, or the field's facts took the budget's answer, the field reads the declaration itself: the guard above
    // has found that its own text reads it. An exact search says so only past that guard, so this answer can say "itself" where an exact
    // search would not, never the other way.
    if (facts.bounded) {
      return true;
    }
    const free = new Set(through);
    try {
      return this.types.some((paramType) => {
        const typing = new JointTyping(
          facts.walk,
          this.leavesOf(cf, facts.walk, paramType, free),
          undefined,
          undefined,
          p,
        );
        return typing.ownBreaks().some((own) => typing.credits(own, p, false));
      });
    } catch (err) {
      if (err instanceof SearchExhausted) {
        return true;
      }
      throw err;
    }
  }

  /** The fields that a change of the type of the declaration `p` breaks, in the order that a clause names them. */
  public brokenFor(p: string): BrokenField[] {
    return this.fields.flatMap((cf) => {
      const facts = this.factsOf(cf.name);
      if (facts === undefined || !facts.named.has(p)) {
        return [];
      }
      const through = this.readFields(cf).filter((r) => this.factsOf(r)?.carries.has(p));
      return [{ name: cf.name, through, itself: this.itself(cf, facts, p, through) }];
    });
  }
}
/**
 * What the refusal of a declaration of the wrong type asks of its other members, a clause for each member that a type which the filter
 * takes does not keep, in the order a text names them: a default text that is no ISO 8601 date-time (under a DateTime), the values of a
 * Dropdown or List that the new default has to be among, the control that the type does not allow with the controls that it allows, the
 * values or the range that no control of the type reads, multiSelect true under a DateTime, the dynamic members and defaultFromColumn, which
 * no other type reads, and the calculated fields that the new type breaks (`fields`). The declaration builder decides what a type does not
 * keep: it is asked with the one member alone under each type, a control with the members that it needs, and the members that only a
 * control reads with each control that the type allows, so that this copies nothing of what it reads. The validators decide the one thing
 * that the builder does not: whether a static DateTime default reads as a date, by the pattern that rule CFQ-PARAMS-003 tests it with.
 * The controls that the clause for a control offers are those that the declaration builder builds with the members that the declaration
 * keeps, once the values and the range that no control of the type reads are out: a Slider with no range and a Dropdown or a List with no
 * values and no link to a column of them are refused by the builder, so a text that named them would send the author to a refusal.
 * `defaultAsked` says that a default of the declaration was asked for a value of the new type, which a Dropdown's values then have to
 * hold. `whose` names the declaration that a clause is about: `'Cap'` when one source declares the parameter, and `every declaration of
 * 'Cap'` when several do (whereDeclared), since a follow that changes one of them is refused at the next build for two that differ.
 * A field that reads the declaration through other fields is named with the fields that it reads and that carry the read (R2), and says
 * that it reads the declaration itself as well (R3) when its own read breaks too: it reads the declaration through at least one of those
 * fields, and with each of them free to have any type some part of it is still refused, and the part types when the declaration's own read
 * is given its declared type and does not otherwise. A field is named in the clause of a declaration only when the break of one of its
 * parts is that declaration's (R1, fieldsToRetype), so the clause of one end of a pair leaves out a field whose breaks all belong to the
 * other end.
 */
function membersToChange(
  p: ParameterSpec,
  types: ParameterType[],
  defaultAsked: boolean,
  fields: BrokenField[],
  whose: string,
): string[] {
  type Held = Omit<ParameterSpec, 'name' | 'paramType'>;
  const asks: string[] = [];
  const name = `'${p.name}'`;
  const builds = (held: Held, paramType: ParameterType): boolean =>
    !throws(() => ParamBuilder.declaration({ ...held, name: p.name, paramType }));
  const refused = (held: Held): boolean => types.some((paramType) => !builds(held, paramType));
  // The members that only a control reads, and the controls that every type of the filter allows.
  const values: Held = { values: p.values };
  const range: Held = {
    minimumValue: p.minimumValue,
    maximumValue: p.maximumValue,
    stepSize: p.stepSize,
  };
  const allowedBy = types.map((paramType) => ALLOWED_CONTROLS[paramType]);
  const allowed = (allowedBy[0] ?? []).filter((control) =>
    allowedBy.every((controls) => controls.includes(control)),
  );
  // The members of `held` that the declaration gives, when no control that some type allows reads them.
  const taken = (held: Held): string[] => {
    const given = Object.entries(held)
      .filter(([, member]) => member !== undefined)
      .map(([key]) => key);
    const kept = (paramType: ParameterType): boolean =>
      ALLOWED_CONTROLS[paramType].some((control) => builds({ ...held, control }, paramType));
    return given.length > 0 && !types.every(kept) ? given : [];
  };
  const valuesTaken = taken(values);
  const rangeTaken = taken(range);
  if (types.includes(ParameterType.DATETIME) && p.defaultValue !== undefined) {
    const written = ParamBuilder.declaration({
      name: p.name,
      defaultValue: p.defaultValue,
      paramType: ParameterType.DATETIME,
    }).dateTimeParameterDeclaration?.defaultValues?.staticValues;
    if ((written ?? []).some((text) => !ISO.test(text))) {
      asks.push(
        `the defaultValue ${stableText(p.defaultValue)} of ${whose} must be an ISO 8601 date-time or now()`,
      );
    }
  }
  const listed = p.values;
  if (
    defaultAsked &&
    listed !== undefined &&
    valuesTaken.length === 0 &&
    types.some((paramType) =>
      listed.every(
        (value) => !builds({ control: p.control, values: listed, defaultValue: value }, paramType),
      ),
    )
  ) {
    asks.push(
      `the values ${stableText(listed)} of ${whose} must be replaced by values of that type, with the new default among them`,
    );
  }
  // The controls that the text offers build with what the declaration keeps: the members that no control of the type reads are out, and
  // the declaration builder refuses a Slider with no range and a Dropdown or a List with no values and no link to a column of them.
  const keptMembers: Held = {
    ...(valuesTaken.length === 0 ? values : {}),
    ...(rangeTaken.length === 0 ? range : {}),
    valuesFrom: p.valuesFrom,
  };
  const offered = allowed.filter((control) =>
    types.every((paramType) => builds({ control, ...keptMembers }, paramType)),
  );
  if (
    p.control !== undefined &&
    offered.length > 0 &&
    refused({ control: p.control, ...values, ...range, valuesFrom: p.valuesFrom })
  ) {
    asks.push(
      `the control ${stableText(p.control)} of ${whose} must be replaced by a control of that type: ${orList(offered)}`,
    );
  }
  for (const out of [valuesTaken, rangeTaken]) {
    if (out.length > 0) {
      asks.push(`${listNames(out)} of ${whose} must be taken out`);
    }
  }
  if (effectiveMulti(p) && refused({ multiSelect: true })) {
    asks.push(
      `the ${p.multiSelect !== undefined ? 'multiSelect' : 'multi'} true of ${whose} must be false`,
    );
  }
  const dynamics = (['dynamic', 'dynamicUserNameColumn', 'dynamicGroupNameColumn'] as const).filter(
    (member) => p[member],
  );
  if (
    dynamics.length > 0 &&
    refused({
      dynamic: p.dynamic,
      dynamicUserNameColumn: p.dynamicUserNameColumn,
      dynamicGroupNameColumn: p.dynamicGroupNameColumn,
    })
  ) {
    asks.push(`${listNames(dynamics)} of ${whose} must be taken out`);
  }
  if (p.defaultFromColumn !== undefined && refused({ defaultFromColumn: p.defaultFromColumn })) {
    asks.push(`defaultFromColumn of ${whose} must be taken out`);
  }
  if (fields.length > 0) {
    // A field that reads the declaration through other fields says which: the fields that it reads and that carry the read, and that it
    // reads the declaration itself as well when its own read breaks too.
    const entry = (field: BrokenField): string => {
      if (field.through.length === 0) {
        return `'${field.name}'`;
      }
      const carriers = listNames(field.through.map((carrier) => `'${carrier}'`));
      const reads = field.itself ? `${name} itself and through` : `${name} through`;
      return `'${field.name}' (which reads ${reads} ${carriers})`;
    };
    asks.push(
      `${fields.length > 1 ? 'calculated fields' : 'calculated field'} ${listNames(fields.map(entry))} must read ${name} as a value of that type`,
    );
  }
  return asks;
}
/**
 * What the refusal of a declaration of the wrong type asks of the declaration besides its type: a value of the new type for each default
 * that the declaration holds and that the declaration builder refuses once the declaration has a type that the filter takes, and the
 * clauses of its other members (membersToChange). `read` holds the declarations that the type check was given, and the ones that the check
 * refuses are asked. A default that such a type reads is not named, so a declaration with none, or with one that the type reads, is asked
 * for its type alone. The declaration builder is asked, with the one default alone under each type, so that this copies nothing of what it
 * reads. `fieldsToRetype` gives the calculated fields that a change of a declaration's type breaks. A follow changes the declarations that
 * the refusal asks to retype together, so a field that reads several of them is typed with each of them given the new type at once
 * (`retyped`: the names that the filter refuses) and is named for a declaration only when the break of one of its parts is that
 * declaration's (R1), with the fields that carry its read (R2) and the word "itself" when its own read breaks as well (R3). A parameter
 * that several sources declare alike is one declaration with several declarers, and `read` holds an entry for each of them, so each
 * parameter is asked once, and in every declaration of it, with the words that `everyDeclaration` gives (whereDeclared): the type, and
 * each value that a clause names, since a follow that changes one of the declarations is refused at the next build for two that differ.
 * Each clause is introduced by ", and ". A list of defaults is asked to be replaced by a defaultValue of the type, and under a DateTime
 * by one that is an ISO 8601 date-time or now() (`wanted`), as a default text that is none is.
 */
function valuesToChange(
  f: FilterSpec,
  read: ParameterSpec[],
  fieldsToRetype: (p: ParameterSpec, types: ParameterType[], retyped: string[]) => BrokenField[],
  everyDeclaration: (name: string) => string | undefined,
): string {
  const types = PARAMETER_TYPES_FOR_FILTER[f.filterType ?? FilterType.CATEGORY] ?? [];
  // What a list of defaults is asked to be replaced by. The validators read a static default of a DateTime only when it is an ISO 8601
  // date-time, so under a DateTime the clause asks for one, in the words that the clause for a default text uses (membersToChange); under a
  // number type any value that the type reads will do.
  const wanted = types.includes(ParameterType.DATETIME)
    ? 'that is an ISO 8601 date-time or now()'
    : 'of that type';
  const asks: string[] = [];
  const once = read.filter((p, i) => read.findIndex((q) => q.name === p.name) === i);
  // The declarations whose type the refusal asks to change: those that the filter refuses as they are declared.
  const asked = (p: ParameterSpec): boolean => {
    const declared = new Map([[p.name, p.paramType ?? ParameterType.STRING]]);
    return throws(() => requireParameterType(f, declared));
  };
  const retyped = once.filter(asked).map((p) => p.name);
  for (const p of once) {
    if (!asked(p)) {
      continue;
    }
    const every = everyDeclaration(p.name);
    const whose = every ?? `'${p.name}'`;
    const refused = (held: ParameterSpec): boolean =>
      types.some((paramType) => throws(() => ParamBuilder.declaration({ ...held, paramType })));
    const defaults: string[] = [];
    if (p.defaultValue !== undefined && refused({ name: p.name, defaultValue: p.defaultValue })) {
      defaults.push(
        `the defaultValue ${stableText(p.defaultValue)} of ${whose} must be a value of that type`,
      );
    }
    if (
      p.defaultValues !== undefined &&
      refused({ name: p.name, defaultValues: p.defaultValues })
    ) {
      defaults.push(
        `the defaultValues ${stableText(p.defaultValues)} of ${whose} must be replaced by a defaultValue ${wanted}`,
      );
    }
    if (every !== undefined) {
      asks.push(`so must ${every}`);
    }
    asks.push(...defaults);
    asks.push(
      ...membersToChange(p, types, defaults.length > 0, fieldsToRetype(p, types, retyped), whose),
    );
  }
  return asks.map((ask) => `, and ${ask}`).join('');
}
/**
 * The members in which two specs of one parameter name differ, sorted; empty when they are the same parameter. The type
 * and the multi-select setting are compared as they resolve (the defaults applied, `multi` read as `multiSelect`), so a spec
 * that spells a default out equals one that leaves it out. Members are compared by their key-sorted text, so a nested
 * object spelled with its members in another order is the same value.
 */
function differingFields(
  a: ParameterSpec,
  b: ParameterSpec,
  sources: Record<string, string>,
): string[] {
  // a dataset named by its name and by its identifier is one dataset; one that resolves to none or to several stays as
  // written, and the declaration refuses it
  const ident = (dataset: string): string => {
    const m = datasetsNamed(sources, dataset);
    return m.length === 1 ? sources[m[0]] : dataset;
  };
  const link = <T extends { readonly dataset: string }>(l: T | undefined): T | undefined =>
    l ? { ...l, dataset: ident(l.dataset) } : l;
  const resolved = (p: ParameterSpec): Record<string, unknown> => {
    const out: Record<string, unknown> = {
      ...p,
      paramType: p.paramType ?? ParameterType.STRING,
      multiSelect: effectiveMulti(p),
    };
    delete out.multi;
    for (const k of ['valuesFrom', 'dynamic', 'defaultFromColumn'] as const) {
      if (p[k]) {
        out[k] = link(p[k]);
      }
    }
    if (p.defaultDataset) {
      out.defaultDataset = ident(p.defaultDataset);
    }
    return out;
  };
  const x = resolved(a);
  const y = resolved(b);
  return [...new Set([...Object.keys(x), ...Object.keys(y)])]
    .filter((k) => stableText(x[k]) !== stableText(y[k]))
    .sort();
}
function emittedParameterNames(params: ParameterDeclaration[]): Set<string> {
  const s = new Set<string>();
  for (const p of params) {
    for (const d of [
      p.stringParameterDeclaration,
      p.dateTimeParameterDeclaration,
      p.integerParameterDeclaration,
      p.decimalParameterDeclaration,
    ]) {
      if (d) {
        s.add(d.name);
      }
    }
  }
  return s;
}
function controlIdOf(c: ParameterControlStruct): { id?: string; param?: string } {
  const b = c.dateTimePicker ?? c.dropdown ?? c.list ?? c.slider ?? c.textArea ?? c.textField;
  return { id: b?.parameterControlId, param: b?.sourceParameterName };
}
function filterControlIdOf(c: FilterControl): string | undefined {
  return (
    c.dropdown ??
    c.list ??
    c.dateTimePicker ??
    c.textField ??
    c.slider ??
    c.textArea ??
    c.crossSheet ??
    c.relativeDateTime
  )?.filterControlId;
}
/**
 * A parameter control that the loop over the sheets has met: its sheet, the parameter it reads, whether its sheet declares it itself, and,
 * for one that it does, whether it repeats a control that the family builder adds, and the id of that control.
 */
interface SeenControl {
  readonly sheet: string;
  readonly param?: string;
  /** One of `sheet.parameterControls`, under an id its author chose, and not one that the family builder adds under a generated id. */
  readonly declared: boolean;
  /**
   * A declared control that reads a parameter whose control the family builder already adds on its sheet (`filters.sheetParameterControls`
   * for that sheet holds a control that reads it), so that the sheet holds two controls for one parameter. It is read from the list of the
   * control's own sheet when the loop meets the control, so it is known for the sheet of the control met first as for the second's.
   */
  readonly duplicate: boolean;
  /**
   * For a duplicate, the id of the control that the family builder adds on its sheet for the parameter that the duplicate reads: the
   * control that makes it a duplicate. It comes from the same list as `duplicate`, found once when the loop meets the control, so it is
   * known for either control of a pair, and it is undefined where `duplicate` is false. A text that drops the duplicate names it for the
   * control layout of that sheet, since the family builder never adds a control of its own to a layout that an author wrote.
   */
  readonly duplicateOf?: string;
}
/**
 * An id that a control the family builder adds on a sheet that the text gives another key holds, and that a control the sheet declares
 * holds too: a parameter control (`param` is the parameter it reads) or a filter control (`filter`), whether a control on another sheet
 * holds it too (`elsewhere`), and the declared controls that hold it, each classed as `SeenControl.duplicate` classes a declared control.
 * The text gives another key to the sheet of the second control and to each later sheet that holds a control of the family builder under
 * the id, and `keptOn` builds the KeptIds of either.
 */
interface KeptId {
  readonly id: string;
  readonly param?: string;
  readonly filter: boolean;
  readonly elsewhere: boolean;
  readonly holders: SeenControl[];
}
/**
 * A parameter control of a sheet, classed: its sheet, the parameter it reads, whether the sheet declares it itself and, for one that does,
 * whether it repeats a control that the family builder adds there (`added` is the family builder's list for that sheet, which the loop
 * walks ahead of the declared controls) and the id of that control. The loop classes the control that it refuses with it, and so the other
 * controls of the sheet that a text says keep an id.
 */
function seenControl(
  sheet: string,
  control: ParameterControlStruct,
  declared: boolean,
  added: ParameterControlStruct[],
): SeenControl {
  const { param } = controlIdOf(control);
  const repeated =
    declared && param !== undefined ? added.find((c) => controlIdOf(c).param === param) : undefined;
  return {
    sheet,
    param,
    declared,
    duplicate: repeated !== undefined,
    duplicateOf: repeated && controlIdOf(repeated).id,
  };
}
/**
 * What the refusal of two parameters whose generated control ids are one says to change: rename one of them, and, since a generated id
 * carries the parameter's name, the id of each control that the family builder adds for it moves on every sheet that holds one. First the
 * text deals with each control that a sheet declares itself under the id that the renamed parameter's control had there, one control at a
 * time, by what it reads and by what holds its id once the rename is made. A control that reads a parameter for which the family builder
 * adds a control on its sheet is dropped, since the sheet would hold two controls for that parameter. A control whose id another control
 * holds, on its sheet or on another, is given an id of its own, since the service rejects a repeated ParameterControlId. Any other
 * control keeps the old id. Then, on each sheet whose control layout names the old id, it names there the new id of the renamed
 * parameter's control, the id of the family builder's control for the parameter of each control that was dropped, and the id of each
 * control that was given an id of its own, so that each of them is placed once, and the old id goes out of the layout unless a control on
 * the sheet still holds it. The step names its sheets outright. On most dashboards no sheet declares a control under the old id, so the
 * sentence before it acts on nothing, and a step that said "that sheet" would have no sheet to refer to. The new id in place of an old id
 * that a control still holds builds too and leaves that control unplaced (CFQ-LAYOUT-005 reports that as a warning at synth), and an old
 * id that no control holds, left in a layout, is refused for a layout that names no control, so the text asks for neither. It conditions
 * the step on whether a control on the sheet holds the old id after the rename, not on which parameters' controls the sheet holds, since
 * that does not say whether another control keeps the old id on it. Two parameters that name no `sheets` get a control on every sheet but
 * the overview, and the id that the refusal names can be the first's on one sheet and the second's on another, so a sheet that holds both
 * can hold none under the old id after the rename, and a control that a sheet declares under the id that one parameter generates there
 * can repeat the id that the other parameter's control holds on another sheet. A sheet that holds only the renamed parameter's control
 * can declare a control of its own under the id that parameter generates there: the loop has not reached that repeat when it refuses the
 * pair, and the rename ends it, so a declared control that reads no parameter with a control there, and whose id no other control holds
 * after the rename, keeps the old id and its layout goes on naming it. A sheet whose layout does not name the old id, or that has none,
 * gets nothing from the layout step. One text serves every shape, so its words are conditions on what the reader has, and it reads no
 * declaration and no layout. A rename keeps every filter, picker, action and field that reads the parameter only when it is made in each
 * member that names the parameter, so the text lists the ones that an author writes: the declaration (ParameterSpec.name), `param()` of a
 * dashboard or a dataset, the name that `new Param()` takes (expr/nodes.ts), FilterSpec.parameter, rangeMinParameter and
 * rangeMaxParameter (dataset-definition.ts), the `sourceParameter` of a control (visuals/controls.ts) and the `sourceParameterName` of a
 * control struct, the `destinationParameterName` and `sourceParameterName` of an action's set-parameters operation, and the `${name}`,
 * `$name` and `<<$name>>` reads of an expression or a text. The new name must also be one that CFQ-PARAMS-002
 * (rules/params/CFQ-PARAMS-002.ts) accepts of a declaration, `^[a-zA-Z0-9]+$`. That rule runs when an app synthesizes, which this build
 * does not, so a declaration whose name holds another character builds here and is refused there. With letters and digits only a
 * generated id begins with the name in lower case, so the new name's lower case must differ from the other parameter's, or the two give
 * one id again. READ_KINDS (rules/params/read-kinds.ts) is the registry of the members of a built definition and of the reads that the
 * validator's scans know; the family builder writes the rest of those from a filter spec. Kept out of the throw: the member names in it
 * would class the block as a refusal of a range-end pair, in the test that scans the source for those.
 */
const RENAME_ADVICE =
  "a generated id is the parameter name, in lower case with '_' turned into '-', then '-', then the sheet key, without a leading 'sheet_' and with '_' turned into '-', then '-param-control', so these two give one id. Rename one of the two parameters to a name that gives another id, in its declaration and in each member that names it: the 'parameter', 'rangeMinParameter' and 'rangeMaxParameter' of a filter, the name that param() or new Param() takes, the 'sourceParameter' of a control, the 'sourceParameterName' of a control or an action, the 'destinationParameterName' of an action, and each ${name}, $name or <<$name>> that an expression or a text reads. The new name must be letters and digits only, as CFQ-PARAMS-002 requires of a declared parameter name, and its lower case must differ from the other parameter's, or the two give one id again. A generated control id carries the parameter name, so each control that the family builder adds for the renamed parameter takes a new id, and the id that it had on a sheet is its old id there. First deal with each control that a sheet declares itself under that old id: drop it if it reads a parameter for which the family builder adds a control on that sheet, since the sheet would hold two controls for that parameter; otherwise give it an id of its own if another control holds the old id once the rename is made, on that sheet or on another, since the service rejects a repeated ParameterControlId; otherwise let it keep the old id. Then, on each sheet whose control layout names the old id, name there the new id of the renamed parameter's control, and name there, unless the layout names it already, the id of the family builder's control for the parameter of each control that you dropped and the id of each control that you gave an id of its own, and take the old id out of that layout unless a control on that sheet still holds it.";
/**
 * What the refusal of one parameter whose control the family builder adds on two sheets with one key-made id says to change: another key
 * for one of the sheets, made in the sheet's declaration and in each member of the family that names a sheet by its key (FilterSpec.sheets
 * and FilterSpec.controlSheets in dataset-definition.ts, ParameterSpec.sheets in param-builder.ts, and the `sheetKey` that QsSheetProps and
 * SheetBuilderProps carry), since one that keeps the old key names a sheet that is no longer there and the filter, picker or control that
 * it scopes is dropped without a word; the sentence that the new key must give an id that no other sheet's key gives, since a key that
 * gives the id of another sheet's key is refused again, as are two new keys that give one id; and the control layout, which names the
 * ids of the controls the family builder adds on the sheet.
 * The text names `outright`, the second sheet, when that sheet declares a control under an id that the key moves. A control that keeps
 * the id is left beside the family builder's own by the first sheet's key, which no text offers a fix for. A control that is dropped or
 * given an id of its own builds under either key, but the one step for that sheet's layout is the step of the sentence that gives it the
 * key, and that step takes the id out of the layout, so a later sentence that says "as well" for the id would read a layout that no
 * longer names it. `exception` keeps the id of a control that the sheet declares and keeps, so that "instead" and "as well" are never
 * said for one id on one sheet, and it ends the sentence that says "instead", so that it reads as an exception to that sentence and to
 * nothing else. `fold` is what the step also names, the new ids of those controls (`foldClause`), as a sentence of its own after the
 * exception: a clause that came before the exception would read as a list that the exception qualifies.
 */
function sheetKeyAdvice(outright: string | undefined, exception: boolean, fold: string): string {
  const sheet = outright === undefined ? 'one of the two sheets' : `sheet '${outright}'`;
  const keeps = exception ? ', except an id that a control the sheet declares keeps' : '';
  const also = fold === '' ? '' : ` Also name there ${fold}.`;
  return `Give ${sheet} a key that gives another id, in the 'name' of its sheet() call and in each member that names it by its key: the 'sheets' and 'controlSheets' of a filter, the 'sheets' of a parameter, and the 'sheetKey' of a sheet's props. The new key must give an id that no other sheet's key gives. Where that sheet's control layout names the ids of the controls the family builder adds on it, name their new ids there instead${keeps}.${also}`;
}
/**
 * What the one step for the layout of a sheet that gets another key also names (`sheetKeyAdvice`): the new id of each control that the
 * sheet declares under one of the ids that the key moves and that is given an id of its own (a parameter-control element where the id is
 * a filter control's, `typed`), and the control of the family builder for the parameter of each control that it declares under one of
 * those ids and that is dropped, unless the layout names it already. The step takes the old id out of the layout, so the sentences for
 * those controls say nothing of the layout themselves.
 */
function foldClause(own: boolean, dropped: boolean, typed: boolean): string {
  const parts: string[] = [];
  if (own) {
    parts.push(
      `the new id of each control that the sheet declares under one of those ids and that gets an id of its own${typed ? ', as a parameter-control element' : ''}`,
    );
  }
  if (dropped) {
    parts.push(
      'the new id of the control that the family builder adds for the parameter of each control that the sheet declares under one of those ids and that is dropped, if that layout does not already name it',
    );
  }
  return parts.join(' and ');
}
/** How a refusal of a repeated parameter control id names the sheet of its second control: the same sheet as the first's, or its key. */
function onSheet(first: string, second: string): string {
  return first === second ? 'the same sheet' : `sheet '${second}'`;
}
/** Why a control that does not repeat the family builder's own takes an id of its own: a control on another sheet holds its id too. */
const OTHER_SHEET = 'a control on another sheet holds that id too';
/** A control that a sheet declares, named for a text by its sheet, the parameter it reads and the id it holds, after "the" or "The". */
function declaredUnder(c: SeenControl, id: string): string {
  return `control that sheet '${c.sheet}' declares under '${id}' for parameter '${c.param}'`;
}
/** Why it takes one where the control that keeps the id is on its own sheet. */
const SAME_SHEET = 'another control on that sheet keeps that id';
/**
 * What a step in a control layout names for the controls that a text drops and the controls that it gives ids of their own: the control
 * that the family builder adds for each dropped control's parameter (`SeenControl.duplicateOf`), each once, then the new ids. One
 * builder control stands alone, and several follow "each of". A step that keeps the id (`skip`) names no control for a dropped control
 * that repeats the one that holds it, since that control stays in the layout.
 */
function layoutNames(dropped: SeenControl[], renamed: number, skip?: string): string {
  const named = dropped.filter((c) => c.duplicateOf !== skip);
  const ids = [...new Set(named.map((c) => `'${c.duplicateOf}'`))];
  const builder = `${ids.length > 1 ? 'each of ' : ''}${ids.join(' and ')}`;
  const fresh = `the new id${renamed > 1 ? 's' : ''}`;
  if (renamed === 0) {
    return builder;
  }
  return ids.length === 0 ? fresh : `${builder}${ids.length > 1 ? ',' : ''} and ${fresh}`;
}
/**
 * The control that keeps the refused id, of all the controls that hold it in the order that the loop meets them: the first one that the
 * family builder adds, since only another key for its sheet moves its id, else the first declared one that repeats no control that the
 * family builder adds on its sheet. At most one control keeps the id, and a text for a refusal with none keeps none.
 */
function keeperOf(holders: SeenControl[]): SeenControl | undefined {
  return holders.find((c) => !c.declared) ?? holders.find((c) => !c.duplicate);
}
/**
 * Whether the text gives a control an id of its own: a declared control that repeats no control of the family builder and is not the one
 * that keeps the id. A duplicate is dropped, and the keeper keeps the id.
 */
function givesOwnId(c: SeenControl, keeper: SeenControl | undefined): boolean {
  return c.declared && !c.duplicate && c !== keeper;
}
/**
 * A sentence for each control of `group`, which holds the id on one sheet, that is dropped, and one for each declared control that is
 * no duplicate and does not keep the id: it takes an id of its own, because another control on its sheet keeps the id or one on another
 * sheet holds it.
 */
function holderSentences(
  id: string,
  group: SeenControl[],
  keeper: SeenControl | undefined,
): string {
  let sentences = '';
  for (const c of group.filter((g) => g.duplicate)) {
    sentences += ` Drop the ${declaredUnder(c, id)} too, since the family builder already adds a control for parameter '${c.param}' on that sheet.`;
  }
  for (const c of group.filter((g) => givesOwnId(g, keeper))) {
    const why = keeper !== undefined && keeper.sheet === c.sheet ? SAME_SHEET : OTHER_SHEET;
    sentences += ` Give the ${declaredUnder(c, id)} an id of its own, since ${why}.`;
  }
  return sentences;
}
/**
 * The one step for the control layout of `sheet`, after the changes that the text made on it (`dropped` and `renamed`, the controls that
 * it drops and that it gives ids of their own; `where` names the layout). Where a control on the sheet still holds the id (`keeper`),
 * the id stays and the other names come as well, and the sentence for a declared keeper carries the step; where none does, the id is
 * taken out and they come instead. A step is worded as a condition on the layout, and read in the order that the text is written, so a
 * text never says "instead" and "as well" for one id on one sheet.
 */
function layoutStep(
  id: string,
  sheet: string,
  where: string,
  keeper: SeenControl | undefined,
  dropped: SeenControl[],
  renamed: SeenControl[],
): string {
  if (keeper === undefined || keeper.sheet !== sheet) {
    const names = layoutNames(dropped, renamed.length);
    return names === ''
      ? ''
      : ` Where ${where} names '${id}', take it out, and name ${names} there instead if that layout does not already name it.`;
  }
  const names = layoutNames(dropped, renamed.length, id);
  if (names === '') {
    return '';
  }
  const asWell = `name ${names} there as well if that layout does not already name it.`;
  return keeper.declared
    ? ` The ${declaredUnder(keeper, id)} keeps the id, so where ${where} names '${id}', ${asWell}`
    : ` Where ${where} names '${id}', ${asWell}`;
}
/**
 * The end of a text for the controls that hold the id on the sheets after the second control's: for each such sheet, what the text does
 * with its controls, and the step for its layout. Where the family builder adds a second control under the id on a sheet (its key gives
 * the id as the first sheet's does), only another key for that sheet moves it, so the text says so and gives that sheet its key as it
 * gives the second control's sheet one (`keyAdvice`). Another key moves the id of every control that the family builder adds on the
 * sheet, so the sentences are those for the controls that the sheet declares under any of those ids (`keptOn` lists them for a sheet),
 * and not only for the ones under the refused id.
 */
function restTail(
  id: string,
  rest: SeenControl[],
  keeper: SeenControl | undefined,
  keptOn: (sheet: string) => KeptId[],
): string {
  let text = '';
  for (const sheet of [...new Set(rest.map((c) => c.sheet))]) {
    const group = rest.filter((c) => c.sheet === sheet);
    const dropped = group.filter((c) => c.duplicate);
    const renamed = group.filter((c) => givesOwnId(c, keeper));
    const added = group.find((c) => !c.declared && c !== keeper);
    if (added !== undefined) {
      text += ` The control that the family builder adds for parameter '${added.param}' on sheet '${sheet}' holds that id too, since the keys of the sheets give one id. ${keyAdvice(sheet, keptOn(sheet))}`;
    } else if (dropped.length > 0 || renamed.length > 0) {
      const where = `the control layout of sheet '${sheet}'`;
      text += `${holderSentences(id, group, keeper)}${layoutStep(id, sheet, where, keeper, dropped, renamed)}`;
    }
  }
  return text;
}
/**
 * The sentences of the text for a sheet that gets another key, about the controls that the sheet declares under the id of a control that
 * the family builder adds there (another key for the sheet moves that control's id and not the declared one's), and what the one step
 * for that sheet's layout folds in (`fold`). A duplicate is dropped; where no declared control keeps the id, the step
 * that gives the sheet the key takes the id out of the layout, so it names the control of the family builder for the dropped control's
 * parameter, and where one keeps it the sentence says to name that control as well. A control that is not a duplicate takes an id of its
 * own where a control on another sheet holds the id, and the step names the new id; where none does, the first keeps it, with the layout
 * keeping it and naming the new id of the control of the family builder as well, and each later one takes an id of its own beside it.
 * Where the control that holds the id is a filter control, the new id is named as a filter-control element and the kept one as a
 * parameter-control element.
 */
function afterKey(keptIds: KeptId[]): { sentences: string; fold: string } {
  let sentences = '';
  let foldsOwn = false;
  let foldsDropped = false;
  let typed = false;
  for (const k of keptIds) {
    const excepted = keptByDeclared(k);
    let kept = false;
    let ownHere = false;
    let droppedHere = false;
    for (const h of k.holders) {
      const held = declaredUnder(h, k.id);
      if (!h.duplicate && !k.elsewhere && kept) {
        sentences += ` Give the ${held} an id of its own, since ${SAME_SHEET}, and where that sheet's control layout names '${k.id}', name the new id there as well${k.filter ? ', as a parameter-control element' : ''}.`;
        continue;
      }
      kept = kept || (!h.duplicate && !k.elsewhere);
      if (h.duplicate) {
        const step =
          h.duplicateOf !== k.id && excepted
            ? `, and where that sheet's control layout names '${k.id}', name the control that the family builder adds for parameter '${h.param}' there as well if that layout does not already name it`
            : '';
        droppedHere = droppedHere || (h.duplicateOf !== k.id && !excepted);
        sentences += ` Drop the ${held}, since the family builder already adds a control for parameter '${h.param}' on that sheet${step}.`;
      } else if (k.elsewhere) {
        ownHere = true;
        sentences += ` Give the ${held} an id of its own, since ${OTHER_SHEET}.`;
      } else if (k.filter) {
        sentences += ` The ${held} keeps that id, so where that sheet's control layout names '${k.id}', keep it there as a parameter-control element, and name the new id of the filter control that the family builder adds under '${k.id}' there as well, as a filter-control element.`;
      } else {
        sentences += ` The ${held} keeps that id, so where that sheet's control layout names '${k.id}', name the new id of the control that the family builder adds for parameter '${k.param}' there as well.`;
      }
    }
    const keptByFilter = k.filter && k.elsewhere && k.holders.some((h) => !h.duplicate);
    foldsOwn = foldsOwn || ownHere;
    foldsDropped = foldsDropped || droppedHere;
    typed = typed || ((ownHere || droppedHere) && keptByFilter);
  }
  return { sentences, fold: foldClause(foldsOwn, foldsDropped, typed) };
}
/**
 * Whether a control that the sheet declares keeps the id of a control that the family builder adds on it: no control on another sheet
 * holds the id, and a declared control that holds it is no duplicate. Another key for the sheet leaves that control under the id.
 */
function keptByDeclared(k: KeptId): boolean {
  return !k.elsewhere && k.holders.some((h) => !h.duplicate);
}
/**
 * The sentence that gives a sheet another key and the sentences for the controls that the sheet declares under the ids that the key
 * moves (`afterKey`), for the sheet of the second control and for each later sheet whose control of the family builder holds the id: the
 * exception for an id that a declared control keeps ends the sentence that says "instead", and what the key also names follows as a
 * sentence of its own. `outright` is the sheet that the sentence names, or undefined where the text leaves the choice of sheet open.
 */
function keyAdvice(outright: string | undefined, keptIds: KeptId[]): string {
  const { sentences, fold } = afterKey(keptIds);
  return `${sheetKeyAdvice(outright, keptIds.some(keptByDeclared), fold)}${sentences}`;
}
/**
 * What the refusal of a parameter control id that two controls hold says to change, rendered from one plan for every holder of the id:
 * the two controls (`prior` and `again`, since the loop refuses at the second), the controls that the sheet of the second one declares
 * after it (`later`), and the controls on the sheets after that sheet (`rest`, the family builder's and the declared ones). A control is
 * one that the family builder adds, whose id ParamBuilder.controlId generates and nothing sets, or one that its sheet declares itself,
 * whose id its author chose, and a declared control that reads a parameter whose control the family builder adds on its sheet repeats
 * that control: a declared control left beside the builder's own for one parameter is the state that CHANGELOG.md calls the problem.
 * Each holder has one fate. A duplicate is dropped, named by its sheet, the parameter it reads and the id, with the control of the family
 * builder for its parameter named in the layout as well. One control keeps the id (`keeperOf`): the first that the family builder adds,
 * since only another key for its sheet moves its id, else the first declared one that is no duplicate. Every other declared control is
 * given an id of its own, and the text says why: another control on its sheet keeps the id, or a control on another sheet holds it. So
 * two duplicates are both dropped, a duplicate beside one that is not is dropped alone, and "one of the two" is for two declared controls
 * that are neither, where no control that the family builder adds on a later sheet holds the id. Two controls that the family builder
 * adds are one parameter on two sheets whose keys give one id: another key for a sheet. A control layout names a control by its id, and
 * the family builder never adds a control of its own to a layout that an author wrote, so a text also says what the layout needs. A
 * sheet has one step in its layout (`layoutStep`): where a control on the sheet still holds the id, the id stays and the other names
 * come as well; where none does, the id is taken out and they come instead. A text reads no layout, so each step is worded as a
 * condition on the layout that the reader has, and the reader applies the steps in the order written. No text says "instead" and "as
 * well" for one id on one sheet: the sentence that gives a sheet another key moves the id of every control that the family builder adds
 * on it, its filter controls too, so it carries the one step for that sheet's layout: the exception for an id that a declared control
 * keeps ends the sentence that says "instead" (`sheetKeyAdvice`), and a sentence of its own after it names the new ids of the controls
 * that the sheet declares under those ids (`foldClause`). The text names the second sheet as the one that gets the key where that sheet
 * declares a control under such an id, since the one step is then the step of that sheet. Each sentence that gives a sheet a key also
 * says that the new key gives an id that no other sheet's key gives. A control layout types each element by the control it places, so
 * the sentence for a kept id of a filter control says that the new id of the filter control is a filter-control element and that the
 * element of the kept id is a parameter-control element. Where a holder on a later sheet is a second control that the family builder
 * adds under the id, its sheet gets another key too, worded as the second control's sheet's is (`restTail`). When the first control is
 * on another sheet, that sheet holds one control of the id, since the loop lists the controls that the family builder adds before the
 * ones a sheet declares and refuses at the second holder, so the steps for its layout are the same either way, and none of its declared
 * controls holds the id of a control that the family builder adds there, or the loop would have refused it there. Each change that a
 * text names builds as it is worded. `keptOn` lists the controls that a sheet declares under the ids of the controls that the family
 * builder adds on it.
 */
function repeatedControlAdvice(
  id: string,
  prior: SeenControl,
  again: SeenControl,
  later: SeenControl[],
  rest: SeenControl[],
  keptOn: (sheet: string) => KeptId[],
): string {
  const keeper = keeperOf([prior, again, ...later, ...rest]);
  if (!prior.declared && !again.declared) {
    // Both controls are ones the family builder adds, so they read one parameter, on two sheets: addParam (filter-builder.ts) keeps one
    // control per parameter and sheet, and two parameters whose generated ids are one are refused by the first repeated-id throw in
    // buildDashboard, ahead of the throw that this text belongs to.
    // A control that the second sheet declares under the id of a control that the family builder adds there, the refusal's or another's,
    // keeps that id when the sheet gets the other key, which moves the ids of the family builder's controls and not the declared one's,
    // and its layout may place it under that id: for that sheet the id stays in the layout and the new id is named beside it. The
    // control of the family builder may be a filter control, whose id carries the sheet key too (filter-builder.ts). A control that is
    // dropped, or given an id of its own, under such an id leaves the id in no layout once the key has taken it out, so the one step for
    // the layout of that sheet names the controls that replace it, and the text names the second sheet for that step.
    const keptIds = keptOn(again.sheet);
    const keeps = keptIds.some(keptByDeclared);
    const owns = keptIds.some((k) => k.elsewhere && k.holders.some((h) => !h.duplicate));
    const drops = keptIds.some(
      (k) => !keptByDeclared(k) && k.holders.some((h) => h.duplicate && h.duplicateOf !== k.id),
    );
    const outright = keeps || owns || drops ? again.sheet : undefined;
    return `Both are controls the family builder adds for parameter '${again.param}', and a generated id drops a leading 'sheet_' from the sheet key and turns '_' into '-', so the two keys give one id. ${keyAdvice(outright, keptIds)}${restTail(id, rest, keeper, keptOn)}`;
  }
  // The keeper is a control that the family builder adds on a later sheet: only another key for that sheet moves its id, so no declared
  // control that holds the id keeps it, and each takes an id of its own or is dropped.
  const keeperLater = keeper !== undefined && !keeper.declared && rest.includes(keeper);
  const text = declaredAdvice(id, prior, again, later, keeper, keeperLater);
  return text + restTail(id, rest, keeper, keptOn);
}
/**
 * The text for a refusal in which one of the two controls is declared, or both: what the text does with the two, and with each later
 * control of the second one's sheet (`later`), which the keeper does not change in the text of the first branch that applies. The
 * sentences for the controls on later sheets follow (`restTail`).
 */
function declaredAdvice(
  id: string,
  prior: SeenControl,
  again: SeenControl,
  later: SeenControl[],
  keeper: SeenControl | undefined,
  keeperLater: boolean,
): string {
  const laterDropped = later.filter((c) => c.duplicate);
  const laterOwn = later.filter((c) => givesOwnId(c, keeper));
  const laterHolders = holderSentences(id, later, keeper);
  const step = (where: string, dropped: SeenControl[], renamed: SeenControl[]): string =>
    layoutStep(id, again.sheet, where, keeper, dropped, renamed);
  const thatSheet = "that sheet's control layout";
  if (prior.declared && again.declared) {
    const duplicates = [prior, again].filter((c) => c.duplicate);
    if (prior.sheet === again.sheet) {
      const where = "the sheet's control layout";
      if (duplicates.length === 2) {
        const both =
          'Both are controls the sheet declares itself, and the family builder already adds a control for the parameter that each reads on that sheet.';
        if (later.length === 0) {
          // two duplicates that read one parameter share the id of its control, which the text names once
          return `${both} Drop both, and where the sheet's control layout names '${id}', take it out, and name ${layoutNames(duplicates, 0)} there instead if that layout does not already name it.`;
        }
        return `${both} Drop both.${laterHolders}${step(where, [...duplicates, ...laterDropped], laterOwn)}`;
      }
      if (duplicates.length === 1) {
        const dropped = duplicates[0];
        const kept = dropped === prior ? again : prior;
        const head = `Both are controls the sheet declares itself, and the family builder already adds a control for parameter '${dropped.param}' on that sheet.`;
        if (keeperLater) {
          return `${head} Drop the ${declaredUnder(dropped, id)}. Give the ${declaredUnder(kept, id)} an id of its own, since ${OTHER_SHEET}.${laterHolders}${step(where, [dropped, ...laterDropped], [kept, ...laterOwn])}`;
        }
        if (later.length > 0) {
          return `${head} Drop the ${declaredUnder(dropped, id)}.${laterHolders}${step(where, [dropped, ...laterDropped], laterOwn)}`;
        }
        return `${head} Drop the one that reads '${dropped.param}'; the other keeps the id, and where the sheet's control layout names '${id}' and not '${dropped.duplicateOf}', name '${dropped.duplicateOf}' there as well.`;
      }
      const head = 'Both are controls the sheet declares itself.';
      if (keeperLater) {
        return `${head} Give each of the two an id of its own, since ${OTHER_SHEET}.${laterHolders}${step(where, laterDropped, [prior, again, ...laterOwn])}`;
      }
      if (later.length > 0) {
        return `${head} Give the ${declaredUnder(again, id)} an id of its own.${laterHolders}${step(where, laterDropped, [again, ...laterOwn])}`;
      }
      return `${head} Give one of the two an id of its own, and where the sheet's control layout names '${id}', name the new id there as well.`;
    }
    if (duplicates.length === 2) {
      const head =
        'Both are controls a sheet declares itself, and for each the family builder already adds a control for the parameter that it reads on its sheet.';
      if (later.length === 0) {
        return `${head} Drop both, and where the control layout of either sheet names '${id}', take it out, and name '${prior.duplicateOf}' there instead on sheet '${prior.sheet}', and '${again.duplicateOf}' on sheet '${again.sheet}', if that layout does not already name it.`;
      }
      return `${head} Drop both, and where the control layout of sheet '${prior.sheet}' names '${id}', take it out, and name '${prior.duplicateOf}' there instead if that layout does not already name it.${laterHolders}${step(thatSheet, [again, ...laterDropped], laterOwn)}`;
    }
    if (duplicates.length === 1) {
      const dropped = duplicates[0];
      const kept = dropped === prior ? again : prior;
      const head = `Both are controls a sheet declares itself, and the one on sheet '${dropped.sheet}' reads parameter '${dropped.param}', for which the family builder already adds a control on that sheet.`;
      if (dropped === again) {
        if (keeperLater) {
          const own = `the control layout of sheet '${again.sheet}'`;
          return `${head} Drop the ${declaredUnder(again, id)}. Give the ${declaredUnder(prior, id)} an id of its own, since ${OTHER_SHEET}, and where its control layout names '${id}', take it out, and name the new id there instead if that layout does not already name it.${laterHolders}${step(own, [again, ...laterDropped], laterOwn)}`;
        }
        if (later.length > 0) {
          return `${head} Drop the ${declaredUnder(dropped, id)}.${laterHolders}${step(thatSheet, [again, ...laterDropped], laterOwn)} The control on sheet '${kept.sheet}' keeps the id.`;
        }
        return `${head} Drop the control that sheet '${dropped.sheet}' declares under '${id}', and where its control layout names '${id}', take it out, and name '${dropped.duplicateOf}' there instead if that layout does not already name it. The control on sheet '${kept.sheet}' keeps the id.`;
      }
      const first = `${head} Drop the control that sheet '${dropped.sheet}' declares under '${id}', and where its control layout names '${id}', take it out, and name '${dropped.duplicateOf}' there instead if that layout does not already name it.`;
      if (keeperLater) {
        return `${first} Give the ${declaredUnder(again, id)} an id of its own, since ${OTHER_SHEET}.${laterHolders}${step(thatSheet, laterDropped, [again, ...laterOwn])}`;
      }
      if (later.length > 0) {
        return `${first}${laterHolders}${step(thatSheet, laterDropped, laterOwn)}`;
      }
      return `${first} The control on sheet '${kept.sheet}' keeps the id.`;
    }
    const head = 'Both are controls a sheet declares itself.';
    if (keeperLater) {
      const own = `the control layout of sheet '${again.sheet}'`;
      return `${head} Give each of the two an id of its own, since ${OTHER_SHEET}, and where the control layout of sheet '${prior.sheet}' names '${id}', take it out, and name the new id there instead if that layout does not already name it.${laterHolders}${step(own, laterDropped, [again, ...laterOwn])}`;
    }
    if (later.length > 0) {
      return `${head} Give the ${declaredUnder(again, id)} an id of its own.${laterHolders}${step(thatSheet, laterDropped, [again, ...laterOwn])} The control on sheet '${prior.sheet}' keeps the id.`;
    }
    return `${head} Give the control on one of the two sheets an id of its own, and name that id where its sheet's control layout names '${id}'.`;
  }
  const [added, declared] = prior.declared ? [again, prior] : [prior, again];
  if (added.sheet === declared.sheet) {
    const where = "the sheet's control layout";
    if (declared.duplicate) {
      const head = `One is the control the family builder adds for parameter '${added.param}', and the other is one the sheet declares itself for parameter '${declared.param}', for which the family builder already adds a control on that sheet.`;
      if (later.length > 0) {
        return `${head} Drop the ${declaredUnder(declared, id)}.${laterHolders}${step(where, [declared, ...laterDropped], laterOwn)}`;
      }
      // Where the dropped control reads the parameter of the control that holds the id, the layout that names the id places that control
      // already. For another parameter, the layout may name the id and not the control of the family builder for that parameter.
      const layoutClause =
        declared.duplicateOf === id
          ? ''
          : `, and where the sheet's control layout names '${id}' and not '${declared.duplicateOf}', name '${declared.duplicateOf}' there as well`;
      return `${head} Drop the control that the sheet declares under '${id}'${layoutClause}.`;
    }
    const head = `One is the control the family builder adds for parameter '${added.param}', and the other is one the sheet declares itself.`;
    if (later.length > 0) {
      return `${head} Give the ${declaredUnder(declared, id)} an id of its own.${laterHolders}${step(where, laterDropped, [declared, ...laterOwn])}`;
    }
    return `${head} Give the control that the sheet declares itself an id of its own, and where the sheet's control layout names '${id}', name the new id there as well.`;
  }
  const which = `The control on sheet '${added.sheet}' is the one the family builder adds for parameter '${added.param}', and the one on sheet '${declared.sheet}' is one that sheet declares itself`;
  if (declared.duplicate) {
    // The step is on the declaring sheet's layout. It is the second control's sheet when the second control is the declared one, and a
    // later control of that sheet can hold the id too; when the declared control is the first, its sheet holds one control of the id.
    const repeats = `${which} for parameter '${declared.param}', for which the family builder already adds a control on that sheet.`;
    if (declared === again && later.length > 0) {
      return `${repeats} Drop the ${declaredUnder(declared, id)}.${laterHolders}${step(thatSheet, [declared, ...laterDropped], laterOwn)}`;
    }
    const dropText = `${repeats} Drop the control that sheet '${declared.sheet}' declares under '${id}', and where its control layout names '${id}', take it out, and name '${declared.duplicateOf}' there instead if that layout does not already name it.`;
    return declared === prior && later.length > 0
      ? `${dropText}${laterHolders}${step(thatSheet, laterDropped, laterOwn)}`
      : dropText;
  }
  if (declared === again && later.length > 0) {
    return `${which}. Give the ${declaredUnder(declared, id)} an id of its own.${laterHolders}${step(thatSheet, laterDropped, [declared, ...laterOwn])}`;
  }
  const ownText = `${which}. Give the control that sheet '${declared.sheet}' declares itself an id of its own, and name that id where its sheet's control layout names '${id}'.`;
  return declared === prior && later.length > 0
    ? `${ownText}${laterHolders}${step(thatSheet, laterDropped, laterOwn)}`
    : ownText;
}
// The members of a built definition that hold an expression, and those that name a parameter, spelled as the generated model spells
// them: the registry of read kinds, which the validator's scans share, with its CloudFormation spelling made camelCase.
const camelCase = (member: string): string => member.charAt(0).toLowerCase() + member.slice(1);
const READ_EXPRESSION_KEYS = new Set<string>(READ_KINDS.expressionKeys.map(camelCase));
const READ_BINDING_KEYS = new Set<string>(READ_KINDS.parameterKeys.map(camelCase));
/**
 * Adds to `into` each parameter that a built structure reads, with `reader` as who reads it: a `${name}` or `$name` in an expression,
 * a `<<$name>>` in a text, and the value of a member that names a parameter. A `${name}` in a text is a provisional read, since whether
 * the service reads one is not confirmed: every other read is added to `firm` too, with the readers that read the name for certain, and
 * that one is not. Every read under a disabled action or filter group (a node whose status is DISABLED) is provisional as well, whatever
 * its kind: what it names is one that the dashboard must declare, but a disabled action never runs and a disabled filter group filters
 * nothing, so nothing is certain to read it, and `collectSetTargets` counts a disabled action as setting nothing.
 */
function collectReads(
  node: unknown,
  reader: string,
  into: Map<string, string[]>,
  firm: Map<string, string[]>,
): void {
  const add = (name: string, provisional = false): void => {
    const readers = into.get(name) ?? [];
    if (!readers.includes(reader)) {
      readers.push(reader);
    }
    into.set(name, readers);
    if (!provisional) {
      const certain = firm.get(name) ?? [];
      if (!certain.includes(reader)) {
        certain.push(reader);
      }
      firm.set(name, certain);
    }
  };
  const walk = (v: unknown, key?: string, disabled = false): void => {
    if (typeof v === 'string') {
      if (key !== undefined && READ_EXPRESSION_KEYS.has(key)) {
        ExpressionTokens.parameterReferences(v).forEach((name) => add(name, disabled));
        return;
      }
      for (const read of READ_KINDS.textReaders) {
        read(v).forEach((name) => add(name, disabled || read === textParameterReferences));
      }
      if (key !== undefined && READ_BINDING_KEYS.has(key)) {
        add(v, disabled);
      }
      return;
    }
    if (Array.isArray(v)) {
      v.forEach((x) => walk(x, key, disabled));
      return;
    }
    if (v !== null && typeof v === 'object') {
      const off = disabled || (v as { status?: unknown }).status === WidgetStatus.DISABLED;
      for (const [k, x] of Object.entries(v)) {
        walk(x, k, off);
      }
    }
  };
  walk(node);
}
/**
 * How a refusal says who reads a parameter: the readers that read it for certain "read it", then the readers that may (a `${name}` in a
 * text, or any read under a disabled action or filter group) "may read it". `readers` is every reader of the name and `certain` those
 * that read it for certain, as `collectReads` lists them; a reader is named once, and the names are listed with `listNames`.
 */
function readingOf(readers: string[], certain: string[] = []): string {
  const maybe = readers.filter((r) => !certain.includes(r));
  return [
    ...(certain.length > 0
      ? [`${listNames(certain)} ${certain.length === 1 ? 'reads' : 'read'} it`]
      : []),
    ...(maybe.length > 0 ? [`${listNames(maybe)} may read it`] : []),
  ].join(', and ');
}
/**
 * Adds to `into` each parameter that an action in a built structure sets: the destination of a SetParametersOperation of an action
 * that is not disabled.
 */
function collectSetTargets(node: unknown, into: Set<string>): void {
  if (Array.isArray(node)) {
    node.forEach((x) => collectSetTargets(x, into));
  } else if (node !== null && typeof node === 'object') {
    // A disabled action never runs, so what it would set stays unset: nothing under it counts.
    if ((node as { status?: unknown }).status === WidgetStatus.DISABLED) {
      return;
    }
    for (const [k, x] of Object.entries(node)) {
      if (k === 'destinationParameterName' && typeof x === 'string') {
        into.add(x);
      } else {
        collectSetTargets(x, into);
      }
    }
  }
}

/** Registers datasets and dashboards and assembles one DashboardVersionDefinition per dashboard. */
export class DashboardFamilyBuilder {
  private readonly datasets: Record<string, DatasetDefinition> = {};
  private readonly dashboards: Record<string, DashboardDefinitionBuilder> = {};
  public dataset(definition: DatasetDefinition): DashboardFamilyBuilder {
    if (has(this.datasets, definition.name)) {
      throw new Error(`Dataset '${definition.name}' is registered twice`);
    }
    this.datasets[definition.name] = definition;
    return this;
  }
  public dashboard(definition: DashboardDefinitionBuilder): DashboardFamilyBuilder {
    if (has(this.dashboards, definition.name)) {
      throw new Error(`Dashboard '${definition.name}' is registered twice`);
    }
    this.dashboards[definition.name] = definition;
    return this;
  }
  public get datasetNames(): string[] {
    return Object.keys(this.datasets).sort();
  }
  public get dashboardNames(): string[] {
    return Object.keys(this.dashboards).sort();
  }

  private spec(name: string): DashboardSpec {
    const b = this.dashboards[name];
    if (!b) {
      throw new Error(
        `No dashboard named '${name}'. Available: ${JSON.stringify(this.dashboardNames)}`,
      );
    }
    return b.toDefinition();
  }
  /**
   * The datasets a dashboard uses: the ones it listed, else, when it listed none, the one registered dataset. A dashboard that
   * lists none while several are registered is refused, because registering one more dataset would silently change its
   * declarations, filters and parameters.
   */
  private dashboardDatasetNames(spec: DashboardSpec): string[] {
    if (!spec.datasets.length && this.datasetNames.length > 1) {
      throw new Error(
        `Dashboard '${spec.name}' never calls .datasets() and ${this.datasetNames.length} datasets are registered ${JSON.stringify(this.datasetNames)}; list the datasets it uses`,
      );
    }
    return (spec.datasets.length ? spec.datasets : this.datasetNames).slice().sort();
  }
  private datasetSpecs(dashboardName: string, names: string[]): Record<string, DatasetSpec> {
    const out: Record<string, DatasetSpec> = {};
    const ownerOf: Record<string, string> = {};
    for (const n of names) {
      const d = this.datasets[n];
      if (!d) {
        throw new Error(
          `Dashboard '${dashboardName}' names dataset '${n}', which is not registered`,
        );
      }
      out[n] = d.toSpec();
      const id = out[n].identifier;
      if (has(ownerOf, id)) {
        throw new Error(
          `Dashboard '${dashboardName}': datasets '${ownerOf[id]}' and '${n}' share the identifier '${id}'; the dashboard would declare it twice and every visual naming it would be ambiguous, so give one of them an identifier of its own`,
        );
      }
      ownerOf[id] = n;
    }
    return out;
  }
  /** The filter layer's view of the dashboard's datasets. */
  public datasetsView(dashboardName: string): Record<string, DatasetView> {
    return this.datasetSpecs(dashboardName, this.dashboardDatasetNames(this.spec(dashboardName)));
  }
  /** The matched datasets, each with its identifier and whether the value matched its name, its identifier or both. */
  private describeMatches(value: string, matches: string[]): string {
    return matches
      .map((n) => {
        const identifier = this.datasets[n]?.identifier;
        const how =
          value === n && value === identifier
            ? 'name and identifier'
            : value === n
              ? 'name'
              : 'identifier';
        return `'${n}' (identifier '${identifier}', matched by ${how})`;
      })
      .join('; ');
  }
  /** Each dashboard calculated field's dataset: its declared datasetSource (a name or identifier matching exactly one), else the sole dataset; anything else is refused. */
  private resolveCalcFieldDatasets(spec: DashboardSpec, names: string[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (const cf of spec.calculatedFields) {
      out[cf.name] = this.calcFieldDataset(spec, cf, names);
    }
    return out;
  }
  /** One dashboard calculated field's dataset: see resolveCalcFieldDatasets. */
  private calcFieldDataset(spec: DashboardSpec, cf: CalculatedFieldDef, names: string[]): string {
    if (cf.datasetSource) {
      const matches = names.filter(
        (n) => cf.datasetSource === n || cf.datasetSource === this.datasets[n]?.identifier,
      );
      if (!matches.length) {
        throw new Error(
          `Dashboard '${spec.name}': calculated field '${cf.name}' declares datasetSource='${cf.datasetSource}', which matches none of the dashboard's datasets ${JSON.stringify(names)}.`,
        );
      }
      if (matches.length > 1) {
        throw new Error(
          `Dashboard '${spec.name}': calculated field '${cf.name}' declares datasetSource='${cf.datasetSource}', which matches ${matches.length} datasets: ${this.describeMatches(cf.datasetSource, matches)}. A datasetSource matches a dataset's name or its identifier, so no value of it picks one of these; give the datasets names and identifiers that do not overlap.`,
        );
      }
      return matches[0];
    }
    if (names.length === 1) {
      return names[0];
    }
    throw new Error(
      `Dashboard '${spec.name}': calculated field '${cf.name}' has no datasetSource and the dashboard has ${names.length} datasets ${JSON.stringify(names)}. Declare datasetSource on the field.`,
    );
  }
  /**
   * A dashboard field name that two fields put on different datasets is refused, naming both datasets. The map
   * resolveCalcFieldDatasets returns is keyed by field name, so it keeps one dataset per name and the other field would be
   * checked, injected and ordered against the wrong dataset. The same name twice on one dataset is refused later, by
   * checkDashboardFieldNames.
   */
  private checkRepeatedDashboardFields(spec: DashboardSpec, names: string[]): void {
    const datasetsOf: Record<string, string[]> = {};
    for (const cf of spec.calculatedFields) {
      const ds = this.calcFieldDataset(spec, cf, names);
      const seen = has(datasetsOf, cf.name) ? datasetsOf[cf.name] : (datasetsOf[cf.name] = []);
      if (!seen.includes(ds)) {
        seen.push(ds);
      }
    }
    const problems = Object.keys(datasetsOf)
      .filter((field) => datasetsOf[field].length > 1)
      .map(
        (field) =>
          `'${field}' is declared on datasets ${datasetsOf[field].map((d) => `'${d}'`).join(' and ')}`,
      );
    if (problems.length) {
      throw new Error(
        `Dashboard '${spec.name}': ${problems.length} calculated field name(s) are declared on more than one dataset: ${problems.join('; ')}. A dashboard field is emitted under its name, so give each field a name of its own.`,
      );
    }
  }
  /**
   * The dataset handles and the sheets each generator returns, before the overview and the controls. Each build works on
   * clone()s of the registered datasets (deep copies): the dashboard's calculated fields are injected into the copies, so a
   * field of dashboard A is never visible to dashboard B's generators and the registered dataset is never changed.
   * buildDashboard(name) runs this for every build, so both entry points clone: toDashboards() and a by-name
   * buildDashboard('a') then buildDashboard('b') leak nothing between dashboards. Private: its return type is file-internal
   * and nothing outside the class reads it.
   */
  private sheetObjects(dashboardName: string, spec: DashboardSpec, names: string[]): SheetObjects {
    const builder = this.dashboards[dashboardName];
    const calcDs = this.resolveCalcFieldDatasets(spec, names);
    const copies: Record<string, DatasetDefinition> = Object.fromEntries(
      names.map((n) => [n, this.datasets[n].clone()]),
    );
    for (const cf of spec.calculatedFields) {
      copies[calcDs[cf.name]].addExternalCalculatedField(cf);
    }
    const map = new DatasetMap(copies);
    const sheets: Record<string, QsSheet> = {};
    for (const s of spec.sheets) {
      sheets[s.name] = builder.generatorFor(s.name).generate(map, builder.optionsFor(s.name));
    }
    return { datasets: map, copies, sheets };
  }

  /**
   * Settles the default members that pair filters set for ends that a source declares. An end takes its default from its declaration,
   * so a declaration that holds none takes the default of the filter's member, and keeps every other field it has: its control, its
   * title, its sheets. A declaration that holds an equal default is left as it is, equal being what two declarations of one name
   * mean when they merge (`differingFields`). Two filters whose members differ cannot both give one end its default, and a
   * declaration whose own default differs from the member is not read beside it, so each is refused, once for the dashboard,
   * naming every filter that sets the member. The pair counts where it reaches the dashboard, and a dashboard it does not reach
   * keeps the declaration as written.
   */
  private settleMemberDefaults(
    name: string,
    uses: MemberUse[],
    declaredBy: Record<string, Declared>,
    paramSpecs: ParameterSpec[],
    sources: Record<string, string>,
  ): void {
    const differs = (a: ParameterSpec, b: ParameterSpec): boolean =>
      differingFields(a, b, sources).length > 0;
    const conflicting: Unsettled[] = [];
    const disagreeing: Unsettled[] = [];
    for (const end of [...new Set(uses.map((u) => u.end))]) {
      const declaration = declaredBy[end];
      const mine = uses.filter((u) => u.end === end);
      // The type of a pair end is read before its default is settled: a declaration of another type cannot hold a date default, and an
      // author told to change its default first would meet the type refusal after that fix. The refusal is the filter layer's own.
      const declaredType = declaration.spec.paramType ?? ParameterType.STRING;
      for (const use of mine) {
        requireParameterType(use.spec, new Map([[end, declaredType]]));
      }
      const first = withMemberDefault(declaration.spec, mine[0]);
      const holdsDefault = declaresDefault(declaration.spec);
      if (mine.some((u) => differs(first, withMemberDefault(declaration.spec, u)))) {
        conflicting.push({ end, uses: mine, declaration, readers: [] });
      } else if (!holdsDefault) {
        paramSpecs[paramSpecs.indexOf(declaration.spec)] = first;
        declaration.spec = first;
      } else if (differs(declaration.spec, first)) {
        disagreeing.push({ end, uses: mine, declaration, readers: [] });
      }
    }
    if (conflicting.length > 0 || disagreeing.length > 0) {
      // A declaration that holds a default is asked to change, so the dashboards that read it are named too. They are looked up here,
      // for an end that is refused, and not for every end that holds a default: an end that settles without a word names nobody, and
      // a build of one dashboard must not read the others.
      for (const unsettled of [...conflicting, ...disagreeing]) {
        if (declaresDefault(unsettled.declaration.spec)) {
          unsettled.readers = this.readersWithoutPair(
            name,
            unsettled.declaration.datasets,
            unsettled.uses,
            unsettled.end,
          );
        }
      }
      // Every end that cannot be settled is named in one message. Filters that set different members for one end cannot all be read
      // and are asked for one value; a declaration of an end whose own default differs from the member is asked to give it up, or to
      // equal it. A declaration that holds a default beside filters that differ is asked for both in the same step. A default that
      // reads a column reads one dataset, so filters on different datasets cannot share one, and the message prints the dataset of
      // each; an end that two pairs reach as their minimum and their maximum is asked of every member that sets it.
      const conflict = conflicting.map((c) => {
        const members = [...new Set(c.uses.map((u) => u.member))];
        const names = members.length > 1 ? `${listNames(members)} for '${c.end}'` : members[0];
        const unsharable =
          c.uses.some((u) => u.defaultDataset !== undefined) &&
          new Set(c.uses.map((u) => u.dataset)).size > 1;
        const value = unsharable
          ? `A default that reads a column reads one dataset, so filters on different datasets cannot share it. Give every filter that sets ${names} the same value that reads no column`
          : `Give every filter that sets ${names} the same value`;
        const unset = readersLeftUnset(c);
        const own =
          defaultsHeld(c.declaration.spec).length > 0
            ? `, and remove the ${heldKinds(c.declaration)} of ${whereDeclared(c.declaration, c.end)}${unset.length > 0 ? ` and ${controlClause(c.end, unset)},` : ''} or make it equal to that value`
            : '';
        return `${value}${own}.${readersSentence(c)}`;
      });
      const refusals = [
        conflicting.length > 0
          ? `${filtersClause(
              conflicting.flatMap((c) => c.uses),
              true,
            )}, but ${ownersClause(conflicting, true)}, and an end takes one default, so the members cannot all be read. ${conflict.join(' ')}`
          : '',
        disagreeing.length > 0
          ? `${filtersClause(disagreeing.flatMap((d) => d.uses))}, but ${ownersClause(disagreeing, true)}, and an end takes its default from its declaration, so the member${disagreeing.flatMap((d) => d.uses).length > 1 ? 's are' : ' is'} not read. The defaults disagree: ${disagreeing.map(ownRemedy).join('; ')}.${disagreeing.map(readersSentence).join('')}`
          : '',
      ].filter((text) => text !== '');
      throw new Error(`Dashboard '${name}': ${refusals.join(' ')}`);
    }
  }
  /**
   * The other dashboards of the family that read the declaration of an end that a dataset makes, without a pair that sets a member for
   * it: they build one of the declaring datasets, and none of the pairs applies to a sheet of theirs or sits on a dataset they leave
   * out. A change of that declaration moves their default too, and `binds` says whether one of their own filters binds the end, which
   * is when a declaration with neither a default nor a control leaves the end unset there.
   *
   * The datasets and the sheets of the other dashboards are read from their builders as they stand, with no validation: a dashboard that
   * is still a draft, with no title or description yet, has both lists already, and the build of this one must not stop at it.
   */
  private readersWithoutPair(
    name: string,
    declaringDatasets: string[],
    uses: MemberUse[],
    end: string,
  ): Reader[] {
    if (declaringDatasets.length === 0) {
      return [];
    }
    const readers: Reader[] = [];
    for (const other of this.dashboardNames) {
      if (other === name) {
        continue;
      }
      const builder = this.dashboards[other];
      const listed = builder.datasetNames;
      const used = listed.length ? listed : this.datasetNames.length === 1 ? this.datasetNames : [];
      if (!declaringDatasets.some((d) => used.includes(d))) {
        continue;
      }
      const keys = [OVERVIEW_SHEET_KEY, ...builder._sheetKeys];
      const sheetIds = Object.fromEntries(keys.map((k) => [k, k]));
      const reaches = (sheets: string[] | undefined, visuals: string[] | undefined): boolean =>
        pairReachesDashboard(sheets, keys, visuals);
      if (uses.some((use) => used.includes(use.dataset) && reaches(use.sheets, use.visuals))) {
        continue;
      }
      // The filters of that dashboard's datasets that bind the end and reach it. A filter that carries a control places one on the
      // sheets it applies to that its controlSheets leave in, and a control for the end on a sheet of the dashboard sets it there
      // whatever the declaration holds, so the dashboard is left with nothing that sets the end only when no such filter places one.
      const binders = used.flatMap((n) =>
        (this.datasets[n]?._filters ?? []).filter((f) => {
          const pair = timeRangeParameterPair(f);
          return (
            (f.parameter === end || pair?.min === end || pair?.max === end) &&
            reaches(f.sheets, f.visuals)
          );
        }),
      );
      const places = (f: FilterSpec): boolean =>
        f.control !== undefined &&
        resolveSheets(f.sheets, sheetIds).some(
          (s) => keys.includes(s) && (f.controlSheets === undefined || f.controlSheets.includes(s)),
        );
      readers.push({
        name: other,
        datasets: declaringDatasets.filter((d) => used.includes(d)),
        binds: binders.length > 0 && !binders.some(places),
      });
    }
    return readers;
  }

  public buildDashboard(name: string, options: FamilyDashboardOptions = {}): FamilyDashboardOutput {
    const spec = this.spec(name);
    // the generated overview takes one of the service's sheet slots
    if (spec.sheets.length + 1 > MAX_SHEETS) {
      throw new Error(
        `Dashboard '${name}': ${spec.sheets.length} sheets plus the generated overview make ${spec.sheets.length + 1}, and the service accepts at most ${MAX_SHEETS}; drop ${spec.sheets.length + 1 - MAX_SHEETS} or split the dashboard`,
      );
    }
    const names = this.dashboardDatasetNames(spec);
    const specs = this.datasetSpecs(name, names);
    const view: DatasetsView = specs;
    for (const n of names) {
      this.datasets[n].checkCalculatedFieldReferences();
    }
    this.checkRepeatedDashboardFields(spec, names);
    const calcDs = this.resolveCalcFieldDatasets(spec, names);
    this.checkDashboardFieldNames(name, spec, view, calcDs);
    // the dashboard's own fields, against their datasets: the datasets' fields are checked above
    this.checkDashboardFieldReferences(name, spec, view, calcDs);
    const { datasets: map, sheets: generated } = this.sheetObjects(name, spec, names);
    const payload = FormulaPayload.toBody(
      names.map((n) => specs[n]),
      spec,
      options.cadences,
      options.sourceLabels,
    );
    const formulaFileName = FormulaPayload.fileName(name, payload);
    const naReasons = [...new Set(names.flatMap((n) => specs[n].naReasons))].sort();
    // The generated overview takes the one key the filter layer excludes by exact match and an explicit id; a user sheet may hold neither.
    if (OVERVIEW_SHEET_KEY in generated) {
      throw new DuplicateSheetError(
        { sheetKey: OVERVIEW_SHEET_KEY },
        `dashboard '${name}': sheet key '${OVERVIEW_SHEET_KEY}' is the generated overview's key; a user sheet cannot take it (it would have replaced the overview silently)`,
      );
    }
    const overview = new OverviewSheet({
      dashboard: spec,
      datasetId: map.first().identifier,
      brandTitle: options.brandTitle,
      logoUrl: options.logoUrl,
      naReasons: naReasons.length ? naReasons : undefined,
      formulaJsonFilename: formulaFileName,
    }).toSheet();
    const sheets: Record<string, QsSheet> = { [OVERVIEW_SHEET_KEY]: overview, ...generated };
    const idOwner: Record<string, string> = {};
    for (const [key, s] of Object.entries(sheets)) {
      if (s.sheetId in idOwner) {
        throw new DuplicateSheetError(
          { sheetId: s.sheetId },
          `dashboard '${name}': sheet id '${s.sheetId}' is used by sheets '${idOwner[s.sheetId]}' and '${key}'; the service refuses a repeated SheetId, so give one of them a sheetId of its own`,
        );
      }
      idOwner[s.sheetId] = key;
    }
    // Scope filter groups of every sheet; an id must be unique across the dashboard and a derived id carries only a prefix of the sheet id.
    const scopeGroups = Object.values(sheets).flatMap((s) => s.scopeFilterGroups());
    const ids = scopeGroups.map((g) => g.filterGroupId);
    const repeated = [
      ...new Set(ids.filter((id) => ids.indexOf(id) !== ids.lastIndexOf(id))),
    ].sort();
    if (repeated.length) {
      throw new Error(
        `dashboard '${name}': scope filter groups ${JSON.stringify(repeated)} appear more than once; the service needs a filter group id unique across the dashboard, so give each a filterId of its own`,
      );
    }
    const sheetIds = Object.fromEntries(Object.entries(sheets).map(([k, s]) => [k, s.sheetId]));
    // Every dashboard field reaches the filter layer with the dataset it resolved to, so the shared-filter reach check sees it.
    const dashboardFields = spec.calculatedFields.map((cf) => ({
      ...cf,
      datasetSource: calcDs[cf.name],
    }));
    // Parameters: the dashboard's, then each dataset's, then one DateTime parameter per Time filter bound to an undeclared
    // parameter, and one per end of a TimeRange filter bound to a parameter pair. A name that two sources declare is one
    // declaration when their specs are identical and is refused when they differ, so a later source never replaces an
    // earlier one unseen.
    const sources = Object.fromEntries(names.map((n) => [n, specs[n].identifier]));
    const paramSpecs: ParameterSpec[] = [];
    // `feeders` counts the filters that synthesized the declaration, and `declarers` lists every source that declares it, the dashboard and
    // the datasets that declare it alike. The refusal of an end with no default tells an end that one filter alone declares from one that
    // several share, and an end that one source declares from one that several declare, and gives each the advice that works for it.
    const declaredBy: Record<string, Declared> = {};
    const declare = (
      p: ParameterSpec,
      from: string,
      synthesized: boolean,
      dataset?: string,
    ): void => {
      const prior = has(declaredBy, p.name) ? declaredBy[p.name] : undefined;
      if (prior) {
        const differing = differingFields(prior.spec, p, sources);
        if (differing.length) {
          // Filters that reach this dashboard and declare one parameter in two types are told the type that every filter checked here
          // against a declaration of it takes, or, when no one type fits them all, the ways to bind filters to another parameter
          // (bindersOf, declarationAdvice): a declaration that names no type is a String one, which the next build refuses for a filter
          // that needs another type.
          const advice =
            synthesized && prior.synthesized && differing.includes('paramType')
              ? declarationAdvice(p.name, bindersOf(p.name)).text
              : 'declare it once, or make the two declarations identical';
          throw new Error(
            `Dashboard '${name}': parameter '${p.name}' is declared by ${prior.from} and by ${from} with different specs (${differing.join(', ')}); ${advice}`,
          );
        }
        if (synthesized && prior.synthesized) {
          prior.feeders += 1;
        }
        if (!synthesized && !prior.synthesized) {
          prior.declarers.push(from);
          if (dataset !== undefined) {
            prior.datasets.push(dataset);
          }
        }
        return;
      }
      declaredBy[p.name] = {
        spec: p,
        from,
        declarers: synthesized ? [] : [from],
        datasets: dataset === undefined ? [] : [dataset],
        synthesized,
        feeders: synthesized ? 1 : 0,
      };
      paramSpecs.push(p);
    };
    spec.parameters.forEach((p) => declare(p, THE_DASHBOARD, false));
    for (const n of names) {
      specs[n].parameters.forEach((p) => declare(p, `dataset '${n}'`, false, n));
    }
    const memberUses: MemberUse[] = [];
    const dashboardSheets = Object.keys(sheetIds);
    // A filter reaches this dashboard when it writes on one of its sheets. Reach decides whether a parameter a filter binds must be
    // settable here and whose declaration of it stands; whether a filter that does not reach declares the parameter it binds here at
    // all is decided by what reads it.
    const reaches = (f: FilterSpec): boolean =>
      pairReachesDashboard(f.sheets, dashboardSheets, f.visuals);
    // How many filters of the dashboard's datasets bind each parameter, whether or not they reach this dashboard: every one of them
    // feeds the declaration the author would be told to give a default. A filter of any kind but Time gives the parameter it binds no
    // default of its own (filterParameterSpec drops its defaultExpression), so a name that one binds is kept apart: to be told to give
    // every filter that binds it a default is advice that its own binder cannot follow.
    const binders = new Map<string, number>();
    const undefaulted = new Set<string>();
    for (const n of names) {
      for (const f of specs[n].filters) {
        const pair = timeRangeParameterPair(f);
        for (const bound of [f.parameter, pair?.min, pair?.max]) {
          if (bound) {
            binders.set(bound, (binders.get(bound) ?? 0) + 1);
          }
        }
        if (f.parameter && f.filterType !== FilterType.TIME) {
          undefaulted.add(f.parameter);
        }
      }
    }
    // How a refusal names a filter that declares a parameter: by its kind and its column, and the dataset that holds it, so two filters
    // of one dataset are told apart (the filter layer names them the same way when it checks the type of a bound parameter).
    const locate = (f: FilterSpec, n: string): string =>
      `the ${f.filterType ?? FilterType.CATEGORY} filter on '${filterLocator(f)}' of dataset '${n}'`;
    // The type of a parameter that Numeric filters declare when no source does, decided once for its name on this dashboard from the
    // Numeric filters that declare it here: those that reach the dashboard when one of them does, and otherwise those that do not, which
    // declare it only when something here reads it. A filter that does not reach declares nothing where one that reaches declares the
    // name (the first loop below declares only for a filter that reaches, and the candidates further on skip a name that is declared),
    // so the Numeric filters that declare a name here declare it with this one type, and a Numeric filter that writes nothing here has
    // no say in the type of one that does. A Numeric filter binds an Integer or a Decimal parameter (PARAMETER_TYPES_FOR_FILTER), and
    // which of the two is read from the columns that those filters compare on this dashboard: an Integer one when every one of them is an
    // Integer column, else a Decimal one, which holds any number. A filter on one column compares that column of its dataset, a column
    // that a join adds to the dataset included, and a multi-dataset filter the column that it maps on each dataset here. An OR group
    // binds no parameter (its spec is refused for one).
    const numericColumns = {
      reaching: new Map<string, Array<[string, string]>>(),
      elsewhere: new Map<string, Array<[string, string]>>(),
    };
    for (const n of names) {
      for (const f of specs[n].filters) {
        if (f.parameter === undefined || f.filterType !== FilterType.NUMERIC) {
          continue;
        }
        const compared: Array<[string, string]> =
          f.datasets === undefined
            ? [[n, f.column!]]
            : Object.entries(f.datasets).filter(([m]) => has(specs, m));
        const columns = reaches(f) ? numericColumns.reaching : numericColumns.elsewhere;
        columns.set(f.parameter, [...(columns.get(f.parameter) ?? []), ...compared]);
      }
    }
    const isInteger = ([m, column]: [string, string]): boolean => {
      const found = findColumn(column, [...specs[m].columns, ...specs[m].joinedColumns]);
      return found?.columnType === ColumnType.INTEGER;
    };
    const numericTypeOf = (parameter: string): ParameterType => {
      const compared =
        numericColumns.reaching.get(parameter) ?? numericColumns.elsewhere.get(parameter) ?? [];
      return compared.length > 0 && compared.every(isInteger)
        ? ParameterType.INTEGER
        : ParameterType.DECIMAL;
    };
    // The parameters that the calculated fields on each dataset read here: the dataset's own fields and the dashboard's fields on it.
    // The fields that this builder adds itself (the fields of OR groups, the unified columns of multi-dataset filters and the aliases of
    // KPI targets) read columns only. A filter that does not reach this dashboard is checked against a declaration of a parameter that a
    // field on one of its own datasets reads (the check of such filters further on), and so it counts then in the advice of a refusal of
    // the parameter's declarations (bindersOf).
    const fieldReads = new Map<string, Set<string>>();
    const addReads = (dataset: string, expression: string): void => {
      const read = fieldReads.get(dataset) ?? new Set<string>();
      ExpressionTokens.parameterReferences(expression).forEach((p) => read.add(p));
      fieldReads.set(dataset, read);
    };
    for (const n of names) {
      specs[n].calculatedFields.forEach((cf) => addReads(n, cf.expression));
    }
    spec.calculatedFields.forEach((cf) => addReads(calcDs[cf.name], cf.expression));
    // The datasets that a filter owns, as the filter layer counts them when it checks the type of a parameter (ownDatasets in
    // filtersFromDatasets): the one that declares it, and each held dataset that it maps with `datasets`.
    const ownedBy = (f: FilterSpec, n: string): string[] => [
      n,
      ...Object.keys(f.datasets ?? {}).filter((m) => m !== n && has(specs, m)),
    ];
    const readByOwnFieldOf = (f: FilterSpec, n: string, parameter: string): boolean =>
      ownedBy(f, n).some((m) => fieldReads.get(m)?.has(parameter));
    // The calculated fields that a change of the type of `p` breaks, for each dataset in `datasets` (its own fields and the dashboard's on
    // it), as FieldRetyping finds them. A follow gives every declaration that the refusal asks to retype (`retyped`, and `p` with them) one
    // of `types` together, so a field is typed in two states only: the joint retype, with each of those declarations given the type, and
    // the declared state, with every declaration as declared. The pass is the validators' own (TypeInference), given what they give a field
    // at the next build: the columns of its dataset, the other fields on that dataset as siblings, and the types of the declarations here.
    // Nothing is pinned to a type that the pass does not give it: a read of a field that the pass types has the type that it gives that
    // field's tree under the joint retype, and a read of a field that it refuses is a hole, which may have each type that a field can
    // have, the same one at every read of that field.
    // A candidate is a field that reads a declaration in `retyped`, directly or through other fields, and that the pass types in the
    // declared state. A part of a candidate is typed from the types of the parts inside it, over every choice for the holes, and it changes
    // when some choice gives it another type than it has as declared, or none. A part that changes has the groups of the reads inside it
    // that change: every read of a declaration in `retyped` (its own group), every read of a field that carries one (a carried group); a
    // read of a hole that no declaration undoes is in no group. A part that does not change has none. An own break is a part that the pass
    // refuses for every choice while it types every part inside it, and `p` is credited with it when some set of those groups, restored to
    // the declared types of their reads, lets the pass type the part, and the same set without the groups of `p` (its own and the carried
    // ones), which may leave none, does not. A read is restored only when every group that it is in is in the set. The search is bounded:
    // past a bound a field takes the answer that analyze() gives, which names it for more declarations and never for fewer.
    // - R1: a field is named for `p` when `p` is credited with an own break of it, under some type of the filter, or when it reads, in its
    //   own text, a field that the pass refuses and that is named for `p`. A field whose breaks all belong to another declaration is not
    //   named for `p`, so the clause of one end of a pair leaves out a field that only the other end breaks.
    // - R2: a field carries `p` to the fields that read it when it is named for `p`, or when it types under the joint retype with another
    //   type than it has as declared and `p` is credited with that change in the same way. A named field comes with the fields that it
    //   reads in its own text and that carry `p` (`through`), each once, in the order that it reads them, whether or not it reads `p`
    //   itself. A field that reads `p` only through fields that do not carry it is not named, and neither is a field whose type follows
    //   the type of `p`, which types under the joint retype: the field that reads it is named when the new type breaks it.
    // - R3: a field that reads `p` itself says so (`itself`) when it reads `p` through at least one field and, under some type of the
    //   filter, `p`'s own read is credited with an own break of it with every read of a field that carries `p` free: such a read may have
    //   each type that a field can have and nothing restores it, so a part that holds it and an own read breaks with the field, and not
    //   with the own read, when some type of the field lets the part type.
    // A field that the pass cannot type for another reason is not named, and neither is one that the pass accepts.
    const retypings = new Map<string, FieldRetyping>();
    const fieldsToRetype = (
      datasets: string[],
      p: ParameterSpec,
      types: ParameterType[],
      retyped: string[],
    ): BrokenField[] => {
      // The declarations that the refusal asks to retype, which a follow changes together. `p` is always one of them, since valuesToChange
      // asks about a declaration only when the refusal asks to retype it; the set names it again as a guard.
      const given = [...new Set([...retyped, p.name])].sort();
      return datasets.flatMap((m) => {
        // What is found for a dataset depends on the declarations that are retyped and on the types of the filter, and not on the one that
        // a clause is written for, so one typing of the fields does for every clause of a refusal.
        const key = `${m}|${given.join(',')}|${types.join(',')}`;
        let retyping = retypings.get(key);
        if (retyping === undefined) {
          retyping = new FieldRetyping(
            this.datasets[m].columnSchemas(),
            [
              ...specs[m].calculatedFields,
              ...spec.calculatedFields.filter((cf) => calcDs[cf.name] === m),
            ],
            Object.values(declaredBy).map(({ spec: d }) => ({
              name: d.name,
              paramType: d.paramType ?? ParameterType.STRING,
              multiValue: effectiveMulti(d),
            })),
            given,
            types,
          );
          retypings.set(key, retyping);
        }
        return retyping.brokenFor(p.name);
      });
    };
    // The words that name every declaration of a parameter that several sources declare alike (the dashboard and datasets that give it one
    // spec), and nothing for a parameter that one source declares. A refusal asks for a change of a declaration in each of them, since a
    // follow that changes one is refused at the next build for two declarations of one name that differ.
    const everyDeclaration = (parameter: string): string | undefined =>
      has(declaredBy, parameter) && declaredBy[parameter].declarers.length > 1
        ? whereDeclared(declaredBy[parameter], parameter)
        : undefined;
    // The filters that are checked here against a declaration of the parameter: each filter of the dashboard's datasets that binds it,
    // by its `parameter` or as an end of its pair, and reaches the dashboard, and each that binds it and does not reach but is checked
    // because a calculated field on one of its own datasets reads the parameter. A filter that does not reach and that nothing here
    // checks writes nothing here, so it has no part in what a declaration here must be. Each comes with its kind, the words that name it
    // in a refusal, and the type of the declaration that it makes where no source declares the parameter, and with what the advice needs to
    // tell whether the parameter is still set here once other filters are bound away from it: the end of its pair that binds the
    // parameter, whether it reaches this dashboard, whether its control lands on a sheet of it, and whether the declaration that it makes
    // carries a default.
    type PairEnd = 'rangeMinParameter' | 'rangeMaxParameter';
    type Binder = {
      kind: FilterType;
      from: string;
      type: ParameterType;
      end?: PairEnd;
      reaches: boolean;
      places: boolean;
      defaults: boolean;
    };
    // A binder that also holds the declaration of the parameter that a filter that reaches no sheet of this dashboard makes (see below).
    type Candidate = Binder & { spec: ParameterSpec };
    // Whether the control of a filter lands on a sheet of this dashboard: the filter has one, a sheet that it names (every sheet when it
    // names none, and never the generated overview) is a sheet here, and controlSheets leaves that sheet in. It is the rule that
    // filtersFromDatasets places the controls by.
    const placesControl = (f: FilterSpec): boolean =>
      f.control !== undefined &&
      resolveSheets(f.sheets, sheetIds).some(
        (s) => has(sheetIds, s) && (f.controlSheets === undefined || f.controlSheets.includes(s)),
      );
    // The binder that a filter is for a parameter that it binds. Where the parameter is the filter's own `parameter`, the declaration that
    // the filter makes of it holds its default or none (filterParameterSpec); where it is an end of the filter's pair, the member of the
    // filter that is for that end gives it a default or does not.
    const binderOf = (f: FilterSpec, n: string, parameter: string): Binder => {
      const own = f.parameter === parameter ? filterParameterSpec(f, n) : undefined;
      let end: PairEnd | undefined;
      let given: string | undefined;
      if (own === undefined) {
        const min = timeRangeParameterPair(f)?.min === parameter;
        end = min ? 'rangeMinParameter' : 'rangeMaxParameter';
        given = min ? f.rangeMinDefaultExpression : f.rangeMaxDefaultExpression;
      }
      return {
        kind: f.filterType ?? FilterType.CATEGORY,
        from: locate(f, n),
        type: own ? (own.paramType ?? ParameterType.STRING) : ParameterType.DATETIME,
        end,
        reaches: reaches(f),
        places: placesControl(f),
        defaults: own ? declaresDefault(own) : given !== undefined,
      };
    };
    const bindersOf = (parameter: string): Binder[] => {
      const bound: Binder[] = [];
      for (const n of names) {
        for (const f of specs[n].filters) {
          const pair = timeRangeParameterPair(f);
          if (
            [f.parameter, pair?.min, pair?.max].includes(parameter) &&
            (reaches(f) || readByOwnFieldOf(f, n, parameter))
          ) {
            bound.push(binderOf(f, n, parameter));
          }
        }
      }
      return bound;
    };
    // How a refusal asks for a declaration of one of the given types: a DateTime one is written DATETIME, as the refusals of this builder
    // have always written it, and the others as PARAMETER_TYPES_FOR_FILTER names them.
    const asType = (types: ParameterType[]): string => {
      if (types[0] === ParameterType.DATETIME) {
        return ' as a DATETIME parameter';
      }
      return ` as ${/^[AEIOU]/.test(types[0]) ? 'an' : 'a'} ${types.join(' or ')} parameter`;
    };
    // How a way names a filter that it binds to another parameter: as the refusal names it, and a pair by the end that binds the
    // parameter, since the pair binds both ends or neither and its other end is a parameter of its own.
    const named = (b: Binder): string =>
      b.end === undefined ? b.from : `the ${b.end} of ${b.from}`;
    // Whether a group of filters that bind one parameter leave it with nothing to set it here: no control of theirs lands on a sheet of
    // this dashboard, and the declaration that they make carries no default. The filters that reach the dashboard make that declaration
    // when any of them does, and otherwise the ones that something here reads do, so a filter that reaches nothing adds no default of
    // its own beside one that reaches.
    const leftUnset = (group: Binder[]): boolean => {
      const declaring = group.some((b) => b.reaches) ? group.filter((b) => b.reaches) : group;
      return !group.some((b) => b.places) && !declaring.some((b) => b.defaults);
    };
    // Whether something on this dashboard other than a filter sets the parameter: a control that a sheet declares itself, or an action.
    // An action is read from the sheet as it renders, as setByActions reads it further on, and the advice is given where a refusal is
    // made, which can be before that: the sheets render here for the refusal alone, so a build that is not refused renders them once, as
    // it did. A sheet that does not render sets nothing that can be read here, and it is refused for that after this refusal, as it was.
    const sheetsSet = (parameter: string): boolean => {
      const declared = Object.values(sheets).flatMap((s) => s.parameterControls ?? []);
      if (declared.some((c) => controlIdOf(c).param === parameter)) {
        return true;
      }
      try {
        const targets = new Set<string>();
        Object.values(sheets).forEach((s) => collectSetTargets(s.toSheetDefinition(), targets));
        return targets.has(parameter);
      } catch {
        return false;
      }
    };
    // The advice of a refusal of filters that declare one parameter in two types, given the parameter and the filters that it counts
    // (bindersOf, or the candidates below): a declaration of the parameter on this dashboard, of the type that every one of them takes
    // (PARAMETER_TYPES_FOR_FILTER; a kind that the table does not check, such as Category, takes any), since a declaration that names no
    // type is a String one, which the next build refuses for a filter that needs another type. When the types that the checked filters
    // need share none, no one declaration fits them all: the advice names each of those filters with the types it needs, and offers one
    // way for each type that one of them needs, which binds every filter that does not take that type to another parameter. A filter
    // that the way leaves on the parameter and that would declare it, where nothing else does, in a type outside that one (a Category
    // filter beside Numeric filters makes a String one) would meet a refusal of the two declarations, so the way then also asks for a
    // declaration of the type. Filters that a way leaves on the parameter, or binds together to another one, keep their other members:
    // Time filters that give the parameter different defaults are refused for that, as they are with no filter of another type beside
    // them. A parameter that a checked filter binds and nothing sets is refused next, by the check of settable parameters further on, so a
    // way also asks for an action on this dashboard that sets each parameter that it leaves in that state: the one it binds filters to,
    // when one of them reaches this dashboard and none of them has a control that lands here or gives a default, and the one it leaves
    // them on, when none of the filters left on it has a control that lands here or gives a default, they are checked, and nothing else
    // here sets it (sheetsSet). The filters left on it are checked when one of them reaches this dashboard and, when the way asks for no
    // declaration of the parameter, when something here reads it, since nothing declares it then (`checked`); with the declaration that
    // a way asks for, a filter that reaches nothing is not checked. The one declaration that fits every filter asks for the same action
    // by the same rule, over every filter that counts, since the declaration that it asks for names a type and no control or default.
    // The step is an action, which settles a parameter whatever the kind of the filters that bind it: a Numeric or a Category filter
    // gives its parameter no default, and the declaration that a way asks for is of the parameter that it leaves, not of the one that
    // it binds filters to. `fits` says whether one declaration fits every filter.
    const declarationAdvice = (
      parameter: string,
      bound: Binder[],
    ): { fits: boolean; text: string } => {
      const needs = bound.flatMap((b) => {
        const types = Object.hasOwn(PARAMETER_TYPES_FOR_FILTER, b.kind)
          ? PARAMETER_TYPES_FOR_FILTER[b.kind]
          : undefined;
        return types === undefined ? [] : [{ binder: b, types }];
      });
      if (needs.length === 0) {
        return { fits: true, text: `declare the parameter once on dashboard '${name}'` };
      }
      const shared = needs[0].types.filter((t) => needs.every((x) => x.types.includes(t)));
      if (shared.length > 0) {
        // The declaration names a type and no control or default, so the filters leave the parameter as they find it: where those that
        // reach this dashboard leave it unset and nothing else here sets it, the text asks for the action that sets it, as a way does.
        const steps: string[] = [];
        if (bound.some((b) => b.reaches) && leftUnset(bound) && !sheetsSet(parameter)) {
          steps.push(`add an action on dashboard '${name}' that sets '${parameter}'`);
        }
        steps.push(`declare the parameter once,${asType(shared)}, on dashboard '${name}'`);
        return { fits: true, text: listNames(steps) };
      }
      const each = needs.map((x) => `${x.binder.from} needs ${x.types.join(' or ')}`).join(' and ');
      const ways: string[] = [];
      for (const types of new Map(needs.map((x) => [x.types.join(), x.types] as const)).values()) {
        const rebound = needs
          .filter((x) => !types.every((t) => x.types.includes(t)))
          .map((x) => x.binder);
        const kept = bound.filter((b) => !rebound.includes(b));
        const declares = kept.some((b) => !types.includes(b.type));
        // A filter that the way leaves on the parameter is checked for it when it reaches this dashboard, and, where nothing declares the
        // parameter, when something here reads it. With the declaration that the way asks for, a filter that reaches nothing is not.
        const checked = kept.some((b) => b.reaches) || !declares;
        const steps = [`bind ${rebound.map(named).join(' and ')} to another parameter`];
        if (rebound.some((b) => b.reaches) && leftUnset(rebound)) {
          steps.push(`add an action on dashboard '${name}' that sets that parameter`);
        }
        if (checked && leftUnset(kept) && !sheetsSet(parameter)) {
          steps.push(`add an action on dashboard '${name}' that sets '${parameter}'`);
        }
        if (declares) {
          steps.push(`declare '${parameter}' once,${asType(types)}, on dashboard '${name}'`);
        }
        ways.push(listNames(steps));
      }
      return {
        fits: false,
        text: `${each}, so no one declaration fits every filter that binds it: ${ways.join(', or ')}`,
      };
    };
    // The parameter a filter's `parameter` declares when no source does: a DateTime for a Time, TimeRange or RelativeDate filter, an
    // Integer or a Decimal for a Numeric filter, one type for the name (numericTypeOf), else a single-valued String (the control the
    // filter layer makes for a parameter-bound filter is single-select, whatever the filter's multiSelect). Each is a type that the
    // filter's own type check takes.
    const filterParameterSpec = (f: FilterSpec, n: string): ParameterSpec => {
      const t = f.filterType ?? FilterType.CATEGORY;
      const parameter = f.parameter as string;
      if (t === FilterType.TIME || t === FilterType.TIME_RANGE || t === FilterType.RELATIVE_DATE) {
        return {
          name: parameter,
          paramType: ParameterType.DATETIME,
          granularity: TimeGranularity.DAY,
          defaultExpression: f.defaultExpression,
          defaultDataset: memberDataset(f.defaultExpression, n),
        };
      }
      return {
        name: parameter,
        paramType: t === FilterType.NUMERIC ? numericTypeOf(parameter) : ParameterType.STRING,
      };
    };
    for (const n of names) {
      for (const [filterIndex, f] of specs[n].filters.entries()) {
        const pair = timeRangeParameterPair(f);
        if (pair && reaches(f)) {
          // Each end is declared the way a parameter-bound Time filter's parameter is, with its own default. An end that a
          // source declares keeps that declaration, and a default member of the filter for that end is settled once both loops are
          // done: a declaration with no default takes it, an equal default is left as it is, and any other is refused. A pair that
          // does not reach this dashboard declares an end only when something here reads it, after every declaration made here (see
          // below), and its default members are not read here.
          for (const [end, member, defaultExpression] of [
            [pair.min, 'rangeMinDefaultExpression', f.rangeMinDefaultExpression],
            [pair.max, 'rangeMaxDefaultExpression', f.rangeMaxDefaultExpression],
          ] as const) {
            const prior = has(declaredBy, end) ? declaredBy[end] : undefined;
            if (prior && !prior.synthesized) {
              if (defaultExpression !== undefined) {
                memberUses.push({
                  dataset: n,
                  filter: filterIndex,
                  spec: f,
                  column: f.column!,
                  sheets: f.sheets,
                  visuals: f.visuals,
                  member,
                  end,
                  expression: defaultExpression,
                  defaultDataset: memberDataset(defaultExpression, n),
                });
              }
              continue;
            }
            declare(
              {
                name: end,
                paramType: ParameterType.DATETIME,
                granularity: TimeGranularity.DAY,
                defaultExpression,
                defaultDataset: memberDataset(defaultExpression, n),
              },
              locate(f, n),
              true,
            );
          }
        }
        if (!f.parameter) {
          continue;
        }
        const prior = has(declaredBy, f.parameter) ? declaredBy[f.parameter] : undefined;
        // A filter that reaches no sheet of this dashboard writes no control here, so a declaration of the dashboard or of another
        // dataset is the dashboard's own, and nothing in this loop checks it against the filter: the type check further on does, where a
        // calculated field on one of the filter's own datasets reads the parameter. A declaration by a dataset that the filter owns is
        // checked wherever the dataset is held: the contradiction is inside the dataset. A filter owns the dataset that declares it and each
        // held dataset that it maps with `datasets`, as the filter layer counts them when it checks the type of a parameter (ownDatasets
        // in filtersFromDatasets). Who declared the parameter first is no part of it: the dashboard, or a dataset that sorts earlier,
        // declaring the same parameter alike changes nothing. Such a filter declares the parameter it binds only when something here
        // reads it, as a pair does (see below).
        const owners = [
          n,
          ...Object.keys(f.datasets ?? {}).filter((m) => m !== n && has(specs, m)),
        ];
        const ownDeclarer =
          prior !== undefined && !prior.synthesized
            ? owners.find((m) => prior.declarers.includes(`dataset '${m}'`))
            : undefined;
        if (!reaches(f) && ownDeclarer === undefined) {
          continue;
        }
        if (prior && !prior.synthesized) {
          // A source declares it: the declaration is that source's, whatever type the filter wants. The control the filter layer
          // makes for a parameter-bound Dropdown or List filter is always single-select and ignores the filter's multiSelect, so
          // a multi-valued declaration disagrees with it whatever the filter says.
          if (
            (f.control === FilterControlType.DROPDOWN || f.control === FilterControlType.LIST) &&
            effectiveMulti(prior.spec)
          ) {
            // A declaration by a dataset that the filter owns is a contradiction inside the dataset, which says nothing of a control on
            // this dashboard, where the filter may write none: it is worded as a fact about the dataset, the same on every dashboard that
            // holds it. A declaration of the dashboard, or of another dataset, is refused here only because the filter writes its control
            // here.
            throw new Error(
              ownDeclarer === undefined
                ? `Dashboard '${name}': parameter '${f.parameter}' is declared multi-valued by ${prior.from}, and the filter on dataset '${n}' that binds it makes a single-select ${f.control} control, which cannot offer several values; declare the parameter single-valued (without multiSelect), or bind no multi-valued declaration to a filter control`
                : ownDeclarer === n
                  ? `Dataset '${n}' declares parameter '${f.parameter}' multi-valued, and its own ${f.control} filter on '${filterLocator(f)}' binds it single-select, which cannot offer several values; declare the parameter single-valued (without multiSelect), or bind no multi-valued declaration to a filter control`
                  : `Dataset '${ownDeclarer}' declares parameter '${f.parameter}' multi-valued, and the ${f.control} filter on '${filterLocator(f)}' that dataset '${n}' declares over it binds it single-select, which cannot offer several values; declare the parameter single-valued (without multiSelect), or bind no multi-valued declaration to a filter control`,
            );
          }
          // A Time filter's own default is read the way the default member of a pair is, on the dashboards the filter reaches: a
          // declaration with no default takes it, an equal default is left as it is, and any other is refused. Before, the declaration
          // won and the filter's default was dropped without a word, and a pair's member for the same end won over it.
          if (f.filterType === FilterType.TIME && f.defaultExpression !== undefined && reaches(f)) {
            memberUses.push({
              dataset: n,
              filter: filterIndex,
              spec: f,
              column: filterLocator(f),
              sheets: f.sheets,
              visuals: f.visuals,
              member: 'defaultExpression',
              end: f.parameter,
              expression: f.defaultExpression,
              defaultDataset: memberDataset(f.defaultExpression, n),
            });
          }
          continue;
        }
        declare(filterParameterSpec(f, n), locate(f, n), true);
      }
    }
    this.settleMemberDefaults(name, memberUses, declaredBy, paramSpecs, sources);
    // The filter layer keeps one standalone control per parameter name and sheet, so two sources of one name make one control.
    const filters = FilterBuilder.filtersFromDatasets(
      view,
      sheetIds,
      spec.parameters,
      dashboardFields,
    );
    const filterGroups: FilterGroup[] = [...filters.filterGroups, ...scopeGroups];
    // The declarations made so far are declared and checked here, before the dashboard's fields and output columns are built, as they
    // always were; the declarations that the fallbacks add below are declared and checked again.
    let parameters: ParameterDeclaration[] = paramSpecs.map((p) =>
      ParamBuilder.declaration(p, sources),
    );
    let parameterNames = emittedParameterNames(parameters);
    this.checkRollingDateDefaults(name, parameters, specs, paramSpecs);
    // Calculated fields: datasets' (with OR groups and unified filter columns), then KPI target aliases, then the dashboard's; each under its name, expressions as written (raw references).
    const calcFields: CalculatedField[] = CalcFields.fromDatasets(view);
    const seen = new Set(calcFields.map((c) => c.name));
    // The shadow set the KPI alias reads: every output name of each dataset (columns, joined columns, its fields) plus the
    // dashboard's own fields on that dataset. The name key and the identifier key share one array, so one push reaches both.
    const outputColumns = buildOutputColumns(view);
    for (const cf of spec.calculatedFields) {
      outputColumns[calcDs[cf.name]].push(cf.name);
    }
    const injector = new LabelInjector(buildColumnNameMap(view), outputColumns);
    const rendered: Record<string, SheetDefinition> = Object.fromEntries(
      Object.entries(sheets).map(([k, s]) => [k, s.toSheetDefinition()]),
    );
    const labeled: Record<string, SheetDefinition> = Object.fromEntries(
      Object.entries(rendered).map(([k, d]) => [k, injector.injectSheet(d)]),
    );
    // A repeated calculated-field name is refused, never dropped: the service refuses a repeated name, and a silent drop would ship a definition missing the user's field.
    for (const a of injector.kpiAliasFields) {
      if (seen.has(a.name)) {
        throw new Error(
          `Dashboard '${name}': the KPI target alias '${a.name}' (for a target column of dataset '${a.datasetId}') repeats the name of a calculated field another dataset emits; the service refuses a repeated CalculatedField name, so change that column's friendly name or the field's name`,
        );
      }
      seen.add(a.name);
      calcFields.push({ dataSetIdentifier: a.datasetId, name: a.name, expression: a.expression });
    }
    // The dashboard's fields in dependency order within each dataset, as the datasets' fields are.
    const dashboardOrdered = topologicalSort(
      spec.calculatedFields.map((cf) => ({
        def: cf,
        datasetId: specs[calcDs[cf.name]].identifier,
      })),
    );
    for (const { def: cf, datasetId } of dashboardOrdered) {
      if (seen.has(cf.name)) {
        throw new Error(
          `Dashboard '${name}': calculated field '${cf.name}' repeats the name of a field the datasets or the KPI target aliases emit; the service refuses a repeated CalculatedField name, so rename one of them`,
        );
      }
      seen.add(cf.name);
      calcFields.push(CalcFields.calculatedField(cf, datasetId));
    }
    // What reads each parameter here: the calculated fields, the sheets (their visuals, texts and actions), the controls of each sheet and
    // the filter groups. A pair that reaches no sheet of this dashboard writes none of these, so it reads nothing here itself.
    const reads = new Map<string, string[]>();
    // The names that something reads for certain, each with the readers that do. A read that may not be one, a `${name}` in a text or any
    // read under a disabled action or filter group, is in `reads` and not here.
    const firm = new Map<string, string[]>();
    for (const cf of calcFields) {
      collectReads({ expression: cf.expression }, `calculated field '${cf.name}'`, reads, firm);
    }
    for (const [key, def] of Object.entries(labeled)) {
      collectReads(def, `sheet '${key}'`, reads, firm);
    }
    for (const [key, sheet] of Object.entries(sheets)) {
      for (const pc of [
        ...(filters.sheetParameterControls[key] ?? []),
        ...(sheet.parameterControls ?? []),
      ]) {
        collectReads(pc, `control '${controlIdOf(pc).id}' on sheet '${key}'`, reads, firm);
      }
    }
    for (const g of filterGroups) {
      collectReads(g, `filter group '${g.filterGroupId}'`, reads, firm);
    }
    // A filter that does not reach this dashboard writes nothing here, so a declaration of a parameter of its name is the dashboard's
    // own, whoever makes it: the dashboard, a dataset that the filter does not own, or this builder, above, for a filter or a pair that
    // reaches the dashboard. Such a declaration is checked against the filter only where a calculated field on one of the filter's own
    // datasets reads the parameter, whatever the dashboard's own controls, visuals and texts read of it (the filter layer says the same of
    // the parameters of a dashboard that the filter does not reach): the field is part of the dataset that the filter sits on, and reads
    // the declaration this dashboard holds, so a type the filter cannot take is refused. A filter owns the dataset that declares it and
    // each held dataset that it maps, as the filter layer counts them, and the filter layer checks a declaration by a dataset that the
    // filter owns on every dashboard that holds the dataset (ownDatasets in filtersFromDatasets). requireParameterType's table decides
    // which kinds of filter bind a parameter and the types each takes.
    const typeOf = (p: ParameterSpec): [string, ParameterType] => [
      p.name,
      p.paramType ?? ParameterType.STRING,
    ];
    // The declarations that this builder has made so far, each for a filter or a pair that reaches the dashboard. A refusal for the type of
    // one of them names the filter that made it, since no author wrote it, and asks for a declaration of the type that every filter checked
    // here against a declaration of the parameter takes, or, when no one type fits them all, says what the filter is checked against and
    // offers the ways to bind filters to another parameter (bindersOf, declarationAdvice).
    const made = Object.values(declaredBy).flatMap((d) => (d.synthesized ? [d.spec] : []));
    for (const n of names) {
      for (const f of specs[n].filters) {
        if (reaches(f)) {
          continue;
        }
        const owned = ownedBy(f, n);
        const others = [
          ...names.filter((m) => !owned.includes(m)).flatMap((m) => view[m].parameters),
          ...(spec.parameters ?? []),
        ];
        const readByOwnField = (p: ParameterSpec): boolean => readByOwnFieldOf(f, n, p.name);
        const readOwn = others.filter(readByOwnField);
        const types = new Map<string, ParameterType>(readOwn.map(typeOf));
        // The refusal asks for the type, and for what else of the declaration the declaration builder refuses once the declaration has it:
        // a value of the type in place of a default, and the members that a type of the filter does not keep, with the calculated fields
        // that the new type breaks (valuesToChange); a declaration with none of them is asked for its type alone. The fields that it names
        // are those on every dataset of this dashboard, the filter's own or not, that read the parameter directly or through other fields
        // that the new type changes, since the validators type each of them at the next build against the declarations here.
        try {
          requireParameterType(f, types);
        } catch (e) {
          throw new Error(
            `Dashboard '${name}': ${(e as Error).message}; the filter reaches no sheet of this dashboard, and the parameter is read here, so the declaration here must have the type that the filter needs${valuesToChange(f, readOwn, (p, ts, retyped) => fieldsToRetype(names, p, ts, retyped), everyDeclaration)}`,
          );
        }
        for (const p of made.filter(readByOwnField)) {
          try {
            requireParameterType(f, new Map([typeOf(p)]));
          } catch (e) {
            // When no one type fits every filter that is checked against the declaration, a declaration of the type that this filter
            // needs fails another one, so the refusal says what the filter is checked against and gives the ways that the advice offers.
            const advice = declarationAdvice(p.name, bindersOf(p.name));
            const against = advice.fits
              ? `the declaration that ${declaredBy[p.name].from} makes here, as a filter that reaches this dashboard, must have the type that the filter needs: `
              : `it is checked against the declaration that ${declaredBy[p.name].from} makes here, as a filter that reaches this dashboard; `;
            throw new Error(
              `Dashboard '${name}': ${(e as Error).message}; the filter reaches no sheet of this dashboard, and a calculated field on one of its datasets reads the parameter, so ${against}${advice.text}`,
            );
          }
        }
      }
    }
    // The parameters that an action on this dashboard sets: a viewer sets one by clicking, so it is settable without a default or a control.
    const setByActions = new Set<string>();
    for (const def of Object.values(labeled)) {
      collectSetTargets(def, setByActions);
    }
    // A pair that does not reach this dashboard declares an end only when something here reads it and nothing declares it yet: a
    // declaration made above (a source's, a pair's that writes here, or a Time filter's) stands, and a pair that reaches nothing
    // never overrides one. Where nothing declares a name that is read, and the filters that could declare it disagree, the dashboard
    // is refused, naming what reads it and the filters, unless the end is one that only a read that may not be one names and every one
    // of the filters is a pair: the defaults that pairs give it are then not this dashboard's own (see below).
    const candidates = new Map<string, Candidate[]>();
    // The ends of pairs that give no default, that only a read that may not be one names: each is declared as every DateTime parameter
    // with no default of its own is, with the default NOW(), when nothing else declares it, and is not asked to be settable (see below).
    const nowEnds = new Map<string, { spec: ParameterSpec; from: string }>();
    for (const n of names) {
      for (const f of specs[n].filters) {
        if (reaches(f)) {
          continue;
        }
        const pair = timeRangeParameterPair(f);
        const bound: ParameterSpec[] = [
          ...(pair
            ? (
                [
                  [pair.min, f.rangeMinDefaultExpression],
                  [pair.max, f.rangeMaxDefaultExpression],
                ] as const
              ).map(([end, defaultExpression]) => ({
                name: end,
                paramType: ParameterType.DATETIME,
                granularity: TimeGranularity.DAY,
                defaultExpression,
                defaultDataset: memberDataset(defaultExpression, n),
              }))
            : []),
          ...(f.parameter ? [filterParameterSpec(f, n)] : []),
        ];
        for (const candidate of bound) {
          if (!reads.has(candidate.name) || has(declaredBy, candidate.name)) {
            continue;
          }
          // A read that may not be one never makes the end of a pair refusable. An end that only such a read names is declared with the
          // default that its pair gives it. With none, the end of a pair is declared with no default of its own, which gives it NOW(), once
          // nothing else declares it, and so is an end that pairs give different defaults (see the candidates below). The parameter of a
          // Time filter has no such exemption: with no default it is declared as it is for any read, and refused below when nothing here
          // sets it, as it was before the filter was scoped to sheets.
          if (
            !firm.has(candidate.name) &&
            candidate.defaultExpression === undefined &&
            pair &&
            (candidate.name === pair.min || candidate.name === pair.max)
          ) {
            if (!nowEnds.has(candidate.name)) {
              nowEnds.set(candidate.name, {
                spec: candidate,
                from: locate(f, n),
              });
            }
            continue;
          }
          const list = candidates.get(candidate.name) ?? [];
          list.push({ ...binderOf(f, n, candidate.name), spec: candidate });
          candidates.set(candidate.name, list);
        }
      }
    }
    // The ends that a filter that reaches no sheet of this dashboard declares here: each exists because something here reads it, so each
    // has to be settable here, as it was before the filter was scoped to sheets (see the check of settable ends below).
    const fallbackEnds = new Set<string>();
    for (const [end, list] of candidates) {
      // Pairs that reach no sheet of this dashboard give an end different defaults, and only a read that may not be one names it: no one
      // default is this dashboard's own, since a conflict between declarations is one of filters that write on the dashboard, and none of
      // these does. Nothing is refused for that read. The end is declared as an end that its pairs give no default is, with none, which
      // gives it NOW(), and it is not a fallback end, so it is not asked to be settable. A read that is certain keeps the refusal below,
      // and so does a filter that is not a pair: the parameter of a Time filter has no such exemption.
      if (
        !firm.has(end) &&
        list.every((c) => c.kind === FilterType.TIME_RANGE) &&
        list.some((c) => differingFields(list[0].spec, c.spec, sources).length > 0)
      ) {
        for (const c of list) {
          declare(
            { ...c.spec, defaultExpression: undefined, defaultDataset: undefined },
            c.from,
            true,
          );
        }
        continue;
      }
      fallbackEnds.add(end);
      for (const other of list.slice(1)) {
        const differing = differingFields(list[0].spec, other.spec, sources);
        if (differing.length) {
          const reading = readingOf(reads.get(end) ?? [], firm.get(end));
          // What the advice asks for passes the type check of every filter in `list`: one declaration, or, when no one type fits them all,
          // each way that it offers (declarationAdvice). A filter that binds the end and is not in it is a pair whose end only a read that
          // may not be one names, and with no read that is certain no filter here is checked against a declaration of the end.
          const advice = declarationAdvice(end, list);
          throw new Error(
            `Dashboard '${name}': parameter '${end}' is declared by ${list[0].from} and by ${other.from} with different specs (${differing.join(', ')}), and ${reading}; ${advice.text}`,
          );
        }
      }
      list.forEach((c) => declare(c.spec, c.from, true));
    }
    // An end that only a read that may not be one names is not a fallback end: nothing here has to set it, and its default is the one
    // that it was declared with.
    for (const [end, now] of nowEnds) {
      if (!candidates.has(end)) {
        declare(now.spec, now.from, true);
      }
    }
    parameters = paramSpecs.map((p) => ParamBuilder.declaration(p, sources));
    parameterNames = emittedParameterNames(parameters);
    this.checkRollingDateDefaults(name, parameters, specs, paramSpecs);
    CalcFields.checkParameters(calcFields, [...parameterNames], name);
    const columnConfigurations: ColumnConfiguration[] = [];
    for (const n of names) {
      for (const c of [...specs[n].columns, ...specs[n].calculatedFields]) {
        if (c.format) {
          // by raw name: the column the definition references
          columnConfigurations.push(
            Formats.columnConfiguration(c.name, specs[n].identifier, c.format),
          );
        }
      }
    }
    // Controls onto the sheets, a control-layout element that names no control refused, then the cross-dashboard control checks.
    // Every sheet's filter control ids are read first, so a parameter control on an earlier sheet meets one on a later sheet.
    const filterControlSheets: Record<string, string> = {};
    for (const key of Object.keys(sheets)) {
      for (const fc of filters.sheetControls[key] ?? []) {
        const id = filterControlIdOf(fc);
        if (id) {
          filterControlSheets[id] = key;
        }
      }
    }
    const seenParamControls: Record<string, SeenControl> = {};
    const finalSheets: SheetDefinition[] = [];
    for (const [key, sheet] of Object.entries(sheets)) {
      const def = labeled[key];
      const filterControls = filters.sheetControls[key] ?? [];
      const added = filters.sheetParameterControls[key] ?? [];
      const parameterControls = [...added, ...(sheet.parameterControls ?? [])];
      const valid = new Set<string>(
        [
          ...filterControls.map(filterControlIdOf),
          ...parameterControls.map((c) => controlIdOf(c).id),
        ].filter((x): x is string => !!x),
      );
      for (const [index, pc] of parameterControls.entries()) {
        const { id, param } = controlIdOf(pc);
        if (!id) {
          continue;
        }
        if (has(filterControlSheets, id)) {
          const where =
            filterControlSheets[id] === key
              ? 'on the same sheet'
              : `on sheet '${filterControlSheets[id]}'`;
          throw new Error(
            `Dashboard '${name}': parameter control id '${id}' on sheet '${key}' is also a filter control id ${where}; the service rejects a control id used twice.`,
          );
        }
        // The controls the family builder adds come first in the list, so one at or past that many is one the sheet declares itself, and
        // such a control repeats one when the list of the family builder's controls for this sheet holds one that reads its parameter, and
        // that control is the one whose id a text that drops this one names for the sheet's control layout.
        const current = seenControl(key, pc, index >= added.length, added);
        if (has(seenParamControls, id)) {
          const prior = seenParamControls[id];
          // two controls that the family builder adds, whose parameters' generated ids are both this id: the fix is a name, not an id
          if (
            !prior.declared &&
            !current.declared &&
            prior.param !== undefined &&
            param !== undefined &&
            prior.param !== param &&
            id === ParamBuilder.controlId(prior.param, prior.sheet) &&
            id === ParamBuilder.controlId(param, key)
          ) {
            throw new Error(
              `Dashboard '${name}': parameter control id '${id}' is produced by parameter '${prior.param}' on sheet '${prior.sheet}' and by parameter '${param}' on ${onSheet(prior.sheet, key)}: ${RENAME_ADVICE}`,
            );
          }
          // Every other control that holds the id is classed as this one is: a duplicate is dropped, one control keeps the id, and any
          // other declared control gets an id of its own. The loop refuses at the second control that holds an id, so the first control
          // is the only other holder before this one, any more on this sheet are after it (`later`), and the controls on the sheets that
          // the loop has not reached (`rest`) are listed as it would meet them: the family builder's first, then the declared ones.
          const holder = (c: ParameterControlStruct, i: number): SeenControl =>
            seenControl(key, c, i >= added.length, added);
          const later = parameterControls.flatMap((c, i) =>
            i > index && controlIdOf(c).id === id ? [holder(c, i)] : [],
          );
          const sheetKeys = Object.keys(sheets);
          const rest = sheetKeys.slice(sheetKeys.indexOf(key) + 1).flatMap((other) => {
            const addedThere = filters.sheetParameterControls[other] ?? [];
            const controlsThere = [...addedThere, ...(sheets[other].parameterControls ?? [])];
            return controlsThere.flatMap((c, i) =>
              controlIdOf(c).id === id
                ? [seenControl(other, c, i >= addedThere.length, addedThere)]
                : [],
            );
          });
          // The controls on the sheets other than `from` that hold an id: the family builder's parameter and filter controls and the
          // declared ones.
          const heldElsewhere = (held: string, from: string): number => {
            let count = 0;
            for (const [other, otherSheet] of Object.entries(sheets)) {
              if (other !== from) {
                const ids = [
                  ...(filters.sheetParameterControls[other] ?? []).map((c) => controlIdOf(c).id),
                  ...(otherSheet.parameterControls ?? []).map((c) => controlIdOf(c).id),
                  ...(filters.sheetControls[other] ?? []).map(filterControlIdOf),
                ];
                count += ids.filter((x) => x === held).length;
              }
            }
            return count;
          };
          // Another key for a sheet moves the id of every control that the family builder adds on it, its filter controls too, whose ids
          // carry the sheet key as a generated parameter control's id does, and not the id of one that the sheet declares: the controls that
          // the sheet declares under one of those ids are classed as the others are, and the id is held on another sheet too when the
          // source of the family builder's control reaches that sheet as well (the default scope of a parameter or a filter). The text reads
          // them for the sheet of the second control and for each later sheet that it gives another key.
          const keptOn = (forSheet: string): KeptId[] => {
            const addedThere = filters.sheetParameterControls[forSheet] ?? [];
            const controlsThere = [...addedThere, ...(sheets[forSheet].parameterControls ?? [])];
            const keptOf = (
              held: string | undefined,
              filter: boolean,
              reads?: string,
            ): KeptId[] => {
              const holders =
                held === undefined
                  ? []
                  : controlsThere.flatMap((c, i) =>
                      i >= addedThere.length && controlIdOf(c).id === held
                        ? [seenControl(forSheet, c, true, addedThere)]
                        : [],
                    );
              return held !== undefined && holders.length > 0
                ? [
                    {
                      id: held,
                      param: reads,
                      filter,
                      elsewhere: heldElsewhere(held, forSheet) > 0,
                      holders,
                    },
                  ]
                : [];
            };
            return [
              ...addedThere.map(controlIdOf).flatMap((c) => keptOf(c.id, false, c.param)),
              ...(filters.sheetControls[forSheet] ?? [])
                .map(filterControlIdOf)
                .flatMap((fid) => keptOf(fid, true)),
            ];
          };
          throw new Error(
            `Dashboard '${name}': parameter control id '${id}' is used on sheet '${prior.sheet}' and again on ${onSheet(prior.sheet, key)}; the service rejects a repeated ParameterControlId. ${repeatedControlAdvice(id, prior, current, later, rest, keptOn)}`,
          );
        }
        seenParamControls[id] = current;
        if (param && !parameterNames.has(param)) {
          throw new Error(
            `Dashboard '${name}': sheet '${key}' control '${id}' reads parameter '${param}', which the dashboard does not declare (declared: ${JSON.stringify([...parameterNames].sort())}).`,
          );
        }
      }
      const layouts = (sheet.sheetControlLayouts ?? []).filter((l) => {
        const grid = l.configuration.gridLayout;
        if (!grid) {
          throw new Error(
            `Dashboard '${name}': sheet '${key}' has a control layout that is not a grid layout; only a grid layout can place controls here`,
          );
        }
        const orphans = grid.elements.map((e) => e.elementId).filter((id) => !valid.has(id));
        if (orphans.length) {
          throw new Error(
            `Dashboard '${name}': the control layout of sheet '${key}' places ${orphans.map((o) => `'${o}'`).join(', ')}, which ${orphans.length === 1 ? 'is' : 'are'} no control on that sheet (its controls: ${JSON.stringify([...valid].sort())}); name a control the sheet has, or remove the element`,
          );
        }
        return grid.elements.length > 0;
      });
      finalSheets.push({
        ...def,
        filterControls: filterControls.length ? filterControls : undefined,
        parameterControls: parameterControls.length ? parameterControls : undefined,
        sheetControlLayouts: layouts.length ? layouts : undefined,
      });
    }
    // A parameter-bound filter writes no control of its own, so the parameter must be set by something: a control on
    // some sheet (the filter's own, another filter's, or a declared parameter's) or a default of its own.
    const controlled = new Set(
      Object.values(seenParamControls)
        .map((c) => c.param)
        .filter((p): p is string => p !== undefined),
    );
    for (const n of names) {
      for (const f of specs[n].filters) {
        // The parameters a filter reads: its `parameter`, and the two ends of a TimeRange filter bound to a pair, each end with the
        // member that gives it a default.
        const pair = timeRangeParameterPair(f);
        for (const [bound, defaultMember] of [
          [f.parameter, undefined],
          [pair?.min, 'rangeMinDefaultExpression'],
          [pair?.max, 'rangeMaxDefaultExpression'],
        ] as const) {
          if (!bound || controlled.has(bound)) {
            continue;
          }
          // A filter that reaches no sheet of this dashboard writes nothing here and is set by nothing here, so it is not refused for
          // a parameter nothing can set: the dashboards it reaches are. What it does here is give an end that something here reads
          // its declaration, and that end has to be settable here, as it was before the filter was scoped to sheets. An end that a
          // declaration of the dashboard or of a dataset governs is that declaration's own, and what the declaration leaves unset is
          // its business here, as it is on a dashboard that holds no such filter.
          if (!reaches(f) && !fallbackEnds.has(bound)) {
            continue;
          }
          // An end that an action on this dashboard sets is settable here as a control would make it, whether or not the filter
          // reaches the dashboard.
          if (setByActions.has(bound)) {
            continue;
          }
          const p = paramSpecs.find((x) => x.name === bound);
          if (p === undefined || !declaresDefault(p)) {
            if (!reaches(f)) {
              // This dashboard reads an end that only filters that write nowhere on it declare, and nothing sets it. The filter's
              // picker lands only on the sheets it names, which this dashboard does not have, so advising a control on the filter cannot
              // help here: the advice is what works on this dashboard, a declaration of the parameter here with a control or a default,
              // an action that sets it, or a default on the filter, which the declaration it makes here then carries (the same default
              // on every filter that binds it, when several do). A Time filter binds one parameter and has no end, so its advice names
              // that parameter; an end belongs to a pair. Each way offered works when it is followed, for the kind of the filter. A
              // filter that needs a type of its parameter (Time and TimeRange a DATETIME one, Numeric an Integer or a Decimal one;
              // PARAMETER_TYPES_FOR_FILTER) is asked for a declaration of that type, since a declaration that names none is a STRING
              // one, which the next build refuses: an author who follows the advice is not refused for the type next. A default on
              // the filter is offered only where its kind passes one on to the declaration it makes here: a Time filter's
              // defaultExpression and a pair's member for its end, and not for a Category or Numeric filter, whose declaration takes
              // none, so that setting one changes nothing. A `${name}` in a text may not be a read at all, and a read under a disabled
              // action or filter group is not certain to happen, so a reader of either kind may read the parameter, and one that reads
              // it for certain reads it: the refusal says which is which.
              const readers = reads.get(bound) ?? [];
              const reading = firm.has(bound)
                ? readingOf(readers, firm.get(bound))
                : `${listNames(readers)} may read it`;
              const kind = f.filterType ?? FilterType.CATEGORY;
              const needed = Object.hasOwn(PARAMETER_TYPES_FOR_FILTER, kind)
                ? PARAMETER_TYPES_FOR_FILTER[kind]
                : undefined;
              const typeNote = needed === undefined ? '' : asType(needed);
              const fix = undefaulted.has(bound)
                ? undefined
                : (binders.get(bound) ?? 0) > 1
                  ? 'give every filter that binds it the same default other than a MIN or MAX of a column'
                  : defaultMember === undefined
                    ? 'set defaultExpression to give the parameter a default'
                    : `set ${defaultMember} to give the end a default`;
              const ways = [
                `Declare the parameter on dashboard '${name}'${typeNote} with a control (ParameterSpec.control) or a default`,
                'add an action that sets it',
                ...(fix === undefined ? [] : [fix]),
              ];
              const advice =
                ways.length === 2
                  ? `${ways[0]}, or ${ways[1]}`
                  : `${ways[0]}, ${ways[1]}, or ${ways[2]}`;
              // A filter that has no control has no picker to say anything of.
              const notReached =
                f.control === undefined
                  ? 'The filter reaches no sheet of this dashboard.'
                  : 'The filter reaches no sheet of this dashboard, so a control on the filter does not count: its picker lands only on sheets that this dashboard does not have.';
              throw new Error(
                `Dashboard '${name}': ${locate(f, n)} is bound to parameter '${bound}', which has no control, no action that sets it and no default, so nothing can set it, and ${reading}. ${notReached} ${advice}.`,
              );
            }
            // Where an end's default comes from decides what to ask for, and each option offered works when it is followed. An end that
            // several filters bind is one declaration they must make alike, so a control or a default on one of them is refused by the
            // next check: the parameter is declared once instead, or every filter carries the same control or default. That holds
            // whichever of the filters this check reaches first, a Time filter that has no default member among them. A default read from
            // a column (MIN or MAX) is declared with the dataset it reads, so two filters on different datasets cannot share one. A
            // parameter that a dashboard or a dataset declares takes its default from that declaration, so each declaration is what
            // needs one, the same on every declaration when several declare it alike. A default member that a filter whose pair reaches
            // the dashboard sets for such an end has been taken by the declaration above, so what is refused here is an end whose
            // filters set none. An end that one filter alone declares takes its default from that filter's own member. Each way the
            // text offers is one that builds: an action on the dashboard that sets the parameter settles it as a control does.
            // A filter that carries a control, with controlSheets leaving out every sheet it applies to, has its control on no sheet:
            // asking for a control it already has cannot work, so the refusal names controlSheets as the cause. A filter is named
            // as the other refusals name it, by its column, its title or its first mapped column, never by `undefined`.
            const appliesTo = resolveSheets(f.sheets, sheetIds).filter((s) => has(sheetIds, s));
            const controlOffEverySheet =
              f.control !== undefined &&
              f.controlSheets !== undefined &&
              appliesTo.length > 0 &&
              !appliesTo.some((s) => f.controlSheets!.includes(s));
            const giveControl = controlOffEverySheet
              ? "Name a sheet that the filter applies to in controlSheets (it keeps the filter's control off every sheet)"
              : 'Give the filter a control';
            // A filter that applies to no sheet of this dashboard (it names only the generated overview, or the overview and sheets the
            // dashboard lacks) has no sheet for a control of its own, since the overview takes none: the refusal asks for no control on the
            // filter then, and offers a default, or a control on a declaration.
            const lead = appliesTo.length === 0 ? '' : `${giveControl}, `;
            const declaration = has(declaredBy, bound) ? declaredBy[bound] : undefined;
            // A parameter that a filter binds must have the type that the filter's kind takes (PARAMETER_TYPES_FOR_FILTER: a DATETIME one
            // for a Time or a TimeRange filter, and so for the end of a pair, an Integer or a Decimal one for a Numeric filter;
            // requireParameterType refuses any other), and a declaration is a STRING one unless it says otherwise
            // (`ParameterSpec.paramType`), so the advice that asks for a declaration names the type: an author who follows it as written is
            // not refused for the type next. A Numeric filter's own declaration takes no default (filterParameterSpec), so where that
            // declaration is the parameter's, the default that the filter is asked for is one of a declaration of the type. A filter of any
            // kind but Time gives the parameter that it binds no default of its own, so where one binds it, the filters are not asked for
            // the same default. The advice for an end that a source declares already asks to change that declaration, whose type was
            // checked before this point.
            const filterKind = f.filterType ?? FilterType.CATEGORY;
            const filterTypes = Object.hasOwn(PARAMETER_TYPES_FOR_FILTER, filterKind)
              ? PARAMETER_TYPES_FOR_FILTER[filterKind]
              : undefined;
            const declaredAs = filterTypes === undefined ? '' : asType(filterTypes);
            const declareWithControl = `declare the parameter${declaredAs} with a control (ParameterSpec.control)`;
            const addAction = 'add an action that sets it';
            let options =
              filterKind === FilterType.NUMERIC && declaration?.synthesized
                ? `${lead}${declareWithControl} or a default, or ${addAction}`
                : `${lead}${declareWithControl}, ${addAction}, or give the parameter a default`;
            if (declaration?.synthesized && declaration.feeders > 1) {
              const declareOnce =
                declaredAs === ''
                  ? 'Declare the parameter once, with a control (ParameterSpec.control) or a default'
                  : `Declare the parameter once,${declaredAs}, with a control (ParameterSpec.control) or a default`;
              const undefaultedBound = undefaulted.has(bound);
              options = controlOffEverySheet
                ? undefaultedBound
                  ? `${declareOnce}, or ${addAction} (controlSheets keeps this filter's control off every sheet, so a control on every filter would not set the parameter)`
                  : `${declareOnce}, ${addAction}, or give every filter that binds it the same default other than a MIN or MAX of a column (controlSheets keeps this filter's control off every sheet, so a control on every filter would not set the parameter)`
                : undefaultedBound
                  ? `${declareOnce}, ${addAction}, or give every filter that binds it the same control`
                  : `${declareOnce}, ${addAction}, or give every filter that binds it the same control or the same default other than a MIN or MAX of a column`;
            } else if (defaultMember !== undefined && declaration !== undefined) {
              if (!declaration.synthesized) {
                const several = declaration.declarers.length > 1;
                const why = `${listNames(declaration.declarers)} ${several ? 'declare' : 'declares'} the end`;
                options = several
                  ? `${lead}give every declaration of the parameter the same control (ParameterSpec.control), ${addAction}, or give every declaration of '${bound}' the same default (${why})`
                  : `${lead}declare the parameter with a control (ParameterSpec.control), ${addAction}, or give the declaration of '${bound}' a default (${why})`;
              } else {
                options = `${lead}${declareWithControl}, ${addAction}, or set ${defaultMember} to give the end a default`;
              }
            } else if (
              defaultMember === undefined &&
              declaration?.synthesized &&
              f.filterType === FilterType.TIME
            ) {
              // A Time filter that alone makes the parameter gives it its default through its own defaultExpression, as a pair does
              // through the member of its end, and the text names it in the same way.
              options = `${lead}${declareWithControl}, ${addAction}, or set defaultExpression to give the parameter a default`;
            }
            if (lead === '') {
              options = options.charAt(0).toUpperCase() + options.slice(1);
            }
            throw new Error(
              `Dashboard '${name}': the filter on '${filterLocator(f)}' of dataset '${n}' is bound to parameter '${bound}', which has no control, no action that sets it and no default, so nothing can set it and the filter would never change. ${options}.`,
            );
          }
        }
      }
    }
    const definition: DashboardVersionDefinition = {
      dataSetIdentifierDeclarations: names.map((n) => ({
        identifier: specs[n].identifier,
        dataSetArn: options.dataSetArns?.[n] ?? `\${cfq:dataset:${specs[n].identifier}}`,
      })),
      sheets: finalSheets,
      filterGroups: filterGroups.length ? filterGroups : undefined,
      parameterDeclarations: parameters.length ? parameters : undefined,
      calculatedFields: calcFields.length ? calcFields : undefined,
      columnConfigurations: columnConfigurations.length ? columnConfigurations : undefined,
    };
    return {
      name,
      definition,
      formulaPayload: payload,
      formulaFileName,
      sheets: Object.values(sheets),
    };
  }
  /** Every dashboard the family declares, one output each, in the sorted order of `dashboardNames`, `options` reaching every buildDashboard call. Each build works on its own dataset copies, so the outputs are independent of their order. Named toDashboards, never build: jsii forbids a member named build, JSII5016. */
  public toDashboards(options: FamilyDashboardOptions = {}): FamilyDashboardOutput[] {
    return this.dashboardNames.map((n) => this.buildDashboard(n, options));
  }

  /**
   * A dashboard field is emitted under its name, so the name must be new: not another dashboard field's, and not a column,
   * joined column, dataset calculated field or analysis-level calculated field of the dataset it resolves to (that dataset
   * emits the name already, and `field(name)` would find the column while the definition shipped the field). A field that
   * reads its own name is reported as that, unless the name is already taken, when the taken name is the cause: the
   * `{name}` it reads is then the dataset's field. A name two fields put on different datasets is refused earlier, by
   * checkRepeatedDashboardFields. Every offender is named in one error.
   */
  private checkDashboardFieldNames(
    dashboardName: string,
    spec: DashboardSpec,
    view: DatasetsView,
    calcDs: Record<string, string>,
  ): void {
    const problems: string[] = [];
    const seen = new Set<string>();
    for (const cf of spec.calculatedFields) {
      const ds = view[calcDs[cf.name]];
      const reads = ExpressionTokens.columnReferences(cf.expression).includes(cf.name);
      const readsNote = reads
        ? ` (its expression reads {${escapeName(cf.name)}}, which is that dataset's field, not the dashboard field itself)`
        : '';
      const ownsColumn = [...ds.columns, ...ds.joinedColumns, ...ds.datasetCalculatedFields].some(
        (c) => c.name === cf.name,
      );
      const ownsField = ds.calculatedFields.some((c) => c.name === cf.name);
      if (ownsColumn) {
        problems.push(
          `'${cf.name}' repeats the name of an output column of dataset '${ds.name}'${readsNote}`,
        );
      } else if (ownsField) {
        problems.push(
          `'${cf.name}' repeats the name of a calculated field of dataset '${ds.name}'${readsNote}`,
        );
      } else if (reads) {
        problems.push(
          `'${cf.name}' reads itself ({${escapeName(cf.name)}}); a field cannot read its own value, so read a column or another field`,
        );
      }
      const key = JSON.stringify([cf.name, ds.name]);
      if (seen.has(key)) {
        problems.push(`'${cf.name}' is declared more than once on dataset '${ds.name}'`);
      }
      seen.add(key);
    }
    if (problems.length) {
      throw new Error(
        `Dashboard '${dashboardName}': ${problems.length} calculated field(s) cannot be emitted under their name: ${problems.join('; ')}. A field is emitted under its name, so give it a name no column or other field of its dataset has.`,
      );
    }
  }

  /**
   * A dashboard-level field resolves its `{reference}`s against the dataset it belongs to (resolveCalcFieldDatasets): that
   * dataset's output names (columns, joined columns, dataset calculated fields), its calculated fields, and the dashboard's other
   * fields on the same dataset, each by NAME; a friendly name resolves nothing, and a field of another dataset resolves nothing.
   * DatasetDefinition.checkCalculatedFieldReferences covers the datasets' own fields only, so without this the dashboard's fields
   * were never checked and a bad reference shipped to the service. Runs before any sheet is generated.
   */
  private checkDashboardFieldReferences(
    dashboardName: string,
    spec: DashboardSpec,
    view: DatasetsView,
    calcDs: Record<string, string>,
  ): void {
    const problems: string[] = [];
    for (const cf of spec.calculatedFields) {
      const ds = view[calcDs[cf.name]];
      const available = new Set(
        [
          ...ds.columns,
          ...ds.joinedColumns,
          ...ds.datasetCalculatedFields,
          ...ds.calculatedFields,
        ].map((c) => c.name),
      );
      for (const other of spec.calculatedFields) {
        if (other.name !== cf.name && calcDs[other.name] === calcDs[cf.name]) {
          available.add(other.name);
        }
      }
      const bad = [
        ...new Set(
          ExpressionTokens.columnReferences(cf.expression).filter((r) => !available.has(r)),
        ),
      ];
      if (bad.length) {
        problems.push(`'${cf.name}' reads ${bad.map((b) => `{${escapeName(b)}}`).join(', ')}`);
      }
    }
    if (problems.length) {
      throw new Error(
        `Dashboard '${dashboardName}': ${problems.length} calculated field(s) read a reference its dataset cannot resolve: ${problems.join('; ')}. A dashboard field resolves references against the dataset it belongs to: its output columns, its calculated fields and the dashboard's other fields on it, each by name (never a friendly name, which is a display label).`,
      );
    }
  }

  /** A MIN({column}) or MAX({column}) default must name exactly one of the dashboard's datasets (by identifier or name) and one of that dataset's own output columns; a calculated field of the analysis is refused, as the service refuses it at creation. */
  private checkRollingDateDefaults(
    dashboardName: string,
    parameters: ParameterDeclaration[],
    specs: Record<string, DatasetSpec>,
    paramSpecs: ParameterSpec[],
  ): void {
    const problems: string[] = [];
    for (const p of parameters) {
      const decl = p.dateTimeParameterDeclaration;
      const rolling = decl?.defaultValues?.rollingDate;
      const column = rolling ? RollingDate.column(rolling.expression) : undefined;
      if (!decl || !rolling || column === undefined) {
        continue;
      }
      // the declaration already holds an identifier, so it is matched against identifiers only; the message names the value the user wrote
      const written =
        paramSpecs.find((s) => s.name === decl.name)?.defaultDataset ?? rolling.dataSetIdentifier;
      const matches = rolling.dataSetIdentifier
        ? Object.keys(specs).filter((n) => specs[n].identifier === rolling.dataSetIdentifier)
        : [];
      if (matches.length !== 1) {
        const where = matches.length
          ? `matches ${matches.length} of the dashboard's datasets by name or identifier: ${this.describeMatches(rolling.dataSetIdentifier!, matches)}`
          : `is not one of the dashboard's datasets ${JSON.stringify(Object.keys(specs).sort())}`;
        problems.push(
          `parameter '${decl.name}' defaults to '${rolling.expression}' of dataset '${written}', which ${where}`,
        );
        continue;
      }
      const ds = specs[matches[0]];
      // the dataset's output names are its raw names
      const own = new Set([
        ...ds.columns.map((c) => c.name),
        ...ds.joinedColumns.map((c) => c.name),
        ...ds.datasetCalculatedFields.map((c) => c.name),
      ]);
      if (!own.has(column)) {
        problems.push(
          `parameter '${decl.name}' defaults to '${rolling.expression}', and '${column}' is not a column of dataset '${matches[0]}' (a rolling date reads the dataset's own columns, never a calculated field of the analysis)`,
        );
      }
    }
    if (problems.length) {
      throw new Error(
        `Dashboard '${dashboardName}': the service refuses a MIN({column}) or MAX({column}) default whose dataset or column it cannot find: ${problems.join('; ')}.`,
      );
    }
  }
}
