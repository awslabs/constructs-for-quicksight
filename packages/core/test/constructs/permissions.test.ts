// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { Permissions, QuickSightActions } from '../../src/constructs/permissions';

const id = { partition: 'aws', region: 'us-east-1', awsAccountId: '123456789012' };

describe('Permissions', () => {
  it('builds user, group and namespace principals', () => {
    expect(
      Permissions.user(id, 'default', 'alice', QuickSightActions.DASHBOARD_READER).principal,
    ).toBe('arn:aws:quicksight:us-east-1:123456789012:user/default/alice');
    expect(
      Permissions.group(id, 'default', 'analysts', QuickSightActions.DASHBOARD_OWNER).principal,
    ).toBe('arn:aws:quicksight:us-east-1:123456789012:group/default/analysts');
    expect(
      Permissions.namespacePrincipal(id, 'default', QuickSightActions.DASHBOARD_READER).principal,
    ).toBe('arn:aws:quicksight:us-east-1:123456789012:namespace/default');
  });
  it('keeps the action list it was given, in order', () => {
    const p = Permissions.principal(
      'arn:aws:quicksight:us-east-1:123456789012:group/default/g',
      QuickSightActions.DATA_SET_OWNER,
    );
    expect(p.actions).toEqual([
      'quicksight:DescribeDataSet',
      'quicksight:DescribeDataSetPermissions',
      'quicksight:PassDataSet',
      'quicksight:DescribeIngestion',
      'quicksight:ListIngestions',
      'quicksight:UpdateDataSet',
      'quicksight:DeleteDataSet',
      'quicksight:CreateIngestion',
      'quicksight:CancelIngestion',
      'quicksight:UpdateDataSetPermissions',
    ]);
  });
  it('refuses an empty action list and a non-quicksight action', () => {
    expect(() =>
      Permissions.principal('arn:aws:quicksight:us-east-1:123456789012:user/default/a', []),
    ).toThrow('Permissions: actions must not be empty');
    expect(() =>
      Permissions.principal('arn:aws:quicksight:us-east-1:123456789012:user/default/a', [
        's3:GetObject',
      ]),
    ).toThrow('Permissions: action "s3:GetObject" is not a quicksight: action');
  });
  it('merge flattens its sets and refuses two entries for one principal', () => {
    const a = Permissions.namespacePrincipal(id, 'default', QuickSightActions.DASHBOARD_READER);
    const b = Permissions.user(id, 'default', 'alice', QuickSightActions.DASHBOARD_READER);
    expect(() => Permissions.merge([a, a])).toThrow(
      'Permissions: principal "arn:aws:quicksight:us-east-1:123456789012:namespace/default" appears twice; merge the action sets',
    );
    expect(() => Permissions.merge([a], [b, a])).toThrow('appears twice');
    expect(Permissions.merge([a])).toEqual([a]);
    expect(Permissions.merge([a], [b])).toEqual([a, b]);
    expect(Permissions.merge()).toEqual([]);
    // The merged list holds copies: a grant object or action list changed afterwards moves nothing in it.
    const grant = { principal: a.principal, actions: [...a.actions] };
    const merged = Permissions.merge([grant]);
    expect(merged[0]).not.toBe(grant);
    expect(merged[0].actions).not.toBe(grant.actions);
    grant.actions.push('quicksight:Extra');
    grant.principal = 'changed';
    expect(merged).toEqual([a]);
  });
  it('carries tokens into principals for an app with no account or region', () => {
    expect(
      Permissions.namespacePrincipal(
        { partition: 'aws' },
        'default',
        QuickSightActions.DASHBOARD_READER,
      ).principal,
    ).toBe('arn:aws:quicksight:{{region}}:{{account}}:namespace/default');
  });
  it('every action set is frozen and non-empty', () => {
    const sets: Record<string, readonly string[]> = {
      DASHBOARD_OWNER: QuickSightActions.DASHBOARD_OWNER,
      DASHBOARD_READER: QuickSightActions.DASHBOARD_READER,
      DATA_SET_OWNER: QuickSightActions.DATA_SET_OWNER,
      DATA_SET_READER: QuickSightActions.DATA_SET_READER,
      DATA_SOURCE_OWNER: QuickSightActions.DATA_SOURCE_OWNER,
      DATA_SOURCE_READER: QuickSightActions.DATA_SOURCE_READER,
      THEME_OWNER: QuickSightActions.THEME_OWNER,
      THEME_READER: QuickSightActions.THEME_READER,
      TOPIC_OWNER: QuickSightActions.TOPIC_OWNER,
      TOPIC_READER: QuickSightActions.TOPIC_READER,
      ANALYSIS_OWNER: QuickSightActions.ANALYSIS_OWNER,
      ANALYSIS_READER: QuickSightActions.ANALYSIS_READER,
      FOLDER_OWNER: QuickSightActions.FOLDER_OWNER,
      FOLDER_VIEWER: QuickSightActions.FOLDER_VIEWER,
    };
    expect(Object.keys(sets)).toHaveLength(14);
    for (const [name, set] of Object.entries(sets)) {
      expect([name, set.length > 0]).toEqual([name, true]);
      expect([name, Object.isFrozen(set)]).toEqual([name, true]);
      expect(set.every((a) => a.startsWith('quicksight:'))).toBe(true);
    }
    // The class holds exactly these arrays: a fifteenth constant, or a renamed one, fails here.
    const own = QuickSightActions as unknown as Record<string, unknown>;
    const arrays = Object.getOwnPropertyNames(QuickSightActions).filter((n) =>
      Array.isArray(own[n]),
    );
    expect([...arrays].sort()).toEqual(Object.keys(sets).sort());
  });
  it.each([
    ['arn', () => Permissions.principal('', ['quicksight:DescribeFolder'])],
    [
      'namespaceName (user)',
      () => Permissions.user(id, '', 'alice', QuickSightActions.DASHBOARD_READER),
    ],
    [
      'namespaceName (group)',
      () => Permissions.group(id, '', 'analysts', QuickSightActions.DASHBOARD_READER),
    ],
    [
      'namespaceName (namespacePrincipal)',
      () => Permissions.namespacePrincipal(id, '', QuickSightActions.DASHBOARD_READER),
    ],
    ['userName', () => Permissions.user(id, 'default', '', QuickSightActions.DASHBOARD_READER)],
    ['groupName', () => Permissions.group(id, 'default', '', QuickSightActions.DASHBOARD_READER)],
  ])('refuses an empty %s: a user//alice ARN would fail only at deploy time', (label, build) => {
    expect(build).toThrow(`Permissions: ${label.split(' ')[0]} must not be empty`);
  });
});

