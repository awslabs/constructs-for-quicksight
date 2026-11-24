// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/* eslint-disable @typescript-eslint/no-explicit-any -- a dataset definition is the request body, an open map */
import { ResourceType } from '../../constructs/resource';
import { type RuleFinding, RuleSeverity } from '../../types';
import { pointer } from '../pointer';
import { quoted } from '../quote';
import type { IRule } from '../types';
import {
  LogicalWalk,
  type PhysicalLookup,
  applyTransforms,
  asArray,
  isObject,
  lookupPhysical,
} from './logical-tables';

const f = (path: string, message: string): RuleFinding => ({
  ruleId: 'CFQ-DATASET-005',
  severity: RuleSeverity.ERROR,
  path,
  message,
});

/**
 * The column list of a physical table: the body of its recognised kind, else (a misspelled or newer kind) the first member of
 * the table that holds a column list, so names and ids are still checked where they can be.
 */
function columnList(found: PhysicalLookup): { kind: string; body: any } | undefined {
  if (found.status === 'ok') return { kind: found.kind, body: found.body };
  if (found.status === 'unrecognised' && isObject(found.table)) {
    for (const [kind, body] of Object.entries(found.table)) {
      if (isObject(body) && (Array.isArray(body.InputColumns) || Array.isArray(body.Columns))) {
        return { kind, body };
      }
    }
  }
  return undefined;
}

export const CFQ_DATASET_005: IRule = {
  id: 'CFQ-DATASET-005',
  severity: RuleSeverity.ERROR,
  summary:
    'Input column names are unique per table, input column ids unique per dataset, and no rename or created column reuses a name its logical table already carries.',
  check: (ctx) => {
    const tables = ctx.definition.LogicalTableMap;
    if (ctx.resourceType !== ResourceType.DATA_SET || !isObject(tables)) return [];
    const out: RuleFinding[] = [];
    const ids = new Map<string, string>();
    const physicalTables = isObject(ctx.definition.PhysicalTableMap)
      ? ctx.definition.PhysicalTableMap
      : {};
    for (const tableId of Object.keys(physicalTables)) {
      const located = columnList(lookupPhysical(ctx.definition, tableId));
      if (!located) continue;
      const names = new Map<string, string>();
      const listKey = Array.isArray(located.body.InputColumns) ? 'InputColumns' : 'Columns';
      asArray(located.body[listKey]).forEach((c, i) => {
        const base = pointer('PhysicalTableMap', tableId, located.kind, listKey, i);
        if (!isObject(c)) {
          out.push(f(base, `${listKey} entry is not an object`));
          return;
        }
        if (typeof c.Name === 'string') {
          const namePath = base + pointer('Name');
          const prior = names.get(c.Name);
          if (prior) {
            out.push(
              f(
                namePath,
                `column name '${quoted(c.Name, namePath)}' is also used at ${prior}; InputColumns names are unique within a table`,
              ),
            );
          } else {
            names.set(c.Name, namePath);
          }
        }
        if (typeof c.Id === 'string') {
          const idPath = base + pointer('Id');
          const priorId = ids.get(c.Id);
          if (priorId) {
            out.push(
              f(
                idPath,
                `column id '${quoted(c.Id, idPath)}' is also used at ${priorId}; input column ids are unique across the dataset`,
              ),
            );
          } else {
            ids.set(c.Id, idPath);
          }
        }
      });
    }
    // One walk serves every table: the columns a table has before its own transforms, computed once.
    const walk = new LogicalWalk(ctx.definition);
    for (const [tableId, table] of Object.entries(tables as { [key: string]: any })) {
      // CFQ-DATASET-006 reports an entry that is not an object.
      if (!isObject(table)) continue;
      const start = walk.base(tableId);
      // A table whose columns are unknown (it reads another dataset, or its source cannot be resolved) is not judged against
      // them: the checks that need no column data still run, and CFQ-DATASET-006 reports the defects of the definition.
      const known = !start.unknown;
      let columns = start.columns;
      asArray(table.DataTransforms).forEach((t, i) => {
        const base = pointer('LogicalTableMap', tableId, 'DataTransforms', i);
        if (!isObject(t)) {
          out.push(f(base, 'DataTransforms entry is not an object'));
          return;
        }
        const have = known ? new Set(columns.map((c) => c.name)) : undefined;
        if (isObject(t.RenameColumnOperation)) {
          const { ColumnName, NewColumnName } = t.RenameColumnOperation;
          const path = base + pointer('RenameColumnOperation', 'NewColumnName');
          if (!NewColumnName) {
            out.push(f(path, `rename of '${quoted(ColumnName, path)}' has an empty NewColumnName`));
          } else if (
            have?.has(NewColumnName) &&
            NewColumnName !== ColumnName &&
            // A projection ahead of this rename already holds the column under its new name (measured (MEAS-1b)).
            !columns.some((c) => c.name === NewColumnName && c.pendingFrom === ColumnName)
          ) {
            out.push(
              f(
                path,
                `rename produces '${quoted(NewColumnName, path)}', which logical table '${quoted(tableId, path)}' already carries at this point in its transforms`,
              ),
            );
          }
        }
        if (isObject(t.CreateColumnsOperation)) {
          const createdHere = new Map<string, string>();
          asArray(t.CreateColumnsOperation.Columns).forEach((c, j) => {
            if (!isObject(c)) return;
            const path = base + pointer('CreateColumnsOperation', 'Columns', j, 'ColumnName');
            if (!c.ColumnName) {
              out.push(f(path, 'created column has an empty ColumnName'));
              return;
            }
            const prior = createdHere.get(c.ColumnName);
            if (prior) {
              out.push(
                f(
                  path,
                  `created column '${quoted(c.ColumnName, path)}' is also created at ${prior}; names within one CreateColumnsOperation are unique`,
                ),
              );
            } else {
              createdHere.set(c.ColumnName, path);
              if (have?.has(c.ColumnName)) {
                out.push(
                  f(
                    path,
                    `created column '${quoted(c.ColumnName, path)}' reuses a name logical table '${quoted(tableId, path)}' already carries at this point in its transforms`,
                  ),
                );
              }
            }
          });
        }
        if (known) {
          columns = applyTransforms(columns, [t], 1, asArray(table.DataTransforms).slice(i + 1));
        }
      });
    }
    return out;
  },
};
