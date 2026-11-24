// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { MapKeys, toApiJson } from '../../constructs/serialize';
import { DataPrepStepError } from '../../errors';
import { Raw } from '../../expr';
import {
  Aggregation,
  AppendedColumn,
  CastColumnTypeOperation,
  ColumnToUnpivot,
  DataPrepConfiguration,
  FilterOperation,
  OutputColumnNameOverride,
  PivotConfiguration,
  RenameColumnOperation,
  SemanticModelConfiguration,
  SourceTable,
  TransformStep,
  ValueColumnConfiguration,
} from '../../generated';
import { fromApiJson } from '../api-json';
import { DataPrepVersion, IDataPrep } from '../contract';
import { assertAlias, copyOf } from '../ids';
import { refusalParts } from '../refusal';
import {
  MemberShape,
  SHAPE_NOUN,
  holdsShape,
  joinTypeFromGenerated,
  parseOnClause,
} from '../v2/logical-table-map';
import { StepBody, assertDistinctAliases, memberEntry } from './aliases';
import { DataPrepV3Builder } from './builder';
import type { ParentDataSet } from './inputs';
import { DataPrepV3StepKind, IDataPrepV3Step } from './step';

/** TransformStep member -> step kind (API_TransformStep.html). A map, so a member name taken from caller JSON is never read off an object prototype. */
const KIND_OF_MEMBER: ReadonlyMap<string, DataPrepV3StepKind> = new Map([
  ['importTableStep', DataPrepV3StepKind.IMPORT],
  ['joinStep', DataPrepV3StepKind.JOIN],
  ['appendStep', DataPrepV3StepKind.APPEND],
  ['castColumnTypesStep', DataPrepV3StepKind.CAST_COLUMN_TYPES],
  ['renameColumnsStep', DataPrepV3StepKind.RENAME_COLUMNS],
  ['createColumnsStep', DataPrepV3StepKind.CREATE_COLUMNS],
  ['filtersStep', DataPrepV3StepKind.FILTERS],
  ['aggregateStep', DataPrepV3StepKind.AGGREGATE],
  ['projectStep', DataPrepV3StepKind.PROJECT],
  ['pivotStep', DataPrepV3StepKind.PIVOT],
  ['unpivotStep', DataPrepV3StepKind.UNPIVOT],
]);

const OPERAND_MEMBERS = [
  'source',
  'leftOperand',
  'rightOperand',
  'firstSource',
  'secondSource',
] as const;

/**
 * The wire struct members the replay reads by name through `need` and `ref`, in camelCase. The replay reads a step body as a
 * bag of named values, so the compiler cannot check a member name there; `need` and `ref` accept only these, which makes a
 * misspelled member a compile error, and the replay test checks every one against the generated member-name table.
 */
export const V3_REPLAY_MEMBERS = [
  ...OPERAND_MEMBERS,
  'typeProp',
  'onClause',
  'appendedColumns',
  'castColumnTypeOperations',
  'renameColumnOperations',
  'columns',
  'filterOperations',
  'aggregations',
  'projectedColumns',
  'pivotConfiguration',
  'valueColumnConfiguration',
  'columnsToUnpivot',
  'unpivotedLabelColumnName',
  'unpivotedValueColumnName',
] as const;

type V3ReplayMember = (typeof V3_REPLAY_MEMBERS)[number];

/**
 * The wire members the replay reads from a record by name through `read`, which `need` and `ref` do not carry: the index-read
 * members. A record is a bag of named values, so the compiler cannot check a name read off it directly; `read` accepts only
 * these and the replay members, which makes a misspelled member a compile error, and the replay test checks every one against the
 * generated member-name table.
 */
export const V3_INDEX_MEMBERS = [
  'alias',
  'source',
  'groupByColumnNames',
  'leftOperandProperties',
  'rightOperandProperties',
  'transformOperationId',
  'sourceTableId',
  'columnName',
  'columnId',
  'expression',
  'outputColumnNameOverrides',
  'unpivotedLabelColumnId',
  'unpivotedValueColumnId',
] as const;

type V3IndexMember = (typeof V3_INDEX_MEMBERS)[number];

/** One member of a record the replay reads as a bag of named values; a value that is no object has none. */
function read(bag: unknown, member: V3IndexMember | V3ReplayMember): unknown {
  return bag !== null && typeof bag === 'object' ? (bag as StepBody)[member] : undefined;
}

