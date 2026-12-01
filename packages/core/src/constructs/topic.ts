// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { Construct } from 'constructs';
import { TopicUserExperienceVersion } from '../generated';
import type { DatasetMetadata } from '../generated';
import {
  DATASET_PLACEHOLDER_PREFIX,
  hasIdentityPlaceholder,
  knownFieldsAgree,
  trailingResourceId,
} from './arn';
import type { AppIdentity } from './arn';
import type { DataSet } from './data-set';
import { charLength, CliOperation, QuickSightResource, ResourceType } from './resource';
import type { QuickSightResourceProps } from './resource';
import { requirePlainJson, toApiBody, toApiJson } from './serialize';

export interface TopicDataSet {
  /** Exactly one of `dataSet` and `dataSetArn`. */
  readonly dataSet?: DataSet;
  readonly dataSetArn?: string;
  /**
   * Columns, calculated fields, filters and named entities. The `datasetArn` written is always the referenced data set's own arn
   * (`dataSet.arn`, or `dataSetArn` as given). A `datasetArn` in the metadata is a check only: it must name the same data set
   * (the placeholders of an app with no identity are filled from the identity it has; if a `{{account}}` or `{{region}}` is left
   * on either side, the `dataset/<id>` segment of two QuickSight arns decides), and is never written.
   */
  readonly metadata: DatasetMetadata;
}

export interface TopicProps extends QuickSightResourceProps {
  /** Display name, 1 to 128 characters (the TopicDetails page). */
  readonly name: string;
  /** At most 256 characters (the TopicDetails page). */
  readonly description?: string;
  readonly dataSets: TopicDataSet[];
  /** `LEGACY` or `NEW_READER_EXPERIENCE` (default). */
  readonly userExperienceVersion?: string;
  /**
   * Default true. The value is always written as `ConfigOptions.QBusinessInsightsEnabled`, `false` included: the API pages state
   * no default and no meaning for an absent member on an update, so an explicit `false` is the one request that disables the
   * insights whichever way an absent member reads.
   */
  readonly qBusinessInsightsEnabled?: boolean;
  /**
   * The prompt that steers answers, at most 5000 characters (the CustomInstructions page; the generated model says 10000). In
   * the API request this is a sibling of `Topic`, not a member of `TopicDetails`; an SDK that drops unknown members would
   * otherwise create the topic without it and report success. An empty string is the explicit clear of a deployed prompt: the
   * update request and the template both write `{ CustomInstructionsString: "" }` (the API and the registry schema set no
   * minimum, and a template serves stack updates, so it is the only way a stack can clear the prompt), while the create request
   * writes nothing for it (there is nothing deployed to clear). On the cfq route only the template clears a prompt: `cfq synth`
   * writes the create request alone, and `cfq plan` projects the update request from that file, so `cfq apply` sends an empty
   * prompt on neither step. When the prop is absent no request and no template writes the member (an update that wrote an empty
   * `CustomInstructionsString` would be rejected by a CLI whose model predates the member). The UpdateTopic page
   * states no meaning for an absent member, so removing the prop from a deployed topic leaves the old prompt in place as the
   * service keeps it; clearing it takes `""` in the template.
   */
  readonly customInstructions?: string;
  /**
   * Create only. At most one arn: the CreateTopic page says FolderArns: "Maximum number of 1 item"
   * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateTopic.html; the CloudFormation page says 0 to 20, and
   * the stricter bound is the one the CLI request goes through). An empty list or an empty entry is refused.
   */
  readonly folderArns?: string[];
}

// The service's TopicId pattern (CreateTopic page): letters, digits, `-`, `_`, `.` and `+`, at most 256 characters. The message
// quotes the pattern as the page spells it.
const TOPIC_ID = /^[A-Za-z0-9_.+-]*$/;

/** `arn` with the `{{account}}` and `{{region}}` placeholders replaced by the identity members the app has. */
function fillIdentity(arn: string, identity: AppIdentity | undefined): string {
  let out = arn;
  if (identity?.awsAccountId !== undefined) {
    out = out.split('{{account}}').join(identity.awsAccountId);
  }
  if (identity?.region !== undefined) {
    out = out.split('{{region}}').join(identity.region);
  }
  return out;
}

