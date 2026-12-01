// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ExpressionError } from '../../src/errors';
import { TableConditionalFormattingOption } from '../../src/generated';
import { ConditionalFormat } from '../../src/visuals/conditional';
import { ThemeColors } from '../../src/visuals/theme';

test('inRange builds a background cell rule with both bounds', () => {
  expect(ConditionalFormat.inRange('accuracy.val.1', '#2CAD00', 90, 110)).toEqual({
    cell: {
      fieldId: 'accuracy.val.1',
      textFormat: {
        backgroundColor: {
          solid: {
            expression: '{accuracy.val.1} >= 90 AND {accuracy.val.1} <= 110',
            color: '#2CAD00',
          },
        },
        textColor: undefined,
      },
    },
  });
});

test('inRange refuses no bounds and inverted bounds', () => {
  expect(() => ConditionalFormat.inRange('f', '#000000')).toThrow(
    /at least one of minVal or maxVal/,
  );
  expect(() => ConditionalFormat.inRange('f', '#000000', 5, 1)).toThrow(
    /minVal \(5\) > maxVal \(1\)/,
  );
});

const expressionOf = (rule: TableConditionalFormattingOption): string =>
  rule.cell!.textFormat!.backgroundColor!.solid!.expression!;

/** Each iconUpDown rule writes its condition twice, once for the text color and once for the caret. */
const iconConditions = (fieldId: string) =>
  ConditionalFormat.iconUpDown(fieldId).map((r) => [
    r.primaryValue!.textColor!.solid!.expression,
    r.primaryValue!.icon!.customCondition!.expression,
  ]);

test('equalTo writes the value as the single-quoted string literal of the expression grammar; threshold colors text by default', () => {
  expect(expressionOf(ConditionalFormat.equalTo('s.grp.1', 'OK', '#FF8700'))).toBe(
    "{s.grp.1} = 'OK'",
  );
  expect(ConditionalFormat.threshold('v', '{v} < 0', '#DE3B00').cell!.textFormat).toEqual({
    backgroundColor: undefined,
    textColor: { solid: { expression: '{v} < 0', color: '#DE3B00' } },
  });
});

test('iconUpDown emits two primary-value rules with carets in the theme colors', () => {
  const rules = ConditionalFormat.iconUpDown('cost.0.v1');
  expect(rules).toHaveLength(2);
  expect(rules[0].primaryValue!.icon).toEqual({
    customCondition: {
      expression: 'percentDifference({cost.0.v1}) > 0.0',
      iconOptions: { icon: 'CARET_UP' },
      color: ThemeColors.DEFAULT.positive,
    },
  });
  expect(rules[1].primaryValue!.textColor!.solid!.color).toBe(ThemeColors.DEFAULT.negative);
});

test('comparisonUpDown emits four comparison-value rules and accuracyGreenYellowRed three ranges', () => {
  expect(ConditionalFormat.comparisonUpDown('{a} > 0', '{a} < 0')).toHaveLength(4);
  const accuracy = ConditionalFormat.accuracyGreenYellowRed('accuracy');
  expect(accuracy.map((r) => r.cell!.textFormat!.backgroundColor!.solid!.expression)).toEqual([
    '{accuracy} >= 90 AND {accuracy} <= 110',
    '{accuracy} >= 80 AND {accuracy} <= 120',
    '{accuracy} >= 0',
  ]);
});

test('equalTo renders the value through the expression literal: quotes inside are kept, an apostrophe and a backslash are escaped', () => {
  expect(expressionOf(ConditionalFormat.equalTo('s', 'say "hi"', '#FF8700'))).toBe(
    `{s} = 'say "hi"'`,
  ); // a double quote needs no escape inside the grammar's single-quoted literal
  expect(expressionOf(ConditionalFormat.equalTo('s', "it's", '#FF8700'))).toBe("{s} = 'it\\'s'");
  expect(expressionOf(ConditionalFormat.equalTo('s', 'trailing\\', '#FF8700'))).toBe(
    "{s} = 'trailing\\\\'",
  ); // This library escapes a backslash inside a literal as \\
  expect(() => ConditionalFormat.equalTo('s', 'tab\there', '#FF8700')).toThrow(ExpressionError);
  expect(() => ConditionalFormat.equalTo('s', 'tab\there', '#FF8700')).toThrow(
    /cannot be written as a QuickSight string literal/,
  ); // no escape is documented for a control character
});

