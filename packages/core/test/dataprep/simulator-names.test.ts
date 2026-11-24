// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QsType } from '../../src';
import { DataPrepSimulator } from '../../src/dataprep/simulator';
import { DataPrepV2 } from '../../src/dataprep/v2/dataprep-v2';

const input = {
  name: 't',
  columns: [
    { name: 'Sales', qsType: QsType.DECIMAL },
    { name: 'units', qsType: QsType.INTEGER },
  ],
};

describe('column names are compared byte for byte, for lookups and for duplicates (MEAS-10c)', () => {
  it('a lookup by another case is an unknown column', () => {
    const r = new DataPrepSimulator().run(
      input,
      DataPrepV2.builder().rename('sales', 'x').toDataPrep(),
    );
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-001' });
  });
  it('a rename to a case-variant of an existing name is accepted', () => {
    const r = new DataPrepSimulator().run(
      input,
      DataPrepV2.builder().rename('units', 'sales').toDataPrep(),
    );
    expect(r.findings).toEqual([]);
    expect(r.schema.map((c) => c.name)).toEqual(['Sales', 'sales']);
  });
  it('an input table with two case-variant names is accepted at import', () => {
    const r = new DataPrepSimulator().run(
      {
        name: 't',
        columns: [
          { name: 'A', qsType: QsType.STRING },
          { name: 'a', qsType: QsType.STRING },
        ],
      },
      DataPrepV2.builder().toDataPrep(),
    );
    expect(r.findings).toEqual([]);
    expect(r.schema.map((c) => c.name)).toEqual(['A', 'a']);
  });
  it('an input table with the same name twice is refused at import', () => {
    const r = new DataPrepSimulator().run(
      {
        name: 't',
        columns: [
          { name: 'a', qsType: QsType.STRING },
          { name: 'a', qsType: QsType.STRING },
        ],
      },
      DataPrepV2.builder().toDataPrep(),
    );
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-003', path: 'dataprep/chain' });
  });
});
