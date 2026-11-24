// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { StepRefusal } from '../../src/dataprep/refusal';
import { COLUMN_NAME_MAX, SchemaState } from '../../src/dataprep/schema-state';
import { DataPrepSimulator } from '../../src/dataprep/simulator';
import { DataPrepV2 } from '../../src/dataprep/v2/dataprep-v2';
import { QsType } from '../../src/types';

const input = [
  { name: 'units', qsType: QsType.INTEGER },
  { name: 'brand', qsType: QsType.STRING },
];

describe('SchemaState', () => {
  it('starts from input columns with origin input', () => {
    const s = SchemaState.fromColumns(input, 'import');
    expect(s.names()).toEqual(['units', 'brand']);
    expect(s.get('units')).toEqual({ name: 'units', qsType: QsType.INTEGER, origin: 'input' });
  });

  it('refuses an unknown column with CFQ-DATAPREP-001 naming the step', () => {
    const s = SchemaState.fromColumns(input, 'import');
    expect(() => s.require('missing', 'rename-1', 'CFQ-DATAPREP-001')).toThrow(StepRefusal);
    try {
      s.require('missing', 'rename-1', 'CFQ-DATAPREP-001');
    } catch (e) {
      const r = e as StepRefusal;
      expect(r.ruleId).toBe('CFQ-DATAPREP-001');
      expect(r.step).toBe('rename-1');
      expect(r.message).toContain("'missing'");
      expect(r.message).toContain('units, brand');
    }
  });

  it('refuses a duplicate name on add and on rename', () => {
    const s = SchemaState.fromColumns(input, 'import');
    expect(() =>
      s.add({ name: 'brand', qsType: QsType.STRING, origin: 'calculated' }, 'create-1'),
    ).toThrow(/CFQ-DATAPREP-003/);
    expect(() => s.rename('units', 'brand', 'rename-1')).toThrow(/CFQ-DATAPREP-003/);
  });

  it('refuses a second calculated column whose ColumnId was already used, even after the first was renamed or dropped', () => {
    const s = SchemaState.fromColumns(input, 'import');
    const margin = {
      name: 'Margin',
      qsType: QsType.DECIMAL,
      origin: 'calculated' as const,
      columnId: 'Margin',
    };
    s.add(margin, 'create-1');
    s.rename('Margin', 'Old', 'rename-2');
    expect(() => s.add(margin, 'create-3')).toThrow(/CFQ-DATAPREP-015/);
    s.remove('Old');
    expect(() => s.add(margin, 'create-4')).toThrow(/CFQ-DATAPREP-015/);
    expect(() => s.add({ ...margin, name: 'Other', columnId: 'Other' }, 'create-5')).not.toThrow();
  });

  it('refuses a name over 127 characters and accepts 127', () => {
    const s = SchemaState.fromColumns([], 'import');
    expect(COLUMN_NAME_MAX).toBe(127);
    s.add({ name: 'x'.repeat(127), qsType: QsType.STRING, origin: 'input' }, 'import');
    expect(() =>
      s.add({ name: 'y'.repeat(128), qsType: QsType.STRING, origin: 'input' }, 'import'),
    ).toThrow(/CFQ-DATAPREP-002/);
  });

  it('counts a name in Unicode characters, not UTF-16 units', () => {
    const s = SchemaState.fromColumns([], 'import');
    const emoji = String.fromCodePoint(0x1f600);
    s.add(
      { name: emoji.repeat(COLUMN_NAME_MAX), qsType: QsType.STRING, origin: 'input' },
      'import',
    );
    expect(() =>
      s.add(
        { name: emoji.repeat(COLUMN_NAME_MAX + 1), qsType: QsType.STRING, origin: 'input' },
        'import',
      ),
    ).toThrow(/CFQ-DATAPREP-002/);
  });

  it('refuses an empty name with CFQ-DATAPREP-002 and says it is empty', () => {
    const s = SchemaState.fromColumns([], 'import');
    expect(() => s.add({ name: '', qsType: QsType.STRING, origin: 'input' }, 'import')).toThrow(
      /CFQ-DATAPREP-002 at import: column name is empty/,
    );
  });

  it('rename refuses a target over 127 characters with CFQ-DATAPREP-002 and accepts 127', () => {
    const s = SchemaState.fromColumns(input, 'import');
    expect(() => s.rename('units', 'y'.repeat(128), 'rename-0')).toThrow(
      /CFQ-DATAPREP-002 at rename-0: column name 'y+' has 128 characters/,
    );
    expect(s.has('units')).toBe(true);
    s.rename('units', 'y'.repeat(COLUMN_NAME_MAX), 'rename-0');
    expect(s.names()).toEqual(['y'.repeat(COLUMN_NAME_MAX), 'brand']);
  });

  it('rename refuses an empty target with CFQ-DATAPREP-002 and says it is empty', () => {
    const s = SchemaState.fromColumns(input, 'import');
    expect(() => s.rename('units', '', 'rename-0')).toThrow(
      /CFQ-DATAPREP-002 at rename-0: column name is empty/,
    );
    expect(s.names()).toEqual(['units', 'brand']);
  });

  it('a rename to 128 characters passes the v2 builder and is refused by the simulator at the rename step', () => {
    const prep = DataPrepV2.builder().rename('units', 'y'.repeat(128)).toDataPrep();
    const r = new DataPrepSimulator().run({ name: 'sales', columns: input }, prep);
    expect(r.refusedAt).toMatchObject({ stepId: 'rename-0', ruleId: 'CFQ-DATAPREP-002' });
    expect(r.schema).toEqual([]);
    const ok = new DataPrepSimulator().run(
      { name: 'sales', columns: input },
      DataPrepV2.builder().rename('units', 'y'.repeat(COLUMN_NAME_MAX)).toDataPrep(),
    );
    expect(ok.refusedAt).toBeUndefined();
    expect(ok.schema.map((c) => c.name)).toEqual(['y'.repeat(COLUMN_NAME_MAX), 'brand']);
  });

  it('rename moves the column and keeps its type and origin', () => {
    const s = SchemaState.fromColumns(input, 'import');
    s.rename('units', 'Units', 'rename-1');
    expect(s.has('units')).toBe(false);
    expect(s.get('Units')).toEqual({ name: 'Units', qsType: QsType.INTEGER, origin: 'input' });
    expect(s.names()).toEqual(['Units', 'brand']);
  });

  it('cast records the original type once', () => {
    const s = SchemaState.fromColumns(input, 'import');
    s.cast('units', QsType.DECIMAL);
    s.cast('units', QsType.STRING);
    expect(s.get('units')).toMatchObject({ qsType: QsType.STRING, originalType: QsType.INTEGER });
  });

  it('keepOnly drops everything else and keeps the given order of the schema', () => {
    const s = SchemaState.fromColumns(input, 'import');
    s.keepOnly(['brand']);
    expect(s.names()).toEqual(['brand']);
  });

  it('clone is independent', () => {
    const s = SchemaState.fromColumns(input, 'import');
    const c = s.clone();
    c.remove('units');
    expect(s.has('units')).toBe(true);
  });

  it('toColumnSchemas emits ColumnSchema rows', () => {
    expect(SchemaState.fromColumns(input, 'import').toColumnSchemas()).toEqual(input);
  });

  it('inheritCalculatedIds refuses an id the two states got from different steps and passes one both got from the same step', () => {
    const left = SchemaState.fromColumns(input, 'import');
    left.add(
      { name: 'Flag', qsType: QsType.INTEGER, origin: 'calculated', columnId: 'Flag' },
      'create-1',
    );
    const sameStep = SchemaState.fromColumns([], 'import');
    sameStep.add(
      { name: 'Flag2', qsType: QsType.INTEGER, origin: 'calculated', columnId: 'Flag' },
      'create-1',
    );
    expect(() => left.clone().inheritCalculatedIds(sameStep, 'join-0')).not.toThrow();
    const otherStep = SchemaState.fromColumns([], 'import');
    otherStep.add(
      { name: 'Flag', qsType: QsType.INTEGER, origin: 'calculated', columnId: 'Flag' },
      'join-0/create-columns-0',
    );
    expect(() => left.clone().inheritCalculatedIds(otherStep, 'join-0')).toThrow(
      /CFQ-DATAPREP-015/,
    );
  });

  it('an id inherited into a fresh state blocks a later calculated column that repeats it', () => {
    const out = new SchemaState();
    const source = SchemaState.fromColumns([], 'import');
    source.add(
      { name: 'Margin', qsType: QsType.DECIMAL, origin: 'calculated', columnId: 'Margin' },
      'create-1',
    );
    out.inheritCalculatedIds(source, 'aggregate-2');
    expect(() =>
      out.add(
        { name: 'Margin again', qsType: QsType.DECIMAL, origin: 'calculated', columnId: 'Margin' },
        'create-3',
      ),
    ).toThrow(/CFQ-DATAPREP-015/);
    expect(() =>
      out.add(
        { name: 'Other', qsType: QsType.DECIMAL, origin: 'calculated', columnId: 'Other' },
        'create-3',
      ),
    ).not.toThrow();
  });
});

