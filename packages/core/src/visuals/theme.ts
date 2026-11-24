// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

export interface ThemeColorsProps {
  readonly positive: string;
  readonly negative: string;
  readonly warning: string;
  readonly neutral: string;
}

/**
 * Conditional-format colors, a value passed to `ConditionalFormat` and defaulting to `DEFAULT`.
 */
export class ThemeColors {
  public static readonly DEFAULT: ThemeColors = new ThemeColors({
    positive: '#2CAD00',
    negative: '#DE3B00',
    warning: '#FF8700',
    neutral: '#CCCCCC',
  });

  public readonly positive: string;
  public readonly negative: string;
  public readonly warning: string;
  public readonly neutral: string;

  public constructor(props: ThemeColorsProps) {
    this.positive = props.positive;
    this.negative = props.negative;
    this.warning = props.warning;
    this.neutral = props.neutral;
  }
}