// A name is judged by the QuickSight API's own pattern for the field, so a name the service would refuse fails here and not at
// deploy time. Sources (public API reference, read 2026-10-24): CreateNamespace `Namespace`, RegisterUser `Namespace` and
// CreateGroup `Namespace` are `^[a-zA-Z0-9._-]*$` with a maximum length of 64 (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateNamespace.html,
// API_RegisterUser.html, API_CreateGroup.html); RegisterUser `UserName` and CreateGroup `GroupName` are the code points
// U+0020 to U+00FF, one or more (`[\x20-\xFF]+`), which admits a space, a slash and a Latin-1 letter.
// The library adds rules of its own: a namespace is not empty, a user or group name holds a character other than whitespace (a
// no-break space counts as whitespace), and a name that is a whole unresolved CDK token (`${Token[TOKEN.123]}`) is not
// pattern-checked, because its literal value does not exist yet; the service checks the resolved value.
describe('Permissions: principal names against the API patterns', () => {
  const READER = QuickSightActions.DASHBOARD_READER;
  const builders = {
    user: (namespace: string) => Permissions.user(id, namespace, 'alice', READER),
    group: (namespace: string) => Permissions.group(id, namespace, 'analysts', READER),
    namespacePrincipal: (namespace: string) =>
      Permissions.namespacePrincipal(id, namespace, READER),
  };
  const accented = String.fromCharCode(0xe9);
  const beyondLatin1 = String.fromCharCode(0x100);

  it.each([
    ['a slash', 'default/x'],
    ['a space', 'my ns'],
    ['only spaces', '   '],
    ['a character outside the pattern', `caf${accented}`],
    ['a trailing newline', 'default\n'],
    ['65 characters', 'a'.repeat(65)],
  ])('refuses a namespaceName with %s, whichever builder takes it', (_label, namespaceName) => {
    for (const build of Object.values(builders)) {
      expect(() => build(namespaceName)).toThrow(
        `Permissions: namespaceName ${JSON.stringify(namespaceName)} must match `,
      );
    }
  });

  it('admits a namespaceName made of every pattern character, and one of 64 characters', () => {
    expect(builders.namespacePrincipal('Ab0._-').principal).toBe(
      'arn:aws:quicksight:us-east-1:123456789012:namespace/Ab0._-',
    );
    expect(builders.namespacePrincipal('a'.repeat(64)).principal).toContain(`/${'a'.repeat(64)}`);
  });

  const noBreakSpace = String.fromCharCode(0xa0);
  const nextLine = String.fromCharCode(0x85);
  const token = '${Token[TOKEN.123]}';

  it('admits a whole unresolved CDK token as a namespaceName, whichever builder takes it', () => {
    expect(builders.user(token).principal).toBe(
      `arn:aws:quicksight:us-east-1:123456789012:user/${token}/alice`,
    );
    expect(builders.group(token).principal).toBe(
      `arn:aws:quicksight:us-east-1:123456789012:group/${token}/analysts`,
    );
    expect(builders.namespacePrincipal(token).principal).toBe(
      `arn:aws:quicksight:us-east-1:123456789012:namespace/${token}`,
    );
  });

  it('admits a whole unresolved CDK token as a userName and a groupName (pins kept behavior: the user pattern admits it)', () => {
    expect(Permissions.user(id, 'default', token, READER).principal).toBe(
      `arn:aws:quicksight:us-east-1:123456789012:user/default/${token}`,
    );
    expect(Permissions.group(id, 'default', token, READER).principal).toBe(
      `arn:aws:quicksight:us-east-1:123456789012:group/default/${token}`,
    );
  });

  it.each([
    ['dollar and braces that are no token', '${notAToken}'],
    ['a token with literal text before it', `prod-${token}`],
    ['a token with literal text after it', `${token}-prod`],
    ['an empty token', '${Token[]}'],
  ])('still pattern-checks a namespaceName that is %s', (_label, namespaceName) => {
    for (const build of Object.values(builders)) {
      expect(() => build(namespaceName)).toThrow(
        `Permissions: namespaceName ${JSON.stringify(namespaceName)} must match `,
      );
    }
  });

  it.each([
    ['only spaces', '   '],
    ['only no-break spaces', noBreakSpace.repeat(3)],
    ['no-break spaces and spaces', ` ${noBreakSpace} `],
    // U+0085 is White_Space but outside JS `\s`, and inside the API pattern's range: a name of it alone names nobody.
    ['only a next-line character (U+0085)', nextLine],
    ['next-line characters and spaces', ` ${nextLine} ${nextLine}`],
    ['a tab', 'al\tice'],
    ['a newline', 'alice\n'],
    ['a character beyond the pattern range', `ali${beyondLatin1}ce`],
  ])('refuses a userName and a groupName with %s', (_label, name) => {
    expect(() => Permissions.user(id, 'default', name, READER)).toThrow(
      `Permissions: userName ${JSON.stringify(name)} must match `,
    );
    expect(() => Permissions.group(id, 'default', name, READER)).toThrow(
      `Permissions: groupName ${JSON.stringify(name)} must match `,
    );
  });

  it('admits a userName and a groupName with a space inside, a role/session form and a Latin-1 letter', () => {
    for (const name of ['alice smith', 'AdminRole/alice', `jos${accented}`]) {
      expect(Permissions.user(id, 'default', name, READER).principal).toBe(
        `arn:aws:quicksight:us-east-1:123456789012:user/default/${name}`,
      );
      expect(Permissions.group(id, 'default', name, READER).principal).toBe(
        `arn:aws:quicksight:us-east-1:123456789012:group/default/${name}`,
      );
    }
  });

  it.each([
    ['no action name', 'quicksight:'],
    ['a hyphen', 'quicksight:Describe-Dashboard'],
    ['a space', 'quicksight:Describe Dashboard'],
    ['a wildcard', 'quicksight:*'],
    ['a leading space', ' quicksight:DescribeDashboard'],
  ])('refuses an action with %s', (_label, action) => {
    expect(() =>
      Permissions.principal('arn:aws:quicksight:us-east-1:123456789012:user/default/a', [action]),
    ).toThrow(`Permissions: action ${JSON.stringify(action)} `);
  });

  // The action rule is this library's: the API reference gives ResourcePermission `Actions` a length bound and no pattern
  // (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_ResourcePermission.html), so letters and digits after
  // `quicksight:` is a stated library choice that admits a future action name with a digit.
  it('admits an action name with a digit, which the library rule allows and a letters-only rule would have refused', () => {
    expect(
      Permissions.principal('arn:aws:quicksight:us-east-1:123456789012:user/default/a', [
        'quicksight:Describe2',
      ]).actions,
    ).toEqual(['quicksight:Describe2']);
  });

  it('admits every action of the seven owner sets, which hold every action the readers do', () => {
    for (const set of [
      QuickSightActions.DASHBOARD_OWNER,
      QuickSightActions.DATA_SET_OWNER,
      QuickSightActions.DATA_SOURCE_OWNER,
      QuickSightActions.THEME_OWNER,
      QuickSightActions.TOPIC_OWNER,
      QuickSightActions.ANALYSIS_OWNER,
      QuickSightActions.FOLDER_OWNER,
    ]) {
      expect(
        Permissions.principal('arn:aws:quicksight:us-east-1:123456789012:user/default/a', set)
          .actions,
      ).toEqual(set);
    }
  });
  it('refuses two principals that may name the same principal, one through a placeholder', () => {
    const actions = ['quicksight:DescribeTheme'];
    const literal = 'arn:aws:quicksight:us-east-1:123456789012:user/default/x';
    for (const placeholder of [
      'arn:aws:quicksight:us-east-1:${account}:user/default/x',
      'arn:aws:quicksight:us-east-1:{{account}}:user/default/x',
      'arn:aws:quicksight:{{region}}:123456789012:user/default/x',
    ]) {
      expect(() =>
        Permissions.merge([
          Permissions.principal(placeholder, actions),
          Permissions.principal(literal, actions),
        ]),
      ).toThrow(/may name the same principal/);
    }
    // The pair is judged across sets too.
    expect(() =>
      Permissions.merge(
        [Permissions.principal(literal, actions)],
        [Permissions.principal('arn:aws:quicksight:us-east-1:${account}:user/default/x', actions)],
      ),
    ).toThrow(/may name the same principal/);
    // A different user name, a different account or a different kind is another principal.
    expect(
      Permissions.merge([
        Permissions.principal('arn:aws:quicksight:us-east-1:${account}:user/default/y', actions),
        Permissions.principal(literal, actions),
        Permissions.principal('arn:aws:quicksight:us-east-1:111122223333:user/default/x', actions),
        Permissions.principal('arn:aws:quicksight:us-east-1:${account}:group/default/x', actions),
      ]),
    ).toHaveLength(4);
  });
});
