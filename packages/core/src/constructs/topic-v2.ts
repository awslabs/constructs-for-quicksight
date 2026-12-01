// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { Construct } from 'constructs';
import type { DataSetRelation } from '../generated';
import { DATASET_PLACEHOLDER_PREFIX } from './arn';
import type { DataSet } from './data-set';
import { charLength, CliOperation, QuickSightResource, ResourceType } from './resource';
import type { QuickSightResourceProps } from './resource';
import { toApiBody, toApiJson } from './serialize';

/**
 * One data set of a TopicV2, written as a `TopicV2DataSetReference`
 * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_TopicV2DataSetReference.html).
 */
export interface TopicV2DataSet {
  /** Exactly one of `dataSet` and `dataSetArn`. A `dataSet` adds a `dependsOn` edge, so the data set is created first. */
  readonly dataSet?: DataSet;
  /**
   * The data set by arn, written as given. An arn that names a DataSet of this app is refused at synth (`QuickSightStack` runs no
   * such check): bind it with `dataSet`.
   */
  readonly dataSetArn?: string;
  /** At most 256 characters (the TopicV2DataSetReference page). Left out of the request when absent. */
  readonly dataSetName?: string;
}

export interface TopicV2Props extends QuickSightResourceProps {
  /**
   * Display name, 1 to 128 characters. The CreateTopicV2 and UpdateTopicV2 pages mark `Topic.Name` required
   * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_TopicV2Details.html), where the CloudFormation registry schema
   * lists no required property, so a topic with no name is refused here and not at deploy time.
   */
  readonly name: string;
  /** At most 256 characters (the TopicV2Details page). */
  readonly description?: string;
  /**
   * The prompt that steers answers, at most 5000 characters. The CustomInstructions page of the API reference states a larger
   * maximum, 50000 (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CustomInstructions.html); the registry schema
   * for TopicV2 states 5000, and the constructor refuses a longer string. In the API request this is a sibling of `Topic`, not a
   * member of `TopicV2Details`. When the prop is given, it is written as
   * `CustomInstructions.CustomInstructionsString` in the create request, the update request and the template. An empty string is
   * the exception on the create request, which leaves it out: the CustomInstructions page states a maximum of 50000 and no
   * minimum, no page cited says that CreateTopicV2 accepts an empty prompt, and a create has nothing deployed to clear, so the
   * request that is sent carries nothing the pages do not show to be accepted (a Topic leaves an empty prompt out of its create
   * request too). The update request and the template keep it, but `cfq plan` projects its update step from the create request,
   * so `cfq apply` sends an empty prompt on neither step; the template is the one rendering that carries it through. When the
   * prop is absent, no request and no template writes the member. The UpdateTopicV2 page states no meaning for an absent member and none for an empty string, so neither removing the
   * prop nor an empty string is promised to clear a deployed prompt.
   */
  readonly customInstructions?: string;
  /**
   * The data sets the topic answers from, 1 or more (the page and the registry schema both set a minimum of 1, so an empty list
   * is refused; omit the prop for a topic with none). The registry schema allows at most 32 entries, where the TopicV2Details
   * page allows 100, and the constructor refuses more than 32.
   */
  readonly dataSets?: TopicV2DataSet[];
  /**
   * Relations between the topic's data sets, written as given after the checks: each side needs `dataSetArn` and 1 to 5
   * `columnNames` (the TopicV2DataSetRelationEndpoint page), and each `dataSetArn` must equal, character for character, the arn
   * that one of the `dataSets` entries renders: `dataSet.arn` for an entry given with `dataSet`, the string as written for one
   * given with `dataSetArn`. An endpoint that no entry lists is refused at construction, and so is any relation on a topic with
   * no `dataSets` (the class doc gives the reason). An arn adds no `dependsOn` edge: the entries given with `dataSet` order the
   * plan. The registry schema allows at most 32 relations, where the TopicV2Details page allows 100, and the constructor refuses
   * more than 32. An empty list is written as given: the registry schema's minimum is 0 and the page states none. What
   * UpdateTopicV2 does with an empty list on a topic that has relations is not measured.
   */
  readonly dataSetRelations?: DataSetRelation[];
  /**
   * Create only, and write-only in the registry schema: written on the create request and in the template, never on the update
   * request, and never read back. At most one arn: the CreateTopicV2 page says FolderArns: "Maximum number of 1 item"
   * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateTopicV2.html; the CloudFormation page says 0 to 20,
   * and the stricter bound is the one the CLI request goes through). An empty list or an empty entry is refused. The arns are
   * plain data, as in DataSet and DataSource: the arn of a Folder in this app adds no `dependsOn` edge and is not refused, so the
   * order in which that folder and this topic are created is the caller's concern. Editing it on a topic that is already deployed
   * does not work: CloudFormation cannot carry out the replacement it asks for, and `cfq apply` never sends it on an update (see
   * the class doc).
   */
  readonly folderArns?: string[];
}

