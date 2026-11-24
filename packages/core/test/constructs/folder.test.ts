// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QuickSightApp } from '../../src/constructs/app';
import { Folder } from '../../src/constructs/folder';
import { Permissions, QuickSightActions } from '../../src/constructs/permissions';
import { CliOperation } from '../../src/constructs/resource';
import { Theme } from '../../src/constructs/theme';

const app = () => new QuickSightApp({ awsAccountId: '123456789012', region: 'us-east-1' });

describe('Folder', () => {
  it('renders create with every member and update with Name only, makes a child depend on its parent, and gives a nameless folder a create request and no update', () => {
    const a = app();
    const owner = Permissions.group(a.identity, 'default', 'fin', QuickSightActions.FOLDER_OWNER);
    const root = new Folder(a, 'Finance', {
      resourceId: 'Finance',
      name: 'Finance',
      folderType: 'SHARED',
      sharingModel: 'ACCOUNT',
      permissions: [owner],
      tags: { team: 'fin' },
    });
    const child = new Folder(a, 'Q1', { resourceId: 'Q1', name: 'Q1', parentFolder: root });
    expect(root.toCliInput(CliOperation.CREATE)).toMatchSnapshot();
    expect(Object.keys(root.toCliInput(CliOperation.UPDATE)).sort()).toEqual([
      'AwsAccountId',
      'FolderId',
      'Name',
    ]);
    expect(child.toCliInput(CliOperation.CREATE).ParentFolderArn).toBe(
      'arn:aws:quicksight:us-east-1:123456789012:folder/Finance',
    );
    expect(child.dependencies()).toEqual([root]);
    // The template carries the same members as the create request, spelled the same, with Permissions and Tags.
    expect(root.toCloudFormation()).toEqual({
      cfnType: 'AWS::QuickSight::Folder',
      properties: {
        AwsAccountId: '123456789012',
        FolderId: 'Finance',
        Name: 'Finance',
        FolderType: 'SHARED',
        SharingModel: 'ACCOUNT',
        Permissions: [{ Principal: owner.principal, Actions: owner.actions }],
        Tags: [{ Key: 'team', Value: 'fin' }],
      },
    });
    expect(root.toPermissionsCliInput()).toEqual({
      AwsAccountId: '123456789012',
      FolderId: 'Finance',
      GrantPermissions: [{ Principal: owner.principal, Actions: owner.actions }],
    });
    // A parent by arn is written as given and adds no edge; the empty string is the CreateFolder page's root-level folder.
    const parentArn = 'arn:aws:quicksight:us-east-1:123456789012:folder/placeholder';
    const byArn = new Folder(a, 'ByArn', {
      resourceId: 'ByArn',
      name: 'ByArn',
      parentFolderArn: parentArn,
    });
    expect(byArn.toCliInput(CliOperation.CREATE).ParentFolderArn).toBe(parentArn);
    expect(byArn.toCloudFormation().properties.ParentFolderArn).toBe(parentArn);
    expect(byArn.dependencies()).toEqual([]);
    const rootLevel = new Folder(a, 'RootLevel', {
      resourceId: 'RootLevel',
      name: 'RootLevel',
      parentFolderArn: '',
    });
    expect(rootLevel.toCliInput(CliOperation.CREATE).ParentFolderArn).toBe('');
    // No name: the create request has the two ids and nothing else, and UpdateFolder, which requires Name, is refused at render
    // (the node stays in the tree: a read is a failed check, not a failed construction).
    const bare = new Folder(a, 'Reports', { resourceId: 'Reports' });
    expect(bare.toCliInput(CliOperation.CREATE)).toEqual({
      AwsAccountId: '123456789012',
      FolderId: 'Reports',
    });
    expect(() => bare.toCliInput(CliOperation.UPDATE)).toThrow(
      'Reports: update-folder requires name; give name, or render the create request only',
    );
    expect(a.node.tryFindChild('Reports')).toBe(bare);
    // The statics are the generated enums' values.
    expect(Folder.FOLDER_TYPES).toEqual(['SHARED', 'RESTRICTED']);
    expect(Folder.SHARING_MODELS).toEqual(['ACCOUNT', 'NAMESPACE']);
  });
  it('refuses a namespace principal, a bad id, name, folderType or sharingModel, both parent forms, a parent that is no Folder and a parent of another app, and leaves no node', () => {
    const a = app();
    const other = app();
    const parent = new Folder(a, 'P', { resourceId: 'P', name: 'P' });
    const foreignParent = new Folder(other, 'Parent', { resourceId: 'Parent', name: 'Parent' });
    const theme = new Theme(a, 'Brand', { resourceId: 'Brand', name: 'Brand' });
    const ns = Permissions.namespacePrincipal(
      a.identity,
      'default',
      QuickSightActions.FOLDER_VIEWER,
    );
    const before = a.resources();
    const idText =
      'resourceId must be 1 to 2048 characters of letters, digits, underscores and dashes';
    // Each row is the props overrides over a valid base and the text that follows the construct path.
    const rows: Array<[{ [key: string]: unknown }, string]> = [
      [{ resourceId: 'bad/id' }, idText],
      [{ resourceId: 'Finance Q1' }, idText],
      [{ resourceId: 'i'.repeat(2049) }, idText],
      [{ name: '' }, 'name must be 1 to 200 characters'],
      [{ name: 'n'.repeat(201) }, 'name must be 1 to 200 characters'],
      [{ name: null }, 'name must be 1 to 200 characters'],
      [{ folderType: 'PRIVATE' }, 'folderType must be SHARED or RESTRICTED, got "PRIVATE"'],
      [{ folderType: null }, 'folderType must be SHARED or RESTRICTED, got "null"'],
      [{ sharingModel: 'ORG' }, 'sharingModel must be ACCOUNT or NAMESPACE, got "ORG"'],
      [{ sharingModel: null }, 'sharingModel must be ACCOUNT or NAMESPACE, got "null"'],
      [{ parentFolderArn: null }, 'parentFolderArn must be a string'],
      [
        { parentFolder: parent, parentFolderArn: parent.arn },
        'at most one of parentFolder or parentFolderArn',
      ],
      [{ parentFolder: null }, 'parentFolder must be a Folder construct'],
      [{ parentFolder: theme }, 'parentFolder must be a Folder construct'],
      [{ parentFolder: {} }, 'parentFolder must be a Folder construct'],
      [{ parentFolder: 0 }, 'parentFolder must be a Folder construct'],
      [{ parentFolder: false }, 'parentFolder must be a Folder construct'],
      [{ parentFolder: '' }, 'parentFolder must be a Folder construct'],
      [
        { permissions: [ns] },
        'folder permissions do not accept a namespace principal (arn:aws:quicksight:us-east-1:123456789012:namespace/default)',
      ],
      [
        { parentFolder: foreignParent },
        'depends on Parent, which belongs to a different QuickSightApp',
      ],
    ];
    rows.forEach(([override, tail], i) => {
      const id = `R${i}`;
      expect(() => new Folder(a, id, { resourceId: id, name: 'x', ...override } as never)).toThrow(
        `${id}: ${tail}`,
      );
      // The refusal took its node out of the tree.
      expect(a.node.tryFindChild(id)).toBeUndefined();
    });
    // The texts the child and parent names give in a real tree.
    expect(
      () => new Folder(a, 'Q1', { resourceId: 'Q1', name: 'Q1', parentFolder: foreignParent }),
    ).toThrow('Q1: depends on Parent, which belongs to a different QuickSightApp');
    expect(a.resources()).toEqual(before);
    // The ids are free again, and a valid Folder under one of them is built.
    expect(new Folder(a, 'R0', { resourceId: 'R0', name: 'x' }).resourceId).toBe('R0');
  });
});

