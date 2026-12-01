// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { BinaryOp, BinaryOperator, Expr, Field, Lit } from '../expr';
import {
  ConditionalFormattingColor,
  ConditionalFormattingIcon,
  Icon,
  KPIConditionalFormattingOption,
  TableConditionalFormattingOption,
  TextConditionalFormat,
} from '../generated';
import { ThemeColors } from './theme';

export interface NumberRange {
  readonly low: number;
  readonly high: number;
}

function solid(expression: string, color: string): ConditionalFormattingColor {
  return { solid: { expression, color } };
}

function caret(expression: string, icon: Icon, color: string): ConditionalFormattingIcon {
  return { customCondition: { expression, iconOptions: { icon }, color } };
}

function textFormat(expression: string, color: string, bgColor: boolean): TextConditionalFormat {
  return {
    backgroundColor: bgColor ? solid(expression, color) : undefined,
    textColor: bgColor ? undefined : solid(expression, color),
  };
}

function cell(fieldId: string, fmt: TextConditionalFormat): TableConditionalFormattingOption {
  return { cell: { fieldId, textFormat: fmt } };
}

/** `{fieldId} <op> <number>`: the field as a Field node (one name check: non-empty) and the bound as a number literal (finite, plain decimal form). */
function compare(fieldId: string, op: BinaryOperator, bound: number): Expr {
  return new BinaryOp(op, new Field(fieldId), Lit.numValue(bound));
}

/**
 * Reusable conditional-format rules. `fieldId` is the field id in the visual's wells (QsTable also accepts a column name and
 * maps it). `inRange` and `equalTo` are named around jsii: `range` is a Go reserved word and `equals` a forbidden member name.
 *
 * The expressions these rules write are rendered through the expression module's nodes (Field, Lit, BinaryOp), never by
 * string interpolation, so a field name and a literal have one spelling and one escaping everywhere in the package: a field
 * name is refused only when it is empty, an opening brace in it is written as it is and a closing brace is written
 * escaped, a value is written as the grammar's single-quoted literal with `'` and a backslash escaped (the escapes of a name
 * and of a literal are this library's choice, not confirmed against the service; see Field and Lit.strValue), a value holding
 * a control character is refused (no escape is documented for it), and a non-finite bound is refused (NaN would pass a
 * `minVal > maxVal` check and render as text the service cannot read). `threshold` and `comparisonUpDown` take expression
 * text the caller has already written.
 */
export class ConditionalFormat {
  /** A cell rule that fires when the field is within the given bounds; at least one bound is required. */
  public static inRange(
    fieldId: string,
    color: string,
    minVal?: number,
    maxVal?: number,
    bgColor: boolean = true,
  ): TableConditionalFormattingOption {
    if (minVal === undefined && maxVal === undefined) {
      throw new Error('ConditionalFormat.inRange() requires at least one of minVal or maxVal');
    }
    if (minVal !== undefined && maxVal !== undefined && minVal > maxVal) {
      throw new Error(`ConditionalFormat.inRange() minVal (${minVal}) > maxVal (${maxVal})`);
    }
    const parts: Expr[] = [];
    if (minVal !== undefined) {
      parts.push(compare(fieldId, BinaryOperator.GE, minVal));
    }
    if (maxVal !== undefined) {
      parts.push(compare(fieldId, BinaryOperator.LE, maxVal));
    }
    const expression = parts.reduce((l, r) => new BinaryOp(BinaryOperator.AND, l, r));
    return cell(fieldId, textFormat(expression.render(), color, bgColor));
  }

  /** A cell rule that fires when the field equals the given text, written as the grammar's single-quoted string literal. */
  public static equalTo(
    fieldId: string,
    value: string,
    color: string,
    bgColor: boolean = true,
  ): TableConditionalFormattingOption {
    const expression = new BinaryOp(BinaryOperator.EQ, new Field(fieldId), Lit.strValue(value));
    return cell(fieldId, textFormat(expression.render(), color, bgColor));
  }

  /** A cell rule that fires when the given expression holds; it colors the text unless `bgColor` is set. */
  public static threshold(
    fieldId: string,
    expression: string,
    color: string,
    bgColor: boolean = false,
  ): TableConditionalFormattingOption {
    return cell(fieldId, textFormat(expression, color, bgColor));
  }

  /** KPI primary value colored and careted by the sign of percentDifference({fieldId}). */
  public static iconUpDown(
    fieldId: string,
    theme: ThemeColors = ThemeColors.DEFAULT,
  ): KPIConditionalFormattingOption[] {
    // The field reference through the Field node (its name check); the table calculation around it and the `0.0` the
    // service compares against are written as text, because the function's node form takes the sort and lookup arguments
    // this KPI shorthand does not have and a number literal would write the bound as `0`.
    const field = new Field(fieldId).render();
    const pos = `percentDifference(${field}) > 0.0`;
    const neg = `percentDifference(${field}) < 0.0`;
    return [
      {
        primaryValue: {
          textColor: solid(pos, theme.positive),
          icon: caret(pos, Icon.CARET_UP, theme.positive),
        },
      },
      {
        primaryValue: {
          textColor: solid(neg, theme.negative),
          icon: caret(neg, Icon.CARET_DOWN, theme.negative),
        },
      },
    ];
  }

  /** KPI comparison value colored and careted by two caller-supplied expressions. */
  public static comparisonUpDown(
    posExpr: string,
    negExpr: string,
    theme: ThemeColors = ThemeColors.DEFAULT,
  ): KPIConditionalFormattingOption[] {
    return [
      { comparisonValue: { textColor: solid(posExpr, theme.positive) } },
      { comparisonValue: { textColor: solid(negExpr, theme.negative) } },
      { comparisonValue: { icon: caret(posExpr, Icon.CARET_UP, theme.positive) } },
      { comparisonValue: { icon: caret(negExpr, Icon.CARET_DOWN, theme.negative) } },
    ];
  }

  /** Three background rules: positive color inside the green range, warning color inside the yellow range, negative color from zero up. */
  public static accuracyGreenYellowRed(
    fieldId: string,
    green: NumberRange = { low: 90, high: 110 },
    yellow: NumberRange = { low: 80, high: 120 },
    theme: ThemeColors = ThemeColors.DEFAULT,
  ): TableConditionalFormattingOption[] {
    return [
      ConditionalFormat.inRange(fieldId, theme.positive, green.low, green.high),
      ConditionalFormat.inRange(fieldId, theme.warning, yellow.low, yellow.high),
      ConditionalFormat.inRange(fieldId, theme.negative, 0),
    ];
  }

  private constructor() {}
}
