// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { DataPrepStepError } from '../../errors';
import { Expr } from '../../expr';
import { escapeName } from '../../expr/tokens';
import {
  ColumnDataType,
  ColumnTag,
  ColumnTagName,
  GeoSpatialDataRole,
  TransformOperation,
} from '../../generated';
import { QsType } from '../../types';
import { assertIdShape, derivedColumnId } from '../ids';
import { StepRefusal } from '../refusal';
// dataprep-v2.ts imports this file back; each side uses the other only inside method bodies, never at module top level.
import { DataPrepV2 } from './dataprep-v2';
import { DataPrepV2Join, DataPrepV2JoinSide, JoinCondition, JoinType } from './join';
import { ON_CLAUSE_MAX, renderOnClause } from './logical-table-map';

/** JoinInstruction.Type valid values (API_JoinInstruction.html). */
export const JOIN_TYPES: ReadonlySet<string> = new Set(['INNER', 'OUTER', 'LEFT', 'RIGHT']);

/** The QsType to generated ColumnDataType pairs CastColumnTypeOperation.NewColumnType accepts (API_CastColumnTypeOperation.html). */
const CAST_TARGET_TYPE: ReadonlyMap<QsType, ColumnDataType> = new Map([
  [QsType.STRING, ColumnDataType.STRING],
  [QsType.INTEGER, ColumnDataType.INTEGER],
  [QsType.DECIMAL, ColumnDataType.DECIMAL],
  [QsType.DATETIME, ColumnDataType.DATETIME],
]);
/** CastColumnTypeOperation.NewColumnType valid values (API_CastColumnTypeOperation.html). */
export const CAST_TARGETS: ReadonlySet<QsType> = new Set(CAST_TARGET_TYPE.keys());
/** CastColumnTypeOperation.Format maximum length (API_CastColumnTypeOperation.html). */
export const CAST_FORMAT_MAX = 32;
/**
 * ColumnName / NewColumnName length 1-128 in the public API reference (API_RenameColumnOperation.html and siblings). The
 * CloudFormation registry schema's doc comment says 127, and so does the SPICE column-name quota the simulator enforces;
 * the builder checks the shape the API reference states and leaves the tighter bound to the simulator.
 */
export const OPERATION_COLUMN_NAME_MAX = 128;
/** LogicalTable.DataTransforms maximum items (API_LogicalTable.html). */
export const DATA_TRANSFORMS_MAX = 2048;
/** ProjectOperation.ProjectedColumns maximum items (API_ProjectOperation.html). */
export const PROJECTED_COLUMNS_MAX = 2048;
/** CreateColumnsOperation.Columns maximum items. */
export const CREATE_COLUMNS_MAX = 256;
/** CalculatedColumn.Expression maximum length. */
export const EXPRESSION_MAX = 250000;
/** FilterOperation.ConditionExpression maximum length. */
export const CONDITION_EXPRESSION_MAX = 4096;
/**
 * ColumnTag.ColumnGeographicRole valid values. API_ColumnTag.html lists seven (COUNTRY, STATE, COUNTY, CITY,
 * POSTCODE, LONGITUDE, LATITUDE); the CloudFormation schema the generated enum comes from adds POLITICAL1,
 * CENSUS_TRACT, CENSUS_BLOCK_GROUP and CENSUS_BLOCK. The set is the enum's members, so a typed caller is never
 * refused a role the type admits.
 */
export const GEOGRAPHIC_ROLES: ReadonlySet<string> = new Set<string>(
  Object.values(GeoSpatialDataRole),
);
/** TagColumnOperation.Tags 1-16 items (API_TagColumnOperation.html). */
export const TAGS_MAX = 16;
/** UntagColumnOperation.TagNames valid values: the generated ColumnTagName members (API_UntagColumnOperation.html). */
export const TAG_NAMES: ReadonlySet<string> = new Set<string>(Object.values(ColumnTagName));
/** ColumnDescription.Text 0-500 characters (API_ColumnDescription.html). */
export const COLUMN_DESCRIPTION_MAX = 500;
/** OverrideDatasetParameterOperation.ParameterName pattern (API_OverrideDatasetParameterOperation.html). */
export const PARAMETER_NAME_PATTERN = /^[a-zA-Z0-9]+$/;
/** NewDefaultValues.*StaticValues 1-32 items; StringStaticValues entries 0-512 chars (API_NewDefaultValues.html). */
export const STATIC_VALUES_MAX = 32;
export const STRING_STATIC_VALUE_MAX = 512;

