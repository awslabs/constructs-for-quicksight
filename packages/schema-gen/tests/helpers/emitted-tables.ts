// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import { ApiShapeTables, JsonDocumentTables } from '../../src/api-names';
import { loadGenerated } from './run-generated';

/** The four tables the way a request writer in core reads them: the exports of an emitted names.ts, loaded as code. */
export function tablesOfEmitted(names: string): ApiShapeTables {
  const { dir, mod } = loadGenerated({ 'names.ts': names }, 'names.ts');
  fs.rmSync(dir, { recursive: true, force: true });
  const exported = mod as unknown as Record<string, unknown>;
  return {
    overridesCfn: exported['API_MEMBER_OVERRIDES_CFN'] as ApiShapeTables['overridesCfn'],
    reshapes: exported['API_RESHAPES'] as ApiShapeTables['reshapes'],
    walk: exported['API_SHAPE_WALK'] as ApiShapeTables['walk'],
    roots: exported['API_RESOURCE_ROOTS'] as ApiShapeTables['roots'],
  };
}

/** The two JSON-document tables the way a request writer in core reads them: the exports of an emitted names.ts, loaded as code. */
export function documentTablesOfEmitted(names: string): JsonDocumentTables {
  const { dir, mod } = loadGenerated({ 'names.ts': names }, 'names.ts');
  fs.rmSync(dir, { recursive: true, force: true });
  const exported = mod as unknown as Record<string, unknown>;
  return {
    members: exported['JSON_DOCUMENT_MEMBERS'] as JsonDocumentTables['members'],
    walk: exported['JSON_DOCUMENT_WALK'] as JsonDocumentTables['walk'],
  };
}