/** The step ids a TransformStep body reads: its Source, or the two operands of a Join or an Append; an Import reads none. */
function operandsOf(body: StepBody | undefined): string[] {
  if (body === undefined) {
    return [];
  }
  return OPERAND_MEMBERS.map((m) => read(read(body, m), 'transformOperationId')).filter(
    (x): x is string => typeof x === 'string',
  );
}

/** The step kind of a record, as text for a refusal: the TransformStep member's kind, the member's own name when it is no TransformStep member, else `TransformStep`. */
function kindText(entry: [string, StepBody] | undefined): string {
  return String(KIND_OF_MEMBER.get(entry?.[0] ?? '') ?? entry?.[0] ?? 'TransformStep');
}

/** The operand members each kind reads, by the wire member name: `source` for the eight single-source kinds, the two operands of a Join or an Append, none for an Import. */
const OPERANDS_OF_KIND: ReadonlyMap<DataPrepV3StepKind, readonly V3ReplayMember[]> = new Map<
  DataPrepV3StepKind,
  readonly V3ReplayMember[]
>([
  [DataPrepV3StepKind.IMPORT, []],
  [DataPrepV3StepKind.JOIN, ['leftOperand', 'rightOperand']],
  [DataPrepV3StepKind.APPEND, ['firstSource', 'secondSource']],
  [DataPrepV3StepKind.CAST_COLUMN_TYPES, ['source']],
  [DataPrepV3StepKind.RENAME_COLUMNS, ['source']],
  [DataPrepV3StepKind.CREATE_COLUMNS, ['source']],
  [DataPrepV3StepKind.FILTERS, ['source']],
  [DataPrepV3StepKind.AGGREGATE, ['source']],
  [DataPrepV3StepKind.PROJECT, ['source']],
  [DataPrepV3StepKind.PIVOT, ['source']],
  [DataPrepV3StepKind.UNPIVOT, ['source']],
]);

/**
 * Every record of a TransformStepMap carries the operand ids its kind reads (`Source.TransformOperationId`, or both operands of
 * a Join or an Append) as strings, checked BEFORE the records are ordered or replayed: a record that lacks one is a shape
 * refusal naming the step key and the member. Without this check a Source-less step sat in the first ordering batch and the
 * builder's "the previous step" default filled the gap, so the result depended on the map's key order. A record that sets no
 * member, or is no object, is left for the replay's own variant refusal.
 */
function requireOperandRefs(map: { [id: string]: TransformStep }): void {
  for (const [id, ts] of Object.entries(map)) {
    const entry = memberEntry(ts);
    const kind = entry === undefined ? undefined : KIND_OF_MEMBER.get(entry[0]);
    if (entry === undefined || kind === undefined) {
      continue;
    }
    for (const member of OPERANDS_OF_KIND.get(kind) ?? []) {
      if (typeof read(read(entry[1], member), 'transformOperationId') !== 'string') {
        const wire = member.charAt(0).toUpperCase() + member.slice(1);
        // A refusal of the chain before any step is placed: stepIndex -1 carries the stepId and kind `chain` (no other kind is allowed
        // here), so the step's id and kind are named in the detail.
        throw new DataPrepStepError(
          -1,
          'chain',
          'CFQ-DATAPREP-005',
          `step '${id}' (${entry[0]}) lacks its ${wire}.TransformOperationId; every ${String(kind)} step names the step it reads`,
          'chain',
        );
      }
    }
  }
}

