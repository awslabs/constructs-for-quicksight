// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QuickSightApp } from '../../src/constructs/app';
import { Permissions, QuickSightActions } from '../../src/constructs/permissions';
import { CliOperation } from '../../src/constructs/resource';
import { Theme } from '../../src/constructs/theme';

const app = () => new QuickSightApp({ awsAccountId: '123456789012', region: 'us-east-1' });

describe('Theme', () => {
  it('defaults to MIDNIGHT with an empty configuration', () => {
    const t = new Theme(app(), 'Brand', { resourceId: 'Brand', name: 'Brand' });
    expect(t.toDefinition()).toEqual({ Name: 'Brand', BaseThemeId: 'MIDNIGHT', Configuration: {} });
    expect(t.arn).toBe('arn:aws:quicksight:us-east-1:123456789012:theme/Brand');
  });
  it('renders palette members with the generated names and both operations', () => {
    const group = 'arn:aws:quicksight:us-east-1:123456789012:group/default/analysts';
    const t = new Theme(app(), 'Dark', {
      resourceId: 'Dark',
      name: 'Dark',
      baseThemeId: 'CLASSIC',
      versionDescription: 'v2',
      tags: { team: 'bi' },
      permissions: [Permissions.principal(group, QuickSightActions.THEME_READER)],
      configuration: {
        uiColorPalette: { primaryBackground: '#000000', accent: '#FF9900' },
        dataColorPalette: { colors: ['#111111', '#222222'] },
      },
    });
    const create = t.toCliInput(CliOperation.CREATE);
    expect(create).toMatchSnapshot();
    expect((create.Configuration as { [key: string]: unknown }).UIColorPalette).toEqual({
      PrimaryBackground: '#000000',
      Accent: '#FF9900',
    });
    // The update carries the same members without the create-only Permissions and Tags.
    const update = t.toCliInput(CliOperation.UPDATE);
    expect(Object.keys(update).sort()).toEqual([
      'AwsAccountId',
      'BaseThemeId',
      'Configuration',
      'Name',
      'ThemeId',
      'VersionDescription',
    ]);
    expect(t.toPermissionsCliInput()).toEqual({
      AwsAccountId: '123456789012',
      ThemeId: 'Dark',
      GrantPermissions: [{ Principal: group, Actions: QuickSightActions.THEME_READER }],
    });
    const cfn = t.toCloudFormation();
    expect(cfn.cfnType).toBe('AWS::QuickSight::Theme');
    expect(cfn.properties.VersionDescription).toBe('v2');
  });
  it('refuses an empty name, a name over 2048 characters, an empty baseThemeId and an empty versionDescription, and leaves no node', () => {
    const a = app();
    expect(() => new Theme(a, 'N', { resourceId: 'N', name: '' })).toThrow(
      'N: name must be 1 to 2048 characters',
    );
    expect(() => new Theme(a, 'L', { resourceId: 'L', name: 'n'.repeat(2049) })).toThrow(
      'L: name must be 1 to 2048 characters',
    );
    expect(() => new Theme(a, 'E', { resourceId: 'E', name: 'E', baseThemeId: '' })).toThrow(
      'E: baseThemeId must not be empty',
    );
    // A named empty string is not absent, and the API bounds the description to 1 to 512 characters, so it is refused by name.
    expect(() => new Theme(a, 'V', { resourceId: 'V', name: 'V', versionDescription: '' })).toThrow(
      'V: versionDescription must not be empty; give a description or omit it',
    );
    // A caller that omits the name gets the same text, not a TypeError.
    expect(() => new Theme(a, 'M', { resourceId: 'M' } as never)).toThrow(
      'M: name must be 1 to 2048 characters',
    );
    // Each refusal took its node out of the tree, and an id can be used again.
    expect(a.resources()).toEqual([]);
    expect(new Theme(a, 'N', { resourceId: 'N', name: 'N' }).name).toBe('N');
  });
  it('refuses a null baseThemeId or versionDescription by name, where a length read on null threw a TypeError past the undo, and checks the bounds and the pattern the API states', () => {
    const a = app();
    // null is not absent: only undefined is.
    expect(
      () => new Theme(a, 'B', { resourceId: 'B', name: 'B', baseThemeId: null } as never),
    ).toThrow('B: baseThemeId must be a string');
    expect(
      () => new Theme(a, 'D', { resourceId: 'D', name: 'D', versionDescription: null } as never),
    ).toThrow('D: versionDescription must be a string');
    expect(
      () => new Theme(a, 'D2', { resourceId: 'D2', name: 'D2', versionDescription: 7 } as never),
    ).toThrow('D2: versionDescription must be a string');
    // CreateTheme: VersionDescription is 1 to 512 characters; BaseThemeId is 1 to 512 characters of [\w\-]
    // (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateTheme.html).
    expect(
      () => new Theme(a, 'L', { resourceId: 'L', name: 'L', versionDescription: 'd'.repeat(513) }),
    ).toThrow('L: versionDescription must be 1 to 512 characters');
    expect(
      () => new Theme(a, 'S', { resourceId: 'S', name: 'S', baseThemeId: 'my theme' }),
    ).toThrow(
      'S: baseThemeId must be 1 to 512 characters of letters, digits, underscores and dashes',
    );
    expect(
      () => new Theme(a, 'S2', { resourceId: 'S2', name: 'S2', baseThemeId: 'a'.repeat(513) }),
    ).toThrow(
      'S2: baseThemeId must be 1 to 512 characters of letters, digits, underscores and dashes',
    );
    expect(a.resources()).toEqual([]);
    // The bounds themselves pass, and so does a custom theme's id with dashes and underscores.
    const edge = new Theme(a, 'Edge', {
      resourceId: 'Edge',
      name: 'Edge',
      baseThemeId: `${'a'.repeat(510)}_-`,
      versionDescription: 'd'.repeat(512),
    });
    expect(edge.baseThemeId).toHaveLength(512);
    expect(edge.toCliInput(CliOperation.CREATE).VersionDescription).toHaveLength(512);
  });
  it('writes no VersionDescription when none is given, and accepts a 2048-character name', () => {
    const t = new Theme(app(), 'Plain', { resourceId: 'Plain', name: 'n'.repeat(2048) });
    expect(t.name).toHaveLength(2048);
    expect(t.toCliInput(CliOperation.CREATE)).not.toHaveProperty('VersionDescription');
    expect(t.toCliInput(CliOperation.UPDATE)).not.toHaveProperty('VersionDescription');
    expect(t.toCloudFormation().properties).not.toHaveProperty('VersionDescription');
  });
  it('keeps its grants as deep copies in a frozen array, freezes its tags, and renders from private copies', () => {
    type Grant = { principal: string; actions: string[] };
    const group = 'arn:aws:quicksight:us-east-1:123456789012:group/default/analysts';
    const reader = Permissions.principal(group, QuickSightActions.THEME_READER);
    const t = new Theme(app(), 'Frozen', {
      resourceId: 'Frozen',
      name: 'Frozen',
      permissions: [reader],
      tags: { team: 'bi' },
    });
    const rendered = () =>
      JSON.stringify([
        t.toCliInput(CliOperation.CREATE),
        t.toPermissionsCliInput(),
        t.toCloudFormation(),
      ]);
    const before = rendered();
    (reader as Grant).actions.push('quicksight:DeleteTheme');
    expect(rendered()).toBe(before);
    expect(() => t.permissions.push(reader)).toThrow(TypeError);
    expect(() => {
      t.tags.extra = 'x';
    }).toThrow(TypeError);
    // The grants are plain objects (a struct value returned to a jsii consumer takes an object id, and a frozen one cannot), so an
    // edit of one is allowed and reaches no rendering.
    expect(Object.isFrozen(t.permissions)).toBe(true);
    expect(Object.isFrozen(t.permissions[0])).toBe(false);
    expect(Object.isFrozen((t.permissions[0] as Grant).actions)).toBe(false);
    (t.permissions[0] as Grant).actions.push('quicksight:DeleteTheme');
    (t.permissions[0] as Grant).principal = 'arn:aws:iam::123456789012:user/stranger';
    expect(rendered()).toBe(before);
    expect(before).not.toContain('Delete');
    expect(before).not.toContain('stranger');
  });
  it('snapshots its props at construction: a change to the props or configuration afterwards changes nothing', () => {
    const props = {
      resourceId: 'Snap',
      name: 'Snap',
      versionDescription: 'first',
      configuration: { uiColorPalette: { accent: '#FF9900' } },
    };
    const t = new Theme(app(), 'Snap', props);
    const before = JSON.stringify([t.toDefinition(), t.toCliInput(CliOperation.UPDATE)]);
    props.configuration.uiColorPalette.accent = '#000000';
    (props.configuration as { [key: string]: unknown }).dataColorPalette = { colors: ['#111111'] };
    props.versionDescription = 'second';
    expect(JSON.stringify([t.toDefinition(), t.toCliInput(CliOperation.UPDATE)])).toBe(before);
    expect(before).toContain('#FF9900');
    expect(before).toContain('first');
  });
  it('counts the name in code points', () => {
    const a = app();
    expect(
      new Theme(a, 'Emoji', { resourceId: 'Emoji', name: '\u{1F600}'.repeat(2048) }).name,
    ).toHaveLength(4096);
    expect(
      () => new Theme(a, 'Over', { resourceId: 'Over', name: '\u{1F600}'.repeat(2049) }),
    ).toThrow('Over: name must be 1 to 2048 characters');
  });
});