describe('Folder grants are deep copies in a frozen array and tags are a frozen copy', () => {
  type Grant = { principal: string; actions: string[] };
  it("an edit of the caller's grant renders nothing; a push onto the public grants or an edit of the tags throws and renders nothing; an edit of a public grant renders nothing", () => {
    const a = app();
    const owner = Permissions.group(a.identity, 'default', 'fin', QuickSightActions.FOLDER_OWNER);
    const f = new Folder(a, 'Fin', {
      resourceId: 'Fin',
      name: 'Fin',
      permissions: [owner],
      tags: { team: 'fin' },
    });
    const rendered = () =>
      JSON.stringify([
        f.toCliInput(CliOperation.CREATE),
        f.toPermissionsCliInput(),
        f.toCloudFormation(),
      ]);
    const before = rendered();
    (owner as Grant).actions.push('quicksight:DeleteFolder');
    (owner as Grant).principal = 'arn:aws:iam::123456789012:user/stranger';
    expect(rendered()).toBe(before);
    expect(() => f.permissions.push(owner)).toThrow(TypeError);
    expect(() => {
      f.tags.team = 'other';
    }).toThrow(TypeError);
    // The grants are plain objects (a struct value returned to a jsii consumer takes an object id, and a frozen one cannot), so an
    // edit of one is allowed and reaches no rendering.
    expect(Object.isFrozen(f.permissions)).toBe(true);
    expect(Object.isFrozen(f.permissions[0])).toBe(false);
    expect(Object.isFrozen((f.permissions[0] as Grant).actions)).toBe(false);
    (f.permissions[0] as Grant).actions.push('quicksight:X');
    (f.permissions[0] as Grant).principal = 'arn:aws:iam::123456789012:user/stranger';
    expect(rendered()).toBe(before);
    expect(before).not.toContain('stranger');
    expect(before).not.toContain('other');
  });
});