/** Records in an order where every operand precedes its reader (the builder admits earlier steps only); a reader of a step not in the map, or a cycle, is refused. */
function orderSteps(map: { [id: string]: TransformStep }): IDataPrepV3Step[] {
  const pending = new Map(Object.entries(map));
  const placed = new Set<string>();
  const out: IDataPrepV3Step[] = [];
  while (pending.size > 0) {
    const ready = Array.from(pending.entries()).filter(([, ts]) =>
      operandsOf(memberEntry(ts)?.[1]).every((o) => placed.has(o)),
    );
    if (ready.length === 0) {
      // A truly missing operand anywhere among the pending records is named first, whatever the key order; only when every
      // pending record's operands are pending too is the stall a cycle, named at the first pending record.
      for (const [id, ts] of pending) {
        const entry = memberEntry(ts);
        const missing = operandsOf(entry?.[1]).filter((o) => !placed.has(o) && !pending.has(o));
        if (missing.length > 0) {
          throw new DataPrepStepError(
            out.length,
            id,
            'CFQ-DATAPREP-005',
            `step '${id}' reads '${missing[0]}', which is not in TransformStepMap`,
            kindText(entry),
          );
        }
      }
      const [id, ts] = pending.entries().next().value as [string, TransformStep];
      throw new DataPrepStepError(
        out.length,
        id,
        'CFQ-DATAPREP-005',
        `step '${id}' is part of a cycle`,
        kindText(memberEntry(ts)),
      );
    }
    for (const [id, ts] of ready) {
      const entry = memberEntry(ts);
      out.push({
        id,
        // A member that is no TransformStep member keeps its own name as the kind, and replayV3 refuses the mismatch.
        kind: (KIND_OF_MEMBER.get(entry?.[0] ?? '') ?? entry?.[0]) as unknown as DataPrepV3StepKind,
        source: operandsOf(entry?.[1])[0],
        toTransformStep: () => ts,
      });
      placed.add(id);
      pending.delete(id);
    }
  }
  return out;
}

/**
 * Reads one record's `toTransformStep()` (the generated wire struct with exactly one member set),
 * checks the member against the record's `kind`, and calls the matching builder method; the ON
 * clause is parsed back into conditions by parseOnClause.
 */
