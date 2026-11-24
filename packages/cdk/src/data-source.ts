// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CfnResource } from 'aws-cdk-lib';
import { CfnDataSource, type CfnDataSourceProps } from 'aws-cdk-lib/aws-quicksight';
import { Construct } from 'constructs';
import { DataSource, ResourceType } from '@cfq/core';
import { QuickSightResourceAdapter } from './adapter-base';
import { rawPropertiesClass } from './raw-properties';

const RawDataSource = rawPropertiesClass(CfnDataSource);

export interface QuickSightDataSourceProps {
  readonly source: DataSource;
}

/** Emits a core `DataSource` as `AWS::QuickSight::DataSource`. */
export class QuickSightDataSource extends QuickSightResourceAdapter {
  public readonly cfn: CfnDataSource;

  constructor(scope: Construct, id: string, props: QuickSightDataSourceProps) {
    if (props.source.resourceType !== ResourceType.DATA_SOURCE) {
      throw new Error(
        `${scope.node.path}/${id}: QuickSightDataSource adapts a DataSource, got ${props.source.resourceType} (${props.source.node.id})`,
      );
    }
    super(scope, id, props.source, 'DataSourceId');
    this.cfn = this.cfnResource as CfnDataSource;
  }

  /** `CfnDataSource` requires `name` and `type`; a source without them is refused by name before the L1 is built. @internal */
  protected _requiredProperties(): string[] {
    return ['Name', 'Type'];
  }

  /** @internal */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected _createCfnResource(props: { [key: string]: any }): CfnResource {
    return new RawDataSource(this, 'Resource', props as CfnDataSourceProps);
  }
}