test('a field id holding a closing brace is written escaped by the rules that reference the field', () => {
  // This library writes a closing brace inside a name as \}.
  expect(expressionOf(ConditionalFormat.equalTo('a}b', 'OK', '#FF8700'))).toBe("{a\\}b} = 'OK'");
  expect(expressionOf(ConditionalFormat.inRange('a}b', '#FF8700', 1))).toBe('{a\\}b} >= 1');
  // both copies of each iconUpDown condition, the text color's and the caret's
  expect(iconConditions('a}b')).toEqual([
    ['percentDifference({a\\}b}) > 0.0', 'percentDifference({a\\}b}) > 0.0'],
    ['percentDifference({a\\}b}) < 0.0', 'percentDifference({a\\}b}) < 0.0'],
  ]);
  expect(ConditionalFormat.accuracyGreenYellowRed('a}b').map(expressionOf)).toEqual([
    '{a\\}b} >= 90 AND {a\\}b} <= 110',
    '{a\\}b} >= 80 AND {a\\}b} <= 120',
    '{a\\}b} >= 0',
  ]);
});

test('a field id holding an opening brace is written as it is by the rules that reference the field', () => {
  // This library ends a name at the first closing brace that no backslash escapes,
  // so an opening brace needs no escape.
  expect(expressionOf(ConditionalFormat.equalTo('a{b', 'OK', '#FF8700'))).toBe("{a{b} = 'OK'");
  expect(expressionOf(ConditionalFormat.inRange('a{b', '#FF8700', 1))).toBe('{a{b} >= 1');
  // both copies of each iconUpDown condition, the text color's and the caret's
  expect(iconConditions('a{b')).toEqual([
    ['percentDifference({a{b}) > 0.0', 'percentDifference({a{b}) > 0.0'],
    ['percentDifference({a{b}) < 0.0', 'percentDifference({a{b}) < 0.0'],
  ]);
  expect(ConditionalFormat.accuracyGreenYellowRed('a{b').map(expressionOf)).toEqual([
    '{a{b} >= 90 AND {a{b} <= 110',
    '{a{b} >= 80 AND {a{b} <= 120',
    '{a{b} >= 0',
  ]);
});

test('an empty field id is refused by the rules that reference the field', () => {
  expect(() => ConditionalFormat.equalTo('', 'OK', '#FF8700')).toThrow(ExpressionError);
  expect(() => ConditionalFormat.equalTo('', 'OK', '#FF8700')).toThrow(/name may not be empty/);
  expect(() => ConditionalFormat.inRange('', '#FF8700', 1)).toThrow(/name may not be empty/);
  expect(() => ConditionalFormat.iconUpDown('')).toThrow(/name may not be empty/);
  expect(() => ConditionalFormat.accuracyGreenYellowRed('')).toThrow(/name may not be empty/);
});

test('inRange refuses a non-finite bound instead of writing NaN or Infinity into the expression', () => {
  expect(() => ConditionalFormat.inRange('f', '#FF8700', NaN)).toThrow(ExpressionError);
  expect(() => ConditionalFormat.inRange('f', '#FF8700', NaN)).toThrow(/must be finite, got NaN/);
  expect(() => ConditionalFormat.inRange('f', '#FF8700', 0, NaN)).toThrow(
    /must be finite, got NaN/,
  );
  expect(() => ConditionalFormat.inRange('f', '#FF8700', -Infinity, 1)).toThrow(/must be finite/);
  expect(expressionOf(ConditionalFormat.inRange('f', '#FF8700', 0.5))).toBe('{f} >= 0.5');
  expect(expressionOf(ConditionalFormat.inRange('f', '#FF8700', undefined, -3))).toBe('{f} <= -3');
});

test('a non-default ThemeColors is carried through iconUpDown and accuracyGreenYellowRed', () => {
  const theme = new ThemeColors({
    positive: '#111111',
    negative: '#222222',
    warning: '#333333',
    neutral: '#444444',
  });
  const rules = ConditionalFormat.iconUpDown('cost.0.v1', theme);
  expect(rules[0].primaryValue!.textColor!.solid!.color).toBe('#111111');
  expect(rules[0].primaryValue!.icon!.customCondition!.color).toBe('#111111');
  expect(rules[1].primaryValue!.textColor!.solid!.color).toBe('#222222');
  expect(rules[1].primaryValue!.icon!.customCondition!.color).toBe('#222222');
  const accuracy = ConditionalFormat.accuracyGreenYellowRed(
    'accuracy',
    undefined,
    undefined,
    theme,
  );
  expect(accuracy.map((r) => r.cell!.textFormat!.backgroundColor!.solid!.color)).toEqual([
    '#111111',
    '#333333',
    '#222222',
  ]);
  const cmp = ConditionalFormat.comparisonUpDown('{a} > 0', '{a} < 0', theme);
  expect(cmp[0].comparisonValue!.textColor!.solid!.color).toBe('#111111');
  expect(cmp[3].comparisonValue!.icon!.customCondition!.color).toBe('#222222');
});