// The service's TopicId pattern (CreateTopicV2 page): letters, digits, `-`, `_`, `.` and `+`, at most 256 characters. The message
// quotes the pattern as the page spells it.
const TOPIC_ID = /^[A-Za-z0-9_.+-]*$/;

/**
 * A topic for the semantic-view experience: `AWS::QuickSight::TopicV2`, created by CreateTopicV2 and updated by UpdateTopicV2.
 *
 * - Both requests nest `Name`, `Description`, `DataSets` and `DataSetRelations` under `Topic` and leave `CustomInstructions`
 *   beside it (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateTopicV2.html and
 *   API_UpdateTopicV2.html); the template keeps them all flat, as CloudFormation spells the resource. The nest comes from the
 *   generated reshape table, as for a Topic. UpdateTopicV2 also takes a `PublishOption` (`DRAFT` or `PUBLISH`) that the
 *   CloudFormation schema has no member for; this class does not write it. The UpdateTopicV2 page describes it only as "The
 *   publish option for the topic that you want to update.", lists `DRAFT | PUBLISH` and marks it "Required: No"
 *   (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_UpdateTopicV2.html); it states no default and no meaning for
 *   an absent member, so whether an update without it publishes the topic or keeps a draft is not documented.
 * - `TopicId`, `Tags`, `FolderArns` and `AwsAccountId` are create-only in the registry schema. The create request also leaves
 *   `Tags` and `FolderArns` beside `Topic`; the update request carries neither.
 * - Editing `tags` or `folderArns` on a topic that is already deployed does not work. The CloudFormation page lists both as
 *   "Update requires: Replacement"
 *   (https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-quicksight-topicv2.html), and
 *   CloudFormation documents that "You can't perform an update that causes a custom-named resource to be replaced. If you must
 *   replace the resource, specify a new name."
 *   (https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-properties-name.html). The template names this
 *   topic by its TopicId and the edit leaves that name as it was, so a stack update cannot deploy the edit; give the topic a new
 *   `resourceId` to change either one. `cfq apply` sends both only when it creates the topic: its update request has no such
 *   member, so the same edit on an existing topic is not applied and raises no error.
 * - A relation joins data sets that the topic lists. The TopicV2Details page describes `DataSetRelations` as "The relations
 *   between the data sets that the topic is associated with." and `DataSets` as "The data sets that the topic is associated
 *   with." (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_TopicV2Details.html). That page and the
 *   TopicV2DataSetRelationEndpoint page state no membership rule and do not say whether the service accepts an endpoint outside
 *   the topic's data sets; that acceptance is not measured. The constructor holds to the sentence: each endpoint must equal the
 *   arn that one of the `dataSets` entries renders, so an endpoint that no entry lists, and any relation on a topic with no
 *   `dataSets`, is refused at construction. The check is in the constructor and not in `synth()` because `QuickSightStack` never
 *   calls `synth()`, and the match is exact because the CDK adapter rewrites an arn to its `Fn::GetAtt` by the same exact match.
 *   An endpoint that names a DataSet of this app is therefore the arn of a `dataSet` entry, which orders that data set first, or
 *   of a hand-written `dataSetArn` entry, which `synth()` refuses.
 * - CreateTopicV2 accepts no `Permissions`, so the create request has none and the grants are one separate request,
 *   `toPermissionsCliInput()`, which is UpdateTopicPermissionsV2
 *   (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_UpdateTopicPermissionsV2.html). The CloudFormation resource
 *   does have a `Permissions` property, so the template carries the grants.
 * - The arn is `arn:<partition>:quicksight:<region>:<account>:topic/<TopicId>`. The Service Authorization Reference lists one
 *   topic resource type with that format and maps CreateTopicV2 and UpdateTopicPermissionsV2 to the same IAM actions as
 *   CreateTopic and UpdateTopicPermissions (https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonquicksight.html).
 *   No API page or CloudFormation page shows an example `Arn`, so the segment is read from that table and is not
 *   checked against a returned arn.
 */
