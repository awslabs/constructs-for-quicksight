// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CfnResource } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { Folder, ResourceType } from '@cfq/core';
import { QuickSightResourceAdapter } from './adapter-base';
import { rawPropertiesClass } from './raw-properties';

const RawFolder = rawPropertiesClass(CfnResource);

export interface QuickSightFolderProps {
  readonly source: Folder;
}

/**
 * Emits a core `Folder` as `AWS::QuickSight::Folder`; a parent folder is a dependency and its ARN is rewritten.
 *
 * The previous minimum supported `aws-cdk-lib` (2.156.0) shipped no `CfnFolder`, so `cfn` is a generic
 * `CfnResource` of type `AWS::QuickSight::Folder`. The base renders core's JSON through it, as for every
 * typed L1.
 */
export class QuickSightFolder extends QuickSightResourceAdapter {
  public readonly cfn: CfnResource;
  constructor(scope: Construct, id: string, props: QuickSightFolderProps) {
    if (props.source.resourceType !== ResourceType.FOLDER) {
      throw new Error(
        `${scope.node.path}/${id}: QuickSightFolder adapts a Folder, got ${props.source.resourceType} (${props.source.node.id})`,
      );
    }
    super(scope, id, props.source, 'FolderId');
    this.cfn = this.cfnResource;
  }
  /** @internal */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected _createCfnResource(_props: { [key: string]: any }): CfnResource {
    // A generic L1 has no typed constructor properties to fill; the base gives it the JSON to render.
    return new RawFolder(this, 'Resource', { type: 'AWS::QuickSight::Folder', properties: {} });
  }
}
