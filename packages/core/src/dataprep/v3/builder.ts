// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { DataPrepStepError, InvalidDatasetIdentifierError } from '../../errors';
import { InputColumn, InputColumnDataType, SourceTable } from '../../generated';
import { ColumnSchema } from '../../types';
import { assertIdShape, sanitizeId } from '../ids';
import { StepRefusal } from '../refusal';
import { assertDistinctAliases } from './aliases';
import { DataPrepV3 } from './dataprep-v3';
import {
  AggregateStepInput,
  AppendStepInput,
  CastColumnTypesStepInput,
  CreateColumnsStepInput,
  FiltersStepInput,
  ImportStepInput,
  JoinStepInput,
  ParentDataSet,
  PivotStepInput,
  ProjectStepInput,
  RenameColumnsStepInput,
  StepOptions,
  UnpivotStepInput,
} from './inputs';
import { DataPrepV3StepKind, IDataPrepV3Step, defaultStepId } from './step';
import { AggregateStep } from './steps/aggregate';
import { AppendStep } from './steps/append';
import { CastColumnTypesStep } from './steps/cast-column-types';
import { CreateColumnsStep } from './steps/create-columns';
import { FiltersStep } from './steps/filters';
import { ImportStep } from './steps/import';
import { JoinStep } from './steps/join';
import { PivotStep } from './steps/pivot';
import { ProjectStep } from './steps/project';
import { RenameColumnsStep } from './steps/rename-columns';
import { UnpivotStep } from './steps/unpivot';

/** DataPrepConfiguration map limits (API_DataPrepConfiguration.html). */
export const SOURCE_TABLES_MAX = 32;
export const TRANSFORM_STEPS_MAX = 256;
/**
 * A v3 source table id is a SourceTableMap key, so it keeps to the DataSet map-key set synth's standard rules
 * (CFQ-SCHEMA-001/002) admit, `^[0-9A-Za-z-]{1,64}$`, and it is the identifier of a `${cfq:dataset:<sourceTableId>}`
 * placeholder, whose own rule (`^[A-Za-z0-9._-]{1,128}$`) is wider; the narrower set applies, so `orders_parent` or
 * `orders.v2` is refused at the builder call and not by a ValidationError at synth far from it. Internal; the refusal is
 * InvalidDatasetIdentifierError.
 */
export const SOURCE_TABLE_ID_PATTERN = /^[0-9A-Za-z-]{1,64}$/;

/** At most this many steps may read one step as a source (measured (MEAS-4i); no public page states it, so the limit rests on that record). */
export const STEP_CHILDREN_MAX = 5;

const SHAPE = 'CFQ-DATAPREP-005';

/** The step ids a step reads: its source, plus a join's right operand or an append's second source. */
function readsOf(step: IDataPrepV3Step): string[] {
  const reads = step.source === undefined ? [] : [step.source];
  if (step instanceof JoinStep) {
    reads.push(step.right);
  } else if (step instanceof AppendStep) {
    reads.push(step.second);
  }
  return reads;
}

export class DataPrepV3Builder {
  /** No prototype, so a source table id such as `constructor` or `toString` is an ordinary key; every read is an own-property read. */
  private readonly sources: { [id: string]: SourceTable } = Object.create(null);
  /** The root ParentDataSet structs as given, keyed by source table id; they become DataPrepV3.parentDataSets. */
  private readonly parents: { [sourceTableId: string]: ParentDataSet } = {};
  private readonly steps: IDataPrepV3Step[] = [];
  private destinationId?: string;

  /** Registers a PhysicalTableMap entry as a source table (API_SourceTable.html). */
  public physicalTable(sourceTableId: string, physicalTableId: string): DataPrepV3Builder {
    assertIdShape(physicalTableId, 'PhysicalTableId', sourceTableId);
    return this.addSource(sourceTableId, { physicalTableId });
  }

