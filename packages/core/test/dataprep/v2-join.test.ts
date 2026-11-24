// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QsType } from '../../src';
import { DataPrepV2 } from '../../src/dataprep/v2/dataprep-v2';
import { JoinType } from '../../src/dataprep/v2/join';
import { ON_CLAUSE_MAX, renderOnClause } from '../../src/dataprep/v2/logical-table-map';

const lookup = {
  name: 'lookup',
  columns: [
    { name: 'lookup_key', qsType: QsType.STRING },
    { name: 'units', qsType: QsType.INTEGER },
  ],
};
const side = { physicalTableId: 'lookup', table: lookup };
const keys = [{ left: 'region_key', right: 'lookup_key' }];

describe('DataPrepV2Builder.join', () => {
  it('records the join with its type and conditions', () => {
    const prep = DataPrepV2.builder().join(side, JoinType.LEFT, keys).toDataPrep();
    expect(prep.joins).toEqual([{ right: side, joinType: JoinType.LEFT, on: keys }]);
  });

  it('refuses an unknown join type, an empty on list and a bad physical table id', () => {
    const pair = [{ left: 'a', right: 'b' }];
    expect(() => DataPrepV2.builder().join(side, 'CROSS' as never, pair)).toThrow(
      /CFQ-DATAPREP-005.*CROSS/,
    );
    expect(() => DataPrepV2.builder().join(side, JoinType.LEFT, [])).toThrow(
      /CFQ-DATAPREP-005.*at least one/,
    );
    const bad = { physicalTableId: 'look up', table: lookup };
    expect(() => DataPrepV2.builder().join(bad, JoinType.LEFT, pair)).toThrow(/CFQ-DATAPREP-004/);
    const forged = new DataPrepV2([], [{ right: side, joinType: 'CROSS' as never, on: pair }]);
    expect(() => forged.toLogicalTableMap('sales', ['a'])).toThrow(/CFQ-DATAPREP-005.*CROSS/);
  });

  it('refuses an ON clause over 512 characters once rendered', () => {
    const on = Array.from({ length: 20 }, (_, i) => ({
      left: `left_column_number_${i}_x`,
      right: `right_column_number_${i}_y`,
    }));
    expect(renderOnClause(on.slice(0, 2), {})).toBe(
      '{left_column_number_0_x} = {right_column_number_0_y} AND ' +
        '{left_column_number_1_x} = {right_column_number_1_y}',
    );
    expect(() => DataPrepV2.builder().join(side, JoinType.LEFT, on)).toThrow(
      new RegExp(`CFQ-DATAPREP-005.*${ON_CLAUSE_MAX}`),
    );
  });

  it('refuses a right side whose prep carries joins of its own', () => {
    const other = { physicalTableId: 'other', table: lookup };
    const nested = DataPrepV2.builder()
      .join(other, JoinType.LEFT, [{ left: 'units', right: 'units' }])
      .toDataPrep();
    expect(() => DataPrepV2.builder().join({ ...side, prep: nested }, JoinType.LEFT, keys)).toThrow(
      /CFQ-DATAPREP-005.*joins of its own/,
    );
  });
});
