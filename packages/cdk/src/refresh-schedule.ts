// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CfnResource } from 'aws-cdk-lib';
import { CfnRefreshSchedule, type CfnRefreshScheduleProps } from 'aws-cdk-lib/aws-quicksight';
import { Construct } from 'constructs';
import { RefreshSchedule, ResourceType } from '@cfq/core';
import { QuickSightResourceAdapter } from './adapter-base';
import { rawPropertiesClass } from './raw-properties';

const RawRefreshSchedule = rawPropertiesClass(CfnRefreshSchedule);

export interface QuickSightRefreshScheduleProps {
  readonly source: RefreshSchedule;
}

/**
 * Emits a core `RefreshSchedule` as `AWS::QuickSight::RefreshSchedule`. The resource has no top-level
 * id property: its identity is `DataSetId` plus `Schedule.ScheduleId`, so the id check reads the nested one.
 */
export class QuickSightRefreshSchedule extends QuickSightResourceAdapter {
  public readonly cfn: CfnRefreshSchedule;
  constructor(scope: Construct, id: string, props: QuickSightRefreshScheduleProps) {
    if (props.source.resourceType !== ResourceType.REFRESH_SCHEDULE) {
      throw new Error(
        `${scope.node.path}/${id}: QuickSightRefreshSchedule adapts a RefreshSchedule, got ${props.source.resourceType} (${props.source.node.id})`,
      );
    }
    const schedule = props.source.toCloudFormation().properties.Schedule as
      { ScheduleId?: string } | undefined;
    const scheduleId = schedule?.ScheduleId;
    if (scheduleId !== props.source.resourceId) {
      throw new Error(
        `${scope.node.path}/${id}: core Schedule.ScheduleId ${JSON.stringify(scheduleId)} does not equal resourceId ${JSON.stringify(props.source.resourceId)}`,
      );
    }
    super(scope, id, props.source, '');
    this.cfn = this.cfnResource as CfnRefreshSchedule;
  }
  /** @internal */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected _createCfnResource(props: { [key: string]: any }): CfnResource {
    // With no top-level id property, `DataSetId` stays in the body and reaches the L1 as `dataSetId` in `props`.
    return new RawRefreshSchedule(this, 'Resource', props as CfnRefreshScheduleProps);
  }
}