const SHAPE = 'CFQ-DATAPREP-005';

/** One calculated column of a createColumns operation. `id` defaults to derivedColumnId(name): the name when it has the id shape, else its sanitized stem plus a short hash of the name. */
export interface CalculatedColumnInput {
  readonly name: string;
  readonly id?: string;
  readonly expr: Expr;
}

export function assertColumnNameShape(name: string, what: string, step: string): void {
  // A JSON recipe can leave a required member out or hold null there (the strict shape drops a null member), so the name may
  // be absent at run time whatever the type says; that is a shape refusal, never a TypeError.
  if (typeof name !== 'string') {
    throw new StepRefusal(SHAPE, step, `${what} is required and holds no name`);
  }
  if (name.length < 1 || name.length > OPERATION_COLUMN_NAME_MAX) {
    throw new StepRefusal(
      SHAPE,
      step,
      `${what} '${name}' must be 1-${OPERATION_COLUMN_NAME_MAX} characters`,
      name,
    );
  }
}

/**
 * A join's right side holds the table it reads (`table`, with its columns). A side built through a cast or from JSON may hold
 * none, and the reads of `table.columns` below it would throw a TypeError, so the absence is the same refusal everywhere the
 * right side is first read (the join shape check and, when no schema was supplied for the side, the simulator's schema lookup).
 * It is a shape refusal (CFQ-DATAPREP-005).
 */
export function assertRightTable(right: DataPrepV2JoinSide, step: string): void {
  if (right.table === undefined || right.table === null) {
    throw new StepRefusal(
      SHAPE,
      step,
      `the right side '${right.physicalTableId}' of this join holds no table; a right side names the table it reads and carries that table's columns`,
    );
  }
}

/**
 * A join column name: the shape every column name has (a `Field` takes any name that is not empty, and the shape check refuses
 * an empty one), and a name the ON clause can carry, because the clause writes each name as `{name}`. A name that holds a brace
 * or needs an escape in a reference is refused (a closing brace, or a backslash before a backslash, a closing brace or the end
 * of the name): the ON clause is read back by parseOnClause without escapes, and by pairs of `{name}` that hold no brace, so such
 * a name could be written and not read back. This is the one place both sides of a join are known before any clause or map is
 * built, so a name the clause cannot carry is refused here and never rendered. This is stricter than the expression grammar on
 * purpose: the grammar reads a name that holds an opening brace, and the builder refuses to write a clause that its own reader of
 * the ON clause could not read back.
 */
export function assertJoinColumnName(name: string, what: string, step: string): void {
  assertColumnNameShape(name, what, step);
  if (name.includes('{') || escapeName(name) !== name) {
    throw new StepRefusal(
      SHAPE,
      step,
      `${what}: join column name '${name}' holds a brace, or a backslash that a reference writes doubled (a backslash before a backslash, a closing brace or the end of the name), and the ON clause is read back without escapes`,
      name,
    );
  }
}

/**
 * The checks every join passes, whoever built it: `join()` runs them before recording the join and
 * the LogicalTableMap lowering runs them again, so a DataPrepV2 made with its public constructor is
 * held to the same shape. The ON clause needs at least one pair and renders within ON_CLAUSE_MAX,
 * the right side is a plain table with transforms of its own and no joins, and its physical table
 * id has the id shape.
 */
