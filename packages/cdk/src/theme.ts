// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CfnResource } from 'aws-cdk-lib';
import { CfnTheme, type CfnThemeProps } from 'aws-cdk-lib/aws-quicksight';
import { Construct } from 'constructs';
import { ResourceType, Theme } from '@cfq/core';
import { QuickSightResourceAdapter } from './adapter-base';
import { rawPropertiesClass } from './raw-properties';

const RawTheme = rawPropertiesClass(CfnTheme);

export interface QuickSightThemeProps {
  readonly source: Theme;
}

/** Emits a core `Theme` as `AWS::QuickSight::Theme`; dashboards reference it through the ARN rewrite. */
export class QuickSightTheme extends QuickSightResourceAdapter {
  public readonly cfn: CfnTheme;
  constructor(scope: Construct, id: string, props: QuickSightThemeProps) {
    if (props.source.resourceType !== ResourceType.THEME) {
      throw new Error(
        `${scope.node.path}/${id}: QuickSightTheme adapts a Theme, got ${props.source.resourceType} (${props.source.node.id})`,
      );
    }
    super(scope, id, props.source, 'ThemeId');
    this.cfn = this.cfnResource as CfnTheme;
  }
  /** `CfnTheme` requires `name`, `baseThemeId` and `configuration`. @internal */
  protected _requiredProperties(): string[] {
    return ['Name', 'BaseThemeId', 'Configuration'];
  }

  /** @internal */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected _createCfnResource(props: { [key: string]: any }): CfnResource {
    return new RawTheme(this, 'Resource', props as CfnThemeProps);
  }
}
