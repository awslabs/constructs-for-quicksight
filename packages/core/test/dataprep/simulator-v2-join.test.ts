// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QsType, RuleSeverity } from '../../src';
import { Lit } from '../../src/expr';
import { DataPrepSimulator } from '../../src/dataprep/simulator';
import { DataPrepV2 } from '../../src/dataprep/v2/dataprep-v2';
import { JoinType } from '../../src/dataprep/v2/join';

const sales = {
  name: 'sales',
  columns: [
    { name: 'region_key', qsType: QsType.STRING },
    { name: 'region', qsType: QsType.STRING },
    { name: 'units', qsType: QsType.INTEGER },
  ],
};
const lookup = {
  name: 'lookup',
  columns: [
    { name: 'lookup_key', qsType: QsType.STRING },
    { name: 'units', qsType: QsType.INTEGER },
    { name: 'region', qsType: QsType.STRING },
  ],
};
const sim = new DataPrepSimulator();
const side = (prep?: DataPrepV2) => ({ physicalTableId: 'lookup', table: lookup, prep });

describe('v2 join in the simulator', () => {
  it('adds the right columns after the left ones, renaming collisions as the lowering does', () => {
    const r = sim.run(
      sales,
      DataPrepV2.builder()
        .join(side(), JoinType.LEFT, [{ left: 'region_key', right: 'lookup_key' }])
        .toDataPrep(),
    );
    expect(r.findings).toEqual([]);
    expect(r.schema.map((c) => c.name)).toEqual([
      'region_key',
      'region',
      'units',
      'lookup_key',
      'units__join_0',
      'region__join_0',
    ]);
  });

  it('applies the right side own transforms before collision renames', () => {
    const right = DataPrepV2.builder().rename('region', 'Lookup Region').toDataPrep();
    const r = sim.run(
      sales,
      DataPrepV2.builder()
        .join(side(right), JoinType.LEFT, [{ left: 'region_key', right: 'lookup_key' }])
        .toDataPrep(),
    );
    expect(r.schema.map((c) => c.name)).toEqual([
      'region_key',
      'region',
      'units',
      'lookup_key',
      'units__join_0',
      'Lookup Region',
    ]);
  });

  it('the simulator and the lowering agree on the renames', () => {
    const prep = DataPrepV2.builder()
      .join(side(), JoinType.LEFT, [{ left: 'units', right: 'units' }])
      .toDataPrep();
    const map = prep.toLogicalTableMap(
      'sales',
      sales.columns.map((c) => c.name),
    );
    expect(map.j0.source.joinInstruction?.onClause).toBe('{units} = {units__join_0}');
    expect(sim.run(sales, prep).schema.map((c) => c.name)).toContain('units__join_0');
  });

  it('refuses an unknown left or right key', () => {
    expect(
      sim.run(
        sales,
        DataPrepV2.builder()
          .join(side(), JoinType.LEFT, [{ left: 'nope', right: 'lookup_key' }])
          .toDataPrep(),
      ).findings[0],
    ).toMatchObject({ ruleId: 'CFQ-DATAPREP-001', path: 'dataprep/join-0' });
    expect(
      sim.run(
        sales,
        DataPrepV2.builder()
          .join(side(), JoinType.LEFT, [{ left: 'region_key', right: 'nope' }])
          .toDataPrep(),
      ).findings[0],
    ).toMatchObject({ ruleId: 'CFQ-DATAPREP-001' });
  });

  it('accepts a STRING left key against an INTEGER right key, the one pair of two types MEAS-5 measured', () => {
    const r = sim.run(
      sales,
      DataPrepV2.builder()
        .join(side(), JoinType.LEFT, [{ left: 'region_key', right: 'units' }])
        .toDataPrep(),
    );
    expect(r.findings).toEqual([]);
  });

  it('refuses an INTEGER left key against a STRING right key: that pair is NOT MEASURED', () => {
    const r = sim.run(
      sales,
      DataPrepV2.builder()
        .join(side(), JoinType.LEFT, [{ left: 'units', right: 'lookup_key' }])
        .toDataPrep(),
    );
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-013', path: 'dataprep/join-0' });
    expect(r.findings[0].message).toContain('MEAS-5');
  });

  it('main steps run after the joins and see the joined columns', () => {
    const r = sim.run(
      sales,
      DataPrepV2.builder()
        .join(side(), JoinType.LEFT, [{ left: 'region_key', right: 'lookup_key' }])
        .rename('units__join_0', 'Lookup Units')
        .toDataPrep(),
    );
    expect(r.findings).toEqual([]);
    expect(r.schema.map((c) => c.name)).toContain('Lookup Units');
  });

  it('a refusal inside the right side own transforms names the join and the inner step', () => {
    const right = DataPrepV2.builder().rename('nope', 'x').toDataPrep();
    const r = sim.run(
      sales,
      DataPrepV2.builder()
        .join(side(right), JoinType.LEFT, [{ left: 'region_key', right: 'lookup_key' }])
        .toDataPrep(),
    );
    expect(r.findings[0].path).toBe('dataprep/join-0/rename-0');
  });

  it('a second join sees the first join columns on the left', () => {
    const prep = DataPrepV2.builder()
      .join(side(), JoinType.LEFT, [{ left: 'region_key', right: 'lookup_key' }])
      .join({ physicalTableId: 'lookup2', table: lookup }, JoinType.LEFT, [
        { left: 'lookup_key', right: 'lookup_key' },
      ])
      .toDataPrep();
    const r = sim.run(sales, prep);
    expect(r.findings).toEqual([]);
    expect(r.schema.map((c) => c.name)).toContain('lookup_key__join_1');
  });

  it('the join site ends findings with the matching ERROR finding, for a key refusal and for one inside the right side own transforms, whose stepId is the inner step', () => {
    const right = DataPrepV2.builder().rename('nope', 'x').toDataPrep();
    const sites = [
      sim.run(
        sales,
        DataPrepV2.builder()
          .join(side(), JoinType.LEFT, [{ left: 'nope', right: 'lookup_key' }])
          .toDataPrep(),
      ),
      sim.run(
        sales,
        DataPrepV2.builder()
          .join(side(right), JoinType.LEFT, [{ left: 'region_key', right: 'lookup_key' }])
          .toDataPrep(),
      ),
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
    expect(sites[0].refusedAt).toMatchObject({ stepIndex: 0, kind: 'join', stepId: 'join-0' });
    expect(sites[1].refusedAt).toMatchObject({
      stepIndex: 0,
      kind: 'join',
      stepId: 'join-0/rename-0',
    });
  });

  it('a calculated ColumnId two right sides bring from different steps is refused at the second join; the tracking is chain-wide', () => {
    const flagged = DataPrepV2.builder()
      .createColumns([{ name: 'Flag', expr: Lit.numValue(1) }])
      .toDataPrep();
    const r = sim.run(
      sales,
      DataPrepV2.builder()
        .join(side(flagged), JoinType.LEFT, [{ left: 'region_key', right: 'lookup_key' }])
        .join({ physicalTableId: 'lookup2', table: lookup, prep: flagged }, JoinType.LEFT, [
          { left: 'region_key', right: 'lookup_key' },
        ])
        .toDataPrep(),
    );
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-015', path: 'dataprep/join-1' });
    expect(r.refusedAt).toMatchObject({ stepIndex: 1, kind: 'join', stepId: 'join-1' });
    expect(r.findings[0].message).toContain("'Flag'");
  });

  it('a right column named after an Object property is read as a column, not as an inherited rename', () => {
    const named = (n: string) => ({
      name: 'lookup',
      columns: [
        { name: 'lookup_key', qsType: QsType.STRING },
        { name: n, qsType: QsType.STRING },
      ],
    });
    const onlyRight = sim.run(
      sales,
      DataPrepV2.builder()
        .join({ physicalTableId: 'lookup', table: named('constructor') }, JoinType.LEFT, [
          { left: 'region_key', right: 'constructor' },
        ])
        .toDataPrep(),
    );
    expect(onlyRight.findings).toEqual([]);
    expect(onlyRight.schema.filter((c) => c.name === 'constructor')).toHaveLength(1);
    for (const n of ['constructor', '__proto__', 'toString']) {
      const both = sim.run(
        { ...sales, columns: [...sales.columns, { name: n, qsType: QsType.STRING }] },
        DataPrepV2.builder()
          .join({ physicalTableId: 'lookup', table: named(n) }, JoinType.LEFT, [
            { left: n, right: n },
          ])
          .toDataPrep(),
      );
      expect(both.findings).toEqual([]);
      expect(both.schema.map((c) => c.name)).toEqual([
        'region_key',
        'region',
        'units',
        n,
        'lookup_key',
        `${n}__join_0`,
      ]);
    }
  });

  it('refuses a collision rename whose target name is already on either side, at the join step', () => {
    const taken = {
      name: 'sales',
      columns: [...sales.columns, { name: 'units__join_0', qsType: QsType.INTEGER }],
    };
    const r = sim.run(
      taken,
      DataPrepV2.builder()
        .join(side(), JoinType.LEFT, [{ left: 'region_key', right: 'lookup_key' }])
        .toDataPrep(),
    );
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-005', path: 'dataprep/join-0' });
    expect(r.findings[0].message).toContain("'units__join_0'");
    expect(r.refusedAt).toMatchObject({ stepIndex: 0, kind: 'join', stepId: 'join-0' });
  });

  it('a join on a STRING and an INTEGER column is accepted without a cast (MEAS-5), and passes once one side is cast', () => {
    const mixed = DataPrepV2.builder()
      .join(side(), JoinType.LEFT, [{ left: 'region_key', right: 'units' }])
      .toDataPrep();
    expect(sim.run(sales, mixed).findings).toEqual([]);
    const cast = sim.run(
      sales,
      DataPrepV2.builder()
        .join(side(DataPrepV2.builder().cast('units', QsType.STRING).toDataPrep()), JoinType.LEFT, [
          { left: 'region_key', right: 'units' },
        ])
        .toDataPrep(),
    );
    expect(cast.findings).toEqual([]);
  });
});
