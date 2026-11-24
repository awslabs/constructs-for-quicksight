// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QsType, RuleFinding, RuleSeverity } from '../../types';
import { pointer } from '../pointer';
import { IRule } from '../types';
import {
  calculatedFieldsByDataset,
  columnRefs,
  declaredIdentifiers,
  quotedName,
  schemaOf,
} from './scopes';

const EXPECTED: { [wellType: string]: QsType[] } = {
  CategoricalDimensionField: [QsType.STRING, QsType.INTEGER],
  CategoricalMeasureField: [QsType.STRING, QsType.INTEGER],
  DateDimensionField: [QsType.DATETIME],
  DateMeasureField: [QsType.DATETIME],
  NumericalMeasureField: [QsType.DECIMAL, QsType.INTEGER],
  NumericalDimensionField: [QsType.DECIMAL, QsType.INTEGER],
};
const f = (path: string, message: string): RuleFinding => ({
  ruleId: 'CFQ-DATASET-008',
  severity: RuleSeverity.WARNING,
  path,
  message,
});

export const CFQ_DATASET_008: IRule = {
  id: 'CFQ-DATASET-008',
  severity: RuleSeverity.WARNING,
  summary:
    'A field well holds a column of the type it expects (date wells DATETIME, numerical wells DECIMAL or INTEGER, categorical wells STRING or INTEGER); a dataset with no supplied schema is reported as unchecked.',
  check: (ctx) => {
    const out: RuleFinding[] = [];
    const declared = declaredIdentifiers(ctx.definition);
    for (const [id, path] of declared) {
      if (!schemaOf(ctx, id)) {
        out.push(
          f(
            path,
            `no schema was supplied for dataset ${quotedName(id, path)}; its column references and field types were not checked`,
          ),
        );
      }
    }
    const fields = calculatedFieldsByDataset(ctx.definition);
    for (const ref of columnRefs(ctx.definition)) {
      const schema = schemaOf(ctx, ref.dataset);
      const expected = ref.wellType ? EXPECTED[ref.wellType] : undefined;
      if (!schema || !expected) continue;
      const calculated = fields[ref.dataset];
      if (calculated && Object.hasOwn(calculated, ref.column)) continue; // a calculated field's type is inferred, not declared
      const col = schema.find((c) => c?.name === ref.column);
      if (col && !expected.includes(col.qsType)) {
        const column = quotedName(ref.column, ref.path + pointer('ColumnName'));
        const dataset = quotedName(ref.dataset, ref.path + pointer('DataSetIdentifier'));
        out.push(
          f(
            ref.path + pointer('ColumnName'),
            `column ${column} of dataset ${dataset} is ${col.qsType}; a ${ref.wellType} expects ${expected.join(' or ')}`,
          ),
        );
      }
    }
    return out;
  },
};