  /**
   * Registers a parent dataset as a source table (API_ParentDataSet.html: DataSetArn, InputColumns 0-2048). Takes the
   * hand-written root ParentDataSet struct, never the generated one: exactly one of `dataSet` and `dataSetArn`.
   *
   * `dataSet` binds an in-app DataSet. The arn is written as the `${cfq:dataset:<sourceTableId>}` placeholder (the identifier
   * is the SOURCE TABLE ID, never the parent's resource id), which the DataSet construct resolves at synth, and the
   * `inputColumns` are derived from the parent's outputColumns() (name, type by enum member name, id sanitizeId(name)) here, at
   * this call. A parent whose chain was refused throws DataPrepStepError from outputColumns(); this method rethrows it through
   * DataPrepStepError.fromParent, so the refusal lands in user code at construction time and names the parent. A bound parent
   * that exposes no columns is refused too, with CFQ-DATAPREP-014 and no prefix.
   *
   * `inputColumns` given beside `dataSet` is a shape refusal (CFQ-DATAPREP-005) before any derivation, so a bound parent's
   * columns have one source. The checks run in a fixed order: exactly one of dataSet and dataSetArn, then the both-given shape,
   * then the columns.
   *
   * `dataSetArn` is an external parent's arn written as given. Its columns are known to nobody else, so `inputColumns` is the
   * only way to supply them; without them the entry is admitted, recorded as given, and lowered to an empty InputColumns list,
   * which the simulator refuses as a chain-level CFQ-DATAPREP-014.
   *
   * The shape refusals of this class are one public shape, DataPrepStepError(-1, 'chain', 'CFQ-DATAPREP-005', cause, 'chain'),
   * and the internal StepRefusal never escapes through them.
   */
  public parentDataSet(sourceTableId: string, parentDataSet: ParentDataSet): DataPrepV3Builder {
    if ((parentDataSet.dataSet === undefined) === (parentDataSet.dataSetArn === undefined)) {
      throw new DataPrepStepError(
        -1,
        'chain',
        SHAPE,
        `a ParentDataSet sets exactly one of dataSet and dataSetArn (source table '${sourceTableId}')`,
        'chain',
      );
    }
    let inputColumns: InputColumn[];
    if (parentDataSet.dataSet !== undefined) {
      if (parentDataSet.inputColumns !== undefined) {
        throw new DataPrepStepError(
          -1,
          'chain',
          SHAPE,
          'give dataSet or inputColumns, not both',
          'chain',
        );
      }
      let columns: ColumnSchema[];
      try {
        columns = parentDataSet.dataSet.outputColumns();
      } catch (e) {
        if (DataPrepStepError.isDataPrepStepError(e)) {
          throw DataPrepStepError.fromParent(
            e as DataPrepStepError,
            sourceTableId,
            parentDataSet.dataSet.node.path,
          );
        }
        throw e;
      }
      if (columns.length === 0) {
        throw new DataPrepStepError(
          -1,
          'chain',
          'CFQ-DATAPREP-014',
          `parent ${sourceTableId} (${parentDataSet.dataSet.node.path}) exposes no columns`,
          'chain',
        );
      }
      // The two enums spell the column types alike; the conversion is by member name, never an assignment. A type the other enum
      // has no member for is refused naming the column, because a lookup that finds nothing would write an InputColumn with no type.
      inputColumns = columns.map((c) => {
        if (!Object.hasOwn(InputColumnDataType, String(c.qsType))) {
          throw new DataPrepStepError(
            -1,
            'chain',
            SHAPE,
            `parent ${sourceTableId} (${parentDataSet.dataSet!.node.path}) has column '${c.name}' of type ${String(c.qsType)}, which InputColumnDataType has no member for`,
            'chain',
          );
        }
        return {
          name: c.name,
          typeProp: InputColumnDataType[c.qsType as keyof typeof InputColumnDataType],
          id: sanitizeId(c.name),
        };
      });
    } else if (parentDataSet.inputColumns !== undefined) {
      inputColumns = parentDataSet.inputColumns.map((c) => ({ ...c }));
    } else {
      inputColumns = [];
    }
    if (inputColumns.length > 2048) {
      throw new DataPrepStepError(
        -1,
        'chain',
        SHAPE,
        `ParentDataSet.InputColumns of source table '${sourceTableId}' holds at most 2048 items`,
        'chain',
      );
    }
    const dataSetArn = parentDataSet.dataSetArn ?? `\${cfq:dataset:${sourceTableId}}`;
    this.addSource(sourceTableId, { dataSet: { dataSetArn, inputColumns } });
    this.parents[sourceTableId] = parentDataSet;
    return this;
  }

