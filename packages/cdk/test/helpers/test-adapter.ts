// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CfnResource } from 'aws-cdk-lib';
import {
  CfnDataSet,
  CfnTheme,
  type CfnDataSetProps,
  type CfnThemeProps,
} from 'aws-cdk-lib/aws-quicksight';
import { Construct } from 'constructs';
import { QuickSightResource } from '@cfq/core';
import { QuickSightResourceAdapter } from '../../src/adapter-base';
import { rawPropertiesClass } from '../../src/raw-properties';

const RawResource = rawPropertiesClass(CfnResource);
const RawDataSet = rawPropertiesClass(CfnDataSet);
const RawTheme = rawPropertiesClass(CfnTheme);

/** Adapts any fixture to a generic CfnResource of the fixture's type, so base behavior is tested alone. */
export class TestAdapter extends QuickSightResourceAdapter {
  constructor(scope: Construct, id: string, source: QuickSightResource, idPropertyName: string) {
    super(scope, id, source, idPropertyName);
  }

  /** @internal */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected _createCfnResource(_props: { [key: string]: any }): CfnResource {
    return new RawResource(this, 'Resource', {
      type: this.source.toCloudFormation().cfnType,
      properties: {},
    });
  }
}

/** The shape a real adapter has: a typed aws-cdk-lib L1 behind `cfn`, built on `rawPropertiesClass`. */
export class TypedDataSetAdapter extends QuickSightResourceAdapter {
  public readonly cfn: CfnDataSet;

  constructor(scope: Construct, id: string, source: QuickSightResource) {
    super(scope, id, source, 'DataSetId');
    this.cfn = this.cfnResource as CfnDataSet;
  }

  /** @internal */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected _createCfnResource(props: { [key: string]: any }): CfnResource {
    return new RawDataSet(this, 'Resource', props as CfnDataSetProps);
  }
}

export class TypedThemeAdapter extends QuickSightResourceAdapter {
  public readonly cfn: CfnTheme;

  constructor(scope: Construct, id: string, source: QuickSightResource) {
    super(scope, id, source, 'ThemeId');
    this.cfn = this.cfnResource as CfnTheme;
  }

  /** @internal */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected _createCfnResource(props: { [key: string]: any }): CfnResource {
    return new RawTheme(this, 'Resource', props as CfnThemeProps);
  }
}
