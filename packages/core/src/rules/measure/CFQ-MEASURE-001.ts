// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { RuleFinding, RuleSeverity } from '../../types';
import { calculatedFieldsByDataset } from '../dataset/scopes';
import { expressionAggregates } from '../expr-text';
import { pointer } from '../pointer';
import { quoted } from '../quote';
import { IRule } from '../types';
import { walk } from '../walk';

interface MeasureField {
  AggregationFunction?: unknown;
  Column?: { DataSetIdentifier?: string; ColumnName?: string };
}

const KEY = 'NumericalMeasureField';

/** The own string member `name` of `record`, or undefined: an inherited name (`constructor`, `toString`) is no entry. */
function ownText(record: Record<string, string> | undefined, name: string): string | undefined {
  if (record === undefined || !Object.prototype.hasOwnProperty.call(record, name)) return undefined;
  const text: unknown = record[name];
  return typeof text === 'string' ? text : undefined;
}

export const CFQ_MEASURE_001: IRule = {
  id: 'CFQ-MEASURE-001',
  severity: RuleSeverity.ERROR,
  summary:
    'Every NumericalMeasureField in an aggregated well has an AggregationFunction or is a calculated field that aggregates for the visual.',
  check: (ctx) => {
    const out: RuleFinding[] = [];
    const fields = calculatedFieldsByDataset(ctx.definition);
    // Every object-valued member spelled exactly `NumericalMeasureField` under Sheets is read here; the census below finds the
    // ones this read skips (another letter case, or a measure outside Sheets) by the same object-valued test.
    walk(ctx.definition.Sheets ?? [], (value, path, key) => {
      if (key !== KEY || !value || typeof value !== 'object') return;
      // Any well key containing "Unaggregated" holds measures that are not aggregated by design. The one such well that holds
      // MeasureFields is ScatterPlotUnaggregatedFieldWells.Size; TableUnaggregatedFieldWells.Values holds UnaggregatedFields,
      // which this rule never sees.
      if (/Unaggregated/.test(path)) return;
      const measure = value as MeasureField;
      if (measure.AggregationFunction) return;
      const dataset = measure.Column?.DataSetIdentifier ?? '';
      const name = measure.Column?.ColumnName ?? '';
      // Own entries only: `fields` and each dataset's map have no prototype, and a column named `constructor` or `toString`
      // must read as "no calculated field of that name", never as an inherited function handed to the expression reader.
      if (Object.prototype.hasOwnProperty.call(fields, dataset)) {
        const own = fields[dataset];
        const expression = ownText(own, name);
        if (expression !== undefined && expressionAggregates(expression, own)) return;
      }
      const at = '/Sheets' + path;
      const shownName = quoted(name, at + pointer('Column', 'ColumnName'));
      const shownDataset = quoted(dataset, at + pointer('Column', 'DataSetIdentifier'));
      out.push({
        ruleId: 'CFQ-MEASURE-001',
        severity: RuleSeverity.ERROR,
        path: at,
        message: `measure '${shownName}' of dataset '${shownDataset}' has no AggregationFunction and is not a calculated field whose expression aggregates; the service refuses it`,
      });
    });
    // The census: every object-valued member whose name is `NumericalMeasureField` in any letter case, anywhere in the
    // definition. One that the read above did not reach (a spelling other than the exact one, or a measure outside Sheets) is
    // reported at its own pointer, so the rule fails loudly and names the node. A member whose value is not an object
    // (undefined, null, a string) is no measure to either side, so it is not counted: JSON.stringify drops an undefined member,
    // and the written definition and the in-memory one read the same.
    const wanted = KEY.toLowerCase();
    walk(ctx.definition, (value, path, key) => {
      if (typeof key !== 'string' || key.toLowerCase() !== wanted) return;
      if (!value || typeof value !== 'object') return;
      if (key === KEY && path.startsWith('/Sheets/')) return;
      out.push({
        ruleId: 'CFQ-MEASURE-001',
        severity: RuleSeverity.ERROR,
        path,
        message: `a NumericalMeasureField spelled '${quoted(key, path)}' at this path is in a shape this rule does not read`,
      });
    });
    return out;
  },
};
