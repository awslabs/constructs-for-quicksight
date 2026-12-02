// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ResourceType } from '@cfq/core';
import { definitionOf } from '../../src/assembly/definitionOf';
import sales from '../fixtures/assembly/app%2FSales.cli-input.json';
import orders from '../fixtures/assembly/app%2FOrders.cli-input.json';

describe('definitionOf', () => {
  it('returns Definition for a dashboard', () => {
    expect(definitionOf(ResourceType.DASHBOARD, sales as Record<string, unknown>)).toBe(
      (sales as { Definition: unknown }).Definition,
    );
  });
  it('returns the dataset body without identity, permissions and tags', () => {
    const d = definitionOf(ResourceType.DATA_SET, orders as Record<string, unknown>);
    expect(Object.keys(d).sort()).toEqual(['ImportMode', 'Name', 'PhysicalTableMap']);
  });
  it('returns Schedule for a refresh schedule and Configuration for a theme', () => {
    expect(
      definitionOf(ResourceType.REFRESH_SCHEDULE, {
        AwsAccountId: 'a',
        DataSetId: 'd',
        Schedule: { ScheduleId: 's' },
      }),
    ).toEqual({ ScheduleId: 's' });
    expect(
      definitionOf(ResourceType.THEME, {
        AwsAccountId: 'a',
        ThemeId: 't',
        Configuration: { UIColorPalette: {} },
      }),
    ).toEqual({ UIColorPalette: {} });
  });
  it('returns the Topic member for a topic and for a TopicV2, the body the rule engine reads', () => {
    const body = { Name: 'Sales', DataSets: [] };
    for (const type of [ResourceType.TOPIC, ResourceType.TOPIC_V2]) {
      expect(
        definitionOf(type, {
          AwsAccountId: 'a',
          TopicId: 't',
          CustomInstructions: { CustomInstructionsString: 'x' },
          Topic: body,
        }),
      ).toBe(body);
    }
  });
  it('returns the name and the description of a Space, which has no definition member: the input without the identity members', () => {
    expect(
      definitionOf(ResourceType.SPACE, {
        AwsAccountId: 'a',
        SpaceId: 's',
        Name: 'Hub',
        Description: 'Ask about sales',
      }),
    ).toEqual({ Name: 'Hub', Description: 'Ask about sales' });
  });
  it('returns the flow body without identity and grants, the document as the same object', () => {
    const FlowDefinition = { nodes: [{ id: 'n1', 'my-key': true }] };
    const d = definitionOf(ResourceType.FLOW, {
      AwsAccountId: 'a',
      Name: 'Onboarding',
      Description: 'Walks a new user through setup',
      FlowDefinition,
      Permissions: [{ Principal: 'p', Actions: ['quicksight:DescribeFlow'] }],
    });
    expect(Object.keys(d)).toEqual(['Name', 'Description', 'FlowDefinition']);
    expect(d.FlowDefinition).toBe(FlowDefinition);
  });
  it('keeps an own __proto__ key in the copy for a type with no definition member', () => {
    const input = JSON.parse(
      '{"AwsAccountId":"a","FolderId":"f","Name":"n","__proto__":{"x":1}}',
    ) as Record<string, unknown>;
    const d = definitionOf(ResourceType.FOLDER, input);
    expect(Object.keys(d)).toContain('__proto__');
    expect(Object.getPrototypeOf(d)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(d, '__proto__')!.value).toEqual({ x: 1 });
  });
  it('refuses when the member is missing', () => {
    expect(() =>
      definitionOf(ResourceType.DASHBOARD, { AwsAccountId: 'a', DashboardId: 'd' }),
    ).toThrow(/Dashboard d: input has no Definition/);
  });
  it('names the entry resource id for a refresh schedule without Schedule, not an id read from the missing body', () => {
    expect(() =>
      definitionOf(ResourceType.REFRESH_SCHEDULE, { AwsAccountId: 'a', DataSetId: 'd' }, 'rs-1'),
    ).toThrow('RefreshSchedule rs-1: input has no Schedule');
  });
  it('never prints undefined when neither the caller nor the input carries an id', () => {
    let message = '';
    try {
      definitionOf(ResourceType.REFRESH_SCHEDULE, { AwsAccountId: 'a', DataSetId: 'd' });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/^RefreshSchedule .+: input has no Schedule$/);
    expect(message).not.toContain('undefined');
  });
});
