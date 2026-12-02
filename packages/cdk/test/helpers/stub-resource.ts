// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { Construct } from 'constructs';
import {
  CliOperation,
  QuickSightResource,
  ResourceType,
  type CfnResource as CoreCfnResource,
  type DataSet,
  type QuickSightResourceProps,
  type ResolvedDataSetDeclaration,
  type RuleFinding,
} from '@cfq/core';

/**
 * One resolved dataset declaration as a test states it: the identifier is already filled, as
 * `declarations()` returns it. `dataSet` is read by the adapter for its `resourceId` only.
 */
export interface StubDeclaration {
  readonly identifier: string;
  readonly dataSet?: QuickSightResource;
  readonly dataSetArn?: string;
}

export interface StubResourceProps extends QuickSightResourceProps {
  readonly resourceType: ResourceType;
  /** For example `AWS::QuickSight::DataSet`. */
  readonly cfnType: string;
  /** What `toCloudFormation().properties` returns, PascalCase. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  readonly properties: { [key: string]: any };
  /** What `toDefinition()` returns; defaults to `properties.Definition ?? {}`. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  readonly definition?: { [key: string]: any };
  /** The edges the fixture's `referencedResources()` returns; default none. */
  readonly dependencies?: QuickSightResource[];
  /**
   * What a Dashboard's or Analysis's `declarations()` returns. For a DATA_SET fixture, what its `boundParents()`
   * returns: the identifier is the source table id of a bound v3 parent. Default none.
   */
  readonly declarations?: StubDeclaration[];
}

/** The ARN kind and id field name core's classes return, by resource type. */
const KINDS: { [type in ResourceType]: { readonly arnKind: string; readonly idField: string } } = {
  [ResourceType.DATA_SOURCE]: { arnKind: 'datasource', idField: 'DataSourceId' },
  [ResourceType.DATA_SET]: { arnKind: 'dataset', idField: 'DataSetId' },
  [ResourceType.ANALYSIS]: { arnKind: 'analysis', idField: 'AnalysisId' },
  [ResourceType.DASHBOARD]: { arnKind: 'dashboard', idField: 'DashboardId' },
  [ResourceType.THEME]: { arnKind: 'theme', idField: 'ThemeId' },
  [ResourceType.TOPIC]: { arnKind: 'topic', idField: 'TopicId' },
  [ResourceType.FOLDER]: { arnKind: 'folder', idField: 'FolderId' },
  [ResourceType.REFRESH_SCHEDULE]: { arnKind: 'dataset', idField: 'DataSetId' },
  [ResourceType.TOPIC_V2]: { arnKind: 'topic', idField: 'TopicId' },
  [ResourceType.SPACE]: { arnKind: 'space', idField: 'SpaceId' },
  // The service assigns a flow's id, so a real Flow writes none; the stub names the member it never carries.
  [ResourceType.FLOW]: { arnKind: 'flow', idField: 'FlowId' },
};

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** A core resource whose every output is stated by the test. */
export class StubResource extends QuickSightResource {
  private readonly fixture: StubResourceProps;
  private readonly frozen: CoreCfnResource;

  constructor(scope: Construct, id: string, props: StubResourceProps) {
    super(scope, id, props.resourceType, props);
    this.fixture = props;
    this.frozen = deepFreeze({
      cfnType: props.cfnType,
      properties: JSON.parse(JSON.stringify(props.properties)),
    });
    // Last statement, as in every concrete core class: the base never calls it, so the
    // referencedResources() override below reads a field that is already set.
    this.assertSameApp();
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  public toDefinition(): { [key: string]: any } {
    return this.fixture.definition ?? this.fixture.properties.Definition ?? {};
  }

  /** The resolved declarations the adapter resolves dataset placeholders through. */
  public declarations(): ResolvedDataSetDeclaration[] {
    return (this.fixture.declarations ?? []).map((d) => ({
      identifier: d.identifier,
      dataSet: d.dataSet as unknown as DataSet,
      dataSetArn: d.dataSetArn,
    }));
  }

  /**
   * A DataSet's bound v3 parents: identifier is the source table id, dataSet the bound parent, dataSetArn never
   * set. The same rows as `declarations()`, so one fixture prop states either map.
   */
  public boundParents(): ResolvedDataSetDeclaration[] {
    return this.declarations();
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  public toCliInput(_op: CliOperation): { [key: string]: any } {
    return { ...this.fixture.properties };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  public toPermissionsCliInput(): { [key: string]: any } | undefined {
    return undefined;
  }

  /** The same deep-frozen object on every call, so an adapter that mutates the core's object throws. */
  public toCloudFormation(): CoreCfnResource {
    return this.frozen;
  }

  public validate(): RuleFinding[] {
    return [];
  }

  /** What core's manifest writer reads off each resource at `synth()`; the fixture has none. */
  public _synthFindings(): RuleFinding[] {
    return [];
  }

  /** What the manifest writer reads off a DataSet at `synth()`: the fixture states no column schema. */
  public schemaForRules(): undefined {
    return undefined;
  }

  protected arnKind(): string {
    return KINDS[this.resourceType].arnKind;
  }

  protected idFieldName(): string {
    return KINDS[this.resourceType].idField;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected requestBody(_op: CliOperation): { [key: string]: any } {
    return this.propertiesWithoutIdentity();
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected cfnProperties(): { [key: string]: any } {
    return this.propertiesWithoutIdentity();
  }

  /**
   * The fixture's edges, the one place it lists them: the base builds `dependencies()` from this override and
   * `assertSameApp()` judges the same list. Read on every call, so a test may extend the array it passed.
   */
  protected referencedResources(): QuickSightResource[] {
    return [...super.referencedResources(), ...(this.fixture.dependencies ?? [])];
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  private propertiesWithoutIdentity(): { [key: string]: any } {
    const properties = { ...this.fixture.properties };
    delete properties.AwsAccountId;
    delete properties[this.idFieldName()];
    return properties;
  }
}
