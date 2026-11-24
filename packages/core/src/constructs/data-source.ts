// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { Construct } from 'constructs';
import type { DataSourceCredentials, DataSourceParameters, SslProperties } from '../generated';
import { charLength, CliOperation, QuickSightResource, ResourceType } from './resource';
import type { QuickSightResourceProps } from './resource';
import { toApiBody, toApiJson } from './serialize';
import { RuleSeverity } from '../types';
import type { RuleDocRow, RuleFinding } from '../types';

export interface DataSourceProps extends QuickSightResourceProps {
  /** Display name, 1 to 128 characters. */
  readonly name: string;
  /**
   * A `CreateDataSource` `Type` value, or a CloudFormation-only value (then only `toCloudFormation` renders, and `synth()`
   * refuses it with `CFQ-DATASOURCE-002` because it always writes the create request too). `typeProp`, not
   * `type`: the generated model's suffix rule for a Go reserved word; `MEMBER_NAMES.typeProp` writes it as `Type`.
   */
  readonly typeProp: string;
  readonly parameters?: DataSourceParameters;
  readonly credentials?: DataSourceCredentials;
  readonly vpcConnectionArn?: string;
  readonly sslProperties?: SslProperties;
  /**
   * CloudFormation `AlternateDataSourceParameters`. A `toCliInput` rendering carries them inside
   * `Credentials.CredentialPair.AlternateDataSourceParameters`, as the API does, and refuses them when `credentials` holds no
   * `credentialPair` (finding `CFQ-DATASOURCE-003` at synth) or holds them there already (`CFQ-DATASOURCE-004`).
   */
  readonly alternateParameters?: DataSourceParameters[];
  /**
   * Folders the data source joins: an array of non-empty strings. `AWS::QuickSight::DataSource` accepts at most 10
   * (https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/aws-resource-quicksight-datasource.html), checked at
   * construction and rendered by `toCloudFormation`; `CreateDataSource` accepts at most 1
   * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateDataSource.html), checked when the `toCliInput`
   * create request is built. `synth()` always writes that create request beside the template, so it REFUSES a list of more
   * than one arn (finding `CFQ-DATASOURCE-001`) even though the CloudFormation template would accept ten; `toCloudFormation`
   * on its own renders the whole list, and `toCliInput` refuses it by name.
   */
  readonly folderArns?: string[];
}

const ALTERNATE_NEEDS_PAIR =
  'alternateParameters needs credentials.credentialPair; the QuickSight API carries them in Credentials.CredentialPair.AlternateDataSourceParameters (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CredentialPair.html)';
const ALTERNATE_TWICE =
  'give the alternate parameters once, in alternateParameters or in credentials.credentialPair.alternateDataSourceParameters, not both';

