// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { Construct } from 'constructs';
import { charLength, CliOperation, QuickSightResource, ResourceType } from './resource';
import type { CfnResource, QuickSightResourceProps } from './resource';
import { toApiBody, toCfnJson } from './serialize';

/**
 * The props of a `Flow`. Beside the members below it takes `permissions`, which CreateFlow and the template carry, and it takes
 * no `tags`: neither CreateFlow nor `AWS::QuickSight::Flow` has a Tags member, so a flow with tags is refused.
 *
 * `resourceId`, which every resource takes, is a name for this flow in the app and nothing more. The service assigns a flow its
 * `FlowId` and its arn, CreateFlow takes neither, and `FlowId` is read-only in the registry schema, so no request and no property
 * of the template carries an id. The `resourceId` is the id of the flow's entry in `manifest.json` and the source of the logical
 * id of the resource in the template `synth()` writes, so it must be unique among the flows of an app, and it need not look like a
 * `FlowId`. It does not name the files: `synth()` names them from the construct path, and the logical id in a CDK stack comes from
 * the path of the adapter construct (the id given to `QuickSightFlow`, or the construct path under `QuickSightStack`).
 */
export interface FlowProps extends QuickSightResourceProps {
  /**
   * The display name, 1 to 128 characters, which may not be only whitespace and may not hold `{`, `}`, `"`, `\`, `<` or `>`
   * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateFlow.html).
   */
  readonly name: string;
  /**
   * 0 to 1024 characters under the same pattern as `name`; an empty string is a description. An absent description is left out
   * of every rendering. UpdateFlow says to omit it to preserve the existing one
   * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_UpdateFlow.html), so removing the prop does not clear a
   * deployed description.
   */
  readonly description?: string;
  /**
   * The definition of the flow, in the service's own format, which its page says is subject to change and is to be taken from
   * DescribeFlow. Required: any JSON value, written as it was given in the create request, the update request and the template
   * `synth()` writes (the template of a CDK stack is the exception, in ways that docs/limitations.md lists). The keys of the
   * document are its own: none is respelled, whatever it is named, and a key that is a member of the flow (`name`, `Permissions`)
   * is a key and nothing else. It is copied at construction, so a change to the object afterward moves nothing, and it is held to
   * plain JSON then: a `Date`, a `Map`, a class instance, a function, a symbol, a bigint, a number that is not finite, an
   * `undefined` array entry (a hole included) and a cycle are refused at `new Flow(...)`, with their path. A `null` in it, or the
   * document itself being `null`, is refused at synth by the generated validator, at the path of the null, because CloudFormation
   * refuses a null anywhere in a template. Text that starts like a dataset placeholder, `${cfq:dataset:`, may not appear in a key
   * or in a string of it: the create request, the update request and the template refuse it when they are rendered, with an error
   * about a DataSet binding that does not apply to a flow. Nothing else in it is validated.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a JSON document, `any` in the generated model
  readonly flowDefinition: any;
}

/**
 * The pattern the CreateFlow and UpdateFlow pages state for `Name` and `Description` (the registry schema writes it with `^` and
 * `$`): not whitespace alone, and none of `{`, `}`, `"`, `\`, `<` and `>`. Compiled as the generated validators compile it, with
 * the `u` flag, because the pattern matches code points.
 */
const FLOW_TEXT_RULE = String.raw`(?!\s+$)[^{}"\\<>]*`;
const FLOW_TEXT = new RegExp(`^${FLOW_TEXT_RULE}$`, 'u');

/**
 * A flow: `AWS::QuickSight::Flow`, created by CreateFlow and updated by UpdateFlow.
 *
 * - The service assigns the `FlowId` and the arn. CreateFlow has no id in its request, `FlowId` is read-only in the registry
 *   schema, and `Arn` is its primary identifier (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateFlow.html). So
 *   no rendering carries an id member: the create request, the update request and the template hold `AwsAccountId` and the body
 *   alone, and `resourceId` is a name for the flow in the app: the id of its manifest entry and the source of the logical id in the
 *   template. An update request needs the `FlowId` as a path parameter
 *   (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_UpdateFlow.html), which no file written at synth can hold; the
 *   caller adds it from the service's answer to CreateFlow. For the same reason `arn` throws, as it does for a refresh schedule:
 *   an arn built from `resourceId` would name no flow, and a dependency or a grant would use it silently. `cfq plan` and `cfq apply`
 *   do not handle a flow, because without an id they could not tell a flow that exists from one that does not and would create a
 *   second one on every apply.
 * - The request is the template's properties without the grants: `Name`, `Description` and `FlowDefinition`, flat, as the
 *   CreateFlow and UpdateFlow pages list them. Neither request has a nest, a rename or a client token written here (`ClientToken`
 *   is an idempotency token the construct leaves to the caller).
 * - CreateFlow takes `Permissions` ("Initial permissions for the flow"), so the create request and the template both carry the
 *   grants and there is no separate permissions request: UpdateFlowPermissions
 *   (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_UpdateFlowPermissions.html) names the flow in its path, so
 *   `toPermissionsCliInput()` returns nothing. A flow's grants are the generated `Permission`, a principal and a list of actions,
 *   where the `permissions` prop is typed as the generated `ResourcePermission`; the two have the same two members, and the
 *   rendered `{ Principal, Actions }` are what both services read.
 * - `PublishState`, `StepAliases`, `CreatedTime`, `LastUpdatedTime`, `FlowId` and `Arn` are read-only in the registry schema: they
 *   have no prop and no rendering writes them. A flow has no tags (the schema is not taggable).
 */
export class Flow extends QuickSightResource {
  public readonly name: string;