function replayV3(
  b: DataPrepV3Builder,
  s: IDataPrepV3Step,
  registered: Set<string>,
  deriveSources: boolean,
  requireSource: boolean,
): void {
  const ts = s.toTransformStep();
  // A member set to null is absent, as the API's "non-null" rule and a JSON-sourced record spell it; a record that is no object sets none.
  const members = (ts !== null && typeof ts === 'object' ? Object.entries(ts) : []).filter(
    ([, v]) => v !== undefined && v !== null,
  ) as [string, StepBody][];
  if (members.length !== 1) {
    throw new Error(`a TransformStep sets exactly one member; this one sets ${members.length}`);
  }
  const [member, op] = members[0];
  const kind = KIND_OF_MEMBER.get(member);
  if (kind === undefined || kind !== s.kind) {
    throw new Error(`record says kind '${String(s.kind)}' but its TransformStep sets ${member}`);
  }
  /**
   * A required member of the wire struct, read before any builder call: a record that lacks one, or holds it as the wrong kind of
   * value (`shape`: the kind the replay goes on to use, as v2's `need` takes it), is a shape refusal (a plain Error,
   * CFQ-DATAPREP-005 through refusalParts) naming the member and the expected shape, never a TypeError out of a step constructor or a
   * `.trim`, which refusalParts would rethrow as a bug.
   */
  const need = <T = unknown>(name: V3ReplayMember, shape: MemberShape): T => {
    const value = op[name];
    if (value === undefined || value === null) {
      throw new Error(`${member} of step '${s.id}' lacks its ${name} member`);
    }
    if (!holdsShape(value, shape)) {
      throw new Error(
        `${member} of step '${s.id}' has a ${name} member that is not ${SHAPE_NOUN[shape]}`,
      );
    }
    return value as T;
  };
  /** A `{ TransformOperationId }` operand the kind reads, required as a string: the builder's "the previous step" default is never reached from a record. */
  const ref = (name: V3ReplayMember): string => {
    const id = read(need(name, 'map'), 'transformOperationId');
    if (typeof id !== 'string') {
      throw new Error(`${member} of step '${s.id}' lacks its ${name}.TransformOperationId`);
    }
    return id;
  };
  const source = read(op, 'source');
  const base = {
    id: s.id,
    // A JSON `Alias: null` is absent, like a missing Alias.
    alias: (read(op, 'alias') ?? undefined) as string | undefined,
    // The eight single-source kinds read `source` here; an Import reads none, and a Join or an Append reads its two operands below.
    // A record without a Source is refused when the caller asks for it (fromJson, whose key order must never matter); otherwise
    // (fromSteps) the builder's "the previous step" default fills it, as it did before the strict read existed.
    source:
      kind === DataPrepV3StepKind.IMPORT ||
      kind === DataPrepV3StepKind.JOIN ||
      kind === DataPrepV3StepKind.APPEND ||
      (!requireSource && (source === undefined || source === null))
        ? undefined
        : ref('source'),
  };
  /** The optional GroupByColumnNames of an Aggregate or a Pivot: absent is none, and a value that is no list of text is a shape refusal. */
  const groupByOf = (): string[] => {
    const value = read(op, 'groupByColumnNames');
    if (value === undefined || value === null) {
      return [];
    }
    if (!holdsShape(value, 'texts')) {
      throw new Error(
        `${member} of step '${s.id}' has a groupByColumnNames member that is not ${SHAPE_NOUN.texts}`,
      );
    }
    return value as string[];
  };
  /** The optional OutputColumnNameOverrides of a Join operand's properties: absent is none; properties that are no map, or overrides that are no list of maps, are a shape refusal. */
  const overridesOf = (
    properties: unknown,
    name: string,
  ): OutputColumnNameOverride[] | undefined => {
    if (properties === undefined || properties === null) {
      return undefined;
    }
    if (!holdsShape(properties, 'map')) {
      throw new Error(
        `${member} of step '${s.id}' has a ${name} member that is not ${SHAPE_NOUN.map}`,
      );
    }
    const overrides = read(properties, 'outputColumnNameOverrides');
    if (overrides === undefined || overrides === null) {
      return undefined;
    }
    if (!holdsShape(overrides, 'records')) {
      throw new Error(
        `${member} of step '${s.id}' has a ${name} member whose outputColumnNameOverrides is not ${SHAPE_NOUN.records}`,
      );
    }
    return overrides as OutputColumnNameOverride[];
  };
  /** A member of one CreateColumns entry, required as text; an entry that lacks it or holds another kind of value is a shape refusal, never a TypeError out of the expression. */
  const textOf = (value: unknown, name: string, index: number): string => {
    if (typeof value !== 'string') {
      throw new Error(
        `${member} of step '${s.id}' has a columns entry ${index} whose ${name} member is not ${SHAPE_NOUN.text}`,
      );
    }
    return value;
  };
  /** An optional text member: absent is none, and a value that is no text is a shape refusal. */
  const optionalText = (value: unknown, name: string): string | undefined => {
    if (value === undefined || value === null) {
      return undefined;
    }
    if (typeof value !== 'string') {
      throw new Error(
        `${member} of step '${s.id}' has a ${name} member that is not ${SHAPE_NOUN.text}`,
      );
    }
    return value;
  };
  switch (kind) {
    case DataPrepV3StepKind.IMPORT: {
      const sourceTableId = read(need('source', 'map'), 'sourceTableId');
      if (typeof sourceTableId !== 'string') {
        throw new Error(`${member} of step '${s.id}' has a source member without a sourceTableId`);
      }
      if (deriveSources && !registered.has(sourceTableId)) {
        b.physicalTable(sourceTableId, sourceTableId);
        registered.add(sourceTableId);
      }
      return void b.importStep({ id: s.id, sourceTableId, alias: base.alias });
    }
    case DataPrepV3StepKind.JOIN:
      return void b.joinStep({
        ...base,
        source: ref('leftOperand'),
        right: ref('rightOperand'),
        joinType: joinTypeFromGenerated(need('typeProp', 'text')),
        on: parseOnClause(need<string>('onClause', 'text')),
        leftOverrides: overridesOf(read(op, 'leftOperandProperties'), 'leftOperandProperties'),
        rightOverrides: overridesOf(read(op, 'rightOperandProperties'), 'rightOperandProperties'),
      });
    case DataPrepV3StepKind.APPEND:
      return void b.appendStep({
        ...base,
        source: ref('firstSource'),
        second: ref('secondSource'),
        appendedColumns: need<AppendedColumn[]>('appendedColumns', 'records'),
      });
    case DataPrepV3StepKind.CAST_COLUMN_TYPES:
      return void b.castColumnTypesStep({
        ...base,
        casts: need<CastColumnTypeOperation[]>('castColumnTypeOperations', 'records'),
      });
    case DataPrepV3StepKind.RENAME_COLUMNS:
      return void b.renameColumnsStep({
        ...base,
        renames: need<RenameColumnOperation[]>('renameColumnOperations', 'records'),
      });
    case DataPrepV3StepKind.CREATE_COLUMNS:
      return void b.createColumnsStep({
        ...base,
        columns: need<unknown[]>('columns', 'records').map((c, n) => ({
          name: textOf(read(c, 'columnName'), 'columnName', n),
          id: read(c, 'columnId') as string,
          expr: new Raw(textOf(read(c, 'expression'), 'expression', n)),
        })),
      });
    case DataPrepV3StepKind.FILTERS:
      return void b.filtersStep({
        ...base,
        filters: need<FilterOperation[]>('filterOperations', 'records'),
      });
    case DataPrepV3StepKind.AGGREGATE:
      return void b.aggregateStep({
        ...base,
        groupBy: groupByOf(),
        aggregations: need<Aggregation[]>('aggregations', 'records'),
      });
    case DataPrepV3StepKind.PROJECT:
      return void b.projectStep({ ...base, columns: need<string[]>('projectedColumns', 'texts') });
    case DataPrepV3StepKind.PIVOT:
      return void b.pivotStep({
        ...base,
        groupBy: groupByOf(),
        pivot: need<PivotConfiguration>('pivotConfiguration', 'map'),
        value: need<ValueColumnConfiguration>('valueColumnConfiguration', 'map'),
      });
    case DataPrepV3StepKind.UNPIVOT:
      return void b.unpivotStep({
        ...base,
        columns: need<ColumnToUnpivot[]>('columnsToUnpivot', 'records'),
        labelColumn: need<string>('unpivotedLabelColumnName', 'text'),
        valueColumn: need<string>('unpivotedValueColumnName', 'text'),
        // The wire ids are replayed as written, so a recipe deployed under other ids comes back byte for byte.
        labelColumnId: optionalText(read(op, 'unpivotedLabelColumnId'), 'unpivotedLabelColumnId'),
        valueColumnId: optionalText(read(op, 'unpivotedValueColumnId'), 'unpivotedValueColumnId'),
      });
  }
}