export class DataSource extends QuickSightResource {
  /** `Type` values of CreateDataSource: https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateDataSource.html */
  public static readonly API_TYPES: string[] = Object.freeze([
    'ADOBE_ANALYTICS',
    'AMAZON_ELASTICSEARCH',
    'ATHENA',
    'AURORA',
    'AURORA_POSTGRESQL',
    'AWS_IOT_ANALYTICS',
    'GITHUB',
    'JIRA',
    'MARIADB',
    'MYSQL',
    'ORACLE',
    'POSTGRESQL',
    'PRESTO',
    'REDSHIFT',
    'S3',
    'S3_TABLES',
    'SALESFORCE',
    'SERVICENOW',
    'SNOWFLAKE',
    'SPARK',
    'SQLSERVER',
    'TERADATA',
    'TWITTER',
    'TIMESTREAM',
    'AMAZON_OPENSEARCH',
    'EXASOL',
    'DATABRICKS',
    'STARBURST',
    'TRINO',
    'BIGQUERY',
    'GOOGLESHEETS',
    'GOOGLE_DRIVE',
    'CONFLUENCE',
    'SHAREPOINT',
    'ONE_DRIVE',
    'WEB_CRAWLER',
    'S3_KNOWLEDGE_BASE',
    'QBUSINESS',
  ]) as string[];
  /** Values AWS::QuickSight::DataSource accepts that CreateDataSource does not: https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/aws-resource-quicksight-datasource.html */
  public static readonly CFN_ONLY_TYPES: string[] = Object.freeze([
    'DENODO',
    'DREMIO',
    'DYNAMODB',
    'SAPHANA',
    'DB2_AS400',
    'FILE',
    'FULLY_MANAGED_KNOWLEDGE_BASE',
    'INTERNATIONAL_DATA_CORPORATION',
    'SPICE',
    'GOOGLE_ANALYTICS',
    'MONGO',
    'MONGO_ATLAS',
    'DOCUMENTDB',
    'APPFLOW',
    'IMPALA',
    'GLUE',
    'GLUE_DATA_CATALOG',
    'BOX',
    'ATLAN',
  ]) as string[];
  /** The synthesizer's own finding, not an IRule: `synth()` writes a create request, which carries at most 1 folder arn. */
  public static readonly FOLDER_LIMIT_RULE_ID: string = 'CFQ-DATASOURCE-001';
  /** The synthesizer's own finding, not an IRule: `synth()` writes a create request, and that request cannot hold a type only CloudFormation accepts. */
  public static readonly TYPE_PROP_RULE_ID: string = 'CFQ-DATASOURCE-002';
  /** The synthesizer's own finding, not an IRule: the create request carries alternate parameters inside a credential pair, and there is none. */
  public static readonly ALTERNATE_PARAMETERS_RULE_ID: string = 'CFQ-DATASOURCE-003';
  /** The synthesizer's own finding, not an IRule: the alternate parameters are given in the prop and inside the credential pair. */
  public static readonly ALTERNATE_TWICE_RULE_ID: string = 'CFQ-DATASOURCE-004';
  /** The docs/rules.md rows for those ids, passed to the rules table as extra rows (outside the one-test-file-per-rule check, so each row names its test file). */
  public static readonly SYNTH_RULE_ROWS: RuleDocRow[] = Object.freeze([
    {
      id: DataSource.FOLDER_LIMIT_RULE_ID,
      severity: RuleSeverity.ERROR,
      summary:
        'a DataSource names 2 to 10 folder arns: the create request that synth always writes takes one, so synth raises this finding instead of building a request the service would refuse',
      testFile: 'packages/core/test/constructs/data-source.test.ts',
    },
    {
      id: DataSource.TYPE_PROP_RULE_ID,
      severity: RuleSeverity.ERROR,
      summary:
        'a DataSource names a typeProp that only CloudFormation accepts (SPICE is one): the create request that synth always writes cannot hold it, so synth raises this finding instead of failing while it builds the request body',
      testFile: 'packages/core/test/constructs/data-source.test.ts',
    },
    {
      id: DataSource.ALTERNATE_PARAMETERS_RULE_ID,
      severity: RuleSeverity.ERROR,
      summary:
        'a DataSource gives alternateParameters and no credentials.credentialPair: the create request carries them inside the credential pair, so synth raises this finding instead of dropping them',
      testFile: 'packages/core/test/constructs/data-source.test.ts',
    },
    {
      id: DataSource.ALTERNATE_TWICE_RULE_ID,
      severity: RuleSeverity.ERROR,
      summary:
        'a DataSource gives its alternate parameters in alternateParameters and again inside credentials.credentialPair: synth raises this finding because the request would carry one of them without a word',
      testFile: 'packages/core/test/constructs/data-source.test.ts',
    },
  ]) as RuleDocRow[];

  public readonly name: string;
  public readonly typeProp: string;
  private readonly props: DataSourceProps;