export function assertJoinShape(join: DataPrepV2Join, step: string): void {
  const { right, joinType, on } = join;
  assertIdShape(right.physicalTableId, 'PhysicalTableId', step);
  assertRightTable(right, step);
  if (!JOIN_TYPES.has(joinType)) {
    throw new StepRefusal(
      SHAPE,
      step,
      `join Type '${joinType}' is not one of INNER, OUTER, LEFT, RIGHT`,
    );
  }
  if (on.length < 1) {
    throw new StepRefusal(SHAPE, step, 'a join needs at least one ON condition');
  }
  if (right.prep !== undefined && right.prep.joins.length > 0) {
    throw new StepRefusal(
      SHAPE,
      step,
      `the right side '${right.physicalTableId}' carries ${right.prep.joins.length} joins of its own; ` +
        "the lowering reads a right side's steps only, so nest the joins on the main chain instead",
    );
  }
  for (const c of on) {
    assertJoinColumnName(c.left, 'left join column', step);
    assertJoinColumnName(c.right, 'right join column', step);
  }
  const rendered = renderOnClause(on, {});
  if (rendered.length > ON_CLAUSE_MAX) {
    throw new StepRefusal(
      SHAPE,
      step,
      `OnClause renders to ${rendered.length} characters; the limit is ${ON_CLAUSE_MAX}`,
    );
  }
}

export class DataPrepV2Builder {
  private readonly steps: TransformOperation[] = [];
  private readonly joins: DataPrepV2Join[] = [];

  private push(op: TransformOperation): DataPrepV2Builder {
    if (this.steps.length >= DATA_TRANSFORMS_MAX) {
      throw new StepRefusal(
        SHAPE,
        `transform-${this.steps.length}`,
        `DataTransforms holds at most ${DATA_TRANSFORMS_MAX} operations`,
      );
    }
    this.steps.push(op);
    return this;
  }

  private stepName(kind: string): string {
    return `${kind}-${this.steps.length}`;
  }

  /**
   * Runs one public step method's body. The rules throw the internal StepRefusal; a caller sees DataPrepStepError, whose
   * `stepIndex` is the index the step would have had (`joins.length` for a join, `steps.length` otherwise: a refusal leaves
   * both unchanged) and whose `kind` is the method's name.
   */
  private guarded<T>(kind: string, fn: () => T): T {
    try {
      return fn();
    } catch (e) {
      if (e instanceof StepRefusal) {
        const index = kind === 'join' ? this.joins.length : this.steps.length;
        throw new DataPrepStepError(index, e.step, e.ruleId, e.detail, kind);
      }
      throw e;
    }
  }

  public project(cols: string[]): DataPrepV2Builder {
    return this.guarded('project', () => this.projectStep(cols));
  }

  private projectStep(cols: string[]): DataPrepV2Builder {
    const step = this.stepName('project');
    if (cols.length > PROJECTED_COLUMNS_MAX) {
      throw new StepRefusal(
        SHAPE,
        step,
        `ProjectedColumns holds at most ${PROJECTED_COLUMNS_MAX} names`,
      );
    }
    const seen = new Set<string>();
    for (const c of cols) {
      assertColumnNameShape(c, 'projected column', step);
      if (seen.has(c)) {
        throw new StepRefusal(SHAPE, step, `projected column '${c}' is listed twice`, c);
      }
      seen.add(c);
    }
    return this.push({ projectOperation: { projectedColumns: [...cols] } });
  }

  public rename(source: string, target: string): DataPrepV2Builder {
    return this.guarded('rename', () => this.renameStep(source, target));
  }

  private renameStep(source: string, target: string): DataPrepV2Builder {
    const step = this.stepName('rename');
    assertColumnNameShape(source, 'ColumnName', step);
    assertColumnNameShape(target, 'NewColumnName', step);
    return this.push({ renameColumnOperation: { columnName: source, newColumnName: target } });
  }

  public cast(col: string, to: QsType, format?: string): DataPrepV2Builder {
    return this.guarded('cast', () => this.castStep(col, to, format));
  }

  private castStep(col: string, to: QsType, format?: string): DataPrepV2Builder {
    const step = this.stepName('cast');
    assertColumnNameShape(col, 'ColumnName', step);
    // The generated member is the enum ColumnDataType, and two string enums never assign to each other, so the
    // QsType is translated through the table; a QsType the table lacks is the same refusal as CAST_TARGETS states.
    const newColumnType = CAST_TARGET_TYPE.get(to);
    if (newColumnType === undefined) {
      throw new StepRefusal(
        SHAPE,
        step,
        `NewColumnType '${to}' is not one of STRING, INTEGER, DECIMAL, DATETIME`,
        col,
      );
    }
    if (format !== undefined && (format.length < 1 || format.length > CAST_FORMAT_MAX)) {
      throw new StepRefusal(SHAPE, step, `Format must be 1-${CAST_FORMAT_MAX} characters`, col);
    }
    const op: TransformOperation = {
      castColumnTypeOperation:
        format === undefined
          ? { columnName: col, newColumnType }
          : { columnName: col, newColumnType, format },
    };
    return this.push(op);
  }

