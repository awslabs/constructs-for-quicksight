// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { MapKeys, toApiJson } from '../../constructs/serialize';
import { DataPrepStepError } from '../../errors';
import { Raw } from '../../expr';
import { JoinInstruction, LogicalTable, TransformOperation } from '../../generated';
import { MEMBER_NAMES } from '../../generated/names';
import { fromApiJson } from '../api-json';
import { DataPrepVersion, IDataPrep } from '../contract';
import { refusalParts } from '../refusal';
// builder.ts imports this file back; each side uses the other only inside method bodies, never at module top level.
import { DataPrepV2Builder } from './builder';
import { DataPrepV2Join, JoinCondition, JoinType } from './join';
import {
  MemberShape,
  SHAPE_NOUN,
  buildLogicalTableMap,
  holdsShape,
  joinTypeFromGenerated,
  parseOnClause,
  qsTypeFromColumnDataType,
} from './logical-table-map';
import { operationKind, v2StepName } from './rules/apply-step';

/**
 * The generated struct members the replay reads through `need`, by their camelCase names. `need` accepts only these, so a
 * misspelled member is a compile error, and the replay test checks every one against the generated member-name table.
 */
export const V2_REPLAY_MEMBERS = [
  'source',
  'leftOperand',
  'rightOperand',
  'dataTransforms',
  'onClause',
  'typeProp',
  'columnName',
  'newColumnName',
  'newColumnType',
  'columns',
  'expression',
  'tags',
  'tagNames',
  'parameterName',
  'projectedColumns',
  'newDefaultValues',
  'stringStaticValues',
] as const;

type V2ReplayMember = (typeof V2_REPLAY_MEMBERS)[number];

/**
 * A member a factory dereferences, read before the dereference: a record that lacks it, or holds it as the wrong kind of
 * value, is a shape refusal (a plain Error, CFQ-DATAPREP-005 through refusalParts, in the one text at the element's own
 * step), never a TypeError out of a `.map`, a spread or a `.trim`. `what` names the record for the message
 * (`TagColumnOperation`, `JoinInstruction 'j0'`); `member` is spelled in the API's casing in the message; `shape` is the kind
 * of value the factory goes on to use (a list is spread or mapped, text is trimmed or looked up, a map is read member by member);
 * it is required, so no call can skip the kind check.
 */
function need<T>(
  value: T | undefined | null,
  what: string,
  member: V2ReplayMember,
  shape: MemberShape,
): T {
  const wire = Object.hasOwn(MEMBER_NAMES, member) ? MEMBER_NAMES[member] : member;
  if (value === undefined || value === null) {
    throw new Error(`${what} lacks its ${wire} member`);
  }
  if (!holdsShape(value, shape)) {
    throw new Error(`${what} has a ${wire} member that is not ${SHAPE_NOUN[shape]}`);
  }
  return value;
}

/**
 * A LogicalTableMap data preparation: DataTransforms applied to one physical table, with joins.
 * https://docs.aws.amazon.com/quicksight/latest/APIReference/API_LogicalTable.html
 */
export class DataPrepV2 implements IDataPrep {
  public static builder(): DataPrepV2Builder {
    return new DataPrepV2Builder();
  }

  /**
   * Rebuild from plain operation records (step objects a caller already holds), re-running the
   * builder's shape checks. Every throw is a DataPrepStepError in the one text: the builder's
   * StepRefusal gives the rule id, the step and the detail; any other error is a shape refusal
   * (CFQ-DATAPREP-005) at the element's own step name.
   */
  public static fromSteps(steps: TransformOperation[], joins: DataPrepV2Join[] = []): DataPrepV2 {
    const b = DataPrepV2.builder();
    joins.forEach((j, i) => {
      try {
        b.join(j.right, j.joinType, j.on);
      } catch (e) {
        const p = refusalParts(e, `join-${i}`);
        throw new DataPrepStepError(i, p.step, p.ruleId, p.detail, 'join');
      }
    });
    steps.forEach((op, i) => {
      let kind = 'TransformOperation';
      // The simulator's own variant check: a record with zero or several members is CFQ-DATAPREP-008 here as there, at the
      // walker's pre-kind name `transform-<i>`; once the member is known the step is `<kind>-<i>` (v2StepName, the simulator's
      // name for the same step), so a shape refusal of a member the replay reads (`TagColumnOperation lacks its Tags member`)
      // and the builder's own refusals name the step alike.
      let step = `transform-${i}`;
      try {
        kind = String(operationKind(op, step));
        step = v2StepName(kind, i);
        replay(b, op);
      } catch (e) {
        const p = refusalParts(e, step);
        throw new DataPrepStepError(i, p.step, p.ruleId, p.detail, kind);
      }
    });
    return b.toDataPrep();
  }