/**
 * A DataPrepConfiguration chain: SourceTableMap (max 32), TransformStepMap (max 256, chained by
 * Source.TransformOperationId), one DestinationTableMap entry, plus the SemanticModelConfiguration
 * CreateDataSet requires with it. The destination step's id is also the DestinationTable alias
 * (`destination(stepId)` carries no separate alias).
 * https://docs.aws.amazon.com/quicksight/latest/APIReference/API_DataPrepConfiguration.html
 * https://docs.aws.amazon.com/quicksight/latest/APIReference/API_SemanticModelConfiguration.html
 * https://docs.aws.amazon.com/quicksight/latest/APIReference/API_SemanticTable.html
 */
export class DataPrepV3 implements IDataPrep {
  public static builder(): DataPrepV3Builder {
    return new DataPrepV3Builder();
  }

  /**
   * Rebuild from step objects (the eleven classes, or any object carrying `toTransformStep()`),
   * re-running the builder's checks. `sources` is the SourceTableMap; when omitted, each distinct
   * Import SourceTableId is registered as a physical table of that id. `destination` is the
   * destination step id; when omitted, the terminal step is the destination. A bad source or
   * destination is a DataPrepStepError at stepIndex -1, a chain-level refusal: kind and step id
   * `chain` in the one text, the detail naming the source table or the destination; a step's throw
   * names the record's kind and id. A single-source record whose `toTransformStep()` carries no Source reads the step before it,
   * as the builder's own default does; `fromJson` requires every record to name its Source.
   */
  public static fromSteps(
    steps: IDataPrepV3Step[],
    sources?: { [id: string]: SourceTable },
    destination?: string,
  ): DataPrepV3 {
    return DataPrepV3.rebuild(steps, sources, destination, false);
  }

