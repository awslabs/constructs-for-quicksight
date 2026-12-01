// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  ColumnDataType,
  JoinType as GeneratedJoinType,
  LogicalTable,
  TransformOperation,
} from '../../generated';
import { QsType } from '../../types';
import { Field } from '../../expr';
import { assertAlias, assertIdShape } from '../ids';
import { StepRefusal } from '../refusal';
// builder.ts imports this file back; each side uses the other only inside function bodies, never at module top level.
import { DATA_TRANSFORMS_MAX, assertJoinShape } from './builder';
import type { DataPrepV2 } from './dataprep-v2';
import { DataPrepV2Join, JoinCondition, JoinType } from './join';

/** JoinInstruction.OnClause 1-512 characters (API_JoinInstruction.html). */
export const ON_CLAUSE_MAX = 512;
/** CreateDataSet.LogicalTableMap at most 64 entries (API_CreateDataSet.html). */
export const LOGICAL_TABLE_MAP_MAX = 64;

const SHAPE = 'CFQ-DATAPREP-005';

/**
 * This module's join type to the generated one. The two enums spell INNER, OUTER, LEFT and RIGHT
 * alike; one string enum is never assigned or cast to the other, so the pairs are listed.
 */
const GENERATED_JOIN_TYPE: ReadonlyMap<JoinType, GeneratedJoinType> = new Map([
  [JoinType.INNER, GeneratedJoinType.INNER],
  [JoinType.OUTER, GeneratedJoinType.OUTER],
  [JoinType.LEFT, GeneratedJoinType.LEFT],
  [JoinType.RIGHT, GeneratedJoinType.RIGHT],
]);

/** The inverse of GENERATED_JOIN_TYPE, keyed by the generated member's string value (what the wire JSON carries). */
const JOIN_TYPE_OF_GENERATED: ReadonlyMap<string, JoinType> = new Map(
  Array.from(GENERATED_JOIN_TYPE, ([ours, generated]) => [String(generated), ours]),
);

/**
 * The generated ColumnDataType to this package's QsType, by member name: the four cast targets. The same rule as the
 * join types: one string enum is never cast to the other, so the pairs are listed and an unknown value is refused.
 */
const QS_TYPE_OF_COLUMN_DATA_TYPE: ReadonlyMap<string, QsType> = new Map([
  [String(ColumnDataType.STRING), QsType.STRING],
  [String(ColumnDataType.INTEGER), QsType.INTEGER],
  [String(ColumnDataType.DECIMAL), QsType.DECIMAL],
  [String(ColumnDataType.DATETIME), QsType.DATETIME],
]);

/** The kind of value a member of a replayed record must hold: a list, a list of maps, a list of text, text, or a map (a non-null object that is not a list). */
export type MemberShape = 'list' | 'records' | 'texts' | 'text' | 'map';

/** The noun a refusal uses for each shape. */
export const SHAPE_NOUN: Readonly<Record<MemberShape, string>> = {
  list: 'a list',
  records: 'a list of maps',
  texts: 'a list of text',
  text: 'text',
  map: 'a map',
};

