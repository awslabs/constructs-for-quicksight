// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * CastColumnTypeOperation: NewColumnType is one of STRING, INTEGER, DECIMAL, DATETIME; "When
 * casting a column from string to datetime type, you can supply a string in a format supported by
 * Quick Sight to denote the source data format"; "Sub types are only available for decimal
 * columns that are part of a SPICE dataset"
 * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CastColumnTypeOperation.html).
 *
 * Which (from, to) pairs the service accepts is not in the public reference beyond that sentence.
 * The two forms answer differently (measured (MEAS-9), CAST_BACKING): the LogicalTableMap form refuses a
 * DATETIME source cast to INTEGER or DECIMAL and accepts every cast to STRING or DATETIME (six
 * other pairs are NOT MEASURED there and keep the earlier table), the DataPrepConfiguration form
 * (CastLegality) refuses a same-type cast and an INTEGER to DATETIME cast. A pair a table omits is refused with
 * CFQ-DATAPREP-011. A Format or SubType where the public text does not apply it is
 * CFQ-DATAPREP-012, and so is the FIXED sub type in the DataPrepConfiguration form. Format strings:
 * the user guide's supported formats
 * (https://docs.aws.amazon.com/quicksight/latest/user/supported-data-types-and-values.html,
 * "Supported date formats") are date patterns; the record holds the three the API accepted and the
 * one it refused (measured (MEAS-2)).
 */
import { CastColumnTypeOperation } from '../../../generated';
import { QsType } from '../../../types';
import { DataPrepForm } from '../../form';
import { StepRefusal } from '../../refusal';
import { SchemaState } from '../../schema-state';
import { StepContext } from '../../step-context';

const CAST_DOC =
  'https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CastColumnTypeOperation.html';
/** The record that backs every pair the public text does not: read it before changing the table. Internal; the tests read it. */
export const CAST_BACKING = 'MEAS-9';
const { STRING, INTEGER, DECIMAL, DATETIME } = QsType;

/**
 * Source type -> legal targets in a DataPrepConfiguration cast (v3). The record (measured (MEAS-9)) shows that the
 * service refuses a same-type cast by name ("Unsupported cast from String to String", Int to Int,
 * Decimal to Decimal) and an INTEGER to DATETIME cast ("Unsupported cast from Int to Date"). A pair
 * the record did not reach keeps the listing of the deployed transforms. Internal: the public
 * surface is the CastLegality class below.
 */
const LEGAL_TARGETS: { [from: string]: QsType[] } = {
  [STRING]: [INTEGER, DECIMAL, DATETIME],
  [INTEGER]: [STRING, DECIMAL],
  [DECIMAL]: [STRING, INTEGER],
  [DATETIME]: [STRING],
};

/**
 * Source type -> legal targets in a LogicalTableMap cast (v2). The record (measured (MEAS-9)) shows, with the whole
 * body accepted, that every column cast to STRING and every column cast to DATETIME is accepted
 * (STRING and DATETIME to themselves, INTEGER and DECIMAL to DATETIME included), and, from two
 * rejections that name only the DATETIME column, that a DATETIME source cast to INTEGER or DECIMAL
 * is refused. The other six pairs were never seen on their own (the two rejected bodies name only
 * the DATETIME column): STRING to INTEGER, STRING to DECIMAL, DECIMAL to INTEGER and INTEGER to
 * DECIMAL keep the listing of the deployed transforms (accepted), and INTEGER to INTEGER and
 * DECIMAL to DECIMAL keep its refusal. Those six are NOT MEASURED in this form.
 */
const LEGAL_TARGETS_V2: { [from: string]: QsType[] } = {
  [STRING]: [STRING, INTEGER, DECIMAL, DATETIME],
  [INTEGER]: [STRING, DECIMAL, DATETIME],
  [DECIMAL]: [STRING, INTEGER, DATETIME],
  [DATETIME]: [STRING, DATETIME],
};

