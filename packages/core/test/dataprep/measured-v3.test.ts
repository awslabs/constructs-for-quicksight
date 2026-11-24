// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QsType } from '../../src';
import { DataPrepSimulator } from '../../src/dataprep/simulator';
import { JoinType } from '../../src/dataprep/v2/join';
import { DataPrepV3 } from '../../src/dataprep/v3/dataprep-v3';
import { AggregateResultTypes } from '../../src/dataprep/v3/rules/aggregate';
import { DataPrepChecks } from '../../src/dataprep/v3/rules/dataset-fields';
import { Field, Fn } from '../../src/expr';
import {
  ColumnDataSubType,
  ColumnDataType,
  DataPrepSimpleAggregationFunctionType,
} from '../../src/generated';

// The rules of the DataPrepConfiguration form as the service answered them on 2026-11-03.
// Each title starts with the record (docs/measurements/MEAS-<n>.md) that backs it.

const input = {
  name: 't',
  columns: [
    { name: 's', qsType: QsType.STRING },
    { name: 'i', qsType: QsType.INTEGER },
    { name: 'd', qsType: QsType.DECIMAL },
    { name: 't', qsType: QsType.DATETIME },
  ],
};
const sim = new DataPrepSimulator();
const base = () =>
  DataPrepV3.builder()
    .physicalTable('main', 'main')
    .importStep({ id: 'step-1-import', sourceTableId: 'main' });
const two = () =>
  DataPrepV3.builder()
    .physicalTable('main', 'main')
    .physicalTable('lookup', 'lookup')
    .importStep({ id: 'm', sourceTableId: 'main' })
    .importStep({ id: 'l', sourceTableId: 'lookup' });

