// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  ParameterControlType,
  ParameterRef,
  ParameterType,
} from '../../src/builders/parameter-ref';

test('expr() is the dollar-brace reference and param() renders the same', () => {
  const p = new ParameterRef({
    name: 'SelectedYear',
    paramType: ParameterType.INTEGER,
    defaultValue: '2026',
  });
  expect(p.expr()).toBe('${SelectedYear}');
  expect(p.param().render()).toBe('${SelectedYear}');
});

test('dropdown() defaults the title to the name, carries values and multi-select', () => {
  const p = new ParameterRef({
    name: 'Period',
    valuesFrom: { dataset: 'Sales', column: 'Period' },
    multiSelect: true,
  });
  expect(p.dropdown({ values: ['Weekly', 'Monthly'] })).toEqual({
    parameterName: 'Period',
    paramType: ParameterType.STRING,
    controlType: ParameterControlType.DROPDOWN,
    title: 'Period',
    values: ['Weekly', 'Monthly'],
    valuesFrom: { dataset: 'Sales', column: 'Period' },
    multiSelect: true,
    defaultValue: undefined,
  });
  expect(p.listControl().multiSelect).toBe(true);
  expect(p.datePicker({ title: 'Start' })).toMatchObject({
    controlType: ParameterControlType.DATE_TIME_PICKER,
    title: 'Start',
    values: undefined,
    valuesFrom: undefined,
  });
});

test("a control's multi-select defaults to the parameter's own, as a dataset declares it; an option overrides it", () => {
  const single = new ParameterRef({ name: 'Region', multiSelect: false });
  expect(single.dropdown().multiSelect).toBe(false);
  expect(single.listControl().multiSelect).toBe(false);
  expect(single.dropdown({ multiSelect: true }).multiSelect).toBe(true);
  const multi = new ParameterRef({ name: 'Regions', multiSelect: true });
  expect(multi.dropdown().multiSelect).toBe(true);
  expect(multi.listControl({ multiSelect: false }).multiSelect).toBe(false);
});

test('single-value controls refuse a value list or a multi-select flag instead of dropping it', () => {
  const p = new ParameterRef({ name: 'Start', paramType: ParameterType.DATETIME });
  expect(() => p.datePicker({ values: ['2026-01-01'] })).toThrow(
    /ParameterRef 'Start': datePicker\(\) cannot use values; a datePicker is a single value/,
  );
  expect(() => p.textField({ multiSelect: true })).toThrow(/textField\(\) cannot use multiSelect/);
  expect(() => p.slider({ values: ['1'], multiSelect: false })).toThrow(
    /slider\(\) cannot use values or multiSelect/,
  );
  expect(p.textField({ title: 'Free text' })).toMatchObject({
    controlType: ParameterControlType.TEXT_FIELD,
    title: 'Free text',
    values: undefined,
    valuesFrom: undefined,
  });
  expect(p.slider()).toMatchObject({ controlType: ParameterControlType.SLIDER, title: 'Start' });
});

test('an empty parameter name is refused by expr() and param() alike, through the one node check', () => {
  const empty = new ParameterRef({ name: '' });
  expect(() => empty.expr()).toThrow(/A parameter name may not be empty/);
  expect(() => empty.param()).toThrow(/A parameter name may not be empty/);
  expect(() => new ParameterRef({ name: 'a}b' }).expr()).toThrow(/may not hold a brace/);
});

describe('multiSelect default', () => {
  test('an omitted flag is false: a multi-valued parameter still emits single-select controls', () => {
    const p = new ParameterRef({
      name: 'Regions',
      valuesFrom: { dataset: 'Sales', column: 'Region' },
    });
    expect(p.multiSelect).toBe(false);
    expect(p.dropdown().multiSelect).toBe(false);
    expect(p.listControl().multiSelect).toBe(false);
  });

  test('multiSelect: true emits multi-select controls', () => {
    const p = new ParameterRef({ name: 'Regions', multiSelect: true });
    expect(p.multiSelect).toBe(true);
    expect(p.dropdown().multiSelect).toBe(true);
    expect(p.listControl().multiSelect).toBe(true);
  });

  test('a single-valued parameter is unchanged', () => {
    const p = new ParameterRef({ name: 'Region', multiSelect: false });
    expect(p.dropdown().multiSelect).toBe(false);
    expect(p.dropdown({ multiSelect: true }).multiSelect).toBe(true);
  });
});