/** The v2 pairs the measured (MEAS-9) body did not reach on their own: the table above keeps its earlier answer for them. */
export const CAST_NOT_MEASURED_V2: ReadonlyArray<readonly [QsType, QsType]> = [
  [STRING, INTEGER],
  [STRING, DECIMAL],
  [INTEGER, INTEGER],
  [INTEGER, DECIMAL],
  [DECIMAL, INTEGER],
  [DECIMAL, DECIMAL],
];

/** The legal targets of `from` in `form`, a copy; empty for a source type the table does not list. Internal: not part of the jsii surface. */
export function castTargets(form: DataPrepForm, from: QsType): QsType[] {
  return [...((form === 'v2' ? LEGAL_TARGETS_V2 : LEGAL_TARGETS)[from] ?? [])];
}

/** The cast legality table of the DataPrepConfiguration form: statics on a class, so every jsii target reads it. */
export class CastLegality {
  /** True when the table lists `target` as a legal target of `source`; a same-type pair is absent (measured (MEAS-9)). */
  public static allows(source: QsType, target: QsType): boolean {
    return (LEGAL_TARGETS[source] ?? []).includes(target);
  }

  /** Source type -> legal targets, a copy of the table (the data as a method result). */
  public static matrix(): { [from: string]: QsType[] } {
    const out: { [from: string]: QsType[] } = {};
    for (const [from, targets] of Object.entries(LEGAL_TARGETS)) {
      out[from] = [...targets];
    }
    return out;
  }
}

/** Letters a date pattern uses plus separators and quoted literals; anything else is not a date format. */
export function isFormatShape(format: string): boolean {
  return /^[yMdHhmsSaEDwWkKzZT'\-/:., ]{1,32}$/.test(format);
}

export function applyCast(
  op: CastColumnTypeOperation,
  state: SchemaState,
  ctx: StepContext,
  form: DataPrepForm,
): void {
  const col = state.require(op.columnName, ctx.step, 'CFQ-DATAPREP-001');
  const to = QsType[op.newColumnType as keyof typeof QsType];
  if (!(col.qsType in LEGAL_TARGETS)) {
    throw new StepRefusal(
      'CFQ-DATAPREP-011',
      ctx.step,
      `no cast rule from ${col.qsType}; the public reference lists no cast from that type and no measurement records one`,
      op.columnName,
    );
  }
  if (!castTargets(form, col.qsType).includes(to)) {
    const why =
      col.qsType === to ? "a cast to the column's current type" : `casting ${col.qsType} to ${to}`;
    const unmeasured =
      form === 'v2' && CAST_NOT_MEASURED_V2.some(([f, t]) => f === col.qsType && t === to);
    throw new StepRefusal(
      'CFQ-DATAPREP-011',
      ctx.step,
      unmeasured
        ? `${why} is refused by this rule: the pair is NOT MEASURED in this form and keeps the earlier table (${CAST_BACKING})`
        : `${why} is refused by the service in this form (${CAST_BACKING})`,
      op.columnName,
    );
  }
  if (op.format !== undefined) {
    if (!(col.qsType === STRING && to === DATETIME)) {
      throw new StepRefusal(
        'CFQ-DATAPREP-012',
        ctx.step,
        `Format applies to a STRING to DATETIME cast only (${CAST_DOC}); this cast is ${col.qsType} to ${to}`,
        op.columnName,
      );
    }
    if (!isFormatShape(op.format)) {
      throw new StepRefusal(
        'CFQ-DATAPREP-012',
        ctx.step,
        `Format '${op.format}' is not a date pattern (measured (MEAS-2) lists the accepted patterns)`,
        op.columnName,
      );
    }
  }
  if (op.subType !== undefined && to !== DECIMAL) {
    throw new StepRefusal(
      'CFQ-DATAPREP-012',
      ctx.step,
      `SubType applies to DECIMAL casts only (${CAST_DOC})`,
      op.columnName,
    );
  }
  if (form === 'v3' && String(op.subType) === 'FIXED') {
    throw new StepRefusal(
      'CFQ-DATAPREP-012',
      ctx.step,
      `the FIXED sub type is refused in a DataPrepConfiguration cast ("FIXED sub type is not supported", ${CAST_BACKING}); FLOAT is accepted`,
      op.columnName,
    );
  }
  state.cast(op.columnName, to);
}
