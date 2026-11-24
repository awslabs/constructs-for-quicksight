// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { DataPrepSimulator, DataPrepV2, JoinType, QsType } from '../../src';
import { Raw } from '../../src/expr';

const sales = {
  name: 'Sales',
  columns: [
    { name: 'Brand', qsType: QsType.STRING },
    { name: 'Units', qsType: QsType.INTEGER },
  ],
};
const sim = new DataPrepSimulator();
const calc = (expression: string) =>
  sim.run(
    sales,
    DataPrepV2.builder()
      .createColumns([{ name: 'label', expr: new Raw(expression) }])
      .toDataPrep(),
  );

// One representative call per family of the QuickSight "functions by category" page; every operand
// is a declared reference, so each row isolates its own family's name.
const AGGREGATE_FAMILY_CASES: [string, string][] = [
  ['median({Units})', 'median'],
  ['avgIf({Units}, {Units} > 0)', 'avgIf'],
  ['distinct_count({Brand})', 'distinct_count'],
  ['percentileCont({Units}, 50)', 'percentileCont'],
  ['stdevp({Units})', 'stdevp'],
  ['periodToDateSum({Units}, {Brand}, WEEK)', 'periodToDateSum'],
  ['lag({Units}, [{Brand} ASC], 1)', 'lag'],
  ['distinctCountOver({Brand}, [{Units}], PRE_AGG)', 'distinctCountOver'],
  ['rank([{Units} DESC])', 'rank'],
  ['runningSum({Units}, [{Brand} ASC])', 'runningSum'],
  ['windowMax({Units}, [{Brand} ASC], 5)', 'windowMax'],
  ['periodToDateMaxOverTime({Units}, {Brand}, WEEK)', 'periodToDateMaxOverTime'],
  ['max(ifelse({Units} > 0, {Units}, 0))', 'max'],
  ["concat('x', toString(min(abs({Units}))))", 'min'],
];

describe('every documented aggregate family is refused in a dataset column', () => {
  it.each(AGGREGATE_FAMILY_CASES)('%s names %s', (expression, named) => {
    const r = calc(expression);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-009' });
    expect(r.findings[0].message).toContain(`'${named}'`);
  });
  it('control: the family names inside a literal are not aggregates', () => {
    expect(
      calc(
        "ifelse(isNull({Brand}), 'median(x) distinct_count(y) runningSum(z) max(a) min(b)', {Brand})",
      ).findings,
    ).toEqual([]);
  });
});

describe('a planted missing column is reported, not a crash', () => {
  it('names the column', () => {
    const r = calc('{Missing Column} * 2');
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0].message).toContain("'Missing Column'");
  });
});

describe('a retyped join key in the LogicalTableMap form (MEAS-5)', () => {
  const lookup = {
    name: 'Lookup',
    columns: [
      { name: 'lookup_key', qsType: QsType.STRING },
      { name: 'LookupUnits', qsType: QsType.INTEGER },
    ],
  };
  it('left key STRING against right key INTEGER is accepted', () => {
    const r = sim.run(
      sales,
      DataPrepV2.builder()
        .join({ physicalTableId: 'lookup', table: lookup }, JoinType.LEFT, [
          { left: 'Brand', right: 'LookupUnits' },
        ])
        .toDataPrep(),
    );
    expect(r.findings).toEqual([]);
  });
  it('left key INTEGER against right key STRING is NOT MEASURED and refused', () => {
    const r = sim.run(
      sales,
      DataPrepV2.builder()
        .join({ physicalTableId: 'lookup', table: lookup }, JoinType.LEFT, [
          { left: 'Units', right: 'lookup_key' },
        ])
        .toDataPrep(),
    );
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-013' });
  });
  it('control: matching key types pass', () => {
    const r = sim.run(
      sales,
      DataPrepV2.builder()
        .join({ physicalTableId: 'lookup', table: lookup }, JoinType.LEFT, [
          { left: 'Brand', right: 'lookup_key' },
        ])
        .toDataPrep(),
    );
    expect(r.findings).toEqual([]);
  });
});

describe('a raw column two joins bring belongs to the first join', () => {
  const fact = {
    name: 'Fact',
    columns: [
      { name: 'fact_country', qsType: QsType.STRING },
      { name: 'amount', qsType: QsType.DECIMAL },
    ],
  };
  const mapping = {
    name: 'Mapping',
    columns: [
      { name: 'country', qsType: QsType.STRING },
      { name: 'region_code', qsType: QsType.STRING },
    ],
  };
  const regions = {
    name: 'Regions',
    columns: [
      { name: 'region_code', qsType: QsType.STRING },
      { name: 'region_color', qsType: QsType.STRING },
    ],
  };
  const targets = {
    name: 'Targets',
    columns: [
      { name: 'region_code', qsType: QsType.STRING },
      { name: 'target', qsType: QsType.DECIMAL },
    ],
  };
  const chain = (withRegions: boolean) => {
    const b = DataPrepV2.builder().join(
      { physicalTableId: 'mapping', table: mapping },
      JoinType.LEFT,
      [{ left: 'fact_country', right: 'country' }],
    );
    if (withRegions) {
      b.join({ physicalTableId: 'regions', table: regions }, JoinType.LEFT, [
        { left: 'region_code', right: 'region_code' },
      ]);
    }
    return b
      .join({ physicalTableId: 'targets', table: targets }, JoinType.LEFT, [
        { left: 'region_code', right: 'region_code' },
      ])
      .toDataPrep();
  };
  const onClauses = (prep: DataPrepV2) =>
    Object.values(
      prep.toLogicalTableMap(
        'fact',
        fact.columns.map((c) => c.name),
      ),
    )
      .map((lt) => lt.source.joinInstruction?.onClause)
      .filter((x): x is string => x !== undefined);

  it('the third join keys on the first join region_code, the later copies are suffixed', () => {
    expect(onClauses(chain(true))).toEqual([
      '{fact_country} = {country}',
      '{region_code} = {region_code__join_1}',
      '{region_code} = {region_code__join_2}',
    ]);
  });
  it('control: without the second join the third copy is the one that collides', () => {
    expect(onClauses(chain(false))).toEqual([
      '{fact_country} = {country}',
      '{region_code} = {region_code__join_1}',
    ]);
  });
  it('the simulator ends with the same three region_code columns', () => {
    const r = sim.run(fact, chain(true));
    expect(r.findings).toEqual([]);
    expect(r.schema.map((c) => c.name).filter((n) => n.startsWith('region_code'))).toEqual([
      'region_code',
      'region_code__join_1',
      'region_code__join_2',
    ]);
  });
});