/**
 * Whether two arns name the same data set: equal once the placeholders the app's identity can fill are filled, or, when either
 * still carries a `{{account}}` / `{{region}}` placeholder (an app built with no or a partial identity writes them where the
 * missing members go, so the real arn a user writes differs from the construct's), two QuickSight arns with the same trailing
 * `dataset/<id>` segment. The region and account fields are compared too wherever both arns hold a literal (a field written as
 * a token or a placeholder is not known to differ): under a partial identity the member the identity knows is a literal in the
 * construct's arn, so the same id in another account or region is another data set. Two plain arns that differ in any field
 * differ.
 */
function sameDataSetArn(given: unknown, own: string, identity: AppIdentity | undefined): boolean {
  if (given === own) {
    return true;
  }
  if (typeof given !== 'string') {
    return false;
  }
  const a = fillIdentity(given, identity);
  const b = fillIdentity(own, identity);
  if (a === b) {
    return true;
  }
  if (!(hasIdentityPlaceholder(a) || hasIdentityPlaceholder(b))) {
    return false;
  }
  const quickSight = /^arn:[^:]+:quicksight:/;
  if (!quickSight.test(a) || !quickSight.test(b)) {
    return false;
  }
  if (!knownFieldsAgree(a, b)) {
    return false;
  }
  const id = trailingResourceId(a, 'dataset');
  return id !== undefined && id === trailingResourceId(b, 'dataset');
}

/** An entry with its metadata deep-copied (the reference to the DataSet construct is kept: it is a construct, not data). */
function copyEntry(d: TopicDataSet): TopicDataSet {
  return { ...d, metadata: structuredClone(d.metadata) };
}

export class Topic extends QuickSightResource {
  public static readonly USER_EXPERIENCE_VERSIONS: string[] = Object.freeze(
    Object.values(TopicUserExperienceVersion),
  ) as string[];

  public readonly name: string;
  /**
   * The TopicDataSet list as checked at construction, a fresh copy on every read: a change to the returned array, to an entry or
   * to its metadata moves nothing the topic renders or edges it reads. A `dataSetArn` whose trailing `dataset/<id>` names a
   * DataSet of the same app is refused at synth with `InAppDataSetArnError` (the member path `dataSets[<i>].dataSetArn`), because
   * a hand-written arn adds no dependsOn edge and the plan could create the topic before its dataset; `dataSet:` is the remedy.
   * The constructor has no such check.
   */
  public get dataSets(): TopicDataSet[] {
    return this.checked.dataSets.map(copyEntry);
  }

  /**
   * The values the constructor checked, kept here and rendered from, so a caller that changes the props object (or the
   * `folderArns` array) after construction changes nothing: every check ran on these values.
   */
  private readonly checked: {
    readonly dataSets: readonly TopicDataSet[];
    readonly description: string | undefined;
    readonly userExperienceVersion: string;
    readonly qBusinessInsightsEnabled: boolean;
    readonly customInstructions: string | undefined;
    readonly folderArns: readonly string[] | undefined;
  };

