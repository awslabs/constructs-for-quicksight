// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/* eslint-disable @typescript-eslint/no-explicit-any -- a dataset definition is the request body, an open map */
import { columnReferences } from '../expr-text';

export interface Col {
  name: string;
  type?: string;
  id?: string;
  /**
   * Set on a column a ProjectOperation kept under the name a LATER RenameColumnOperation of the same list gives it (measured (MEAS-1b)):
   * the source name it is renamed from. The rename that introduces the name clears it.
   */
  pendingFrom?: string;
}

/**
 * What is wrong with the definition itself, as raw values: the rule that reports it formats each with `quoted(value, findingPath)`
 * at the finding it emits, so a join-level finding is redacted exactly as an ON-clause finding is.
 *
 * - `logicalKey`: `value` is an id that is no LogicalTableMap key.
 * - `physicalKey`: `value` is a PhysicalTableId that is no PhysicalTableMap key; `tableId` is the logical table naming it.
 * - `physicalKind`: `value` is a PhysicalTableMap key whose table names no RelationalTable, CustomSql or S3Source.
 * - `cycle`: `value` is a logical table that is its own ancestor in a join.
 * - `noSource`: `tableId` has a Source with no PhysicalTableId, JoinInstruction or DataSetArn.
 * - `badEntry`: `tableId` maps to something that is not an object.
 */
export type ProblemKind =
  'logicalKey' | 'physicalKey' | 'physicalKind' | 'cycle' | 'noSource' | 'badEntry';

export interface Problem {
  kind: ProblemKind;
  tableId: string;
  value: unknown;
}

/**
 * The output of a logical table. `unknown` is true when the columns cannot be known from the definition: the table reads another
 * dataset, or it (or an operand) has a problem. A caller judges no column against an unknown set, which is never an empty one.
 * `problems` is only what is wrong with the definition; reading another dataset is not a problem.
 */
export interface Output {
  columns: Col[];
  unknown: boolean;
  problems: Problem[];
}

export const isObject = (v: unknown): v is { [key: string]: any } =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** True when `map` is an object with `key` as an own member; `constructor` and `__proto__` are not members of an object literal. */
export const hasKey = (map: unknown, key: unknown): boolean =>
  isObject(map) && typeof key === 'string' && Object.hasOwn(map, key);

export const asArray = (v: unknown): any[] => (Array.isArray(v) ? v : []);

const PHYSICAL_KINDS = ['RelationalTable', 'CustomSql', 'S3Source'] as const;

export type PhysicalLookup =
  | { status: 'missing' }
  | { status: 'unrecognised'; table: unknown }
  | { status: 'ok'; kind: string; body: any };

/** A PhysicalTableMap key is either absent, present with no known kind, or present with a body. */
export function lookupPhysical(definition: any, physicalTableId: unknown): PhysicalLookup {
  if (!hasKey(definition.PhysicalTableMap, physicalTableId)) return { status: 'missing' };
  const table = definition.PhysicalTableMap[physicalTableId as string];
  if (isObject(table)) {
    for (const kind of PHYSICAL_KINDS) {
      if (isObject(table[kind])) return { status: 'ok', kind, body: table[kind] };
    }
  }
  return { status: 'unrecognised', table };
}

const columnsOfBody = (body: any): Col[] =>
  asArray(body.InputColumns ?? body.Columns)
    .filter(isObject)
    .map((c) => ({ name: c.Name, type: c.Type, id: c.Id }));

/**
 * Apply DataTransforms[0..upTo) of a logical table to `columns`, in order. A created column carries
 * no type: the service infers the type of an expression, so a type check skips it. An entry that is
 * not an object changes nothing.
 */
export function applyTransforms(
  columns: Col[],
  transforms: any[],
  upTo: number,
  after: any[] = [],
): Col[] {
  let cols = [...columns];
  const list = transforms.slice(0, upTo);
  list.forEach((t, at) => {
    if (!isObject(t)) return;
    if (isObject(t.RenameColumnOperation)) {
      const { ColumnName, NewColumnName } = t.RenameColumnOperation;
      const introduced = cols.some((c) => c.pendingFrom === ColumnName && c.name === NewColumnName);
      cols = cols.map((c) => {
        if (introduced) {
          // The projection already kept this column under the new name (measured (MEAS-1b)); the rename only confirms it.
          return c.pendingFrom === ColumnName && c.name === NewColumnName
            ? { ...c, pendingFrom: undefined }
            : c;
        }
        return c.name === ColumnName ? { ...c, name: NewColumnName } : c;
      });
    } else if (isObject(t.CreateColumnsOperation)) {
      for (const created of asArray(t.CreateColumnsOperation.Columns).filter(isObject)) {
        cols = cols.filter((c) => c.name !== created.ColumnName);
        cols.push({ name: created.ColumnName, id: created.ColumnId });
      }
    } else if (isObject(t.ProjectOperation)) {
      const projected = asArray(t.ProjectOperation.ProjectedColumns);
      const keep = new Set<string>(projected);
      // A projected name no column holds, which a later rename of the same list gives to a column this projection drops, keeps that
      // column under the new name (measured (MEAS-1b)).
      const later = [...list.slice(at + 1), ...after];
      const held = new Set(cols.map((c) => c.name));
      const revived = new Map<string, string>();
      for (const n of projected) {
        if (typeof n !== 'string' || held.has(n)) continue;
        const rename = later.find(
          (l) =>
            isObject(l) &&
            isObject(l.RenameColumnOperation) &&
            l.RenameColumnOperation.NewColumnName === n &&
            held.has(l.RenameColumnOperation.ColumnName) &&
            !keep.has(l.RenameColumnOperation.ColumnName),
        );
        if (rename) revived.set(rename.RenameColumnOperation.ColumnName, n);
      }
      cols = cols
        .filter((c) => keep.has(c.name) || revived.has(c.name))
        .map((c) =>
          revived.has(c.name) ? { ...c, name: revived.get(c.name)!, pendingFrom: c.name } : c,
        );
    } else if (isObject(t.CastColumnTypeOperation)) {
      const { ColumnName, NewColumnType } = t.CastColumnTypeOperation;
      cols = cols.map((c) => (c.name === ColumnName ? { ...c, type: NewColumnType } : c));
    }
    // FilterOperation, TagColumnOperation, UntagColumnOperation and OverrideDatasetParameterOperation
    // pass the columns through.
  });
  return cols;
}

