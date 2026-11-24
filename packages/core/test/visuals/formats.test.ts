// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { FormatHint } from '../../src/builders/field-ref';
import { DateFormat, Formats, NegativeDisplay } from '../../src/visuals/formats';
import { NumberScale } from '../../src/generated';

test('CURRENCY_USD is the full typed currency format with POSITIVE negatives', () => {
  expect(Formats.CURRENCY_USD).toEqual({
    formatConfiguration: {
      currencyDisplayFormatConfiguration: {
        separatorConfiguration: {
          decimalSeparator: 'DOT',
          thousandsSeparator: { symbol: 'COMMA', visibility: 'VISIBLE' },
        },
        symbol: 'USD',
        decimalPlacesConfiguration: { decimalPlaces: 2 },
        numberScale: 'AUTO',
        negativeValueConfiguration: { displayMode: 'POSITIVE' },
        nullValueFormatConfiguration: { nullString: 'null' },
      },
    },
  });
});

test('percentage and number carry no negative configuration unless asked', () => {
  expect(
    Formats.PERCENTAGE.formatConfiguration!.percentageDisplayFormatConfiguration!
      .negativeValueConfiguration,
  ).toBeUndefined();
  expect(
    Formats.number(1, NumberScale.AUTO, undefined, 'n/a', NegativeDisplay.NEGATIVE)
      .formatConfiguration!.numberDisplayFormatConfiguration,
  ).toMatchObject({
    negativeValueConfiguration: { displayMode: 'NEGATIVE' },
    nullValueFormatConfiguration: { nullString: 'n/a' },
  });
});

test('NumberScale.NONE omits numberScale on a number format and MULTIPLIER carries the x suffix', () => {
  expect(Formats.MULTIPLIER.formatConfiguration!.numberDisplayFormatConfiguration).toMatchObject({
    suffix: 'x',
    decimalPlacesConfiguration: { decimalPlaces: 2 },
  });
  expect(
    Formats.MULTIPLIER.formatConfiguration!.numberDisplayFormatConfiguration!.numberScale,
  ).toBeUndefined();
});

test('forHint prints null as "-" and shows negatives POSITIVE; percent has no suffix', () => {
  const pct = Formats.forHint(FormatHint.PERCENT).formatConfiguration!
    .percentageDisplayFormatConfiguration!;
  expect(pct.nullValueFormatConfiguration).toEqual({ nullString: '-' });
  expect(pct.negativeValueConfiguration).toEqual({ displayMode: 'POSITIVE' });
  expect(pct.suffix).toBeUndefined();
  expect(
    Formats.forHint(FormatHint.INTEGER).formatConfiguration!.numberDisplayFormatConfiguration!
      .decimalPlacesConfiguration,
  ).toEqual({ decimalPlaces: 0 });
});

test('columnConfiguration per hint matches the source shapes', () => {
  expect(Formats.columnConfiguration('Share', 'DS', FormatHint.PERCENT)).toEqual({
    column: { dataSetIdentifier: 'DS', columnName: 'Share' },
    formatConfiguration: {
      numberFormatConfiguration: {
        formatConfiguration: {
          percentageDisplayFormatConfiguration: {
            separatorConfiguration: {
              decimalSeparator: 'DOT',
              thousandsSeparator: { symbol: 'COMMA', visibility: 'VISIBLE' },
            },
            negativeValueConfiguration: { displayMode: 'NEGATIVE' },
            nullValueFormatConfiguration: { nullString: 'null' },
          },
        },
      },
    },
  });
  expect(
    Formats.columnConfiguration('Units', 'DS', FormatHint.INTEGER).formatConfiguration!
      .numberFormatConfiguration!.formatConfiguration!.numberDisplayFormatConfiguration!
      .decimalPlacesConfiguration,
  ).toEqual({ decimalPlaces: 0 });
  expect(() => Formats.forHint('money' as FormatHint)).toThrow(/Invalid format 'money'/);
  expect(() => Formats.columnConfiguration('X', 'DS', 'money' as FormatHint)).toThrow(
    /Column 'X' has unsupported format 'money'/,
  );
  expect(
    Formats.columnConfiguration('Spend', 'DS', FormatHint.CURRENCY).formatConfiguration!
      .numberFormatConfiguration!.formatConfiguration!.currencyDisplayFormatConfiguration!.symbol,
  ).toBe('USD');
  expect(
    Formats.columnConfiguration('Qty', 'DS', FormatHint.NUMBER).formatConfiguration!
      .numberFormatConfiguration!.formatConfiguration!.numberDisplayFormatConfiguration!
      .decimalPlacesConfiguration,
  ).toBeUndefined();
});

test('the number hint formats with two decimals and the integer hint with none, as the column configurations tell them apart', () => {
  const places = (h: FormatHint) =>
    Formats.forHint(h).formatConfiguration!.numberDisplayFormatConfiguration!
      .decimalPlacesConfiguration!.decimalPlaces;
  expect(places(FormatHint.NUMBER)).toBe(2);
  expect(places(FormatHint.INTEGER)).toBe(0);
});

test('date formats are the two control display strings and the three formatDate patterns', () => {
  expect([
    DateFormat.YYYY_MM_DD,
    DateFormat.MM_DD_YYYY,
    DateFormat.JODA_DAY,
    DateFormat.JODA_MONTH,
    DateFormat.JODA_YEAR,
  ]).toEqual(['YYYY/MM/DD', 'MM/DD/YYYY', 'yyyy/MM/dd', 'yyyy/MM', 'yyyy']);
});
