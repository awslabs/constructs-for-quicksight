// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DataSource } from '../../src/constructs/data-source';
import { DefinitionResource } from '../../src/constructs/definition-resource';
import type { RuleDocRow } from '../../src/types';

// Every class that emits a finding of its own, outside the rule engine, lists the docs/rules.md row for it in a static
// `SYNTH_RULE_ROWS`. The rules table takes the rows of all of them as its extra rows, so a row on a class that is left out of this
// list never reaches docs/rules.md. The data source's findings moved to `DataSource` and the definition resources' stayed on
// `DefinitionResource`; both are read here, and a class added to the list belongs in this list too.
const EXTRA_ROW_SOURCES: ReadonlyArray<{ name: string; rows: RuleDocRow[] }> = [
  { name: 'DefinitionResource', rows: DefinitionResource.SYNTH_RULE_ROWS },
  { name: 'DataSource', rows: DataSource.SYNTH_RULE_ROWS },
];

const REPOSITORY_ROOT = join(__dirname, '..', '..', '..', '..');

describe('the docs/rules.md rows of the synthesizer findings', () => {
  const rows = EXTRA_ROW_SOURCES.flatMap((source) => source.rows);

  it('lists the four data source findings and the bound-DataSet refusal, each once', () => {
    const ids = rows.map((row) => row.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'CFQ-DATASOURCE-001',
        'CFQ-DATASOURCE-002',
        'CFQ-DATASOURCE-003',
        'CFQ-DATASOURCE-004',
        'CFQ-DATASET-009',
      ]),
    );
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('names for every row a severity, a summary and a test file that exists in the repository', () => {
    for (const row of rows) {
      expect(row.summary.length).toBeGreaterThan(0);
      expect(row.severity).toBeDefined();
      expect(existsSync(join(REPOSITORY_ROOT, row.testFile))).toBe(true);
    }
  });

  it('keeps the ids the data source emits and the ids its rows list the same set', () => {
    expect(DataSource.SYNTH_RULE_ROWS.map((row) => row.id).sort()).toEqual(
      [
        DataSource.FOLDER_LIMIT_RULE_ID,
        DataSource.TYPE_PROP_RULE_ID,
        DataSource.ALTERNATE_PARAMETERS_RULE_ID,
        DataSource.ALTERNATE_TWICE_RULE_ID,
      ].sort(),
    );
  });
});
