// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ResourceType } from '@cfq/core';
import type { ColumnSchema } from '@cfq/core';
import type { LoadedAssembly, LoadedResource } from './readAssembly';

const DECLARING = new Set<ResourceType>([ResourceType.DASHBOARD, ResourceType.ANALYSIS]);

/**
 * The per-resource `RunDefinitionOptions.datasetSchemas` for `cfq validate --assembly`. It holds one key per
 * identifier of the entry's own `datasets` map, never a union over the assembly: an identifier another entry
 * declares is not known to this one. That is the key set `QuickSightApp` gives the rule context at synth.
 *
 * Each value is the `outputColumns` of the bound DataSet entry in the manifest, the DataPrep output schema synth
 * judged. The physical `InputColumns` in `cli-input.json` are never read, because a v2 rename would make them
 * differ from what synth saw. A binding whose schema is unknown is left out of the map instead of being written
 * as `[]`, so the column rules read the absence as unknown and emit nothing for it. That covers a `dataSetArn`
 * binding (an external dataset's columns) and a bound DataSet entry that carries no `outputColumns` (a raw
 * physical table whose columns synth could not read). An entry whose `outputColumns` is an empty array is a
 * known empty schema and stays. Identifiers go to `RunDefinitionOptions.knownDatasetIdentifiers` through
 * `knownDatasetIdentifiersOf`, schema or not, so CFQ-DATASET-004 does not flag an identifier whose schema is
 * merely unknown.
 *
 * A DataSet entry gets one key per source table id of its own `datasets` map (the map a bound parent leaves in a
 * chain), each value the bound parent entry's `outputColumns`. A DataSet entry with no map, an older Dashboard or
 * Analysis manifest with no map, and every other resource type get an empty map.
 */
export function datasetSchemasOf(
  asm: LoadedAssembly,
  res: LoadedResource,
): { [identifier: string]: ColumnSchema[] } {
  const out: { [identifier: string]: ColumnSchema[] } = {};
  const datasets = res.entry.datasets;
  if (
    datasets === undefined ||
    (!DECLARING.has(res.entry.resourceType) && res.entry.resourceType !== ResourceType.DATA_SET)
  ) {
    return out;
  }
  const byResourceId = new Map<string, ColumnSchema[]>();
  for (const r of asm.resources) {
    if (r.entry.resourceType === ResourceType.DATA_SET && r.entry.outputColumns !== undefined) {
      byResourceId.set(r.entry.resourceId, r.entry.outputColumns);
    }
  }
  for (const [identifier, binding] of Object.entries(datasets)) {
    const schema =
      binding.resourceId !== undefined ? byResourceId.get(binding.resourceId) : undefined;
    if (schema !== undefined) {
      // own data property, so an identifier such as `__proto__` is a key and not the prototype
      Object.defineProperty(out, identifier, {
        value: schema,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return out;
}

/**
 * True for a Dashboard or Analysis entry whose manifest carries no `datasets` map: a manifest an older synth
 * wrote, or one edited by hand. For such an entry `knownDatasetIdentifiersOf` falls back to the definition's own
 * declarations, so the dataset-binding check is weaker than for an entry with a map, and `cfq validate` says so.
 */
export function lacksDatasetBindings(res: LoadedResource): boolean {
  return DECLARING.has(res.entry.resourceType) && res.entry.datasets === undefined;
}

/**
 * The identifiers the entry binds, for `RunDefinitionOptions.knownDatasetIdentifiers`: the keys of its own
 * `datasets` map, whether or not a schema is known for each, so CFQ-DATASET-004 judges a placeholder by what the
 * resource binds. An older Dashboard or Analysis manifest without a map gives the identifiers of the
 * definition's `DataSetIdentifierDeclarations`. Limit of that fallback: the placeholders in the definition sit on
 * those same declarations, so a declared identifier that nothing binds is always known and CFQ-DATASET-004 fires
 * only for a placeholder that names a different identifier from its own declaration. A DataSet entry with no map,
 * and every other type, gives the empty set, so an unbound placeholder in a DataSet body is flagged instead of
 * skipped.
 */
export function knownDatasetIdentifiersOf(_asm: LoadedAssembly, res: LoadedResource): string[] {
  if (!DECLARING.has(res.entry.resourceType) && res.entry.resourceType !== ResourceType.DATA_SET) {
    return [];
  }
  const datasets = res.entry.datasets;
  if (datasets !== undefined) return Object.keys(datasets);
  if (res.entry.resourceType === ResourceType.DATA_SET) return [];
  const declarations = (res.cliInput['Definition'] as Record<string, unknown> | undefined)?.[
    'DataSetIdentifierDeclarations'
  ];
  return Array.isArray(declarations)
    ? declarations
        .filter((d) => typeof d?.Identifier === 'string')
        .map((d) => d.Identifier as string)
    : [];
}
