// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  ColumnConfiguration,
  DecimalPlacesConfiguration,
  NegativeValueConfiguration,
  NegativeValueDisplayMode,
  NullValueFormatConfiguration,
  NumberFormatConfiguration,
  NumberScale,
  NumericSeparatorConfiguration,
  NumericSeparatorSymbol,
  Visibility,
} from '../generated';
// field-ref.ts imports Formats back; neither module reads the other while it loads, so the cycle is harmless.
import { FormatHint } from '../builders/field-ref';

/** How a negative value displays. OMIT emits no NegativeValueConfiguration and the service decides. */
export enum NegativeDisplay {
  POSITIVE = 'POSITIVE',
  NEGATIVE = 'NEGATIVE',
  OMIT = 'OMIT',
}

function separators(): NumericSeparatorConfiguration {
  return {
    decimalSeparator: NumericSeparatorSymbol.DOT,
    thousandsSeparator: { symbol: NumericSeparatorSymbol.COMMA, visibility: Visibility.VISIBLE },
  };
}
function places(n: number): DecimalPlacesConfiguration {
  return { decimalPlaces: n };
}
function nullString(s: string): NullValueFormatConfiguration {
  return { nullString: s };
}
function negative(mode: NegativeDisplay): NegativeValueConfiguration | undefined {
  if (mode === NegativeDisplay.OMIT) {
    return undefined;
  }
  return {
    displayMode:
      mode === NegativeDisplay.POSITIVE
        ? NegativeValueDisplayMode.POSITIVE
        : NegativeValueDisplayMode.NEGATIVE,
  };
}

/** Date display strings. The first two are QuickSight control display formats; the JODA_* ones are formatDate() patterns. */
export class DateFormat {
  public static readonly YYYY_MM_DD: string = 'YYYY/MM/DD';
  public static readonly MM_DD_YYYY: string = 'MM/DD/YYYY';
  public static readonly JODA_DAY: string = 'yyyy/MM/dd';
  public static readonly JODA_MONTH: string = 'yyyy/MM';
  public static readonly JODA_YEAR: string = 'yyyy';
  private constructor() {}
}

/**
 * Number format profiles. Each is a complete NumberFormatConfiguration; the visuals refuse anything
 * else in a measure's format slot, because a half-typed object serializes to an empty
 * FormatConfiguration and the loss shows only after deploy.
 *
 * `negative` has one rule on all three helpers: not passed means the helper's own default
 * (POSITIVE for currencyUsd, OMIT for the other two); OMIT always means "no configuration".
 */
export class Formats {
  public static currencyUsd(
    decimals: number = 2,
    scale: NumberScale = NumberScale.AUTO,
    negativeMode: NegativeDisplay = NegativeDisplay.POSITIVE,
  ): NumberFormatConfiguration {
    return {
      formatConfiguration: {
        currencyDisplayFormatConfiguration: {
          separatorConfiguration: separators(),
          symbol: 'USD',
          decimalPlacesConfiguration: places(decimals),
          numberScale: scale,
          negativeValueConfiguration: negative(negativeMode),
          nullValueFormatConfiguration: nullString('null'),
        },
      },
    };
  }
  public static percentage(
    decimals: number = 2,
    nullText: string = 'null',
    negativeMode: NegativeDisplay = NegativeDisplay.OMIT,
  ): NumberFormatConfiguration {
    return {
      formatConfiguration: {
        percentageDisplayFormatConfiguration: {
          separatorConfiguration: separators(),
          decimalPlacesConfiguration: places(decimals),
          negativeValueConfiguration: negative(negativeMode),
          nullValueFormatConfiguration: nullString(nullText),
        },
      },
    };
  }
  public static number(
    decimals: number = 0,
    scale: NumberScale = NumberScale.AUTO,
    suffix?: string,
    nullText: string = 'null',
    negativeMode: NegativeDisplay = NegativeDisplay.OMIT,
  ): NumberFormatConfiguration {
    return {
      formatConfiguration: {
        numberDisplayFormatConfiguration: {
          separatorConfiguration: separators(),
          decimalPlacesConfiguration: places(decimals),
          // NONE is left off here while currencyUsd writes it: both render unscaled (NONE is the
          // service default), and each form is the one the deployed dashboards of its kind carried.
          numberScale: scale === NumberScale.NONE ? undefined : scale,
          negativeValueConfiguration: negative(negativeMode),
          nullValueFormatConfiguration: nullString(nullText),
          suffix,
        },
      },
    };
  }

