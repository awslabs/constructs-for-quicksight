// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'node:crypto';
import type { Construct } from 'constructs';
import type {
  ColumnGroup,
  DatasetParameter,
  DataSetUsageConfiguration,
  FieldFolder,
  IngestionWaitPolicy,
  InputColumn,
  PhysicalTable,
} from '../generated';
import { DataPrepChecks, DataPrepVersion } from '../dataprep';
import { simulatorWithSchemaExplanation } from '../dataprep/simulator';
import type { DataPrepRefusal, IDataPrep, ParentDataSet, SimulationResult } from '../dataprep';
import { DataPrepStepError, DataSetPropsError } from '../errors';
import type { ColumnSchema, QsType, RuleFinding, TableSchema } from '../types';
import { datasetPlaceholder, judgeArnOfKind, trailingResourceId } from './arn';
import type { DataSource } from './data-source';
import type { ResolvedDataSetDeclaration } from './definition-resource';
import { charLength, CliOperation, QuickSightResource, ResourceType } from './resource';
import type { QuickSightResourceProps } from './resource';
import { applyApiShape, MapKeys, toApiJson } from './serialize';

/**
 * InputColumn.Id: a name made of [0-9a-zA-Z-] and at most 64 characters is its own Id. Any other name is the name with every
 * character outside that set replaced by `-` (cut to 55 characters), a dash and 8 hex of the sha256 of the ORIGINAL name, so
 * the replacement alone never decides an Id: `order_id`, `order-id` and `order id` get three Ids, two non-ASCII names of one
 * length get two, and two long names that differ only in punctuation stay distinct. The result is at most 64 characters. Every
 * v3 input column needs an Id; a body without a DataPrepConfiguration must not carry one, so only a v3 body writes it.
 */
export function columnId(name: string): string {
  const raw = name.replace(/[^0-9a-zA-Z-]/g, '-');
  // An empty name is no Id of its own (the API bounds an Id to at least 1 character): it takes the hashed form like any other
  // name that cannot stand for itself. The constructor refuses an empty column name before this is reached.
  if (raw === name && raw.length >= 1 && raw.length <= 64) {
    return raw;
  }
  return `${raw.slice(0, 55)}-${createHash('sha256').update(name).digest('hex').slice(0, 8)}`;
}

/**
 * A name cut to at most `count` UTF-16 units, dropping a high surrogate the cut left at the end (a lone one is written by
 * JSON.stringify as `\ud83d`). The name check and the service count units, and a cut by code points can double the length of a
 * name of astral characters, so the cut is by units; a cut of 63 units is under the bound whether the service counts units or
 * code points. Module-private: the barrel exports no module-level function.
 */