  private addSource(id: string, table: SourceTable): DataPrepV3Builder {
    // One check: the pattern is the API's key shape (the set CFQ-SCHEMA-002 admits at synth), which is inside the placeholder
    // identifier rule, so an id that passes here needs no second shape check.
    if (!SOURCE_TABLE_ID_PATTERN.test(id)) {
      throw new InvalidDatasetIdentifierError(
        id,
        `source table id '${id}' must match ^[0-9A-Za-z-]{1,64}$ (a SourceTableMap key, the set the DataSet map-key rule CFQ-SCHEMA-002 admits at synth; it is also the identifier of the \${cfq:dataset:<sourceTableId>} placeholder)`,
      );
    }
    if (Object.hasOwn(this.sources, id)) {
      throw new DataPrepStepError(
        -1,
        'chain',
        SHAPE,
        `source table '${id}' is registered twice`,
        'chain',
      );
    }
    if (Object.keys(this.sources).length >= SOURCE_TABLES_MAX) {
      throw new DataPrepStepError(
        -1,
        'chain',
        SHAPE,
        `SourceTableMap holds at most ${SOURCE_TABLES_MAX} tables (adding '${id}')`,
        'chain',
      );
    }
    this.sources[id] = table;
    return this;
  }

  private nextId(kind: DataPrepV3StepKind, opts: StepOptions): string {
    const id = opts.id ?? defaultStepId(this.steps.length + 1, kind);
    if (this.steps.length >= TRANSFORM_STEPS_MAX) {
      throw new StepRefusal(
        SHAPE,
        id,
        `TransformStepMap holds at most ${TRANSFORM_STEPS_MAX} steps`,
      );
    }
    if (this.steps.some((s) => s.id === id)) {
      throw new StepRefusal(SHAPE, id, `step id '${id}' is used twice`);
    }
    return id;
  }

  private sourceOf(opts: StepOptions, id: string, what = 'source'): string {
    const source = opts.source ?? this.steps[this.steps.length - 1]?.id;
    if (source === undefined) {
      throw new StepRefusal(
        SHAPE,
        id,
        `step '${id}' has no ${what}: pass one or add an import first`,
      );
    }
    return this.existingStep(source, id);
  }

  /** How many steps read `stepId`: as a source, as a join's right operand, or as an append's second source. */
  private readers(stepId: string): number {
    return this.steps.filter((s) => readsOf(s).includes(stepId)).length;
  }

  private existingStep(stepId: string, at: string): string {
    if (!this.steps.some((s) => s.id === stepId)) {
      throw new StepRefusal(SHAPE, at, `step '${stepId}' is not an earlier step of this chain`);
    }
    if (this.readers(stepId) >= STEP_CHILDREN_MAX) {
      throw new StepRefusal(
        SHAPE,
        at,
        `step '${stepId}' is already read by ${STEP_CHILDREN_MAX} steps; the limit is ${STEP_CHILDREN_MAX}`,
      );
    }
    return stepId;
  }

  private add(step: IDataPrepV3Step): DataPrepV3Builder {
    // The same check the DataPrepV3 constructor runs over a whole list.
    assertDistinctAliases([...this.steps, step]);
    this.steps.push(step);
    return this;
  }

  /**
   * An ImportTableStep. The step id is the inherited `id`, defaulting like every other kind, and `alias` defaults to `id`.
   * `import` is a Java, Python and Go reserved word, so the method carries the `Step` suffix like the other ten.
   */
  public importStep(input: ImportStepInput): DataPrepV3Builder {
    const id = this.nextId(DataPrepV3StepKind.IMPORT, input);
    if (input.source !== undefined) {
      throw new StepRefusal(
        SHAPE,
        id,
        `an import step reads a source table, not a step; drop 'source' (got '${input.source}')`,
      );
    }
    if (!this.sources[input.sourceTableId]) {
      throw new StepRefusal(
        SHAPE,
        id,
        `source table '${input.sourceTableId}' is not registered; call physicalTable() or parentDataSet() first`,
      );
    }
    return this.add(new ImportStep(id, input.sourceTableId, input.alias));
  }

  public joinStep(input: JoinStepInput): DataPrepV3Builder {
    const id = this.nextId(DataPrepV3StepKind.JOIN, input);
    return this.add(
      new JoinStep(
        id,
        this.sourceOf(input, id, 'left operand'),
        this.existingStep(input.right, id),
        input.joinType,
        input.on,
        input.leftOverrides,
        input.rightOverrides,
        input.alias,
      ),
    );
  }

  public appendStep(input: AppendStepInput): DataPrepV3Builder {
    const id = this.nextId(DataPrepV3StepKind.APPEND, input);
    return this.add(
      new AppendStep(
        id,
        this.sourceOf(input, id, 'first source'),
        this.existingStep(input.second, id),
        input.appendedColumns,
        input.alias,
      ),
    );
  }

