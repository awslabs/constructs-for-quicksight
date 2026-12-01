// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { RegistrySchema, SchemaNode } from '../../src/types';

/**
 * The paths overrides.json `json` lists for resources whose schemas write a JSON document as `{}`: every member whose node is
 * exactly `{}`, at the root of a resource (`<Short>Resource.<Member>`), in a definition (`<Definition>.<Member>`) and in an inline
 * object (the path continues with the object's member), sorted and without a path twice. A node that carries a description or any
 * other keyword is not listed, so it is the unlisted untyped member the builder refuses. A test that needs another list writes it.
 */
export function listFreeForm(
  resources: readonly { readonly short: string; readonly schema: RegistrySchema }[],
): string[] {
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
      visit(name, definition.properties);
    }
  }
  return [...found].sort();
}
