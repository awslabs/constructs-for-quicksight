// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CfnResource } from 'aws-cdk-lib';
import { CfnTopicV2, type CfnTopicV2Props } from 'aws-cdk-lib/aws-quicksight';
import { Construct } from 'constructs';
import { ResourceType, TopicV2 } from '@cfq/core';
import { QuickSightResourceAdapter } from './adapter-base';
import { rawPropertiesClass } from './raw-properties';

const RawTopicV2 = rawPropertiesClass(CfnTopicV2);

export interface QuickSightTopicV2Props {
  readonly source: TopicV2;
}

/**
 * Emits a core `TopicV2` as `AWS::QuickSight::TopicV2`; every data set it binds is a dependency and its ARN is rewritten.
 *
 * `cfn` is the typed `CfnTopicV2`, built from core's top-level properties; the base renders core's JSON through it, as for
 * every typed L1, so the template carries what core wrote.
 */
export class QuickSightTopicV2 extends QuickSightResourceAdapter {
  public readonly cfn: CfnTopicV2;
  constructor(scope: Construct, id: string, props: QuickSightTopicV2Props) {
    if (props.source.resourceType !== ResourceType.TOPIC_V2) {
      throw new Error(
        `${scope.node.path}/${id}: QuickSightTopicV2 adapts a TopicV2, got ${props.source.resourceType} (${props.source.node.id})`,
      );
    }
    super(scope, id, props.source, 'TopicId');
    this.cfn = this.cfnResource as CfnTopicV2;
  }
  /** @internal */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected _createCfnResource(props: { [key: string]: any }): CfnResource {
    return new RawTopicV2(this, 'Resource', props as CfnTopicV2Props);
  }
}
