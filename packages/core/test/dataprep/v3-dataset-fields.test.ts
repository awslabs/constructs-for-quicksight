// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'fs';
import * as path from 'path';
import { RuleSeverity } from '../../src';
import { DataPrepChecks } from '../../src/dataprep/v3/rules/dataset-fields';

describe('DataPrepChecks.dataSetFieldsForV3', () => {
  it('lists the fields the service refused beside a DataPrepConfiguration (MEAS-4), UseAs included, and not DataSetUsageConfiguration or FieldFolders', () => {
    expect(DataPrepChecks.V3_INCOMPATIBLE_DATASET_FIELDS).toEqual([
      'LogicalTableMap',
      'DatasetParameters',
      'ColumnGroups',
      'PerformanceConfiguration',
      'RowLevelPermissionDataSet',
      'RowLevelPermissionTagConfiguration',
      'UseAs',
    ]);
  });

  it('freezes the list: the single source cannot be emptied by a consumer to turn CFQ-DATAPREP-023 off', () => {
    expect(Object.isFrozen(DataPrepChecks.V3_INCOMPATIBLE_DATASET_FIELDS)).toBe(true);
    expect(() => {
      DataPrepChecks.V3_INCOMPATIBLE_DATASET_FIELDS.length = 0;
    }).toThrow(TypeError);
    expect(DataPrepChecks.V3_INCOMPATIBLE_DATASET_FIELDS).toHaveLength(7);
  });

  it('flags each present field once with CFQ-DATAPREP-023 (never 020, the parent-InputColumn rule) and the record id', () => {
    const findings = DataPrepChecks.dataSetFieldsForV3(
      { DataPrepConfiguration: {}, LogicalTableMap: {}, ColumnGroups: [] },
      'dataset',
    );
    expect(findings.map((f) => f.path)).toEqual([
      'dataset/LogicalTableMap',
      'dataset/ColumnGroups',
    ]);
    expect(findings.map((f) => f.ruleId)).toEqual(['CFQ-DATAPREP-023', 'CFQ-DATAPREP-023']);
    expect(findings[0]).toMatchObject({ severity: RuleSeverity.ERROR });
    expect(findings[0].message).toContain('MEAS-4');
  });

  it('returns one CFQ-DATAPREP-023 error per listed member present, at <path>/<member>, in list order', () => {
    const findings = DataPrepChecks.dataSetFieldsForV3(
      { UseAs: 'X', Name: 'n', LogicalTableMap: {}, PerformanceConfiguration: { a: 1 } },
      'DataSet/Orders',
    );
    expect(findings).toEqual([
      {
        ruleId: 'CFQ-DATAPREP-023',
        severity: RuleSeverity.ERROR,
        path: 'DataSet/Orders/LogicalTableMap',
        message:
          'LogicalTableMap cannot accompany a DataPrepConfiguration (legacy data preparation field; measured (MEAS-4))',
      },
      {
        ruleId: 'CFQ-DATAPREP-023',
        severity: RuleSeverity.ERROR,
        path: 'DataSet/Orders/PerformanceConfiguration',
        message:
          'PerformanceConfiguration cannot accompany a DataPrepConfiguration (legacy data preparation field; measured (MEAS-4))',
      },
      {
        ruleId: 'CFQ-DATAPREP-023',
        severity: RuleSeverity.ERROR,
        path: 'DataSet/Orders/UseAs',
        message:
          'UseAs cannot accompany a DataPrepConfiguration (legacy data preparation field; measured (MEAS-4))',
      },
    ]);
  });

  it('must-not-flag: a definition with none of them, and an undefined member counts as absent', () => {
    expect(
      DataPrepChecks.dataSetFieldsForV3(
        { DataPrepConfiguration: {}, SemanticModelConfiguration: {}, PhysicalTableMap: {} },
        'dataset',
      ),
    ).toEqual([]);
    expect(DataPrepChecks.dataSetFieldsForV3({ Name: 'n', ImportMode: 'SPICE' }, 'p')).toEqual([]);
    expect(DataPrepChecks.dataSetFieldsForV3({ UseAs: undefined }, 'p')).toEqual([]);
    expect(DataPrepChecks.dataSetFieldsForV3({}, 'p')).toEqual([]);
  });
});

// The entries docs/rules.md shows for the simulator's rules, which are not IRules: the rules table
// script passes them as RulesDoc.render's extra rows and writes each testFile as the link
// [<testFile>](../<testFile>), the path as given inside it, so this file is where their shape and
// their coverage are pinned. The scan reads every source under src/dataprep/, the rows file
// included (it spells each id once and 023 nowhere else), so the equality below measures "every id
// a source throws or emits has an entry"; an entry for an id no other source uses is not caught by
// it (a named limit).
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const DATAPREP_SRC = path.resolve(__dirname, '..', '..', 'src', 'dataprep');

function ruleIdsInSources(dir: string): Set<string> {
  const ids = new Set<string>();
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      for (const id of ruleIdsInSources(full)) {
        ids.add(id);
      }
      continue;
    }
    if (!entry.name.endsWith('.ts')) {
      continue;
    }
    for (const m of fs.readFileSync(full, 'utf8').matchAll(/CFQ-DATAPREP-\d{3}/g)) {
      ids.add(m[0]);
    }
  }
  return ids;
}

describe('DataPrepChecks.DATAPREP_RULE_ROWS', () => {
  const rows = DataPrepChecks.DATAPREP_RULE_ROWS;

  it('has one entry per id, each ERROR, each with a summary and an existing test file', () => {
    const ids = rows.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    const missing: string[] = [];
    for (const row of rows) {
      expect(row.id).toMatch(/^CFQ-DATAPREP-\d{3}$/);
      expect(row.severity).toBe(RuleSeverity.ERROR);
      expect(row.summary.length).toBeGreaterThan(0);
      if (!fs.existsSync(path.join(REPO_ROOT, row.testFile))) {
        missing.push(`${row.id}: ${row.testFile}`);
      }
    }
    // A missing file is listed by row and path, so a mistyped testFile reads as itself.
    expect(missing).toEqual([]);
  });

  it('lists a missing test file by row and path (planted control for the check above)', () => {
    const planted = 'packages/core/test/dataprep/no-such-file.test.ts';
    const missing = [{ id: 'CFQ-DATAPREP-999', testFile: planted }]
      .filter((r) => !fs.existsSync(path.join(REPO_ROOT, r.testFile)))
      .map((r) => `${r.id}: ${r.testFile}`);
    expect(missing).toEqual([`CFQ-DATAPREP-999: ${planted}`]);
  });

  it('carries the five pinned ids (005, 006, 015, 016, 023)', () => {
    expect(rows.map((r) => r.id)).toEqual(
      expect.arrayContaining([
        'CFQ-DATAPREP-005',
        'CFQ-DATAPREP-006',
        'CFQ-DATAPREP-015',
        'CFQ-DATAPREP-016',
        'CFQ-DATAPREP-023',
      ]),
    );
  });

  it('leaves the row objects plain and freezes only the outer array', () => {
    expect(Object.isFrozen(rows)).toBe(true);
    expect(Object.isFrozen(rows[0])).toBe(false);
  });

  it('must-flag: every rule id the dataprep sources throw or emit has an entry (a new StepRefusal id with no entry is red here)', () => {
    expect([...ruleIdsInSources(DATAPREP_SRC)].sort()).toEqual(rows.map((r) => r.id).sort());
  });

  it('the source scan sees an id (the planted positive for the must-flag test)', () => {
    expect(ruleIdsInSources(DATAPREP_SRC).has('CFQ-DATAPREP-001')).toBe(true);
  });
});
