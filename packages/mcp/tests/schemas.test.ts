// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as z from 'zod/v4';
import { QsType, ResourceType } from '@cfq/core';
import {
  qsTypeSchema,
  columnSchemaSchema,
  tableSchemaSchema,
  parameterSchemaSchema,
  resourceTypeSchema,
  jsonObjectSchema,
  calculatedFieldsSchema,
  awsOptionsShape,
} from '../src/schemas';

describe('shared schemas', () => {
  test('qsTypeSchema accepts every QsType value and nothing else', () => {
    for (const v of Object.values(QsType)) expect(qsTypeSchema.safeParse(v).success).toBe(true);
    expect(qsTypeSchema.safeParse('NUMERIC').success).toBe(false);
  });

  test('resourceTypeSchema accepts every ResourceType value', () => {
    for (const v of Object.values(ResourceType)) {
      expect(resourceTypeSchema.safeParse(v).success).toBe(true);
    }
    expect(resourceTypeSchema.parse('Dashboard')).toBe(ResourceType.DASHBOARD);
  });

  test('columnSchemaSchema is strict: an unknown key is refused, and the legacy key `type` is one', () => {
    expect(columnSchemaSchema.safeParse({ name: 'sales', qsType: 'DECIMAL' }).success).toBe(true);
    expect(
      columnSchemaSchema.safeParse({ name: 'sales', qsType: 'DECIMAL', typo: 1 }).success,
    ).toBe(false);
    // The wire key is qsType; the earlier spelling `type` is refused as an unknown key.
    expect(columnSchemaSchema.safeParse({ name: 'sales', type: 'DECIMAL' }).success).toBe(false);
    expect(columnSchemaSchema.safeParse({ name: '', qsType: 'DECIMAL' }).success).toBe(false);
  });

  test('tableSchemaSchema accepts the wire form', () => {
    const wire = {
      name: 'orders',
      columns: [{ name: 'sales', qsType: 'DECIMAL', nullable: false, description: 'net sales' }],
      primaryKey: ['order_id'],
      provenance: { adapter: 'cfq-sqlalchemy', source: 'orders' },
    };
    expect(tableSchemaSchema.safeParse(wire).success).toBe(true);
  });

  test('parameterSchemaSchema and resourceTypeSchema follow the wire form', () => {
    const param = { name: 'p', qsType: 'STRING', multiValue: true };
    expect(parameterSchemaSchema.safeParse(param).success).toBe(true);
    expect(resourceTypeSchema.safeParse('Dashboard').success).toBe(true);
    expect(resourceTypeSchema.safeParse('Widget').success).toBe(false);
  });

  test('jsonObjectSchema refuses arrays and scalars', () => {
    expect(jsonObjectSchema.safeParse({ Sheets: [] }).success).toBe(true);
    expect(jsonObjectSchema.safeParse([]).success).toBe(false);
    expect(jsonObjectSchema.safeParse('x').success).toBe(false);
  });

  test('calculatedFieldsSchema is a map of non-empty expression texts', () => {
    expect(calculatedFieldsSchema.safeParse({ margin: '{sales} * 0.2' }).success).toBe(true);
    expect(calculatedFieldsSchema.safeParse({ margin: '' }).success).toBe(false);
    expect(calculatedFieldsSchema.safeParse({ margin: 1 }).success).toBe(false);
  });

  test('awsOptionsShape holds region and profile, both optional and non-empty', () => {
    expect(Object.keys(awsOptionsShape).sort()).toEqual(['profile', 'region']);
    const schema = z.strictObject(awsOptionsShape);
    expect(schema.safeParse({}).success).toBe(true);
    expect(schema.safeParse({ region: 'us-east-1', profile: 'dev' }).success).toBe(true);
    expect(schema.safeParse({ region: '' }).success).toBe(false);
  });
});
