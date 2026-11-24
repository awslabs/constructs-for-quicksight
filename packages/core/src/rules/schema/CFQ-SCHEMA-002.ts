// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ResourceType } from '../../constructs/resource';
import { RuleFinding, RuleSeverity } from '../../types';
import { pointer, resolvePointer } from '../pointer';
import { quoted } from '../quote';
import { IRule } from '../types';
import { findKey } from '../walk';

const ID = /^[0-9a-zA-Z-]*$/;

/**
 * The DataSet maps whose keys are ids, each with the key pattern the request schema gives it (`patternProperties` on the
 * map type in aws-quicksight-dataset.json; the generated validator carries the same pattern inline per map). The two
 * classic maps sit at the root; the three DataPrep maps sit under DataPrepConfiguration, and the semantic table map is
 * SemanticModelConfiguration.TableMap. Every pattern is the same today; the table keeps one per map so a schema change
 * to one map does not have to touch the others.
 */
const KEYED_MAPS: ReadonlyArray<{ readonly path: readonly string[]; readonly keyPattern: RegExp }> =
  [
    { path: ['PhysicalTableMap'], keyPattern: ID },
    { path: ['LogicalTableMap'], keyPattern: ID },
    { path: ['DataPrepConfiguration', 'SourceTableMap'], keyPattern: ID },
    { path: ['DataPrepConfiguration', 'TransformStepMap'], keyPattern: ID },
    { path: ['DataPrepConfiguration', 'DestinationTableMap'], keyPattern: ID },
    { path: ['SemanticModelConfiguration', 'TableMap'], keyPattern: ID },
  ];

const f = (path: string, message: string): RuleFinding => ({
  ruleId: 'CFQ-SCHEMA-002',
  severity: RuleSeverity.ERROR,
  path,
  message,
});

/** Every value is quoted through `quoted()`: cut at 200 characters, and never shown under a `Credentials` key. */
function checkPattern(
  kind: string,
  value: unknown,
  pattern: RegExp,
  path: string,
  out: RuleFinding[],
): void {
  if (typeof value !== 'string') return;
  if (!pattern.test(value)) {
    out.push(f(path, `${kind} '${quoted(value, path)}' does not match ${pattern.source}`));
  }
}

/**
 * A map key has no schema length of its own; the id limit the service documents for map keys is 64 characters, and an empty
 * key is refused here by name: the schema's key pattern ends in `*`, so `''` passes `checkPattern`, and a message about a limit
 * alone would read as if 0 were over it.
 */
function checkKeyLength(value: string, path: string, out: RuleFinding[]): void {
  if (value.length === 0 || value.length > 64) {
    out.push(
      f(
        path,
        `map key '${quoted(value, path)}' is ${value.length} characters; a map key is 1 to 64 characters`,
      ),
    );
  }
}

export const CFQ_SCHEMA_002: IRule = {
  id: 'CFQ-SCHEMA-002',
  severity: RuleSeverity.ERROR,
  summary:
    'DataSet map keys (the physical, logical, source, transform, destination and semantic table maps) match their schema key pattern and are at most 64 characters; InputColumn ids and CalculatedColumn ids match ^[0-9a-zA-Z-]*$ and column ids are unique. The generated schema check owns the id lengths.',
  check: (ctx) => {
    if (ctx.resourceType !== ResourceType.DATA_SET) return [];
    const out: RuleFinding[] = [];
    for (const map of KEYED_MAPS) {
      const entries = resolvePointer(ctx.definition, pointer(...map.path));
      if (entries === null || typeof entries !== 'object' || Array.isArray(entries)) continue;
      for (const key of Object.keys(entries)) {
        const path = pointer(...map.path, key);
        checkPattern('map key', key, map.keyPattern, path, out);
        checkKeyLength(key, path, out);
      }
    }
    // InputColumn.Id (1..256) and CalculatedColumn.ColumnId (1..64) carry minLength/maxLength in the request schema, which
    // CFQ-SCHEMA-001's generated validator enforces; this rule adds only what the schema does not say: the id pattern on
    // both, and the uniqueness of column ids within the dataset.
    for (const { value, path } of findKey(ctx.definition, 'Id')) {
      if (/\/InputColumns\/\d+\/Id$/.test(path))
        checkPattern('InputColumn Id', value, ID, path, out);
    }
    const seen = new Map<string, string>();
    for (const { value, path } of findKey(ctx.definition, 'ColumnId')) {
      checkPattern('ColumnId', value, ID, path, out);
      if (typeof value !== 'string') continue;
      const first = seen.get(value);
      if (first) {
        out.push(
          f(
            path,
            `ColumnId '${quoted(value, path)}' is also used at ${first}; column ids are unique within a dataset`,
          ),
        );
      } else {
        seen.set(value, path);
      }
    }
    return out;
  },
};
