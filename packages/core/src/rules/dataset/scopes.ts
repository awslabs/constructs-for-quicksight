// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/* eslint-disable @typescript-eslint/no-explicit-any -- a definition is parsed JSON of unknown shape, read defensively */
import { asArray, asRecord } from '../layout/grid';
import { pointer } from '../pointer';
import { ColumnSchema } from '../../types';
import { quoted, underCredentials } from '../quote';
import { RuleContext } from '../types';
import { walk } from '../walk';

export function declaredIdentifiers(definition: any): Map<string, string> {
  const out = new Map<string, string>();
  ((definition.DataSetIdentifierDeclarations ?? []) as any[]).forEach((d, i) => {
    if (typeof d?.Identifier === 'string') {
      out.set(d.Identifier, pointer('DataSetIdentifierDeclarations', i, 'Identifier'));
    }
  });
  return out;
}

/** {DataSetIdentifier: {Name: Expression}} for the dashboard's CalculatedFields; the service resolves a {reference} by Name only. */
export function calculatedFieldsByDataset(definition: any): Record<string, Record<string, string>> {
  // Neither level has a prototype: an identifier or a name such as `__proto__` or `toString` is an ordinary key here, and
  // assigning it cannot reach Object.prototype.
  // A malformed definition is skipped, never thrown on (CFQ-SCHEMA-001 reports the shape): CalculatedFields that is not a list and
  // an entry that is not an object contribute nothing, and an Expression that is not a string is recorded as '' so the field's
  // name still resolves a {reference} while no caller is handed a non-string to parse.
  const out: Record<string, Record<string, string>> = Object.create(null);
  for (const value of asArray(definition.CalculatedFields)) {
    const field = asRecord(value);
    if (!field) continue;
    const ds = typeof field.DataSetIdentifier === 'string' ? field.DataSetIdentifier : '';
    (out[ds] ??= Object.create(null))[typeof field.Name === 'string' ? field.Name : ''] =
      typeof field.Expression === 'string' ? field.Expression : '';
  }
  return out;
}

export interface ColumnRef {
  dataset: string;
  column: string;
  path: string;
  wellType?: string;
}

/** Every {DataSetIdentifier, ColumnName} pair under Sheets, with the enclosing *Field well key when there is one. */
export function columnRefs(definition: any): ColumnRef[] {
  const out: ColumnRef[] = [];
  walk(definition.Sheets ?? [], (value, path) => {
    const v = value as any;
    if (
      v &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      typeof v.ColumnName === 'string' &&
      typeof v.DataSetIdentifier === 'string'
    ) {
      const segments = path.split('/');
      const wellType = [...segments].reverse().find((s) => s.endsWith('Field'));
      out.push({
        dataset: v.DataSetIdentifier,
        column: v.ColumnName,
        path: pointer('Sheets') + path,
        wellType,
      });
    }
  });
  return out;
}

/**
 * Names a {reference} on `identifier` may resolve to, or undefined when its schema is unknown: no KEY in
 * `datasetSchemas` (a detached caller that supplied none, a `dataSetArn` binding or a refused binding, or a bound
 * DataSet whose columns cannot be read). Only a PRESENT key counts as known, and a present key holding `[]` means
 * "known, no columns", never "unknown". The callers emit nothing for an unknown schema; CFQ-DATASET-008 reports it
 * once. `fields` is the precomputed `calculatedFieldsByDataset(ctx.definition)`, for a caller that asks per reference.
 */
export function knownNames(
  ctx: RuleContext,
  identifier: string,
  fields: Record<string, Record<string, string>> = calculatedFieldsByDataset(ctx.definition),
): Set<string> | undefined {
  const schema = schemaOf(ctx, identifier);
  if (schema === undefined) return undefined;
  const names = new Set(schema.map((c) => c?.name));
  for (const name of Object.keys(fields[identifier] ?? {})) names.add(name);
  return names;
}

/**
 * The supplied schema of `identifier`, or undefined when none was supplied for it: no OWN key (so `constructor`, `toString` and
 * `__proto__` are never read off the prototype) or a value that is not a list.
 */
export function schemaOf(ctx: RuleContext, identifier: string): ColumnSchema[] | undefined {
  const schemas = ctx.datasetSchemas;
  if (!schemas || !Object.hasOwn(schemas, identifier)) return undefined;
  const schema: unknown = schemas[identifier];
  return Array.isArray(schema) ? schema : undefined;
}

/** A definition value as a message quotes it: cut, wrapped in single quotes, and `<redacted>` (unwrapped) under Credentials. */
export function quotedName(value: unknown, path: string): string {
  const text = quoted(value, path);
  return underCredentials(path) ? text : `'${text}'`;
}
