// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CategoryFilterMatchOperator, FilterNullOption } from '../../src/generated';
import { ColumnType, DataRole, FormatHint, Semantic } from '../../src/builders/field-ref';
import {
  DatasetDefinition,
  DECLARABLE_PARAMETER_NAME,
  FILTER_CONTROLS_FOR_TYPE,
  FilterControlType,
  FilterSpec,
  FilterType,
  validateFilterSpec,
} from '../../src/builders/dataset-definition';
import { ParameterControlType, ParameterType } from '../../src/builders/parameter-ref';
import { BinaryOp, BinaryOperator, Field, Fn, Lit, Raw } from '../../src/expr';
import { QsType } from '../../src/types';

function sales(): DatasetDefinition {
  return new DatasetDefinition({ name: 'Sales', title: 'Sales by day' })
    .column({
      name: 'order_date',
      columnType: ColumnType.DATETIME,
      friendlyName: 'Order Date',
      dataRole: DataRole.DIMENSION,
      description: 'Day of the order',
    })
    .column({
      name: 'cost',
      columnType: ColumnType.DECIMAL,
      friendlyName: 'Ad Spend',
      dataRole: DataRole.MEASURE,
      description: 'Spend',
      format: FormatHint.CURRENCY,
    })
    .column({
      name: 'brand',
      columnType: ColumnType.STRING,
      friendlyName: 'Brand',
      dataRole: DataRole.DIMENSION,
      description: 'Brand',
    });
}