function cutUnits(name: string, count: number): string {
  if (name.length <= count) {
    return name;
  }
  const cut = name.slice(0, count);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/**
 * Refuses, by name, an arn that cannot be a data source arn but is compared as one, by the one rule every arn-typed value
 * shares (`judgeArnOfKind`): a value that is one whole token or one whole dynamic reference is left alone, since nothing about it
 * is known yet; any other value, plain or not, must be a QuickSight `datasource/<id>` arn, with the identity placeholders,
 * tokens or dynamic references in its slots. So a mistyped `...:dataset/W`, a stray `{{oops}}:datasource/W`, a URL, and another
 * service's arn that merely ends in `:datasource/W` are never read as "no id to compare, so no mismatch".
 */
function refuseNotDataSourceArn(path: string, member: string, arn: string): void {
  if (judgeArnOfKind(arn, 'datasource') === 'bad') {
    throw new Error(`${path}: ${member} ${arn} is not a data source arn`);
  }
}

/**
 * Whether two arns that are meant to name one data source differ. Both sides are first judged by the one arn shape, plain or
 * not (a value that is not a data source arn is refused by name). Two plain arns (no `${` and no `{{` anywhere) are then
 * compared whole. Once either side carries a CDK token, a dynamic reference or the app's identity placeholders, only the
 * anchored trailing `datasource/<id>` segment is compared, and only when both sides give a literal one: a side whose id holds a
 * token or a dynamic reference cannot be compared and does not differ. A partially tokenized arn with a literal id, the
 * `Stack.formatArn` shape, or a dynamic reference in the account slot, is compared by that id.
 */
function dataSourceArnsDiffer(
  path: string,
  raw: string,
  given: string,
  givenMember: string,
): boolean {
  const plain = (value: string): boolean => !value.includes('${') && !value.includes('{{');
  // Both sides are judged by shape first, plain or not: two plain arns of another service that spell the same text are not a
  // data source arn because they agree.
  refuseNotDataSourceArn(path, 'physicalTable dataSourceArn', raw);
  refuseNotDataSourceArn(path, givenMember, given);
  if (plain(raw) && plain(given)) {
    return raw !== given;
  }
  const rawId = trailingResourceId(raw, 'datasource');
  const givenId = trailingResourceId(given, 'datasource');
  return rawId !== undefined && givenId !== undefined && rawId !== givenId;
}

export interface DataSetProps extends QuickSightResourceProps {
  /** Display name, 1 to 128 characters. */
  readonly name: string;
  readonly dataSource?: DataSource;
  readonly dataSourceArn?: string;
  /** `SPICE` (default) or `DIRECT_QUERY`. Never inferred from anything else. */
  readonly importMode?: string;
  /** The physical table from an ORM adapter; renders a RelationalTable, or CustomSql when `sqlQuery` is set. */
  readonly table?: TableSchema;
  readonly schemaName?: string;
  readonly catalog?: string;
  readonly sqlQuery?: string;
  /** An explicit generated PhysicalTable instead of `table`. */
  readonly physicalTable?: PhysicalTable;
  readonly dataPrep?: IDataPrep;
  readonly datasetParameters?: DatasetParameter[];
  readonly fieldFolders?: { [name: string]: FieldFolder };
  readonly columnGroups?: ColumnGroup[];
  /** Default: block direct-query children of a SPICE dataset and imported children of a DIRECT_QUERY one. */
  readonly usageConfiguration?: DataSetUsageConfiguration;
  /** CloudFormation only. Default for SPICE: do not wait for ingestion. Omitted for DIRECT_QUERY. */
  readonly ingestionWaitPolicy?: IngestionWaitPolicy;
  readonly folderArns?: string[];
}

/**
 * The one member of a v2 chain that `simulate()` reads, as the chain class presents it: each join's right side, by its
 * physicalTableId and the columns its table carries. File-level and never re-exported, so it is outside the jsii surface.
 */
interface V2JoinsMember {
  readonly joins?: Array<{
    readonly right?: {
      readonly physicalTableId?: string;
      readonly table?: { readonly columns?: unknown[] };
    };
  }>;
}

/**
 * The three raw physical-table members whose column list this class reads, with the member the list is under and what the
 * refusal calls the table. The construction guard and `rawColumnList()` both read this one list, so a member added here is
 * guarded and read together. File-private and frozen: no importer can edit the list the guard trusts, so it is outside the jsii
 * surface and out of every other module's reach.
 */
const RAW_COLUMN_LISTS = Object.freeze([
  { member: 'relationalTable', field: 'inputColumns', what: 'the table' },
  { member: 'customSql', field: 'columns', what: "the query's result set" },
  { member: 's3Source', field: 'inputColumns', what: 'the file' },
] as const);

/**
 * What a DataSet's join refusal says after the table id for a right side with no columns: a DataSet gives the simulator no
 * schema but its own table, so the fix is in how the chain is built.
 */
const DATA_SET_RIGHT_SIDE_EXPLANATION =
  'its table carries no columns; rebuild the chain with DataPrepV2.fromSteps (or DataPrepV2.builder()) and a right table that carries its columns';

/** What it says when the right side is this DataSet's own physical table and that table has no columns. */
const DATA_SET_EMPTY_TABLE_EXPLANATION =
  "this DataSet's `table` carries no columns; give the table at least one column, or join a different table";

/**
 * The seven physical-table props a parent-only DataSet takes none of, in the order the one guard reads them; the first that is
 * set names the refusal. A file-level const the barrel never re-exports, like `columnId`, so it is outside the jsii surface.
 */
const PARENT_ONLY_REFUSED_PROPS = [
  'table',
  'physicalTable',
  'sqlQuery',
  'schemaName',
  'catalog',
  'dataSource',
  'dataSourceArn',
] as const;

export class DataSet extends QuickSightResource {
  public static readonly IMPORT_MODES: string[] = Object.freeze([
    'SPICE',
    'DIRECT_QUERY',
  ]) as string[];

  public readonly name: string;
  public readonly importMode: string;
  /**
   * The key of the one PhysicalTableMap entry this construct writes; annotated `: string`, never left to inference. The member
   * stays required (the struct's shape does not change per chain); on a parent-only DataSet it names no serialized table: the
   * serialized PhysicalTableMap is the empty map `{}` with no entry under this id, the construct passes no inputSource, and the
   * value is unused there.
   */
  public readonly physicalTableId: string = 'main';
  private readonly props: DataSetProps;
  /**
   * The v3 parents bound through `ParentDataSet.dataSet`, by source table id; empty for v2. The public `boundParents()` is built
   * from it. A Map, never a plain object indexed by the id: `constructor` and `toString` pass the source table id rule and
   * would read Object.prototype members from a plain object, and `__proto__` would set its prototype.
   */
  private readonly boundParentsById: Map<string, DataSet>;
  /**
   * True for a parent-only DataSet: a v3 chain whose SourceTableMap holds only parent sources (no PhysicalTableId source, read
   * structurally from the chain's `sources`). Such a DataSet takes no `table`, `physicalTable`, `dataSource` or
   * `dataSourceArn` (a given one is refused, see the constructor), is exempt from `dataPrep requires table`, writes
   * `PhysicalTableMap: {}` (an empty map, never an absent member), and is simulated over an empty TableSchema with no
   * inputSource.
   */
  private readonly parentOnly: boolean;
  /**
   * The one simulation of this construct's chain, run by whichever of validate(), outputColumns() or the dataPrepRefusal getter
   * comes first and memoized for the other two. The table it reads is the copy taken at construction, so a change the caller makes
   * to its own table object afterwards cannot make the memoized result stale; the chain object (`dataPrep`) and the construct
   * references are the caller's and are kept by reference, so a chain changed after the first simulation is not re-read. No call
   * order is a correctness dependency.
   */
  private simulation?: SimulationResult;
  /** The `folderArns` the constructor checked, copied, and the ones a create request and the template carry. */
  private readonly checkedFolderArns: readonly string[] | undefined;

  constructor(scope: Construct, id: string, props: DataSetProps) {
    super(scope, id, ResourceType.DATA_SET, props);
    // Every refusal below goes through `_refuse`, so a refused construction leaves no node in the tree.
    const p = this.node.path;
    // Every data prop the construct checks or renders is copied BEFORE any check reads it and the copies are what every later
    // read sees, so a column pushed or an arn changed on the caller's object after construction changes neither what was checked
    // nor what is rendered. The construct references (`dataSource`, the chain in `dataPrep`) are kept by reference, as Topic's
    // entries keep theirs; the scalars need no copy and `folderArns` is copied below.
    const checked: DataSetProps = {
      ...props,
      table: this._snapshot('table', props.table) as TableSchema | undefined,
      physicalTable: this._snapshot('physicalTable', props.physicalTable) as
        PhysicalTable | undefined,
      datasetParameters: this._snapshot('datasetParameters', props.datasetParameters) as
        DatasetParameter[] | undefined,
      fieldFolders: this._snapshot('fieldFolders', props.fieldFolders) as
        { [name: string]: FieldFolder } | undefined,
      columnGroups: this._snapshot('columnGroups', props.columnGroups) as ColumnGroup[] | undefined,
      usageConfiguration: this._snapshot('usageConfiguration', props.usageConfiguration) as
        DataSetUsageConfiguration | undefined,
      ingestionWaitPolicy: this._snapshot('ingestionWaitPolicy', props.ingestionWaitPolicy) as
        IngestionWaitPolicy | undefined,
    };
    // `typeof` first, as DataSource does: a JavaScript or jsii caller that omits `name` gets the one name text, not a TypeError
    // that would leave the node in the tree.
    if (
      typeof checked.name !== 'string' ||
      checked.name.length < 1 ||
      charLength(checked.name) > 128
    ) {
      this._refuse(new Error(`${p}: name must be 1 to 128 characters`));
    }
    const mode = checked.importMode ?? 'SPICE';
    if (!DataSet.IMPORT_MODES.includes(mode)) {
      this._refuse(new Error(`${p}: importMode must be SPICE or DIRECT_QUERY, got "${mode}"`));
    }
    // A direct-query data set has no ingestion, so an ingestion wait policy given with it would be dropped without a word.
    if (checked.ingestionWaitPolicy !== undefined && mode === 'DIRECT_QUERY') {
      this._refuse(
        new Error(
          `${p}: ingestionWaitPolicy needs importMode SPICE; a DIRECT_QUERY data set has no ingestion`,
        ),
      );
    }
    // An empty array would be written as an empty `FolderArns` member in the request and the template: refused by name, with
    // the shape of every entry. The CreateDataSet page says FolderArns: "Maximum number of 1 item"
    // (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateDataSet.html), so a second arn is refused.
    this._refuseOptionalArray('folderArns', checked.folderArns, 1, 'folder arn');
    // The bound parents are read from the v3 chain's `parentDataSets` (a jsii-visible member of the chain class; the IDataPrep
    // interface has no such member, so the read is structural and v2, which has none, binds nothing). An entry with dataSet is a
    // binding by SOURCE TABLE ID; one with dataSetArn is external and binds nothing. A parent's inputColumns are no concern of
    // this constructor: the builder settled them when the parent was added. The chain's `sources` (the SourceTableMap) is read
    // the same way to tell a parent-only chain (every source a parent, no physicalTableId) from one with a physical source.
    const v3 =
      checked.dataPrep?.version === DataPrepVersion.V3
        ? (checked.dataPrep as unknown as {
            parentDataSets?: { [sourceTableId: string]: ParentDataSet };
            sources?: { [sourceTableId: string]: { physicalTableId?: string } };
          })
        : undefined;
    const parents = v3?.parentDataSets ?? {};
    // A source entry that is not a plain object has no `physicalTableId` to read: the read below would throw a bare TypeError
    // outside `_refuse` and leave the half-built node in the tree. `{}` is a valid source (a parent-only chain's), so only a
    // null, a non-object and an array are refused.
    for (const [sourceTableId, source] of Object.entries(v3?.sources ?? {})) {
      if (source === null || typeof source !== 'object' || Array.isArray(source)) {
        this._refuse(new Error(`${p}: dataPrep sources["${sourceTableId}"] must be an object`));
      }
    }
    const sourceTables = Object.values(v3?.sources ?? {});
    const parentOnly =
      v3 !== undefined &&
      sourceTables.length > 0 &&
      sourceTables.every((s) => s.physicalTableId === undefined);
    // ONE guard, placed before the sqlQuery rule, reads the seven physical-table props in a fixed order and refuses the first
    // that is set, so the text names one prop deterministically. A parent-only chain has no physical source for a schema, a
    // query or a data source to bind to, so any of them would be judged by nothing (its empty PhysicalTableMap carries no
    // DataSourceArn either, so a data source would be accepted and ignored). The exactly-one rules below are not applied to a
    // parent-only DataSet, which is built with none of the seven.
    if (parentOnly) {
      const refusedProp = PARENT_ONLY_REFUSED_PROPS.find((prop) => checked[prop] !== undefined);
      if (refusedProp !== undefined) {
        this._refuse(
          new DataSetPropsError(p, `${p}: a parent-only dataPrep takes no ${refusedProp}`),
        );
      }
    }
    if (
      !parentOnly &&
      (checked.dataSource === undefined) === (checked.dataSourceArn === undefined)
    ) {
      this._refuse(new Error(`${p}: exactly one of dataSource or dataSourceArn is required`));
    }
    // A data source, when given, is a DataSource construct: any other value (an empty object, a Theme, a DataSet) would draw a
    // TypeError from the comparison below, or be written as a DataSourceArn.
    const dataSource = checked.dataSource as unknown;
    if (
      dataSource !== undefined &&
      (!QuickSightResource.isQuickSightResource(dataSource) ||
        (dataSource as QuickSightResource).resourceType !== ResourceType.DATA_SOURCE)
    ) {
      this._refuse(
        new Error(
          `${p}: dataSource must be a DataSource construct; give dataSource: or dataSourceArn:`,
        ),
      );
    }
    // A given data source arn is judged by shape once, here, so it is checked with a table too, where no physicalTable gives a
    // second arn to compare it with. A value that is no string is refused first, as a resourceId is, where the shape check
    // would read it as text.
    if (checked.dataSourceArn !== undefined) {
      if (typeof checked.dataSourceArn !== 'string') {
        this._refuse(new Error(`${p}: dataSourceArn must be a string`));
      }
      try {
        refuseNotDataSourceArn(p, 'dataSourceArn', checked.dataSourceArn);
      } catch (error) {
        this._refuse(error);
      }
    }
    if (!parentOnly && (checked.table === undefined) === (checked.physicalTable === undefined)) {
      this._refuse(new Error(`${p}: exactly one of table or physicalTable is required`));
    }
    if (checked.sqlQuery !== undefined && checked.table === undefined) {
      this._refuse(new Error(`${p}: sqlQuery requires table`));
    }
    // The simulator's input is props.table, so a chain over a raw physicalTable member alone would never be simulated and
    // would read as accepted. A parent-only chain is exempt: it has no physical table to give, and it is simulated over its
    // parents' lowered columns with the input unbound (see simulate()), so nothing is left unjudged.
    if (checked.dataPrep !== undefined && checked.table === undefined && !parentOnly) {
      this._refuse(new DataSetPropsError(p, `${p}: dataPrep requires table`));
    }
    // A v3 chain beside a legacy request member (DatasetParameters, FieldFolders, ...) is not refused here: validate() runs the
    // legacy-field check over the serialized create body and returns its CFQ-DATAPREP-023 findings.
    if (checked.dataPrep?.requiresSpice && mode === 'DIRECT_QUERY') {
      this._refuse(
        new Error(
          `${p}: the DataPrep chain holds a step the service runs for SPICE datasets only; importMode is DIRECT_QUERY`,
        ),
      );
    }
    // The registry schema lists the column list among the required members of `CustomSql` (`Columns`), `RelationalTable` and
    // `S3Source` (`InputColumns`) (`minItems` 0: an empty list is a list), and the generated types make each required, so a raw
    // table whose list is not an array reaches here only through a cast or a newer schema snapshot. `undefined` is one such
    // value, but so is `null` (a `??` chain would read it as absent and fall through to another member, or to "unknown") and a
    // string (whose `.map` would throw a bare TypeError out of synth). All three are refused here, where the member and the fix
    // can be named, instead of at synth as a CFQ-SCHEMA-001 finding or a TypeError far from the call that caused it. `[]` is a
    // list the user wrote and stays accepted (schemaForRules() reads it as "known, no columns").
    const rawTable = checked.physicalTable as { [member: string]: unknown } | undefined;
    for (const { member, field, what } of RAW_COLUMN_LISTS) {
      const raw = rawTable?.[member];
      if (
        raw !== null &&
        typeof raw === 'object' &&
        !Array.isArray((raw as { [key: string]: unknown })[field])
      ) {
        this._refuse(
          new DataSetPropsError(
            p,
            `${p}: physicalTable.${member} requires ${field}: list the InputColumns of ${what} ([] when it has none)`,
          ),
        );
      }
    }
    this.refuseBadColumns(checked);
    const bound = new Map<string, DataSet>();
    for (const [sourceTableId, parent] of Object.entries(parents)) {
      // An entry that is not an object has no `dataSet` to read: reading it would throw a bare TypeError here, outside
      // `_refuse`, and leave the half-built node in the tree.
      if (parent === null || typeof parent !== 'object' || Array.isArray(parent)) {
        this._refuse(
          new Error(
            `${p}: dataPrep parentDataSets["${sourceTableId}"] must be an object; give dataSet: or dataSetArn:`,
          ),
        );
      }
      const parentSet = parent.dataSet as unknown;
      // A bound parent is a DataSet construct: a Theme or any other value would write the wrong resource's arn and throw a
      // TypeError when the manifest reads its schema. A `null` is not absent.
      if (
        parentSet !== undefined &&
        (!QuickSightResource.isQuickSightResource(parentSet) ||
          (parentSet as QuickSightResource).resourceType !== ResourceType.DATA_SET)
      ) {
        this._refuse(
          new Error(
            `${p}: dataPrep parentDataSets["${sourceTableId}"].dataSet must be a DataSet construct; give dataSet: or dataSetArn:`,
          ),
        );
      }
      // A given arn is a non-empty string, as a data source arn is a string: where `startsWith` or a template would read a number
      // or an empty text as an arn, it is refused by name instead.
      if (
        parent.dataSetArn !== undefined &&
        (typeof parent.dataSetArn !== 'string' || parent.dataSetArn.length === 0)
      ) {
        this._refuse(
          new Error(
            `${p}: dataPrep parentDataSets["${sourceTableId}"].dataSetArn must be a non-empty string; give dataSet: or dataSetArn:`,
          ),
        );
      }
      // Exactly one binds the parent: both would name the parent twice, and the arn would be written beside the bound construct.
      if (parentSet !== undefined && parent.dataSetArn !== undefined) {
        this._refuse(
          new Error(
            `${p}: dataPrep parentDataSets["${sourceTableId}"] gives both dataSet: and dataSetArn:; give exactly one`,
          ),
        );
      }
      // An entry with neither member binds nothing: it is refused in the message's own words.
      if (parentSet === undefined && parent.dataSetArn === undefined) {
        this._refuse(
          new Error(
            `${p}: dataPrep parentDataSets["${sourceTableId}"] gives neither dataSet: nor dataSetArn:; give one`,
          ),
        );
      }
      if (parent.dataSet) {
        bound.set(sourceTableId, parent.dataSet);
      }
    }
    this.name = checked.name;
    this.importMode = mode;
    this.props = checked;
    this.boundParentsById = bound;
    this.parentOnly = parentOnly;
    // The checked values are the ones rendered, so an array changed after the check ran changes nothing.
    this.checkedFolderArns = checked.folderArns === undefined ? undefined : [...checked.folderArns];
    // The data source's arn is not read here: a DataSource under a root that is no QuickSightApp throws from `arn`, and that
    // would leave this node in the tree and hide the foreign-app text below. `physicalTable()` reads it when the body is built.
    this.refuseRawDataSourceMismatch();
    // The last statement judges referencedResources(), this class's override over the fields just set (the data source, then
    // every bound parent; none but the parents on a parent-only DataSet). A parent from another QuickSightApp is refused here,
    // at construction, with the base's one foreign-app text, because its arn would name another app's identity and the edge
    // could never be ordered in this app's manifest; dependencies() judges the same list again on every read.
    this._assertSameAppOrRefuse();
  }

  /**
   * The column rules of `props.table`, judged once at construction through `_refuse` (the table is the copy taken at
   * construction, so no later read can see a different one): a column name is at least 1 character (InputColumn.Name and Id are 1 or more), and two columns must
   * never share an InputColumn Id (the service refuses the request, or a v3 step binds to the wrong column). `columnId` keeps
   * replaced names apart, so what is left is the same name twice, or a name that already spells the Id another column gets; the
   * refusal names both columns. The Ids of a raw physicalTable are the user's own and are not re-derived or compared here.
   */
  private refuseBadColumns(props: DataSetProps): void {
    if (props.table === undefined) {
      return;
    }
    try {
      const owner = new Map<string, string>();
      for (const c of props.table.columns) {
        if (c.name === '') {
          throw new Error(
            `${this.node.path}: table "${props.table.name}" has a column with an empty name; a column name has at least 1 character`,
          );
        }
        const id = columnId(c.name);
        const first = owner.get(id);
        if (first !== undefined) {
          throw new Error(
            `${this.node.path}: columns "${first}" and "${c.name}" both map to the InputColumn Id "${id}"; rename one of them`,
          );
        }
        owner.set(id, c.name);
      }
    } catch (error) {
      this._refuse(error);
    }
  }

  /**
   * The InputColumns the body carries: derived from props.table when given (every column in canonical order, qsType to the
   * InputColumn Type); defined for the props.physicalTable shape too (relationalTable.inputColumns, customSql.columns or
   * s3Source.inputColumns as the user wrote them, never re-derived: the three members of the generated PhysicalTable struct that
   * this class reads); and [] for a parent-only DataSet, which has no physical table to describe, and for a raw shape that
   * carries no list (`rawColumnList()` undefined; schemaForRules() tells that case apart). `typeProp` is the generated member for
   * `InputColumn.Type` (`Type` is a reserved word in one target; the suffix rule); the serializer writes `Type`.
   */
  public inputColumns(): InputColumn[] {
    if (this.props.table) {
      // Reads only: the constructor already refused a table whose columns share an Id (see refuseBadColumns), so this derives
      // one Id per column and throws nothing.
      return this.props.table.columns.map((c) => ({
        id: columnId(c.name),
        name: c.name,
        typeProp: c.qsType as unknown as InputColumn['typeProp'],
      }));
    }
    // A deep copy, as Topic's getter returns: a reader who edits a column it got moves nothing the body renders.
    return structuredClone(this.rawColumnList() ?? []);
  }

  /**
   * The column list a raw `props.physicalTable` carries, from whichever of the three members of the generated PhysicalTable
   * struct that this class reads is set (`relationalTable`, `customSql`, `s3Source`), or undefined when the raw member carries no
   * list or the shape is one this class does not know. The generated PhysicalTable has a fourth column-bearing member,
   * `saaSTable`, which is not read, so a raw `saaSTable` reads as columns unknown. The one read `inputColumns()` and
   * `schemaForRules()` share, so "no columns" and "columns unknown" are told apart in one place. The generated types make each
   * list required, so the undefined arm is reached through a raw `saaSTable`; a `relationalTable`, `customSql` or `s3Source`
   * whose list is not an array (left out, null or a string, through a cast or a newer schema snapshot) is refused by the
   * constructor, so this read never sees one.
   */
  private rawColumnList(): InputColumn[] | undefined {
    const raw = this.props.physicalTable as
      { [member: string]: { [field: string]: InputColumn[] | undefined } | undefined } | undefined;
    // One list: the members the construction guard checks are the members read here, in the same order.
    for (const { member, field } of RAW_COLUMN_LISTS) {
      const list = raw?.[member]?.[field];
      if (list !== undefined && list !== null) return list;
    }
    return undefined;
  }

  /**
   * Columns a consumer sees. Without a chain, the TableSchema's columns in their canonical order (primary key first, then the
   * rest by name, ordinal by UTF-16 code unit), which DataSet keeps as given; with a chain, the physical columns run through the
   * DataPrepSimulator. A refused chain has no output schema (its result's `schema` is `[]`), so this throws DataPrepStepError
   * rather than return it, constructed from `refusedAt` as given: stepIndex, kind (undefined when the refusal has none), stepId,
   * ruleId and the message without the leading rule id as causeMessage, so the id appears once. `validate()` reports the same
   * refusal as a finding. Outside synth the throw lands at the caller: the v3 builder's parentDataSet() call, which derives a
   * bound parent's inputColumns from this method, is one such caller, so a refused parent throws at that call and a child
   * DataSet is never constructed over it. A parent-only DataSet has no table but is simulated all the same, over an empty
   * TableSchema with no inputSource, so its columns are the chain's result. A dataset built from an explicit `physicalTable` is
   * defined too: its inputColumns() as the user wrote them, each InputColumn Type mapped to its QsType, so a child chain bound to
   * it derives columns at the builder call; one whose list is empty, or carries none, exposes none, and the builder refuses the
   * binding there; schemaForRules() is where "none" and "unknown" part ways. `InputColumnDataType` carries eight values and
   * `QsType` seven: a raw column typed `SEMISTRUCT` (Athena's map, row and struct types) reaches `qsType` as that string, outside
   * the QsType enum, and is neither mapped nor refused here.
   */
  public outputColumns(): ColumnSchema[] {
    if (this.props.dataPrep && (this.props.table || this.parentOnly)) {
      const result = this.simulate();
      if (result.refusedAt) {
        const r = result.refusedAt;
        throw new DataPrepStepError(r.stepIndex, r.stepId, r.ruleId, r.message, r.kind);
      }
      return structuredClone(result.schema);
    }
    if (this.props.table) {
      return structuredClone(this.props.table.columns);
    }
    // The raw physicalTable shape: the InputColumn `Type` values are the QsType strings (STRING, INTEGER, DECIMAL, DATETIME,
    // BIT, BOOLEAN, JSON), and SEMISTRUCT beside them (see above).
    return this.inputColumns().map((c) => ({
      name: c.name,
      qsType: c.typeProp as unknown as QsType,
    }));
  }

  /**
   * The simulator's findings as given: the non-refusing findings it collected (warnings, and errors before it stopped) included,
   * none dropped or rewritten, nothing appended. When the chain was refused the refusal is the last finding, an ERROR whose
   * ruleId equals `refusedAt.ruleId`, at the path `dataprep/<step id>`, with nothing after it: that is the simulator result's
   * guarantee, which this construct relies on and never re-derives, so `QuickSightApp.synth()` throws ValidationError naming the
   * rule id, a consumer that wants the refusal reads the last finding, and no rule runs over a definition the chain could not
   * produce. For an accepted chain the base class's rule run follows the simulator's findings. With a v3 chain the
   * `CFQ-DATAPREP-023` findings of the legacy-field check come first, run over the serialized create request body
   * (`requestBody(CliOperation.CREATE)`, every member the create request carries in the API spelling, never a hand-picked
   * subset), not over `toCliInput`: the base class's request-level `AwsAccountId`, id, `Permissions` and `Tags` are in no
   * legacy-field list, and its unresolved-placeholder refusal must not throw from inside validate(). The simulation is the
   * construct's one memoized run: `outputColumns()` or the `dataPrepRefusal` getter may already have performed it, and this
   * reads the same result; no lookup through the simulator's findings list is made.
   */
  public validate(): RuleFinding[] {
    const own: RuleFinding[] = [];
    if (this.props.dataPrep?.version === DataPrepVersion.V3) {
      // The path root is '' so each finding's path is the RFC 6901 pointer of the offending request member (`/FieldFolders`).
      own.push(...DataPrepChecks.dataSetFieldsForV3(this.requestBody(CliOperation.CREATE), ''));
    }
    if (this.props.dataPrep && (this.props.table || this.parentOnly)) {
      const result = this.simulate();
      own.push(...result.findings);
      if (result.refusedAt) {
        return own;
      }
    }
    return [...own, ...super.validate()];
  }

  /**
   * The simulator's refusal of this construct's chain, from its one memoized simulation: reading it on a DataSet not yet
   * simulated simulates (the same run validate() and outputColumns() perform, memoized for them), so it never answers "accepted"
   * for a chain not yet judged; undefined means the simulator accepted the chain, or `dataPrep` (or `table`) is unset; it never
   * re-runs the simulator. synth validates every DataSet first as a performance choice, not a correctness dependency: a
   * Dashboard or Analysis bound to this DataSet reads this getter to guard its `outputColumns()` read and to emit CFQ-DATASET-009
   * instead, and no DataPrepStepError escapes synth. A public optional readonly property, so jsii carries it and a consumer in
   * another language can ask a DataSet whether its chain was refused.
   */
  public get dataPrepRefusal(): DataPrepRefusal | undefined {
    if (!this.props.dataPrep || !(this.props.table || this.parentOnly)) {
      return undefined;
    }
    return this.simulate().refusedAt;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  public toDefinition(): { [key: string]: any } {
    const def: { [key: string]: unknown } = { Name: this.name, ImportMode: this.importMode };
    // A parent-only DataSet writes PhysicalTableMap: {}, an empty map and never an absent member (CreateDataSet lists the member
    // as required; the service accepts an empty map beside a parent-only DataPrepConfiguration, measured (MEAS-12)), in the create
    // and update bodies and the template alike, beside DataPrepConfiguration and
    // SemanticModelConfiguration (plus the base's request-level members).
    def.PhysicalTableMap = this.parentOnly
      ? {}
      : toApiJson(new MapKeys({ [this.physicalTableId]: this.physicalTable() }));
    if (this.props.dataPrep) {
      // mainColumns: the physical table's column names in canonical order (v2 hands them to toLogicalTableMap as leftColumns, v3
      // ignores them); an explicit physicalTable has no TableSchema, so none are passed.
      Object.assign(
        def,
        this.props.dataPrep.toDataSetProperties(this.physicalTableId, this.mainColumns()),
      );
      this.resolveBoundParents(def);
    } else {
      def.LogicalTableMap = {
        [this.physicalTableId]: {
          Alias: cutUnits(this.name, 64),
          Source: { PhysicalTableId: this.physicalTableId },
        },
      };
    }
    if (this.props.dataPrep?.version !== DataPrepVersion.V3) {
      // Both flags govern child datasets, not this one, so they invert with import mode: a SPICE copy is not a live source; an
      // imported child of a direct-query dataset materializes rows and loses the parent's live semantics. The default is v2's
      // alone.
      def.DataSetUsageConfiguration = toApiJson(
        this.props.usageConfiguration ?? {
          disableUseAsDirectQuerySource: this.importMode === 'SPICE',
          disableUseAsImportedSource: this.importMode === 'DIRECT_QUERY',
        },
      );
    } else if (this.props.usageConfiguration) {
      def.DataSetUsageConfiguration = toApiJson(this.props.usageConfiguration);
    }
    // Every optional request member the construct was given is serialized whatever the chain's version, so the serialized
    // create body is the one input of the legacy-field check and a v3 chain beside one of them reaches validate() as a
    // CFQ-DATAPREP-023 finding instead of being dropped silently.
    if (this.props.datasetParameters) {
      def.DatasetParameters = toApiJson(this.props.datasetParameters);
    }
    if (this.props.fieldFolders) {
      def.FieldFolders = toApiJson(new MapKeys(this.props.fieldFolders));
    }
    if (this.props.columnGroups) {
      def.ColumnGroups = toApiJson(this.props.columnGroups);
    }
    return def;
  }

  protected arnKind(): string {
    return 'dataset';
  }

  protected idFieldName(): string {
    return 'DataSetId';
  }

  /**
   * This class's edges over the base's (a normal override with the `super` spread, no private per-class list): the data source
   * (none on a parent-only DataSet), then every v3 parent bound through `ParentDataSet.dataSet` (a dependsOn edge each). The one
   * place this class lists its edges; dependencies() is built from it and the constructor's check judges it.
   */
  protected referencedResources(): QuickSightResource[] {
    return [
      ...super.referencedResources(),
      ...(this.props.dataSource ? [this.props.dataSource] : []),
      ...this.boundParentsById.values(),
    ];
  }

  /**
   * Public and jsii-visible: the schema the synth-time RuleContext.datasetSchemas carries for a binding to this DataSet, or
   * undefined when it is unknown. outputColumns() when the columns are readable (a props.table, a raw member that carries a
   * column list, a parent-only chain's simulated schema); [] for a refused chain (the dataPrepRefusal guard runs first, so a
   * refused chain is never simulated again and outputColumns() never throws from here; the context builds give such a binding []
   * and CFQ-DATASET-009); and undefined, never [], for a raw physicalTable shape whose columns cannot be read (rawColumnList()
   * undefined: a raw member with no column list, a shape a later schema snapshot adds), so the rules that judge a field well or an
   * expression against a dataset's columns read "unknown" and emit nothing, where [] would have read as a dataset with no columns
   * and flagged every reference. The two context builds (DefinitionResource's and this class's datasetSchemasForRules()) key
   * through it and leave an undefined value out of their maps.
   */
  public schemaForRules(): ColumnSchema[] | undefined {
    if (this.props.dataPrep && (this.props.table || this.parentOnly)) {
      return this.dataPrepRefusal ? [] : this.outputColumns();
    }
    if (this.props.table) {
      return this.outputColumns();
    }
    return this.rawColumnList() === undefined ? undefined : this.outputColumns();
  }

  /** The base's hook for this DataSet's own RuleContext.schema is the same value (the two names exist because jsii refuses an override that widens a protected member to public). */
  protected ruleSchema(): ColumnSchema[] | undefined {
    return this.schemaForRules();
  }

  /**
   * @internal CFQ-DATASET-004's schemas for a DataSet at synth: the bound parents' schemas keyed by SOURCE TABLE ID, the
   * identifiers `boundParents()` lists, the same keys the manifest entry's `datasets` map carries and `cfq validate --assembly`
   * builds `datasetSchemas` from, so the rule reads one input shape at synth and detached. The read is guarded as
   * DefinitionResource's is: a refused parent (its getter is read first, so no DataPrepStepError escapes synth) and a parent whose
   * schemaForRules() is undefined are both unknown and left out, never written as [] (a jsii map value cannot be undefined, the
   * column rules read the absence as unknown, and only a present key with [] means "known, no columns"); the identifiers go to
   * `_knownDatasetIdentifiers()` instead. {} for a v2 chain or a chain with no bound parent.
   */
  protected _datasetSchemasForRules(): { [identifier: string]: ColumnSchema[] } {
    // No prototype: `__proto__` passes the source table id rule, and `out['__proto__'] = schema` on a plain object would set the
    // map's prototype to the schema (the parent's schema vanishes and the map inherits array members) instead of adding a key.
    const out: { [identifier: string]: ColumnSchema[] } = Object.create(null) as {
      [identifier: string]: ColumnSchema[];
    };
    for (const [sourceTableId, parent] of this.boundParentsById) {
      if (parent.dataPrepRefusal) {
        continue;
      }
      const schema = parent.schemaForRules();
      if (schema !== undefined) {
        out[sourceTableId] = schema;
      }
    }
    return out;
  }

  /**
   * @internal `RuleContext.knownDatasetIdentifiers` for a DataSet: the source table ids of its bound parents, whether or not a
   * schema is known for each, the same ids `boundParents()` lists and the manifest writes as the entry's `datasets` keys.
   */
  protected _knownDatasetIdentifiers(): string[] {
    return [...this.boundParentsById.keys()];
  }

  /**
   * The DataSet's own bindings, mirroring DefinitionResource.declarations(); public and jsii-visible: one
   * ResolvedDataSetDeclaration per parent bound through ParentDataSet.dataSet in the v3 chain, `identifier` the SOURCE TABLE ID
   * the parent is registered under and `dataSet` the parent construct, `dataSetArn` never set (an external parent binds nothing
   * and is not listed); [] for a v2 chain or a chain with no bound parent. boundDatasetIdentifiers() returns its identifiers, the
   * manifest writer builds this entry's `datasets` from it and skips its identifiers in the in-app-arn pass, and the stack
   * adapter reads it for a DataSet's bindings as it reads declarations() for a Dashboard's, never the manifest or props.
   */
  public boundParents(): ResolvedDataSetDeclaration[] {
    return [...this.boundParentsById].map(([identifier, dataSet]) => ({ identifier, dataSet }));
  }

  /**
   * The SOURCE TABLE IDS of the v3 parents bound through `ParentDataSet.dataSet`, the identifiers of `boundParents()` and of the
   * `${cfq:dataset:<sourceTableId>}` placeholders the serialized SourceTableMap carries, so the base class lets a bound
   * placeholder through under an incomplete identity for the stack adapter or cfq plan to fill from this entry's `datasets` map,
   * and refuses one no binding names. Empty for a v2 chain or a chain with no bound parent.
   */
  protected boundDatasetIdentifiers(): string[] {
    return this.boundParents().map((d) => d.identifier);
  }

  /**
   * Core as the first resolver for a DataSet body: with a complete identity the placeholder the chain wrote for a bound parent is
   * replaced by that parent's real arn; with either member unset it stays for the next resolver. The serialized SourceTable
   * carries the parent under the generated member `DataSet` beside `PhysicalTableId`, so that is the member read. A serialized
   * entry that holds anything but the identifier's own placeholder is two statements of one binding that disagree, refused as a
   * dashboard's "conflicts with dataSets" is. The resolution never writes into the object the chain returned: the SourceTableMap
   * and the entry it changes are cloned first, so a chain whose toDataSetProperties() hands back one memoized object shows the
   * placeholder to its next caller, a repeated toDefinition() resolves from the placeholder every time, and a chain reused by a
   * second DataSet never sees a leaked arn. The entry is read as an own property of the serialized map (a source table id such as
   * `constructor` passes the id rule and must not read Object.prototype).
   */
  private resolveBoundParents(def: { [key: string]: unknown }): void {
    const { awsAccountId, region } = this.app.identity;
    const complete = awsAccountId !== undefined && region !== undefined;
    const config = def.DataPrepConfiguration as
      | { SourceTableMap?: { [sourceTableId: string]: { DataSet?: { DataSetArn?: unknown } } } }
      | undefined;
    const sources: { [sourceTableId: string]: { DataSet?: { DataSetArn?: unknown } } } = {
      ...(config?.SourceTableMap ?? {}),
    };
    for (const [sourceTableId, parent] of this.boundParentsById) {
      const source = Object.prototype.hasOwnProperty.call(sources, sourceTableId)
        ? sources[sourceTableId]
        : undefined;
      const entry = source?.DataSet;
      if (!entry || entry.DataSetArn !== datasetPlaceholder(sourceTableId)) {
        throw new Error(
          `${this.node.path}: parentDataSet(${sourceTableId}) is bound through dataSet: but the serialized SourceTableMap carries ${JSON.stringify(entry?.DataSetArn)} instead of ${datasetPlaceholder(sourceTableId)}`,
        );
      }
      if (complete) {
        // Defined, never assigned: `sources[sourceTableId] = ...` on a plain object would set the prototype for a source table id
        // of `__proto__` (the id rule admits it) instead of writing the entry.
        Object.defineProperty(sources, sourceTableId, {
          value: { ...source, DataSet: { ...entry, DataSetArn: parent.arn } },
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }
    if (config) {
      def.DataPrepConfiguration = { ...config, SourceTableMap: sources };
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected requestBody(operation: CliOperation): { [key: string]: any } {
    // The definition is already API JSON (the chain returns the API spelling), so it is not re-keyed by `toApiBody`, which would
    // respell the user-keyed PhysicalTableMap entry. `applyApiShape` is the API-side table pass: the identity today, and the
    // place a future DataSetResource row of the generated tables takes effect without a change here.
    const body = applyApiShape(this.toDefinition(), 'DataSet');
    if (operation === CliOperation.CREATE && this.checkedFolderArns) {
      body.FolderArns = [...this.checkedFolderArns];
    }
    return body;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected cfnProperties(): { [key: string]: any } {
    const props = this.toDefinition();
    if (this.importMode === 'SPICE') {
      props.IngestionWaitPolicy = toApiJson(
        this.props.ingestionWaitPolicy ?? { waitForSpiceIngestion: false },
      );
    }
    if (this.checkedFolderArns) {
      props.FolderArns = [...this.checkedFolderArns];
    }
    return props;
  }

  private mainColumns(): string[] {
    return this.props.table ? this.props.table.columns.map((c) => c.name) : [];
  }

  /**
   * `sources` holds this construct's one physical table under the SOURCE TABLE ID of the one `sources` entry of the v3 chain whose
   * physicalTableId equals its own (the key of the SourceTableMap entry, which the simulator looks the schema up by, never the
   * physicalTableId), and no sources member at all when no entry matches (a v3 chain may name no such source), never an empty
   * map, so the simulator refuses a missing schema under its own rules and never on a mis-keyed one. A v2 chain has no
   * SourceTableMap: it gets the one entry that is its own, this table under this construct's own physicalTableId, so only a join
   * back onto that table finds a schema, and any other right side with no columns is refused at its join by the simulator.
   * `inputSource` names the physical table as the v3 input by its physicalTableId, which the simulator matches on the
   * source's physicalTableId and never on a SourceTableMap key. A parent-only DataSet has no physical table: it passes an empty
   * TableSchema as the simulator's required `input` (its columns bind nothing, so its content is immaterial), no inputSource and
   * no sources entry, so the chain is judged on its parents' lowered InputColumns. Run once and kept. Called only when `dataPrep`
   * is set and the DataSet has a table or is parent-only (the three readers check that first).
   */
  private simulate(): SimulationResult {
    if (this.simulation === undefined) {
      const chain = this.props.dataPrep!;
      const table = this.props.table;
      if (table === undefined) {
        this.simulation = simulatorWithSchemaExplanation(() => DATA_SET_RIGHT_SIDE_EXPLANATION).run(
          { name: this.name, columns: [] },
          chain,
          {},
        );
      } else {
        const sources =
          (
            chain as unknown as {
              sources?: { [sourceTableId: string]: { physicalTableId?: string } };
            }
          ).sources ?? {};
        const found = Object.keys(sources).find(
          (id) => sources[id].physicalTableId === this.physicalTableId,
        );
        // A v2 chain has no SourceTableMap, so the one schema this construct can give is its own table under its own
        // physicalTableId, and only for a join that needs it: a right side with no columns (a chain rebuilt from JSON) that names
        // this construct's own physical table. Any other v2 right side with no columns has no schema here, and the simulator
        // refuses it at its join (CFQ-DATAPREP-014) instead of simulating it against an empty one.
        const joins = (chain as unknown as V2JoinsMember).joins ?? [];
        const needsOwnTable =
          chain.version === DataPrepVersion.V2 &&
          Array.isArray(joins) &&
          joins.some(
            (j) =>
              j?.right?.physicalTableId === this.physicalTableId &&
              (j.right.table?.columns?.length ?? 0) === 0,
          );
        const sourceTableId = needsOwnTable ? this.physicalTableId : found;
        // The right side that names this construct's own physical table finds no columns only when its `table` has none.
        const explain = (id: string): string =>
          id === this.physicalTableId && table.columns.length === 0
            ? DATA_SET_EMPTY_TABLE_EXPLANATION
            : DATA_SET_RIGHT_SIDE_EXPLANATION;
        this.simulation = simulatorWithSchemaExplanation(explain).run(
          table,
          chain,
          sourceTableId === undefined
            ? { inputSource: this.physicalTableId }
            : { sources: { [sourceTableId]: table }, inputSource: this.physicalTableId },
        );
      }
    }
    return this.simulation;
  }

  /**
   * The arn of the data source the physical table is built over: the DataSource construct's, read when it is needed (a getter
   * that throws for a DataSource under a root that is no QuickSightApp must not run in the constructor), or the string given.
   * Undefined only on a parent-only DataSet, which takes neither.
   */
  private givenDataSourceArn(): string | undefined {
    return this.props.dataSource ? this.props.dataSource.arn : this.props.dataSourceArn;
  }

  /** The `dataSourceArn` a raw `physicalTable` carries in its one member (all four members of the generated PhysicalTable hold one); undefined without a raw table. */
  private rawDataSourceArn(): string | undefined {
    const raw = this.props.physicalTable;
    return (
      raw?.relationalTable?.dataSourceArn ??
      raw?.customSql?.dataSourceArn ??
      raw?.s3Source?.dataSourceArn ??
      raw?.saaSTable?.dataSourceArn
    );
  }

  /**
   * A raw `physicalTable` carries its own `dataSourceArn`, and the body reads that one while the manifest edge reads
   * `dataSource` (or nothing, for `dataSourceArn`): two statements of one binding that could disagree and read from a data
   * source the manifest never ordered first. When both are known, both arns are first judged by the one arn shape, plain or not
   * (`dataSourceArnsDiffer`): a value that is no `datasource/<id>` arn of QuickSight, a mistyped `...:dataset/W` or another
   * service's arn included, is refused by name. A mismatch is then refused naming both arns. Two plain arns are compared whole.
   * An arn that carries the app's `{{account}}` / `{{region}}` placeholders (every DataSource arn of an app with no identity,
   * the usual CDK path), a CDK token or a dynamic reference is compared by its anchored trailing `datasource/<id>` segment, the
   * in-app match rule, so the mismatch passes only when the ids agree: a partially tokenized arn with a literal id (the
   * `Stack.formatArn` shape) is compared by that id, and one whose id is itself a token or a dynamic reference cannot be
   * compared and is skipped. A DataSource of another tree is left to the last check of the constructor, which names the foreign
   * root, and its arn is not read.
   */
  private refuseRawDataSourceMismatch(): void {
    const raw = this.rawDataSourceArn();
    if (raw === undefined) {
      return;
    }
    const dataSource = this.props.dataSource;
    if (dataSource !== undefined && dataSource.node.root !== this.node.root) {
      return;
    }
    try {
      const given = this.givenDataSourceArn();
      if (given === undefined) {
        return;
      }
      if (
        dataSourceArnsDiffer(
          this.node.path,
          raw,
          given,
          this.props.dataSource !== undefined ? 'dataSource arn' : 'dataSourceArn',
        )
      ) {
        throw new Error(
          `${this.node.path}: the physicalTable names the data source ${raw} but dataSource / dataSourceArn names ${given}; they must name the same data source`,
        );
      }
    } catch (error) {
      this._refuse(error);
    }
  }

  /** Never reached on a parent-only DataSet (toDefinition writes `{}` there), so the data source arn is set whenever this runs: the constructor required exactly one of dataSource and dataSourceArn for every other DataSet. */
  private physicalTable(): PhysicalTable {
    if (this.props.physicalTable) {
      return this.props.physicalTable;
    }
    // The service refuses an InputColumn Id in a body without a DataPrepConfiguration ("cannot have Id in legacy data
    // preparation experience") and needs one in a body with it, so the derived Id is written for a v3 chain only.
    // inputColumns() still answers with the Id, which a bound child chain reads.
    const columns =
      this.props.dataPrep?.version === DataPrepVersion.V3
        ? this.inputColumns()
        : this.inputColumns().map(({ id: _id, ...rest }) => rest);
    const dataSourceArn = this.givenDataSourceArn()!;
    if (this.props.sqlQuery !== undefined) {
      return {
        customSql: {
          dataSourceArn,
          name: cutUnits(this.name, 64),
          sqlQuery: this.props.sqlQuery,
          columns,
        },
      };
    }
    return {
      relationalTable: {
        dataSourceArn,
        name: this.props.table!.name,
        schema: this.props.schemaName,
        catalog: this.props.catalog,
        inputColumns: columns,
      },
    };
  }
}
