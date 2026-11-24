// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';
import { ApiNames } from '../../src/api-names';
import { loadDocuments, LoadResult, Overrides } from '../../src/load';
import { RegistrySchema } from '../../src/types';

export const FIXTURE_PATH = path.join(__dirname, 'fixture-schema.json');

/** The API-side tables the fixture tests use: the fixture has no ScheduleFrequency and no Topic. */
export const FIXTURE_API_NAMES: ApiNames = {
  memberOverrides: { Label: { Text: 'Txt' } },
  reshapes: { Widget: { nestUnder: 'Widget', members: ['Definition', 'Shape'] } },
};

export function fixtureSchema(): RegistrySchema {
  return JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8')) as RegistrySchema;
}

/** Loads the fixture as if it were the single resource of a generation run. */
export function loadFixture(
  mutate: (s: RegistrySchema) => RegistrySchema = (s) => s,
  variants: string[] = [],
  overrides: Overrides = { add: {}, patch: {} },
): LoadResult {
  const schema = mutate(fixtureSchema());
  return loadDocuments(
    [{ short: 'Widget', typeName: schema.typeName, schema }],
    overrides,
    variants,
  );
}
