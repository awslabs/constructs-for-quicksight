// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { duplicateResourceIdText } from '../../src/assembly';
import type { ResourceIdentity } from '../../src/assembly/resource-ids';
import { ResourceType } from '../../src/constructs/resource';

/** A resource as the rule reads it; `properties` is what its `toCloudFormation()` returns, read for a refresh schedule only. */
function resource(
  resourceType: string,
  resourceId: string,
  path: string,
  properties: { [key: string]: unknown } = {},
): ResourceIdentity {
  return { resourceType, resourceId, node: { path }, toCloudFormation: () => ({ properties }) };
}

/** A refresh schedule as core renders it: `DataSetId` is the data set it refreshes, `Schedule.ScheduleId` its own id. */
const schedule = (path: string, scheduleId: string, dataSetId: string): ResourceIdentity =>
  resource(ResourceType.REFRESH_SCHEDULE, scheduleId, path, {
    DataSetId: dataSetId,
    Schedule: { ScheduleId: scheduleId },
  });

describe('duplicateResourceIdText', () => {
  it('keys on the values of ResourceType, which the rule holds as literals: a renamed member fails here and not in a refusal that never fires', () => {
    expect({
      topic: ResourceType.TOPIC,
      topicV2: ResourceType.TOPIC_V2,
      refreshSchedule: ResourceType.REFRESH_SCHEDULE,
    }).toEqual({ topic: 'Topic', topicV2: 'TopicV2', refreshSchedule: 'RefreshSchedule' });
  });

  it('finds nothing in no resources, in distinct ids, or in one id on types that have an arn kind of their own', () => {
    expect(duplicateResourceIdText([])).toBeUndefined();
    expect(
      duplicateResourceIdText([
        resource(ResourceType.FOLDER, 'a', 'A'),
        resource(ResourceType.FOLDER, 'b', 'B'),
      ]),
    ).toBeUndefined();
    expect(
      duplicateResourceIdText([
        resource(ResourceType.DATA_SET, 'x', 'DataSet'),
        resource(ResourceType.FOLDER, 'x', 'Folder'),
        resource(ResourceType.DASHBOARD, 'x', 'Dashboard'),
        resource(ResourceType.TOPIC, 'x', 'Topic'),
        schedule('Schedule', 'x', 'sales'),
      ]),
    ).toBeUndefined();
  });

  it('names two resources of one type with one id, the earlier path first', () => {
    expect(
      duplicateResourceIdText([
        resource(ResourceType.FOLDER, 'same', 'A'),
        resource(ResourceType.FOLDER, 'same', 'B'),
      ]),
    ).toBe('resourceId "same" is used by two Folder resources: A, B');
  });

  it('names a Topic and a TopicV2 with one id as two kinds of one arn, whichever comes first, and two TopicV2 as two of one type', () => {
    const topic = resource(ResourceType.TOPIC, 'Sales', 'A');
    const topicV2 = resource(ResourceType.TOPIC_V2, 'Sales', 'B');
    expect(duplicateResourceIdText([topic, topicV2])).toBe(
      'resourceId "Sales" is used by a Topic and a TopicV2, which write one arn: A, B',
    );
    expect(
      duplicateResourceIdText([
        resource(ResourceType.TOPIC_V2, 'Sales', 'A'),
        resource(ResourceType.TOPIC, 'Sales', 'B'),
      ]),
    ).toBe('resourceId "Sales" is used by a TopicV2 and a Topic, which write one arn: A, B');
    expect(
      duplicateResourceIdText([
        resource(ResourceType.TOPIC_V2, 'Sales', 'A'),
        resource(ResourceType.TOPIC_V2, 'Sales', 'B'),
      ]),
    ).toBe('resourceId "Sales" is used by two TopicV2 resources: A, B');
    // The control: two ids are two topics, whichever kinds they are.
    expect(
      duplicateResourceIdText([topic, resource(ResourceType.TOPIC_V2, 'SalesV2', 'B')]),
    ).toBeUndefined();
  });

  describe('a refresh schedule is scoped to its data set', () => {
    it('accepts one ScheduleId on two data sets, in either order (the control: two data sets, one ScheduleId)', () => {
      const orders = schedule('Orders/Daily', 'daily', 'orders');
      const sales = schedule('Sales/Daily', 'daily', 'sales');
      expect(duplicateResourceIdText([orders, sales])).toBeUndefined();
      expect(duplicateResourceIdText([sales, orders])).toBeUndefined();
    });

    it('refuses one ScheduleId on one data set and names the data set, the earlier path first', () => {
      expect(
        duplicateResourceIdText([
          schedule('A', 'daily', 'sales'),
          schedule('Other', 'weekly', 'sales'),
          schedule('B', 'daily', 'sales'),
        ]),
      ).toBe(
        'resourceId "daily" is used by two RefreshSchedule resources on data set "sales": A, B',
      );
    });

    it('accepts two ScheduleIds on one data set', () => {
      expect(
        duplicateResourceIdText([
          schedule('A', 'daily', 'sales'),
          schedule('B', 'weekly', 'sales'),
        ]),
      ).toBeUndefined();
    });

    it('keeps a data set id and a schedule id apart whatever characters they hold: ("a:b", "c") and ("a", "b:c") are two schedules', () => {
      // A key written as `${dataSetId}:${scheduleId}` reads both pairs as "a:b:c" and would refuse a valid app.
      expect(
        duplicateResourceIdText([schedule('A', 'c', 'a:b'), schedule('B', 'b:c', 'a')]),
      ).toBeUndefined();
      expect(duplicateResourceIdText([schedule('A', 'c', 'a:b'), schedule('B', 'c', 'a:b')])).toBe(
        'resourceId "c" is used by two RefreshSchedule resources on data set "a:b": A, B',
      );
    });

    it('reads a schedule by what it renders, so a schedule bound through dataSet: and one that names the same id bare are one data set', () => {
      // Core renders the bound data set's resourceId and the bare id in the same member; the rule sees only the rendering.
      const bound = resource(ResourceType.REFRESH_SCHEDULE, 'daily', 'Bound', {
        DataSetId: 'sales',
      });
      const bare = resource(ResourceType.REFRESH_SCHEDULE, 'daily', 'Bare', { DataSetId: 'sales' });
      expect(duplicateResourceIdText([bound, bare])).toBe(
        'resourceId "daily" is used by two RefreshSchedule resources on data set "sales": Bound, Bare',
      );
    });

    it('leaves a schedule whose rendering names no data set unscoped, so two of them with one id are refused without a data set in the text', () => {
      const unrendered = (path: string): ResourceIdentity =>
        resource(ResourceType.REFRESH_SCHEDULE, 'daily', path, { DataSetId: 7 });
      expect(duplicateResourceIdText([unrendered('A'), unrendered('B')])).toBe(
        'resourceId "daily" is used by two RefreshSchedule resources: A, B',
      );
      // Unscoped is no scope: it is not the data set "undefined" either.
      expect(
        duplicateResourceIdText([unrendered('A'), schedule('B', 'daily', 'undefined')]),
      ).toBeUndefined();
    });
  });

  it('names the first pair in the order given, however many resources share the id', () => {
    expect(
      duplicateResourceIdText([
        resource(ResourceType.THEME, 'look', 'First'),
        resource(ResourceType.THEME, 'look', 'Second'),
        resource(ResourceType.THEME, 'look', 'Third'),
      ]),
    ).toBe('resourceId "look" is used by two Theme resources: First, Second');
  });

  it('renders a refresh schedule and no other resource: the rest are judged by type and id alone', () => {
    const unreadable = (type: string, id: string, path: string): ResourceIdentity => ({
      resourceType: type,
      resourceId: id,
      node: { path },
      toCloudFormation: () => {
        throw new Error(`${path} was rendered`);
      },
    });
    expect(
      duplicateResourceIdText([
        unreadable(ResourceType.FOLDER, 'a', 'A'),
        unreadable(ResourceType.TOPIC, 'b', 'B'),
        unreadable(ResourceType.TOPIC_V2, 'c', 'C'),
      ]),
    ).toBeUndefined();
    // The control: the same objects as a schedule are rendered, so the throw is reachable.
    expect(() =>
      duplicateResourceIdText([unreadable(ResourceType.REFRESH_SCHEDULE, 'a', 'A')]),
    ).toThrow('A was rendered');
  });
});