  /** `fromSteps`, with `requireSource` choosing whether a single-source record without a Source is refused or reads the previous step. */
  private static rebuild(
    steps: IDataPrepV3Step[],
    sources: { [id: string]: SourceTable } | undefined,
    destination: string | undefined,
    requireSource: boolean,
  ): DataPrepV3 {
    const b = DataPrepV3.builder();
    const registered = new Set<string>();
    for (const [id, table] of Object.entries(sources ?? {})) {
      try {
        // A source table that is no record (a JSON null, a string) is a shape refusal of the chain, never a TypeError out of the reads below.
        if (table === null || typeof table !== 'object') {
          throw new Error(`source table '${id}' is not a record`);
        }
        if ((table.dataSet === undefined) === (table.physicalTableId === undefined)) {
          throw new Error(`source table '${id}' sets exactly one of DataSet and PhysicalTableId`);
        }
        if (table.dataSet) {
          // The wire struct carries an arn and InputColumns and no construct, so the root struct rebuilt here binds nothing.
          b.parentDataSet(id, {
            dataSetArn: table.dataSet.dataSetArn,
            inputColumns: table.dataSet.inputColumns,
          });
        } else {
          b.physicalTable(id, table.physicalTableId!);
        }
        registered.add(id);
      } catch (e) {
        // refusalParts rethrows InvalidDatasetIdentifierError (a source table id outside the placeholder identifier rule) unchanged, so it is never wrapped here.
        const p = refusalParts(e, 'chain');
        throw new DataPrepStepError(-1, 'chain', p.ruleId, p.detail, 'chain');
      }
    }
    steps.forEach((s, i) => {
      try {
        replayV3(b, s, registered, sources === undefined, requireSource);
      } catch (e) {
        const p = refusalParts(e, s.id);
        throw new DataPrepStepError(i, p.step, p.ruleId, p.detail, String(s.kind));
      }
    });
    if (destination !== undefined) {
      try {
        b.destination(destination);
      } catch (e) {
        const p = refusalParts(e, 'chain');
        throw new DataPrepStepError(-1, 'chain', p.ruleId, p.detail, 'chain');
      }
    }
    try {
      return b.toDataPrep();
    } catch (e) {
      // toDataPrep()'s own chain-level checks (no step at all; an unread step beside the destination) are DataPrepStepError(-1, 'chain', 'CFQ-DATAPREP-005', cause, 'chain'), which refusalParts reads back into the same five fields; the wrap covers a plain Error, so a factory lets no internal class escape.
      const p = refusalParts(e, 'chain');
      throw new DataPrepStepError(-1, 'chain', p.ruleId, p.detail, 'chain');
    }
  }

  /**
   * Deserialize the public API JSON, an object holding `DataPrepConfiguration` and
   * `SemanticModelConfiguration` as the DataSet request spells them (PascalCase; the MCP
   * simulate_dataprep input for v3). The steps are ordered by their Source chaining, so the key
   * order of TransformStepMap does not matter; the sources are the SourceTableMap as written; the
   * destination is the one DestinationTableMap entry's step. SemanticModelConfiguration is not
   * read: toSemanticModelConfiguration regenerates it over the destination.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  public static fromJson(json: { [key: string]: any }): DataPrepV3 {
    const chainRefusal = (detail: string): DataPrepStepError =>
      new DataPrepStepError(-1, 'chain', 'CFQ-DATAPREP-005', detail, 'chain');
    const raw = json === null || typeof json !== 'object' ? undefined : json.DataPrepConfiguration;
    // `null`, a string or a number is no configuration either; every structural read below is guarded the same way.
    const cfg =
      raw !== null && typeof raw === 'object'
        ? (fromApiJson(raw) as DataPrepConfiguration)
        : undefined;
    if (cfg === undefined) {
      throw chainRefusal('the JSON holds no DataPrepConfiguration');
    }
    const asMap = <T>(value: unknown, member: string): { [id: string]: T } => {
      if (value === undefined || value === null) {
        return {};
      }
      if (typeof value !== 'object' || Array.isArray(value)) {
        throw chainRefusal(`DataPrepConfiguration.${member} is not a map`);
      }
      return value as { [id: string]: T };
    };
    const destinationMap = asMap<unknown>(cfg.destinationTableMap, 'DestinationTableMap');
    const destinations = Object.entries(destinationMap);
    if (destinations.length !== 1) {
      throw chainRefusal(
        `DestinationTableMap holds ${destinations.length} entries; a DataPrepConfiguration has exactly one`,
      );
    }
    const [destinationKey, destination] = destinations[0];
    const destinationStep = read(read(destination, 'source'), 'transformOperationId');
    if (typeof destinationStep !== 'string') {
      throw chainRefusal(
        `DestinationTableMap entry '${destinationKey}' lacks its Source.TransformOperationId`,
      );
    }
    const stepMap = asMap<TransformStep>(cfg.transformStepMap, 'TransformStepMap');
    // Every record names the steps it reads before anything is ordered or replayed, so the key order can never change the result.
    requireOperandRefs(stepMap);
    return DataPrepV3.rebuild(
      orderSteps(stepMap),
      asMap<SourceTable>(cfg.sourceTableMap, 'SourceTableMap'),
      destinationStep,
      true,
    );
  }

  public readonly version = DataPrepVersion.V3;

  public readonly sources: { [id: string]: SourceTable };
  public readonly steps: IDataPrepV3Step[];
  public readonly parentDataSets: { [sourceTableId: string]: ParentDataSet };

  /**
   * `sources` is the generated SourceTableMap (a parent source as the generated ParentDataSet struct, written by the
   * builder from the root struct). `parentDataSets` holds the root ParentDataSet structs as the builder was given them,
   * keyed by SOURCE TABLE ID (the identifier of the `${cfq:dataset:<sourceTableId>}` placeholder, never the parent's
   * resource id), so a DataSet reads each entry whose `dataSet` is set as a dependency edge and resolves the placeholder.
   * An entry with no inputColumns is the simulator's chain-level CFQ-DATAPREP-014, not a construction-time refusal.
   * A chain rebuilt from the wire carries `{ dataSetArn, inputColumns }` here and binds no construct.
   */
  public constructor(
    sources: { [id: string]: SourceTable },
    steps: IDataPrepV3Step[],
    public readonly destination: string,
    parentDataSets: { [sourceTableId: string]: ParentDataSet } = {},
  ) {
    assertAlias(destination, 'DestinationTable.Alias', 'destination');
    // The source table record and the step list are copied: a record the caller changes afterwards does not reach the chain,
    // and only the caller's OWN entries are read, so a key inherited from a prototype is never a source table. The parent
    // dataset records keep their constructs by reference (a construct is not data); the step objects are shared (each is
    // immutable once built).
    this.sources = Object.fromEntries(
      Object.entries(sources).map(([id, table]) => [id, copyOf(table)]),
    );
    this.steps = [...steps];
    assertDistinctAliases(this.steps);
    this.parentDataSets = Object.fromEntries(Object.entries(parentDataSets));
  }

