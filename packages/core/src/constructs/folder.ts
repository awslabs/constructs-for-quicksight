// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { Construct } from 'constructs';
import { FolderType, SharingModel } from '../generated';
import { charLength, CliOperation, QuickSightResource, ResourceType } from './resource';
import type { QuickSightResourceProps } from './resource';
import { applyApiShape } from './serialize';

export interface FolderProps extends QuickSightResourceProps {
  /** 1 to 200 characters (the CreateFolder page). Without it the folder has a create request and no legal update. */
  readonly name?: string;
  /** `SHARED` (default) or `RESTRICTED`. */
  readonly folderType?: string;
  /** `ACCOUNT` (default) or `NAMESPACE`. */
  readonly sharingModel?: string;
  /**
   * The parent folder of this app: a `dependsOn` edge, so the parent is created first. At most one of `parentFolder` and
   * `parentFolderArn`.
   */
  readonly parentFolder?: Folder;
  /**
   * The parent folder by arn, written as given. The CreateFolder page says an empty `ParentFolderArn` creates a root-level
   * folder, so the empty string is a legal value here. An arn that names a folder of this app adds no `dependsOn` edge and no
   * check looks at it: bind the folder with `parentFolder` when the parent is in this app.
   */
  readonly parentFolderArn?: string;
}

// The service's FolderId pattern (CreateFolder page, https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateFolder.html):
// 1 to 2048 characters of `[\w\-]`.
const FOLDER_ID = /^[\w-]+$/;

export class Folder extends QuickSightResource {
  public static readonly FOLDER_TYPES: string[] = Object.freeze(
    Object.values(FolderType),
  ) as string[];
  public static readonly SHARING_MODELS: string[] = Object.freeze(
    Object.values(SharingModel),
  ) as string[];

  /** The values the constructor checked, rendered from, so a props object changed afterwards changes nothing. */
  private readonly checked: {
    readonly name: string | undefined;
    readonly folderType: string | undefined;
    readonly sharingModel: string | undefined;
    readonly parentFolderArn: string | undefined;
  };
  private readonly parent: Folder | undefined;

  constructor(scope: Construct, id: string, props: FolderProps) {
    super(scope, id, ResourceType.FOLDER, props);
    // Every refusal goes through `_refuse`, so a refused construction leaves no node in the tree. Only `undefined` is absent: a
    // `null` or a value of another type is refused by name.
    const p = this.node.path;
    if (this.resourceId.length > 2048 || !FOLDER_ID.test(this.resourceId)) {
      this._refuse(
        new Error(
          `${p}: resourceId must be 1 to 2048 characters of letters, digits, underscores and dashes`,
        ),
      );
    }
    const name = props.name as unknown;
    if (
      name !== undefined &&
      (typeof name !== 'string' || name.length < 1 || charLength(name) > 200)
    ) {
      this._refuse(new Error(`${p}: name must be 1 to 200 characters`));
    }
    const folderType = props.folderType as unknown;
    if (
      folderType !== undefined &&
      (typeof folderType !== 'string' || !Folder.FOLDER_TYPES.includes(folderType))
    ) {
      this._refuse(
        new Error(
          `${p}: folderType must be ${Folder.FOLDER_TYPES.join(' or ')}, got "${String(folderType)}"`,
        ),
      );
    }
    const sharingModel = props.sharingModel as unknown;
    if (
      sharingModel !== undefined &&
      (typeof sharingModel !== 'string' || !Folder.SHARING_MODELS.includes(sharingModel))
    ) {
      this._refuse(
        new Error(
          `${p}: sharingModel must be ${Folder.SHARING_MODELS.join(' or ')}, got "${String(sharingModel)}"`,
        ),
      );
    }
    const parentArn = props.parentFolderArn as unknown;
    if (parentArn !== undefined && typeof parentArn !== 'string') {
      this._refuse(new Error(`${p}: parentFolderArn must be a string`));
    }
    const parent = props.parentFolder as unknown;
    if (parent !== undefined && parentArn !== undefined) {
      this._refuse(new Error(`${p}: at most one of parentFolder or parentFolderArn`));
    }
    // Anything given that is not a Folder is refused by name: a null or other falsy value would be read as no parent and write a
    // root-level folder, a plain object has no arn, and a resource of another type would write its arn as the parent's.
    if (
      parent !== undefined &&
      (!QuickSightResource.isQuickSightResource(parent) ||
        (parent as QuickSightResource).resourceType !== ResourceType.FOLDER)
    ) {
      this._refuse(new Error(`${p}: parentFolder must be a Folder construct`));
    }
    // UpdateFolderPermissions: "Namespace ARNs are not supported Principal values for folder permissions"
    // (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_UpdateFolderPermissions.html). The create request carries
    // the same permissions, so the rule is applied to both.
    for (const permission of this.permissions) {
      if (/:namespace\//.test(permission.principal)) {
        this._refuse(
          new Error(
            `${p}: folder permissions do not accept a namespace principal (${permission.principal})`,
          ),
        );
      }
    }
    this.checked = {
      name: props.name,
      folderType: props.folderType,
      sharingModel: props.sharingModel,
      parentFolderArn: props.parentFolderArn,
    };
    this.parent = props.parentFolder;
    // Every concrete constructor ends with the base's _assertSameAppOrRefuse(), which judges referencedResources() (this class's
    // override, read from the field just set), so a parentFolder of another QuickSightApp is refused here with the base's one
    // foreign-app text.
    this._assertSameAppOrRefuse();
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  public toDefinition(): { [key: string]: any } {
    return this.body();
  }

  protected arnKind(): string {
    return 'folder';
  }

  protected idFieldName(): string {
    return 'FolderId';
  }

  /** The base's edges plus the parent folder, if any, read from the field the constructor set. */
  protected referencedResources(): QuickSightResource[] {
    return [...super.referencedResources(), ...(this.parent ? [this.parent] : [])];
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected requestBody(operation: CliOperation): { [key: string]: any } {
    if (operation === CliOperation.UPDATE) {
      // UpdateFolder takes `Name` and nothing else (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_UpdateFolder.html),
      // and requires it. The create request is the only one a nameless folder has.
      if (this.checked.name === undefined) {
        throw new Error(
          `${this.node.path}: update-folder requires name; give name, or render the create request only`,
        );
      }
      return { Name: this.checked.name };
    }
    // The API-side pass of the generated tables: the identity today, and a future FolderResource row takes effect with no change
    // here. CloudFormation spells the same members unshaped (cfnProperties).
    return applyApiShape(this.body(), 'Folder');
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected cfnProperties(): { [key: string]: any } {
    return this.body();
  }

  private body(): { [key: string]: unknown } {
    const body: { [key: string]: unknown } = {};
    if (this.checked.name !== undefined) {
      body.Name = this.checked.name;
    }
    if (this.checked.folderType !== undefined) {
      body.FolderType = this.checked.folderType;
    }
    if (this.checked.sharingModel !== undefined) {
      body.SharingModel = this.checked.sharingModel;
    }
    const parentArn = this.parent ? this.parent.arn : this.checked.parentFolderArn;
    if (parentArn !== undefined) {
      body.ParentFolderArn = parentArn;
    }
    return body;
  }
}
