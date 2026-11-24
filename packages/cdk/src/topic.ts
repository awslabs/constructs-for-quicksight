// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CfnResource } from 'aws-cdk-lib';
import { CfnTopic, type CfnTopicProps } from 'aws-cdk-lib/aws-quicksight';
import { Construct } from 'constructs';
import { ResourceType, Topic } from '@cfq/core';
import { QuickSightResourceAdapter } from './adapter-base';
import { rawPropertiesClass } from './raw-properties';

const RawTopic = rawPropertiesClass(CfnTopic);

export interface QuickSightTopicProps {
  readonly source: Topic;
}

/** Emits a core `Topic` as `AWS::QuickSight::Topic`. */
export class QuickSightTopic extends QuickSightResourceAdapter {
  public readonly cfn: CfnTopic;
  constructor(scope: Construct, id: string, props: QuickSightTopicProps) {
    if (props.source.resourceType !== ResourceType.TOPIC) {
      throw new Error(
        `${scope.node.path}/${id}: QuickSightTopic adapts a Topic, got ${props.source.resourceType} (${props.source.node.id})`,
      );
    }
    super(scope, id, props.source, 'TopicId');
    this.cfn = this.cfnResource as CfnTopic;
  }
  /** @internal */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected _createCfnResource(props: { [key: string]: any }): CfnResource {
    return new RawTopic(this, 'Resource', props as CfnTopicProps);
  }
}
