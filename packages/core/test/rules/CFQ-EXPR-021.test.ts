// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ExpressionValidator } from '../../src/expr';
import { CFQ_DATASET_007 } from '../../src/rules/dataset/CFQ-DATASET-007';
import { CFQ_EXPR_021 } from '../../src/rules/expr/CFQ-EXPR-021';
import { RuleSeverity } from '../../src/types';
import { create, filter, logical, physical } from './dataset-fixtures';
import { ResourceType, ctx } from './fixtures';

const run = (
  transforms: unknown[],
  extra: { [key: string]: unknown } = {},
  resourceType: ResourceType = ResourceType.DATA_SET,
) =>
  CFQ_EXPR_021.check(
    ctx(
      {
        Name: 'Orders',
        PhysicalTableMap: physical('p1', [
          ['region', 'STRING'],
          ['amount', 'DECIMAL'],
        ]),
        LogicalTableMap: logical('l1', { PhysicalTableId: 'p1' }, transforms),
        ...extra,
      },
      { resourceType },
    ),
  );

describe('CFQ-EXPR-021 dataset transform expressions validate, row-level only', () => {
  test('must-flag: an aggregate in a created column', () => {
    const f = run([create([['Total', 'sum({amount})']])]);
    expect(f).toEqual([
      expect.objectContaining({
        path: '/LogicalTableMap/l1/DataTransforms/0/CreateColumnsOperation/Columns/0/Expression',
        message:
          "created column 'Total': Aggregate or window function 'sum(' is not allowed in a row-level expression",
      }),
    ]);
  });

  test('must-flag: a syntax error in a filter', () =>
    expect(run([filter('{amount} > ')])[0].path).toBe(
      '/LogicalTableMap/l1/DataTransforms/0/FilterOperation/ConditionExpression',
    ));

  test('must-flag: an And in a mixed case in a created column is no operator, and the finding names the case', () => {
    // AND is read all in upper case or all in lower case, so an And between two comparisons is a word where an operator should stand.
    const text = "ifelse({amount} > 0 And {amount} < 9, 'y', 'n')";
    expect(run([create([['Flag', text]])]).map((f) => f.message)).toEqual([
      `Unexpected 'And' at position ${text.indexOf('And')}: 'And' is a keyword only as 'AND' or 'and'; a column named And is written {And}`,
    ]);
    expect(run([create([['Flag', "ifelse({amount} > 0 and {amount} < 9, 'y', 'n')"]])])).toEqual(
      [],
    );
  });

  test('must-flag: a bare True or And is refused where the dataset holds a column of that name, and the braced form is the column', () => {
    // The service may read the bare word as the keyword, and a text it accepts must not silently mean something else here, so the
    // word is refused whatever the dataset holds and the finding names the fix: a column named True is written {True}.
    const columns = physical('p1', [
      ['flag', 'BOOLEAN'],
      ['True', 'BOOLEAN'],
      ['And', 'BOOLEAN'],
    ]);
    const note = (word: string): string =>
      `'${word}' is a keyword only as '${word.toUpperCase()}' or '${word.toLowerCase()}'; a column named ${word} is written {${word}}`;
    const runOn = (text: string) =>
      run([create([['Out', text]])], { PhysicalTableMap: columns }).map((f) => f.message);
    expect(runOn('{flag} = True')).toEqual([`Unexpected 'True' at position 9: ${note('True')}`]);
    for (const word of ['And', 'True']) {
      expect(runOn(word)).toEqual([`Unexpected '${word}' at position 0: ${note(word)}`]);
      expect(runOn(`{${word}}`)).toEqual([]);
    }
    expect(runOn('{flag} = {True}')).toEqual([]);
    expect(runOn('{flag} = true')).toEqual([]);
  });

  test('must-flag: an undeclared parameter is kept, no other rule reads a dataset', () => {
    const f = run([create([['Over', '{amount} * ${Missing}']])]);
    expect(f).toHaveLength(1);
    expect(f[0].message).toMatch(/^created column 'Over': .*Missing/);
  });

  test('must-not-flag: row-level functions', () =>
    expect(
      run([
        create([
          ['Upper', 'toUpper({region})'],
          ['Doubled', '{amount} * 2'],
        ]),
        filter('{amount} > 0'),
      ]),
    ).toEqual([]));

  test("must-not-flag: an unknown column is DATASET-007's finding", () =>
    expect(run([create([['X', '{nope} * 2']])])).toEqual([]));

  test('must-not-flag: a decimal dataset parameter is typed by its kind, not by its cardinality', () =>
    expect(
      run([create([['Over', '{amount} * ${Threshold}']])], {
        DatasetParameters: [
          { DecimalDatasetParameter: { Id: 'p1', Name: 'Threshold', ValueType: 'SINGLE_VALUED' } },
        ],
      }),
    ).toEqual([]));

  test('must-not-flag: a column made by an earlier transform is not typed as a number', () =>
    expect(
      run([create([['Stamp', 'now()']]), create([['Age', 'dateDiff({Stamp}, now())']])]),
    ).toEqual([]));

  test('must-flag: a type error on a created column, typed from the column that made it', () => {
    const f = run([
      create([['Doubled', '{amount} * 2']]),
      create([['Age', 'dateDiff({Doubled}, now())']]),
    ]);
    expect(f).toHaveLength(1);
    expect(f[0].path).toBe(
      '/LogicalTableMap/l1/DataTransforms/1/CreateColumnsOperation/Columns/0/Expression',
    );
    expect(f[0].message.startsWith("created column 'Age': ")).toBe(true);
  });

  test('must-not-flag: a column created in the same transform is not yet known to its sibling', () =>
    expect(
      run([
        create([
          ['Doubled', '{amount} * 2'],
          ['Age', 'dateDiff({Doubled}, now())'],
        ]),
      ]),
    ).toEqual([]));

  describe('a created column is typed once, where it is made, and carried while the transforms keep it', () => {
    const PARENT = { DataSetArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/parent' };
    const datasetCtx = (source: { [key: string]: unknown }, transforms: unknown[]) =>
      ctx(
        {
          Name: 'Orders',
          PhysicalTableMap: physical('p1', [
            ['region', 'STRING'],
            ['amount', 'DECIMAL'],
          ]),
          LogicalTableMap: logical('l1', source, transforms),
        },
        { resourceType: ResourceType.DATA_SET },
      );
    const onPhysical = (transforms: unknown[]) => datasetCtx({ PhysicalTableId: 'p1' }, transforms);
    const rename = (from: string, to: string) => ({
      RenameColumnOperation: { ColumnName: from, NewColumnName: to },
    });
    const cast = (column: string, to: string) => ({
      CastColumnTypeOperation: { ColumnName: column, NewColumnType: to },
    });

    test('must-not-flag: a table that reads a parent dataset has no sibling scope, so a created column is not typed against no columns', () =>
      expect(
        CFQ_EXPR_021.check(
          datasetCtx(PARENT, [create([['C', '{amount} * 2']]), filter('{C} > 0')]),
        ),
      ).toEqual([]));

    test('must-not-flag: a rename between making a column and using it does not retype the column', () =>
      expect(
        CFQ_EXPR_021.check(
          onPhysical([
            create([['Margin', '{amount} * 2']]),
            rename('amount', 'revenue'),
            filter('{Margin} > 0'),
          ]),
        ),
      ).toEqual([]));

    test('must-not-flag: a created column that was itself renamed keeps its type under the new name', () =>
      expect(
        CFQ_EXPR_021.check(
          onPhysical([
            create([['Margin', '{amount} * 2']]),
            rename('Margin', 'Profit'),
            filter('{Profit} > 0'),
          ]),
        ),
      ).toEqual([]));

    test('must-flag: a renamed created column is typed by what it was made from', () => {
      const f = CFQ_EXPR_021.check(
        onPhysical([
          create([['Margin', '{amount} * 2']]),
          rename('Margin', 'Profit'),
          create([['Age', 'dateDiff({Profit}, now())']]),
        ]),
      );
      expect(f).toHaveLength(1);
      expect(f[0].message.startsWith("created column 'Age': ")).toBe(true);
    });

    test('a created column that reads an unknown column is reported once, by the DATASET rules, not again where it is used', () => {
      const body = onPhysical([create([['X', '{nope} * 2']]), filter('{X} > 0')]);
      expect(CFQ_EXPR_021.check(body)).toEqual([]);
      const dataset = CFQ_DATASET_007.check(body);
      expect(dataset).toHaveLength(1);
      expect(dataset[0].path).toBe(
        '/LogicalTableMap/l1/DataTransforms/0/CreateColumnsOperation/Columns/0/Expression',
      );
    });

    test('a projection that drops a created column leaves its later use to the DATASET rules, once', () => {
      const body = onPhysical([
        create([['Margin', '{amount} * 2']]),
        { ProjectOperation: { ProjectedColumns: ['region', 'amount'] } },
        filter('{Margin} > 0'),
      ]);
      expect(CFQ_EXPR_021.check(body)).toEqual([]);
      const dataset = CFQ_DATASET_007.check(body);
      expect(dataset).toHaveLength(1);
      expect(dataset[0].path).toBe(
        '/LogicalTableMap/l1/DataTransforms/2/FilterOperation/ConditionExpression',
      );
    });

    test('a cast on a created column wins over the type it was made with, as the service applies the cast last', () => {
      const made = create([['Doubled', '{amount} * 2']]);
      const age = create([['Age', 'dateDiff({Doubled}, now())']]);
      expect(CFQ_EXPR_021.check(onPhysical([made, cast('Doubled', 'DATETIME'), age]))).toEqual([]);
      // the control: with no cast the column is a DECIMAL and the same use is refused
      expect(CFQ_EXPR_021.check(onPhysical([made, age]))).toHaveLength(1);
    });
  });

  describe('a malformed definition is skipped, never thrown on', () => {
    const valid = filter('{amount} > 0');
    const bad = filter('{amount} > ');

    test('a null transform before one that has an expression', () => {
      expect(run([null, valid])).toEqual([]);
      expect(run([null, bad]).map((x) => x.path)).toEqual([
        '/LogicalTableMap/l1/DataTransforms/1/FilterOperation/ConditionExpression',
      ]);
    });

    test('a null entry in Columns, and a Columns that is not a list', () => {
      expect(run([{ CreateColumnsOperation: { Columns: [null, 7] } }, valid])).toEqual([]);
      expect(run([{ CreateColumnsOperation: { Columns: 'x' } }, bad])).toHaveLength(1);
    });

    test('a null entry in InputColumns, and a created column whose Expression is not a string', () => {
      const body = {
        PhysicalTableMap: {
          p1: {
            RelationalTable: {
              DataSourceArn: 'arn:aws:quicksight:us-east-1:123456789012:datasource/ds',
              Schema: 'public',
              Name: 'p1',
              InputColumns: [null, { Id: 'amount', Name: 'amount', Type: 'DECIMAL' }],
            },
          },
        },
      };
      expect(
        run(
          [
            { CreateColumnsOperation: { Columns: [{ ColumnName: 'N', Expression: 42 }] } },
            create([['Over', '{amount} * 2']]),
            bad,
          ],
          body,
        ).map((x) => x.path),
      ).toEqual(['/LogicalTableMap/l1/DataTransforms/2/FilterOperation/ConditionExpression']);
    });

    test('a LogicalTableMap entry that is not an object, and a table naming a missing physical table', () => {
      expect(
        CFQ_EXPR_021.check(
          ctx(
            {
              Name: 'Orders',
              LogicalTableMap: {
                l1: null,
                l2: { Source: { PhysicalTableId: 'x' }, DataTransforms: [valid] },
              },
            },
            { resourceType: ResourceType.DATA_SET },
          ),
        ),
      ).toEqual([]);
    });
  });

  test('the severity of a validator finding is kept', () => {
    const spy = jest.spyOn(ExpressionValidator.prototype, 'validate').mockReturnValue([
      {
        ruleId: 'CFQ-EXPR-009',
        severity: RuleSeverity.WARNING,
        path: '',
        message: 'Raw expression text is not verified against the function catalog',
      },
    ]);
    try {
      expect(run([filter('{amount} > 0')])).toEqual([
        expect.objectContaining({
          ruleId: 'CFQ-EXPR-021',
          severity: RuleSeverity.WARNING,
          message: 'filter: Raw expression text is not verified against the function catalog',
        }),
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  test('a Dashboard context yields nothing, even over a body that carries logical tables', () => {
    expect(run([create([['Total', 'sum({amount})']])], {}, ResourceType.DASHBOARD)).toEqual([]);
    expect(CFQ_EXPR_021.check(ctx({ Sheets: [] }))).toEqual([]);
  });
});
