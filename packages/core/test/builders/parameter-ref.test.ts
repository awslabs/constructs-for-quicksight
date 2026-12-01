// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  ParameterControlType,
  ParameterRef,
  ParameterType,
} from '../../src/builders/parameter-ref';
import { Expressions, Param } from '../../src/expr';
import { CFQ_PARAMS_002 } from '../../src/rules/params/CFQ-PARAMS-002';
import { thrownBy } from '../expr/thrown-by';
import { ctx, dashboard, typedParameter } from '../rules/fixtures';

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

test('a name no parameter declaration can hold is refused when the ParameterRef is built; the node it renders through refuses only an empty name', () => {
  // CFQ-PARAMS-002 admits a declaration Name of letters and digits only, so no declaration can hold
  // any other name and a reference to one could not resolve. It is refused before a control or an
  // expression is written for it.
  const refusal = (name: unknown) =>
    new Error(
      `ParameterRef name ${JSON.stringify(name)} must match ^[a-zA-Z0-9]+$, the pattern CFQ-PARAMS-002 requires of a declared parameter name`,
    );
  for (const name of ['', 'aws:user', 'a{b', 'My Param', 'Region_2', 'a-b', 'Région']) {
    expect(() => new ParameterRef({ name })).toThrow(refusal(name));
  }
  // a name that is not a string, as a caller in another language can pass, is refused the same way
  expect(() => new ParameterRef({ name: null as unknown as string })).toThrow(refusal(null));
  for (const name of ['Region', 'Year2026', '2026', 'x']) {
    expect(new ParameterRef({ name }).expr()).toBe('${' + name + '}');
  }
  // The Param node keeps its own check, which refuses only an empty name, so an expression can still
  // read $aws:user or ${a{b}; such a read is reported as an undeclared parameter.
  expect(new Param('aws:user').render()).toBe('${aws:user}');
  const read = Expressions.parse('$aws:user');
  expect(read).toBeInstanceOf(Param);
  expect([(read as Param).name, read.render()]).toEqual(['aws:user', '${aws:user}']);
  expect(new Param('a{b').render()).toBe('${a{b}');
  expect(() => new Param('')).toThrow(new Error('A parameter name may not be empty'));
});

test('a ParameterRef refuses exactly the names CFQ-PARAMS-002 flags in a parameter declaration', () => {
  const flagged = (name: string) =>
    CFQ_PARAMS_002.check(ctx(dashboard({ parameters: [typedParameter('String', name)] }))).length >
    0;
  const refused = (name: string) => thrownBy(() => new ParameterRef({ name })) !== undefined;
  const passes = ['Region', 'Year2026', '2026', 'x'];
  const fails = ['', 'aws:user', 'a{b', 'My Param', 'Region_2', 'a-b', 'Région'];
  // the rule passes the first names and flags the others, so a ParameterRef that refused every name,
  // or none, would disagree with it
  expect([...passes, ...fails].filter(flagged)).toEqual(fails);
  expect([...passes, ...fails].filter((name) => refused(name) !== flagged(name))).toEqual([]);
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
