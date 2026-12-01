// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** A JSON Schema node as the CloudFormation registry writes it. Only the keywords the generator reads are typed. */
export interface SchemaNode {
  readonly type?: 'object' | 'string' | 'number' | 'integer' | 'boolean' | 'array';
  readonly $ref?: string;
  readonly description?: string;
  readonly properties?: Record<string, SchemaNode>;
  readonly required?: string[];
  readonly additionalProperties?: boolean | SchemaNode;
  readonly patternProperties?: Record<string, SchemaNode>;
  readonly title?: string;
  readonly minProperties?: number;
  readonly maxProperties?: number;
  readonly items?: SchemaNode;
  readonly enum?: string[];
  readonly oneOf?: SchemaNode[];
  readonly anyOf?: SchemaNode[];
  readonly allOf?: SchemaNode[];
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly pattern?: string;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly format?: string;
  readonly default?: unknown;
  readonly insertionOrder?: boolean;
}

/** A registry resource schema document. */
export interface RegistrySchema extends SchemaNode {
  readonly typeName: string;
  readonly definitions: Record<string, SchemaNode>;
  readonly properties: Record<string, SchemaNode>;
  readonly primaryIdentifier: string[];
  readonly readOnlyProperties?: string[];
  readonly createOnlyProperties?: string[];
  readonly writeOnlyProperties?: string[];
  readonly required?: string[];
}

export interface QuickSightType {
  readonly typeName: string;
  /** Short name used for the generated `<Short>Resource` struct and the metadata key. */
  readonly short: string;
  /** File name on the schema host and under schemas/. */
  readonly file: string;
}

export const QUICKSIGHT_TYPES: readonly QuickSightType[] = [
  {
    typeName: 'AWS::QuickSight::DataSource',
    short: 'DataSource',
    file: 'aws-quicksight-datasource.json',
  },
  {
    typeName: 'AWS::QuickSight::DataSet',
    short: 'DataSet',
    file: 'aws-quicksight-dataset.json',
  },
  {
    typeName: 'AWS::QuickSight::Analysis',
    short: 'Analysis',
    file: 'aws-quicksight-analysis.json',
  },
  {
    typeName: 'AWS::QuickSight::Dashboard',
    short: 'Dashboard',
    file: 'aws-quicksight-dashboard.json',
  },
  {
    typeName: 'AWS::QuickSight::Template',
    short: 'Template',
    file: 'aws-quicksight-template.json',
  },
  {
    typeName: 'AWS::QuickSight::Theme',
    short: 'Theme',
    file: 'aws-quicksight-theme.json',
  },
  {
    typeName: 'AWS::QuickSight::Topic',
    short: 'Topic',
    file: 'aws-quicksight-topic.json',
  },
  {
    typeName: 'AWS::QuickSight::Folder',
    short: 'Folder',
    file: 'aws-quicksight-folder.json',
  },
  {
    typeName: 'AWS::QuickSight::RefreshSchedule',
    short: 'RefreshSchedule',
    file: 'aws-quicksight-refreshschedule.json',
  },
  {
    typeName: 'AWS::QuickSight::VPCConnection',
    short: 'VpcConnection',
    file: 'aws-quicksight-vpcconnection.json',
  },
  {
    typeName: 'AWS::QuickSight::Space',
    short: 'Space',
    file: 'aws-quicksight-space.json',
  },
  {
    typeName: 'AWS::QuickSight::Brand',
    short: 'Brand',
    file: 'aws-quicksight-brand.json',
  },
  {
    typeName: 'AWS::QuickSight::KnowledgeBase',
    short: 'KnowledgeBase',
    file: 'aws-quicksight-knowledgebase.json',
  },
  {
    typeName: 'AWS::QuickSight::Flow',
    short: 'Flow',
    file: 'aws-quicksight-flow.json',
  },
  {
    typeName: 'AWS::QuickSight::TopicV2',
    short: 'TopicV2',
    file: 'aws-quicksight-topicv2.json',
  },
  {
    typeName: 'AWS::QuickSight::Agent',
    short: 'Agent',
    file: 'aws-quicksight-agent.json',
  },
  {
    typeName: 'AWS::QuickSight::ActionConnector',
    short: 'ActionConnector',
    file: 'aws-quicksight-actionconnector.json',
  },
];

export type SchemaVersions = Record<string, { source: string; sha256: string; fetched: string }>;
