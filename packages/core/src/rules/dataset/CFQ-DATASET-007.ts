// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/* eslint-disable @typescript-eslint/no-explicit-any -- a dataset definition is the request body, an open map */
import { ResourceType } from '../../constructs/resource';
import { escapeName } from '../../expr/tokens';
import { type RuleFinding, RuleSeverity } from '../../types';
import { pointer } from '../pointer';
import { quoted } from '../quote';
import type { IRule } from '../types';
import { LogicalWalk, applyTransforms, asArray, isObject, refsOf } from './logical-tables';

const f = (path: string, message: string): RuleFinding => ({
  ruleId: 'CFQ-DATASET-007',
  severity: RuleSeverity.ERROR,
  path,
  message,
});

export const CFQ_DATASET_007: IRule = {
  id: 'CFQ-DATASET-007',
  severity: RuleSeverity.ERROR,
  summary:
    'A created column or filter expression reads only columns its logical table carries at that point in the transform chain; a created column also reads any column its own operation creates (measured (MEAS-3)), unless that column reads itself through the columns of the operation (docs reading (MEAS-3)).',
  check: (ctx) => {
    const tables = ctx.definition.LogicalTableMap;
    if (ctx.resourceType !== ResourceType.DATA_SET || !isObject(tables)) return [];
    const out: RuleFinding[] = [];
    // One walk serves every table: the columns a table has before its own transforms, computed once.
    const walk = new LogicalWalk(ctx.definition);
    for (const [tableId, table] of Object.entries(tables as { [key: string]: any })) {
      if (!isObject(table)) continue;
      const start = walk.base(tableId);
      // A table whose columns are unknown (it reads another dataset, or its source cannot be resolved) has no column set to
      // judge a reference against; CFQ-DATASET-006 reports a defect of the definition.
      if (start.unknown) continue;
      let columns = start.columns;
      asArray(table.DataTransforms).forEach((t, i) => {
        if (!isObject(t)) return;
        const have = new Set(columns.map((c) => c.name));
        const base = pointer('LogicalTableMap', tableId, 'DataTransforms', i);
        const report = (
          expression: string,
          path: string,
          lead: string,
          readable: ReadonlySet<string> = have,
          onCycle: (name: string) => boolean = () => false,
        ) => {
          const available = columns.map((c) => quoted(c.name, path)).join(', ');
          for (const ref of refsOf(expression)) {
            if (readable.has(ref)) continue;
            // A column of this operation that reads itself, directly or through others, is not missing: the cause is the cycle.
            const reason = onCycle(ref)
              ? 'which reads itself through the columns of this operation; a column cannot depend on its own value (docs reading (MEAS-3))'
              : `which logical table '${quoted(tableId, path)}' does not carry at this point (available: ${available})`;
            out.push(f(path, `${lead} reads {${quoted(escapeName(ref), path)}}, ${reason}`));
          }
        };
        if (isObject(t.FilterOperation)) {
          const path = base + pointer('FilterOperation', 'ConditionExpression');
          report(t.FilterOperation.ConditionExpression, path, 'filter');
        }
        if (isObject(t.CreateColumnsOperation)) {
          // The columns of one operation form a lexical closure: a column may read one created earlier OR later in the same operation
          // (measured (MEAS-3a) and measured (MEAS-3b)). No request sent two columns that read each other or a column that reads
          // itself, so a cycle is reported from the documented reading, cited as docs reading (MEAS-3), and says so in its own text.
          const created = asArray(t.CreateColumnsOperation.Columns).filter(isObject);
          const reads = new Map<string, string[]>();
          for (const c of created) {
            if (typeof c.ColumnName === 'string' && typeof c.Expression === 'string') {
              reads.set(c.ColumnName, refsOf(c.Expression));
            }
          }
          const onCycle = (name: string): boolean => {
            const seen = new Set<string>();
            const stack = [...(reads.get(name) ?? [])];
            while (stack.length > 0) {
              const next = stack.pop()!;
              if (next === name) return true;
              if (seen.has(next) || !reads.has(next)) continue;
              seen.add(next);
              stack.push(...reads.get(next)!);
            }
            return false;
          };
          asArray(t.CreateColumnsOperation.Columns).forEach((c, j) => {
            if (!isObject(c)) return;
            const path = base + pointer('CreateColumnsOperation', 'Columns', j, 'Expression');
            const readable = new Set(have);
            for (const own of reads.keys()) {
              if (!onCycle(own)) readable.add(own);
            }
            report(
              c.Expression,
              path,
              `created column '${quoted(c.ColumnName, path)}'`,
              readable,
              (name) => reads.has(name) && onCycle(name),
            );
          });
        }
        columns = applyTransforms(columns, [t], 1, asArray(table.DataTransforms).slice(i + 1));
      });
    }
    return out;
  },
};
