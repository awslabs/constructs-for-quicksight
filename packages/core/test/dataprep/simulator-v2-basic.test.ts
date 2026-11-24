// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QsType, RuleSeverity } from '../../src';
import { BinaryOp, BinaryOperator, Field, Lit, Raw } from '../../src/expr';
import { ColumnTagName, GeoSpatialDataRole } from '../../src/generated';
import { DataPrepVersion, IDataPrep } from '../../src/dataprep/contract';
import { SchemaState } from '../../src/dataprep/schema-state';
import { DataPrepSimulator } from '../../src/dataprep/simulator';
import { DataPrepV2 } from '../../src/dataprep/v2/dataprep-v2';

const input = {
  name: 'sales',
  columns: [
    { name: 'region_key', qsType: QsType.STRING },
    { name: 'units', qsType: QsType.INTEGER },
    { name: 'active', qsType: QsType.BOOLEAN },
    { name: 'city', qsType: QsType.STRING },
  ],
};
const sim = new DataPrepSimulator();

describe('DataPrepSimulator over v2 basics', () => {
  it('promotes BOOLEAN input columns to INTEGER at import', () => {
    const r = sim.run(input, DataPrepV2.builder().toDataPrep());
    expect(r.findings).toEqual([]);
    expect(r.schema).toEqual([
      { name: 'region_key', qsType: QsType.STRING },
      { name: 'units', qsType: QsType.INTEGER },
      { name: 'active', qsType: QsType.INTEGER },
      { name: 'city', qsType: QsType.STRING },
    ]);
  });
  it('project keeps only the projected columns, in schema order', () => {
    const r = sim.run(input, DataPrepV2.builder().project(['city', 'units']).toDataPrep());
    expect(r.schema.map((c) => c.name)).toEqual(['units', 'city']);
  });
  it('project of an unknown column is refused and names the step', () => {
    const r = sim.run(input, DataPrepV2.builder().project(['nope']).toDataPrep());
    expect(r.findings).toEqual([
      expect.objectContaining({
        ruleId: 'CFQ-DATAPREP-001',
        severity: RuleSeverity.ERROR,
        path: 'dataprep/project-0',
      }),
    ]);
    expect(r.refusedAt).toEqual({
      stepIndex: 0,
      stepId: 'project-0',
      kind: 'projectOperation',
      ruleId: 'CFQ-DATAPREP-001',
      message: r.findings[0].message,
    });
    expect(r.schema).toEqual([]);
  });
  it('every refusal carries stepId, the last segment of its finding path, so a consumer forms dataprep/<step id> from refusedAt alone', () => {
    const cases = [
      sim.run(input, DataPrepV2.builder().project(['nope']).toDataPrep()),
      sim.run(input, DataPrepV2.builder().project(['units']).rename('city', 'City').toDataPrep()),
      sim.run(
        {
          name: 't',
          columns: [
            { name: 'a', qsType: QsType.STRING },
            { name: 'a', qsType: QsType.STRING },
          ],
        },
        DataPrepV2.builder().toDataPrep(),
      ),
      sim.run(
        input,
        DataPrepV2.builder()
          .filter(new BinaryOp(BinaryOperator.GT, new Field('missing'), Lit.numValue(0)))
          .toDataPrep(),
      ),
    ];
    for (const r of cases) {
      expect(r.refusedAt).toBeDefined();
      expect(r.refusedAt!.stepId).not.toBe('');
      expect(r.findings[0].path).toBe(`dataprep/${r.refusedAt!.stepId}`);
    }
    expect(cases.map((r) => r.refusedAt!.stepId)).toEqual([
      'project-0',
      'rename-1',
      'chain',
      'filter-0',
    ]);
  });
  it('a later step cannot read a column a projection dropped', () => {
    const r = sim.run(
      input,
      DataPrepV2.builder().project(['units']).rename('city', 'City').toDataPrep(),
    );
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-001', path: 'dataprep/rename-1' });
  });
  it('rename moves the column and keeps its type', () => {
    const r = sim.run(input, DataPrepV2.builder().rename('units', 'Units').toDataPrep());
    expect(r.schema[1]).toEqual({ name: 'Units', qsType: QsType.INTEGER });
  });
  it('rename onto an existing name is refused', () => {
    const r = sim.run(input, DataPrepV2.builder().rename('units', 'city').toDataPrep());
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-003', path: 'dataprep/rename-0' });
  });
  it('filter keeps the schema and requires a boolean condition over known columns', () => {
    const ok = sim.run(
      input,
      DataPrepV2.builder()
        .filter(new BinaryOp(BinaryOperator.GT, new Field('units'), Lit.numValue(0)))
        .toDataPrep(),
    );
    expect(ok.findings).toEqual([]);
    expect(ok.schema).toHaveLength(4);
    const unknown = sim.run(
      input,
      DataPrepV2.builder()
        .filter(new BinaryOp(BinaryOperator.GT, new Field('missing'), Lit.numValue(0)))
        .toDataPrep(),
    );
    expect(unknown.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-006' });
    const notBool = sim.run(
      input,
      DataPrepV2.builder()
        .filter(new BinaryOp(BinaryOperator.ADD, new Field('units'), Lit.numValue(1)))
        .toDataPrep(),
    );
    expect(notBool.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-006' });
    expect(notBool.findings[0].message).toContain('Boolean');
  });
  it('NOT over a STRING or a number in a created column is refused', () => {
    const refused = sim.run(
      input,
      DataPrepV2.builder()
        .createColumns([{ name: 'flag', id: 'flag', expr: new Raw('NOT {city}') }])
        .toDataPrep(),
    );
    expect(refused.findings).toHaveLength(1);
    expect(refused.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-006' });
    expect(refused.findings[0].message).toContain('NOT on STRING');
    const control = sim.run(
      input,
      DataPrepV2.builder()
        .createColumns([{ name: 'flag', id: 'flag', expr: new Raw('NOT {units}') }])
        .toDataPrep(),
    );
    expect(control.findings).toHaveLength(1);
    expect(control.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-006' });
    expect(control.findings[0].message).toContain('NOT on INTEGER');
  });
  it('a filter written as Raw text is read through the tokenizer', () => {
    const r = sim.run(
      input,
      DataPrepV2.builder().filter(new Raw("{city} <> '{units}'")).toDataPrep(),
    );
    expect(r.findings).toEqual([]);
  });
  it('tag and untag leave the schema unchanged and require the column', () => {
    const ok = sim.run(
      input,
      DataPrepV2.builder()
        .tag('city', [{ columnGeographicRole: GeoSpatialDataRole.CITY }])
        .untag('city', [ColumnTagName.COLUMN_GEOGRAPHIC_ROLE])
        .toDataPrep(),
    );
    expect(ok.findings).toEqual([]);
    expect(ok.schema).toHaveLength(4);
    const bad = sim.run(
      input,
      DataPrepV2.builder()
        .tag('nope', [{ columnGeographicRole: GeoSpatialDataRole.CITY }])
        .toDataPrep(),
    );
    expect(bad.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-007', path: 'dataprep/tag-0' });
  });
  it('overrideParameter leaves the schema unchanged', () => {
    const r = sim.run(input, DataPrepV2.builder().overrideParameter('Region', ['EU']).toDataPrep());
    expect(r.findings).toEqual([]);
    expect(r.schema).toHaveLength(4);
  });
  it('a hand-written operation with two members set is refused as a variant violation', () => {
    const prep = DataPrepV2.builder()
      .rawOperation({
        renameColumnOperation: { columnName: 'a', newColumnName: 'b' },
        projectOperation: { projectedColumns: ['a'] },
      })
      .toDataPrep();
    expect(sim.run(input, prep).findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-008' });
    expect(
      sim.run(input, DataPrepV2.builder().rawOperation({}).toDataPrep()).findings[0],
    ).toMatchObject({
      ruleId: 'CFQ-DATAPREP-008',
    });
    expect(
      sim.run(input, DataPrepV2.builder().rawOperation({ projectOperation: {} }).toDataPrep())
        .findings[0],
    ).toMatchObject({ ruleId: 'CFQ-DATAPREP-005', path: 'dataprep/project-0' });
  });
  it('stops at the first refusal and returns an empty schema, never the partial state', () => {
    const r = sim.run(
      input,
      DataPrepV2.builder().rename('nope', 'x').rename('units', 'Units').toDataPrep(),
    );
    expect(r.findings).toHaveLength(1);
    expect(r.refusedAt).toMatchObject({ stepIndex: 0, stepId: 'rename-0' });
    expect(r.schema).toEqual([]);
  });
  it('a refusal at import carries stepIndex -1 and the pinned stepId chain (the input table is not a step of the chain)', () => {
    const r = sim.run(
      {
        name: 't',
        columns: [
          { name: 'a', qsType: QsType.STRING },
          { name: 'a', qsType: QsType.STRING },
        ],
      },
      DataPrepV2.builder().toDataPrep(),
    );
    expect(r.refusedAt).toMatchObject({
      stepIndex: -1,
      stepId: 'chain',
      kind: 'import',
      ruleId: 'CFQ-DATAPREP-003',
    });
    expect(r.findings[0].path).toBe('dataprep/chain');
  });
  it('the finding and the refusal carry the step message without the leading rule id; the thrown refusal alone spells it', () => {
    const r = sim.run(input, DataPrepV2.builder().rename('nope', 'x').toDataPrep());
    expect(r.findings[0].message).not.toMatch(/^CFQ-DATAPREP-/);
    expect(r.findings[0].message).toContain("'nope'");
    expect(r.refusedAt!.message).toBe(r.findings[0].message);
    expect(() =>
      SchemaState.fromColumns(input.columns, 'import').require(
        'nope',
        'rename-0',
        'CFQ-DATAPREP-001',
      ),
    ).toThrow(/^CFQ-DATAPREP-001 at rename-0: /);
  });
  it('a foreign IDataPrep implementation is refused, not cast and crashed', () => {
    const foreign: IDataPrep = {
      version: DataPrepVersion.V2,
      requiresSpice: false,
      toDataSetProperties: () => ({}),
    };
    const r = sim.run(input, foreign);
    expect(r.refusedAt).toMatchObject({
      stepIndex: -1,
      stepId: 'chain',
      kind: 'chain',
      ruleId: 'CFQ-DATAPREP-016',
    });
    expect(r.schema).toEqual([]);
  });
  it('every refusal site ENDS findings with the matching ERROR finding and nothing follows it: the v2 import, a v2 operation after an accepted one, and a foreign chain (016)', () => {
    const foreign: IDataPrep = {
      version: DataPrepVersion.V2,
      requiresSpice: false,
      toDataSetProperties: () => ({}),
    };
    const sites = [
      sim.run(
        {
          name: 't',
          columns: [
            { name: 'a', qsType: QsType.STRING },
            { name: 'a', qsType: QsType.STRING },
          ],
        },
        DataPrepV2.builder().toDataPrep(),
      ),
      sim.run(input, DataPrepV2.builder().rename('units', 'Units').project(['nope']).toDataPrep()),
      sim.run(input, foreign),
    ];
    for (const r of sites) {
      const at = r.refusedAt!;
      expect(r.findings[r.findings.length - 1]).toEqual({
        ruleId: at.ruleId,
        severity: RuleSeverity.ERROR,
        path: `dataprep/${at.stepId}`,
        message: at.message,
      });
    }
    expect(sites.map((r) => r.refusedAt!.ruleId)).toEqual([
      'CFQ-DATAPREP-003',
      'CFQ-DATAPREP-001',
      'CFQ-DATAPREP-016',
    ]);
    expect(sites.map((r) => r.refusedAt!.stepId)).toEqual(['chain', 'project-1', 'chain']);
  });
});
