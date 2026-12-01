// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { RegistrySchema, SchemaNode } from '../../src/types';

export const FLOW = 'AWS::QuickSight::Flow';

/**
 * The root of a resource shaped like AWS::QuickSight::Flow, the way its registry schema writes it: closed, with FlowDefinition `{}`
 * and required. `properties` adds members or replaces one in place; `definitions` is the schema's definitions table; `typeName`
 * gives the same shape to another resource, for the rows that load two.
 */
export function flowSchema(
  properties: Record<string, SchemaNode> = {},
  definitions: Record<string, SchemaNode> = {},
  typeName: string = FLOW,
): RegistrySchema {
  return {
    typeName,
    additionalProperties: false,
    primaryIdentifier: ['/properties/Arn'],
    readOnlyProperties: ['/properties/Arn', '/properties/FlowId'],
    createOnlyProperties: ['/properties/AwsAccountId'],
    required: ['AwsAccountId', 'Name', 'FlowDefinition'],
    definitions,
    properties: {
      Arn: { type: 'string' },
      AwsAccountId: { type: 'string', minLength: 12, maxLength: 12, pattern: '^[0-9]{12}$' },
      FlowId: { type: 'string' },
      Name: { type: 'string', minLength: 1, maxLength: 128 },
      FlowDefinition: {},
      ...properties,
    },
  };
}
