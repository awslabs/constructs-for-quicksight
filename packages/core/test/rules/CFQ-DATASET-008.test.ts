// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_DATASET_001 } from '../../src/rules/dataset/CFQ-DATASET-001';
import { CFQ_DATASET_002 } from '../../src/rules/dataset/CFQ-DATASET-002';
import { CFQ_DATASET_003 } from '../../src/rules/dataset/CFQ-DATASET-003';
import { CFQ_DATASET_008 } from '../../src/rules/dataset/CFQ-DATASET-008';
import { calculatedFieldsByDataset, quotedName } from '../../src/rules/dataset/scopes';
import { ColumnSchema, QsType } from '../../src/types';
import { ORDERS, column, ctx, dashboard, sheet } from './fixtures';

function kpi(wellType: string, col: string) {
  return {
    KPIVisual: {
      VisualId: 'k1',
      ChartConfiguration: {
        FieldWells: { Values: [{ [wellType]: { FieldId: 'f', Column: column('Orders', col) } }] },
      },
    },
  };
}
const run = (v: unknown, schemas?: { [identifier: string]: ColumnSchema[] }) =>
  CFQ_DATASET_008.check(
    ctx(dashboard({ sheets: [sheet({ visuals: [v] })] }), {
      datasetSchemas: schemas ?? { Orders: ORDERS },
    }),
  );

describe('CFQ-DATASET-008 field-well types (warning)', () => {
  test('must-flag: a STRING column in a DateDimensionField', () => {
    const f = run(kpi('DateDimensionField', 'Region'));
    expect(f).toEqual([
      expect.objectContaining({
        path: '/Sheets/0/Visuals/0/KPIVisual/ChartConfiguration/FieldWells/Values/0/DateDimensionField/Column/ColumnName',
        message:
          "column 'Region' of dataset 'Orders' is STRING; a DateDimensionField expects DATETIME",
      }),
    ]);
  });

  test('must-flag: a DATETIME column in a NumericalMeasureField', () => {
    expect(run(kpi('NumericalMeasureField', 'Order Date'))[0].message).toBe(
      "column 'Order Date' of dataset 'Orders' is DATETIME; a NumericalMeasureField expects DECIMAL or INTEGER",
    );
  });

  test('must-flag: an unknown dataset schema is reported once per identifier', () => {
    const f = CFQ_DATASET_008.check(ctx(dashboard({ datasets: ['Orders', 'Shipments'] })));
    expect(f.map((x) => x.message)).toEqual([
      "no schema was supplied for dataset 'Orders'; its column references and field types were not checked",
      "no schema was supplied for dataset 'Shipments'; its column references and field types were not checked",
    ]);
    expect(f[0].path).toBe('/DataSetIdentifierDeclarations/0/Identifier');
  });

  test('must-not-flag: a DATETIME column in a DateDimensionField; INTEGER in a categorical well', () => {
    expect(run(kpi('DateDimensionField', 'Order Date'))).toEqual([]);
    expect(
      run(kpi('CategoricalDimensionField', 'Units'), {
        Orders: [{ name: 'Units', qsType: QsType.INTEGER }],
      }),
    ).toEqual([]);
  });

  test('must-not-flag: a calculated field is typed by inference, not warned on', () => {
    const d = dashboard({
      sheets: [sheet({ visuals: [kpi('NumericalMeasureField', 'Total')] })],
      calculatedFields: [{ name: 'Total', dataset: 'Orders', expression: 'sum({Amount})' }],
    });
    expect(CFQ_DATASET_008.check(ctx(d, { datasetSchemas: { Orders: ORDERS } }))).toEqual([]);
  });

  test('must-not-flag: a present empty schema is known with no columns, not reported as unknown', () => {
    expect(run(kpi('DateDimensionField', 'Region'), { Orders: [] })).toEqual([]);
  });

  test('an identifier and a column over 200 characters are cut in the message', () => {
    const long = 'x'.repeat(300);
    const unknown = CFQ_DATASET_008.check(ctx(dashboard({ datasets: [long] })));
    expect(unknown).toHaveLength(1);
    expect(unknown[0].message).not.toContain('x'.repeat(201));
    expect(unknown[0].message).toMatch(/^no schema was supplied for dataset 'x+\.\.\.'/);
    const f = run(kpi('DateDimensionField', long), {
      Orders: [{ name: long, qsType: QsType.STRING }],
    });
    expect(f).toHaveLength(1);
    expect(f[0].message).not.toContain('x'.repeat(201));
    expect(f[0].message).toMatch(/^column 'x+\.\.\.' of dataset 'Orders' is STRING/);
  });

  test('a type mismatch under Credentials is reported without the names', () => {
    const v = {
      KPIVisual: {
        VisualId: 'k1',
        Credentials: {
          Values: [{ DateDimensionField: { FieldId: 'f', Column: column('Orders', 'Region') } }],
        },
      },
    };
    expect(run(v)).toEqual([
      expect.objectContaining({
        path: '/Sheets/0/Visuals/0/KPIVisual/Credentials/Values/0/DateDimensionField/Column/ColumnName',
        message:
          'column <redacted> of dataset <redacted> is STRING; a DateDimensionField expects DATETIME',
      }),
    ]);
  });
});