  constructor(scope: Construct, id: string, props: DataSourceProps) {
    super(scope, id, ResourceType.DATA_SOURCE, props);
    // A refusal takes the node out of the tree (`_refuse`), so a caught construction error leaves nothing behind.
    if (typeof props.name !== 'string' || props.name.length < 1 || charLength(props.name) > 128) {
      this._refuse(new Error(`${this.node.path}: name must be 1 to 128 characters`));
    }
    if (
      !DataSource.API_TYPES.includes(props.typeProp) &&
      !DataSource.CFN_ONLY_TYPES.includes(props.typeProp)
    ) {
      this._refuse(
        new Error(
          `${this.node.path}: typeProp "${props.typeProp}" is not a QuickSight data source type`,
        ),
      );
    }
    // A named empty string is not "absent": the member would be dropped without a word (a falsy test), so it is refused here.
    if (props.vpcConnectionArn === '') {
      this._refuse(
        new Error(
          `${this.node.path}: vpcConnectionArn must not be empty; give a VPC connection ARN or omit it`,
        ),
      );
    }
    // The API bounds the list to 1 to 50 entries (AlternateDataSourceParameters on
    // https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CredentialPair.html); an empty list would map to an empty
    // member the service refuses, so it is refused here. The upper bound is the service's and the generated validator's.
    if (props.alternateParameters !== undefined && props.alternateParameters.length === 0) {
      this._refuse(
        new Error(`${this.node.path}: alternateParameters must hold 1 to 50 entries or be omitted`),
      );
    }
    // An array of non-empty strings, like every other folderArns, bounded here by the template's limit of 10, so
    // `toCloudFormation` keeps all ten. The CLI's smaller limit of 1 is checked when that request is built (requestBody), and
    // `synth()` always writes that request, so a synthesis refuses 2 to 10 arns with CFQ-DATASOURCE-001. An empty list or an
    // empty entry would be written as given.
    this._refuseOptionalArray('folderArns', props.folderArns, 10, 'folder arn');
    this.name = props.name;
    this.typeProp = props.typeProp;
    // What is rendered is a copy taken now, after the checks above, so a props object changed afterwards changes nothing.
    this.props = {
      ...props,
      parameters: this._snapshot('parameters', props.parameters) as DataSourceProps['parameters'],
      credentials: this._snapshot(
        'credentials',
        props.credentials,
      ) as DataSourceProps['credentials'],
      sslProperties: this._snapshot(
        'sslProperties',
        props.sslProperties,
      ) as DataSourceProps['sslProperties'],
      alternateParameters: this._snapshot(
        'alternateParameters',
        props.alternateParameters,
      ) as DataSourceProps['alternateParameters'],
      folderArns: props.folderArns === undefined ? undefined : [...props.folderArns],
    };
    // Every concrete constructor ends with the base's _assertSameAppOrRefuse(); this class has no edges, and the every-class
    // test reads the call.
    this._assertSameAppOrRefuse();
  }

