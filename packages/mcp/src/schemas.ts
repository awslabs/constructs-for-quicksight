// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as z from 'zod/v4';
import { QsType, ResourceType } from '@cfq/core';

/** Built from the core enum so a new QsType member needs no change here. */
export const qsTypeSchema = z.enum(QsType);

/** ColumnSchema as the wire form spells it: the wire key is qsType, not type. */
export const columnSchemaSchema = z.strictObject({
  name: z.string().min(1),
  qsType: qsTypeSchema,
  nullable: z.boolean().optional(),
  description: z.string().optional(),
});

export const parameterSchemaSchema = z.strictObject({
  name: z.string().min(1),
  qsType: qsTypeSchema,
  multiValue: z.boolean().optional(),
});

export const tableSchemaSchema = z.strictObject({
  name: z.string().min(1),
  columns: z.array(columnSchemaSchema),
  primaryKey: z.array(z.string().min(1)).optional(),
  provenance: z.strictObject({ adapter: z.string(), source: z.string() }).optional(),
});

/** Built from the core enum; its values are 'DataSource', 'DataSet', ..., 'RefreshSchedule', 'TopicV2', 'Space', 'Flow'. */
export const resourceTypeSchema = z.enum(ResourceType);

/** A JSON object, kept shallow so zod does not walk a large definition before the byte check runs. */
export const jsonObjectSchema = z.record(z.string(), z.unknown());

/**
 * Sibling calculated fields as expression text, keyed by field name; the expression tools parse
 * them into ExpressionContext.calculatedFields.
 */
export const calculatedFieldsSchema = z.record(z.string().min(1), z.string().min(1));

/** Spread into the schemas of the tools that reach AWS. */
export const awsOptionsShape = {
  region: z.string().min(1).optional(),
  profile: z.string().min(1).optional(),
};