  /**
   * Deserialize a public API LogicalTableMap value (PascalCase, the MCP simulate_dataprep input for
   * v2): the one logical table no JoinInstruction reads is the terminal table and carries the main
   * steps; each JoinInstruction on the way back to the main physical table becomes one join whose
   * right side is the right operand's physical table, its own DataTransforms minus the trailing
   * `<name>__join_<i>` collision renames the lowering added, and the ON clause with those renames
   * undone. The JSON carries no column schema, so each right side's `table` has no columns and the
   * simulator reads it from options.sources by physical table id; the names of the columns the lowering renamed are kept
   * on the right side (`collisionRenames`), so lowering the rebuilt chain again writes the
   * same OnClause and rename operations, in the same order, for the index each join then has. Shapes the lowering never writes (a left operand with
   * transforms, a DataSetArn operand, two terminal tables) and a malformed record (a table without
   * Source, a JoinInstruction without OnClause or an operand, an operation without the member it
   * dereferences) are refused with DataPrepStepError, never a TypeError.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  public static fromJson(json: { [key: string]: any }): DataPrepV2 {
    // `null`, a list, a string or a number is no LogicalTableMap: the same chain-level refusal v3 gives a JSON with no configuration.
    if (json === null || typeof json !== 'object' || Array.isArray(json)) {
      throw new DataPrepStepError(
        -1,
        'chain',
        'CFQ-DATAPREP-005',
        'the JSON holds no LogicalTableMap',
        'chain',
      );
    }
    const map = fromApiJson(json, true) as { [id: string]: LogicalTable };
    // Every read of the map by a user-supplied id is an own-property read: a table or column named `constructor`, `toString`,
    // `valueOf` or `__proto__` is an ordinary key and never resolves to an Object.prototype member (the shape JJJ-2 fixed in the lowering).
    const table = (id: string): LogicalTable | undefined =>
      Object.hasOwn(map, id) ? map[id] : undefined;
    const ids = Object.keys(map);
    // Problems of the map itself are chain-level: stepIndex -1, kind and step id `chain`; the detail names what failed.
    if (ids.length === 0) {
      throw new DataPrepStepError(
        -1,
        'chain',
        'CFQ-DATAPREP-005',
        'the LogicalTableMap holds no logical table',
        'chain',
      );
    }
    // Every structural read of a table happens after the table's shape is checked: a table with no Source, or a JoinInstruction
    // without both operand ids, is a chain-level shape refusal naming the table, never a TypeError out of a later read.
    const operands = new Set<string>();
    for (const [id, lt] of Object.entries(map)) {
      try {
        const source = need(lt?.source, `logical table '${id}'`, 'source', 'map');
        // DataTransforms is spread and measured below by id, so a value that is not a list is refused here, naming the table.
        if (lt.dataTransforms !== undefined && lt.dataTransforms !== null) {
          need(lt.dataTransforms, `logical table '${id}'`, 'dataTransforms', 'list');
        }
        const j = source.joinInstruction;
        if (j !== undefined && j !== null) {
          operands.add(need(j.leftOperand, `JoinInstruction of '${id}'`, 'leftOperand', 'text'));
          operands.add(need(j.rightOperand, `JoinInstruction of '${id}'`, 'rightOperand', 'text'));
        }
      } catch (e) {
        const p = refusalParts(e, 'chain');
        throw new DataPrepStepError(-1, 'chain', p.ruleId, p.detail, 'chain');
      }
    }
    const terminals = ids.filter((id) => !operands.has(id));
    if (terminals.length !== 1) {
      throw new DataPrepStepError(
        -1,
        'chain',
        'CFQ-DATAPREP-005',
        `expected one terminal logical table, found ${terminals.length} (${terminals.join(', ')})`,
        'chain',
      );
    }
    const steps = [...(table(terminals[0])?.dataTransforms ?? [])];
    // Walk from the terminal table back to the main table and collect the JoinInstructions in reverse order (terminal first),
    // checking nothing yet; the walk stops at a join whose left operand is not in the map (the chain cannot continue past it).
    // The walk keeps a visited set of table ids and caps at `ids.length` steps: a map whose left operands loop back
    // (t -> x -> y -> x) would otherwise never end, so a revisit is the one check made mid-walk and it is chain-level
    // (stepIndex -1), because no forward index exists for a chain that has no main table.
    // Every refusal below names the forward join index, the join's position counted from the main table, which is the index
    // `joins` has in the rebuilt chain and the index a user reads in `prep.joins`; it is known only once the chain is counted,
    // so the checks run over the reversed list and never mid-walk.
    const reversed: {
      readonly j: JoinInstruction;
      readonly left?: LogicalTable;
      readonly right?: LogicalTable;
    }[] = [];
    let current: LogicalTable | undefined = table(terminals[0]);
    const visited = new Set<string>([terminals[0]]);
    while (current?.source.joinInstruction) {
      const j: JoinInstruction = current.source.joinInstruction;
      if (visited.has(j.leftOperand) || reversed.length >= ids.length) {
        throw new DataPrepStepError(
          -1,
          'chain',
          'CFQ-DATAPREP-005',
          `join chain revisits ${j.leftOperand}`,
          'chain',
        );
      }
      visited.add(j.leftOperand);
      reversed.push({ j, left: table(j.leftOperand), right: table(j.rightOperand) });
      current = table(j.leftOperand);
    }
    const joins: DataPrepV2Join[] = [];
    reversed.reverse().forEach(({ j, left, right }, i) => {
      const joinStep = `join-${i}`;
      if (!left || !right) {
        throw new DataPrepStepError(
          i,
          joinStep,
          'CFQ-DATAPREP-005',
          `join operand '${left ? j.rightOperand : j.leftOperand}' is not in the LogicalTableMap`,
          'join',
        );
      }
      if ((left.dataTransforms?.length ?? 0) > 0) {
        throw new DataPrepStepError(
          i,
          joinStep,
          'CFQ-DATAPREP-005',
          `left operand '${j.leftOperand}' carries DataTransforms; the chain puts every main transform on the terminal table`,
          'join',
        );
      }
      const physicalTableId = right.source.physicalTableId;
      if (physicalTableId === undefined) {
        throw new DataPrepStepError(
          i,
          joinStep,
          'CFQ-DATAPREP-005',
          `right operand '${j.rightOperand}' is not a physical table`,
          'join',
        );
      }
      const own = [...(right.dataTransforms ?? [])];
      // The lowering's collision renames are exactly `<name>` -> `<name>__join_<i>` for THIS join's forward index (rightSideRenames in
      // logical-table-map.ts writes `${n}__join_${joinIndex}`), appended after the right side's own steps; only a trailing rename of
      // that exact shape is undone, so a user's own rename to a name that merely ends in `__join_<digits>` survives the round trip.
      // A Map, so a renamed column called `constructor` or `__proto__` is an ordinary key.
      const undo = new Map<string, string>();
      for (
        let last = own[own.length - 1]?.renameColumnOperation;
        last !== undefined && last.newColumnName === `${last.columnName}__join_${i}`;
        last = own[own.length - 1]?.renameColumnOperation
      ) {
        undo.set(last.newColumnName, last.columnName);
        own.pop();
      }
      let on: JoinCondition[];
      let joinType: JoinType;
      try {
        // A missing OnClause or Type, a clause outside the lowering's shape, or a Type outside the four: each a plain Error, a shape
        // refusal of this join (refusalParts maps it to CFQ-DATAPREP-005 with the message as the detail, named by forward index and id).
        const clause = need(j.onClause, `JoinInstruction '${joinStep}'`, 'onClause', 'text');
        on = parseOnClause(clause).map((c) => ({
          left: c.left,
          right: undo.get(c.right) ?? c.right,
        }));
        joinType = joinTypeFromGenerated(
          need(j.typeProp, `JoinInstruction '${joinStep}'`, 'typeProp', 'text'),
        );
      } catch (e) {
        const p = refusalParts(e, joinStep);
        throw new DataPrepStepError(i, p.step, p.ruleId, p.detail, 'join');
      }
      // The right side's own transforms are rebuilt through fromSteps; a refusal there is this join's, at `join-<i>/<inner step>`,
      // the path the simulator gives the same step, never the text of a main-chain step.
      let prep: DataPrepV2 | undefined;
      if (own.length > 0) {
        try {
          prep = DataPrepV2.fromSteps(own);
        } catch (e) {
          if (DataPrepStepError.isDataPrepStepError(e)) {
            const inner = e as DataPrepStepError;
            throw new DataPrepStepError(
              i,
              `${joinStep}/${inner.stepId}`,
              inner.ruleId,
              inner.causeMessage,
              'join',
            );
          }
          throw e;
        }
      }
      // The columns the lowering renamed for this join, by their original names and in the order it wrote them, kept on the right
      // side so a re-lowering of a right side with no columns derives the same OnClause and rename operations, with whatever index
      // the join then has. `undo` was filled last rename first, so the names are reversed back into the lowering's order.
      const collisionRenames = Array.from(undo.values()).reverse();
      joins.push({
        right: {
          physicalTableId,
          table: { name: physicalTableId, columns: [] },
          ...(prep !== undefined ? { prep } : {}),
          collisionRenames,
        },
        joinType,
        on,
      });
    });
    // `current` is the main table here: a walk that ended on a missing left operand has already thrown at forward index 0 above.
    if (current?.source.physicalTableId === undefined) {
      throw new DataPrepStepError(
        -1,
        'chain',
        'CFQ-DATAPREP-005',
        'the main logical table is not a physical table',
        'chain',
      );
    }
    return DataPrepV2.fromSteps(steps, joins);
  }

  public readonly version: DataPrepVersion = DataPrepVersion.V2;

  public constructor(
    public readonly steps: TransformOperation[],
    public readonly joins: DataPrepV2Join[],
  ) {}

  /**
   * True when a cast sets SubType: "Sub types are only available for decimal columns that are part
   * of a SPICE dataset" (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CastColumnTypeOperation.html).
   * No other v2 operation is SPICE-only. A SubType can arrive through rawOperation or fromJson, so
   * the steps are read, not the builder's typed calls; and a join's right side deploys its own
   * `prep.steps` on `r<i>`, so those are read too: a SubType cast on a lookup table makes the
   * whole dataset SPICE-only as surely as one on the main chain.
   */
  public get requiresSpice(): boolean {
    const deployed = [...this.steps, ...this.joins.flatMap((j) => j.right.prep?.steps ?? [])];
    return deployed.some((op) => op.castColumnTypeOperation?.subType !== undefined);
  }