describe('dataset scopes read their maps by own key', () => {
  const unchecked = (name: string) =>
    `no schema was supplied for dataset '${name}'; its column references and field types were not checked`;

  test('a calculated field on a dataset named __proto__ named toString leaves Object.prototype alone and reads the ordinary finding', () => {
    const before = Object.prototype.toString;
    const d = dashboard({
      datasets: [],
      sheets: [],
      calculatedFields: [{ name: 'toString', dataset: '__proto__', expression: '1 + {x}' }],
    });
    const c = ctx(d, { datasetSchemas: { Orders: ORDERS } });
    const fields = calculatedFieldsByDataset(d);
    expect(Object.prototype.toString).toBe(before);
    expect(Object.hasOwn(fields, '__proto__')).toBe(true);
    expect({}.toString()).toBe('[object Object]');
    expect(CFQ_DATASET_001.check(c).map((f) => f.path)).toEqual([
      '/CalculatedFields/0/DataSetIdentifier',
    ]);
    expect(CFQ_DATASET_003.check(c)).toEqual([]);
  });
  test('identifiers named constructor, toString and __proto__ read as no schema supplied, and nothing throws', () => {
    for (const name of ['constructor', 'toString', '__proto__']) {
      const d = dashboard({
        datasets: [name],
        sheets: [],
        calculatedFields: [{ name: 'toString', dataset: name, expression: '1 + {x}' }],
      });
      const c = ctx(d, { datasetSchemas: { Orders: ORDERS } });
      for (const rule of [CFQ_DATASET_002, CFQ_DATASET_003, CFQ_DATASET_008]) {
        expect(() => rule.check(c)).not.toThrow();
      }
      expect(CFQ_DATASET_008.check(c).map((f) => f.message)).toEqual([unchecked(name)]);
    }
  });
  test('a null schema reads as no schema supplied', () => {
    const d = dashboard({
      datasets: ['Orders'],
      calculatedFields: [{ name: 'Total', dataset: 'Orders', expression: 'sum({Amount})' }],
    });
    const c = ctx(d, { datasetSchemas: { Orders: null as unknown as ColumnSchema[] } });
    expect(() => CFQ_DATASET_002.check(c)).not.toThrow();
    expect(() => CFQ_DATASET_003.check(c)).not.toThrow();
    expect(CFQ_DATASET_008.check(c).map((f) => f.message)).toEqual([unchecked('Orders')]);
  });
  test('a column named constructor is type-checked, and a calculated field named constructor is not', () => {
    const schemas = { Orders: [{ name: 'constructor', qsType: QsType.STRING }] };
    expect(run(kpi('DateDimensionField', 'constructor'), schemas)).toEqual([
      expect.objectContaining({
        message:
          "column 'constructor' of dataset 'Orders' is STRING; a DateDimensionField expects DATETIME",
      }),
    ]);
    const d = dashboard({
      sheets: [sheet({ visuals: [kpi('DateDimensionField', 'constructor')] })],
      calculatedFields: [{ name: 'constructor', dataset: 'Orders', expression: '1' }],
    });
    expect(CFQ_DATASET_008.check(ctx(d, { datasetSchemas: schemas }))).toEqual([]);
  });
  test('quotedName redacts by the path, so a real name of <redacted> prints quoted', () => {
    expect(quotedName('<redacted>', '/Sheets/0')).toBe("'<redacted>'");
    expect(quotedName('Orders', '/Credentials/Orders')).toBe('<redacted>');
    expect(quotedName('<redacted>', '/Credentials/Orders')).toBe('<redacted>');
  });
});