  /**
   * True when the chain holds a step the service runs on SPICE only: Append, Aggregate, Pivot, Unpivot, or a
   * CastColumnTypesStep whose cast sets SubType ("Sub types are only available for decimal columns that are part of a SPICE
   * dataset", https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CastColumnTypeOperation.html). The casts are
   * read from each step's wire struct, so a SubType that arrived through the wire counts too.
   */
  public get requiresSpice(): boolean {
    const spiceOnly = new Set([
      DataPrepV3StepKind.APPEND,
      DataPrepV3StepKind.AGGREGATE,
      DataPrepV3StepKind.PIVOT,
      DataPrepV3StepKind.UNPIVOT,
    ]);
    return this.steps.some(
      (s) =>
        spiceOnly.has(s.kind) ||
        (s.toTransformStep().castColumnTypesStep?.castColumnTypeOperations ?? []).some(
          (c) => c.subType !== undefined,
        ),
    );
  }

  public toDataPrepConfiguration(): DataPrepConfiguration {
    const transformStepMap: DataPrepConfiguration['transformStepMap'] = {};
    for (const s of this.steps) {
      // A copy, so a caller that changes the returned configuration changes neither this chain nor a later synth.
      transformStepMap[s.id] = copyOf(s.toTransformStep());
    }
    return {
      sourceTableMap: Object.fromEntries(
        Object.entries(this.sources).map(([id, table]) => [id, copyOf(table)]),
      ),
      transformStepMap,
      destinationTableMap: {
        output: { alias: this.destination, source: { transformOperationId: this.destination } },
      },
    };
  }

  public toSemanticModelConfiguration(): SemanticModelConfiguration {
    return { tableMap: { output: { alias: this.destination, destinationTableId: 'output' } } };
  }

  public toDataSetProperties(
    _physicalTableId: string,
    _mainColumns: string[],
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  ): { [key: string]: any } {
    const cfg = this.toDataPrepConfiguration();
    const semantic = this.toSemanticModelConfiguration();
    return {
      DataPrepConfiguration: toApiJson({
        sourceTableMap: new MapKeys(cfg.sourceTableMap),
        transformStepMap: new MapKeys(cfg.transformStepMap),
        destinationTableMap: new MapKeys(cfg.destinationTableMap),
      }),
      SemanticModelConfiguration: toApiJson({ tableMap: new MapKeys(semantic.tableMap ?? {}) }),
    };
  }
}
