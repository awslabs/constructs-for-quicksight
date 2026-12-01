// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { loadDocuments, LoadedResource } from '../../src/load';
import { SchemaNode } from '../../src/types';

/**
 * The paths overrides.json `json` lists for resources whose schemas write a JSON document as `{}`: every member whose node is
 * exactly `{}`, at the root of a resource (`<Short>Resource.<Member>`), in a definition (`<Definition>.<Member>`) and in an inline
 * object (the path continues with the object's member), sorted and without a path twice. A path starts with the name the builder
 * prints for its owner, which is the generated name: a definition named like a root struct is generated as `<Short>ResourceItem`,
 * so its members are listed under that name and not under the schema's. The loader says which definitions it renames of its own
 * accord, and it takes the list as an input, so the documents are loaded once with an empty list to read the names. A node that
 * carries a description or any other keyword is not listed, so it is the unlisted untyped member the builder refuses. A test that
 * writes overrides.json `rename.definitions` does not get its renames here, and writes its list itself, as does one that needs
 * another list. `variants` are the entries of variants.json the run loads with, so that the first load is the same load.
 */
export function listFreeForm(
  resources: readonly LoadedResource[],
  variants: readonly string[] = [],
): string[] {
  const { renamed } = loadDocuments(resources, { add: {}, patch: {}, json: [] }, variants);
  const found = new Set<string>();
  const visit = (owner: string, properties: Record<string, SchemaNode> | undefined): void => {
    for (const [member, node] of Object.entries(properties ?? {})) {
      const path = `${owner}.${member}`;
      if (Object.keys(node).length === 0) found.add(path);
      else if (node.type === 'object') visit(path, node.properties);
    }
  };
  for (const r of resources) {
    visit(`${r.short}Resource`, r.schema.properties);
    for (const [name, definition] of Object.entries(r.schema.definitions)) {
      visit(renamed.get(name) ?? name, definition.properties);
    }
  }
  return [...found].sort();
}
