// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * ImportTableStep brings a source table's columns into the chain
 * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_ImportTableOperation.html). A
 * PhysicalTableId source takes its schema from the simulator's input or options.sources
 * (CFQ-DATAPREP-014 when none is given); a ParentDataSet source takes it from its InputColumns
 * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_ParentDataSet.html), each of
 * which must carry an Id, and no two of which may share one (CFQ-DATAPREP-020; measured (MEAS-4); a list the
 * builder derived from a bound parent can sanitize two names to one id, and the service would keep
 * one column under it). An EMPTY InputColumns list (the builder writes one for a dataSetArn parent
 * given no inputColumns) is refused BEFORE the walk by the simulator itself, as a refusal of the
 * chain, CFQ-DATAPREP-014 at stepIndex -1 with stepId `chain` (simulator.ts), so this rule never
 * meets one. BOOLEAN is promoted to INTEGER as in v2. SEMISTRUCT is a legal InputColumnDataType
 * with no QsType; the simulator does not model it, so it is refused as a type with no measurement
 * record (CFQ-DATAPREP-018), not as a shape error.
 */
import { InputColumnDataType, SourceTable } from '../../../generated';
import { QsType, TableSchema } from '../../../types';
import { StepRefusal } from '../../refusal';
import { SchemaState } from '../../schema-state';
import { importSchema } from '../../v2/rules/import-promotes-boolean';
import { ImportStep } from '../steps/import';

/** Every InputColumnDataType that has a QsType; SEMISTRUCT has none. */
const QS_TYPE_OF: { [type: string]: QsType } = {
  [InputColumnDataType.STRING]: QsType.STRING,
  [InputColumnDataType.INTEGER]: QsType.INTEGER,
  [InputColumnDataType.DECIMAL]: QsType.DECIMAL,
  [InputColumnDataType.DATETIME]: QsType.DATETIME,
  [InputColumnDataType.BOOLEAN]: QsType.BOOLEAN,
  [InputColumnDataType.BIT]: QsType.BIT,
  [InputColumnDataType.JSON]: QsType.JSON,
};

export function applyImport(
  step: ImportStep,
  sources: { [id: string]: SourceTable },
  schemas: { [sourceTableId: string]: TableSchema },
): SchemaState {
  const source = sources[step.sourceTableId];
  if (!source) {
    throw new StepRefusal(
      'CFQ-DATAPREP-014',
      step.id,
      `source table '${step.sourceTableId}' is not registered`,
    );
  }
  if (source.dataSet) {
    const seenIds = new Set<string>();
    const columns = source.dataSet.inputColumns.map((c) => {
      if (!c.id) {
        throw new StepRefusal(
          'CFQ-DATAPREP-020',
          step.id,
          `parent InputColumn '${c.name}' has no Id; every InputColumn of a DataPrepConfiguration source carries one (measured (MEAS-4))`,
          c.name,
        );
      }
      if (seenIds.has(c.id)) {
        throw new StepRefusal(
          'CFQ-DATAPREP-020',
          step.id,
          `parent InputColumn '${c.name}' repeats the Id '${c.id}' of an earlier InputColumn of '${step.sourceTableId}' (two names that sanitize to one id, say); every InputColumn carries its own Id (measured (MEAS-4))`,
          c.name,
        );
      }
      seenIds.add(c.id);
      const qsType = QS_TYPE_OF[c.typeProp];
      if (qsType === undefined) {
        throw new StepRefusal(
          'CFQ-DATAPREP-018',
          step.id,
          `parent InputColumn '${c.name}' has type ${c.typeProp}, which the simulator does not model (a legal InputColumnDataType with no measurement record)`,
          c.name,
        );
      }
      return { name: c.name, qsType };
    });
    return importSchema(columns, step.id);
  }
  const schema = schemas[step.sourceTableId];
  if (!schema) {
    throw new StepRefusal(
      'CFQ-DATAPREP-014',
      step.id,
      `no schema given for physical source table '${step.sourceTableId}'; pass it as the simulator input or in options.sources`,
    );
  }
  return importSchema(schema.columns, step.id);
}