test('field() resolves raw, friendly and snake-cased friendly names, carries the raw name as the reference, and refuses unknowns', () => {
  const ds = sales();
  expect(ds.field('cost').name).toBe('cost'); // the reference is the raw column name the dataset outputs; 'Ad Spend' is a label
  expect(ds.field('cost').reference()).toBe('{cost}');
  expect(ds.field('Ad Spend').rawName).toBe('cost'); // a friendly name still finds the column, as a lookup key
  expect(ds.field('ad_spend').formatHint).toBe(FormatHint.CURRENCY);
  expect(ds.field('order_date').isDate()).toBe(true);
  expect(ds.field('cost').datasetSource).toBe('Sales');
  expect(ds.hasField('nope')).toBe(false);
  expect(() => ds.field('nope')).toThrow(
    /Dataset 'Sales' has no column 'nope'. Known columns: \["brand","cost","order_date"/,
  );
  expect(ds.identifier).toBe('Sales');
});

test('calculatedField renders the Expr, keeps explain and latex, and is reachable as a field under its name', () => {
  const ds = sales().calculatedField(
    'cpc',
    new BinaryOp(BinaryOperator.DIV, Fn.sum(new Field('cost')), Fn.sum(new Field('Clicks'))),
    { friendlyName: 'Cost per Click', format: FormatHint.CURRENCY, columnType: ColumnType.DECIMAL },
  );
  const spec = ds.toSpec();
  expect(spec.calculatedFields[0]).toMatchObject({
    name: 'cpc',
    expression: '(sum({cost}) / sum({Clicks}))', // an arithmetic BinaryOp always carries its own parentheses
    friendlyName: 'Cost per Click',
    format: 'currency',
    columnType: 'DECIMAL',
  });
  expect(
    typeof spec.calculatedFields[0].latex === 'string' ||
      spec.calculatedFields[0].latex === undefined,
  ).toBe(true);
  expect(ds.field('cpc').name).toBe('cpc'); // a calculated field is referenced by its name; 'Cost per Click' is its label
  expect(ds.field('Cost per Click').rawName).toBe('cpc');
  expect(ds.field('cpc').dataRole).toBe(DataRole.MEASURE);
});

test('checkCalculatedFieldReferences refuses a reference the dataset cannot resolve, naming the field', () => {
  const ds = sales()
    .calculatedField(
      'bad',
      new BinaryOp(BinaryOperator.ADD, new Field('cost'), new Field('Missing')),
      {
        friendlyName: 'Bad',
      },
    )
    .calculatedField(
      'chained',
      new BinaryOp(BinaryOperator.MUL, new Field('bad'), Lit.numValue(2)),
      {
        friendlyName: 'Chained',
      },
    ); // 'chained' reads {bad} by name, which resolves
  expect(() => ds.checkCalculatedFieldReferences()).toThrow(
    /Dataset 'Sales': 1 calculated field\(s\) read a reference the dataset cannot resolve: 'bad' reads \{Missing\}/,
  );
  expect(() =>
    sales()
      .calculatedField('ok', new Field('cost'), { friendlyName: 'OK' })
      .checkCalculatedFieldReferences(),
  ).not.toThrow();
  // a friendly name does not resolve: it is a label, and the dataset outputs no column of that name
  expect(() =>
    sales()
      .calculatedField('a', new Field('Ad Spend'), { friendlyName: 'A' })
      .checkCalculatedFieldReferences(),
  ).toThrow(/'a' reads \{Ad Spend\}/);
  expect(() =>
    sales()
      .calculatedField('a', new Field('cost'), { friendlyName: 'A' })
      .calculatedField('b', new Field('A'), { friendlyName: 'B' })
      .checkCalculatedFieldReferences(),
  ).toThrow(/'b' reads \{A\}/);
});

test('checkCalculatedFieldReferences reads each reference by the name it spells, writes that name escaped in its refusal, and reads no reference inside a comment', () => {
  // This library writes a closing brace inside a name as \}.
  const withOdd = sales().column({
    name: 'a}b',
    columnType: ColumnType.STRING,
    friendlyName: 'Odd',
    dataRole: DataRole.DIMENSION,
    description: 'd',
  });
  expect(() =>
    withOdd
      .calculatedField('ok', new Field('a}b'), { friendlyName: 'OK' })
      .checkCalculatedFieldReferences(),
  ).not.toThrow();
  expect(() =>
    sales()
      .calculatedField('bad', new Field('a}b'), { friendlyName: 'Bad' })
      .checkCalculatedFieldReferences(),
  ).toThrow(
    "Dataset 'Sales': 1 calculated field(s) read a reference the dataset cannot resolve: 'bad' reads {a\\}b}.",
  );
  // A comment is not code: a reference named only inside one is not read.
  for (const text of ['{cost} // {Missing}', '{cost} /* was {Missing} */']) {
    expect(() =>
      sales()
        .calculatedField('c', new Raw(text), { friendlyName: 'C' })
        .checkCalculatedFieldReferences(),
    ).not.toThrow();
  }
});

test('columnSchemas() is the shape type inference reads, by raw name; columnsFromSchema() ingests a TableSchema, any non-empty name', () => {
  expect(sales().columnSchemas()).toEqual([
    { name: 'order_date', qsType: QsType.DATETIME, description: 'Day of the order' },
    { name: 'cost', qsType: QsType.DECIMAL, description: 'Spend' },
    { name: 'brand', qsType: QsType.STRING, description: 'Brand' },
  ]); // ColumnSchema.qsType; the names are the dataset's output names
  const ds = new DatasetDefinition({ name: 'Orders' }).columnsFromSchema(
    {
      name: 'orders',
      columns: [
        { name: 'qty', qsType: QsType.INTEGER },
        { name: 'sku', qsType: QsType.STRING, description: 'Stock unit' },
      ],
    },
    { qty: DataRole.DIMENSION },
  );
  expect(ds.toSpec().columns).toEqual([
    {
      name: 'qty',
      columnType: ColumnType.INTEGER,
      friendlyName: 'qty',
      dataRole: DataRole.DIMENSION,
      description: 'qty',
    },
    {
      name: 'sku',
      columnType: ColumnType.STRING,
      friendlyName: 'sku',
      dataRole: DataRole.DIMENSION,
      description: 'Stock unit',
    },
  ]);
  expect(() =>
    new DatasetDefinition({ name: 'X' }).columnsFromSchema({
      name: 't',
      columns: [{ name: 'j', qsType: QsType.JSON }],
    }),
  ).toThrow(/column 'j' has type JSON, which has no dashboard column type/);
  const golden = new DatasetDefinition({ name: 'G' }).columnsFromSchema({
    name: 'g',
    columns: [
      { name: 'ﬁll_pct', qsType: QsType.DECIMAL },
      { name: '📦_count', qsType: QsType.INTEGER },
      { name: 'Order Date', qsType: QsType.DATETIME },
    ],
  }); // ligature, emoji and a space in a name pass: only a non-empty name is required
  expect(golden.toSpec().columns.map((c) => c.name)).toEqual(['ﬁll_pct', '📦_count', 'Order Date']);
  expect(golden.field('ﬁll_pct').reference()).toBe('{ﬁll_pct}');
  expect(() =>
    new DatasetDefinition({ name: 'X' }).column({
      name: '  ',
      columnType: ColumnType.STRING,
      friendlyName: 'x',
      dataRole: DataRole.DIMENSION,
      description: 'd',
    }),
  ).toThrow(/column name must be non-empty/);
});

test('filters and parameters are recorded with their defaults and validated', () => {
  const ds = sales()
    .filterColumn({ column: 'brand', control: FilterControlType.DROPDOWN, title: 'Brand' })
    .filterTime({
      column: 'order_date',
      parameter: 'StartDate',
      defaultExpression: 'MAX({order_date})',
    })
    .filterRelativeDate({ column: 'order_date', relativeValue: 7 })
    .parameter({ name: 'Region', control: ParameterControlType.DROPDOWN, values: ['EU'] });
  const spec = ds.toSpec();
  expect(spec.filters[0]).toEqual({
    column: 'brand',
    filterType: FilterType.CATEGORY,
    control: FilterControlType.DROPDOWN,
    title: 'Brand',
    match: 'CONTAINS',
    multiSelect: true,
  });
  expect(spec.filters[1]).toEqual({
    column: 'order_date',
    filterType: FilterType.TIME,
    control: FilterControlType.DATE_TIME_PICKER,
    parameter: 'StartDate',
    defaultExpression: 'MAX({order_date})',
  });
  expect(spec.filters[2]).toEqual({
    column: 'order_date',
    filterType: FilterType.RELATIVE_DATE,
    relativeType: 'LAST',
    relativeValue: 7,
    granularity: 'DAY',
  });
  expect(spec.parameters[0]).toEqual({
    name: 'Region',
    control: ParameterControlType.DROPDOWN,
    values: ['EU'],
    paramType: ParameterType.STRING,
  });
  // a dataset parameter carries no multiSelect default of its own: the dataset and the dashboard resolve it the same way
  // (single, unless multiSelect is true), and the reference reads the resolved value
  expect(ds.param('Region').multiSelect).toBe(false);
  expect(ds.param('Region').expr()).toBe('${Region}');
  expect(() => ds.param('Nope')).toThrow(/No parameter named 'Nope'. Available: \["Region"\]/);
  expect(() => validateFilterSpec({ filterType: FilterType.CATEGORY })).toThrow(
    /requires either 'column', 'datasets', or 'orGroup'/,
  );
  expect(() => validateFilterSpec({ column: 'c', control: FilterControlType.DROPDOWN })).toThrow(
    /requires a 'title' for display/,
  );
  expect(() =>
    validateFilterSpec({ column: 'c', nullOption: FilterNullOption.ALL_VALUES }),
  ).toThrow(/nullOption is only supported on NumericRange filters/);
  expect(() => validateFilterSpec({ datasets: { A: 'x' }, nullLabels: { B: 'none' } })).toThrow(
    /nullLabels names datasets that are not keys of 'datasets': \["B"\]/,
  );
  expect(() => validateFilterSpec({ datasets: { A: 'x' }, nullLabels: { A: "it's" } })).toThrow(
    /must be non-empty and contain none of/,
  );
  expect(() => validateFilterSpec({ datasets: { A: 'x}y' } })).toThrow(
    /datasets\['A'\] = "x}y" must be a non-empty column name holding neither \{ nor \}/,
  );
  expect(() => validateFilterSpec({ datasets: { A: '' } })).toThrow(/must be a non-empty/);
  // A column name may carry spaces, quotes, ligatures and emoji: only the braces are refused.
  expect(() =>
    validateFilterSpec({ title: 'T', datasets: { A: 'Business Unit', B: "it's ünïcode" } }),
  ).not.toThrow();
  expect(() => validateFilterSpec({ column: 'c', sourceDataDate: true })).toThrow(
    /sourceDataDate filter requires 'parameter'/,
  );
  expect(() =>
    validateFilterSpec({ orGroup: 'g', filters: [{ column: 'a', parameter: 'P' }] }),
  ).toThrow(/sub-filter on column 'a' sets parameter 'P'/);
  expect(() =>
    sales().filterTime({
      column: 'order_date',
      parameter: 'P',
      defaultExpression: 'yesterday()',
    }),
  ).toThrow(/is not a rolling date/);
  // an incomplete spec is refused: a numeric value is never filled in, and a time filter with nothing to compare to is never dropped
  expect(() => validateFilterSpec({ column: 'n', filterType: FilterType.NUMERIC })).toThrow(
    /Numeric filter on 'n' needs numericValue or parameter/,
  );
  expect(() => validateFilterSpec({ column: 'd', filterType: FilterType.TIME })).toThrow(
    /Time filter on 'd' needs value or parameter/,
  );
  expect(() => sales().filterTime({ column: 'order_date' })).toThrow(
    /Time filter on 'order_date' needs value or parameter/,
  );
  expect(() =>
    validateFilterSpec({
      orGroup: 'g',
      filters: [{ column: 'qty', filterType: FilterType.NUMERIC }],
    }),
  ).toThrow(/OR group 'g': numeric sub-filter on column 'qty' needs numericValue/);
});

test('an OR sub-filter refuses the range-end members by name, as it refuses a parameter, and says which parameters the top-level TimeRange filter it sends the author to still has to bind', () => {
  // The advice is a top-level TimeRange filter, which binds both ends or neither, so a sub-filter that sets one end, or a default member
  // alone, is told what that filter binds as well; one that sets both ends has nothing to add.
  const advice = 'Put the range-end parameters on a top-level TimeRange filter';
  const bindOne = (missing: string) =>
    `, and bind ${missing} as well, since the two ends are one range`;
  const bindBoth =
    ', and bind rangeMinParameter and rangeMaxParameter, since the two ends are one range';
  const refusal = (member: string, value: string, rest: string) =>
    new Error(
      `OR group 'g': sub-filter on column 'a' sets ${member} '${value}', which no reader of a sub-filter uses. ${advice}${rest}.`,
    );
  for (const [member, rest] of [
    ['rangeMinParameter', bindOne('rangeMaxParameter')],
    ['rangeMaxParameter', bindOne('rangeMinParameter')],
    ['rangeMinDefaultExpression', bindBoth],
    ['rangeMaxDefaultExpression', bindBoth],
  ] as const) {
    const sub = { column: 'a', [member]: 'x' };
    expect(() => validateFilterSpec({ orGroup: 'g', filters: [sub] })).toThrow(
      refusal(member, 'x', rest),
    );
  }
  // A sub-filter that sets both ends is told the filter to put them on and nothing else.
  expect(() =>
    validateFilterSpec({
      orGroup: 'g',
      filters: [{ column: 'a', rangeMinParameter: 'StartDate', rangeMaxParameter: 'EndDate' }],
    }),
  ).toThrow(refusal('rangeMinParameter', 'StartDate', ''));
  expect(() =>
    validateFilterSpec({ orGroup: 'g', filters: [{ column: 'a', values: ['x'] }] }),
  ).not.toThrow();
});

test('a top-level OR group refuses a well-formed range-end pair, and a control, parameter, value or visuals beside it, in one refusal', () => {
  // An OR group is written as its sheet-level filter alone, so a pair bound beside it would declare both parameters and never
  // read them. The group's refusal comes before the kind and pair checks, so a well-formed pair meets it as a misplaced or
  // half-given member does; the next test pins the other members and kinds.
  const group: FilterSpec = {
    orGroup: 'g',
    filters: [{ column: 'a', values: ['x'] }],
    sheets: ['sales'],
  };
  const ends = {
    filterType: FilterType.TIME_RANGE,
    rangeMinParameter: 'StartDate',
    rangeMaxParameter: 'EndDate',
    rangeMinDefaultExpression: "addDateTime(-1, 'MM', truncDate('MM', now()))",
    rangeMaxDefaultExpression: "addDateTime(-1, 'SS', truncDate('MM', now()))",
  };
  expect(() => validateFilterSpec(group)).not.toThrow();
  // The spec sets all four members, and the refusal names all four at once.
  const refusal = new Error(
    "OR group 'g' cannot carry rangeMinParameter, rangeMaxParameter, rangeMinDefaultExpression, and rangeMaxDefaultExpression: an OR group is sheet-level, and these are per-filter settings that would be dropped",
  );
  expect(() => validateFilterSpec({ ...group, ...ends })).toThrow(refusal);
  // A column of its own changes nothing, and neither does the route through a dataset, where the caller's filterType replaces
  // the Category default of filterColumn.
  expect(() => validateFilterSpec({ ...group, ...ends, column: 'order_date' })).toThrow(refusal);
  expect(() => sales().filterColumn({ ...group, ...ends })).toThrow(refusal);
  // One rule, one refusal: a control, a parameter, visuals or a value on the Time or TimeRange kind beside the copied pair are named in
  // the same message, in that order and then the four members, so the author who removes what it names meets no second refusal for the
  // group.
  expect(() =>
    validateFilterSpec({ ...group, ...ends, control: FilterControlType.DATE_TIME_PICKER }),
  ).toThrow(
    new Error(
      "OR group 'g' cannot carry control, rangeMinParameter, rangeMaxParameter, rangeMinDefaultExpression, and rangeMaxDefaultExpression: an OR group is sheet-level, and these are per-filter settings that would be dropped",
    ),
  );
  expect(() =>
    validateFilterSpec({
      ...group,
      ...ends,
      visuals: ['visual-a'],
      value: '2026-01-01',
      parameter: 'P',
      control: FilterControlType.DATE_TIME_PICKER,
    }),
  ).toThrow(
    new Error(
      "OR group 'g' cannot carry control, parameter, visuals, value, rangeMinParameter, rangeMaxParameter, rangeMinDefaultExpression, and rangeMaxDefaultExpression: an OR group is sheet-level, and these are per-filter settings that would be dropped",
    ),
  );
});

test('a range-end member on an OR group is refused for the OR group first, whichever member it is and whatever the filter kind', () => {
  // No filterType lets an OR group carry a range end. A refusal for the kind would tell the author to set filterType and then meet the
  // OR group's refusal, so the structure is named first. Each of the four members has its own refusal, a half-given pair included, and a
  // spec that sets several is refused once, naming every one of them in the order of the four: the author who removes the member the
  // refusal names must not meet the next one.
  const group: FilterSpec = { orGroup: 'g', filters: [{ column: 'a', values: ['x'] }] };
  const several: Array<[Partial<FilterSpec>, string]> = [
    [
      { rangeMinParameter: 'StartDate', rangeMaxParameter: 'EndDate' },
      'rangeMinParameter and rangeMaxParameter',
    ],
    [
      { rangeMaxDefaultExpression: 'x', rangeMinDefaultExpression: 'x' },
      'rangeMinDefaultExpression and rangeMaxDefaultExpression',
    ],
    [
      { rangeMaxParameter: 'EndDate', rangeMinDefaultExpression: 'x' },
      'rangeMaxParameter and rangeMinDefaultExpression',
    ],
    [
      {
        rangeMaxDefaultExpression: 'x',
        rangeMinParameter: 'StartDate',
        rangeMaxParameter: 'EndDate',
      },
      'rangeMinParameter, rangeMaxParameter, and rangeMaxDefaultExpression',
    ],
    [
      {
        rangeMaxDefaultExpression: 'x',
        rangeMinDefaultExpression: 'x',
        rangeMaxParameter: 'EndDate',
        rangeMinParameter: 'StartDate',
      },
      'rangeMinParameter, rangeMaxParameter, rangeMinDefaultExpression, and rangeMaxDefaultExpression',
    ],
  ];
  for (const filterType of [undefined, ...Object.values(FilterType)]) {
    for (const member of [
      'rangeMinParameter',
      'rangeMaxParameter',
      'rangeMinDefaultExpression',
      'rangeMaxDefaultExpression',
    ] as const) {
      expect(() => validateFilterSpec({ ...group, filterType, [member]: 'x' })).toThrow(
        new Error(
          `OR group 'g' cannot carry ${member}: an OR group is sheet-level, and ${member} is a per-filter setting that would be dropped`,
        ),
      );
    }
    for (const [members, named] of several) {
      expect(() => validateFilterSpec({ ...group, filterType, ...members })).toThrow(
        new Error(
          `OR group 'g' cannot carry ${named}: an OR group is sheet-level, and these are per-filter settings that would be dropped`,
        ),
      );
    }
  }
});

describe('a range-end member on a multi-dataset filter is refused for the datasets first, whichever member it is and whatever the filter kind', () => {
  // A multi-dataset filter carries no range end under any filterType, so the refusal names the structure and every member the author
  // set, for each of the four. A refusal for the kind would tell the author to set a filterType and then meet this one.
  const mapped: FilterSpec = { datasets: { Orders: 'order_date' } };
  // A TimeRange filter is told the one rule. A filter of any other kind, the Category kind that no filterType stands for included, has
  // no time range to declare per dataset until it is a TimeRange filter, so its refusal states both rules: either change made first
  // would otherwise meet the other as the next refusal. A filter that carries a title is told to declare the single-dataset filter
  // without it, since the pair refuses a title. The two ends are one range, so a spec that sets one end, or a default member alone, is
  // also told which parameters the filter it declares still has to bind (`missing`, which is empty for a spec that sets both ends), and
  // a TimeRange filter that sets part of a pair may remove what it set instead.
  const refusal = (
    filterType: FilterType | undefined,
    members: string,
    count = 1,
    name = 'order_date',
    titled = false,
    missing = '',
  ) => {
    const untitled = titled ? ' without its title' : '';
    const bind = missing === '' ? '' : `, and bind ${missing}, since the two ends are one range`;
    const remove = `remove ${count === 1 ? 'it' : 'them'}`;
    return new Error(
      filterType === FilterType.TIME_RANGE
        ? `Multi-dataset filter '${name}': ${members} cannot be set with 'datasets'; ${missing === '' ? '' : `${remove}, or `}declare the parameter-bound time range as a single-dataset filter${untitled}${bind} (identical declarations across datasets share one group)`
        : `Multi-dataset filter '${name}': ${members} cannot be set with 'datasets', and only a TimeRange filter binds its range ends to parameters; ${remove}, or declare the parameter-bound time range as a single-dataset TimeRange filter${untitled}${bind} (identical declarations across datasets share one group)`,
    );
  };
  const bothParameters = 'rangeMinParameter and rangeMaxParameter';

  test('the two parameter members, one end alone or a whole pair', () => {
    for (const filterType of [undefined, ...Object.values(FilterType)]) {
      const spec: FilterSpec = { ...mapped, filterType };
      for (const [member, other] of [
        ['rangeMinParameter', 'rangeMaxParameter'],
        ['rangeMaxParameter', 'rangeMinParameter'],
      ] as const) {
        // one end alone: the filter it is sent to declare binds the other end as well
        expect(() => validateFilterSpec({ ...spec, [member]: 'x' })).toThrow(
          refusal(filterType, member, 1, 'order_date', false, `${other} as well`),
        );
      }
      // A whole pair is refused for both of its members at once.
      expect(() =>
        validateFilterSpec({
          ...spec,
          rangeMinParameter: 'StartDate',
          rangeMaxParameter: 'EndDate',
        }),
      ).toThrow(refusal(filterType, 'rangeMinParameter and rangeMaxParameter', 2));
    }
  });

  test('the two default members, which a kind would otherwise refuse first', () => {
    for (const filterType of [undefined, ...Object.values(FilterType)]) {
      for (const member of ['rangeMinDefaultExpression', 'rangeMaxDefaultExpression'] as const) {
        // a default member is read only with its parameter, so the filter it is sent to declare binds both
        expect(() => validateFilterSpec({ ...mapped, filterType, [member]: 'x' })).toThrow(
          refusal(filterType, member, 1, 'order_date', false, bothParameters),
        );
      }
    }
  });

  test('a spec that sets several members is refused once, naming every one of them in the order of the four', () => {
    // The pair with both defaults is the common input: the author who removes the member a refusal names must not meet the next one.
    // The last of each row is what the filter that the refusal sends the author to declare still has to bind.
    const several: Array<[Partial<FilterSpec>, string, string]> = [
      [{ rangeMaxParameter: 'EndDate', rangeMinParameter: 'StartDate' }, bothParameters, ''],
      [
        { rangeMaxDefaultExpression: 'x', rangeMinDefaultExpression: 'x' },
        'rangeMinDefaultExpression and rangeMaxDefaultExpression',
        bothParameters,
      ],
      [
        { rangeMinDefaultExpression: 'x', rangeMaxParameter: 'EndDate' },
        'rangeMaxParameter and rangeMinDefaultExpression',
        'rangeMinParameter as well',
      ],
      [
        {
          rangeMaxDefaultExpression: 'x',
          rangeMinParameter: 'StartDate',
          rangeMaxParameter: 'EndDate',
        },
        'rangeMinParameter, rangeMaxParameter, and rangeMaxDefaultExpression',
        '',
      ],
      [
        {
          rangeMaxDefaultExpression: 'x',
          rangeMinDefaultExpression: 'x',
          rangeMaxParameter: 'EndDate',
          rangeMinParameter: 'StartDate',
        },
        'rangeMinParameter, rangeMaxParameter, rangeMinDefaultExpression, and rangeMaxDefaultExpression',
        '',
      ],
    ];
    for (const filterType of [undefined, ...Object.values(FilterType)]) {
      for (const [members, named, missing] of several) {
        const count = Object.keys(members).length;
        expect(() => validateFilterSpec({ ...mapped, filterType, ...members })).toThrow(
          refusal(filterType, named, count, 'order_date', false, missing),
        );
        // With a title the filter is named by the title, whatever the datasets map.
        expect(() =>
          validateFilterSpec({
            datasets: { Orders: 'order_date', Returns: 'returned_on' },
            title: 'Day',
            filterType,
            ...members,
          }),
        ).toThrow(refusal(filterType, named, count, 'Day', true, missing));
      }
    }
  });

  test('a titled filter is told to declare the single-dataset filter without its title, which the pair would refuse', () => {
    // A multi-dataset filter must carry a title, and the pair takes none. The refusal asks for a single-dataset filter, so the author
    // who keeps the title meets the title refusal next: following the advice as written is what is accepted.
    const titled: FilterSpec = {
      filterType: FilterType.TIME_RANGE,
      datasets: { Orders: 'order_date', Returns: 'returned_on' },
      title: 'Day',
      rangeMinParameter: 'StartDate',
      rangeMaxParameter: 'EndDate',
    };
    expect(() => validateFilterSpec(titled)).toThrow(
      refusal(FilterType.TIME_RANGE, 'rangeMinParameter and rangeMaxParameter', 2, 'Day', true),
    );
    const perDataset: FilterSpec = {
      column: 'order_date',
      filterType: FilterType.TIME_RANGE,
      rangeMinParameter: 'StartDate',
      rangeMaxParameter: 'EndDate',
    };
    expect(() => validateFilterSpec({ ...perDataset, title: 'Day' })).toThrow(
      /cannot carry title: it writes no filter control/,
    );
    expect(() => validateFilterSpec(perDataset)).not.toThrow();
  });

  test('a pair on a multi-dataset filter with no title is refused for the pair, not first for the missing title', () => {
    // The title check asks for a title that the author would add and then drop when the pair is declared once per dataset, as this
    // refusal says to do, so the pair is refused first. Without a pair the same spec is still asked for its title.
    const untitled: FilterSpec = {
      filterType: FilterType.TIME_RANGE,
      datasets: { Orders: 'order_date', Returns: 'returned_on' },
    };
    expect(() => validateFilterSpec(untitled)).toThrow(
      new Error(
        `Multi-dataset filter over ["Orders","Returns"] requires a 'title': it names the unified column the datasets share`,
      ),
    );
    expect(() =>
      validateFilterSpec({
        ...untitled,
        rangeMinParameter: 'StartDate',
        rangeMaxParameter: 'EndDate',
      }),
    ).toThrow(refusal(FilterType.TIME_RANGE, 'rangeMinParameter and rangeMaxParameter', 2));
  });

  test('a mapped column that is empty does not leave the filter with no name', () => {
    // The check on the mapped columns runs after the range-end refusal, so the refusal meets an empty column and names the filter by
    // the generic phrase. (A map with no entry at all never gets here: it is refused before any other check.)
    expect(() =>
      validateFilterSpec({ datasets: { Orders: '' }, rangeMinParameter: 'StartDate' }),
    ).toThrow(
      refusal(undefined, 'rangeMinParameter', 1, '(no column)', false, 'rangeMaxParameter as well'),
    );
  });
});

test("a datasets map with no entry is refused first, where the filter is declared, in the words the build used, and an OR group's stray map is left alone", () => {
  // The dashboard build refused such a spec all along, but only when it reached the dataset that holds the filter, so a spec on a dataset
  // that no dashboard built was accepted and did nothing. The refusal is the first check, so a map with no entry is never named by a
  // phrase of a later refusal. A map of one empty name is another case: with a range-end member the range-end refusal names it by the
  // generic phrase (see the test above), and without one the check of its columns speaks.
  const refusal = new Error(
    "Multi-dataset filter requires 'datasets': the map is empty, so the filter reads no column of any dataset; map each dataset to its column (a filter over several datasets also needs a 'title'), or delete the filter",
  );
  expect(() => validateFilterSpec({ datasets: {} })).toThrow(refusal);
  for (const rest of [
    { rangeMinParameter: 'StartDate' },
    { filterType: FilterType.TIME_RANGE, parameter: 'x' },
    { filterType: FilterType.TIME_RANGE, value: '2026-01-01' },
    { column: 'order_date' },
    { title: 'Day' },
  ]) {
    expect(() => validateFilterSpec({ ...rest, datasets: {} })).toThrow(refusal);
  }
  // Each way of declaring a filter on a dataset reaches the check, so the spec is refused where it is written.
  expect(() => sales().filterColumn({ datasets: {} })).toThrow(refusal);
  expect(() => sales().filterTime({ datasets: {} })).toThrow(refusal);
  expect(() => sales().filterTimeRange({ datasets: {} })).toThrow(refusal);
  expect(() => sales().filterRelativeDate({ datasets: {} })).toThrow(refusal);
  expect(() => validateFilterSpec({ datasets: { Orders: '' } })).toThrow(
    /must be a non-empty column name/,
  );
  expect(() => validateFilterSpec({ datasets: { Orders: 'order_date' } })).not.toThrow();
  // An OR group is written as its sheet-level filter and reads no column of its map, in the validator or in any builder path (the next
  // test is about the validator, and filter-builder-orchestration.test.ts runs the builders over each of these specs), so a map beside
  // one, empty or not, is left alone.
  const group: FilterSpec = { orGroup: 'g', filters: [{ column: 'a', values: ['x'] }] };
  expect(() => validateFilterSpec({ ...group, datasets: {} })).not.toThrow();
});

test("an OR group's datasets map is read by no builder, and the validator asks nothing of it but the keys that nullLabels name: no title, column or brace is asked for", () => {
  const group: FilterSpec = { orGroup: 'g', filters: [{ column: 'a', values: ['x'] }] };
  const maps: Array<[string, Record<string, string>]> = [
    ['empty', {}],
    ['one dataset', { Orders: 'order_date' }],
    ['two datasets and no title', { Orders: 'order_date', Returns: 'returned_on' }],
    ['an empty column name', { Orders: '' }],
    ['a brace in a column name', { Orders: 'a}b' }],
  ];
  for (const [, datasets] of maps) {
    expect(() => validateFilterSpec({ ...group, datasets })).not.toThrow();
    // through the dataset, where a spec is declared
    expect(() => sales().filterColumn({ ...group, datasets })).not.toThrow();
    // a title changes nothing: the group never reads it either
    expect(() => validateFilterSpec({ ...group, datasets, title: 'Area' })).not.toThrow();
  }
  // The nullLabels of a group keep the checks they had: no builder reads a label of a group, and one that names no dataset of the map,
  // or is not a plain label, is still refused as before.
  expect(() =>
    validateFilterSpec({
      ...group,
      datasets: { Orders: 'order_date' },
      nullLabels: { Other: 'none' },
    }),
  ).toThrow(/nullLabels names datasets that are not keys of 'datasets': \["Other"\]/);
  // A spec that is no group keeps every one of these refusals.
  expect(() =>
    validateFilterSpec({ datasets: { Orders: 'order_date', Returns: 'returned_on' } }),
  ).toThrow(/requires a 'title'/);
  expect(() => validateFilterSpec({ datasets: { Orders: '' } })).toThrow(/must be a non-empty/);
});

test('a filter with an empty title is a filter with none: the pair takes it, a multi-dataset spec is named by its first column, and the spec its advice produces builds', () => {
  const pair: FilterSpec = {
    column: 'order_date',
    filterType: FilterType.TIME_RANGE,
    rangeMinParameter: 'StartDate',
    rangeMaxParameter: 'EndDate',
  };
  // One test of a title everywhere: the truthy one that validateStructure and filterLocator already used. A pair with an empty title has
  // none to drop, so it is no refusal, and a title that is a word still is.
  expect(() => validateFilterSpec({ ...pair, title: '' })).not.toThrow();
  expect(() => sales().filterTimeRange({ ...pair, title: '' })).not.toThrow();
  expect(() => validateFilterSpec({ ...pair, title: 'Order period' })).toThrow(
    /cannot carry title: it writes no filter control/,
  );
  // The hint of a TimeRange filter that binds a `parameter` does not ask to drop a title it has not got.
  expect(() =>
    validateFilterSpec({
      column: 'c',
      filterType: FilterType.TIME_RANGE,
      parameter: 'P',
      title: '',
    }),
  ).toThrow(/set rangeMinParameter and rangeMaxParameter$/);
  // A multi-dataset pair with an empty title is named by its first mapped column and told to declare a filter that carries no title:
  // the one it declares has none, and is not then refused for the empty one it keeps.
  const mapped: FilterSpec = {
    ...pair,
    column: undefined,
    title: '',
    datasets: { Orders: 'order_date', Returns: 'returned_on' },
  };
  expect(() => validateFilterSpec(mapped)).toThrow(
    new Error(
      "Multi-dataset filter 'order_date': rangeMinParameter and rangeMaxParameter cannot be set with 'datasets'; declare the parameter-bound time range as a single-dataset filter (identical declarations across datasets share one group)",
    ),
  );
});

test('an OR group declared through filterTime or filterTimeRange gets no default picker, so the refusal that says to drop its control is not met again, and a value on it is refused by name, never dropped', () => {
  // An OR group takes no control, since it is sheet-level. The picker that these helpers add when a spec gives none would make a group
  // that carries no control refuse itself for one, whatever its author dropped on the refusal's advice.
  const group: FilterSpec = { orGroup: 'g', filters: [{ column: 'a', values: ['x'] }] };
  const lastFilter = (d: DatasetDefinition) => d.toSpec().filters[d.toSpec().filters.length - 1];
  // filterTime forces the Time kind, which asks a filter for a value or a parameter. A group is written as its sheet-level filter alone
  // and has neither to give, so it is asked for neither: it is declared as it is, and no refusal names a column it has not got.
  expect(lastFilter(sales().filterTime(group)).control).toBeUndefined();
  expect(lastFilter(sales().filterTimeRange(group)).control).toBeUndefined();
  // A value would be dropped, so it is refused as the group's own setting, naming the group. Without the picker the helper once added
  // (which made the same call refuse for a control the author never wrote) nothing else would stop it, and it was accepted and dropped.
  const valueRefusal = new Error(
    "OR group 'g' cannot carry value: an OR group is sheet-level, and value is a per-filter setting that would be dropped",
  );
  expect(() => sales().filterTime({ ...group, value: '2026-01-01T00:00:00.000Z' })).toThrow(
    valueRefusal,
  );
  expect(() => sales().filterTimeRange({ ...group, value: '2026-01-01' })).toThrow(valueRefusal);
  // A control the spec carries is still refused, by name, and a filter that is no OR group still gets its picker.
  expect(() =>
    sales().filterTimeRange({ ...group, control: FilterControlType.DATE_TIME_PICKER }),
  ).toThrow(/OR group 'g' cannot carry control/);
  expect(
    lastFilter(sales().filterTimeRange({ column: 'order_date', title: 'Order date' })).control,
  ).toBe(FilterControlType.DATE_TIME_PICKER);
});

test('a brace in a mapped column, and a brace or a backslash in a null label, are refused with the reason that a filter spec takes plain names only', () => {
  // The expression writers can write each of these characters, so each refusal names the filter spec as the stricter side; the
  // whole message is pinned, its reason included.
  expect(() => validateFilterSpec({ datasets: { A: 'y{z' } })).toThrow(
    new Error(
      `datasets['A'] = "y{z" must be a non-empty column name holding neither { nor } (a filter spec takes plain column names only, although an expression can write a name that holds a brace)`,
    ),
  );
  expect(() => validateFilterSpec({ datasets: { A: 'x' }, nullLabels: { A: '{none}' } })).toThrow(
    new Error(
      `nullLabels['A'] = "{none}" must be non-empty and contain none of ' { } \\ (a filter spec takes plain labels only, although a string literal can hold each of them)`,
    ),
  );
  // JSON.stringify writes the label's one backslash doubled, and the list of refused characters holds one backslash.
  expect(() => validateFilterSpec({ datasets: { A: 'x' }, nullLabels: { A: 'C:\\temp' } })).toThrow(
    new Error(
      `nullLabels['A'] = "C:\\\\temp" must be non-empty and contain none of ' { } \\ (a filter spec takes plain labels only, although a string literal can hold each of them)`,
    ),
  );
});

test('lookup keys: raw names first, so a friendly name never shadows a raw name; two fields of one name are refused where the second is declared; an ambiguous label key is refused only when field() asks for it; addExternalCalculatedField checks raw names only', () => {
  // an earlier column labeled 'cost' must not claim the key of the column named cost
  const ds = new DatasetDefinition({ name: 'X' })
    .column({
      name: 'spend',
      columnType: ColumnType.DECIMAL,
      friendlyName: 'cost',
      dataRole: DataRole.MEASURE,
      description: 'd',
    })
    .column({
      name: 'cost',
      columnType: ColumnType.DECIMAL,
      friendlyName: 'Ad Spend',
      dataRole: DataRole.MEASURE,
      description: 'd',
    });
  expect(ds.field('cost').name).toBe('cost'); // the raw name wins, whatever the registration order; 'cost' stays spend's label
  expect(ds.field('spend').name).toBe('spend');
  expect(ds.field('Ad Spend').rawName).toBe('cost'); // a friendly name no raw name holds is still a key
  // two fields of one name are refused where the second is declared, not at the first field() call: the name is what a field is emitted under
  expect(() => sales().calculatedField('cost', new Field('cost'), { friendlyName: 'C' })).toThrow(
    /two fields are named 'cost'/,
  );
  // a label collision is not refused at declaration: friendlyName is a display label, and columnsFromSchema sets it to the raw name;
  // the key is ambiguous and field() refuses it when asked, naming the claimants, while each field stays reachable by its own name
  const labeled = sales().column({
    name: 'a',
    columnType: ColumnType.STRING,
    friendlyName: 'Brand',
    dataRole: DataRole.DIMENSION,
    description: 'd',
  });
  expect(labeled.field('a').name).toBe('a');
  expect(labeled.field('brand').name).toBe('brand');
  expect(() => labeled.field('Brand')).toThrow(
    /Dataset 'Sales': 'Brand' is ambiguous: it is the friendly name, or the snake-cased friendly name, of 'brand' and 'a'; name the field by its own name/,
  );
  expect(labeled.hasField('Brand')).toBe(false);
  expect(labeled.hasField('a')).toBe(true);
  const snaked = sales()
    .column({
      name: 'a',
      columnType: ColumnType.STRING,
      friendlyName: 'Net Sales',
      dataRole: DataRole.DIMENSION,
      description: 'd',
    })
    .column({
      name: 'b',
      columnType: ColumnType.STRING,
      friendlyName: 'net-sales',
      dataRole: DataRole.DIMENSION,
      description: 'd',
    });
  expect(snaked.field('Net Sales').name).toBe('a');
  expect(snaked.field('net-sales').name).toBe('b'); // the two friendly names differ, so each is a key of its own
  expect(() => snaked.field('net_sales')).toThrow(/'net_sales' is ambiguous: .* of 'a' and 'b'/); // their snake-cased forms collide: that one key is ambiguous
  const schema = new DatasetDefinition({ name: 'S' }).columnsFromSchema({
    name: 's',
    columns: [
      { name: 'Order Date', qsType: QsType.DATETIME },
      { name: 'order-date', qsType: QsType.STRING },
    ],
  }); // both snake-case to order_date and neither is a raw name: the schema is still accepted
  expect(schema.field('Order Date').name).toBe('Order Date');
  expect(schema.field('order-date').name).toBe('order-date');
  expect(() => schema.field('order_date')).toThrow(/'order_date' is ambiguous/);
  // addExternalCalculatedField checks RAW names only: a dashboard field named like a column's label is added, and its name holds the key
  const ext = sales().addExternalCalculatedField({
    name: 'Ad Spend',
    expression: '{cost}',
    friendlyName: 'External spend',
  });
  expect(ext.field('Ad Spend').name).toBe('Ad Spend');
  expect(ext.field('ad_spend').rawName).toBe('cost'); // the label's snake-cased form still finds the column
  const kept = sales().addExternalCalculatedField({
    name: 'cost',
    expression: '{goal}',
    friendlyName: 'Cost',
  }); // a raw name exists: skipped, the column stays
  expect(kept.field('cost').formatHint).toBe(FormatHint.CURRENCY);
});

test('a refused registration leaves the dataset as it was', () => {
  // the keys are checked over the existing fields plus the candidate before anything is pushed
  const ds = sales();
  expect(() =>
    ds.column({
      name: 'cost',
      columnType: ColumnType.DECIMAL,
      friendlyName: 'Again',
      dataRole: DataRole.MEASURE,
      description: 'd',
    }),
  ).toThrow(/column 'cost' is declared twice/);
  expect(() => ds.calculatedField('brand', new Field('cost'), { friendlyName: 'B' })).toThrow(
    /two fields are named 'brand'/,
  );
  expect(() =>
    ds.joinedColumn({
      name: 'cost',
      columnType: ColumnType.DECIMAL,
      friendlyName: 'cost',
      dataRole: DataRole.MEASURE,
      description: 'd',
    }),
  ).toThrow(/repeats the name of a column already declared/);
  const spec = ds.toSpec();
  expect(spec.columns.map((c) => c.name)).toEqual(['order_date', 'cost', 'brand']);
  expect(spec.calculatedFields).toEqual([]);
  expect(spec.joinedColumns).toEqual([]); // nothing of the refused three was pushed
  expect(ds.field('cost').formatHint).toBe(FormatHint.CURRENCY);
  expect(ds.hasField('nope')).toBe(false); // the map still builds, and the dataset is usable
});

test('a joined column is registered under its own output name and refuses a name a column already carries', () => {
  const ds = sales().joinedColumn({
    name: 'region_Orders',
    columnType: ColumnType.STRING,
    friendlyName: 'region_Orders',
    dataRole: DataRole.DIMENSION,
    description: 'd',
  });
  expect(ds.field('region_Orders').isJoined).toBe(true);
  expect(ds.columnSchemas().map((c) => c.name)).toEqual([
    'order_date',
    'cost',
    'brand',
    'region_Orders',
  ]); // once, under its own name
  expect(() =>
    sales().joinedColumn({
      name: 'cost',
      columnType: ColumnType.DECIMAL,
      friendlyName: 'cost',
      dataRole: DataRole.MEASURE,
      description: 'd',
    }),
  ).toThrow(/joined column 'cost' repeats the name of a column already declared/);
  expect(() =>
    ds.joinedColumn({
      name: 'region_Orders',
      columnType: ColumnType.STRING,
      friendlyName: 'r',
      dataRole: DataRole.DIMENSION,
      description: 'd',
    }),
  ).toThrow(/joined column 'region_Orders' repeats the name of a column already declared/);
});

test('a joined column needs a non-empty friendlyName and description, as a column does', () => {
  const joined = (friendlyName: string, description: string) =>
    sales().joinedColumn({
      name: 'region_Orders',
      columnType: ColumnType.STRING,
      friendlyName,
      dataRole: DataRole.DIMENSION,
      description,
    });
  expect(() => joined('', 'd')).toThrow(
    /Dataset 'Sales': joined column 'region_Orders' needs a non-empty friendlyName and description/,
  );
  expect(() => joined('r', '  ')).toThrow(/joined column 'region_Orders' needs a non-empty/);
  expect(() => joined('r', 'd')).not.toThrow();
});

test('toSpec() refuses a dataset with no columns; exportFormulaTable lists only fields with latex', () => {
  expect(() => new DatasetDefinition({ name: 'Empty' }).toSpec()).toThrow(
    /Dataset 'Empty' requires at least one column/,
  );
  const entries = sales()
    .calculatedField('r', new Field('Ad Spend'), {
      friendlyName: 'R',
      format: FormatHint.CURRENCY,
      description: 'd',
    })
    .exportFormulaTable();
  expect(entries.every((r) => typeof r.latex === 'string' && r.latex.length > 0)).toBe(true);
});

test('clone() is a deep copy of every member: equal by value, nothing shared by reference, a mutation of the clone reaches nothing', () => {
  // one of every member kind, each with a nested array or map, so a shallow element copy would be caught
  const a = sales()
    .column({
      name: 'sku',
      columnType: ColumnType.STRING,
      friendlyName: 'SKU',
      dataRole: DataRole.DIMENSION,
      description: 'd',
      synonyms: ['item'],
    })
    .joinedColumn({
      name: 'region_Sales',
      columnType: ColumnType.STRING,
      friendlyName: 'region',
      dataRole: DataRole.DIMENSION,
      description: 'd',
      synonyms: ['area'],
    })
    .calculatedField(
      'cpc',
      new BinaryOp(BinaryOperator.DIV, Fn.sum(new Field('cost')), Lit.numValue(2)),
      { friendlyName: 'Cost per Click' },
    )
    .datasetCalculatedField(
      'spend2',
      new BinaryOp(BinaryOperator.MUL, new Field('cost'), Lit.numValue(2)),
      { friendlyName: 'Spend twice' },
    )
    .addExternalCalculatedField({ name: 'ext', expression: '{cost}', friendlyName: 'Ext' })
    .filterColumn({
      column: 'brand',
      control: FilterControlType.DROPDOWN,
      title: 'Brand',
      values: ['A'],
      sheets: ['sheet_a'],
    })
    .filterColumn({
      orGroup: 'g',
      filters: [{ column: 'brand', values: ['B'] }],
      datasets: { Sales: 'brand' },
      nullLabels: { Sales: 'none' },
    })
    .parameter({
      name: 'Region',
      control: ParameterControlType.DROPDOWN,
      values: ['EU'],
      defaultValues: ['EU'],
      sheets: ['sheet_a'],
    }) // values and valuesFrom are exclusive, so the nested arrays are the proof of the copy here
    .naReason('no clicks');
  const b = a.clone();
  const sa = a.toSpec();
  const sb = b.toSpec();
  expect(sb).toEqual(sa);
  expect(b.field('ext').name).toBe('ext'); // the external field came along
  // every object and array reachable from one spec is absent from the other: no member is shared by reference
  const reach = (o: unknown, seen: Set<object> = new Set()): Set<object> => {
    if (typeof o === 'object' && o !== null) {
      seen.add(o);
      Object.values(o).forEach((v) => reach(v, seen));
    }
    return seen;
  };
  const fromA = reach(sa);
  expect([...reach(sb)].filter((o) => fromA.has(o))).toEqual([]);
  // a mutation of the clone, at any depth, reaches nothing
  (sb.columns[3].synonyms as string[]).push('x');
  (sb.filters[1].filters as FilterSpec[]).push({ column: 'cost' });
  (sb.filters[1].datasets as Record<string, string>).Other = 'c';
  (sb.parameters[0].values as string[]).push('US');
  b.addExternalCalculatedField({ name: 'late', expression: '{cost}', friendlyName: 'Late' });
  const again = a.toSpec();
  expect(again.columns[3].synonyms).toEqual(['item']);
  expect(again.filters[1].filters).toHaveLength(1);
  expect(again.filters[1].datasets).toEqual({ Sales: 'brand' });
  expect(again.parameters[0].values).toEqual(['EU']);
  expect(b.hasField('late')).toBe(true);
  expect(a.hasField('late')).toBe(false);
});

test('filterTime and filterTimeRange take the date picker default unless visuals is set, and a TimeRange filter that binds a pair is the one exception', () => {
  const picker = FilterControlType.DATE_TIME_PICKER;
  const scoped = sales().filterTime({
    column: 'order_date',
    value: '2026-01-01',
    title: 'Day',
    visuals: ['v1'],
  });
  expect(scoped.toSpec().filters[0].control).toBeUndefined();
  const scopedRange = sales().filterTimeRange({
    column: 'order_date',
    title: 'Day',
    visuals: ['v1'],
  });
  expect(scopedRange.toSpec().filters[0].control).toBeUndefined();
  const unscoped = sales().filterTime({ column: 'order_date', value: '2026-01-01', title: 'Day' });
  expect(unscoped.toSpec().filters[0].control).toBe(picker);
  // A Time filter that binds one `parameter` and names visuals gets no default picker, as in 1.0.0. Its picker is opt-in: a
  // control the caller passes, which a filter that binds a parameter may carry beside visuals.
  const oneParameter = { column: 'order_date', parameter: 'StartDate', visuals: ['v1'] };
  expect(sales().filterTime(oneParameter).toSpec().filters[0].control).toBeUndefined();
  expect(
    sales()
      .filterTime({ ...oneParameter, control: picker })
      .toSpec().filters[0].control,
  ).toBe(picker);
  // A TimeRange filter that binds the two ends of a range writes no filter control: its pickers are parameter controls, so the
  // filter keeps its visuals and gets a picker for each end by default. `controlSheets: []` takes them off every sheet, from any
  // language, and `control: undefined` asks for none in TypeScript.
  const pair = {
    column: 'order_date',
    rangeMinParameter: 'StartDate',
    rangeMaxParameter: 'EndDate',
    visuals: ['v1'],
  };
  expect(sales().filterTimeRange(pair).toSpec().filters[0].control).toBe(picker);
  const optedOut = sales()
    .filterTimeRange({ ...pair, controlSheets: [] })
    .toSpec().filters[0];
  expect(optedOut.control).toBe(picker);
  expect(optedOut.controlSheets).toEqual([]);
  expect(
    sales()
      .filterTimeRange({ ...pair, control: undefined })
      .toSpec().filters[0].control,
  ).toBeUndefined();
  // A filter that binds no parameter and names visuals still refuses a control the caller passes, and the refusal says which
  // filter gets a default picker beside visuals.
  expect(() =>
    sales().filterTime({
      column: 'order_date',
      value: '2026-01-01',
      title: 'Day',
      visuals: ['v1'],
      control: picker,
    }),
  ).toThrow(
    new Error(
      "Filter on 'order_date': visuals and control cannot be set together; a filter control is written only for a filter that applies to every visual of its sheets. Drop the control or the visuals. (filterTime and filterTimeRange add their date picker control to a filter that names visuals only when it binds a range's two end parameters, which this one does not, so a control seen here was passed by the caller.)",
    ),
  );
  // A filter that maps its columns by dataset has no column of its own, so the refusal names it by its title or, with none, by the first
  // column it maps, as every other refusal does.
  const multi = { value: '2026-01-01', visuals: ['v1'], control: picker };
  expect(() =>
    sales().filterTime({
      ...multi,
      title: 'Day',
      datasets: { Orders: 'order_date', Returns: 'returned_on' },
    }),
  ).toThrow(/^Filter on 'Day': visuals and control cannot be set together/);
  expect(() => sales().filterTime({ ...multi, datasets: { Orders: 'order_date' } })).toThrow(
    /^Filter on 'order_date': visuals and control cannot be set together/,
  );
});

test('an OR sub-filter of any type but Category refuses match by name', () => {
  expect(() =>
    validateFilterSpec({
      orGroup: 'g',
      filters: [
        {
          column: 'qty',
          filterType: FilterType.NUMERIC,
          numericValue: 3,
          match: CategoryFilterMatchOperator.DOES_NOT_CONTAIN,
        },
      ],
    }),
  ).toThrow(/OR group 'g': sub-filter on column 'qty'.*sets match 'DOES_NOT_CONTAIN'/);
});

test('a parameter control is checked against the parameter type the filter kind makes', () => {
  // A NUMERIC or CATEGORY filter binds a STRING parameter: a date picker over it is refused.
  expect(() =>
    validateFilterSpec({
      column: 'n',
      filterType: FilterType.NUMERIC,
      parameter: 'P',
      control: FilterControlType.DATE_TIME_PICKER,
      title: 'N',
    }),
  ).toThrow(
    /Numeric filter on 'n' cannot bind a DATE_TIME_PICKER parameter control; one of: DROPDOWN, LIST/,
  );
  // A TIME filter binds a DATETIME parameter: a list over it is refused.
  expect(() =>
    validateFilterSpec({
      column: 'd',
      filterType: FilterType.TIME,
      parameter: 'P',
      control: FilterControlType.LIST,
      title: 'D',
    }),
  ).toThrow(/Time filter on 'd' cannot bind a LIST parameter control; one of: DATE_TIME_PICKER/);
  // Must-not-flag controls: the matching control per kind is admitted.
  expect(() =>
    validateFilterSpec({
      column: 'd',
      filterType: FilterType.TIME,
      parameter: 'P',
      control: FilterControlType.DATE_TIME_PICKER,
      title: 'D',
    }),
  ).not.toThrow();
  expect(() =>
    validateFilterSpec({ column: 'c', parameter: 'P', control: FilterControlType.DROPDOWN }),
  ).not.toThrow();
  expect(() =>
    validateFilterSpec({
      column: 'n',
      filterType: FilterType.NUMERIC,
      numericValue: 1,
      parameter: 'P',
      control: FilterControlType.LIST,
    }),
  ).not.toThrow();
});

test('a control the service does not accept for the filter kind is refused naming the admitted set', () => {
  expect(() =>
    validateFilterSpec({ column: 'c', control: FilterControlType.SLIDER, title: 'C' }),
  ).toThrow(/Category filter cannot carry a SLIDER control; one of: LIST, DROPDOWN/);
  expect(() =>
    validateFilterSpec({
      column: 'd',
      filterType: FilterType.TIME,
      value: 'x',
      control: FilterControlType.LIST,
      title: 'D',
    }),
  ).toThrow(/Time filter cannot carry a LIST control; one of: DATE_TIME_PICKER/);
  // Every table entry is admitted for its own kind.
  for (const [kind, controls] of Object.entries(FILTER_CONTROLS_FOR_TYPE)) {
    for (const control of controls) {
      const filterType = kind as FilterType;
      const spec: FilterSpec = {
        column: 'c',
        filterType,
        control,
        title: 'C',
        ...(filterType === FilterType.TIME ? { value: '2026-01-01' } : {}),
        ...(filterType === FilterType.NUMERIC ? { numericValue: 1 } : {}),
        ...(filterType === FilterType.RELATIVE_DATE ? { relativeValue: 1 } : {}),
        ...(filterType === FilterType.NUMERIC || filterType === FilterType.NUMERIC_RANGE
          ? { rangeMin: 0, rangeMax: 10 }
          : {}),
      };
      expect(() => validateFilterSpec(spec)).not.toThrow();
    }
  }
});

test('a TimeRange filter takes no parameter and no value, and an OR group takes no control, parameter, visuals or Time or TimeRange value', () => {
  expect(() =>
    validateFilterSpec({ column: 'c', filterType: FilterType.TIME_RANGE, parameter: 'P' }),
  ).toThrow(/TimeRange filter on 'c' cannot carry a parameter/);
  expect(() =>
    validateFilterSpec({ column: 'c', filterType: FilterType.TIME_RANGE, value: '2026-01-01' }),
  ).toThrow(/TimeRange filter on 'c' cannot carry a value/);
  expect(() =>
    validateFilterSpec({
      column: 'c',
      filterType: FilterType.RELATIVE_DATE,
      relativeValue: 1,
      parameter: 'P',
    }),
  ).toThrow(/RelativeDate filter on 'c' cannot carry a parameter/);
  const group: FilterSpec = { orGroup: 'g', filters: [{ column: 'a', values: ['x'] }] };
  expect(() => validateFilterSpec(group)).not.toThrow();
  expect(() =>
    validateFilterSpec({ ...group, control: FilterControlType.LIST, title: 'T' }),
  ).toThrow(/OR group 'g' cannot carry control/);
  expect(() => validateFilterSpec({ ...group, parameter: 'P' })).toThrow(
    /OR group 'g' cannot carry parameter/,
  );
  expect(() => validateFilterSpec({ ...group, visuals: ['v'] })).toThrow(
    /OR group 'g' cannot carry visuals/,
  );
  // A group refuses all of these in one message, in that order, and a value among them on the Time and TimeRange kinds: Time
  // carries one, TimeRange refuses one by name, and on a group it is the group's setting, not the kind's, so the refusal names
  // the structure.
  expect(() =>
    validateFilterSpec({
      ...group,
      filterType: FilterType.TIME_RANGE,
      control: FilterControlType.LIST,
      title: 'T',
      parameter: 'P',
      visuals: ['v'],
      value: '2026-01-01',
    }),
  ).toThrow(
    new Error(
      "OR group 'g' cannot carry control, parameter, visuals, and value: an OR group is sheet-level, and these are per-filter settings that would be dropped",
    ),
  );
  const valueRefusal = new Error(
    "OR group 'g' cannot carry value: an OR group is sheet-level, and value is a per-filter setting that would be dropped",
  );
  for (const filterType of [FilterType.TIME_RANGE, FilterType.TIME]) {
    expect(() => validateFilterSpec({ ...group, filterType, value: '2026-01-01' })).toThrow(
      valueRefusal,
    );
  }
  // On any other kind a top-level value on an OR group is accepted, and the group is built without it. The group below names no
  // kind, so it is checked as a Category group, the default.
  expect(() => validateFilterSpec({ ...group, value: '2026-01-01' })).not.toThrow();
  // A group is written as its sheet-level filter alone, so no kind asks it for a value, a parameter or a window of its own: each
  // refusal a kind makes for a spec that lacks one names a column, and a group has none.
  for (const filterType of [undefined, ...Object.values(FilterType)]) {
    expect(() => validateFilterSpec({ ...group, filterType })).not.toThrow();
  }
  // No refusal of a group, for any kind or setting, names it by `undefined`.
  for (const filterType of [undefined, ...Object.values(FilterType)]) {
    for (const setting of [
      { control: FilterControlType.LIST, title: 'T' },
      { parameter: 'P' },
      { visuals: ['v'] },
      { value: '2026-01-01' },
      { rangeMinParameter: 'StartDate' },
    ]) {
      let message = '';
      try {
        validateFilterSpec({ ...group, filterType, ...setting });
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).not.toContain('undefined');
    }
  }
  // A filter that maps its columns by dataset has no column either, and the refusal of what its kind needs names it as the others do.
  expect(() =>
    validateFilterSpec({ datasets: { Orders: 'order_date' }, filterType: FilterType.TIME }),
  ).toThrow(new Error("Time filter on 'order_date' needs value or parameter"));
  expect(() =>
    validateFilterSpec({
      datasets: { Orders: 'cost', Returns: 'cost' },
      title: 'Spend',
      filterType: FilterType.NUMERIC,
    }),
  ).toThrow(new Error("Numeric filter on 'Spend' needs numericValue or parameter"));
  expect(() =>
    validateFilterSpec({
      datasets: { Orders: 'order_date' },
      filterType: FilterType.RELATIVE_DATE,
    }),
  ).toThrow(new Error("Relative date filter on 'order_date' needs relativeValue"));
  expect(() =>
    validateFilterSpec({ datasets: { Orders: 'order_date' }, control: FilterControlType.DROPDOWN }),
  ).toThrow(
    new Error("Filter with control='Dropdown' requires a 'title' for display (column=order_date)"),
  );
});

test('a TimeRange filter binds range-end parameters both or neither, distinct, and only on a TimeRange filter', () => {
  const pair: FilterSpec = {
    column: 'order_date',
    filterType: FilterType.TIME_RANGE,
    rangeMinParameter: 'StartDate',
    rangeMaxParameter: 'EndDate',
  };
  // Both ends, each with a rolling-date default, a date picker and a visual scope, are one declaration. It takes no title: it writes
  // no filter control, and each end's date picker is titled by the declaration of its end or by its name.
  expect(() => validateFilterSpec(pair)).not.toThrow();
  expect(() =>
    validateFilterSpec({
      ...pair,
      rangeMinDefaultExpression: "addDateTime(-1, 'MM', truncDate('MM', now()))",
      rangeMaxDefaultExpression: "addDateTime(-1, 'SS', truncDate('MM', now()))",
      control: FilterControlType.DATE_TIME_PICKER,
      visuals: ['visual-a', 'visual-b'],
    }),
  ).not.toThrow();

  // Only a TimeRange filter binds range ends: every other kind refuses each of the four members, naming the member.
  const others: FilterSpec[] = [
    { column: 'c' },
    { column: 'c', filterType: FilterType.NUMERIC, numericValue: 1 },
    { column: 'c', filterType: FilterType.NUMERIC_RANGE, rangeMin: 0, rangeMax: 10 },
    { column: 'c', filterType: FilterType.TIME, value: '2026-01-01' },
    { column: 'c', filterType: FilterType.RELATIVE_DATE, relativeValue: 7 },
  ];
  // The author is sent to a TimeRange filter, which binds both ends or neither, so the refusal also says which parameters it still has
  // to bind: the other end for one end alone, both for a default member, which is read only with its parameter.
  for (const base of others) {
    expect(() => validateFilterSpec(base)).not.toThrow();
    const kind = base.filterType ?? FilterType.CATEGORY;
    for (const [member, bind] of [
      ['rangeMinParameter', '; bind rangeMaxParameter as well, since the two ends are one range'],
      ['rangeMaxParameter', '; bind rangeMinParameter as well, since the two ends are one range'],
      [
        'rangeMinDefaultExpression',
        '; bind rangeMinParameter and rangeMaxParameter, since the two ends are one range',
      ],
      [
        'rangeMaxDefaultExpression',
        '; bind rangeMinParameter and rangeMaxParameter, since the two ends are one range',
      ],
    ] as const) {
      const spec = { ...base, [member]: 'x' };
      expect(() => validateFilterSpec(spec)).toThrow(
        new Error(
          `A ${kind} filter on 'c' cannot carry ${member}: only a TimeRange filter binds its range ends to parameters${bind}`,
        ),
      );
    }
    // a whole pair has nothing left to bind
    expect(() =>
      validateFilterSpec({ ...base, rangeMinParameter: 'StartDate', rangeMaxParameter: 'EndDate' }),
    ).toThrow(
      new Error(
        `A ${kind} filter on 'c' cannot carry rangeMinParameter: only a TimeRange filter binds its range ends to parameters`,
      ),
    );
  }

  // A filter with neither a column nor a title is named by its first mapped column, by its OR group or, when its one mapped column is an
  // empty name, by a generic phrase, never by `undefined` or by nothing. (A map with no entry is refused before any of this: see the
  // test of that refusal.) None carries a range end under any kind, so each is refused for its structure and not for the Category kind
  // it defaults to. An OR group never reads a datasets map, so one that carries a stray map is refused as an OR group, once, whether the
  // map holds one dataset or several, and never as a multi-dataset filter that is then asked for a title.
  const subFilters = [{ column: 'a', values: ['x'] }];
  const unnamed: FilterSpec[] = [
    { datasets: { Orders: 'order_date' }, rangeMinParameter: 'StartDate' },
    { orGroup: 'g', filters: subFilters, rangeMinParameter: 'StartDate' },
    { datasets: { Orders: '' }, rangeMinParameter: 'StartDate' },
    {
      orGroup: 'g',
      filters: subFilters,
      datasets: { Orders: 'order_date' },
      rangeMinParameter: 'StartDate',
    },
    {
      orGroup: 'g',
      filters: subFilters,
      datasets: { Orders: 'order_date', Returns: 'returned_on' },
      rangeMinParameter: 'StartDate',
      rangeMaxParameter: 'EndDate',
    },
  ];
  const messages = unnamed.map((spec) => {
    try {
      validateFilterSpec(spec);
      return 'not refused';
    } catch (e) {
      return (e as Error).message;
    }
  });
  // (No filterType stands for the Category kind, so a multi-dataset spec here is told both rules.)
  expect(messages).toEqual([
    "Multi-dataset filter 'order_date': rangeMinParameter cannot be set with 'datasets', and only a TimeRange filter binds its range ends to parameters; remove it, or declare the parameter-bound time range as a single-dataset TimeRange filter, and bind rangeMaxParameter as well, since the two ends are one range (identical declarations across datasets share one group)",
    "OR group 'g' cannot carry rangeMinParameter: an OR group is sheet-level, and rangeMinParameter is a per-filter setting that would be dropped",
    "Multi-dataset filter '(no column)': rangeMinParameter cannot be set with 'datasets', and only a TimeRange filter binds its range ends to parameters; remove it, or declare the parameter-bound time range as a single-dataset TimeRange filter, and bind rangeMaxParameter as well, since the two ends are one range (identical declarations across datasets share one group)",
    "OR group 'g' cannot carry rangeMinParameter: an OR group is sheet-level, and rangeMinParameter is a per-filter setting that would be dropped",
    "OR group 'g' cannot carry rangeMinParameter and rangeMaxParameter: an OR group is sheet-level, and these are per-filter settings that would be dropped",
  ]);
  // The refusal of a parameter or a value on a TimeRange filter names the filter, so a filter that maps its columns by dataset and has
  // no column of its own is named by its title or its first mapped column, never `undefined`. An OR group never reaches it: the group
  // is refused for its own settings first, a TimeRange value included.
  for (const member of ['parameter', 'value'] as const) {
    const named = (name: string) =>
      new Error(
        `A TimeRange filter on '${name}' cannot carry a ${member}: a TIME_RANGE filter takes no parameter or value, and the viewer sets its range in the control`,
      );
    const mapped = { filterType: FilterType.TIME_RANGE, [member]: 'x' };
    expect(() =>
      validateFilterSpec({
        ...mapped,
        title: 'Day',
        datasets: { Orders: 'order_date', Returns: 'returned_on' },
      }),
    ).toThrow(named('Day'));
    expect(() => validateFilterSpec({ ...mapped, datasets: { Orders: 'order_date' } })).toThrow(
      named('order_date'),
    );
    // An empty title counts as none, as it does for the structure refusal: one locator names the filter wherever it is named.
    expect(() =>
      validateFilterSpec({ ...mapped, title: '', datasets: { Orders: 'order_date' } }),
    ).toThrow(named('order_date'));
    // A multi-dataset filter reads no column of its own, so a `column` beside its map names nothing.
    expect(() =>
      validateFilterSpec({ ...mapped, column: 'ignored', datasets: { Orders: 'order_date' } }),
    ).toThrow(named('order_date'));
    // A mapped column that is empty is refused for being empty before the parameter or the value is read, so no refusal of this
    // filter names it by `undefined` either.
    const empty = () => validateFilterSpec({ ...mapped, datasets: { Orders: '' } });
    expect(empty).toThrow(/^datasets\['Orders'\] = "" must be a non-empty column name/);
    expect(empty).not.toThrow(/undefined/);
  }

  // A filter that filterTimeRange has given its date picker carries a control, and a control needs a title: the author who drops the
  // value as told is told to give the filter one, or meets that refusal next. A filter that has a title is not.
  const valueRefusalOn = (name: string, rest = '') =>
    new Error(
      `A TimeRange filter on '${name}' cannot carry a value: a TIME_RANGE filter takes no parameter or value, and the viewer sets its range in the control${rest}`,
    );
  const titleHint = '. Drop the value and give the filter a title, which its control needs';
  expect(() => sales().filterTimeRange({ column: 'order_date', value: '2026-01-01' })).toThrow(
    valueRefusalOn('order_date', titleHint),
  );
  expect(() =>
    sales().filterTimeRange({ datasets: { Orders: 'order_date' }, value: '2026-01-01' }),
  ).toThrow(valueRefusalOn('order_date', titleHint));
  expect(() =>
    sales().filterTimeRange({ column: 'order_date', value: '2026-01-01', title: 'Order date' }),
  ).toThrow(valueRefusalOn('order_date'));
  // dropping the value and giving the title builds, which is the whole of what the hint asks
  expect(() =>
    sales().filterTimeRange({ column: 'order_date', title: 'Order date' }),
  ).not.toThrow();
  expect(() =>
    sales().filterTimeRange({ datasets: { Orders: 'order_date' }, title: 'Order date' }),
  ).not.toThrow();
  // the control that needs the title is named by its column too, never `undefined`
  expect(() => sales().filterTimeRange({ datasets: { Orders: 'order_date' } })).toThrow(
    new Error(
      "Filter with control='DateTimePicker' requires a 'title' for display (column=order_date)",
    ),
  );

  // The two ends are one range: one alone is refused, naming the member given and the one missing.
  expect(() =>
    validateFilterSpec({
      column: 'c',
      filterType: FilterType.TIME_RANGE,
      rangeMinParameter: 'StartDate',
    }),
  ).toThrow(
    /A TimeRange filter on 'c' binds rangeMinParameter without rangeMaxParameter: the two ends are one range, so bind both or neither/,
  );
  expect(() =>
    validateFilterSpec({
      column: 'c',
      filterType: FilterType.TIME_RANGE,
      rangeMaxParameter: 'EndDate',
    }),
  ).toThrow(/A TimeRange filter on 'c' binds rangeMaxParameter without rangeMinParameter/);

  // Two ends that read one parameter select a single instant.
  expect(() => validateFilterSpec({ ...pair, rangeMaxParameter: 'StartDate' })).toThrow(
    /A TimeRange filter on 'order_date' binds both ends to parameter 'StartDate': a range whose two ends read one parameter selects a single instant, so bind two distinct parameters \(or use a Time filter\)/,
  );

  // A default is read only beside its own parameter.
  for (const [defaultMember, parameterMember] of [
    ['rangeMinDefaultExpression', 'rangeMinParameter'],
    ['rangeMaxDefaultExpression', 'rangeMaxParameter'],
  ] as const) {
    const spec = { column: 'c', filterType: FilterType.TIME_RANGE, [defaultMember]: 'now()' };
    // the filter binds neither end here, and a filter binds both or neither, so the refusal names both parameters
    expect(() => validateFilterSpec(spec)).toThrow(
      new Error(
        `A TimeRange filter on 'c' sets ${defaultMember}, which is read only with ${parameterMember}; bind rangeMinParameter and rangeMaxParameter, since the two ends are one range`,
      ),
    );
  }
  // Each end has a default of its own, so defaultExpression beside the pair is refused.
  expect(() => validateFilterSpec({ ...pair, defaultExpression: 'now()' })).toThrow(
    /A TimeRange filter on 'order_date' bound to a parameter pair cannot carry defaultExpression: give each end its default with rangeMinDefaultExpression and rangeMaxDefaultExpression/,
  );
  // The pair writes no filter control, so nothing would show a title: it is refused by name, with or without a control, as an OR group
  // refuses a setting that would be dropped. A filter that binds no pair keeps its title.
  // The refusal says how an end's picker gets a title, the way the limitations page says it: through a declaration of the parameter
  // that carries a control, and a controlTitle. A declaration of an end that holds no default takes the default of the filter's member
  // for that end, and keeps its control, its title and its sheets. So for a filter that sets such a member the refusal says that the
  // declaration takes it, naming the members the filter sets; for a pair that sets none it says nothing of defaults.
  // The declaration is asked for as a DATETIME parameter: one that says no type is a STRING one, which a pair end refuses.
  const titled = (rest = '') =>
    new Error(
      `A TimeRange filter on 'order_date' bound to a parameter pair cannot carry title: it writes no filter control, so a title would be dropped; to title an end's date picker, declare that parameter as a DATETIME parameter with a control and a controlTitle${rest}`,
    );
  const taken = (members: string) =>
    `; a declaration with no default of its own takes the filter's ${members} for that end`;
  const titleRefusal = titled();
  expect(() => validateFilterSpec({ ...pair, title: 'Order period' })).toThrow(titleRefusal);
  expect(() =>
    validateFilterSpec({ ...pair, title: 'Order period', rangeMaxDefaultExpression: 'now()' }),
  ).toThrow(titled(taken('rangeMaxDefaultExpression')));
  expect(() =>
    validateFilterSpec({ ...pair, title: 'Order period', rangeMinDefaultExpression: 'now()' }),
  ).toThrow(titled(taken('rangeMinDefaultExpression')));
  expect(() =>
    validateFilterSpec({
      ...pair,
      title: 'Order period',
      rangeMinDefaultExpression: 'now()',
      rangeMaxDefaultExpression: 'now()',
    }),
  ).toThrow(titled(taken('rangeMinDefaultExpression and rangeMaxDefaultExpression')));
  // The pair's pickers sit on the sheets that the filter's `sheets` and `controlSheets` both allow, and a declaration that carries a
  // control and names no sheets puts it on every sheet. So a filter that names sheets sends its sheets along to the declaration: the
  // sheets of the pickers are those it names, those its controlSheets name, or those both name; with none they sit on no sheet and
  // the refusal adds nothing. The step comes before the sentence about the default when the filter sets a member.
  const placed = (sheets: string) =>
    `, and name ${sheets} in its sheets, the sheets of the filter's pickers, since a declaration that names none puts its control on every sheet`;
  const titledPair = { ...pair, title: 'Order period' };
  expect(() => validateFilterSpec({ ...titledPair, sheets: ['sales'] })).toThrow(
    titled(placed('["sales"]')),
  );
  expect(() => validateFilterSpec({ ...titledPair, controlSheets: ['ops'] })).toThrow(
    titled(placed('["ops"]')),
  );
  expect(() =>
    validateFilterSpec({
      ...titledPair,
      sheets: ['sales', 'ops'],
      controlSheets: ['ops', 'other'],
    }),
  ).toThrow(titled(placed('["ops"]')));
  expect(() =>
    validateFilterSpec({ ...titledPair, sheets: ['sales'], controlSheets: ['ops'] }),
  ).toThrow(titleRefusal);
  expect(() => validateFilterSpec({ ...titledPair, controlSheets: [] })).toThrow(titleRefusal);
  expect(() =>
    validateFilterSpec({
      ...titledPair,
      sheets: ['sales'],
      rangeMaxDefaultExpression: 'now()',
    }),
  ).toThrow(titled(`${placed('["sales"]')}${taken('rangeMaxDefaultExpression')}`));
  // A pair that carries a defaultExpression and a title is refused once, for both: each is dropped by the same pair, so the author who
  // fixed the first would meet the second. The defaults the first step gives the ends are the members that a declaration then takes,
  // so the second step names both of them whatever members the filter set. An empty title is none, and the refusal is the first alone.
  const defaultStep =
    'give each end its default with rangeMinDefaultExpression and rangeMaxDefaultExpression';
  const combined = (rest = '') =>
    new Error(
      `A TimeRange filter on 'order_date' bound to a parameter pair cannot carry defaultExpression or title: ${defaultStep}; it writes no filter control, so a title would be dropped; to title an end's date picker, declare that parameter as a DATETIME parameter with a control and a controlTitle${rest}`,
    );
  const bothMembers = taken('rangeMinDefaultExpression and rangeMaxDefaultExpression');
  expect(() => validateFilterSpec({ ...titledPair, defaultExpression: 'now()' })).toThrow(
    combined(bothMembers),
  );
  expect(() =>
    validateFilterSpec({
      ...titledPair,
      defaultExpression: 'now()',
      rangeMaxDefaultExpression: 'now()',
    }),
  ).toThrow(combined(bothMembers));
  expect(() =>
    validateFilterSpec({ ...titledPair, defaultExpression: 'now()', sheets: ['sales'] }),
  ).toThrow(combined(`${placed('["sales"]')}${bothMembers}`));
  expect(() => validateFilterSpec({ ...pair, defaultExpression: 'now()', title: '' })).toThrow(
    new Error(
      `A TimeRange filter on 'order_date' bound to a parameter pair cannot carry defaultExpression: ${defaultStep}`,
    ),
  );
  expect(() =>
    validateFilterSpec({
      ...pair,
      title: 'Order period',
      control: FilterControlType.DATE_TIME_PICKER,
    }),
  ).toThrow(titleRefusal);
  expect(() =>
    sales().filterTimeRange({
      column: 'order_date',
      rangeMinParameter: 'StartDate',
      rangeMaxParameter: 'EndDate',
      title: 'Order period',
    }),
  ).toThrow(titleRefusal);
  expect(() =>
    validateFilterSpec({
      column: 'order_date',
      filterType: FilterType.TIME_RANGE,
      title: 'Order period',
      control: FilterControlType.DATE_TIME_PICKER,
    }),
  ).not.toThrow();
  // A default is a rolling date the service accepts.
  for (const member of ['rangeMinDefaultExpression', 'rangeMaxDefaultExpression'] as const) {
    const spec = { ...pair, [member]: 'yesterday()' };
    expect(() => validateFilterSpec(spec)).toThrow(
      /'yesterday\(\)' is not a rolling date the service accepts/,
    );
  }

  // A multi-dataset filter takes no pair. The title names it, else its first mapped column, never `undefined`.
  const ends = {
    filterType: FilterType.TIME_RANGE,
    rangeMinParameter: 'StartDate',
    rangeMaxParameter: 'EndDate',
  };
  expect(() =>
    validateFilterSpec({
      ...ends,
      title: 'Day',
      datasets: { Orders: 'order_date', Returns: 'returned_on' },
    }),
  ).toThrow(
    new Error(
      "Multi-dataset filter 'Day': rangeMinParameter and rangeMaxParameter cannot be set with 'datasets'; declare the parameter-bound time range as a single-dataset filter without its title (identical declarations across datasets share one group)",
    ),
  );
  let untitled = '';
  try {
    validateFilterSpec({ ...ends, datasets: { Orders: 'order_date' } });
  } catch (e) {
    untitled = (e as Error).message;
  }
  expect(untitled).toBe(
    "Multi-dataset filter 'order_date': rangeMinParameter and rangeMaxParameter cannot be set with 'datasets'; declare the parameter-bound time range as a single-dataset filter (identical declarations across datasets share one group)",
  );
  expect(untitled).not.toContain('undefined');

  // The control suits the parameters: one date picker per end, and nothing else.
  expect(() => validateFilterSpec({ ...pair, control: FilterControlType.LIST })).toThrow(
    /A TimeRange filter on 'order_date' cannot bind a LIST parameter control; one of: DATE_TIME_PICKER/,
  );
  // A parameter-bound pair keeps its visual scope beside a control; a TimeRange filter that binds none still does not.
  expect(() =>
    validateFilterSpec({
      ...pair,
      control: FilterControlType.DATE_TIME_PICKER,
      visuals: ['visual-a'],
    }),
  ).not.toThrow();
  expect(() =>
    validateFilterSpec({
      column: 'order_date',
      filterType: FilterType.TIME_RANGE,
      control: FilterControlType.DATE_TIME_PICKER,
      title: 'Order date',
      visuals: ['visual-a'],
    }),
  ).toThrow(/Filter on 'order_date': visuals and control cannot be set together/);

  // The refusal of `parameter` and `value` on a TimeRange filter stands beside the new members.
  expect(() => validateFilterSpec({ ...pair, parameter: 'P' })).toThrow(
    /TimeRange filter on 'order_date' cannot carry a parameter/,
  );
  expect(() => validateFilterSpec({ ...pair, value: '2026-01-01' })).toThrow(
    /TimeRange filter on 'order_date' cannot carry a value/,
  );

  // Through a dataset the declaration is refused at once, and a good one keeps its members in the spec, with the date picker
  // that filterTimeRange adds when the spec gives no control.
  expect(() =>
    sales().filterTimeRange({ column: 'order_date', rangeMinParameter: 'StartDate' }),
  ).toThrow(/binds rangeMinParameter without rangeMaxParameter/);
  const bound = sales().filterTimeRange({
    column: 'order_date',
    rangeMinParameter: 'StartDate',
    rangeMaxParameter: 'EndDate',
  });
  expect(bound.toSpec().filters[0]).toEqual({
    column: 'order_date',
    filterType: FilterType.TIME_RANGE,
    control: FilterControlType.DATE_TIME_PICKER,
    rangeMinParameter: 'StartDate',
    rangeMaxParameter: 'EndDate',
  });
});

test('a TimeRange filter refuses a range-end name that no parameter declaration could carry, naming the member', () => {
  // A parameter declaration holds letters and digits only (CFQ-PARAMS-002), which is also the pattern the dashboard schema gives
  // the Parameter member of a time-range value. An end named otherwise, the empty name included, is refused where it is declared,
  // by its member, and is never read as an end that binds no parameter.
  const pair: FilterSpec = {
    column: 'order_date',
    filterType: FilterType.TIME_RANGE,
    rangeMinParameter: 'StartDate',
    rangeMaxParameter: 'EndDate',
  };
  // The expected text reads the pattern from the constant the check uses, so a message that prints another pattern fails here. The
  // refusal written out below pins the pattern text itself.
  const refusal = (member: string, name: string) =>
    new Error(
      `A TimeRange filter on 'order_date' binds ${member} to ${JSON.stringify(name)}, which must match ${DECLARABLE_PARAMETER_NAME.source}, the pattern CFQ-PARAMS-002 requires of a declared parameter name`,
    );
  expect(() =>
    validateFilterSpec({ ...pair, rangeMinParameter: 'Start2026', rangeMaxParameter: 'end2' }),
  ).not.toThrow();
  for (const name of ['', 'Start Date', 'start_date']) {
    expect(() => validateFilterSpec({ ...pair, rangeMinParameter: name })).toThrow(
      refusal('rangeMinParameter', name),
    );
    expect(() => validateFilterSpec({ ...pair, rangeMaxParameter: name })).toThrow(
      refusal('rangeMaxParameter', name),
    );
  }
  // One refusal in full, as a reader sees it, with the pattern spelled `^[a-zA-Z0-9]+$`. The checks above follow the constant, so an
  // equivalent respelling of it, such as `/^[A-Za-z\d]+$/`, would pass them while every refusal printed another pattern text; this one
  // fails then.
  expect(() => validateFilterSpec({ ...pair, rangeMinParameter: 'Start Date' })).toThrow(
    new Error(
      `A TimeRange filter on 'order_date' binds rangeMinParameter to "Start Date", which must match ^[a-zA-Z0-9]+$, the pattern CFQ-PARAMS-002 requires of a declared parameter name`,
    ),
  );
  // Through a dataset the refusal comes where the filter is declared.
  expect(() => sales().filterTimeRange({ ...pair, rangeMinParameter: 'Start Date' })).toThrow(
    refusal('rangeMinParameter', 'Start Date'),
  );
  // Two empty names are two bad names before they are one name used twice: the minimum end is named first.
  expect(() =>
    validateFilterSpec({ ...pair, rangeMinParameter: '', rangeMaxParameter: '' }),
  ).toThrow(refusal('rangeMinParameter', ''));
});

test('a column keeps its semantic type in the dataset spec and in its field reference', () => {
  const ds = new DatasetDefinition({ name: 'S' }).column({
    name: 'rate',
    columnType: ColumnType.DECIMAL,
    friendlyName: 'Rate',
    dataRole: DataRole.MEASURE,
    description: 'd',
    semantic: Semantic.RATE,
  });
  expect(ds.toSpec().columns[0].semantic).toBe(Semantic.RATE);
  expect(ds.field('rate').semantic).toBe(Semantic.RATE);
});

test('a joined column keeps its declared semantic', () => {
  const ds = new DatasetDefinition({ name: 'S' }).joinedColumn({
    name: 'rate_Orders',
    columnType: ColumnType.DECIMAL,
    friendlyName: 'Rate',
    dataRole: DataRole.MEASURE,
    description: 'd',
    semantic: Semantic.RATE,
  });
  expect(ds.field('rate_Orders').semantic).toBe(Semantic.RATE);
  expect(ds.field('rate_Orders').isJoined).toBe(true);
});

test('sum over a joined rate column is refused as it is for an own column', () => {
  const ds = new DatasetDefinition({ name: 'S' })
    .column({
      name: 'rate',
      columnType: ColumnType.DECIMAL,
      friendlyName: 'Rate',
      dataRole: DataRole.MEASURE,
      description: 'd',
      semantic: Semantic.RATE,
    })
    .joinedColumn({
      name: 'rate_Orders',
      columnType: ColumnType.DECIMAL,
      friendlyName: 'Orders rate',
      dataRole: DataRole.MEASURE,
      description: 'd',
      semantic: Semantic.RATE,
    });
  expect(() => ds.field('rate').sum()).toThrow(/Cannot SUM rate field/);
  expect(() => ds.field('rate_Orders').sum()).toThrow(/Cannot SUM rate field/);
});

test('a joined column with no declared semantic still defaults additive', () => {
  const ds = new DatasetDefinition({ name: 'S' }).joinedColumn({
    name: 'cost_Orders',
    columnType: ColumnType.DECIMAL,
    friendlyName: 'Cost',
    dataRole: DataRole.MEASURE,
    description: 'd',
  });
  expect(ds.field('cost_Orders').semantic).toBe(Semantic.ADDITIVE);
  expect(() => ds.field('cost_Orders').sum()).not.toThrow();
});

test('registered specs and toSpec() results are copies: a caller mutating either changes nothing in the definition', () => {
  const filter: FilterSpec = { column: 'brand', values: ['a'], sheets: ['sheet_main'] };
  const column = {
    name: 'region',
    columnType: ColumnType.STRING,
    friendlyName: 'Region',
    dataRole: DataRole.DIMENSION,
    description: 'd',
    synonyms: ['area'],
  };
  const ds = sales().filterColumn(filter).column(column);
  // Mutating the caller's own objects after registration.
  filter.values!.push('b');
  filter.sheets!.length = 0;
  column.synonyms.push('zone');
  expect(ds.toSpec().filters[0].values).toEqual(['a']);
  expect(ds.toSpec().filters[0].sheets).toEqual(['sheet_main']);
  expect(ds.toSpec().columns[3].synonyms).toEqual(['area']);
  // Mutating what toSpec() returned.
  const spec = ds.toSpec();
  spec.filters[0].values!.push('z');
  spec.columns[0].synonyms?.push('z');
  spec.columns.pop();
  expect(ds.toSpec().filters[0].values).toEqual(['a']);
  expect(ds.toSpec().columns).toHaveLength(4);
  expect(ds.toSpec().columns[3].synonyms).toEqual(['area']);
});
