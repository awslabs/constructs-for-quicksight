// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_DATASET_004 } from '../../src/rules/dataset/CFQ-DATASET-004';
import { ResourceType, ctx, dashboard, datasetPlaceholder, sheet, tableVisual } from './fixtures';

const joined = {
  Name: 'Joined',
  PhysicalTableMap: {},
  LogicalTableMap: {
    l1: { Alias: 'l1', Source: { DataSetArn: datasetPlaceholder('Parent') }, DataTransforms: [] },
  },
};

const v3Body = {
  Name: 'Child',
  PhysicalTableMap: {},
  DataPrepConfiguration: {
    SourceTableMap: {
      orders_src: {
        DataSet: {
          DataSetArn: datasetPlaceholder('orders_src'),
          InputColumns: [{ Id: 'c1', Name: 'region', Type: 'STRING' }],
        },
      },
    },
    TransformStepMap: { 'step-1-import': { ImportTableStep: { SourceTableId: 'orders_src' } } },
    DestinationTableMap: { output: { Alias: 'output', StepId: 'step-1-import' } },
  },
};

describe('CFQ-DATASET-004 unresolvable dataset placeholders (error)', () => {
  test('must-flag: a declaration left at the ${cfq:dataset:<identifier>} default whose identifier is no known dataset', () => {
    const f = CFQ_DATASET_004.check(
      ctx(dashboard({ datasets: ['Orders', 'Shipments'], unresolved: ['Shipments'] }), {
        datasetSchemas: { Orders: [] },
      }),
    );
    expect(f).toEqual([
      expect.objectContaining({
        path: '/DataSetIdentifierDeclarations/1/DataSetArn',
        message:
          "placeholder ${cfq:dataset:Shipments} names dataset 'Shipments', which no declaration of this resource binds and no supplied datasetSchemas key names, so no resolver can fill it",
      }),
    ]);
  });

  test('must-flag: every unresolvable declaration, one finding each, in declaration order', () => {
    const f = CFQ_DATASET_004.check(
      ctx(dashboard({ datasets: ['Orders', 'Shipments'], unresolved: ['Orders', 'Shipments'] })),
    );
    expect(f.map((x) => x.path)).toEqual([
      '/DataSetIdentifierDeclarations/0/DataSetArn',
      '/DataSetIdentifierDeclarations/1/DataSetArn',
    ]);
  });

  test('must-flag: a placeholder anywhere in the tree, a DataSet whose logical table reads another dataset by placeholder included', () => {
    expect(CFQ_DATASET_004.check(ctx(joined, { resourceType: ResourceType.DATA_SET }))).toEqual([
      expect.objectContaining({
        path: '/LogicalTableMap/l1/Source/DataSetArn',
        message: expect.stringContaining("'Parent'"),
      }),
    ]);
  });

  test("a v3 DataSet body binding a parent by placeholder is judged against the DataSet entry's own keys", () => {
    // The placeholder a parent binding writes carries the SOURCE TABLE ID under SourceTableMap.
    expect(CFQ_DATASET_004.check(ctx(v3Body, { resourceType: ResourceType.DATA_SET }))).toEqual([
      expect.objectContaining({
        path: '/DataPrepConfiguration/SourceTableMap/orders_src/DataSet/DataSetArn',
        message: expect.stringContaining("'orders_src'"),
      }),
    ]);
    // The DataSet's own binding is a key.
    expect(
      CFQ_DATASET_004.check(
        ctx(v3Body, { resourceType: ResourceType.DATA_SET, datasetSchemas: { orders_src: [] } }),
      ),
    ).toEqual([]);
    // A key another resource would declare is not this DataSet's: the set is per resource, never a union.
    expect(
      CFQ_DATASET_004.check(
        ctx(v3Body, { resourceType: ResourceType.DATA_SET, datasetSchemas: { Orders: [] } }),
      ),
    ).toHaveLength(1);
  });

  test('a DataSet entry with no datasets map is the empty known set: its placeholder is flagged, never skipped', () => {
    const expected = [
      expect.objectContaining({
        path: '/DataPrepConfiguration/SourceTableMap/orders_src/DataSet/DataSetArn',
        message: expect.stringContaining("'orders_src'"),
      }),
    ];
    expect(
      CFQ_DATASET_004.check(
        ctx(v3Body, { resourceType: ResourceType.DATA_SET, datasetSchemas: undefined }),
      ),
    ).toEqual(expected);
    expect(
      CFQ_DATASET_004.check(
        ctx(v3Body, { resourceType: ResourceType.DATA_SET, datasetSchemas: {} }),
      ),
    ).toEqual(expected);
  });

  test('knownDatasetIdentifiers is the known set when supplied; absent, the keys of datasetSchemas', () => {
    const known = dashboard({
      datasets: ['Orders', 'Shipments'],
      unresolved: ['Orders', 'Shipments'],
    });
    // Both identifiers are known; Shipments has an unknown schema, so it is no datasetSchemas key.
    expect(
      CFQ_DATASET_004.check(
        ctx(known, {
          datasetSchemas: { Orders: [] },
          knownDatasetIdentifiers: ['Orders', 'Shipments'],
        }),
      ),
    ).toEqual([]);
    // The same body and schemas with no list read the keys alone, so Shipments is unbound.
    expect(CFQ_DATASET_004.check(ctx(known, { datasetSchemas: { Orders: [] } }))).toEqual([
      expect.objectContaining({ message: expect.stringContaining("'Shipments'") }),
    ]);
    // A list is the whole known set, never a union with the keys.
    expect(
      CFQ_DATASET_004.check(
        ctx(known, {
          datasetSchemas: { Orders: [], Shipments: [] },
          knownDatasetIdentifiers: ['Orders'],
        }),
      ),
    ).toEqual([expect.objectContaining({ message: expect.stringContaining("'Shipments'") })]);
    // An empty list is the empty known set, not "absent".
    expect(
      CFQ_DATASET_004.check(
        ctx(known, {
          datasetSchemas: { Orders: [], Shipments: [] },
          knownDatasetIdentifiers: [],
        }),
      ),
    ).toHaveLength(2);
  });

  test('must-flag: a placeholder embedded in a longer string is still a placeholder', () => {
    const title = `<visual-title>${datasetPlaceholder('Nope')}</visual-title>`;
    const f = CFQ_DATASET_004.check(
      ctx(dashboard({ sheets: [sheet({ visuals: [tableVisual({ title })] })] }), {
        datasetSchemas: { Orders: [] },
      }),
    );
    expect(f).toHaveLength(1);
    expect(f[0].path).toBe('/Sheets/0/Visuals/0/TableVisual/Title/FormatText/RichText');
  });

  test('must-not-flag: a placeholder whose identifier is a datasetSchemas key is left for the next resolver', () => {
    expect(
      CFQ_DATASET_004.check(
        ctx(dashboard({ datasets: ['Orders', 'Shipments'], unresolved: ['Orders', 'Shipments'] }), {
          datasetSchemas: { Orders: [], Shipments: [] },
        }),
      ),
    ).toEqual([]);
    expect(
      CFQ_DATASET_004.check(
        ctx(joined, { resourceType: ResourceType.DATA_SET, datasetSchemas: { Parent: [] } }),
      ),
    ).toEqual([]);
  });

  test('must-not-flag: resolved arns; text that mentions cfq:dataset without the wrapper', () => {
    expect(CFQ_DATASET_004.check(ctx(dashboard({ datasets: ['Orders', 'Shipments'] })))).toEqual(
      [],
    );
    const title = '<visual-title>cfq:dataset:Orders</visual-title>';
    expect(
      CFQ_DATASET_004.check(
        ctx(dashboard({ sheets: [sheet({ visuals: [tableVisual({ title })] })] })),
      ),
    ).toEqual([]);
  });

  test('an identifier over 200 characters is cut; a placeholder under Credentials is reported without its text', () => {
    const long = 'x'.repeat(300);
    const f = CFQ_DATASET_004.check(ctx(dashboard({ datasets: [long], unresolved: [long] })));
    expect(f).toHaveLength(1);
    expect(f[0].message).not.toContain('x'.repeat(201));
    const ds = {
      Name: 'ds',
      Type: 'POSTGRESQL',
      Credentials: {
        CredentialPair: { Username: 'u', Password: datasetPlaceholder('Secret') },
      },
    };
    const g = CFQ_DATASET_004.check(ctx(ds, { resourceType: ResourceType.DATA_SOURCE }));
    expect(g).toEqual([
      expect.objectContaining({
        path: '/Credentials/CredentialPair/Password',
        message:
          'placeholder <redacted> names dataset <redacted>, which no declaration of this resource binds and no supplied datasetSchemas key names, so no resolver can fill it',
      }),
    ]);
  });

  test('an identifier that is the text <redacted> outside Credentials prints quoted', () => {
    const f = CFQ_DATASET_004.check(
      ctx(
        { Name: 'ds', Title: datasetPlaceholder('<redacted>') },
        { resourceType: ResourceType.DATA_SET },
      ),
    );
    expect(f).toHaveLength(1);
    expect(f[0].message).toContain("names dataset '<redacted>', which");
  });

  test('must-flag: text that starts a placeholder and has no closing brace, at its path', () => {
    const f = CFQ_DATASET_004.check(
      ctx(
        { Name: 'ds', Title: 'see ${cfq:dataset:Orders' },
        { resourceType: ResourceType.DATA_SET, datasetSchemas: { Orders: [] } },
      ),
    );
    expect(f).toEqual([
      expect.objectContaining({
        path: '/Title',
        message:
          'text ${cfq:dataset:Orders starts a dataset placeholder with no closing brace, so no resolver can fill it',
      }),
    ]);
  });

  test('must-flag: an opening with no closing brace after a placeholder in the same string, after that placeholder', () => {
    const title = datasetPlaceholder('Nope') + ' and ${cfq:dataset:';
    const f = CFQ_DATASET_004.check(
      ctx({ Name: 'ds', Title: title }, { resourceType: ResourceType.DATA_SET }),
    );
    expect(f.map((finding) => finding.message)).toEqual([
      "placeholder ${cfq:dataset:Nope} names dataset 'Nope', which no declaration of this resource binds and no supplied datasetSchemas key names, so no resolver can fill it",
      'text ${cfq:dataset: starts a dataset placeholder with no closing brace, so no resolver can fill it',
    ]);
  });

  test('an opening with no closing brace under Credentials is reported without its text', () => {
    const ds = {
      Name: 'ds',
      Type: 'POSTGRESQL',
      Credentials: { CredentialPair: { Username: '${cfq:dataset:x', Password: 'p' } },
    };
    const g = CFQ_DATASET_004.check(ctx(ds, { resourceType: ResourceType.DATA_SOURCE }));
    expect(g).toEqual([
      expect.objectContaining({
        path: '/Credentials/CredentialPair/Username',
        message:
          'text <redacted> starts a dataset placeholder with no closing brace, so no resolver can fill it',
      }),
    ]);
  });

  test('reports a string of 50,000 unclosed openings once, with a short message, in under 2000 ms', () => {
    const definition = { Name: 'ds', Title: '${cfq:dataset:'.repeat(50_000) };
    let fastest = Infinity;
    let f: ReturnType<typeof CFQ_DATASET_004.check> = [];
    for (let run = 0; run < 5; run++) {
      const started = Date.now();
      f = CFQ_DATASET_004.check(ctx(definition, { resourceType: ResourceType.DATA_SET }));
      fastest = Math.min(fastest, Date.now() - started);
    }
    expect(f).toHaveLength(1);
    expect(f[0].path).toBe('/Title');
    expect(f[0].message.length).toBeLessThan(400);
    expect(fastest).toBeLessThan(2000);
  });
});
