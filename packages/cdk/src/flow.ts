// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CfnResource } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { Flow, ResourceType } from '@cfq/core';
import { QuickSightResourceAdapter } from './adapter-base';
import { rawPropertiesClass } from './raw-properties';

const RawFlow = rawPropertiesClass(CfnResource);

/** The rule that runs the generated validator for a resource's definition: the one `QuickSightApp.synth()` refuses a flow by. */
const SCHEMA_RULE_ID = 'CFQ-SCHEMA-001';

export interface QuickSightFlowProps {
  readonly source: Flow;
}

/**
 * Emits a core `Flow` as `AWS::QuickSight::Flow`.
 *
 * `cfn` is a generic `CfnResource` of type `AWS::QuickSight::Flow`, not the typed `CfnFlow` that `aws-cdk-lib` 2.278.0 ships: the
 * constructor of `CfnFlow` throws on a `flowDefinition` that is `null` (`requireProperty` reads `null` as missing), which would
 * turn a flow whose document is `null` into an error with no path when the adapter is built, where the rule below refuses it at
 * synth, at the path of the `null`. The base renders core's JSON through it, so `FlowDefinition` reaches the template as the document
 * was given to the core resource, except where aws-cdk-lib's token resolver changes it (docs/limitations.md lists how): the
 * resolver builds each object it walks by assigning its keys to `{}`, so a `__proto__` key sets the prototype of the result and
 * is left out of the template, and text shaped like a CDK token (`${Token[...]}`) in a key or a string is read as a token.
 *
 * The adapter copies core's properties and runs none of the generated validators, so this class runs the schema rule over the
 * core resource when the CDK app synthesizes: a `null` anywhere in the document, or the document being `null`, fails the synth
 * with the path of the `null`, as `QuickSightApp.synth()` refuses it, where CloudFormation would refuse it at deploy. The rule
 * is read through the app's rule set, as `synth()` reads it, so an app whose rule set leaves it out is checked by neither.
 * Nothing else in the document is validated.
 *
 * The resource has no id property: the service assigns the `FlowId` and the arn (`Arn` is the primary identifier, and
 * `FlowId` is read-only in the registry schema), so the core resource writes none and nothing is checked or removed here.
 * The core resource's `resourceId` is never a property. The logical id of the CloudFormation resource comes from the path of
 * this construct, as for every CDK resource: the id given to `QuickSightFlow`, or the core construct's path under
 * `QuickSightStack`.
 */
export class QuickSightFlow extends QuickSightResourceAdapter {
  public readonly cfn: CfnResource;
  constructor(scope: Construct, id: string, props: QuickSightFlowProps) {
    if (props.source.resourceType !== ResourceType.FLOW) {
      throw new Error(
        `${scope.node.path}/${id}: QuickSightFlow adapts a Flow, got ${props.source.resourceType} (${props.source.node.id})`,
      );
    }
    super(scope, id, props.source, '');
    this.cfn = this.cfnResource;
    // The base copies core's properties and runs no validator, so a null in the document would pass this app's synth and fail at
    // deploy. The rule `QuickSightApp.synth()` runs over a flow (the generated validator, through `validate()` and the app's rule
    // set) runs here when the CDK app synthesizes, and each of its findings is a validation error of this construct. Only that
    // rule: no CDK adapter runs the others, so a finding of any other rule is left out.
    this.node.addValidation({
      validate: () =>
        props.source
          .validate()
          .filter((finding) => finding.ruleId === SCHEMA_RULE_ID)
          .map(
            (finding) =>
              `${this.node.path}: ${finding.ruleId} at ${finding.path}: ${finding.message}`,
          ),
    });
  }
  /** @internal */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected _createCfnResource(_props: { [key: string]: any }): CfnResource {
    // A generic L1 has no typed constructor properties to fill; the base gives it the JSON to render.
    return new RawFlow(this, 'Resource', { type: 'AWS::QuickSight::Flow', properties: {} });
  }
}
