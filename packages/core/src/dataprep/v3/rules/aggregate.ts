// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * AggregateStep outputs its GroupByColumnNames (their input types) followed by one column per
 * Aggregation
 * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_AggregateOperation.html). The
 * result type of each function
 * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_DataPrepSimpleAggregationFunction.html)
 * is not in the public reference; AggregateResultTypes carries what the record holds (measured (MEAS-8)), and a function
 * or an input type absent from it refuses the step (CFQ-DATAPREP-017). ListAggregation (key
 * `LIST`) is recorded over a STRING input; MEDIAN, VARIANCE, STANDARD_DEVIATION and
 * PercentileAggregation (key `PERCENTILE`) were not measured and stay refused. An empty
 * GroupByColumnNames list is accepted: the step then outputs the aggregate columns only (measured (MEAS-8a)).
 */
import { QsType } from '../../../types';
import { StepRefusal } from '../../refusal';
import { SchemaState } from '../../schema-state';
import { StepContext } from '../../step-context';
import { AggregateStep } from '../steps/aggregate';

/** The record that fills the table: read it before adding an entry. Internal; the tests read it. */
export const AGGREGATE_BACKING = 'MEAS-8';

/** An entry of the table: the result type per measured input type; any other input type throws, naming the record. */
function measured(fn: string, results: { [input: string]: QsType }): (input: QsType) => QsType {
  return (input) => {
    const result = results[input];
    if (result === undefined) {
      throw new Error(
        `the result type of ${fn} over ${input} is not recorded; refused until ${AGGREGATE_BACKING} records it`,
      );
    }
    return result;
  };
}

const { INTEGER, DECIMAL, STRING } = QsType;
const COUNT_OF_NUMBER = { [INTEGER]: INTEGER, [DECIMAL]: INTEGER };
const SAME_AS_INPUT = { [INTEGER]: INTEGER, [DECIMAL]: DECIMAL };

/**
 * Function key -> result type as a function of the input column's type. The keys are the nine
 * DataPrepSimpleAggregationFunctionType members (COUNT, DISTINCT_COUNT, SUM, AVERAGE, MEDIAN, MAX,
 * MIN, VARIANCE, STANDARD_DEVIATION as the generated enum spells them) plus `LIST` for ListAggregation and
 * `PERCENTILE` for PercentileAggregation. The record covers COUNT, DISTINCT_COUNT, SUM, AVERAGE, MAX
 * and MIN over an INTEGER and over a DECIMAL input, and LIST over a STRING input (measured (MEAS-8b)); the other
 * functions and input types are absent and refuse the step. The service reports a DECIMAL result
 * with a FIXED or FLOAT sub type (SUM and MAX over DECIMAL: FIXED; AVERAGE over INTEGER: FLOAT); the
 * schema keeps the DECIMAL type only. Internal: the public surface is the AggregateResultTypes class below.
 */
const RESULT_TYPES: { [fn: string]: (input: QsType) => QsType } = {
  COUNT: measured('COUNT', COUNT_OF_NUMBER),
  DISTINCT_COUNT: measured('DISTINCT_COUNT', COUNT_OF_NUMBER),
  SUM: measured('SUM', SAME_AS_INPUT),
  AVERAGE: measured('AVERAGE', { [INTEGER]: DECIMAL, [DECIMAL]: DECIMAL }),
  MAX: measured('MAX', SAME_AS_INPUT),
  MIN: measured('MIN', SAME_AS_INPUT),
  LIST: measured('LIST', { [STRING]: STRING }),
};

/** The aggregate result-type table as the interface exposes it: a static on a class, so every jsii target reads it. */
export class AggregateResultTypes {
  /** The OutputColumns type of `fn` over an `input` column; throws, naming measured (MEAS-8), when the record has no entry for that function over that type. */
  public static resultType(fn: string, input: QsType): QsType {
    const entry = RESULT_TYPES[fn];
    if (entry === undefined) {
      throw new Error(
        `the result type of ${fn} over ${input} is not recorded; refused until ${AGGREGATE_BACKING} records it`,
      );
    }
    return entry(input);
  }
}

export function applyAggregate(
  step: AggregateStep,
  input: SchemaState,
  ctx: StepContext,
): SchemaState {
  const out = new SchemaState();
  // A fresh state, so the chain-wide calculated ColumnIds are carried over first (CFQ-DATAPREP-015 outlives the step). A group-by column is the aggregate's output (origin 'aggregate'): its id, if it was a calculated column, is carried by inheritCalculatedIds and not registered a second time by add.
  out.inheritCalculatedIds(input, ctx.step);
  for (const g of step.spec.groupByColumnNames ?? []) {
    const col = input.require(g, ctx.step, 'CFQ-DATAPREP-001');
    out.add({ ...col, origin: 'aggregate' }, ctx.step);
  }
  for (const a of step.spec.aggregations) {
    const { simpleAggregation, listAggregation, percentileAggregation } = a.aggregationFunction;
    // Exactly one variant is set; the input column and the function both come from that one (never from different variants).
    const variants: { fn: string; inputColumnName?: string }[] = [];
    if (simpleAggregation !== undefined) {
      variants.push({
        fn: String(simpleAggregation.functionType),
        inputColumnName: simpleAggregation.inputColumnName,
      });
    }
    if (listAggregation !== undefined) {
      variants.push({ fn: 'LIST', inputColumnName: listAggregation.inputColumnName });
    }
    if (percentileAggregation !== undefined) {
      variants.push({ fn: 'PERCENTILE', inputColumnName: percentileAggregation.inputColumnName });
    }
    if (variants.length !== 1) {
      throw new StepRefusal(
        'CFQ-DATAPREP-005',
        ctx.step,
        `aggregation '${a.newColumnName}' sets exactly one of SimpleAggregation, ListAggregation and PercentileAggregation; this one sets ${variants.length}`,
        a.newColumnName,
      );
    }
    const { fn, inputColumnName: inputName } = variants[0];
    if (inputName === undefined) {
      throw new StepRefusal(
        'CFQ-DATAPREP-005',
        ctx.step,
        `aggregation '${a.newColumnName}' names no InputColumnName`,
        a.newColumnName,
      );
    }
    const inputCol = input.require(inputName, ctx.step, 'CFQ-DATAPREP-001');
    let result: QsType;
    try {
      result = AggregateResultTypes.resultType(fn, inputCol.qsType);
    } catch (e) {
      throw new StepRefusal('CFQ-DATAPREP-017', ctx.step, (e as Error).message, a.newColumnName);
    }
    out.add(
      { name: a.newColumnName, qsType: result, origin: 'aggregate', columnId: a.newColumnId },
      ctx.step,
    );
  }
  return out;
}
