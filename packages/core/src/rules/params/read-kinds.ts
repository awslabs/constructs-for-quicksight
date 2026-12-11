// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { dynamicTextParameterReferences, textParameterReferences } from '../expr-text';

/**
 * Every kind of parameter read that the validator's scans know, in one place. CFQ-PARAMS-001 and CFQ-PARAMS-004 take the members and
 * the text readers they scan from here, and so does the family builder's read scan, which decides what a dashboard declares for a pair
 * that does not write there. A kind added here is therefore read by all of them, and a kind that is not added here is read by none.
 */
export const READ_KINDS = {
  /** The members whose string value is a QuickSight expression, which reads a parameter as ${name} or $name. */
  expressionKeys: ['Expression', 'ConditionExpression', 'ConditionalFormattingExpression'],
  /** The members through which a control, a filter, an action or a range bound names a parameter. */
  parameterKeys: ['SourceParameterName', 'ParameterName', 'DestinationParameterName', 'Parameter'],
  /** The functions that read a parameter out of a text: `<<$name>>`, and `${name}`. */
  textReaders: [dynamicTextParameterReferences, textParameterReferences],
} as const;