  public createColumns(cols: CalculatedColumnInput[]): DataPrepV2Builder {
    return this.guarded('create-columns', () => this.createColumnsStep(cols));
  }

  private createColumnsStep(cols: CalculatedColumnInput[]): DataPrepV2Builder {
    const step = this.stepName('create-columns');
    if (cols.length < 1 || cols.length > CREATE_COLUMNS_MAX) {
      throw new StepRefusal(
        SHAPE,
        step,
        `Columns must hold 1-${CREATE_COLUMNS_MAX} calculated columns`,
      );
    }
    const names = new Set<string>();
    /** ColumnId -> the column that took it, and whether its id was derived from its name. */
    const ids = new Map<string, { name: string; derived: boolean }>();
    const columns = cols.map((c) => {
      assertColumnNameShape(c.name, 'ColumnName', step);
      const derived = c.id === undefined;
      const id = c.id ?? derivedColumnId(c.name);
      assertIdShape(id, 'ColumnId', step);
      if (names.has(c.name)) {
        throw new StepRefusal(
          SHAPE,
          step,
          `calculated column '${c.name}' is created twice in one operation`,
          c.name,
        );
      }
      const holder = ids.get(id);
      if (holder !== undefined) {
        // A collision that involves a derived id names both columns, so the user sees the two names behind an id they never wrote.
        throw new StepRefusal(
          SHAPE,
          step,
          holder.derived || derived
            ? `calculated columns '${holder.name}' and '${c.name}' share the ColumnId '${id}' derived from a name; pass id explicitly on one of them`
            : `ColumnId '${id}' is used twice in one operation`,
          c.name,
        );
      }
      names.add(c.name);
      ids.set(id, { name: c.name, derived });
      const expression = c.expr.render();
      if (expression.length < 1 || expression.length > EXPRESSION_MAX) {
        throw new StepRefusal(
          SHAPE,
          step,
          `Expression of '${c.name}' must be 1-${EXPRESSION_MAX} characters`,
          c.name,
        );
      }
      return { columnName: c.name, columnId: id, expression };
    });
    return this.push({ createColumnsOperation: { columns } });
  }

  public filter(condition: Expr): DataPrepV2Builder {
    return this.guarded('filter', () => this.filterStep(condition));
  }

  private filterStep(condition: Expr): DataPrepV2Builder {
    const step = this.stepName('filter');
    const conditionExpression = condition.render();
    if (conditionExpression.length < 1 || conditionExpression.length > CONDITION_EXPRESSION_MAX) {
      throw new StepRefusal(
        SHAPE,
        step,
        `ConditionExpression must be 1-${CONDITION_EXPRESSION_MAX} characters`,
      );
    }
    return this.push({ filterOperation: { conditionExpression } });
  }

  public tag(col: string, tags: ColumnTag[]): DataPrepV2Builder {
    return this.guarded('tag', () => this.tagStep(col, tags));
  }

  private tagStep(col: string, tags: ColumnTag[]): DataPrepV2Builder {
    const step = this.stepName('tag');
    assertColumnNameShape(col, 'ColumnName', step);
    if (tags.length < 1 || tags.length > TAGS_MAX) {
      throw new StepRefusal(SHAPE, step, `Tags must hold 1-${TAGS_MAX} items`, col);
    }
    for (const t of tags) {
      const members = [
        t.columnDescription !== undefined,
        t.columnGeographicRole !== undefined,
      ].filter(Boolean).length;
      if (members !== 1) {
        throw new StepRefusal(
          SHAPE,
          step,
          'a ColumnTag sets exactly one of ColumnDescription and ColumnGeographicRole',
          col,
        );
      }
      if (
        t.columnDescription?.text !== undefined &&
        t.columnDescription.text.length > COLUMN_DESCRIPTION_MAX
      ) {
        throw new StepRefusal(
          SHAPE,
          step,
          `ColumnDescription.Text is over ${COLUMN_DESCRIPTION_MAX} characters`,
          col,
        );
      }
      if (
        t.columnGeographicRole !== undefined &&
        !GEOGRAPHIC_ROLES.has(String(t.columnGeographicRole))
      ) {
        throw new StepRefusal(
          SHAPE,
          step,
          `ColumnGeographicRole '${t.columnGeographicRole}' is not one of ${[...GEOGRAPHIC_ROLES].join(', ')}`,
          col,
        );
      }
    }
    return this.push({
      tagColumnOperation: { columnName: col, tags: tags.map((t) => ({ ...t })) },
    });
  }