  public castColumnTypesStep(input: CastColumnTypesStepInput): DataPrepV3Builder {
    const id = this.nextId(DataPrepV3StepKind.CAST_COLUMN_TYPES, input);
    return this.add(
      new CastColumnTypesStep(id, this.sourceOf(input, id), input.casts, input.alias),
    );
  }

  public renameColumnsStep(input: RenameColumnsStepInput): DataPrepV3Builder {
    const id = this.nextId(DataPrepV3StepKind.RENAME_COLUMNS, input);
    return this.add(
      new RenameColumnsStep(id, this.sourceOf(input, id), input.renames, input.alias),
    );
  }

  public createColumnsStep(input: CreateColumnsStepInput): DataPrepV3Builder {
    const id = this.nextId(DataPrepV3StepKind.CREATE_COLUMNS, input);
    return this.add(
      new CreateColumnsStep(id, this.sourceOf(input, id), input.columns, input.alias),
    );
  }

  public filtersStep(input: FiltersStepInput): DataPrepV3Builder {
    const id = this.nextId(DataPrepV3StepKind.FILTERS, input);
    return this.add(new FiltersStep(id, this.sourceOf(input, id), input.filters, input.alias));
  }

  public aggregateStep(input: AggregateStepInput): DataPrepV3Builder {
    const id = this.nextId(DataPrepV3StepKind.AGGREGATE, input);
    return this.add(
      new AggregateStep(
        id,
        this.sourceOf(input, id),
        input.groupBy,
        input.aggregations,
        input.alias,
      ),
    );
  }

  public projectStep(input: ProjectStepInput): DataPrepV3Builder {
    const id = this.nextId(DataPrepV3StepKind.PROJECT, input);
    return this.add(new ProjectStep(id, this.sourceOf(input, id), input.columns, input.alias));
  }

  public pivotStep(input: PivotStepInput): DataPrepV3Builder {
    const id = this.nextId(DataPrepV3StepKind.PIVOT, input);
    return this.add(
      new PivotStep(
        id,
        this.sourceOf(input, id),
        input.groupBy,
        input.pivot,
        input.value,
        input.alias,
      ),
    );
  }

  public unpivotStep(input: UnpivotStepInput): DataPrepV3Builder {
    const id = this.nextId(DataPrepV3StepKind.UNPIVOT, input);
    return this.add(
      new UnpivotStep(
        id,
        this.sourceOf(input, id),
        input.columns,
        input.labelColumn,
        input.valueColumn,
        input.alias,
        input.labelColumnId,
        input.valueColumnId,
      ),
    );
  }

  /** The destination step (API_DestinationTable.html); its id is also the DestinationTable alias. `toDataPrep()` defaults it to the last step. */
  public destination(stepId: string): DataPrepV3Builder {
    if (!this.steps.some((s) => s.id === stepId)) {
      throw new DataPrepStepError(
        -1,
        'chain',
        SHAPE,
        `step '${stepId}' is not a step of this chain, so it cannot be the destination`,
        'chain',
      );
    }
    this.destinationId = stepId;
    return this;
  }

  /** Finishes the builder. jsii forbids a member named `build` (JSII5016), so the finisher is `toDataPrep`. */
  public toDataPrep(): DataPrepV3 {
    const destination = this.destinationId ?? this.steps[this.steps.length - 1]?.id;
    if (destination === undefined) {
      throw new DataPrepStepError(
        -1,
        'chain',
        SHAPE,
        'a DataPrepConfiguration needs exactly one destination; the chain has no step',
        'chain',
      );
    }
    const read = new Set(this.steps.flatMap(readsOf));
    const unread = this.steps.filter((s) => s.id !== destination && !read.has(s.id));
    if (unread.length > 0) {
      // An ambiguous derivation (two sinks): a chain-level shape refusal in the one public shape.
      throw new DataPrepStepError(
        -1,
        'chain',
        SHAPE,
        `step(s) ${unread.map((s) => `'${s.id}'`).join(', ')} are read by no step and are not the destination; a DataPrepConfiguration has exactly one terminal step (measured (MEAS-4j))`,
        'chain',
      );
    }
    return new DataPrepV3({ ...this.sources }, [...this.steps], destination, { ...this.parents });
  }
}
