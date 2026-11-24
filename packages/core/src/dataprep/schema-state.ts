// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ColumnSchema, QsType } from '../types';
import { StepRefusal } from './refusal';

/** SPICE quota: "127 Unicode characters for each column name" (https://docs.aws.amazon.com/quicksight/latest/user/data-source-limits.html). */
export const COLUMN_NAME_MAX = 127;

/** A projected name no column holds yet: the step that listed it, and the index of that step in its transform list (-1 when the list is not the chain's). */
export interface PendingName {
  readonly step: string;
  readonly index: number;
}

export type ColumnOrigin = 'input' | 'join' | 'calculated' | 'aggregate';

export interface TrackedColumn {
  readonly name: string;
  readonly qsType: QsType;
  readonly origin: ColumnOrigin;
  /** The ColumnId a CreateColumns operation gave it, or the InputColumn Id. */
  readonly columnId?: string;
  /** The type before the first cast, kept so a later check can tell a cast column from an input one. */
  readonly originalType?: QsType;
}

/**
 * The column schema at one point of a DataPrep chain. Lookups and the duplicate check compare names
 * byte for byte: the service holds two columns whose names differ only by letter case, in both
 * forms (measured (MEAS-10c)).
 * Calculated ColumnIds are tracked over the chain's life (never freed by remove or keepOnly): a
 * matching ColumnId makes the service keep the existing calculated column
 * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CalculatedColumn.html), so a
 * second calculated column with an id already seen is refused (CFQ-DATAPREP-015).
 */
export class SchemaState {
  public static fromColumns(columns: ColumnSchema[], step: string): SchemaState {
    const s = new SchemaState();
    for (const c of columns) {
      s.add({ name: c.name, qsType: c.qsType, origin: 'input' }, step);
    }
    return s;
  }

  private readonly columns = new Map<string, TrackedColumn>();
  /** Columns a ProjectOperation removed, by name: a later rename may bring one back (measured (MEAS-1)). */
  private readonly dropped = new Map<string, TrackedColumn>();
  /** Names a ProjectOperation lists that no column holds yet, each with the step that listed it and that step's index in its list (measured (MEAS-1)). */
  private readonly pending = new Map<string, PendingName>();
  /** Calculated ColumnId -> the step that introduced it; chain-wide, never freed. */
  private readonly calculatedIds = new Map<string, string>();

  public add(col: TrackedColumn, step: string): void {
    this.assertColumnName(col.name, step);
    if (this.columns.has(col.name)) {
      throw new StepRefusal(
        'CFQ-DATAPREP-003',
        step,
        `column '${col.name}' already exists; a second column of that name is not created`,
        col.name,
      );
    }
    if (col.origin === 'calculated' && col.columnId !== undefined) {
      const earlier = this.calculatedIds.get(col.columnId);
      if (earlier !== undefined) {
        throw new StepRefusal(
          'CFQ-DATAPREP-015',
          step,
          `ColumnId '${col.columnId}' of '${col.name}' was already used by a calculated column at ${earlier}; the service would keep that column and ignore this expression (API_CalculatedColumn.html)`,
          col.name,
        );
      }
      this.calculatedIds.set(col.columnId, step);
    }
    this.columns.set(col.name, col);
    // A column created under a projected name holds the name now; a later rename onto it is refused like any other (CFQ-DATAPREP-003).
    this.pending.delete(col.name);
  }

  public has(name: string): boolean {
    return this.columns.has(name);
  }

  public get(name: string): TrackedColumn | undefined {
    return this.columns.get(name);
  }

  public require(name: string, step: string, ruleId: string): TrackedColumn {
    const col = this.columns.get(name);
    if (!col) {
      throw new StepRefusal(
        ruleId,
        step,
        `column '${name}' is not in the schema at this step; available: ${this.names().join(', ')}`,
        name,
      );
    }
    return col;
  }

  public cast(name: string, to: QsType): void {
    const col = this.columns.get(name);
    if (!col) {
      return;
    }
    this.columns.set(name, { ...col, qsType: to, originalType: col.originalType ?? col.qsType });
  }

  public rename(from: string, to: string, step: string): void {
    const gone = this.dropped.get(from);
    if (!this.columns.has(from) && gone !== undefined) {
      // A projection dropped `from`. One direct rename of it onto a name that projection listed brings it back (measured (MEAS-1b)); a name a
      // column holds already is refused like any other duplicate, and a rename of a dropped column to any other name is not modeled.
      this.assertColumnName(to, step);
      if (this.columns.has(to)) {
        throw new StepRefusal(
          'CFQ-DATAPREP-003',
          step,
          `rename '${from}' -> '${to}': a column named '${to}' already exists`,
          from,
        );
      }
      if (this.pending.has(to)) {
        this.columns.set(to, { ...gone, name: to });
        this.dropped.delete(from);
        this.pending.delete(to);
        return;
      }
      throw new StepRefusal(
        'CFQ-DATAPREP-001',
        step,
        `column '${from}' was dropped by a projection and '${to}' is not a name that projection listed; the simulator models one direct rename of a dropped column onto a projected name (measured (MEAS-1b)), not a rename chain or another operation on the dropped column in between`,
        from,
      );
    }
    this.require(from, step, 'CFQ-DATAPREP-001');
    this.assertColumnName(to, step);
    if (from !== to && this.columns.has(to)) {
      throw new StepRefusal(
        'CFQ-DATAPREP-003',
        step,
        `rename '${from}' -> '${to}': a column named '${to}' already exists`,
        from,
      );
    }
    // Rebuild to keep insertion order stable: the renamed column stays in its slot.
    const next = new Map<string, TrackedColumn>();
    for (const [n, c] of this.columns) {
      next.set(n === from ? to : n, n === from ? { ...c, name: to } : c);
    }
    this.columns.clear();
    for (const [n, c] of next) {
      this.columns.set(n, c);
    }
    // A projection may have listed `to` ahead of this rename while the column that takes the name was kept, not dropped: the name
    // is held now. The dropped case alone was measured (MEAS-1); this reading is NOT MEASURED (the record says so).
    this.pending.delete(to);
  }

