// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_SCHEMA_001 } from '../../src/rules/schema/CFQ-SCHEMA-001';
import { ResourceType, ctx, dashboard, sheet, tableVisual } from './fixtures';

describe('CFQ-SCHEMA-001 generated schema validator', () => {
  test('must-flag: 21 sheets exceed the Sheets maximum of 20', () => {
    const sheets = Array.from({ length: 21 }, (_, i) =>
      sheet({ id: `s-${i}`, name: `S${i}`, visuals: [tableVisual({ id: `v-${i}` })] }),
    );
    const findings = CFQ_SCHEMA_001.check(ctx(dashboard({ sheets })));
    expect(findings.some((f) => f.path === '/Sheets' && /20/.test(f.message))).toBe(true);
  });

  test('must-flag: 51 visuals on one sheet exceed the Visuals maximum of 50', () => {
    const visuals = Array.from({ length: 51 }, (_, i) => tableVisual({ id: `v-${i}` }));
    const findings = CFQ_SCHEMA_001.check(ctx(dashboard({ sheets: [sheet({ visuals })] })));
    expect(findings.some((f) => f.path === '/Sheets/0/Visuals' && /50/.test(f.message))).toBe(true);
  });

  test('must-flag: a SheetId with a space breaks ^[\\w\\-]+$', () => {
    const findings = CFQ_SCHEMA_001.check(ctx(dashboard({ sheets: [sheet({ id: 'bad id' })] })));
    expect(findings.some((f) => f.path === '/Sheets/0/SheetId')).toBe(true);
  });

  test('must-not-flag: a one-sheet dashboard within every limit', () => {
    expect(CFQ_SCHEMA_001.check(ctx(dashboard()))).toEqual([]);
  });

  test('a DataSet body goes to validateResourceProperties with the resource type of the context', () => {
    const findings = CFQ_SCHEMA_001.check(
      ctx({ PhysicalTableMap: {}, Name: 'x'.repeat(129) }, { resourceType: ResourceType.DATA_SET }),
    );
    expect(findings.some((f) => f.path === '/Name' && /128/.test(f.message))).toBe(true);
  });

  test('a violation under Credentials is reported without the value (CredentialPair.Password allows 1024 characters)', () => {
    const findings = CFQ_SCHEMA_001.check(
      ctx(
        {
          Name: 'ds',
          Type: 'POSTGRESQL',
          Credentials: { CredentialPair: { Username: 'u', Password: 'p'.repeat(1025) } },
        },
        { resourceType: ResourceType.DATA_SOURCE },
      ),
    );
    const f = findings.find((x) => x.path === '/Credentials/CredentialPair/Password')!;
    expect(f.message).toBe(
      'the value under Credentials violates the schema at this path; it is not quoted',
    );
    expect(JSON.stringify(findings)).not.toContain('ppp');
  });

  test('a 600-character SheetId is reported by length and the message stays short', () => {
    const findings = CFQ_SCHEMA_001.check(
      ctx(dashboard({ sheets: [sheet({ id: 'x'.repeat(600) })] })),
    );
    const f = findings.find((x) => x.path === '/Sheets/0/SheetId')!;
    expect(f.message.length).toBeLessThanOrEqual(260);
    expect(f.message).not.toContain('x'.repeat(201));
  });

  test('a Theme request body is not asked for the identity members the CLI input carries', () => {
    const body = { Name: 'brand', BaseThemeId: 'MIDNIGHT', Configuration: {} };
    expect(CFQ_SCHEMA_001.check(ctx(body, { resourceType: ResourceType.THEME }))).toEqual([]);
  });

  test('a Theme request body without Name still reads the Name finding', () => {
    const body = { BaseThemeId: 'MIDNIGHT', Configuration: {} };
    const findings = CFQ_SCHEMA_001.check(ctx(body, { resourceType: ResourceType.THEME }));
    expect(findings).toEqual([
      expect.objectContaining({ path: '', message: 'missing required member "Name"' }),
    ]);
  });

  test('a Space body is not asked for the SpaceId the CLI input carries', () => {
    const body = { Name: 'hub', Resources: [] };
    expect(CFQ_SCHEMA_001.check(ctx(body, { resourceType: ResourceType.SPACE }))).toEqual([]);
  });

  test('a Space body without Name still reads the Name finding, and only that one', () => {
    const findings = CFQ_SCHEMA_001.check(
      ctx({ Description: 'hub' }, { resourceType: ResourceType.SPACE }),
    );
    expect(findings).toEqual([
      expect.objectContaining({ path: '', message: 'missing required member "Name"' }),
    ]);
  });

  const schedule = (frequency: { [key: string]: unknown }) => ({
    Schedule: { ScheduleId: 'daily', RefreshType: 'FULL_REFRESH', ScheduleFrequency: frequency },
  });

  test('a RefreshSchedule body in the API spelling (Timezone) is accepted', () => {
    const body = schedule({ Interval: 'DAILY', TimeOfTheDay: '06:00', Timezone: 'UTC' });
    expect(
      CFQ_SCHEMA_001.check(ctx(body, { resourceType: ResourceType.REFRESH_SCHEDULE })),
    ).toEqual([]);
  });

  test('a RefreshSchedule time zone over 128 characters is reported at the API spelling', () => {
    const body = schedule({ Interval: 'DAILY', Timezone: 'z'.repeat(129) });
    const findings = CFQ_SCHEMA_001.check(
      ctx(body, { resourceType: ResourceType.REFRESH_SCHEDULE }),
    );
    expect(findings).toEqual([
      expect.objectContaining({ path: '/Schedule/ScheduleFrequency/Timezone' }),
    ]);
    expect(findings[0].message).toMatch(/128/);
  });

  test('a RefreshSchedule body in the CloudFormation spelling (TimeZone) is refused as an unknown member', () => {
    const body = schedule({ Interval: 'DAILY', TimeZone: 'UTC' });
    const findings = CFQ_SCHEMA_001.check(
      ctx(body, { resourceType: ResourceType.REFRESH_SCHEDULE }),
    );
    expect(findings).toEqual([
      expect.objectContaining({
        path: '/Schedule/ScheduleFrequency/TimeZone',
        message: 'unknown member "TimeZone" on ScheduleFrequency',
      }),
    ]);
  });
});