describe('MEAS-4: the members a DataPrepConfiguration refuses', () => {
  it('lists the seven the service refuses by name and leaves out DataSetUsageConfiguration and FieldFolders', () => {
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

  it('flags each of the seven and passes the two the service accepts', () => {
    for (const member of DataPrepChecks.V3_INCOMPATIBLE_DATASET_FIELDS) {
      const findings = DataPrepChecks.dataSetFieldsForV3({ [member]: {} }, 'dataset');
      expect([member, findings.map((f) => f.ruleId)]).toEqual([member, ['CFQ-DATAPREP-023']]);
    }
    expect(
      DataPrepChecks.dataSetFieldsForV3(
        { DataSetUsageConfiguration: {}, FieldFolders: { f: { columns: ['a'] } } },
        'dataset',
      ),
    ).toEqual([]);
  });
});

describe('MEAS-5: a v3 join refuses keys of two types', () => {
  const lookup = {
    name: 'lookup',
    columns: [
      { name: 'kn', qsType: QsType.INTEGER },
      { name: 'v', qsType: QsType.INTEGER },
    ],
  };
  it('a STRING key against an INTEGER key is refused with CFQ-DATAPREP-013 naming both types', () => {
    const prep = two()
      .joinStep({
        source: 'm',
        right: 'l',
        joinType: JoinType.LEFT,
        on: [{ left: 's', right: 'kn' }],
      })
      .toDataPrep();
    const r = sim.run(input, prep, { sources: { lookup }, inputSource: 'main' });
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-013' });
    expect(r.findings[0].message).toContain('STRING');
    expect(r.findings[0].message).toContain('INTEGER');
  });
});

describe('MEAS-6: a join ON clause names the source columns of its operands', () => {
  const sales = {
    name: 'orders',
    columns: [
      { name: 'region_key', qsType: QsType.STRING },
      { name: 'units', qsType: QsType.INTEGER },
    ],
  };
  const lookup = {
    name: 'lookup',
    columns: [
      { name: 'lookup_key', qsType: QsType.STRING },
      { name: 'units', qsType: QsType.INTEGER },
    ],
  };
  const opts = { sources: { lookup }, inputSource: 'main' };
  const join = (
    on: { left: string; right: string }[],
    rightOverrides: { sourceColumnName: string; outputColumnName: string }[] | undefined,
    leftOverrides?: { sourceColumnName: string; outputColumnName: string }[],
  ) =>
    two()
      .joinStep({
        source: 'm',
        right: 'l',
        joinType: JoinType.LEFT,
        on,
        rightOverrides,
        leftOverrides,
      })
      .toDataPrep();
  const overrides = [
    { sourceColumnName: 'lookup_key', outputColumnName: 'lk' },
    { sourceColumnName: 'units', outputColumnName: 'lookup_units' },
  ];

  it('an ON column that is the source name of an overridden right column is accepted and the output shows the override', () => {
    const r = sim.run(sales, join([{ left: 'region_key', right: 'lookup_key' }], overrides), opts);
    expect(r.findings).toEqual([]);
    expect(r.schema.map((c) => c.name)).toEqual(['region_key', 'units', 'lk', 'lookup_units']);
  });

  it('an ON column that is the output name of an override is refused with CFQ-DATAPREP-022 and names the source name', () => {
    const r = sim.run(sales, join([{ left: 'region_key', right: 'lk' }], overrides), opts);
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-022' });
    expect(r.findings[0].message).toContain("'lk'");
    expect(r.findings[0].message).toContain("'lookup_key'");
  });

  it('a left ON column that is the source name of an overridden left column is accepted', () => {
    const r = sim.run(
      sales,
      join(
        [{ left: 'region_key', right: 'lookup_key' }],
        [{ sourceColumnName: 'units', outputColumnName: 'lookup_units' }],
        [{ sourceColumnName: 'region_key', outputColumnName: 'rk' }],
      ),
      opts,
    );
    expect(r.findings).toEqual([]);
    expect(r.schema.map((c) => c.name)).toEqual(['rk', 'units', 'lookup_key', 'lookup_units']);
  });

  it('an override on the shared column clears the clash and an unrenamed shared column is refused', () => {
    const cleared = sim.run(
      sales,
      join(
        [{ left: 'region_key', right: 'lookup_key' }],
        [{ sourceColumnName: 'units', outputColumnName: 'other_units' }],
      ),
      opts,
    );
    expect(cleared.findings).toEqual([]);
    const clash = sim.run(
      sales,
      join([{ left: 'region_key', right: 'lookup_key' }], undefined),
      opts,
    );
    expect(clash.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-003' });
    expect(clash.findings[0].message).toContain('More than one column has column name');
  });
});

describe('MEAS-7: a v3 CreateColumnsStep keeps refusing an aggregate call (the service answered HTTP 500 twice, so it is not measured)', () => {
  it('sum({i}) is refused with CFQ-DATAPREP-009', () => {
    const r = sim.run(
      input,
      base()
        .createColumnsStep({ columns: [{ name: 'total_units', expr: Fn.sum(new Field('i')) }] })
        .toDataPrep(),
    );
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-009' });
    expect(r.findings[0].message).not.toContain('MEAS-7');
  });
});

describe('MEAS-8: the aggregate result types', () => {
  const { INTEGER, DECIMAL, STRING } = QsType;
  it.each<[string, QsType, QsType]>([
    ['COUNT', INTEGER, INTEGER],
    ['COUNT', DECIMAL, INTEGER],
    ['DISTINCT_COUNT', INTEGER, INTEGER],
    ['DISTINCT_COUNT', DECIMAL, INTEGER],
    ['SUM', INTEGER, INTEGER],
    ['SUM', DECIMAL, DECIMAL],
    ['AVERAGE', INTEGER, DECIMAL],
    ['AVERAGE', DECIMAL, DECIMAL],
    ['MAX', INTEGER, INTEGER],
    ['MAX', DECIMAL, DECIMAL],
    ['MIN', INTEGER, INTEGER],
    ['MIN', DECIMAL, DECIMAL],
    ['LIST', STRING, STRING],
  ])('%s over %s outputs %s', (fn, from, to) => {
    expect(AggregateResultTypes.resultType(fn, from)).toBe(to);
  });

  it.each<[string, QsType]>([
    ['MEDIAN', INTEGER],
    ['VARIANCE', INTEGER],
    ['STANDARD_DEVIATION', INTEGER],
    ['PERCENTILE', INTEGER],
    ['SUM', STRING],
    ['LIST', INTEGER],
  ])('%s over %s is not measured and stays refused, naming the record', (fn, from) => {
    expect(() => AggregateResultTypes.resultType(fn, from)).toThrow(/MEAS-8/);
  });

  it('an AggregateStep with an empty group-by list is accepted and outputs the aggregate columns only', () => {
    const prep = base()
      .aggregateStep({
        groupBy: [],
        aggregations: [
          {
            newColumnId: 'sum-i',
            newColumnName: 'sum_i',
            aggregationFunction: {
              simpleAggregation: {
                functionType: DataPrepSimpleAggregationFunctionType.SUM,
                inputColumnName: 'i',
              },
            },
          },
          {
            newColumnId: 'average-i',
            newColumnName: 'average_i',
            aggregationFunction: {
              simpleAggregation: {
                functionType: DataPrepSimpleAggregationFunctionType.AVERAGE,
                inputColumnName: 'i',
              },
            },
          },
        ],
      })
      .toDataPrep();
    const r = sim.run(input, prep);
    expect(r.findings).toEqual([]);
    expect(r.schema).toEqual([
      { name: 'sum_i', qsType: QsType.INTEGER },
      { name: 'average_i', qsType: QsType.DECIMAL },
    ]);
  });
});

describe('MEAS-8: an AppendStep lists the columns it keeps', () => {
  const lookup = {
    name: 'lookup',
    columns: [
      { name: 'i', qsType: QsType.INTEGER },
      { name: 'd', qsType: QsType.DECIMAL },
    ],
  };
  const opts = { sources: { lookup }, inputSource: 'main' };
  const append = (columns: string[]) =>
    two()
      .appendStep({
        source: 'm',
        second: 'l',
        appendedColumns: columns.map((c) => ({ columnName: c, newColumnId: c })),
      })
      .toDataPrep();

  it('a listed column that only one source holds is kept (the service accepted it)', () => {
    const r = sim.run(input, append(['s', 'i', 'd', 't']), opts);
    expect(r.findings).toEqual([]);
    expect(r.schema.map((c) => c.name)).toEqual(['s', 'i', 'd', 't']);
  });

  it('a source column that AppendedColumns does not list is still refused (the request of the record never omitted one, so it is not measured)', () => {
    const r = sim.run(input, append(['i', 'd']), opts);
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-021' });
  });

  it('a listed column that neither source holds is still refused', () => {
    const r = sim.run(input, append(['i', 'nope']), opts);
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-021' });
  });

  it('a listed column typed differently in the two sources is still refused', () => {
    const typed = { name: 'lookup', columns: [{ name: 'i', qsType: QsType.STRING }] };
    const r = sim.run(input, append(['i']), { sources: { lookup: typed }, inputSource: 'main' });
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-021' });
  });
});

describe('MEAS-9: the v3 cast rules', () => {
  const castStep = (
    columnName: string,
    newColumnType: ColumnDataType,
    subType?: ColumnDataSubType,
  ) =>
    base()
      .castColumnTypesStep({ casts: [{ columnName, newColumnType, subType }] })
      .toDataPrep();

  it('refuses a same-type cast and an INTEGER to DATETIME cast, naming the record', () => {
    for (const [column, to] of [
      ['s', ColumnDataType.STRING],
      ['i', ColumnDataType.INTEGER],
      ['d', ColumnDataType.DECIMAL],
      ['t', ColumnDataType.DATETIME],
      ['i', ColumnDataType.DATETIME],
    ] as const) {
      const r = sim.run(input, castStep(column, to));
      expect([column, to, r.findings[0]?.ruleId]).toEqual([column, to, 'CFQ-DATAPREP-011']);
      expect(r.findings[0].message).toContain('MEAS-9');
    }
  });

  it('refuses the FIXED sub type on a DECIMAL target with CFQ-DATAPREP-012', () => {
    const r = sim.run(input, castStep('i', ColumnDataType.DECIMAL, ColumnDataSubType.FIXED));
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-012' });
    expect(r.findings[0].message).toContain('FIXED');
    expect(r.findings[0].message).toContain('MEAS-9');
  });

  it('keeps the FLOAT sub type on a DECIMAL target', () => {
    const r = sim.run(input, castStep('i', ColumnDataType.DECIMAL, ColumnDataSubType.FLOAT));
    expect(r.findings).toEqual([]);
    expect(r.schema.find((c) => c.name === 'i')!.qsType).toBe(QsType.DECIMAL);
  });

  it('refuses a sub type on a target that is not DECIMAL', () => {
    const r = sim.run(input, castStep('s', ColumnDataType.INTEGER, ColumnDataSubType.FIXED));
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-012' });
  });

  it('refuses two casts of one column in one step', () => {
    const prep = base()
      .castColumnTypesStep({
        casts: [
          { columnName: 's', newColumnType: ColumnDataType.INTEGER },
          { columnName: 's', newColumnType: ColumnDataType.DECIMAL },
        ],
      })
      .toDataPrep();
    const r = sim.run(input, prep);
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-011' });
    expect(r.findings[0].message).toContain('multiple cast type operations');
  });
});

describe('MEAS-10: names that differ only by letter case are two columns', () => {
  it('a rename to a case variant of another column is accepted', () => {
    const r = sim.run(
      input,
      base()
        .renameColumnsStep({ renames: [{ columnName: 'i', newColumnName: 'S' }] })
        .toDataPrep(),
    );
    expect(r.findings).toEqual([]);
    expect(r.schema.map((c) => c.name)).toEqual(['s', 'S', 'd', 't']);
  });

  it('control: a rename to the identical name of another column is refused', () => {
    const r = sim.run(
      input,
      base()
        .renameColumnsStep({ renames: [{ columnName: 'i', newColumnName: 's' }] })
        .toDataPrep(),
    );
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-003' });
  });
});

describe('MEAS-10 d: a FiltersStep needs one condition', () => {
  it('a FiltersStep with no FilterOperation is refused with CFQ-DATAPREP-019, citing the record', () => {
    const none = sim.run(input, base().filtersStep({ filters: [] }).toDataPrep());
    expect(none.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-019' });
    expect(none.findings[0].message).toContain('MEAS-10');
  });

  it('a FilterOperation with no condition member is refused with CFQ-DATAPREP-019, citing the record', () => {
    const empty = sim.run(
      input,
      base()
        .filtersStep({ filters: [{}] })
        .toDataPrep(),
    );
    expect(empty.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-019' });
    expect(empty.findings[0].message).toContain('no condition member');
    expect(empty.findings[0].message).toContain('MEAS-10');
  });
});