  constructor(scope: Construct, id: string, props: TopicProps) {
    super(scope, id, ResourceType.TOPIC, props);
    // Every refusal goes through `_refuse`, so a refused construction leaves no node in the tree.
    const p = this.node.path;
    if (!TOPIC_ID.test(this.resourceId) || this.resourceId.length > 256) {
      this._refuse(
        new Error(
          `${p}: resourceId "${this.resourceId}" must match ^[A-Za-z0-9-_.\\+]*$ and be at most 256 characters`,
        ),
      );
    }
    // The bounds are the TopicDetails page's (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_TopicDetails.html)
    // and the CustomInstructions page's (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CustomInstructions.html).
    // Only `undefined` is absent: a `null` or a value of another type is refused by name.
    if (typeof props.name !== 'string' || props.name.length < 1 || charLength(props.name) > 128) {
      this._refuse(new Error(`${p}: name must be 1 to 128 characters`));
    }
    const description = props.description as unknown;
    if (
      description !== undefined &&
      (typeof description !== 'string' || charLength(description) > 256)
    ) {
      this._refuse(new Error(`${p}: description must be a string of at most 256 characters`));
    }
    const instructions = props.customInstructions as unknown;
    if (
      instructions !== undefined &&
      (typeof instructions !== 'string' || charLength(instructions) > 5000)
    ) {
      this._refuse(
        new Error(`${p}: customInstructions must be a string of at most 5000 characters`),
      );
    }
    const version =
      props.userExperienceVersion === undefined
        ? TopicUserExperienceVersion.NEW_READER_EXPERIENCE
        : (props.userExperienceVersion as unknown);
    if (typeof version !== 'string' || !Topic.USER_EXPERIENCE_VERSIONS.includes(version)) {
      this._refuse(
        new Error(
          `${p}: userExperienceVersion must be ${Topic.USER_EXPERIENCE_VERSIONS.join(' or ')}, got "${String(version)}"`,
        ),
      );
    }
    const insights = props.qBusinessInsightsEnabled as unknown;
    if (insights !== undefined && typeof insights !== 'boolean') {
      this._refuse(new Error(`${p}: qBusinessInsightsEnabled must be true or false`));
    }
    // The CreateTopic page says FolderArns: "Maximum number of 1 item"
    // (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateTopic.html).
    this._refuseOptionalArray('folderArns', props.folderArns, 1, 'folder arn');
    const entries = props.dataSets as unknown;
    if (!Array.isArray(entries)) {
      this._refuse(new Error(`${p}: dataSets must be an array of TopicDataSet entries`));
    }
    // The identity the arns are compared under: the app's, or none when the tree root is no QuickSightApp (the last statement
    // then names the foreign root).
    let identity: AppIdentity | undefined;
    try {
      identity = this.app.identity;
    } catch {
      identity = undefined;
    }
    (entries as TopicDataSet[]).forEach((d, i) => {
      const entry = d as unknown;
      if (entry === null || typeof entry !== 'object') {
        this._refuse(
          new Error(
            `${p}: dataSets[${i}]: an entry must be an object with exactly one of dataSet or dataSetArn and a metadata struct`,
          ),
        );
      }
      // Only `undefined` is absent: a `null`, a non-resource and a resource of another type (a Theme of this very app) are each
      // refused by name, where the reference's arn would be written as a DatasetArn or a member read would throw.
      if (
        d.dataSet !== undefined &&
        (!QuickSightResource.isQuickSightResource(d.dataSet) ||
          d.dataSet.resourceType !== ResourceType.DATA_SET)
      ) {
        this._refuse(new Error(`${p}: dataSets[${i}]: dataSet must be a DataSet construct`));
      }
      if ((d.dataSet === undefined) === (d.dataSetArn === undefined)) {
        this._refuse(
          new Error(`${p}: dataSets[${i}]: exactly one of dataSet or dataSetArn is required`),
        );
      }
      const metadata = d.metadata as unknown;
      if (metadata === null || typeof metadata !== 'object') {
        this._refuse(new Error(`${p}: dataSets[${i}]: metadata is required`));
      }
      // The metadata is copied below and rendered as JSON, so it must be plain JSON: a function or a symbol would fail the copy
      // with a DataCloneError that leaves this node in the tree, and a class instance would be flattened past the rule that every
      // rendering applies. The check runs here, inside the refusal path, so none of that can happen.
      try {
        requirePlainJson(`${p}: dataSets[${i}].metadata`, metadata);
      } catch (error) {
        this._refuse(error);
      }
      if (
        d.dataSetArn !== undefined &&
        (typeof d.dataSetArn !== 'string' || d.dataSetArn.length === 0)
      ) {
        this._refuse(
          new Error(
            `${p}: dataSets[${i}]: dataSetArn must not be empty; give an arn or use dataSet:`,
          ),
        );
      }
      // A placeholder arn is a definition resource's: nothing resolves it for a Topic, so it would reach the request as written.
      if (d.dataSetArn !== undefined && d.dataSetArn.startsWith(DATASET_PLACEHOLDER_PREFIX)) {
        this._refuse(
          new Error(
            `${p}: dataSets[${i}]: dataSetArn must be a real arn, not the dataset placeholder ${d.dataSetArn}; bind a DataSet with dataSet:`,
          ),
        );
      }
      // The reference's arn is compared only for a resource of this tree: a DataSet of another app, or under a root that is no
      // QuickSightApp, is left to the last statement, which names the foreign root.
      let arn: string | undefined = d.dataSetArn;
      if (d.dataSet !== undefined && d.dataSet.node.root === this.node.root) {
        try {
          arn = d.dataSet.arn;
        } catch (error) {
          this._refuse(error);
        }
      }
      if (
        arn !== undefined &&
        d.metadata.datasetArn !== undefined &&
        !sameDataSetArn(d.metadata.datasetArn, arn, identity)
      ) {
        this._refuse(
          new Error(
            `${p}: dataSets[${i}]: metadata.datasetArn "${d.metadata.datasetArn}" conflicts with the referenced dataset; omit it or set it to the data set's arn`,
          ),
        );
      }
    });
    this.name = props.name;
    // One copy of every entry and its metadata is kept: it is what is rendered and what the edges are read from, so a caller's later
    // change to the props (or to a metadata object shared with another topic) moves nothing. The public `dataSets` hands out a
    // fresh copy of it on every read, so a change to what a reader got moves nothing either.
    this.checked = {
      dataSets: props.dataSets.map(copyEntry),
      description: props.description,
      userExperienceVersion: version as string,
      qBusinessInsightsEnabled: props.qBusinessInsightsEnabled ?? true,
      customInstructions: props.customInstructions,
      folderArns: props.folderArns === undefined ? undefined : [...props.folderArns],
    };
    // Every concrete constructor ends with the base's _assertSameAppOrRefuse(), which judges referencedResources() (this class's
    // override, read from the field just set), so a TopicDataSet.dataSet of another QuickSightApp is refused here with the
    // base's one foreign-app text.
    this._assertSameAppOrRefuse();
  }