  /**
   * The LogicalTableMap for this chain, keyed `main`, `r<i>`, `j<i>` (0-based). `leftColumns` are the
   * physical table's column names (what toDataSetProperties receives as mainColumns); the DataSet
   * construct passes them so right-side duplicates are renamed before each join.
   */
  public toLogicalTableMap(
    physicalTableId: string,
    leftColumns: string[],
  ): { [id: string]: LogicalTable } {
    return buildLogicalTableMap(this, physicalTableId, leftColumns);
  }

  /**
   * `{ LogicalTableMap }` in API casing. `mainColumns` are the main table's column names (the
   * DataSet construct passes its physical table's), so the collision renames and the simulator agree.
   */
  public toDataSetProperties(
    physicalTableId: string,
    mainColumns: string[],
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  ): { [key: string]: any } {
    return {
      LogicalTableMap: toApiJson(new MapKeys(this.toLogicalTableMap(physicalTableId, mainColumns))),
    };
  }
}

/**
 * Maps each record onto the builder method, so every shape check runs; a record the builder has no
 * typed method for goes through `rawOperation`.
 */
function replay(b: DataPrepV2Builder, op: TransformOperation): void {
  if (op.projectOperation) {
    // A ProjectOperation without ProjectedColumns is kept as written, so the simulator's shape refusal (CFQ-DATAPREP-005) still fires.
    if (op.projectOperation.projectedColumns === undefined) {
      b.rawOperation(op);
    } else {
      b.project([
        ...need(
          op.projectOperation.projectedColumns,
          'ProjectOperation',
          'projectedColumns',
          'list',
        ),
      ]);
    }
  } else if (op.renameColumnOperation) {
    const r = op.renameColumnOperation;
    b.rename(
      need(r.columnName, 'RenameColumnOperation', 'columnName', 'text'),
      need(r.newColumnName, 'RenameColumnOperation', 'newColumnName', 'text'),
    );
  } else if (op.castColumnTypeOperation) {
    const c = op.castColumnTypeOperation;
    if (c.subType !== undefined) {
      b.rawOperation(op);
    } else {
      b.cast(
        need(c.columnName, 'CastColumnTypeOperation', 'columnName', 'text'),
        qsTypeFromColumnDataType(
          need(c.newColumnType, 'CastColumnTypeOperation', 'newColumnType', 'text'),
        ),
        c.format,
      );
    }
  } else if (op.filterOperation) {
    if (op.filterOperation.conditionExpression !== undefined) {
      b.filter(new Raw(op.filterOperation.conditionExpression));
    } else {
      b.rawOperation(op);
    }
  } else if (op.createColumnsOperation) {
    b.createColumns(
      need(op.createColumnsOperation.columns, 'CreateColumnsOperation', 'columns', 'list').map(
        (c) => {
          if (c === null || typeof c !== 'object') {
            throw new Error('CreateColumnsOperation holds a Columns entry that is not a map');
          }
          return {
            name: need(c.columnName, 'CalculatedColumn', 'columnName', 'text'),
            id: c.columnId,
            expr: new Raw(need(c.expression, 'CalculatedColumn', 'expression', 'text')),
          };
        },
      ),
    );
  } else if (op.tagColumnOperation) {
    const t = op.tagColumnOperation;
    b.tag(need(t.columnName, 'TagColumnOperation', 'columnName', 'text'), [
      ...need(t.tags, 'TagColumnOperation', 'tags', 'list'),
    ]);
  } else if (op.untagColumnOperation) {
    const u = op.untagColumnOperation;
    b.untag(need(u.columnName, 'UntagColumnOperation', 'columnName', 'text'), [
      ...need(u.tagNames, 'UntagColumnOperation', 'tagNames', 'list'),
    ]);
  } else if (op.overrideDatasetParameterOperation) {
    const o = op.overrideDatasetParameterOperation;
    need(o.parameterName, 'OverrideDatasetParameterOperation', 'parameterName', 'text');
    // The typed method writes `{ stringStaticValues }` alone, so it replays only a record whose NewDefaultValues holds exactly that
    // key and no NewParameterName; every other shape (integer, decimal or datetime values, a mix, a rename) goes through rawOperation byte for byte.
    // A NewDefaultValues that is present must be a map before it is key-walked (a string would read its indices).
    const values =
      o.newDefaultValues === undefined
        ? undefined
        : need(o.newDefaultValues, 'OverrideDatasetParameterOperation', 'newDefaultValues', 'map');
    const stringsOnly =
      values !== undefined &&
      values.stringStaticValues !== undefined &&
      Object.keys(values).filter((k) => values[k as keyof typeof values] !== undefined).length ===
        1;
    if (stringsOnly && o.newParameterName === undefined) {
      b.overrideParameter(o.parameterName, [
        ...need(values.stringStaticValues, 'NewDefaultValues', 'stringStaticValues', 'list'),
      ]);
    } else {
      b.rawOperation(op);
    }
  } else {
    throw new Error('a TransformOperation with no recognized member');
  }
}
