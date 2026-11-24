// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CfnResource } from 'aws-cdk-lib';
import { CfnAnalysis, type CfnAnalysisProps } from 'aws-cdk-lib/aws-quicksight';
import { Construct } from 'constructs';
import { Analysis, ResourceType } from '@cfq/core';
import { QuickSightResourceAdapter } from './adapter-base';
import { rawPropertiesClass } from './raw-properties';

const RawAnalysis = rawPropertiesClass(CfnAnalysis);

export interface QuickSightAnalysisProps {
  readonly source: Analysis;
}

/** Emits a core `Analysis` as `AWS::QuickSight::Analysis`. */
export class QuickSightAnalysis extends QuickSightResourceAdapter {
  public readonly cfn: CfnAnalysis;
  constructor(scope: Construct, id: string, props: QuickSightAnalysisProps) {
    if (props.source.resourceType !== ResourceType.ANALYSIS) {
      throw new Error(
        `${scope.node.path}/${id}: QuickSightAnalysis adapts an Analysis, got ${props.source.resourceType} (${props.source.node.id})`,
      );
    }
    super(scope, id, props.source, 'AnalysisId');
    this.cfn = this.cfnResource as CfnAnalysis;
  }
  /** `CfnAnalysis` requires `name`. @internal */
  protected _requiredProperties(): string[] {
    return ['Name'];
  }

  /** @internal */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected _createCfnResource(props: { [key: string]: any }): CfnResource {
    return new RawAnalysis(this, 'Resource', props as CfnAnalysisProps);
  }
}