export class TopicV2 extends QuickSightResource {
  public readonly name: string;

  /**
   * The TopicV2DataSet list as checked at construction, a fresh copy on every read (empty when the prop was omitted): a change
   * to the returned array or to an entry moves nothing the topic renders or edges it reads. A `dataSetArn` whose trailing
   * `dataset/<id>` names a DataSet of the same app is refused at synth with `InAppDataSetArnError` (the member path
   * `dataSets[<i>].dataSetArn`), because a hand-written arn adds no dependsOn edge and the plan could create the topic before its
   * data set; `dataSet:` is the remedy. The constructor has no such check.
   */
  public get dataSets(): TopicV2DataSet[] {
    return (this.checked.dataSets ?? []).map((d) => ({ ...d }));
  }

  /**
   * The values the constructor checked, kept here and rendered from, so a caller that changes the props object (or the
   * `folderArns` array, or a relation) after construction changes nothing: every check ran on these values.
   */
  private readonly checked: {
    readonly description: string | undefined;
    readonly customInstructions: string | undefined;
    readonly dataSets: readonly TopicV2DataSet[] | undefined;
    readonly dataSetRelations: readonly DataSetRelation[] | undefined;
    readonly folderArns: readonly string[] | undefined;
  };

  constructor(scope: Construct, id: string, props: TopicV2Props) {
    super(scope, id, ResourceType.TOPIC_V2, props);
    // Every refusal goes through `_refuse`, so a refused construction leaves no node in the tree.
    const p = this.node.path;
    if (!TOPIC_ID.test(this.resourceId) || this.resourceId.length > 256) {
      this._refuse(
        new Error(
          `${p}: resourceId "${this.resourceId}" must match ^[A-Za-z0-9-_.\\+]*$ and be at most 256 characters`,
        ),
      );
    }
    // Every prop this class declares is read from `props` ONCE, here, and every check and the stored copy use what was read: a prop
    // that is a getter, or an entry whose members are prototype getters, is held to what it returned, and no later read can move
    // what was checked. The props of QuickSightResourceProps are the base constructor's, which reads `resourceId` more than once.
    const given = this.readProps(props);
    // The bounds are the TopicV2Details page's (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_TopicV2Details.html).
    // Only `undefined` is absent: a `null` or a value of another type is refused by name.
    const name = given.name;
    if (typeof name !== 'string' || name.length < 1 || charLength(name) > 128) {
      this._refuse(new Error(`${p}: name must be 1 to 128 characters`));
    }
    const description = given.description;
    if (
      description !== undefined &&
      (typeof description !== 'string' || charLength(description) > 256)
    ) {
      this._refuse(new Error(`${p}: description must be a string of at most 256 characters`));
    }
    const instructions = given.customInstructions;
    if (
      instructions !== undefined &&
      (typeof instructions !== 'string' || charLength(instructions) > 5000)
    ) {
      this._refuse(
        new Error(`${p}: customInstructions must be a string of at most 5000 characters`),
      );
    }
    // The CreateTopicV2 page says FolderArns: "Maximum number of 1 item"
    // (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateTopicV2.html). An array is copied before it is checked,
    // so the check and the stored list read each element once.
    const folderArns = Array.isArray(given.folderArns)
      ? [...(given.folderArns as unknown[])]
      : given.folderArns;
    this._refuseOptionalArray('folderArns', folderArns, 1, 'folder arn');
    const entries = given.dataSets;
    let dataSets: TopicV2DataSet[] | undefined;
    if (entries !== undefined) {
      // 1 to 32 entries, the registry schema's bounds (aws-quicksight-topicv2.json, DataSets; the TopicV2Details page allows up to
      // 100): checked here and not left to synth, because QuickSightStack never calls synth().
      if (!Array.isArray(entries)) {
        this._refuse(new Error(`${p}: dataSets must be an array of TopicV2DataSet entries`));
      } else if (entries.length === 0) {
        this._refuse(
          new Error(`${p}: dataSets must not be empty; give at least one data set or omit it`),
        );
      } else if (entries.length > 32) {
        this._refuse(
          new Error(`${p}: dataSets must hold at most 32 data sets, got ${entries.length}`),
        );
      }
      // One copy of every entry is built, from the members read once, and checked: it is what is rendered, what the edges are read
      // from and the list the relation endpoints are judged against. The public `dataSets` hands out a fresh copy of it per read.
      // `Array.from` visits an empty slot of a sparse array as `undefined`, which the entry check refuses by name.
      dataSets = Array.from(entries as unknown[], (entry, i) => this.copiedDataSet(entry, i));
    }
    const relations = this.checkedRelations(given.dataSetRelations);
    this.refuseUnlistedEndpoints(dataSets, relations);
    this.name = name as string;
    this.checked = {
      description: description as string | undefined,
      customInstructions: instructions as string | undefined,
      dataSets,
      dataSetRelations: relations,
      folderArns: folderArns as string[] | undefined,
    };
    // Every concrete constructor ends with the base's _assertSameAppOrRefuse(), which judges referencedResources() (this class's
    // override, read from the field just set), so a TopicV2DataSet.dataSet of another QuickSightApp is refused here with the
    // base's one foreign-app text.
    this._assertSameAppOrRefuse();
  }

