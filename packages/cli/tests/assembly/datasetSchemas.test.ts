// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as path from 'node:path';
import { QsType } from '@cfq/core';
import {
  datasetSchemasOf,
  knownDatasetIdentifiersOf,
  lacksDatasetBindings,
} from '../../src/assembly/datasetSchemas';
import type { LoadedAssembly, LoadedResource } from '../../src/assembly/readAssembly';
import { readAssembly } from '../../src/assembly/readAssembly';

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'assembly');
const byId = (asm: LoadedAssembly, id: string): LoadedResource =>
  asm.resources.find((r) => r.entry.resourceId === id)!;

describe('datasetSchemasOf', () => {
  it('keys a dashboard entry by its datasets map identifiers and takes each schema from the bound DataSet entry outputColumns in the manifest', () => {
    const asm = readAssembly(FIXTURE);
    expect(datasetSchemasOf(asm, byId(asm, 'sales-dash'))).toEqual({
      Orders: [
        { name: 'order_id', qsType: QsType.STRING },
        { name: 'amount', qsType: QsType.DECIMAL },
      ],
    });
    expect(knownDatasetIdentifiersOf(asm, byId(asm, 'sales-dash'))).toEqual(['Orders']);
  });

  it('keeps the schema of a dataset identifier named __proto__ under that own key', () => {
    const asm = readAssembly(FIXTURE);
    const sales = byId(asm, 'sales-dash');
    const datasets = JSON.parse('{"__proto__":{"resourceId":"orders-ds"}}');
    const odd = { ...sales, entry: { ...sales.entry, datasets } };
    const out = datasetSchemasOf(asm, odd);
    expect(Object.keys(out)).toEqual(['__proto__']);
    expect(Object.getOwnPropertyDescriptor(out, '__proto__')!.value).toEqual([
      { name: 'order_id', qsType: QsType.STRING },
      { name: 'amount', qsType: QsType.DECIMAL },
    ]);
  });

  it('never reads the physical InputColumns: a bound DataSet entry without outputColumns is an unknown schema, left out of datasetSchemas while its identifier stays known', () => {
    const asm = readAssembly(FIXTURE);
    const bare = {
      ...asm,
      resources: asm.resources.map((r) =>
        r.entry.resourceId === 'orders-ds'
          ? { ...r, entry: { ...r.entry, outputColumns: undefined } }
          : r,
      ),
    };
    expect(datasetSchemasOf(bare, byId(bare, 'sales-dash'))).toEqual({});
    expect(knownDatasetIdentifiersOf(bare, byId(bare, 'sales-dash'))).toEqual(['Orders']);
  });

  it('keeps a bound DataSet entry whose outputColumns is an empty array as a known empty schema, apart from an entry that carries no outputColumns at all', () => {
    const asm = readAssembly(FIXTURE);
    const empty = {
      ...asm,
      resources: asm.resources.map((r) =>
        r.entry.resourceId === 'orders-ds' ? { ...r, entry: { ...r.entry, outputColumns: [] } } : r,
      ),
    };
    expect(datasetSchemasOf(empty, byId(empty, 'sales-dash'))).toEqual({ Orders: [] });
    expect(knownDatasetIdentifiersOf(empty, byId(empty, 'sales-dash'))).toEqual(['Orders']);
  });

  it("leaves a dataSetArn binding out of datasetSchemas (an external dataset's columns are unknown) and keeps its identifier known", () => {
    const asm = readAssembly(FIXTURE);
    const sales = byId(asm, 'sales-dash');
    const external = {
      ...sales,
      entry: {
        ...sales.entry,
        datasets: {
          Orders: { dataSetArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/external' },
        },
      },
    };
    expect(datasetSchemasOf(asm, external)).toEqual({});
    expect(knownDatasetIdentifiersOf(asm, external)).toEqual(['Orders']);
  });

  it('takes the definition identifiers as the known set for an older manifest without a datasets map, with no schema for any of them, and gives a non-declaring entry the empty known set', () => {
    const asm = readAssembly(FIXTURE);
    const sales = byId(asm, 'sales-dash');
    const older = { ...sales, entry: { ...sales.entry, datasets: undefined } };
    expect(datasetSchemasOf(asm, older)).toEqual({});
    expect(knownDatasetIdentifiersOf(asm, older)).toEqual(['Orders']);
    // the fixture's DataSet entry carries no datasets map: an empty map and an empty known set, with no declarations fallback
    expect(datasetSchemasOf(asm, byId(asm, 'orders-ds'))).toEqual({});
    expect(knownDatasetIdentifiersOf(asm, byId(asm, 'orders-ds'))).toEqual([]);
  });

  it('records the limit of that fallback: a declared identifier nothing binds is known, because the known set comes from the declarations themselves', () => {
    const asm = readAssembly(FIXTURE);
    const sales = byId(asm, 'sales-dash');
    const older = { ...sales, entry: { ...sales.entry, datasets: undefined } };
    const declaration = (
      sales.cliInput['Definition'] as { DataSetIdentifierDeclarations: { Identifier: string }[] }
    ).DataSetIdentifierDeclarations[0];
    expect(declaration.Identifier).toBe('Orders');
    expect(knownDatasetIdentifiersOf(asm, older)).toContain(declaration.Identifier);
  });

  it('reports that a Dashboard or Analysis entry has no datasets map, and no other entry', () => {
    const asm = readAssembly(FIXTURE);
    const sales = byId(asm, 'sales-dash');
    expect(lacksDatasetBindings(sales)).toBe(false);
    expect(lacksDatasetBindings({ ...sales, entry: { ...sales.entry, datasets: undefined } })).toBe(
      true,
    );
    expect(lacksDatasetBindings(byId(asm, 'orders-ds'))).toBe(false);
  });

  it('keys a DataSet entry by the source table ids of its own datasets map, each value the bound parent entry outputColumns', () => {
    const asm = readAssembly(FIXTURE);
    const orders = byId(asm, 'orders-ds');
    // a child DataSet whose chain binds the fixture's Orders dataset as a parent under the source table id `parent`: the map is keyed by that id, never by the parent's resourceId
    const child = {
      ...orders,
      entry: {
        ...orders.entry,
        constructPath: 'app/Child',
        resourceId: 'child-ds',
        datasets: { parent: { resourceId: 'orders-ds' } },
      },
    };
    const two = { ...asm, resources: [...asm.resources, child] };
    expect(datasetSchemasOf(two, child)).toEqual({
      parent: [
        { name: 'order_id', qsType: QsType.STRING },
        { name: 'amount', qsType: QsType.DECIMAL },
      ],
    });
    expect(knownDatasetIdentifiersOf(two, child)).toEqual(['parent']);
    // a dataSetArn binding, or a bound entry with no outputColumns, is an unknown schema: left out of datasetSchemas, still known, as for a dashboard
    const external = {
      ...child,
      entry: {
        ...child.entry,
        datasets: {
          parent: { dataSetArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/external' },
        },
      },
    };
    expect(datasetSchemasOf(two, external)).toEqual({});
    expect(knownDatasetIdentifiersOf(two, external)).toEqual(['parent']);
    // the parent itself has no map and declares nothing
    expect(datasetSchemasOf(two, byId(two, 'orders-ds'))).toEqual({});
    expect(knownDatasetIdentifiersOf(two, byId(two, 'orders-ds'))).toEqual([]);
  });

  it('never unions over the assembly: an identifier another entry declares is not a key for this one', () => {
    const asm = readAssembly(FIXTURE);
    const sales = byId(asm, 'sales-dash');
    const returns = {
      ...sales,
      entry: {
        ...sales.entry,
        constructPath: 'app/Returns',
        resourceId: 'returns-dash',
        datasets: { Returns: { resourceId: 'orders-ds' } },
      },
    };
    const two = { ...asm, resources: [...asm.resources, returns] };
    expect(Object.keys(datasetSchemasOf(two, byId(two, 'sales-dash')))).toEqual(['Orders']);
    expect(Object.keys(datasetSchemasOf(two, returns))).toEqual(['Returns']);
    expect(knownDatasetIdentifiersOf(two, returns)).toEqual(['Returns']);
  });
});