  /**
   * @internal Not a public member: the findings of the create request `synth()` always writes beside the template, which the
   * synthesizer adds to the resource's own `validate()` (that one stays target-neutral, so a caller that renders CloudFormation
   * alone never meets them). The template accepts 10 folder arns, a `typeProp` only CloudFormation knows and alternate
   * parameters with no credential pair; the create request accepts one folder arn, no CloudFormation-only type, and alternate
   * parameters only inside a credential pair, given once. Each is a finding here, where it would otherwise stop the synthesis
   * on a plain Error from the request builder. `toCliInput` refuses the same inputs by name for a caller that builds one request.
   */
  public _synthFindings(): RuleFinding[] {
    const findings: RuleFinding[] = [];
    const finding = (ruleId: string, message: string): void => {
      findings.push({ ruleId, severity: RuleSeverity.ERROR, path: this.node.path, message });
    };
    const count = this.props.folderArns?.length ?? 0;
    if (count > 1) {
      finding(
        DataSource.FOLDER_LIMIT_RULE_ID,
        `folderArns holds ${count} entries; the create request synth writes accepts at most 1 folder arn (CloudFormation accepts up to 10)`,
      );
    }
    if (DataSource.CFN_ONLY_TYPES.includes(this.typeProp)) {
      finding(
        DataSource.TYPE_PROP_RULE_ID,
        `typeProp "${this.typeProp}" is accepted by CloudFormation only; the create request synth writes does not accept it`,
      );
    }
    const { alternateParameters, credentials } = this.props;
    if (alternateParameters !== undefined) {
      const pair = credentials?.credentialPair;
      if (pair === undefined) {
        finding(DataSource.ALTERNATE_PARAMETERS_RULE_ID, ALTERNATE_NEEDS_PAIR);
      } else if (pair.alternateDataSourceParameters !== undefined) {
        finding(DataSource.ALTERNATE_TWICE_RULE_ID, ALTERNATE_TWICE);
      }
    }
    return findings;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  public toDefinition(): { [key: string]: any } {
    return toApiJson(this.members(true)) as { [key: string]: unknown };
  }

  protected arnKind(): string {
    return 'datasource';
  }

  protected idFieldName(): string {
    return 'DataSourceId';
  }

  // No edge member, so no referencedResources() override: the base's [] is this class's list.

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected requestBody(operation: CliOperation): { [key: string]: any } {
    if (DataSource.CFN_ONLY_TYPES.includes(this.typeProp)) {
      throw new Error(
        `${this.node.path}: typeProp "${this.typeProp}" is accepted by CloudFormation only; ${operation}-data-source does not accept it`,
      );
    }
    // CreateDataSource accepts at most 1 folder arn, where the template accepts 10: the CLI's limit binds here, not at
    // construction.
    if (operation === CliOperation.CREATE && (this.props.folderArns?.length ?? 0) > 1) {
      throw new Error(
        `${this.node.path}: folderArns holds ${this.props.folderArns?.length} entries; ${operation}-data-source accepts at most 1 folder arn (CloudFormation accepts up to 10)`,
      );
    }
    // UpdateDataSource takes no Type and no FolderArns: the update struct is built without them.
    const credentials = this.credentialsForApi();
    const struct =
      operation === CliOperation.UPDATE
        ? this.members(false, credentials)
        : { ...this.members(true, credentials), folderArns: this.props.folderArns };
    return toApiBody('DataSource', struct);
  }

  /**
   * The API has no top-level alternate parameters: `CreateDataSource` and `UpdateDataSource` carry them inside
   * `Credentials.CredentialPair.AlternateDataSourceParameters`
   * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CredentialPair.html), so they are mapped there. Without a
   * credential pair they have nowhere to go, and the member would be dropped without a word: refused instead.
   */
  private credentialsForApi(): DataSourceCredentials | undefined {
    const { alternateParameters, credentials } = this.props;
    if (alternateParameters === undefined) {
      return credentials;
    }
    const pair = credentials?.credentialPair;
    if (pair === undefined) {
      throw new Error(`${this.node.path}: ${ALTERNATE_NEEDS_PAIR}`);
    }
    if (pair.alternateDataSourceParameters !== undefined) {
      throw new Error(`${this.node.path}: ${ALTERNATE_TWICE}`);
    }
    return {
      ...credentials,
      credentialPair: { ...pair, alternateDataSourceParameters: alternateParameters },
    };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected cfnProperties(): { [key: string]: any } {
    return toApiJson({
      ...this.members(true),
      alternateDataSourceParameters: this.props.alternateParameters,
      folderArns: this.props.folderArns,
    }) as { [key: string]: unknown };
  }

  /** The camelCase members both renderings share, `typeProp` left out for an update. */
  private members(
    withType: boolean,
    credentials: DataSourceCredentials | undefined = this.props.credentials,
  ): { [key: string]: unknown } {
    const { parameters, vpcConnectionArn, sslProperties } = this.props;
    return {
      name: this.name,
      ...(withType ? { typeProp: this.typeProp } : {}),
      dataSourceParameters: parameters,
      credentials,
      vpcConnectionProperties: vpcConnectionArn !== undefined ? { vpcConnectionArn } : undefined,
      sslProperties,
    };
  }
}