  public remove(name: string): void {
    this.columns.delete(name);
  }

  public keepOnly(names: string[]): void {
    const keep = new Set(names);
    for (const n of Array.from(this.columns.keys())) {
      if (!keep.has(n)) {
        this.columns.delete(n);
      }
    }
    this.dropPendingOutside(keep);
  }

  /**
   * A v2 ProjectOperation: keeps the listed columns, remembers the ones it drops, and lists a name no
   * column holds yet as pending. The service accepted a projection that names the column a LATER rename
   * of the same transform list introduces (measured (MEAS-1b)), so that rename brings the dropped column back.
   * The caller has checked that every missing name is one a later rename introduces.
   */
  public project(names: string[], step: string, index: number): void {
    const keep = new Set(names);
    for (const n of Array.from(this.columns.keys())) {
      if (!keep.has(n)) {
        this.dropped.set(n, this.columns.get(n)!);
        this.columns.delete(n);
      }
    }
    for (const n of names) {
      if (!this.columns.has(n)) {
        this.pending.set(n, { step, index });
      }
    }
    this.dropPendingOutside(keep);
  }

  /** A later projection that leaves a pending name out drops it: the schema never holds a name the projection did not list. */
  private dropPendingOutside(keep: Set<string>): void {
    for (const n of Array.from(this.pending.keys())) {
      if (!keep.has(n)) {
        this.pending.delete(n);
      }
    }
  }

  /** The first projected name that no later rename of the list introduced, with the step that listed it (measured (MEAS-1)). */
  public firstPending(): ({ name: string } & PendingName) | undefined {
    for (const [name, at] of this.pending) {
      return { name, ...at };
    }
    return undefined;
  }

  public names(): string[] {
    return Array.from(this.columns.keys());
  }

  public clone(): SchemaState {
    const s = new SchemaState();
    for (const [n, c] of this.columns) {
      s.columns.set(n, { ...c });
    }
    for (const [n, c] of this.dropped) {
      s.dropped.set(n, { ...c });
    }
    for (const [n, at] of this.pending) {
      s.pending.set(n, { ...at });
    }
    for (const [id, step] of this.calculatedIds) {
      s.calculatedIds.set(id, step);
    }
    return s;
  }

  /**
   * Carries the calculated ColumnIds of `from` into this state. A step whose output is a fresh state
   * built from its inputs (an aggregate, an append, a join's right side) calls it, so the chain-wide
   * CFQ-DATAPREP-015 tracking survives the step and a later calculated column that repeats an id
   * from before it is still refused. An id both states hold from the SAME step (two operands derived
   * from one upstream step) is one column and passes; an id each state got from a DIFFERENT step is
   * two calculated columns the step brings together and is refused here, because the service would
   * keep one and ignore the other (API_CalculatedColumn.html).
   */
  public inheritCalculatedIds(from: SchemaState, step: string): void {
    for (const [id, at] of from.calculatedIds) {
      const earlier = this.calculatedIds.get(id);
      if (earlier === undefined) {
        this.calculatedIds.set(id, at);
      } else if (earlier !== at) {
        throw new StepRefusal(
          'CFQ-DATAPREP-015',
          step,
          `ColumnId '${id}' was used by calculated columns at ${earlier} and at ${at}, which this step brings together; the service would keep one and ignore the other (API_CalculatedColumn.html)`,
        );
      }
    }
  }

  public toColumnSchemas(): ColumnSchema[] {
    return this.names().map((n) => ({ name: n, qsType: this.columns.get(n)!.qsType }));
  }

  /**
   * The name shape every column that enters the schema must have, whether it arrives by `add` or as
   * the target of `rename`: non-empty, and at most COLUMN_NAME_MAX Unicode characters (the SPICE
   * quota). The builder's own bound is 128 (the API reference), so a rename to 128 characters passes
   * the builder and is refused here.
   */
  private assertColumnName(name: string, step: string): void {
    if (name.length === 0) {
      throw new StepRefusal('CFQ-DATAPREP-002', step, 'column name is empty', name);
    }
    const length = Array.from(name).length;
    if (length > COLUMN_NAME_MAX) {
      throw new StepRefusal(
        'CFQ-DATAPREP-002',
        step,
        `column name '${name}' has ${length} characters; the SPICE quota is ${COLUMN_NAME_MAX}`,
        name,
      );
    }
  }
}