  public untag(col: string, names: ColumnTagName[]): DataPrepV2Builder {
    return this.guarded('untag', () => this.untagStep(col, names));
  }

  private untagStep(col: string, names: ColumnTagName[]): DataPrepV2Builder {
    const step = this.stepName('untag');
    assertColumnNameShape(col, 'ColumnName', step);
    if (names.length < 1) {
      throw new StepRefusal(SHAPE, step, 'TagNames must hold at least one name', col);
    }
    for (const n of names) {
      if (!TAG_NAMES.has(String(n))) {
        throw new StepRefusal(
          SHAPE,
          step,
          `TagName '${n}' is not one of ${[...TAG_NAMES].join(', ')}`,
          col,
        );
      }
    }
    return this.push({ untagColumnOperation: { columnName: col, tagNames: [...names] } });
  }

  /**
   * Override a dataset parameter inherited from a parent dataset with string default values.
   * The parameter's declared type is on the dataset, which this builder cannot see, so values go
   * into StringStaticValues; for integer, decimal or datetime defaults write the generated
   * OverrideDatasetParameterOperation struct and pass it through `rawOperation`. `values` is an
   * array even for one value (jsii has no union parameter types).
   */
  public overrideParameter(name: string, values: string[]): DataPrepV2Builder {
    return this.guarded('override-parameter', () => this.overrideParameterStep(name, values));
  }

  private overrideParameterStep(name: string, values: string[]): DataPrepV2Builder {
    const step = this.stepName('override-parameter');
    if (!PARAMETER_NAME_PATTERN.test(name) || name.length > 2048) {
      throw new StepRefusal(
        SHAPE,
        step,
        `ParameterName '${name}' must match ^[a-zA-Z0-9]+$ and be 1-2048 characters`,
      );
    }
    if (values.length < 1 || values.length > STATIC_VALUES_MAX) {
      throw new StepRefusal(
        SHAPE,
        step,
        `StringStaticValues must hold 1-${STATIC_VALUES_MAX} values`,
      );
    }
    for (const v of values) {
      if (v.length > STRING_STATIC_VALUE_MAX) {
        throw new StepRefusal(
          SHAPE,
          step,
          `a StringStaticValues entry is over ${STRING_STATIC_VALUE_MAX} characters`,
        );
      }
    }
    return this.push({
      overrideDatasetParameterOperation: {
        parameterName: name,
        newDefaultValues: { stringStaticValues: [...values] },
      },
    });
  }

  /** Escape hatch: a generated TransformOperation written by hand; only the 2048 count is checked. */
  public rawOperation(op: TransformOperation): DataPrepV2Builder {
    return this.guarded('raw-operation', () => this.push({ ...op }));
  }

  public join(
    right: DataPrepV2JoinSide,
    joinType: JoinType,
    on: JoinCondition[],
  ): DataPrepV2Builder {
    return this.guarded('join', () => this.joinStep(right, joinType, on));
  }

  private joinStep(
    right: DataPrepV2JoinSide,
    joinType: JoinType,
    on: JoinCondition[],
  ): DataPrepV2Builder {
    const join: DataPrepV2Join = { right, joinType, on: on.map((c) => ({ ...c })) };
    assertJoinShape(join, `join-${this.joins.length}`);
    this.joins.push(join);
    return this;
  }

  /** Finishes the builder (the `to<Result>()` naming rule; jsii forbids a member named `build`, JSII5016). */
  public toDataPrep(): DataPrepV2 {
    return new DataPrepV2([...this.steps], [...this.joins]);
  }
}