function isMap(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether `value` has the kind of content `shape` names; a list of maps is a list whose every entry is a map. */
export function holdsShape(value: unknown, shape: MemberShape): boolean {
  switch (shape) {
    case 'list':
      return Array.isArray(value);
    case 'records':
      return Array.isArray(value) && value.every(isMap);
    case 'texts':
      return Array.isArray(value) && value.every((v) => typeof v === 'string');
    case 'text':
      return typeof value === 'string';
    case 'map':
      return isMap(value);
  }
}

/** A JoinInstruction.Type (or JoinOperation.Type) value as this module's JoinType; a value outside the four is a plain Error (a shape refusal through refusalParts). */
export function joinTypeFromGenerated(value: unknown): JoinType {
  const ours = JOIN_TYPE_OF_GENERATED.get(String(value));
  if (ours === undefined) {
    throw new Error(`join Type '${String(value)}' is not one of INNER, OUTER, LEFT, RIGHT`);
  }
  return ours;
}

/** A CastColumnTypeOperation.NewColumnType value as a QsType; a value outside the four cast targets is a plain Error (a shape refusal through refusalParts). */
export function qsTypeFromColumnDataType(value: unknown): QsType {
  const ours = QS_TYPE_OF_COLUMN_DATA_TYPE.get(String(value));
  if (ours === undefined) {
    throw new Error(
      `NewColumnType '${String(value)}' is not one of STRING, INTEGER, DECIMAL, DATETIME`,
    );
  }
  return ours;
}

/** The renamed name when `name` is an own entry of the map, else `name`; a column named `constructor` or `toString` never reads an inherited property. */
function renamed(renames: { [from: string]: string }, name: string): string {
  return Object.prototype.hasOwnProperty.call(renames, name) ? renames[name] : name;
}

/**
 * `{left} = {right} AND ...`, with right names mapped through the pre-join renames. Each name is written through `Field`, the
 * one spelling of a field name, so a name that needs an escape is written with it; every caller checks the names with
 * assertJoinColumnName first, which refuses a name that holds a brace or needs an escape, because parseOnClause reads the pairs
 * back without escapes.
 */
export function renderOnClause(
  on: JoinCondition[],
  rightRenames: { [from: string]: string },
): string {
  return on
    .map(
      (c) =>
        `${new Field(c.left).render()} = ${new Field(renamed(rightRenames, c.right)).render()}`,
    )
    .join(' AND ');
}

/** Exactly the pair spelling renderOnClause writes, one space on each side of `=`: this pattern and the re-render check in parseOnClause agree, so `{a}={b}` or a lowercase `and` is refused by both and never read by one and dropped by the other. */
const ON_PAIR = /\{([^{}]+)\} = \{([^{}]+)\}/g;

/**
 * `{left} = {right} AND ...` back into conditions, the inverse of renderOnClause. Refused unless
 * re-rendering the parsed pairs reproduces the trimmed input byte for byte, so nothing the parser
 * did not read (an OR, a comparison, a stray operator, another spacing or case of the separators)
 * is silently dropped.
 */
export function parseOnClause(onClause: string): JoinCondition[] {
  const trimmed = onClause.trim();
  const pairs = Array.from(trimmed.matchAll(ON_PAIR)).map((m) => ({ left: m[1], right: m[2] }));
  if (pairs.length === 0 || renderOnClause(pairs, {}) !== trimmed) {
    throw new Error(
      `OnClause '${onClause}' is not a chain of '{left} = {right}' pairs joined by ' AND '; the lowering writes no other shape, so it cannot be read back`,
    );
  }
  return pairs;
}

/**
 * The right-side columns whose names are already on the left, renamed `<name>__join_<i>` before
 * the join so the ON clause and the output never read one name on both sides. Deterministic from
 * the two name lists. The service refuses the unrenamed shape with ALIAS_NAME_CONFLICT (measured (MEAS-6)). The result has no
 * prototype, so a column named `constructor`, `toString` or `__proto__` is an ordinary key and a
 * lookup of a name that was not renamed finds nothing. A rename target that is already a column on
 * either side is refused (CFQ-DATAPREP-005), naming both columns. With `listed` set, `rightNames` is
 * the list of columns the caller states collide (a right side read back from a LogicalTableMap), so
 * every one is renamed whether or not `leftNames` holds it.
 */
export function rightSideRenames(
  leftNames: Iterable<string>,
  rightNames: string[],
  joinIndex: number,
  listed = false,
): { [from: string]: string } {
  const left = new Set(leftNames);
  const right = new Set(rightNames);
  const renames: { [from: string]: string } = Object.create(null);
  for (const n of rightNames) {
    if (listed || left.has(n)) {
      const target = `${n}__join_${joinIndex}`;
      const clash = left.has(target) ? 'left' : right.has(target) ? 'right' : undefined;
      if (clash !== undefined) {
        throw new StepRefusal(
          SHAPE,
          `join-${joinIndex}`,
          `right column '${n}' is also on the left and would be renamed '${target}', which the ${clash} side already has; rename one of the two columns first`,
          n,
        );
      }
      renames[n] = target;
    }
  }
  return renames;
}

/**
 * The right columns a right side with no schema says collide with the left (`collisionRenames`), as the list of names it must be.
 * A value that is no list of text (a map of finished renames, a binding's by-value copy of an older shape) is refused naming the
 * join: a finished rename carries the target of the join it was read from, and applying it as written could write two columns of
 * one name or a target the simulator never derives.
 */
function keptCollisionColumns(join: DataPrepV2Join, step: string): string[] | undefined {
  const kept: unknown = join.right.collisionRenames;
  if (kept === undefined || kept === null) {
    return undefined;
  }
  if (!Array.isArray(kept) || kept.some((n) => typeof n !== 'string')) {
    throw new StepRefusal(
      SHAPE,
      step,
      `the right side '${join.right.physicalTableId}' has a collisionRenames member that is not a list of column names; it holds the names of the right columns that collide with the left, and the lowering derives each target from this join's index`,
    );
  }
  return kept;
}

/** Column names the right side's own transforms leave it with: input names through its renames, projections and created columns. */
export function namesAfterSteps(names: string[], steps: TransformOperation[]): string[] {
  let current = [...names];
  for (const op of steps) {
    if (op.renameColumnOperation) {
      const { columnName, newColumnName } = op.renameColumnOperation;
      current = current.map((n) => (n === columnName ? newColumnName : n));
    } else if (op.projectOperation) {
      const keep = new Set(op.projectOperation.projectedColumns);
      current = current.filter((n) => keep.has(n));
    } else if (op.createColumnsOperation) {
      for (const c of op.createColumnsOperation.columns) {
        if (!current.includes(c.columnName)) {
          current.push(c.columnName);
        }
      }
    }
  }
  return current;
}

/** The map keys: fixed shapes that cannot collide with each other, always inside `[0-9a-zA-Z-]{1,64}`, and independent of any physical id's length. */
const MAIN_KEY = 'main';
/** A physical id spelled like one of the map's own `r<i>` / `j<i>` keys never serves as an alias, so it cannot take a key a later join needs. */
const KEY_SHAPED = /^[rj]\d+$/;
const rightKey = (i: number) => `r${i}`;
const joinedKey = (i: number) => `j${i}`;

export function buildLogicalTableMap(
  prep: DataPrepV2,
  physicalTableId: string,
  leftColumns: string[],
): { [id: string]: LogicalTable } {
  assertIdShape(physicalTableId, 'PhysicalTableId', MAIN_KEY);
  assertAlias(physicalTableId, 'Alias', MAIN_KEY);
  const map: { [id: string]: LogicalTable } = {};
  /** Never overwrites an entry (a replaced entry would make a join read itself while the count check still passed). The keys `main`, `r<i>`, `j<i>` cannot collide by construction, so a hit is a bug in this function: a plain Error, never a refusal finding. */
  const put = (id: string, table: LogicalTable): void => {
    if (id in map) {
      throw new Error(`internal: LogicalTableMap key '${id}' is already used`);
    }
    map[id] = table;
  };
  put(MAIN_KEY, { alias: physicalTableId, source: { physicalTableId } });
  let finalId = MAIN_KEY;
  const leftNames = new Set(leftColumns);
  /**
   * Every Alias emitted so far, seeded with the main table's. No two logical tables share an Alias
   * (whether the service accepts a repeated one is unmeasured, and the lowering never emits one):
   * a right side takes its physical id unless that is already taken or has the shape of a key
   * (`r<i>`, `j<i>`), and then its own key; a joined table takes its key; a key that is taken
   * (a main table aliased `j0`, a main table aliased `r1`) gets the first free `<key>-<n>` from 2.
   */
  const usedAliases = new Set<string>([physicalTableId]);
  const joinedKeys = new Set(prep.joins.map((_, i) => joinedKey(i)));
  const firstFree = (key: string): string => {
    if (!usedAliases.has(key)) {
      return key;
    }
    for (let n = 2; ; n++) {
      const candidate = `${key}-${n}`;
      if (!usedAliases.has(candidate) && !joinedKeys.has(candidate)) {
        return candidate;
      }
    }
  };

  prep.joins.forEach((join, i) => {
    const rightId = rightKey(i);
    const joinedId = joinedKey(i);
    const step = `join-${i}`;
    assertJoinShape(join, step);
    const type = GENERATED_JOIN_TYPE.get(join.joinType);
    if (type === undefined) {
      throw new StepRefusal(
        SHAPE,
        step,
        `join Type '${join.joinType}' is not one of INNER, OUTER, LEFT, RIGHT`,
      );
    }
    const rightOwnSteps = join.right.prep?.steps ?? [];
    const rightNames = namesAfterSteps(
      join.right.table.columns.map((c) => c.name),
      rightOwnSteps,
    );
    // A right side read back from a LogicalTableMap has no columns and carries the names of the columns the lowering renamed
    // (`collisionRenames`); every other right side derives them from its schema (the kept list is never read over a schema). The
    // kept list states that those columns collide, so each is renamed whether or not `leftNames` holds it: on this path the left
    // side holds the main table plus every earlier kept target, not every earlier right column, because an earlier schemaless right
    // side has no column list to add. The targets are `<name>__join_<i>` for the index the join has now, each checked against
    // `leftNames`, and they join `leftNames` after the join. A right side with neither a schema nor a kept list cannot say which of
    // its columns collide: when an ON column of it is also on the left, writing `{x} = {x}` would be the collision the renames
    // exist to prevent, so that is refused.
    const schemaless = join.right.table.columns.length === 0;
    const known = schemaless ? keptCollisionColumns(join, step) : undefined;
    const renames: { [from: string]: string } =
      known !== undefined
        ? rightSideRenames(leftNames, known, i, true)
        : rightSideRenames(leftNames, rightNames, i);
    if (schemaless && known === undefined) {
      const collides = (c: JoinCondition): boolean =>
        leftNames.has(c.right) && !Object.hasOwn(renames, c.right);
      const clash = join.on.find(collides);
      if (clash !== undefined) {
        throw new StepRefusal(
          SHAPE,
          step,
          `the right side '${join.right.physicalTableId}' has no column schema and its ON column '${clash.right}' is also on the left, so the lowering cannot tell which right columns collide; give the right side its table columns, or the collisionRenames a LogicalTableMap read back carries`,
          clash.right,
        );
      }
    }
    const renameOps: TransformOperation[] = Object.entries(renames).map(([from, to]) => ({
      renameColumnOperation: { columnName: from, newColumnName: to },
    }));
    const transforms = [...rightOwnSteps, ...renameOps];
    if (transforms.length > DATA_TRANSFORMS_MAX) {
      throw new StepRefusal(
        SHAPE,
        step,
        `the right side '${join.right.physicalTableId}' ends with ${transforms.length} operations (its own ${rightOwnSteps.length} plus ${renameOps.length} collision renames); DataTransforms holds at most ${DATA_TRANSFORMS_MAX}`,
      );
    }
    const wanted = join.right.physicalTableId;
    const alias = KEY_SHAPED.test(wanted) || usedAliases.has(wanted) ? firstFree(rightId) : wanted;
    usedAliases.add(alias);
    put(rightId, {
      alias,
      source: { physicalTableId: join.right.physicalTableId },
      ...(transforms.length > 0 ? { dataTransforms: transforms } : {}),
    });
    const onClause = renderOnClause(join.on, renames);
    if (onClause.length > ON_CLAUSE_MAX) {
      throw new StepRefusal(
        SHAPE,
        step,
        `OnClause renders to ${onClause.length} characters; the limit is ${ON_CLAUSE_MAX}`,
      );
    }
    const joinedAlias = firstFree(joinedId);
    usedAliases.add(joinedAlias);
    put(joinedId, {
      alias: joinedAlias,
      source: {
        joinInstruction: { leftOperand: finalId, rightOperand: rightId, typeProp: type, onClause },
      },
    });
    finalId = joinedId;
    for (const n of rightNames) {
      leftNames.add(renamed(renames, n));
    }
    for (const target of Object.values(renames)) {
      leftNames.add(target);
    }
  });

  if (prep.steps.length > 0) {
    map[finalId] = { ...map[finalId], dataTransforms: [...prep.steps] };
  }
  const count = Object.keys(map).length;
  if (count > LOGICAL_TABLE_MAP_MAX) {
    throw new StepRefusal(
      SHAPE,
      'logical-table-map',
      `${count} logical tables; LogicalTableMap holds at most ${LOGICAL_TABLE_MAP_MAX}`,
    );
  }
  return map;
}