  /** The values the constructor checked and rendered from, so a props object changed afterward changes nothing. */
  private readonly checked: {
    readonly description: string | undefined;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a JSON document
    readonly flowDefinition: any;
  };

  constructor(scope: Construct, id: string, props: FlowProps) {
    super(scope, id, ResourceType.FLOW, props);
    // Every refusal goes through `_refuse`, so a refused construction leaves no node in the tree. Only `undefined` is absent: a
    // `null` or a value of another type is refused by name, except the document, which may be any JSON value.
    const p = this.node.path;
    // The bounds and the pattern are the CreateFlow page's.
    const name = props.name as unknown;
    if (typeof name !== 'string' || name.length < 1 || charLength(name) > 128) {
      this._refuse(new Error(`${p}: name must be 1 to 128 characters`));
    } else if (!FLOW_TEXT.test(name)) {
      this._refuse(
        new Error(
          `${p}: name must match ${FLOW_TEXT_RULE}; it may not be only whitespace or hold { } " \\ < or >`,
        ),
      );
    }
    const description = props.description as unknown;
    if (description !== undefined) {
      if (typeof description !== 'string' || charLength(description) > 1024) {
        this._refuse(new Error(`${p}: description must be a string of at most 1024 characters`));
      } else if (!FLOW_TEXT.test(description)) {
        this._refuse(
          new Error(
            `${p}: description must match ${FLOW_TEXT_RULE}; it may not be only whitespace or hold { } " \\ < or >`,
          ),
        );
      }
    }
    if (props.flowDefinition === undefined) {
      this._refuse(new Error(`${p}: flowDefinition is required`));
    }
    // The tags are the base's own copy, so a `tags` that is no object is judged as the base read it.
    if (Object.keys(this.tags).length > 0) {
      this._refuse(
        new Error(
          `${p}: a flow has no tags; CreateFlow and AWS::QuickSight::Flow have no Tags member`,
        ),
      );
    }
    this.name = props.name;
    this.checked = {
      description: props.description,
      // A deep copy after the plain-data rule every rendering applies: a value JSON cannot carry is refused here with its path,
      // and a change to the caller's object afterward reaches no rendering.
      flowDefinition: this._snapshot('flowDefinition', props.flowDefinition),
    };
    // Every concrete constructor ends with the base's _assertSameAppOrRefuse(), which judges referencedResources(); a flow has no
    // edge, so it passes, and the call is the one every class makes.
    this._assertSameAppOrRefuse();
  }

  /**
   * A flow's ARN is assigned by the service with its `FlowId`, and nothing a template or a request carries gives it, so this
   * throws rather than build one from `resourceId` that a dependency or a grant would use silently and the service would refuse.
   */
  public get arn(): string {
    throw new Error(
      `${this.node.path}: a flow ARN is assigned by the service and cannot be derived from the resourceId "${this.resourceId}", which is a name for the flow in the app and is never sent to the service`,
    );
  }

  /** The body: `Name`, `Description` and `FlowDefinition` in the CloudFormation spelling, the document as it was given. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  public toDefinition(): { [key: string]: any } {
    return toCfnJson('Flow', this.model());
  }

  /**
   * The base writes the resource's own `resourceId` into the id member of every request. A flow's id is the service's, so the
   * member is taken out again: the request holds `AwsAccountId`, the body and, on a create, the grants.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  public toCliInput(operation: CliOperation): { [key: string]: any } {
    const input = super.toCliInput(operation);
    delete input[this.idFieldName()];
    return input;
  }

  /** The same for the template: `AwsAccountId`, the body and the grants, and no `FlowId`, which is read-only in the schema. */
  public toCloudFormation(): CfnResource {
    const cfn = super.toCloudFormation();
    delete cfn.properties[this.idFieldName()];
    return cfn;
  }

  /** The ARN segment for this resource type; never read, because `arn` throws. */
  protected arnKind(): string {
    return 'flow';
  }

  /** The member the service names a flow by. Written nowhere: `toCliInput` and `toCloudFormation` remove the base's write of it. */
  protected idFieldName(): string {
    return 'FlowId';
  }

  /** @internal CreateFlow and AWS::QuickSight::Flow have no Tags member (the API page lists none). */
  protected _acceptsTags(): boolean {
    return false;
  }

  /**
   * @internal The grants travel on the create request and in the template. UpdateFlowPermissions needs the `FlowId` in its path,
   * which a file written at synth cannot hold, so there is no permissions request.
   */
  protected _permissionsGrantFields(): { [key: string]: unknown } {
    return {};
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected requestBody(_operation: CliOperation): { [key: string]: any } {
    // CreateFlow and UpdateFlow take the same three members. The API tables hold no rename, nest or document edge for a Flow
    // today, and `toApiBody` is the writer that would apply one, so a table entry added later reaches the request.
    return toApiBody('Flow', this.model());
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected cfnProperties(): { [key: string]: any } {
    // The template keeps the document as it was given, as the request does, and the CloudFormation spelling of the members.
    return toCfnJson('Flow', this.model());
  }

  /** The camelCase model of the flow's writable members, from the values the constructor checked. */
  private model(): { [key: string]: unknown } {
    return {
      name: this.name,
      description: this.checked.description,
      flowDefinition: this.checked.flowDefinition,
    };
  }
}
