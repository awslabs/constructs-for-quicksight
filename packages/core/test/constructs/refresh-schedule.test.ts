// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QuickSightApp } from '../../src/constructs/app';
import { DataSet } from '../../src/constructs/data-set';
import { DataSource } from '../../src/constructs/data-source';
import { RefreshSchedule } from '../../src/constructs/refresh-schedule';
import { CliOperation } from '../../src/constructs/resource';
import { Theme } from '../../src/constructs/theme';
import { DayOfWeek } from '../../src/generated';
import { QsType } from '../../src/types';

const table = { name: 'orders', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] };

function fixture() {
  const app = new QuickSightApp({ awsAccountId: '123456789012', region: 'us-east-1' });
  const source = new DataSource(app, 'W', { resourceId: 'W', name: 'W', typeProp: 'ATHENA' });
  const spice = new DataSet(app, 'Orders', {
    resourceId: 'Orders',
    name: 'Orders',
    dataSource: source,
    table,
  });
  const live = new DataSet(app, 'Live', {
    resourceId: 'Live',
    name: 'Live',
    dataSource: source,
    table,
    importMode: 'DIRECT_QUERY',
  });
  return { app, source, spice, live };
}

describe('RefreshSchedule', () => {
  it('spells the time zone Timezone for the API and TimeZone for CloudFormation', () => {
    const { app, spice } = fixture();
    const s = new RefreshSchedule(app, 'Daily', {
      resourceId: 'Daily',
      dataSet: spice,
      refreshType: 'FULL_REFRESH',
      interval: 'DAILY',
      timeOfTheDay: '14:00',
    });
    const create = s.toCliInput(CliOperation.CREATE);
    expect(create).toEqual({
      AwsAccountId: '123456789012',
      DataSetId: 'Orders',
      Schedule: {
        ScheduleId: 'Daily',
        RefreshType: 'FULL_REFRESH',
        ScheduleFrequency: { Interval: 'DAILY', TimeOfTheDay: '14:00', Timezone: 'UTC' },
      },
    });
    expect(s.toCliInput(CliOperation.UPDATE)).toEqual(create);
    expect(s.toDefinition()).toEqual({ Schedule: create.Schedule });
    expect(s.toCloudFormation()).toEqual({
      cfnType: 'AWS::QuickSight::RefreshSchedule',
      properties: {
        AwsAccountId: '123456789012',
        DataSetId: 'Orders',
        Schedule: {
          ScheduleId: 'Daily',
          RefreshType: 'FULL_REFRESH',
          ScheduleFrequency: { Interval: 'DAILY', TimeOfTheDay: '14:00', TimeZone: 'UTC' },
        },
      },
    });
    expect(s.toPermissionsCliInput()).toBeUndefined();
    expect(s.dependencies()).toEqual([spice]);
    // Bound through dataSet:, so the public dataSetId member is undefined; the request's DataSetId is derived from the binding.
    expect(s.dataSetId).toBeUndefined();
    expect(RefreshSchedule.REFRESH_TYPES).toEqual(['FULL_REFRESH', 'INCREMENTAL_REFRESH']);
    expect(RefreshSchedule.INTERVALS).toEqual([
      'MINUTE15',
      'MINUTE30',
      'HOURLY',
      'DAILY',
      'WEEKLY',
      'MONTHLY',
    ]);
  });
  it('carries RefreshOnDay and StartAfterDateTime, and accepts a dataSetId string, exposed as the public dataSetId member', () => {
    const { app } = fixture();
    const s = new RefreshSchedule(app, 'Weekly', {
      resourceId: 'Weekly',
      dataSetId: 'ext',
      refreshType: 'INCREMENTAL_REFRESH',
      interval: 'WEEKLY',
      refreshOnDay: { dayOfWeek: DayOfWeek.MONDAY },
      startAfterDateTime: '2026-11-01T00:00:00',
      timezone: 'America/New_York',
    });
    const sched = s.toDefinition().Schedule as { [key: string]: unknown };
    expect(sched.StartAfterDateTime).toBe('2026-11-01T00:00:00');
    const frequency = sched.ScheduleFrequency as { [key: string]: unknown };
    expect(frequency.RefreshOnDay).toEqual({ DayOfWeek: 'MONDAY' });
    expect(frequency.Timezone).toBe('America/New_York');
    expect(s.dependencies()).toEqual([]);
    // The bare id as given, the member synth's in-app-arn pass reads (and nothing else) to tell a bare schedule from a bound one.
    expect(s.dataSetId).toBe('ext');
    expect(s.toCliInput(CliOperation.CREATE).DataSetId).toBe('ext');
    expect(s.toCloudFormation().properties.DataSetId).toBe('ext');
    // The template spells the zone TimeZone, the only member name that differs between the two renderings.
    const cfnFrequency = (
      s.toCloudFormation().properties.Schedule as { [key: string]: { [key: string]: unknown } }
    ).ScheduleFrequency;
    expect(cfnFrequency.TimeZone).toBe('America/New_York');
    expect(cfnFrequency).not.toHaveProperty('Timezone');
    // A monthly schedule takes the day of the month the page allows, LAST_DAY_OF_MONTH included.
    for (const dayOfMonth of ['1', '15', '28', 'LAST_DAY_OF_MONTH']) {
      const monthly = new RefreshSchedule(app, `Monthly${dayOfMonth}`, {
        resourceId: `Monthly${dayOfMonth}`,
        dataSetId: 'ext',
        refreshType: 'FULL_REFRESH',
        interval: 'MONTHLY',
        refreshOnDay: { dayOfMonth },
      });
      expect(
        (monthly.toDefinition().Schedule.ScheduleFrequency as { [key: string]: unknown })
          .RefreshOnDay,
      ).toEqual({ DayOfMonth: dayOfMonth });
    }
    // A refreshOnDay that carries both spellings of one member is refused at construction, naming the unknown key, and leaves no
    // node in the tree (the PascalCase spelling would otherwise reach the request unchecked).
    expect(
      () =>
        new RefreshSchedule(app, 'Twice', {
          resourceId: 'Twice',
          dataSetId: 'ext',
          refreshType: 'INCREMENTAL_REFRESH',
          interval: 'WEEKLY',
          refreshOnDay: { dayOfWeek: DayOfWeek.MONDAY, DayOfWeek: 'TUESDAY' } as never,
        }),
    ).toThrow('Twice: refreshOnDay has an unknown key "DayOfWeek"; give dayOfWeek or dayOfMonth');
    expect(app.node.tryFindChild('Twice')).toBeUndefined();
  });
  it('refuses a DIRECT_QUERY dataset, a bad refreshType or interval, permissions, tags, a bad bound or shape of any prop, and a dataset of another app, leaves no node, and throws for arn', () => {
    const { app, spice, live } = fixture();
    const other = fixture();
    const theme = new Theme(app, 'Brand', { resourceId: 'Brand', name: 'Brand' });
    const before = app.resources();
    const permission = {
      principal: 'arn:aws:quicksight:us-east-1:123456789012:user/default/a',
      actions: ['quicksight:DescribeDataSet'],
    };
    const days = Object.values(DayOfWeek).join(', ');
    // Each row is the props overrides over a valid base and the text that follows the construct path.
    const rows: Array<[{ [key: string]: unknown }, string]> = [
      [{ dataSet: live }, 'dataset Live is DIRECT_QUERY; there is no ingestion to schedule'],
      [
        { refreshType: 'FULL' },
        'refreshType must be FULL_REFRESH or INCREMENTAL_REFRESH, got "FULL"',
      ],
      [
        { refreshType: undefined },
        'refreshType must be FULL_REFRESH or INCREMENTAL_REFRESH, got "undefined"',
      ],
      [
        { refreshType: null },
        'refreshType must be FULL_REFRESH or INCREMENTAL_REFRESH, got "null"',
      ],
      [
        { interval: 'YEARLY' },
        'interval must be one of MINUTE15, MINUTE30, HOURLY, DAILY, WEEKLY, MONTHLY, got "YEARLY"',
      ],
      [
        { interval: null },
        'interval must be one of MINUTE15, MINUTE30, HOURLY, DAILY, WEEKLY, MONTHLY, got "null"',
      ],
      [{ permissions: [permission] }, 'a refresh schedule has no permissions or tags'],
      [{ tags: { team: 'bi' } }, 'a refresh schedule has no permissions or tags'],
      [{ resourceId: 'i'.repeat(129) }, 'resourceId (the ScheduleId) must be 1 to 128 characters'],
      [{ dataSet: null }, 'dataSet must be a DataSet construct; give dataSet: or dataSetId:'],
      [{ dataSet: theme }, 'dataSet must be a DataSet construct; give dataSet: or dataSetId:'],
      [{ dataSetId: 'ext' }, 'exactly one of dataSet or dataSetId is required'],
      [{ dataSet: undefined }, 'exactly one of dataSet or dataSetId is required'],
      [
        { dataSet: undefined, dataSetId: '' },
        'dataSetId must be a non-empty string; give an id or use dataSet:',
      ],
      [
        { dataSet: undefined, dataSetId: null },
        'dataSetId must be a non-empty string; give an id or use dataSet:',
      ],
      [{ timeOfTheDay: '' }, 'timeOfTheDay must not be empty; give a value or omit it'],
      [{ timeOfTheDay: 't'.repeat(129) }, 'timeOfTheDay must be 1 to 128 characters'],
      [{ timeOfTheDay: null }, 'timeOfTheDay must be a string'],
      [{ timezone: null }, 'timezone must be a string'],
      [{ timezone: '' }, 'timezone must not be empty; give a value or omit it'],
      [{ timezone: 'z'.repeat(129) }, 'timezone must be 1 to 128 characters'],
      [{ startAfterDateTime: '' }, 'startAfterDateTime must not be empty; give a value or omit it'],
      [{ startAfterDateTime: 's'.repeat(129) }, 'startAfterDateTime must be 1 to 128 characters'],
      [{ refreshOnDay: null }, 'refreshOnDay must be an object'],
      [
        { refreshOnDay: { dayOfWeek: 'FUNDAY' } },
        `refreshOnDay.dayOfWeek must be one of ${days}, got "FUNDAY"`,
      ],
      [
        { interval: 'MONTHLY', refreshOnDay: { dayOfMonth: '31' } },
        'refreshOnDay.dayOfMonth must be LAST_DAY_OF_MONTH or a day from 1 to 28, got "31"',
      ],
      [
        { interval: 'MONTHLY', refreshOnDay: { dayOfMonth: 5 } },
        'refreshOnDay.dayOfMonth must be LAST_DAY_OF_MONTH or a day from 1 to 28, got "5"',
      ],
      // The first values past the range and the spellings the pattern does not admit.
      ...['29', '30', '0', '00', '01', '09'].map(
        (dayOfMonth): [{ [key: string]: unknown }, string] => [
          { interval: 'MONTHLY', refreshOnDay: { dayOfMonth } },
          `refreshOnDay.dayOfMonth must be LAST_DAY_OF_MONTH or a day from 1 to 28, got "${dayOfMonth}"`,
        ],
      ),
      [{ interval: 'WEEKLY' }, 'interval WEEKLY requires refreshOnDay'],
      [{ interval: 'MONTHLY' }, 'interval MONTHLY requires refreshOnDay'],
      [{ interval: 'WEEKLY', refreshOnDay: {} }, 'refreshOnDay needs dayOfWeek or dayOfMonth'],
      [{ interval: 'MONTHLY', refreshOnDay: {} }, 'refreshOnDay needs dayOfWeek or dayOfMonth'],
      [
        { interval: 'WEEKLY', refreshOnDay: { dayOfMonth: '15' } },
        'interval WEEKLY requires refreshOnDay.dayOfWeek',
      ],
      [
        { interval: 'WEEKLY', refreshOnDay: { dayOfWeek: DayOfWeek.MONDAY, dayOfMonth: '15' } },
        'refreshOnDay has both dayOfWeek and dayOfMonth; give one of dayOfWeek or dayOfMonth',
      ],
      [
        { interval: 'MONTHLY', refreshOnDay: { dayOfWeek: DayOfWeek.MONDAY, dayOfMonth: '15' } },
        'refreshOnDay has both dayOfWeek and dayOfMonth; give one of dayOfWeek or dayOfMonth',
      ],
      // A known key whose value is undefined counts as absent.
      [
        { interval: 'WEEKLY', refreshOnDay: { dayOfWeek: undefined } },
        'refreshOnDay needs dayOfWeek or dayOfMonth',
      ],
      [
        { interval: 'MONTHLY', refreshOnDay: { dayOfMonth: undefined } },
        'refreshOnDay needs dayOfWeek or dayOfMonth',
      ],
      [
        { interval: 'WEEKLY', refreshOnDay: { dayOfWeek: DayOfWeek.MONDAY, dayofweek: 'x' } },
        'refreshOnDay has an unknown key "dayofweek"; give dayOfWeek or dayOfMonth',
      ],
      [{ interval: 'MINUTE15' }, 'interval MINUTE15 is supported for INCREMENTAL_REFRESH only'],
      [{ interval: 'MINUTE30' }, 'interval MINUTE30 is supported for INCREMENTAL_REFRESH only'],
      [{ dataSet: other.spice }, 'depends on Orders, which belongs to a different QuickSightApp'],
    ];
    rows.forEach(([override, tail], i) => {
      const id = `R${i}`;
      expect(
        () =>
          new RefreshSchedule(app, id, {
            resourceId: id,
            dataSet: spice,
            refreshType: 'FULL_REFRESH',
            interval: 'DAILY',
            ...override,
          } as never),
      ).toThrow(`${id}: ${tail}`);
      // The refusal took its node out of the tree.
      expect(app.node.tryFindChild(id)).toBeUndefined();
    });
    // The text the schedule and dataset names give in a real tree.
    expect(
      () =>
        new RefreshSchedule(app, 'Daily', {
          resourceId: 'Daily',
          dataSet: other.spice,
          refreshType: 'FULL_REFRESH',
          interval: 'DAILY',
        }),
    ).toThrow('Daily: depends on Orders, which belongs to a different QuickSightApp');
    expect(app.resources()).toEqual(before);
    // The ids are free again. The arn is the service's: it throws by name, and the node stays (a read is a failed check).
    const s = new RefreshSchedule(app, 'A', {
      resourceId: 'A',
      dataSet: spice,
      refreshType: 'FULL_REFRESH',
      interval: 'DAILY',
    });
    expect(() => s.arn).toThrow(
      'A: a refresh schedule ARN is assigned by the service and cannot be derived',
    );
    expect(app.node.tryFindChild('A')).toBe(s);
  });
  it('renders the values checked at construction, so a props object changed afterwards changes nothing', () => {
    const { app, spice } = fixture();
    // A props object changed after construction changes nothing: the checked values are the ones rendered.
    const props = {
      resourceId: 'Frozen',
      dataSet: spice,
      refreshType: 'FULL_REFRESH',
      interval: 'DAILY',
      timeOfTheDay: '14:00',
    };
    const frozen = new RefreshSchedule(app, 'Frozen', props);
    const rendered = JSON.stringify(frozen.toCliInput(CliOperation.CREATE));
    const loose = props as { [key: string]: unknown };
    loose.interval = 'YEARLY';
    loose.timeOfTheDay = 't'.repeat(500);
    expect(JSON.stringify(frozen.toCliInput(CliOperation.CREATE))).toBe(rendered);
    // The refresh day is copied member by member: a member changed in place after construction changes nothing either.
    const dayProps = {
      resourceId: 'Weekly',
      dataSet: spice,
      refreshType: 'FULL_REFRESH',
      interval: 'WEEKLY',
      refreshOnDay: { dayOfWeek: DayOfWeek.MONDAY } as { [key: string]: unknown },
    };
    const weekly = new RefreshSchedule(app, 'Weekly', dayProps);
    const weeklyRendered = JSON.stringify(weekly.toCliInput(CliOperation.CREATE));
    dayProps.refreshOnDay.dayOfWeek = 'FUNDAY';
    dayProps.refreshOnDay.extra = 'x';
    expect(JSON.stringify(weekly.toCliInput(CliOperation.CREATE))).toBe(weeklyRendered);
    expect(weeklyRendered).toContain('"RefreshOnDay":{"DayOfWeek":"MONDAY"}');
  });
  it('accepts every bound at its edge and every day of the month (the values past the bounds are rows of the refusals table)', () => {
    const { app, spice } = fixture();
    const make = (id: string, extra: { [key: string]: unknown }) => () =>
      new RefreshSchedule(app, id, {
        resourceId: id,
        dataSet: spice,
        refreshType: 'FULL_REFRESH',
        interval: 'DAILY',
        ...extra,
      } as never);
    // 128 characters is the bound of the schedule id, the time of day, the time zone and the start time.
    const longId = 'i'.repeat(128);
    const edge = make(longId, {
      timeOfTheDay: 't'.repeat(128),
      timezone: 'z'.repeat(128),
      startAfterDateTime: 's'.repeat(128),
    })();
    const frequency = edge.toDefinition().Schedule.ScheduleFrequency as { [key: string]: unknown };
    expect(edge.toDefinition().Schedule.ScheduleId).toBe(longId);
    expect(frequency.TimeOfTheDay).toHaveLength(128);
    expect(frequency.Timezone).toHaveLength(128);
    expect(edge.toDefinition().Schedule.StartAfterDateTime).toHaveLength(128);
    // One character is the lower edge of the same four bounds (the first value below it, the empty string, is a row of the refusals table).
    const one = make('i', { timeOfTheDay: 't', timezone: 'z', startAfterDateTime: 's' })();
    const oneFrequency = one.toDefinition().Schedule.ScheduleFrequency as {
      [key: string]: unknown;
    };
    expect(one.toDefinition().Schedule.ScheduleId).toBe('i');
    expect(oneFrequency.TimeOfTheDay).toBe('t');
    expect(oneFrequency.Timezone).toBe('z');
    expect(one.toDefinition().Schedule.StartAfterDateTime).toBe('s');
    // The day of the month runs from 1 to 28 or LAST_DAY_OF_MONTH: every day of that range is accepted; the refusals are table rows.
    for (let day = 1; day <= 28; day += 1) {
      const dayOfMonth = String(day);
      expect(
        make(`Day${dayOfMonth}`, { interval: 'MONTHLY', refreshOnDay: { dayOfMonth } }),
      ).not.toThrow();
    }
  });
  it('admits either member under MONTHLY, since the API page and the CloudFormation page differ and the service decides, and counts an undefined member as absent', () => {
    const { app, spice } = fixture();
    const make = (id: string, interval: string, refreshOnDay: { [key: string]: unknown }) =>
      new RefreshSchedule(app, id, {
        resourceId: id,
        dataSet: spice,
        refreshType: 'FULL_REFRESH',
        interval,
        refreshOnDay,
      } as never);
    const day = (s: RefreshSchedule) =>
      (s.toDefinition().Schedule.ScheduleFrequency as { [key: string]: unknown }).RefreshOnDay;
    expect(day(make('ByWeekday', 'MONTHLY', { dayOfWeek: DayOfWeek.MONDAY }))).toEqual({
      DayOfWeek: 'MONDAY',
    });
    expect(day(make('ByDate', 'MONTHLY', { dayOfMonth: '15' }))).toEqual({ DayOfMonth: '15' });
    // WEEKLY still needs the day of the week, and an undefined sibling is not a second member.
    expect(
      day(make('Weekly', 'WEEKLY', { dayOfWeek: DayOfWeek.MONDAY, dayOfMonth: undefined })),
    ).toEqual({ DayOfWeek: 'MONDAY' });
    expect(() => make('NoWeekday', 'WEEKLY', { dayOfMonth: '15' })).toThrow(
      'NoWeekday: interval WEEKLY requires refreshOnDay.dayOfWeek',
    );
    expect(app.node.tryFindChild('NoWeekday')).toBeUndefined();
  });
});