describe('SchemaState names that differ only by letter case', () => {
  const sales = [
    { name: 'Sales', qsType: QsType.DECIMAL },
    { name: 'units', qsType: QsType.INTEGER },
  ];

  it('looks names up byte for byte', () => {
    const s = SchemaState.fromColumns(sales, 'import');
    expect(s.has('sales')).toBe(false);
    expect(() => s.require('sales', 'rename-0', 'CFQ-DATAPREP-001')).toThrow(/CFQ-DATAPREP-001/);
  });

  it('accepts a case variant on add (MEAS-10c) and still refuses the identical name', () => {
    const s = SchemaState.fromColumns(sales, 'import');
    s.add({ name: 'SALES', qsType: QsType.STRING, origin: 'calculated' }, 'create-1');
    expect(s.names()).toEqual(['Sales', 'units', 'SALES']);
    try {
      s.add({ name: 'SALES', qsType: QsType.STRING, origin: 'calculated' }, 'create-2');
      throw new Error('expected a refusal');
    } catch (e) {
      const r = e as StepRefusal;
      expect(r).toBeInstanceOf(StepRefusal);
      expect(r.ruleId).toBe('CFQ-DATAPREP-003');
      expect(r.column).toBe('SALES');
    }
  });

  it('accepts two case-variant input columns at construction', () => {
    const s = SchemaState.fromColumns(
      [
        { name: 'A', qsType: QsType.STRING },
        { name: 'a', qsType: QsType.STRING },
      ],
      'import',
    );
    expect(s.names()).toEqual(['A', 'a']);
  });

  it('accepts a rename to a case variant of another column and refuses a rename to the identical name', () => {
    const s = SchemaState.fromColumns(sales, 'import');
    s.rename('units', 'sales', 'rename-1');
    expect(s.names()).toEqual(['Sales', 'sales']);
    expect(() => s.rename('sales', 'Sales', 'rename-2')).toThrow(/CFQ-DATAPREP-003/);
  });

  it('lets a column change only its own letter case', () => {
    const s = SchemaState.fromColumns(sales, 'import');
    s.rename('units', 'Units', 'rename-1');
    expect(s.names()).toEqual(['Sales', 'Units']);
  });

  it('clone keeps the dropped and pending projection state independent (MEAS-1)', () => {
    const s = SchemaState.fromColumns(sales, 'import');
    s.project(['Sales', 'Qty'], 'project-0', 0);
    const c = s.clone();
    expect(c.firstPending()).toEqual({ name: 'Qty', step: 'project-0', index: 0 });
    c.rename('units', 'Qty', 'rename-1');
    expect(c.names()).toEqual(['Sales', 'Qty']);
    expect(c.firstPending()).toBeUndefined();
    expect(s.firstPending()).toEqual({ name: 'Qty', step: 'project-0', index: 0 });
    expect(s.names()).toEqual(['Sales']);
  });

  it('a pending name carries the index of the projection that listed it', () => {
    const s = SchemaState.fromColumns(sales, 'import');
    s.project(['Sales', 'Qty'], 'project-3', 3);
    expect(s.firstPending()).toMatchObject({ step: 'project-3', index: 3 });
  });

  it('a rename onto a pending name that a created column took is refused with 003, and the created column stays', () => {
    const s = SchemaState.fromColumns(sales, 'import');
    s.project(['Sales', 'Qty'], 'project-0', 0);
    s.add({ name: 'Qty', qsType: QsType.DECIMAL, origin: 'calculated', columnId: 'q' }, 'create-1');
    expect(s.firstPending()).toBeUndefined();
    expect(() => s.rename('units', 'Qty', 'rename-2')).toThrow(/CFQ-DATAPREP-003/);
    expect(s.get('Qty')).toMatchObject({ origin: 'calculated', qsType: QsType.DECIMAL });
    expect(s.names()).toEqual(['Sales', 'Qty']);
  });

  it('a second projection drops the pending names it leaves out, keepOnly too', () => {
    const s = SchemaState.fromColumns(sales, 'import');
    s.project(['Sales', 'Qty'], 'project-0', 0);
    s.project(['Sales'], 'project-1', 1);
    expect(s.firstPending()).toBeUndefined();
    expect(() => s.rename('units', 'Qty', 'rename-2')).toThrow(/CFQ-DATAPREP-001/);
    expect(s.names()).toEqual(['Sales']);
    const k = SchemaState.fromColumns(sales, 'import');
    k.project(['Sales', 'Qty'], 'project-0', 0);
    k.keepOnly(['Sales']);
    expect(k.firstPending()).toBeUndefined();
  });

  it('a dropped column renamed to a name no projection listed is refused with 001 and a message that names the model', () => {
    const s = SchemaState.fromColumns(sales, 'import');
    s.project(['Sales', 'Qty'], 'project-0', 0);
    expect(() => s.rename('units', 'Other', 'rename-1')).toThrow(/one direct rename/);
  });
});