  public static readonly CURRENCY_USD: NumberFormatConfiguration = Formats.currencyUsd(
    2,
    NumberScale.AUTO,
  );
  public static readonly CURRENCY_USD_EXACT: NumberFormatConfiguration = Formats.currencyUsd(
    2,
    NumberScale.NONE,
  );
  public static readonly CURRENCY_USD_MILLIONS: NumberFormatConfiguration = Formats.currencyUsd(
    2,
    NumberScale.MILLIONS,
  );
  public static readonly PERCENTAGE: NumberFormatConfiguration = Formats.percentage(2);
  public static readonly INTEGER: NumberFormatConfiguration = Formats.number(0, NumberScale.AUTO);
  public static readonly DECIMAL_2: NumberFormatConfiguration = Formats.number(2, NumberScale.AUTO);
  /** Two decimals, no scale, suffix "x": a ratio such as return on spend. */
  public static readonly MULTIPLIER: NumberFormatConfiguration = Formats.number(
    2,
    NumberScale.NONE,
    'x',
  );

  /** The format a column hint resolves to. Null prints as "-"; negatives display POSITIVE. */
  public static forHint(hint: FormatHint): NumberFormatConfiguration {
    const common = {
      separatorConfiguration: separators(),
      negativeValueConfiguration: negative(NegativeDisplay.POSITIVE),
      nullValueFormatConfiguration: nullString('-'),
    };
    switch (hint) {
      case FormatHint.CURRENCY:
        return {
          formatConfiguration: {
            currencyDisplayFormatConfiguration: {
              ...common,
              symbol: 'USD',
              decimalPlacesConfiguration: places(2),
              numberScale: NumberScale.AUTO,
            },
          },
        };
      case FormatHint.PERCENT:
        // No suffix: a deployed percentage cell already shows "%".
        return {
          formatConfiguration: {
            percentageDisplayFormatConfiguration: {
              ...common,
              decimalPlacesConfiguration: places(2),
            },
          },
        };
      case FormatHint.NUMBER:
        // Two decimals: a number is not an integer, as columnConfiguration already tells the two apart.
        return {
          formatConfiguration: {
            numberDisplayFormatConfiguration: {
              ...common,
              decimalPlacesConfiguration: places(2),
            },
          },
        };
      case FormatHint.INTEGER:
        return {
          formatConfiguration: {
            numberDisplayFormatConfiguration: {
              ...common,
              decimalPlacesConfiguration: places(0),
            },
          },
        };
      default:
        throw new Error(
          `Invalid format '${hint}'. Must be one of: ${Object.values(FormatHint).sort().join(', ')}`,
        );
    }
  }

  /** A dashboard ColumnConfiguration for a column with a format hint. */
  public static columnConfiguration(
    columnName: string,
    datasetId: string,
    hint: FormatHint,
  ): ColumnConfiguration {
    const column = { dataSetIdentifier: datasetId, columnName };
    const sep = separators();
    switch (hint) {
      case FormatHint.PERCENT:
        return {
          column,
          formatConfiguration: {
            numberFormatConfiguration: {
              formatConfiguration: {
                percentageDisplayFormatConfiguration: {
                  separatorConfiguration: sep,
                  negativeValueConfiguration: { displayMode: NegativeValueDisplayMode.NEGATIVE },
                  nullValueFormatConfiguration: nullString('null'),
                },
              },
            },
          },
        };
      case FormatHint.CURRENCY:
        return {
          column,
          formatConfiguration: {
            numberFormatConfiguration: {
              formatConfiguration: {
                currencyDisplayFormatConfiguration: { symbol: 'USD', separatorConfiguration: sep },
              },
            },
          },
        };
      case FormatHint.NUMBER:
        return {
          column,
          formatConfiguration: {
            numberFormatConfiguration: {
              formatConfiguration: {
                numberDisplayFormatConfiguration: { separatorConfiguration: sep },
              },
            },
          },
        };
      case FormatHint.INTEGER:
        return {
          column,
          formatConfiguration: {
            numberFormatConfiguration: {
              formatConfiguration: {
                numberDisplayFormatConfiguration: {
                  decimalPlacesConfiguration: places(0),
                  separatorConfiguration: sep,
                },
              },
            },
          },
        };
      default:
        throw new Error(
          `Column '${columnName}' has unsupported format '${hint}'. Supported formats: ${Object.values(FormatHint).sort().join(', ')}`,
        );
    }
  }
  private constructor() {}
}
