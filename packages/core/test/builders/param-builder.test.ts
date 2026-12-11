// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { DashboardDefinitionBuilder } from '../../src/builders/dashboard-definition';
import { FilterType, validateFilterSpec } from '../../src/builders/dataset-definition';
import { FilterBuilder } from '../../src/builders/filter-builder';
import { ParameterControlType, ParameterType } from '../../src/builders/parameter-ref';
import {
  ParamBuilder,
  RollingDate,
  effectiveMulti,
  validateParameterSpec,
} from '../../src/builders/param-builder';
import { TimeGranularity } from '../../src/generated';

test('String declaration: static default, multi-valued, RECOMMENDED_VALUE when unset', () => {
  expect(
    ParamBuilder.declaration({ name: 'Region', defaultValues: ['EU', 'US'], multi: true }),
  ).toEqual({
    stringParameterDeclaration: {
      name: 'Region',
      parameterValueType: 'MULTI_VALUED',
      defaultValues: { staticValues: ['EU', 'US'] },
      valueWhenUnset: { valueWhenUnsetOption: 'RECOMMENDED_VALUE' },
    },
  });
  expect(
    ParamBuilder.declaration({ name: 'Region', defaultValue: 'EU' }).stringParameterDeclaration!
      .defaultValues,
  ).toEqual({ staticValues: ['EU'] });
});
test('String declaration with a dynamic default writes the user column, the group column or both, and only the ones a prop names', () => {
  const col = { dataSetIdentifier: 'sales-ds', columnName: 'brand' };
  const user = ParamBuilder.declaration(
    {
      name: 'Brand',
      dynamic: { dataset: 'Sales', column: 'brand' },
      dynamicUserNameColumn: 'login',
    },
    { Sales: 'sales-ds' },
  ).stringParameterDeclaration!.defaultValues!.dynamicValue!;
  expect(user.defaultValueColumn).toEqual(col);
  expect(user.userNameColumn).toEqual({ dataSetIdentifier: 'sales-ds', columnName: 'login' });
  expect(user.groupNameColumn).toBeUndefined();
  const group = ParamBuilder.declaration(
    {
      name: 'Brand',
      dynamic: { dataset: 'Sales', column: 'brand' },
      dynamicGroupNameColumn: 'team',
    },
    { Sales: 'sales-ds' },
  ).stringParameterDeclaration!.defaultValues!.dynamicValue!;
  expect(group.userNameColumn).toBeUndefined();
  expect(group.groupNameColumn).toEqual({ dataSetIdentifier: 'sales-ds', columnName: 'team' });
  const named = ParamBuilder.declaration(
    {
      name: 'Brand',
      dynamic: { dataset: 'Sales', column: 'brand' },
      dynamicUserNameColumn: 'login',
      dynamicGroupNameColumn: 'team',
    },
    { Sales: 'sales-ds' },
  ).stringParameterDeclaration!.defaultValues!.dynamicValue!;
  expect(named).toEqual({
    defaultValueColumn: col,
    userNameColumn: { dataSetIdentifier: 'sales-ds', columnName: 'login' },
    groupNameColumn: { dataSetIdentifier: 'sales-ds', columnName: 'team' },
  });
});
test('DateTime declarations: rolling expression with dataset, now(), a static value, and the NOW() fallback', () => {
  expect(
    ParamBuilder.declaration(
      {
        name: 'Start',
        paramType: ParameterType.DATETIME,
        defaultExpression: 'MAX({date})',
        defaultDataset: 'Sales',
        granularity: TimeGranularity.MONTH,
      },
      { Sales: 'sales-ds' },
    ),
  ).toEqual({
    dateTimeParameterDeclaration: {
      name: 'Start',
      defaultValues: { rollingDate: { expression: 'MAX({date})', dataSetIdentifier: 'sales-ds' } },
      timeGranularity: 'MONTH',
    },
  });
  expect(
    ParamBuilder.declaration({
      name: 'D',
      paramType: ParameterType.DATETIME,
      defaultValue: 'now()',
    }).dateTimeParameterDeclaration!.defaultValues,
  ).toEqual({ rollingDate: { expression: 'NOW()' } });
  expect(
    ParamBuilder.declaration({
      name: 'D',
      paramType: ParameterType.DATETIME,
      defaultValue: '2026-01-01',
    }).dateTimeParameterDeclaration!.defaultValues,
  ).toEqual({ staticValues: ['2026-01-01'] });
  expect(
    ParamBuilder.declaration({ name: 'D', paramType: ParameterType.DATETIME })
      .dateTimeParameterDeclaration,
  ).toEqual({
    name: 'D',
    defaultValues: { rollingDate: { expression: 'NOW()' } },
    timeGranularity: 'DAY',
  });
});
test('Integer declaration: default-from-column with a string column, custom value when unset; Decimal static', () => {
  const i = ParamBuilder.declaration(
    {
      name: 'Year',
      paramType: ParameterType.INTEGER,
      defaultValue: '2026',
      defaultFromColumn: { dataset: 'Sales', column: 'year', stringColumn: 'year_label' },
    },
    { Sales: 'sales-ds' },
  ).integerParameterDeclaration!;
  expect(i.defaultValues).toEqual({
    dynamicValue: {
      defaultValueColumn: { dataSetIdentifier: 'sales-ds', columnName: 'year' },
      userNameColumn: { dataSetIdentifier: 'sales-ds', columnName: 'year_label' },
      groupNameColumn: { dataSetIdentifier: 'sales-ds', columnName: 'year_label' },
    },
    staticValues: [2026],
  });
  expect(i.valueWhenUnset).toEqual({ customValue: 2026 });
  expect(
    ParamBuilder.declaration({ name: 'N', paramType: ParameterType.INTEGER })
      .integerParameterDeclaration!.valueWhenUnset,
  ).toEqual({ valueWhenUnsetOption: 'RECOMMENDED_VALUE' });
  expect(
    ParamBuilder.declaration({
      name: 'Rate',
      paramType: ParameterType.DECIMAL,
      defaultValue: '0.5',
    }).decimalParameterDeclaration,
  ).toEqual({
    name: 'Rate',
    parameterValueType: 'SINGLE_VALUED',
    defaultValues: { staticValues: [0.5] },
    valueWhenUnset: { valueWhenUnsetOption: 'RECOMMENDED_VALUE' },
  });
});
test('rolling dates: the accepted family passes, anything else is refused, and a column default needs its dataset', () => {
  for (const ok of [
    'now()',
    "addDateTime(-1, 'DD', now())",
    "truncDate('MM', now())",
    "addDateTime(-1, 'WK', truncDate('WK', now()))",
    "addDateTime(-1, 'SS', addDateTime(1, 'MM', truncDate('MM', now())))",
    'MIN({date})',
  ]) {
    expect(RollingDate.check(ok)).toBe(ok);
  }
  expect(() => RollingDate.check("addDateTime(-2, 'DD', now())")).toThrow(
    /is not a rolling date the service accepts/,
  );
  expect(() => RollingDate.check("addDateTime(-1, 'MM', truncDate('WK', now()))")).toThrow(
    /is not a rolling date/,
  );
  expect(RollingDate.column('max({Order Date})')).toBe('Order Date'); // the column is read from the original string, so a space inside the braces survives
  expect(RollingDate.column(' MAX ( { order_date } ) ')).toBe(' order_date '); // whitespace is tolerated only outside the braces; inside, it is part of the name
  expect(RollingDate.column('now()')).toBeUndefined();
  expect(RollingDate.isColumn('now()')).toBe(false);
  expect(() =>
    validateParameterSpec({
      name: 'S',
      paramType: ParameterType.DATETIME,
      defaultExpression: 'MAX({d})',
    }),
  ).toThrow(/reads a column, so defaultDataset must name the column's dataset/);
  expect(() =>
    validateParameterSpec({
      name: 'S',
      paramType: ParameterType.DATETIME,
      defaultExpression: 'now()',
      defaultDataset: 'X',
    }),
  ).toThrow(/defaultDataset 'X' is read only by a MIN\(\{column\}\) or MAX\(\{column\}\) default/);
});
test('a MIN or MAX rolling date reads the one reference that is its whole argument, with its escapes read; any other argument is refused', () => {
  // This library reads \} between braces as a closing brace and \\ as one
  // backslash, and ends a name at the first closing brace that no backslash escapes, so an opening
  // brace is part of the name.
  expect(RollingDate.column('MIN({a\\}b})')).toBe('a}b');
  expect(RollingDate.column('MAX({a\\\\})')).toBe('a\\');
  expect(RollingDate.column('MIN({a{b})')).toBe('a{b');
  expect(RollingDate.check('MAX({a\\}b})')).toBe('MAX({a\\}b})');
  expect(RollingDate.check('MIN({a{b})')).toBe('MIN({a{b})');
  // A backslash before the closing brace escapes it, so MAX({Path\}) holds no reference: its name
  // never closes. A name that ends in a backslash is written with the backslash doubled.
  expect(RollingDate.column('MAX({Path\\})')).toBeUndefined();
  expect(RollingDate.isColumn('MAX({Path\\})')).toBe(false);
  expect(() => RollingDate.check('MAX({Path\\})')).toThrow(
    /is not a rolling date the service accepts/,
  );
  expect(RollingDate.column('MAX({Path\\\\})')).toBe('Path\\');
  expect(RollingDate.check('MAX({Path\\\\})')).toBe('MAX({Path\\\\})');
  // two references, an empty reference, and the call inside a larger expression
  for (const none of ['MIN({a}{b})', 'MIN({})', 'MIN({a}) + 1']) {
    expect(RollingDate.column(none)).toBeUndefined();
    expect(RollingDate.isColumn(none)).toBe(false);
    expect(() => RollingDate.check(none)).toThrow(/is not a rolling date the service accepts/);
  }
  // the declaration writes the expression as it was given, with the dataset it reads
  expect(
    ParamBuilder.declaration(
      {
        name: 'Start',
        paramType: ParameterType.DATETIME,
        defaultExpression: 'MAX({a\\}b})',
        defaultDataset: 'Sales',
      },
      { Sales: 'sales-ds' },
    ).dateTimeParameterDeclaration!.defaultValues,
  ).toEqual({ rollingDate: { expression: 'MAX({a\\}b})', dataSetIdentifier: 'sales-ds' } });
});
test('a rolling date reads white space the way the expression parser does: a space, tab, carriage return or line feed, and no other character', () => {
  // Only a space, tab, carriage return or line feed separates the tokens of QuickSight's expression
  // grammar, so a no-break space is a character of its own.
  const nbsp = String.fromCharCode(0xa0);
  // a tab, a carriage return and a line feed stand where a space may
  expect(RollingDate.column('MIN(\n{a}\r\n)')).toBe('a');
  expect(RollingDate.check('MIN(\t{a}\r\n)')).toBe('MIN(\t{a}\r\n)');
  expect(RollingDate.check("addDateTime(-1,\t'DD',\r\nnow())")).toBe(
    "addDateTime(-1,\t'DD',\r\nnow())",
  );
  // white space between the parts is dropped wherever it stands, a line feed included
  for (const spaced of ["truncDate( 'MM' , now() )", "addDateTime(\n  -1,\n  'DD',\n  now()\n)"]) {
    expect(RollingDate.check(spaced)).toBe(spaced);
  }
  // a no-break space separates nothing; inside the braces it is part of the name
  expect(RollingDate.column('MIN' + nbsp + '({a})')).toBeUndefined();
  expect(RollingDate.isColumn('MIN' + nbsp + '({a})')).toBe(false);
  expect(() => RollingDate.check('MIN' + nbsp + '({a})')).toThrow(
    /is not a rolling date the service accepts/,
  );
  expect(RollingDate.column('MIN(' + nbsp + '{a})')).toBeUndefined();
  expect(RollingDate.column('MIN({a' + nbsp + '})')).toBe('a' + nbsp);
  expect(() => RollingDate.check('now' + nbsp + '()')).toThrow(
    /is not a rolling date the service accepts/,
  );
  // a vertical tab, a form feed and the line separator separate nothing either
  for (const code of [0x0b, 0x0c, 0x2028]) {
    const other = String.fromCharCode(code);
    expect(() => RollingDate.check('now' + other + '()')).toThrow(
      /is not a rolling date the service accepts/,
    );
    expect(RollingDate.column('MIN(' + other + '{a})')).toBeUndefined();
  }
  // the same spellings with a plain space
  expect(RollingDate.column('MIN ({a})')).toBe('a');
  expect(RollingDate.column('MIN( {a})')).toBe('a');
  expect(RollingDate.check('now ()')).toBe('now ()');
});

test('column() reads the column through a comment, as the expression parser reads past one; a block comment never closed leaves no column', () => {
  expect(RollingDate.column('MIN({a} /* c */)')).toBe('a');
  expect(RollingDate.column('MAX({a}) // note')).toBe('a');
  expect(RollingDate.column('MIN({a}) /* x */')).toBe('a');
  expect(RollingDate.column('MIN({a}) /* x')).toBeUndefined();
});

test("check() refuses a block comment that is never closed with the parser's own diagnostic, at the opener that never closes; a comment opener inside a braced name opens no comment", () => {
  const unclosed = (position: number) =>
    new Error(
      `Unterminated comment: a /* has no closing */; close the comment, or remove the /* (at position ${position} of the expression text)`,
    );
  expect(() => RollingDate.check('now() /* x')).toThrow(unclosed(6));
  expect(() => RollingDate.check('MIN({a}) /* x')).toThrow(unclosed(9));
  // the opener that never closes is the one named, not the first comment of the text
  expect(() => RollingDate.check('now() /* a */ /* b')).toThrow(unclosed(14));
  // inside a braced name a comment opener is a character of the name, so the column is read
  expect(RollingDate.check('MAX({a /* b})')).toBe('MAX({a /* b})');
  expect(RollingDate.check('MIN({x /* y */})')).toBe('MIN({x /* y */})');
  expect(RollingDate.check('MAX({a//b})')).toBe('MAX({a//b})');
});

describe('readings not confirmed against the service', () => {
  it('a rolling date that holds a closed comment is refused, as a parameter default and as a filter default', () => {
    // The service is not confirmed to read a comment inside a rolling date, so check() refuses a line
    // or block comment as it refuses any text outside the family. A block-comment opener inside a
    // line comment is text of that comment, so no block comment is left unclosed and the parser's
    // own message does not apply. A rolling date that stands across several lines, with a line feed
    // or carriage return between its parts or before the operand of MIN, is not confirmed against
    // the service either; the white space test above accepts it as the parser reads it.
    for (const text of [
      'MIN({a} /* c */)',
      'MAX({a}) // note',
      'now() /* c */',
      "addDateTime(-1, 'DD', now()) // week",
      'now() // a /* b',
    ]) {
      expect(() => RollingDate.check(text)).toThrow(/is not a rolling date the service accepts/);
    }
    expect(() =>
      ParamBuilder.declaration(
        {
          name: 'Start',
          paramType: ParameterType.DATETIME,
          defaultExpression: 'MAX({date}) /* latest */',
          defaultDataset: 'Sales',
        },
        { Sales: 'sales-ds' },
      ),
    ).toThrow(/'MAX\(\{date\}\) \/\* latest \*\/' is not a rolling date the service accepts/);
    const timeFilter = (defaultExpression: string) =>
      validateFilterSpec({
        column: 'order_date',
        filterType: FilterType.TIME,
        parameter: 'StartDate',
        defaultExpression,
      });
    expect(() => timeFilter('MAX({order_date}) // latest')).toThrow(
      /is not a rolling date the service accepts/,
    );
    // the same filter default with no comment is accepted
    expect(() => timeFilter('MAX({order_date})')).not.toThrow();
  });

  it('a rolling date whose quoted period holds white space is refused', () => {
    // This library's guard, not confirmed against the service: no console preset writes one.
    for (const text of [
      "truncDate(' MM', now())",
      "truncDate('M M', now())",
      "addDateTime(-1, 'D D', now())",
      "addDateTime(-1, 'DD ', now())",
      "addDateTime(1, 'MM', truncDate(' MM', now()))",
    ]) {
      expect(() => RollingDate.check(text)).toThrow(
        `'${text}' is not a rolling date the service accepts`,
      );
    }
  });
});
test('static values validation', () => {
  expect(() =>
    validateParameterSpec({
      name: 'P',
      values: ['a'],
      valuesFrom: { dataset: 'D', column: 'c' },
      control: ParameterControlType.DROPDOWN,
    }),
  ).toThrow(/values and valuesFrom are exclusive/);
  expect(() =>
    validateParameterSpec({ name: 'P', values: [], control: ParameterControlType.DROPDOWN }),
  ).toThrow(/values is empty/);
  expect(() =>
    validateParameterSpec({
      name: 'P',
      values: ['a'],
      control: ParameterControlType.DATE_TIME_PICKER,
    }),
  ).toThrow(/only used by Dropdown and List controls/);
  expect(() =>
    validateParameterSpec({
      name: 'P',
      values: ['a'],
      defaultValue: 'b',
      control: ParameterControlType.DROPDOWN,
    }),
  ).toThrow(/default \["b"\] is not among values/);
});
test('standalone controls: dropdown linked to a column with a friendly title, list, date picker, sheet scoping', () => {
  const sources = { Sales: 'sales-ds' };
  const titles = { Sales: { brand: 'Brand Name' } };
  expect(
    ParamBuilder.standaloneControl(
      {
        name: 'Brand_Param',
        control: ParameterControlType.DROPDOWN,
        valuesFrom: { dataset: 'Sales', column: 'brand' },
        multiSelect: false,
      },
      'sheet_detail',
      sources,
      titles,
    ),
  ).toEqual({
    dropdown: {
      parameterControlId: 'brand-param-detail-param-control',
      sourceParameterName: 'Brand_Param',
      title: 'Brand Name',
      typeProp: 'SINGLE_SELECT',
      selectableValues: {
        linkToDataSetColumn: { dataSetIdentifier: 'sales-ds', columnName: 'brand' },
      }, // the friendly name titles the control; the linked column keeps the raw name the dataset outputs
      displayOptions: {
        selectAllOptions: { visibility: 'HIDDEN' },
        titleOptions: { visibility: 'VISIBLE' },
      },
    },
  });
  expect(
    ParamBuilder.standaloneControl(
      { name: 'P', control: ParameterControlType.LIST, values: ['a', 'b'], controlTitle: 'Pick' },
      'sheet_x',
      sources,
    )!.list,
  ).toMatchObject({
    parameterControlId: 'p-x-param-control',
    title: 'Pick',
    typeProp: 'SINGLE_SELECT',
    selectableValues: { values: ['a', 'b'] },
    displayOptions: {
      selectAllOptions: { visibility: 'HIDDEN' },
      searchOptions: { visibility: 'HIDDEN' },
    },
  });
  expect(
    ParamBuilder.standaloneControl(
      {
        name: 'Start',
        paramType: ParameterType.DATETIME,
        control: ParameterControlType.DATE_TIME_PICKER,
      },
      'sheet_x',
      sources,
    ),
  ).toEqual({
    dateTimePicker: {
      parameterControlId: 'start-x-param-control',
      sourceParameterName: 'Start',
      title: 'Start',
    },
  });
  expect(ParamBuilder.standaloneControl({ name: 'Start' }, 'sheet_x', sources)).toBeUndefined();
  expect(
    ParamBuilder.standaloneControl(
      {
        name: 'Start',
        paramType: ParameterType.DATETIME,
        control: ParameterControlType.DATE_TIME_PICKER,
        sheets: ['sheet_other'],
      },
      'sheet_x',
      sources,
    ),
  ).toBeUndefined();
});

test('a TextField control is built as a text field on every type that can have one, titled as the other kinds are', () => {
  for (const paramType of [ParameterType.STRING, ParameterType.INTEGER, ParameterType.DECIMAL]) {
    expect(
      ParamBuilder.standaloneControl(
        { name: 'Note', paramType, control: ParameterControlType.TEXT_FIELD },
        'sheet_x',
        {},
      ),
    ).toEqual({
      textField: {
        parameterControlId: 'note-x-param-control',
        sourceParameterName: 'Note',
        title: 'Note',
      },
    });
  }
  expect(
    ParamBuilder.standaloneControl(
      { name: 'FreeText', control: ParameterControlType.TEXT_FIELD, controlTitle: 'Search' },
      'sheet_detail',
      {},
    ),
  ).toEqual({
    textField: {
      parameterControlId: 'freetext-detail-param-control',
      sourceParameterName: 'FreeText',
      title: 'Search',
    },
  });
});

test('a TextField control reaches each sheet its declaration names on the dashboard', () => {
  const note = { name: 'Note', control: ParameterControlType.TEXT_FIELD };
  const sheets = { sheet_main: 'M', sheet_two: 'T' };
  const out = FilterBuilder.filtersFromDatasets({}, sheets, [note]);
  for (const sheet of Object.keys(sheets)) {
    expect(out.sheetParameterControls[sheet]).toEqual([
      {
        textField: {
          parameterControlId: ParamBuilder.controlId('Note', sheet),
          sourceParameterName: 'Note',
          title: 'Note',
        },
      },
    ]);
  }
  const scoped = FilterBuilder.filtersFromDatasets({}, sheets, [
    { ...note, sheets: ['sheet_two'] },
  ]);
  expect(scoped.sheetParameterControls.sheet_main).toEqual([]);
  expect(scoped.sheetParameterControls.sheet_two).toHaveLength(1);
});

test('a Slider control is refused with the members a slider needs, on every type that can have one and on the dashboard', () => {
  const needs = 'a Slider control needs minimumValue, maximumValue, and stepSize';
  for (const paramType of [ParameterType.INTEGER, ParameterType.DECIMAL]) {
    expect(() =>
      ParamBuilder.standaloneControl(
        { name: 'Count', paramType, control: ParameterControlType.SLIDER },
        'sheet_x',
        {},
      ),
    ).toThrow(new RegExp(`^Parameter 'Count': ${needs}`));
  }
  expect(() =>
    FilterBuilder.filtersFromDatasets({}, { sheet_main: 'M' }, [
      { name: 'Count', paramType: ParameterType.INTEGER, control: ParameterControlType.SLIDER },
    ]),
  ).toThrow(new RegExp(`^Parameter 'Count': ${needs}`));
});

test('a Slider control is built from its minimumValue, maximumValue, and stepSize, on the sheets its declaration names', () => {
  const count = {
    name: 'Count',
    paramType: ParameterType.INTEGER,
    control: ParameterControlType.SLIDER,
    minimumValue: 1,
    maximumValue: 10,
    stepSize: 1,
  };
  expect(ParamBuilder.standaloneControl(count, 'sheet_x', {})).toEqual({
    slider: {
      parameterControlId: 'count-x-param-control',
      sourceParameterName: 'Count',
      title: 'Count',
      minimumValue: 1,
      maximumValue: 10,
      stepSize: 1,
    },
  });
  // a Decimal parameter's range need not be whole, and a controlTitle titles a slider as it does the other kinds
  expect(
    ParamBuilder.standaloneControl(
      {
        name: 'Rate',
        paramType: ParameterType.DECIMAL,
        control: ParameterControlType.SLIDER,
        controlTitle: 'Rate cap',
        minimumValue: 0,
        maximumValue: 0.5,
        stepSize: 0.05,
      },
      'sheet_x',
      {},
    ),
  ).toEqual({
    slider: {
      parameterControlId: 'rate-x-param-control',
      sourceParameterName: 'Rate',
      title: 'Rate cap',
      minimumValue: 0,
      maximumValue: 0.5,
      stepSize: 0.05,
    },
  });
  const sheets = { sheet_main: 'M', sheet_two: 'T' };
  const out = FilterBuilder.filtersFromDatasets({}, sheets, [count]);
  for (const sheet of Object.keys(sheets)) {
    expect(out.sheetParameterControls[sheet]).toMatchObject([
      { slider: { parameterControlId: ParamBuilder.controlId('Count', sheet), minimumValue: 1 } },
    ]);
  }
});

test('a Slider control is refused unless every range member is given and finite, the minimum is below the maximum, the step is above zero, and an Integer parameter has whole numbers', () => {
  const count = {
    name: 'Count',
    paramType: ParameterType.INTEGER,
    control: ParameterControlType.SLIDER,
  };
  const whole = { minimumValue: 1, maximumValue: 10, stepSize: 1 };
  const refusal = (why: string) => new Error(`Parameter 'Count': a Slider control ${why}.`);
  const given = 'needs minimumValue, maximumValue, and stepSize, and';
  expect(() => validateParameterSpec({ ...count, minimumValue: 1, maximumValue: 10 })).toThrow(
    refusal(`${given} stepSize is not given`),
  );
  expect(() => validateParameterSpec({ ...count, stepSize: 1 })).toThrow(
    refusal(`${given} minimumValue and maximumValue are not given`),
  );
  expect(() => validateParameterSpec({ ...count, ...whole, maximumValue: Infinity })).toThrow(
    refusal('needs finite numbers, and maximumValue is Infinity'),
  );
  expect(() =>
    validateParameterSpec({ ...count, ...whole, minimumValue: NaN, stepSize: -Infinity }),
  ).toThrow(refusal('needs finite numbers, and minimumValue is NaN and stepSize is -Infinity'));
  expect(() => validateParameterSpec({ ...count, ...whole, minimumValue: 10 })).toThrow(
    refusal('needs minimumValue below maximumValue, and minimumValue is 10 with maximumValue 10'),
  );
  expect(() => validateParameterSpec({ ...count, ...whole, stepSize: 0 })).toThrow(
    refusal('needs a stepSize above zero, and stepSize is 0'),
  );
  expect(() =>
    validateParameterSpec({ ...count, ...whole, minimumValue: 0.5, stepSize: 0.5 }),
  ).toThrow(
    refusal(
      'needs whole numbers for an Integer parameter, and minimumValue is 0.5 and stepSize is 0.5',
    ),
  );
  // a Decimal parameter takes any finite range in order
  expect(() =>
    validateParameterSpec({
      ...count,
      ...whole,
      paramType: ParameterType.DECIMAL,
      minimumValue: 0.5,
      stepSize: 0.5,
    }),
  ).not.toThrow();
  // the declaration is refused where the dashboard declares it, before any sheet is built
  expect(() => new DashboardDefinitionBuilder('D').parameter(count)).toThrow(
    refusal(`${given} minimumValue, maximumValue, and stepSize are not given`),
  );
});

test('minimumValue, maximumValue, and stepSize are read by a Slider control only: any other control, or none, refuses them', () => {
  expect(() =>
    validateParameterSpec({
      name: 'Note',
      control: ParameterControlType.TEXT_FIELD,
      minimumValue: 1,
    }),
  ).toThrow(
    new Error(
      "Parameter 'Note': a TextField control cannot use minimumValue; only a slider has a range.",
    ),
  );
  expect(() =>
    validateParameterSpec({
      name: 'Count',
      paramType: ParameterType.INTEGER,
      control: ParameterControlType.DROPDOWN,
      values: ['1'],
      maximumValue: 10,
      stepSize: 1,
    }),
  ).toThrow(
    new Error(
      "Parameter 'Count': a Dropdown control cannot use maximumValue or stepSize; only a slider has a range.",
    ),
  );
  expect(() =>
    validateParameterSpec({ name: 'Count', paramType: ParameterType.INTEGER, stepSize: 1 }),
  ).toThrow(
    new Error(
      "Parameter 'Count': a parameter with no control cannot use stepSize; only a slider has a range.",
    ),
  );
});

test('a TextField control holds a single value, so multiSelect or multi true is refused where it is declared', () => {
  const single = new Error(
    "Parameter 'Note': a TextField control holds a single value, so multiSelect cannot be true.",
  );
  const note = { name: 'Note', control: ParameterControlType.TEXT_FIELD };
  expect(() => validateParameterSpec({ ...note, multiSelect: true })).toThrow(single);
  expect(() => validateParameterSpec({ ...note, multi: true })).toThrow(single);
  expect(() =>
    validateParameterSpec({ ...note, paramType: ParameterType.INTEGER, multiSelect: true }),
  ).toThrow(single);
  // a single-select one, said or not, is accepted
  expect(() => validateParameterSpec({ ...note, multiSelect: false })).not.toThrow();
  expect(() => validateParameterSpec(note)).not.toThrow();
  // the declaration is refused where the dashboard declares it
  expect(() =>
    new DashboardDefinitionBuilder('D').parameter({ ...note, multiSelect: true }),
  ).toThrow(single);
});

test('a Slider control holds a single value, so multiSelect or multi true is refused where it is declared', () => {
  const single = new Error(
    "Parameter 'Count': a Slider control holds a single value, so multiSelect cannot be true.",
  );
  const count = {
    name: 'Count',
    paramType: ParameterType.INTEGER,
    control: ParameterControlType.SLIDER,
    minimumValue: 1,
    maximumValue: 10,
    stepSize: 1,
  };
  expect(() => validateParameterSpec({ ...count, multiSelect: true })).toThrow(single);
  expect(() => validateParameterSpec({ ...count, multi: true })).toThrow(single);
  expect(() =>
    validateParameterSpec({ ...count, paramType: ParameterType.DECIMAL, multiSelect: true }),
  ).toThrow(single);
  // a single-select one, said or not, is accepted
  expect(() => validateParameterSpec({ ...count, multiSelect: false })).not.toThrow();
  expect(() => validateParameterSpec(count)).not.toThrow();
  // the declaration is refused where the dashboard declares it
  expect(() =>
    new DashboardDefinitionBuilder('D').parameter({ ...count, multiSelect: true }),
  ).toThrow(single);
});

test('an Integer Slider control refuses a default outside its range, read as an integer, and takes one at either end', () => {
  const count = {
    name: 'Count',
    paramType: ParameterType.INTEGER,
    control: ParameterControlType.SLIDER,
    minimumValue: 1,
    maximumValue: 10,
    stepSize: 1,
  };
  const outside = (def: string) =>
    new Error(
      `Parameter 'Count': default '${def}' is outside the Slider control's range, 1 to 10; the control could not offer it again once changed.`,
    );
  expect(() => validateParameterSpec({ ...count, defaultValue: '50' })).toThrow(outside('50'));
  expect(() => validateParameterSpec({ ...count, defaultValue: '0' })).toThrow(outside('0'));
  expect(() => validateParameterSpec({ ...count, defaultValue: '1' })).not.toThrow();
  expect(() => validateParameterSpec({ ...count, defaultValue: '10' })).not.toThrow();
  // an Integer default is read as an integer, so a fraction is refused before the range is read
  expect(() => validateParameterSpec({ ...count, defaultValue: '2.5' })).toThrow(
    "Parameter 'Count': default '2.5' is not an integer",
  );
  // the declaration is refused where the dashboard declares it
  expect(() =>
    new DashboardDefinitionBuilder('D').parameter({ ...count, defaultValue: '50' }),
  ).toThrow(outside('50'));
});

test('a Decimal Slider control refuses a default outside its range, read as a decimal, and takes one at either end', () => {
  const rate = {
    name: 'Rate',
    paramType: ParameterType.DECIMAL,
    control: ParameterControlType.SLIDER,
    minimumValue: 0,
    maximumValue: 0.5,
    stepSize: 0.05,
  };
  const outside = (def: string) =>
    new Error(
      `Parameter 'Rate': default '${def}' is outside the Slider control's range, 0 to 0.5; the control could not offer it again once changed.`,
    );
  expect(() => validateParameterSpec({ ...rate, defaultValue: '0.75' })).toThrow(outside('0.75'));
  expect(() => validateParameterSpec({ ...rate, defaultValue: '-0.25' })).toThrow(outside('-0.25'));
  expect(() => validateParameterSpec({ ...rate, defaultValue: '0' })).not.toThrow();
  expect(() => validateParameterSpec({ ...rate, defaultValue: '0.25' })).not.toThrow();
  // a Decimal default is read as a decimal, so an exponent is taken: 5e-1 is the maximum
  expect(() => validateParameterSpec({ ...rate, defaultValue: '5e-1' })).not.toThrow();
  // the declaration is refused where the dashboard declares it
  expect(() =>
    new DashboardDefinitionBuilder('D').parameter({ ...rate, defaultValue: '0.75' }),
  ).toThrow(outside('0.75'));
});

test('an Integer Slider control needs a range of integers a number holds exactly', () => {
  const count = {
    name: 'Count',
    paramType: ParameterType.INTEGER,
    control: ParameterControlType.SLIDER,
    minimumValue: 1,
    maximumValue: 10,
    stepSize: 1,
  };
  const exact = (values: string) =>
    new Error(
      `Parameter 'Count': a Slider control needs integers a number holds exactly (at most 9007199254740991 in size) for an Integer parameter, and ${values}.`,
    );
  expect(() => validateParameterSpec({ ...count, maximumValue: 2 ** 53 })).toThrow(
    exact('maximumValue is 9007199254740992'),
  );
  expect(() => validateParameterSpec({ ...count, maximumValue: 1e300 })).toThrow(
    exact('maximumValue is 1e+300'),
  );
  expect(() =>
    validateParameterSpec({ ...count, minimumValue: -(2 ** 53), maximumValue: 2 ** 53 }),
  ).toThrow(exact('minimumValue is -9007199254740992 and maximumValue is 9007199254740992'));
  // the largest integer a number holds exactly is accepted, and a Decimal range is not held to integers
  expect(() =>
    validateParameterSpec({ ...count, maximumValue: Number.MAX_SAFE_INTEGER }),
  ).not.toThrow();
  expect(() =>
    validateParameterSpec({ ...count, paramType: ParameterType.DECIMAL, maximumValue: 2 ** 53 }),
  ).not.toThrow();
});

test('a Slider control with multiSelect true is refused for that before its range is read, and each way out builds', () => {
  const single = new Error(
    "Parameter 'Count': a Slider control holds a single value, so multiSelect cannot be true.",
  );
  const count = { name: 'Count', paramType: ParameterType.INTEGER };
  const multi = { ...count, control: ParameterControlType.SLIDER, multiSelect: true };
  // no member the author adds lets a slider hold many values, so that is refused first, not the range it lacks
  expect(() => validateParameterSpec(multi)).toThrow(single);
  expect(() => new DashboardDefinitionBuilder('D').parameter(multi)).toThrow(single);
  // way out one: drop multiSelect and give the slider its range
  const slider = {
    ...count,
    control: ParameterControlType.SLIDER,
    minimumValue: 1,
    maximumValue: 10,
    stepSize: 1,
  };
  expect(ParamBuilder.declaration(slider).integerParameterDeclaration!.parameterValueType).toBe(
    'SINGLE_VALUED',
  );
  expect(ParamBuilder.standaloneControl(slider, 'sheet_x', {})).toMatchObject({
    slider: { minimumValue: 1, maximumValue: 10, stepSize: 1 },
  });
  // way out two: a Dropdown, which keeps multiSelect and takes no range
  const dropdown = {
    ...count,
    control: ParameterControlType.DROPDOWN,
    values: ['1', '2'],
    multiSelect: true,
  };
  expect(ParamBuilder.declaration(dropdown).integerParameterDeclaration!.parameterValueType).toBe(
    'MULTI_VALUED',
  );
  expect(ParamBuilder.standaloneControl(dropdown, 'sheet_x', {})!.dropdown!.typeProp).toBe(
    'MULTI_SELECT',
  );
});

test('a TextField control with multiSelect true is refused for that before a range member it cannot use, and each way out builds', () => {
  const single = new Error(
    "Parameter 'Note': a TextField control holds a single value, so multiSelect cannot be true.",
  );
  const multi = {
    name: 'Note',
    control: ParameterControlType.TEXT_FIELD,
    multiSelect: true,
    minimumValue: 1,
  };
  expect(() => validateParameterSpec(multi)).toThrow(single);
  // way out one: a text field with neither multiSelect nor the range member
  const note = { name: 'Note', control: ParameterControlType.TEXT_FIELD };
  expect(ParamBuilder.standaloneControl(note, 'sheet_x', {})).toMatchObject({
    textField: { sourceParameterName: 'Note' },
  });
  // way out two: a List, which keeps multiSelect and takes no range
  const list = {
    name: 'Note',
    control: ParameterControlType.LIST,
    values: ['a', 'b'],
    multiSelect: true,
  };
  expect(ParamBuilder.standaloneControl(list, 'sheet_x', {})!.list!.typeProp).toBe('MULTI_SELECT');
});

test('an Integer TextField default that is not an integer is refused where it is declared, in the words the declaration gives', () => {
  const words = new Error(
    "Parameter 'N': default '2.5' is not an integer; an Integer parameter takes digits with an optional sign, with no fraction or exponent",
  );
  const n = {
    name: 'N',
    paramType: ParameterType.INTEGER,
    control: ParameterControlType.TEXT_FIELD,
    defaultValue: '2.5',
  };
  expect(() => validateParameterSpec(n)).toThrow(words);
  expect(() => new DashboardDefinitionBuilder('D').parameter(n)).toThrow(words);
  expect(() => ParamBuilder.declaration(n)).toThrow(words);
  expect(() => validateParameterSpec({ ...n, defaultValue: '7' })).not.toThrow();
});

test('an Integer Dropdown default that is not an integer is refused where it is declared, in the words the declaration gives', () => {
  const words = new Error(
    "Parameter 'N': default '2.5' is not an integer; an Integer parameter takes digits with an optional sign, with no fraction or exponent",
  );
  const n = {
    name: 'N',
    paramType: ParameterType.INTEGER,
    control: ParameterControlType.DROPDOWN,
    valuesFrom: { dataset: 'Sales', column: 'Units' },
    defaultValue: '2.5',
  };
  expect(() => validateParameterSpec(n)).toThrow(words);
  expect(() => ParamBuilder.declaration(n, { Sales: 'sales-id' })).toThrow(words);
  expect(() => validateParameterSpec({ ...n, defaultValue: '3' })).not.toThrow();
});

test('a Decimal default its type cannot read, and an Integer one on a parameter with no control, are refused where they are declared', () => {
  expect(() =>
    validateParameterSpec({
      name: 'R',
      paramType: ParameterType.DECIMAL,
      control: ParameterControlType.TEXT_FIELD,
      defaultValue: 'abc',
    }),
  ).toThrow(new Error("Parameter 'R': default 'abc' is not a decimal number"));
  expect(() =>
    validateParameterSpec({ name: 'R', paramType: ParameterType.DECIMAL, defaultValue: '1e999' }),
  ).toThrow(new Error("Parameter 'R': default '1e999' is not a finite number"));
  expect(() =>
    validateParameterSpec({ name: 'N', paramType: ParameterType.INTEGER, defaultValue: '2.5' }),
  ).toThrow(/^Parameter 'N': default '2\.5' is not an integer;/);
  // a String default is not read as a number, and a Decimal one in plain form is taken
  expect(() => validateParameterSpec({ name: 'S', defaultValue: 'abc' })).not.toThrow();
  expect(() =>
    validateParameterSpec({ name: 'R', paramType: ParameterType.DECIMAL, defaultValue: '2.5' }),
  ).not.toThrow();
});

test('a Slider default its type cannot read is refused before the range the slider lacks', () => {
  expect(() =>
    validateParameterSpec({
      name: 'Count',
      paramType: ParameterType.INTEGER,
      control: ParameterControlType.SLIDER,
      defaultValue: '2.5',
    }),
  ).toThrow(/^Parameter 'Count': default '2\.5' is not an integer;/);
});

test('a values link, a dynamic default or a default column that names a dataset the dashboard does not hold is refused by name', () => {
  const sources = { Sales: 'sales-ds' };
  const typo = { dataset: 'Salez', column: 'brand' };
  expect(() =>
    ParamBuilder.standaloneControl(
      { name: 'Brand', control: ParameterControlType.DROPDOWN, valuesFrom: typo },
      'sheet_x',
      sources,
    ),
  ).toThrow(
    /Parameter 'Brand': valuesFrom names dataset 'Salez', which is not one of the dashboard's datasets \["Sales"\]/,
  );
  // refused at the declaration too, whether or not a control shows it
  expect(() => ParamBuilder.declaration({ name: 'Brand', valuesFrom: typo }, sources)).toThrow(
    /valuesFrom names dataset 'Salez'/,
  );
  expect(() =>
    ParamBuilder.declaration(
      { name: 'Brand', dynamic: typo, dynamicUserNameColumn: 'login' },
      sources,
    ),
  ).toThrow(/Parameter 'Brand': dynamic names dataset 'Salez'/);
  expect(() =>
    ParamBuilder.declaration(
      {
        name: 'Year',
        paramType: ParameterType.INTEGER,
        defaultFromColumn: { dataset: 'Salez', column: 'year', stringColumn: 'label' },
      },
      sources,
    ),
  ).toThrow(/Parameter 'Year': defaultFromColumn names dataset 'Salez'/);
  // the empty dropdown is no longer producible: a Dropdown or List control needs values or a link
  expect(() =>
    validateParameterSpec({ name: 'Brand', control: ParameterControlType.DROPDOWN }),
  ).toThrow(/a Dropdown control needs values or valuesFrom/);
  expect(() =>
    validateParameterSpec({ name: 'Brand', control: ParameterControlType.LIST }),
  ).toThrow(/a List control needs values or valuesFrom/);
});

test('a control is checked against the parameter type: one table pins what each type can have', () => {
  const allowed: Record<ParameterType, ParameterControlType[]> = {
    [ParameterType.STRING]: [
      ParameterControlType.DROPDOWN,
      ParameterControlType.LIST,
      ParameterControlType.TEXT_FIELD,
    ],
    [ParameterType.INTEGER]: [
      ParameterControlType.SLIDER,
      ParameterControlType.TEXT_FIELD,
      ParameterControlType.DROPDOWN,
      ParameterControlType.LIST,
    ],
    [ParameterType.DECIMAL]: [
      ParameterControlType.SLIDER,
      ParameterControlType.TEXT_FIELD,
      ParameterControlType.DROPDOWN,
      ParameterControlType.LIST,
    ],
    [ParameterType.DATETIME]: [ParameterControlType.DATE_TIME_PICKER],
  };
  // a slider is given the range it needs, as a Dropdown or List control is given values
  const sliderRange = { minimumValue: 1, maximumValue: 10, stepSize: 1 };
  for (const paramType of Object.values(ParameterType)) {
    for (const control of Object.values(ParameterControlType)) {
      const listLike =
        control === ParameterControlType.DROPDOWN || control === ParameterControlType.LIST;
      const spec = {
        name: 'P',
        paramType,
        control,
        values: listLike ? ['1'] : undefined,
        ...(control === ParameterControlType.SLIDER ? sliderRange : {}),
      };
      if (allowed[paramType].includes(control)) {
        expect(() => validateParameterSpec(spec)).not.toThrow();
      } else {
        expect(() => validateParameterSpec(spec)).toThrow(
          new RegExp(`a ${paramType} parameter cannot have a ${control} control`),
        );
      }
    }
  }
  // the case the table exists for: a date picker over a String parameter
  expect(() =>
    validateParameterSpec({ name: 'Start', control: ParameterControlType.DATE_TIME_PICKER }),
  ).toThrow(/a String parameter cannot have a DateTimePicker control/);
});

test('multi and multiSelect are one setting: it drives the declaration and the control together, and the defaults agree', () => {
  const dropdown = {
    name: 'Region',
    control: ParameterControlType.DROPDOWN,
    values: ['EU', 'US'],
  };
  // no setting given: single-valued with a single-select control, the declaration the service already accepted
  expect(effectiveMulti(dropdown)).toBe(false);
  expect(ParamBuilder.declaration(dropdown).stringParameterDeclaration!.parameterValueType).toBe(
    'SINGLE_VALUED',
  );
  expect(ParamBuilder.standaloneControl(dropdown, 'sheet_x', {})!.dropdown!.typeProp).toBe(
    'SINGLE_SELECT',
  );
  expect(
    ParamBuilder.standaloneControl(
      { ...dropdown, control: ParameterControlType.LIST },
      'sheet_x',
      {},
    )!.list!.typeProp,
  ).toBe('SINGLE_SELECT');
  // an explicit multiSelect: true makes the declaration and the control multi together
  const multi = { ...dropdown, multiSelect: true };
  expect(effectiveMulti(multi)).toBe(true);
  expect(ParamBuilder.declaration(multi).stringParameterDeclaration!.parameterValueType).toBe(
    'MULTI_VALUED',
  );
  expect(ParamBuilder.standaloneControl(multi, 'sheet_x', {})!.dropdown!.typeProp).toBe(
    'MULTI_SELECT',
  );
  expect(
    ParamBuilder.standaloneControl({ ...multi, control: ParameterControlType.LIST }, 'sheet_x', {})!
      .list!.typeProp,
  ).toBe('MULTI_SELECT');
  // a String parameter with no control, and every other type, is single-valued
  expect(effectiveMulti({ name: 'S' })).toBe(false);
  expect(effectiveMulti({ name: 'N', paramType: ParameterType.INTEGER })).toBe(false);
  expect(
    effectiveMulti({
      name: 'N',
      paramType: ParameterType.DECIMAL,
      control: ParameterControlType.DROPDOWN,
      values: ['1'],
    }),
  ).toBe(false);
  // multiSelect: false makes both single
  const single = { ...dropdown, multiSelect: false };
  expect(ParamBuilder.declaration(single).stringParameterDeclaration!.parameterValueType).toBe(
    'SINGLE_VALUED',
  );
  expect(ParamBuilder.standaloneControl(single, 'sheet_x', {})!.dropdown!.typeProp).toBe(
    'SINGLE_SELECT',
  );
  // the deprecated multi is the same setting under the old name: it reaches the control as well
  const legacy = { ...dropdown, multi: true };
  expect(effectiveMulti(legacy)).toBe(true);
  expect(ParamBuilder.declaration(legacy).stringParameterDeclaration!.parameterValueType).toBe(
    'MULTI_VALUED',
  );
  expect(ParamBuilder.standaloneControl(legacy, 'sheet_x', {})!.dropdown!.typeProp).toBe(
    'MULTI_SELECT',
  );
  expect(
    ParamBuilder.declaration({ name: 'R', multi: true }).stringParameterDeclaration!
      .parameterValueType,
  ).toBe('MULTI_VALUED');
  // two spellings that disagree are refused
  expect(() => validateParameterSpec({ ...dropdown, multi: true, multiSelect: false })).toThrow(
    /multi \(true\) and multiSelect \(false\) are one setting and disagree/,
  );
  // a DateTime parameter has one value
  expect(() =>
    validateParameterSpec({ name: 'D', paramType: ParameterType.DATETIME, multiSelect: true }),
  ).toThrow(/a DateTime parameter is single-valued/);
});

test('defaultValues is read by String parameters only and refused on every other type', () => {
  for (const paramType of [ParameterType.INTEGER, ParameterType.DECIMAL, ParameterType.DATETIME]) {
    expect(() => validateParameterSpec({ name: 'P', paramType, defaultValues: ['1'] })).toThrow(
      new RegExp(`defaultValues is read by String parameters only, and this one is ${paramType}`),
    );
  }
  expect(() => validateParameterSpec({ name: 'P', defaultValues: ['a', 'b'] })).not.toThrow();
});

test('a numeric default is a plain decimal: empty, blank, hex, binary, octal and Infinity are refused', () => {
  const decl = (defaultValue: string) =>
    ParamBuilder.declaration({ name: 'N', paramType: ParameterType.DECIMAL, defaultValue });
  for (const ok of ['0', '-1.5', '+2', '.5', '3.', '1e3', '2.5E-2']) {
    expect(() => decl(ok)).not.toThrow();
  }
  for (const bad of ['', ' ', '0x10', '0b1', '0o7', 'Infinity', 'NaN', '1,5', 'abc', ' 1']) {
    expect(() => decl(bad)).toThrow(/Parameter 'N': default '.*' is not a decimal number/);
  }
  expect(() =>
    ParamBuilder.declaration({ name: 'I', paramType: ParameterType.INTEGER, defaultValue: '' }),
  ).toThrow(/Parameter 'I': default '' is not an integer/);
});

test('an Integer default is whole digits a number holds exactly: a fraction, an exponent and a value past 2^53 - 1 are refused by name', () => {
  const decl = (defaultValue: string) =>
    ParamBuilder.declaration({ name: 'Year', paramType: ParameterType.INTEGER, defaultValue });
  const largest = BigInt(Number.MAX_SAFE_INTEGER);
  for (const ok of ['0', '-0', '+7', '2026', '-12', String(largest), String(-largest)]) {
    expect(() => decl(ok)).not.toThrow();
  }
  expect(decl('2026').integerParameterDeclaration!.defaultValues).toEqual({
    staticValues: [2026],
  });
  expect(decl('-0').integerParameterDeclaration!.valueWhenUnset).toEqual({ customValue: 0 });
  for (const bad of ['2.5', '1e-3', '1e3', '3.', '.5', '0x10', ' 1', '1 ']) {
    expect(() => decl(bad)).toThrow(
      new RegExp(`Parameter 'Year': default '${bad.replace('.', '\\.')}' is not an integer`),
    );
  }
  // 2^53 and 2^53 + 1 convert to a double that is not a safe integer
  const past = [largest + BigInt(1), largest + BigInt(2), -(largest + BigInt(2))].map(String);
  for (const big of past) {
    expect(() => decl(big)).toThrow(
      new RegExp(
        `Parameter 'Year': default '${big}' is outside the integers a number holds exactly`,
      ),
    );
  }
  // a Decimal parameter keeps the plain-decimal rule
  expect(() =>
    ParamBuilder.declaration({ name: 'R', paramType: ParameterType.DECIMAL, defaultValue: '2.5' }),
  ).not.toThrow();
});

test('a dynamic default names the signed-in user column, the group column or both, and either column needs a dynamic default', () => {
  const sources = { Sales: 'sales-ds' };
  const dynamic = { dataset: 'Sales', column: 'brand' };
  expect(() => ParamBuilder.declaration({ name: 'Brand', dynamic }, sources)).toThrow(
    /Parameter 'Brand': a dynamic default needs dynamicUserNameColumn or dynamicGroupNameColumn/,
  );
  expect(() => validateParameterSpec({ name: 'Brand', dynamic })).toThrow(
    /a dynamic default needs dynamicUserNameColumn or dynamicGroupNameColumn/,
  );
  expect(() =>
    validateParameterSpec({ name: 'Brand', dynamic, dynamicUserNameColumn: 'login' }),
  ).not.toThrow();
  expect(() =>
    validateParameterSpec({ name: 'Brand', dynamic, dynamicGroupNameColumn: 'team' }),
  ).not.toThrow();
  expect(() => validateParameterSpec({ name: 'Brand', dynamicUserNameColumn: 'login' })).toThrow(
    /Parameter 'Brand': dynamicUserNameColumn is read only with `dynamic`/,
  );
  expect(() => validateParameterSpec({ name: 'Brand', dynamicGroupNameColumn: 'team' })).toThrow(
    /Parameter 'Brand': dynamicGroupNameColumn is read only with `dynamic`/,
  );
  expect(() =>
    validateParameterSpec({
      name: 'Brand',
      dynamicUserNameColumn: 'login',
      dynamicGroupNameColumn: 'team',
    }),
  ).toThrow(/dynamicUserNameColumn and dynamicGroupNameColumn is read only with `dynamic`/);
  // the Integer default column is keyed the same way: without stringColumn no user or group is mapped
  expect(() =>
    ParamBuilder.declaration(
      {
        name: 'Year',
        paramType: ParameterType.INTEGER,
        defaultFromColumn: { dataset: 'Sales', column: 'year' },
      },
      sources,
    ),
  ).toThrow(/Parameter 'Year': defaultFromColumn needs stringColumn/);
});

test('a bare declaration call, with no dataset map, names a dataset as written; a map that lacks the name refuses; an identifier is accepted in every member', () => {
  const link = { dataset: 'Sales', column: 'brand' };
  // no map given: the dataset name is the identifier, as before the map was threaded through
  const bare = ParamBuilder.declaration({ name: 'Brand', valuesFrom: link });
  expect(bare.stringParameterDeclaration!.name).toBe('Brand');
  expect(
    ParamBuilder.declaration({
      name: 'Brand',
      dynamic: link,
      dynamicUserNameColumn: 'login',
    }).stringParameterDeclaration!.defaultValues!.dynamicValue!.defaultValueColumn,
  ).toEqual({ dataSetIdentifier: 'Sales', columnName: 'brand' });
  expect(
    ParamBuilder.declaration({
      name: 'Year',
      paramType: ParameterType.INTEGER,
      defaultFromColumn: { dataset: 'Sales', column: 'year', stringColumn: 'label' },
    }).integerParameterDeclaration!.defaultValues!.dynamicValue!.userNameColumn,
  ).toEqual({ dataSetIdentifier: 'Sales', columnName: 'label' });
  // a map that was given and lacks the name still refuses it, naming the datasets
  expect(() =>
    ParamBuilder.declaration({ name: 'Brand', valuesFrom: link }, { Orders: 'orders-ds' }),
  ).toThrow(
    /valuesFrom names dataset 'Sales', which is not one of the dashboard's datasets \["Orders"\]/,
  );
  // the identifier names the dataset in every member
  const sources = { Sales: 'sales-ds' };
  const byId = { dataset: 'sales-ds', column: 'brand' };
  expect(
    ParamBuilder.declaration(
      { name: 'Brand', dynamic: byId, dynamicGroupNameColumn: 'team' },
      sources,
    ).stringParameterDeclaration!.defaultValues!.dynamicValue!.groupNameColumn,
  ).toEqual({ dataSetIdentifier: 'sales-ds', columnName: 'team' });
  expect(
    ParamBuilder.standaloneControl(
      { name: 'Brand', control: ParameterControlType.DROPDOWN, valuesFrom: byId },
      'sheet_x',
      sources,
    )!.dropdown!.selectableValues,
  ).toEqual({ linkToDataSetColumn: { dataSetIdentifier: 'sales-ds', columnName: 'brand' } });
  const rolling = (defaultDataset: string) =>
    ParamBuilder.declaration(
      {
        name: 'Start',
        paramType: ParameterType.DATETIME,
        defaultExpression: 'MAX({date})',
        defaultDataset,
      },
      sources,
    ).dateTimeParameterDeclaration!.defaultValues!.rollingDate!.dataSetIdentifier;
  expect(rolling('Sales')).toBe('sales-ds');
  expect(rolling('sales-ds')).toBe('sales-ds');
  // a name the map does not hold is refused here, as for every other member that names a dataset
  expect(() => rolling('Salez')).toThrow(
    /Parameter 'Start': defaultDataset names dataset 'Salez', which is not one of the dashboard's datasets \["Sales"\]/,
  );
  // a dataset called 'a-ds' next to one whose identifier is 'a-ds': the name of the second resolves to it alone, the shared word is ambiguous
  const collide = { 'a-ds': 'first-ds', B: 'a-ds' };
  const startOn = (defaultDataset: string) =>
    ParamBuilder.declaration(
      {
        name: 'Start',
        paramType: ParameterType.DATETIME,
        defaultExpression: 'MAX({date})',
        defaultDataset,
      },
      collide,
    ).dateTimeParameterDeclaration!.defaultValues!.rollingDate!.dataSetIdentifier;
  expect(startOn('B')).toBe('a-ds');
  expect(startOn('first-ds')).toBe('first-ds');
  expect(() => startOn('a-ds')).toThrow(
    /Parameter 'Start': defaultDataset names dataset 'a-ds', which matches 2 of the dashboard's datasets/,
  );
  // a call that was given no datasets names the dataset as written
  expect(
    ParamBuilder.declaration({
      name: 'Start',
      paramType: ParameterType.DATETIME,
      defaultExpression: 'MAX({date})',
      defaultDataset: 'Salez',
    }).dateTimeParameterDeclaration!.defaultValues!.rollingDate!.dataSetIdentifier,
  ).toBe('Salez');
});

test('a values link that names its dataset by identifier gets the same control title as one that names it by name', () => {
  const sources = { Sales: 'sales-ds' };
  const titles = { Sales: { brand: 'Brand Name' } };
  const control = (dataset: string) =>
    ParamBuilder.standaloneControl(
      {
        name: 'Brand_Param',
        control: ParameterControlType.DROPDOWN,
        valuesFrom: { dataset, column: 'brand' },
      },
      'sheet_x',
      sources,
      titles,
    )!.dropdown!;
  expect(control('Sales').title).toBe('Brand Name');
  expect(control('sales-ds').title).toBe('Brand Name');
  // an explicit controlTitle still wins
  expect(
    ParamBuilder.standaloneControl(
      {
        name: 'Brand_Param',
        control: ParameterControlType.DROPDOWN,
        controlTitle: 'Pick',
        valuesFrom: { dataset: 'sales-ds', column: 'brand' },
      },
      'sheet_x',
      sources,
      titles,
    )!.dropdown!.title,
  ).toBe('Pick');
});

test('the Integer-only and String-only members are refused on any other type with a type-named message, ahead of the column requirements', () => {
  const link = { dataset: 'Sales', column: 'year' };
  for (const paramType of [ParameterType.STRING, ParameterType.DECIMAL, ParameterType.DATETIME]) {
    const expected = new RegExp(
      `Parameter 'Year': defaultFromColumn \\(and its stringColumn\\) is read by Integer parameters only, and this one is ${paramType}`,
    );
    // with and without a stringColumn: the type is refused first, so adding the column is never offered as the fix
    expect(() =>
      validateParameterSpec({ name: 'Year', paramType, defaultFromColumn: link }),
    ).toThrow(expected);
    expect(() =>
      validateParameterSpec({
        name: 'Year',
        paramType,
        defaultFromColumn: { ...link, stringColumn: 'label' },
      }),
    ).toThrow(expected);
  }
  // Integer reads it, and still needs the stringColumn
  expect(() =>
    validateParameterSpec({
      name: 'Year',
      paramType: ParameterType.INTEGER,
      defaultFromColumn: { ...link, stringColumn: 'label' },
    }),
  ).not.toThrow();
  expect(() =>
    validateParameterSpec({
      name: 'Year',
      paramType: ParameterType.INTEGER,
      defaultFromColumn: link,
    }),
  ).toThrow(/defaultFromColumn needs stringColumn/);
  const dynamic = { dataset: 'Sales', column: 'brand' };
  for (const paramType of [ParameterType.INTEGER, ParameterType.DECIMAL, ParameterType.DATETIME]) {
    expect(() => validateParameterSpec({ name: 'Brand', paramType, dynamic })).toThrow(
      new RegExp(
        `Parameter 'Brand': dynamic is read by String parameters only, and this one is ${paramType}`,
      ),
    );
    expect(() =>
      validateParameterSpec({
        name: 'Brand',
        paramType,
        dynamic,
        dynamicUserNameColumn: 'login',
        dynamicGroupNameColumn: 'team',
      }),
    ).toThrow(
      new RegExp(
        `dynamic, dynamicUserNameColumn, dynamicGroupNameColumn are read by String parameters only, and this one is ${paramType}`,
      ),
    );
    // a dynamic column with no dynamic is named by its type too
    expect(() =>
      validateParameterSpec({ name: 'Brand', paramType, dynamicUserNameColumn: 'login' }),
    ).toThrow(
      new RegExp(
        `dynamicUserNameColumn is read by String parameters only, and this one is ${paramType}`,
      ),
    );
  }
  // String reads them
  expect(() =>
    validateParameterSpec({ name: 'Brand', dynamic, dynamicUserNameColumn: 'login' }),
  ).not.toThrow();
  // the refusal comes from the builders that take a spec
  expect(() =>
    ParamBuilder.declaration({ name: 'Brand', paramType: ParameterType.DECIMAL, dynamic }),
  ).toThrow(/dynamic is read by String parameters only/);
});
