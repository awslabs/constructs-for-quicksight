// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CfnResource } from 'aws-cdk-lib';
import { CfnDataSet, type CfnDataSetProps } from 'aws-cdk-lib/aws-quicksight';
import { Construct } from 'constructs';
import { DataSet, ResourceType } from '@cfq/core';
import { QuickSightResourceAdapter } from './adapter-base';
import { rawPropertiesClass } from './raw-properties';

const RawDataSet = rawPropertiesClass(CfnDataSet);

export interface QuickSightDataSetProps {
  readonly source: DataSet;
}

/** Emits a core `DataSet` as `AWS::QuickSight::DataSet`; DataPrep and legacy shapes are the core's choice. */
export class QuickSightDataSet extends QuickSightResourceAdapter {
  public readonly cfn: CfnDataSet;

  constructor(scope: Construct, id: string, props: QuickSightDataSetProps) {
    if (props.source.resourceType !== ResourceType.DATA_SET) {
      throw new Error(
        `${scope.node.path}/${id}: QuickSightDataSet adapts a DataSet, got ${props.source.resourceType} (${props.source.node.id})`,
      );
    }
    super(scope, id, props.source, 'DataSetId');
    this.cfn = this.cfnResource as CfnDataSet;
  }

  /** @internal */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected _createCfnResource(props: { [key: string]: any }): CfnResource {
    return new RawDataSet(this, 'Resource', props as CfnDataSetProps);
  }
}