  /** The `TopicV2Details` body in the API spelling: Name, Description, DataSets and DataSetRelations, flat. */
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
   * @internal CreateTopicV2 takes no Permissions (the API page lists none); the grants go through the separate
   * UpdateTopicPermissionsV2 request, `toPermissionsCliInput()`. The template is the other rendering: the CloudFormation
   * resource has a `Permissions` property, so `cfnProperties()` writes the grants itself.
   */
  protected _acceptsInlinePermissions(): boolean {
    return false;
  }

  /** The base's edges plus every TopicV2DataSet.dataSet, read from the field the constructor set. */
  protected referencedResources(): QuickSightResource[] {
    return [
      ...super.referencedResources(),
      ...(this.checked?.dataSets ?? []).flatMap((d) => (d.dataSet ? [d.dataSet] : [])),
    ];
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected requestBody(operation: CliOperation): { [key: string]: any } {
    // The API-side pass nests TopicV2Details under `Topic` from the generated table and leaves CustomInstructions and FolderArns
    // beside it.
    return toApiBody('TopicV2', this.model(operation));
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected cfnProperties(): { [key: string]: any } {
    // CloudFormation flattens TopicV2Details into the resource, so the same model is serialized with no nest. The resource has a
    // Permissions property, which the base leaves out because the create request has none. The template serves stack updates too
    // and the registry schema sets no minimum on the prompt, so an empty prompt stays in it though the create request leaves it out.
    const model = this.model(CliOperation.CREATE);
    if (this.checked.customInstructions === '') {
      model.customInstructions = { customInstructionsString: '' };
    }
    const body = toApiJson(model) as { [key: string]: unknown };
    if (this.permissions.length > 0) {
      body.Permissions = toApiJson(this.permissions);
    }
    return body;
  }

  /**
   * Every prop this class declares, read once and in one place, through `_refuse`: a getter that throws is refused with its own
   * error and leaves no node, and a getter that answers differently on a second read changes nothing, because nothing reads it
   * again. The props of QuickSightResourceProps are the base constructor's to read.
   */
  private readProps(
    props: TopicV2Props,
  ): Record<
    'name' | 'description' | 'customInstructions' | 'dataSets' | 'dataSetRelations' | 'folderArns',
    unknown
  > {
    try {
      return {
        name: props.name,
        description: props.description,
        customInstructions: props.customInstructions,
        dataSets: props.dataSets,
        dataSetRelations: props.dataSetRelations,
        folderArns: props.folderArns,
      };
    } catch (error) {
      return this._refuse(error);
    }
  }

  /**
   * One `dataSets` entry as a fresh `{ dataSet, dataSetArn, dataSetName }`: each member is read from the caller's object once,
   * the copy is what is checked and the copy is what the topic stores, so an entry whose members are getters (a class instance
   * with prototype accessors, say) is held to what they returned, where a spread of the entry would keep none of them. Every
   * refusal goes through `_refuse`, a getter that throws included.
   */
  private copiedDataSet(entry: unknown, i: number): TopicV2DataSet {
    const p = this.node.path;
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      this._refuse(
        new Error(
          `${p}: dataSets[${i}]: an entry must be an object with exactly one of dataSet or dataSetArn`,
        ),
      );
    }
    const given = entry as TopicV2DataSet;
    let d: TopicV2DataSet;
    try {
      d = { dataSet: given.dataSet, dataSetArn: given.dataSetArn, dataSetName: given.dataSetName };
    } catch (error) {
      return this._refuse(error);
    }
    // Only `undefined` is absent: a `null`, a non-resource and a resource of another type (a Theme of this very app) are each
    // refused by name, where the reference's arn would be written as a DataSetArn or a member read would throw.
    if (
      d.dataSet !== undefined &&
      (!QuickSightResource.isQuickSightResource(d.dataSet) ||
        d.dataSet.resourceType !== ResourceType.DATA_SET)
    ) {
      this._refuse(new Error(`${p}: dataSets[${i}]: dataSet must be a DataSet construct`));
    }
    const arn = d.dataSetArn as unknown;
    if (arn !== undefined && typeof arn !== 'string') {
      this._refuse(new Error(`${p}: dataSets[${i}]: dataSetArn must be a string`));
    }
    if ((d.dataSet === undefined) === (d.dataSetArn === undefined)) {
      this._refuse(
        new Error(`${p}: dataSets[${i}]: exactly one of dataSet or dataSetArn is required`),
      );
    }
    if (d.dataSetArn !== undefined && d.dataSetArn.length === 0) {
      this._refuse(
        new Error(
          `${p}: dataSets[${i}]: dataSetArn must not be empty; give an arn or use dataSet:`,
        ),
      );
    }
    // A placeholder arn is a definition resource's: nothing resolves it for a TopicV2, so it would reach the request as written.
    if (d.dataSetArn !== undefined && d.dataSetArn.startsWith(DATASET_PLACEHOLDER_PREFIX)) {
      this._refuse(
        new Error(
          `${p}: dataSets[${i}]: dataSetArn must be a real arn, not the dataset placeholder ${d.dataSetArn}; bind a DataSet with dataSet:`,
        ),
      );
    }
    const name = d.dataSetName as unknown;
    if (name !== undefined && (typeof name !== 'string' || charLength(name) > 256)) {
      this._refuse(
        new Error(`${p}: dataSets[${i}]: dataSetName must be a string of at most 256 characters`),
      );
    }
    return d;
  }

  /**
   * The relations as a deep copy, after the count and shape checks. The copy is taken first (`_snapshot` holds the value to
   * the one plain-data rule every rendering applies), so no check below reads a getter, a class instance or a cycle.
   */
  private checkedRelations(value: unknown): DataSetRelation[] | undefined {
    if (value === undefined) {
      return undefined;
    }
    const p = this.node.path;
    if (!Array.isArray(value)) {
      this._refuse(new Error(`${p}: dataSetRelations must be an array of DataSetRelation entries`));
    }
    const copy = this._snapshot('dataSetRelations', value) as unknown[];
    // At most 32 relations, the registry schema's bound (aws-quicksight-topicv2.json, DataSetRelations; the TopicV2Details page
    // allows up to 100): checked here and not left to synth, because QuickSightStack never calls synth().
    if (copy.length > 32) {
      this._refuse(
        new Error(`${p}: dataSetRelations must hold at most 32 relations, got ${copy.length}`),
      );
    }
    const isObject = (x: unknown): x is Record<string, unknown> =>
      x !== null && typeof x === 'object' && !Array.isArray(x);
    copy.forEach((relation, i) => {
      if (!isObject(relation)) {
        this._refuse(
          new Error(`${p}: dataSetRelations[${i}] must be an object with left and right`),
        );
      }
      for (const side of ['left', 'right']) {
        const at = `${p}: dataSetRelations[${i}].${side}`;
        const endpoint = (relation as Record<string, unknown>)[side];
        if (!isObject(endpoint)) {
          this._refuse(new Error(`${at} must be an object with columnNames and dataSetArn`));
        }
        const names = (endpoint as Record<string, unknown>).columnNames;
        if (
          !Array.isArray(names) ||
          names.length < 1 ||
          names.length > 5 ||
          names.some((n) => typeof n !== 'string')
        ) {
          this._refuse(new Error(`${at}.columnNames must be an array of 1 to 5 strings`));
        }
        const arn = (endpoint as Record<string, unknown>).dataSetArn;
        if (typeof arn !== 'string' || arn.length === 0) {
          this._refuse(new Error(`${at}.dataSetArn must be a non-empty string`));
        } else if (arn.startsWith(DATASET_PLACEHOLDER_PREFIX)) {
          this._refuse(
            new Error(
              `${at}.dataSetArn must be a real arn, not the dataset placeholder ${arn}; use the arn of the DataSet (dataSet.arn)`,
            ),
          );
        }
      }
    });
    return copy as unknown as DataSetRelation[];
  }

  /**
   * Judges every relation endpoint against the entries of `dataSets`: the endpoint's arn must equal the arn one of them renders
   * (`dataSet.arn` for a `dataSet`, the string as given for a `dataSetArn`), so a relation joins data sets the topic lists (the
   * class doc has the reason and the source). Runs after the shape checks of both lists. A DataSet of another construct tree has no
   * arn read here: the constructor's last statement refuses it with the one foreign-app text, so that text wins over this one. A
   * DataSet of this tree whose arn cannot be read (a root that is no QuickSightApp) is refused with the getter's own text.
   */
  private refuseUnlistedEndpoints(
    dataSets: readonly TopicV2DataSet[] | undefined,
    relations: readonly DataSetRelation[] | undefined,
  ): void {
    if (relations === undefined || relations.length === 0) {
      return;
    }
    const listed = new Set<string>();
    for (const d of dataSets ?? []) {
      if (d.dataSet === undefined) {
        listed.add(d.dataSetArn as string);
      } else if (d.dataSet.node.root !== this.node.root) {
        return;
      } else {
        try {
          listed.add(d.dataSet.arn);
        } catch (error) {
          this._refuse(error);
        }
      }
    }
    const remedy =
      listed.size === 0
        ? 'the topic lists no data sets, so add the data set to dataSets or remove the relation'
        : 'list that data set in dataSets (dataSet: or dataSetArn:) or remove the relation';
    for (const [i, relation] of relations.entries()) {
      for (const side of ['left', 'right'] as const) {
        const arn = relation[side].dataSetArn;
        if (!listed.has(arn)) {
          this._refuse(
            new Error(
              `${this.node.path}: dataSetRelations[${i}].${side}.dataSetArn "${arn}" is not the arn of a data set in dataSets; ${remedy}`,
            ),
          );
        }
      }
    }
  }

  /** The TopicV2Details members in the camelCase model spelling, from the values the constructor checked. */
  private details(): { [key: string]: unknown } {
    return {
      name: this.name,
      description: this.checked.description,
      // The arn written is the reference's own; a `dataSet:` is read here, so a placeholder identity is filled as for any arn.
      dataSets: this.checked.dataSets?.map((d) => ({
        dataSetArn: d.dataSet ? d.dataSet.arn : d.dataSetArn,
        dataSetName: d.dataSetName,
      })),
      dataSetRelations: this.checked.dataSetRelations,
    };
  }

  /** The whole camelCase model: TopicV2Details, the sibling CustomInstructions, and FolderArns on a create. */
  private model(operation: CliOperation): { [key: string]: unknown } {
    const model: { [key: string]: unknown } = { ...this.details() };
    // An empty prompt is written on an update and left out of a create request: no page cited says CreateTopicV2 accepts an empty
    // CustomInstructionsString (the CustomInstructions page states a maximum and no minimum), and a create has nothing deployed
    // to clear. A Topic leaves it out of a create request for the same reason (the template keeps it, see cfnProperties()).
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