const problemKey = (p: Problem) => JSON.stringify([p.kind, p.tableId, p.value ?? null]);

/** The distinct problems of the lists, in order of first appearance; a table reached by many routes reports each problem once. */
export function mergeProblems(...lists: Problem[][]): Problem[] {
  const seen = new Map<string, Problem>();
  for (const list of lists) {
    for (const p of list) {
      const key = problemKey(p);
      if (!seen.has(key)) seen.set(key, p);
    }
  }
  return [...seen.values()];
}

/** A join lists each column name once (the first copy wins), so a table reached by many routes does not multiply its columns. */
function mergeColumns(left: Col[], right: Col[]): Col[] {
  const seen = new Set<string>();
  const out: Col[] = [];
  for (const c of [...left, ...right]) {
    if (seen.has(c.name)) continue;
    seen.add(c.name);
    out.push(c);
  }
  return out;
}

/**
 * Walks the logical tables of one definition. A table's result is computed once and kept, so a table reached by many routes is
 * walked once (`visits` counts the tables computed, so a test can assert the walk is linear). A result does not depend on the path
 * that reached it, except when it holds a `cycle` problem, which is reported anyway. A walk never guesses: a table whose columns
 * cannot be known is `unknown`, and a table with a defect of its own says what the defect is.
 */
export class LogicalWalk {
  public visits = 0;
  private readonly bases = new Map<string, Output>();
  private readonly outputs = new Map<string, Output>();
  private readonly visiting = new Set<string>();

  constructor(private readonly definition: any) {}

  /** The columns after the table's Source, before its own DataTransforms. */
  public base(id: string): Output {
    const early = this.early(id);
    if (early) return early;
    const cached = this.bases.get(id);
    if (cached) return cached;
    this.visiting.add(id);
    this.visits += 1;
    const table = this.definition.LogicalTableMap[id];
    const source = isObject(table.Source) ? table.Source : {};
    let columns: Col[] = [];
    let unknown = false;
    let problems: Problem[] = [];
    if (source.PhysicalTableId !== undefined) {
      const found = lookupPhysical(this.definition, source.PhysicalTableId);
      if (found.status === 'ok') {
        columns = columnsOfBody(found.body);
      } else {
        unknown = true;
        problems = [
          {
            kind: found.status === 'missing' ? 'physicalKey' : 'physicalKind',
            tableId: id,
            value: source.PhysicalTableId,
          },
        ];
      }
    } else if (isObject(source.JoinInstruction)) {
      const left = this.output(source.JoinInstruction.LeftOperand);
      const right = this.output(source.JoinInstruction.RightOperand);
      columns = mergeColumns(left.columns, right.columns);
      unknown = left.unknown || right.unknown;
      problems = mergeProblems(left.problems, right.problems);
    } else if (source.DataSetArn !== undefined) {
      unknown = true;
    } else {
      unknown = true;
      problems = [{ kind: 'noSource', tableId: id, value: id }];
    }
    this.visiting.delete(id);
    const result = { columns, unknown, problems };
    this.bases.set(id, result);
    return result;
  }

  /** The columns after the table's Source and every one of its DataTransforms. */
  public output(id: string): Output {
    const early = this.early(id);
    if (early) return early;
    const cached = this.outputs.get(id);
    if (cached) return cached;
    const base = this.base(id);
    const result = {
      columns: applyTransforms(
        base.columns,
        asArray(this.definition.LogicalTableMap[id].DataTransforms),
        Number.MAX_SAFE_INTEGER,
      ),
      unknown: base.unknown,
      problems: base.problems,
    };
    this.outputs.set(id, result);
    return result;
  }

  /** The result for an id that has no table to compute: a cycle, a missing key or an entry that is not an object. */
  private early(id: string): Output | undefined {
    if (this.visiting.has(id))
      return { columns: [], unknown: true, problems: [problem('cycle', id)] };
    if (!hasKey(this.definition.LogicalTableMap, id)) {
      return { columns: [], unknown: true, problems: [problem('logicalKey', id)] };
    }
    if (!isObject(this.definition.LogicalTableMap[id])) {
      return { columns: [], unknown: true, problems: [problem('badEntry', id)] };
    }
    return undefined;
  }
}

const problem = (kind: ProblemKind, id: unknown): Problem => ({
  kind,
  tableId: typeof id === 'string' ? id : String(id),
  value: id,
});

/** The distinct column references of an expression, in order of first use. */
export const refsOf = (expression: string): string[] => [
  ...new Set(columnReferences(typeof expression === 'string' ? expression : '')),
];
