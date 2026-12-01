// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CfnResource } from 'aws-cdk-lib';
import { CfnSpace, type CfnSpaceProps } from 'aws-cdk-lib/aws-quicksight';
import { Construct } from 'constructs';
import { ResourceType, Space } from '@cfq/core';
import { QuickSightResourceAdapter } from './adapter-base';
import { rawPropertiesClass } from './raw-properties';

const RawSpace = rawPropertiesClass(CfnSpace);

export interface QuickSightSpaceProps {
  readonly source: Space;
}

/**
 * Core's refusal of a `Resources` arn that the space's author wrote by hand and that names a DataSet, a Dashboard or a Topic or
 * TopicV2 of the same app as it stands now, or a path below one (`<arn>/version/2`), or undefined. An arn bound with `resource:` is
 * a dependency of the space, so the base adapter rewrites it to `Fn::GetAtt` and adds the `DependsOn`; an arn written out adds
 * neither, so CloudFormation could create the space beside the resource it names.
 *
 * The judgment is the Space's own (`_inAppArnRefusal`), the one its constructor and core's `synth()` make, and not a second one
 * written here: an app that lacks its account or its region is judged by the id alone, the declared `resourceType` decides what
 * an arn can name, every entry is read, and the text is core's. A stack never calls `synth()`, so the adapter makes the judgment
 * twice: when it is built, where it throws core's `InAppDataSetArnError`, and again when the CDK app synthesizes (see the
 * validation below), where CDK reports the text in its own validation error, because a validation returns messages and not errors.
 */
function inAppArnRefusal(source: Space): Error | undefined {
  // `_inAppArnRefusal` is underscore-prefixed and tagged internal, so jsii leaves it out of core's assembly; a Space-typed
  // resource that does not carry it is not a core Space, and an arn it holds cannot be judged. The peer range of this package
  // allows any `@cfq/core` 1.x, and a `@cfq/core` that does not match this `@cfq/cdk` is the other way to read it as absent.
  if (typeof (source as Partial<Space>)._inAppArnRefusal !== 'function') {
    throw new Error(
      `${source.node.path}: QuickSightSpace adapts a core Space, and this ${source.resourceType} resource is not one: it has no in-app arn check to run (it is not a Space of @cfq/core, or the @cfq/core in use and this @cfq/cdk are versions that do not match: the check is an internal member of Space)`,
    );
  }
  return source._inAppArnRefusal();
}

/**
 * Emits a core `Space` as `AWS::QuickSight::Space`; every resource it binds is a dependency and its ARN is rewritten.
 *
 * `cfn` is the typed `CfnSpace`, built from core's top-level properties; the base renders core's JSON through it, as for every
 * typed L1, so `Resources` reaches the template. A `Resources` arn written by hand that names a DataSet, a Dashboard, a Topic or
 * a TopicV2 of the same app is refused, because it would add no `DependsOn`: when the adapter is built, and again as a validation
 * when the CDK app synthesizes, so a resource built after the adapter is caught.
 */
export class QuickSightSpace extends QuickSightResourceAdapter {
  public readonly cfn: CfnSpace;
  constructor(scope: Construct, id: string, props: QuickSightSpaceProps) {
    if (props.source.resourceType !== ResourceType.SPACE) {
      throw new Error(
        `${scope.node.path}/${id}: QuickSightSpace adapts a Space, got ${props.source.resourceType} (${props.source.node.id})`,
      );
    }
    // Before the base constructor, so a refusal leaves no node in the stack.
    const refusal = inAppArnRefusal(props.source);
    if (refusal !== undefined) {
      throw refusal;
    }
    super(scope, id, props.source, 'SpaceId');
    this.cfn = this.cfnResource as CfnSpace;
    // A resource built after this adapter is out of that check's reach, and the CDK app never calls core's `synth()`, so the check
    // runs again when the CDK app synthesizes, over the resources the core app holds then.
    const source = props.source;
    this.node.addValidation({
      validate: () => {
        const late = inAppArnRefusal(source);
        return late === undefined ? [] : [late.message];
      },
    });
  }
  /** `CfnSpace` requires `name`. @internal */
  protected _requiredProperties(): string[] {
    return ['Name'];
  }
  /** @internal */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected _createCfnResource(props: { [key: string]: any }): CfnResource {
    return new RawSpace(this, 'Resource', props as CfnSpaceProps);
  }
}