  /** The `TopicDetails` body, flattened, in the API spelling. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  public toDefinition(): { [key: string]: any } {
    return toApiJson(this.details()) as { [key: string]: unknown };
  }

  protected arnKind(): string {
    return 'topic';
  }

  protected idFieldName(): string {
    return 'TopicId';
  }

  /**
   * @internal CreateTopic takes no Permissions (the API page lists none); the grants go through the separate
   * UpdateTopicPermissions request, `toPermissionsCliInput()`.
   */
  protected _acceptsInlinePermissions(): boolean {
    return false;
  }

  /** The base's edges plus every TopicDataSet.dataSet, read from the field the constructor set. */
  protected referencedResources(): QuickSightResource[] {
    return [
      ...super.referencedResources(),
      ...(this.checked?.dataSets ?? []).flatMap((d) => (d.dataSet ? [d.dataSet] : [])),
    ];
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected requestBody(operation: CliOperation): { [key: string]: any } {
    // The API-side pass nests TopicDetails under `Topic` from the generated table and leaves CustomInstructions beside it.
    return toApiBody('Topic', this.model(operation));
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected cfnProperties(): { [key: string]: any } {
    // CloudFormation flattens TopicDetails into the resource, so the same model is serialized with no nest, and it has no
    // Permissions. The template serves stack updates too, so an empty customInstructions stays in it (the registry schema allows
    // an empty string): it is the only way a template can clear a deployed prompt.
    const model = this.model(CliOperation.CREATE);
    if (this.checked.customInstructions === '') {
      model.customInstructions = { customInstructionsString: '' };
    }
    return toApiJson(model) as { [key: string]: unknown };
  }

  /** The TopicDetails members in the camelCase model spelling, from the values the constructor checked. */
  private details(): { [key: string]: unknown } {
    return {
      name: this.name,
      description: this.checked.description,
      userExperienceVersion: this.checked.userExperienceVersion,
      configOptions: { qBusinessInsightsEnabled: this.checked.qBusinessInsightsEnabled },
      // The arn written is always the reference's own; an arn in the metadata was only checked against it.
      dataSets: this.checked.dataSets.map((d) => ({
        ...d.metadata,
        datasetArn: d.dataSet ? d.dataSet.arn : d.dataSetArn,
      })),
    };
  }

  /** The whole camelCase model: TopicDetails, the sibling CustomInstructions, and FolderArns on a create. */
  private model(operation: CliOperation): { [key: string]: unknown } {
    const model: { [key: string]: unknown } = { ...this.details() };
    // An empty string is the explicit clear: an update request writes it, and a create request has nothing deployed to clear, so it
    // writes nothing (the template keeps it, see cfnProperties()).
    const instructions = this.checked.customInstructions;
    if (instructions !== undefined && (instructions !== '' || operation === CliOperation.UPDATE)) {
      model.customInstructions = { customInstructionsString: instructions };
    }
    if (operation === CliOperation.CREATE && this.checked.folderArns) {
      model.folderArns = [...this.checked.folderArns];
    }
    return model;
  }
}
