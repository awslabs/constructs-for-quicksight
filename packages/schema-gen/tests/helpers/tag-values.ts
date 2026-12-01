// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as path from 'node:path';
import { LoadResult, loadSchemas } from '../../src/load';
import { SchemaNode } from '../../src/types';

const PKG = path.resolve(__dirname, '..', '..');

/** The directory of the committed schema files. */
export const SCHEMAS = path.join(PKG, 'schemas');

/** The committed schemas, overrides.json and variants.json, loaded as the generator loads them. */
export function loadCommitted(): LoadResult {
  return loadSchemas(SCHEMAS, path.join(PKG, 'overrides.json'), path.join(PKG, 'variants.json'));
}

/**
 * Tag.Value as the generator read it, for each resource that holds the Tag definition under that name: the merged member with the
 * keywords that resource states laid over it, which is the node the validator for that resource applies. The merged member holds
 * what the schemas agree on, and `constraintVariants` holds each resource's own value of a keyword they dispute. A resource whose
 * Tag the loader renamed or patched is read as it came out of the loader, and not as its schema file says, so these are the nodes
 * the generated validators are built from.
 */
export function tagValuesRead(loaded: LoadResult): ReadonlyMap<string, SchemaNode> {
  const merged = loaded.definitions.get('Tag')?.properties?.['Value'];
  const perResource = loaded.constraintVariants.get('Tag')?.['Value'] ?? {};
  const out = new Map<string, SchemaNode>();
  if (merged === undefined) return out;
  for (const short of loaded.sources.get('Tag') ?? []) {
    out.set(short, { ...merged, ...perResource[short] });
  }
  return out;
}
