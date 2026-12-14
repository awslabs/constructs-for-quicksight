// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { QuickSightApp } from '../../src/constructs/app';
import { DataSource } from '../../src/constructs/data-source';
import type { DataSourceProps } from '../../src/constructs/data-source';
import { CliOperation } from '../../src/constructs/resource';
import { ValidationError } from '../../src/errors';
import { RuleSeverity } from '../../src/types';
import { DataSourceType } from '../../src/generated';
import { validateResourceProperties } from '../../src/generated/validators';

const app = () => new QuickSightApp({ awsAccountId: '123456789012', region: 'us-east-1' });
const redshift = {
  redshiftParameters: { host: 'cluster.example.internal', port: 5439, database: 'analytics' },
};

describe('DataSource', () => {
  it('renders create and update inputs with the fields each operation accepts', () => {
    const ds = new DataSource(app(), 'Warehouse', {
      resourceId: 'Warehouse',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
      parameters: redshift,
      vpcConnectionArn: 'arn:aws:quicksight:us-east-1:123456789012:vpcConnection/v1',
      tags: { team: 'bi' },
    });
    expect(ds.toCliInput(CliOperation.CREATE)).toMatchSnapshot();
    const update = ds.toCliInput(CliOperation.UPDATE);
    expect(Object.keys(update).sort()).toEqual([
      'AwsAccountId',
      'DataSourceId',
      'DataSourceParameters',
      'Name',
      'VpcConnectionProperties',
    ]);
  });
  it('renders CloudFormation properties, including AlternateDataSourceParameters', () => {
    const ds = new DataSource(app(), 'Warehouse', {
      resourceId: 'Warehouse',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
      parameters: redshift,
      alternateParameters: [redshift],
    });
    const cfn = ds.toCloudFormation();
    expect(cfn.cfnType).toBe('AWS::QuickSight::DataSource');
    expect(cfn.properties.Type).toBe('REDSHIFT');
    expect(cfn.properties.AlternateDataSourceParameters).toHaveLength(1);
    expect(cfn.properties.DataSourceParameters).toEqual({
      RedshiftParameters: { Host: 'cluster.example.internal', Port: 5439, Database: 'analytics' },
    });
  });
  describe('alternateParameters in a CLI rendering', () => {
    const pair = { credentialPair: { username: 'reader', password: 'secret' } };
    const alternate = {
      redshiftParameters: { host: 'replica.example.internal', port: 5439, database: 'analytics' },
    };
    const alternateBody = [
      {
        RedshiftParameters: { Host: 'replica.example.internal', Port: 5439, Database: 'analytics' },
      },
    ];
    const make = (props: Partial<DataSourceProps>) =>
      new DataSource(app(), 'Warehouse', {
        resourceId: 'Warehouse',
        name: 'Warehouse',
        typeProp: 'REDSHIFT',
        parameters: redshift,
        ...props,
      });

    it('carries them inside Credentials.CredentialPair.AlternateDataSourceParameters on create and on update', () => {
      const ds = make({ credentials: pair, alternateParameters: [alternate] });
      for (const operation of [CliOperation.CREATE, CliOperation.UPDATE]) {
        const body = ds.toCliInput(operation);
        expect(body.Credentials).toEqual({
          CredentialPair: {
            Username: 'reader',
            Password: 'secret',
            AlternateDataSourceParameters: alternateBody,
          },
        });
        expect(body.AlternateDataSourceParameters).toBeUndefined();
      }
    });
    it('refuses them when there is no credential pair, naming the API rule, instead of dropping them', () => {
      const text =
        'Warehouse: alternateParameters needs credentials.credentialPair; the QuickSight API carries them in Credentials.CredentialPair.AlternateDataSourceParameters';
      expect(() =>
        make({ alternateParameters: [alternate] }).toCliInput(CliOperation.CREATE),
      ).toThrow(text);
      expect(() =>
        make({
          credentials: { secretArn: 'arn:aws:secretsmanager:us-east-1:123456789012:secret:s' },
          alternateParameters: [alternate],
        }).toCliInput(CliOperation.UPDATE),
      ).toThrow(text);
    });
    it('refuses them given twice, in the prop and inside the pair', () => {
      const both = {
        credentials: {
          credentialPair: { ...pair.credentialPair, alternateDataSourceParameters: [alternate] },
        },
        alternateParameters: [alternate],
      };
      expect(() => make(both).toCliInput(CliOperation.CREATE)).toThrow(
        'Warehouse: give the alternate parameters once',
      );
    });
    it('leaves the CloudFormation rendering as it was: the top-level member, with or without a pair (pins kept behavior)', () => {
      const without = make({ alternateParameters: [alternate] }).toCloudFormation();
      expect(without.properties.AlternateDataSourceParameters).toEqual(alternateBody);
      expect(without.properties.Credentials).toBeUndefined();
      // With a pair the alternates stay at the top level too: the template does not take the API's nesting, and the pair carries none.
      const withPair = make({
        credentials: pair,
        alternateParameters: [alternate],
      }).toCloudFormation();
      expect(withPair.properties.AlternateDataSourceParameters).toEqual(alternateBody);
      expect(withPair.properties.Credentials).toEqual({
        CredentialPair: { Username: 'reader', Password: 'secret' },
      });
      expect(withPair.properties.Credentials.CredentialPair).not.toHaveProperty(
        'AlternateDataSourceParameters',
      );
    });
    it('refuses an empty list, which the API bounds to 1 to 50 entries, instead of sending an empty AlternateDataSourceParameters', () => {
      const a = app();
      expect(
        () =>
          new DataSource(a, 'Warehouse', {
            resourceId: 'Warehouse',
            name: 'Warehouse',
            typeProp: 'REDSHIFT',
            parameters: redshift,
            credentials: pair,
            alternateParameters: [],
          }),
      ).toThrow('Warehouse: alternateParameters must hold 1 to 50 entries or be omitted');
      expect(a.resources()).toEqual([]);
    });
  });
  describe('a dataset placeholder left in a credential member', () => {
    function withPlaceholderUsername(): DataSource {
      return new DataSource(app(), 'Warehouse', {
        resourceId: 'Warehouse',
        name: 'Warehouse',
        typeProp: 'REDSHIFT',
        parameters: redshift,
        credentials: {
          credentialPair: { username: '${cfq:dataset:x', password: 'SENTINEL-CREDENTIAL' },
        },
      });
    }
    function refusal(render: () => unknown): string {
      try {
        render();
      } catch (e) {
        return (e as Error).message;
      }
      return '';
    }

    it('is refused when the request or the template is rendered', () => {
      const ds = withPlaceholderUsername();
      expect(refusal(() => ds.toCliInput(CliOperation.CREATE))).toMatch(
        /^Warehouse: the create request still carries /,
      );
      expect(refusal(() => ds.toCloudFormation())).toMatch(
        /^Warehouse: the CloudFormation template still carries /,
      );
    });

    it('is refused with the path of the member and without the text of any credential member', () => {
      const ds = withPlaceholderUsername();
      for (const message of [
        refusal(() => ds.toCliInput(CliOperation.CREATE)),
        refusal(() => ds.toCloudFormation()),
      ]) {
        expect(message).toContain(
          '<redacted>, which starts a dataset placeholder with no closing brace (rule CFQ-DATASET-004 reports it at synth), at /Credentials/CredentialPair/Username',
        );
        expect(message).not.toContain('SENTINEL-CREDENTIAL');
      }
    });
  });

  it('refuses an empty vpcConnectionArn, naming the prop, instead of dropping the connection without a word', () => {
    const a = app();
    expect(
      () =>
        new DataSource(a, 'V', {
          resourceId: 'V',
          name: 'V',
          typeProp: 'REDSHIFT',
          vpcConnectionArn: '',
        }),
    ).toThrow('V: vpcConnectionArn must not be empty; give a VPC connection ARN or omit it');
    expect(a.resources()).toEqual([]);
  });
  it('derives the ARN with the datasource segment from resourceId, not the construct id', () => {
    expect(
      new DataSource(app(), 'W', { resourceId: 'warehouse-prod', name: 'W', typeProp: 'ATHENA' })
        .arn,
    ).toBe('arn:aws:quicksight:us-east-1:123456789012:datasource/warehouse-prod');
  });
  it('refuses an unknown typeProp, and a CloudFormation-only typeProp in the CLI rendering', () => {
    const a = app();
    expect(
      () => new DataSource(a, 'X', { resourceId: 'X', name: 'X', typeProp: 'ORACLE_DB' }),
    ).toThrow('X: typeProp "ORACLE_DB" is not a QuickSight data source type');
    // A refused construction leaves no node in the tree.
    expect(a.resources()).toEqual([]);
    const spice = new DataSource(a, 'S', { resourceId: 'S', name: 'S', typeProp: 'SPICE' });
    expect(spice.toCloudFormation().properties.Type).toBe('SPICE');
    expect(() => spice.toCliInput(CliOperation.CREATE)).toThrow(
      'S: typeProp "SPICE" is accepted by CloudFormation only; create-data-source does not accept it',
    );
    expect(() => spice.toCliInput(CliOperation.UPDATE)).toThrow(
      'S: typeProp "SPICE" is accepted by CloudFormation only; update-data-source does not accept it',
    );
  });
  it('counts the name in code points and accepts any non-empty id, as the Create page states no id pattern', () => {
    const a = app();
    const emoji = '\u{1F600}';
    expect(
      new DataSource(a, 'Emoji', { resourceId: 'a.b', name: emoji.repeat(128), typeProp: 'ATHENA' })
        .resourceId,
    ).toBe('a.b');
    expect(
      () =>
        new DataSource(a, 'Over', {
          resourceId: 'Over',
          name: emoji.repeat(129),
          typeProp: 'ATHENA',
        }),
    ).toThrow('Over: name must be 1 to 128 characters');
  });
  it('refuses an empty name and a name over 128 characters', () => {
    const a = app();
    expect(() => new DataSource(a, 'E', { resourceId: 'E', name: '', typeProp: 'ATHENA' })).toThrow(
      'E: name must be 1 to 128 characters',
    );
    expect(
      () => new DataSource(a, 'L', { resourceId: 'L', name: 'n'.repeat(129), typeProp: 'ATHENA' }),
    ).toThrow('L: name must be 1 to 128 characters');
    expect(a.resources()).toEqual([]);
    expect(
      new DataSource(a, 'Edge', { resourceId: 'Edge', name: 'n'.repeat(128), typeProp: 'ATHENA' })
        .name,
    ).toHaveLength(128);
  });
  it('API_TYPES and CFN_ONLY_TYPES partition the generated DataSourceType enum', () => {
    // Sources: the Type lists of CreateDataSource (38 values) and of AWS::QuickSight::DataSource (57), at
    // https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateDataSource.html and
    // https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/aws-resource-quicksight-datasource.html.
    // The enum is generated from the CloudFormation schema, so a regeneration that adds a value fails here
    // until the lists are updated.
    const api = new Set(DataSource.API_TYPES);
    const cfnOnly = new Set(DataSource.CFN_ONLY_TYPES);
    expect(DataSource.API_TYPES).toHaveLength(38);
    expect(DataSource.CFN_ONLY_TYPES).toHaveLength(19);
    expect(api.size).toBe(38);
    expect(cfnOnly.size).toBe(19);
    expect([...api].filter((type) => cfnOnly.has(type))).toEqual([]);
    expect([...api, ...cfnOnly].sort()).toEqual(Object.values(DataSourceType).sort());
  });
  it('refuses folderArns that are empty, hold an empty entry or hold a non-string entry, like every other folderArns', () => {
    const scope = app();
    const folder = 'arn:aws:quicksight:us-east-1:123456789012:folder/f1';
    const make = (id: string, folderArns: unknown) => () =>
      new DataSource(scope, id, {
        resourceId: id,
        name: id,
        typeProp: 'REDSHIFT',
        folderArns: folderArns as string[],
      });
    expect(make('EmptyList', [])).toThrow('EmptyList: folderArns must not be empty');
    expect(make('EmptyEntry', [''])).toThrow('EmptyEntry: folderArns[0] must not be empty');
    expect(make('NotStrings', [7])).toThrow('NotStrings: folderArns must be an array of strings');
    expect(make('OneArn', [folder])).not.toThrow();
    expect(scope.node.tryFindChild('EmptyList')).toBeUndefined();
  });
  it('checks folderArns against 10 at construction and against 1 when the create request is built', () => {
    const scope = app();
    const folders = (n: number) =>
      Array.from({ length: n }, (_, i) => `arn:aws:quicksight:us-east-1:123456789012:folder/f${i}`);
    const make = (id: string, folderArns: string[]) =>
      new DataSource(scope, id, { resourceId: id, name: id, typeProp: 'REDSHIFT', folderArns });
    const ten = make('TenArns', folders(10));
    const tenProperties = ten.toCloudFormation().properties;
    expect(tenProperties.FolderArns).toHaveLength(10);
    // The registry schema the validators come from admits 10 and refuses 11: the limit is checked there, not only cited.
    expect(validateResourceProperties('DataSource', tenProperties)).toEqual([]);
    expect(
      validateResourceProperties('DataSource', { ...tenProperties, FolderArns: folders(11) })
        .length,
    ).toBeGreaterThan(0);
    expect(() => make('ElevenArns', folders(11))).toThrow(
      'ElevenArns: folderArns must hold at most 10 folder arns, got 11',
    );
    expect(scope.node.tryFindChild('ElevenArns')).toBeUndefined();
    const two = make('TwoArns', folders(2));
    expect(() => two.toCliInput(CliOperation.CREATE)).toThrow(
      'TwoArns: folderArns holds 2 entries; create-data-source accepts at most 1 folder arn',
    );
    expect(() => make('OneArnCli', folders(1)).toCliInput(CliOperation.CREATE)).not.toThrow();
  });
  it('builds the update request for 2 to 10 folder arns, which only the create request limits', () => {
    const scope = app();
    const folders = (n: number) =>
      Array.from({ length: n }, (_, i) => `arn:aws:quicksight:us-east-1:123456789012:folder/f${i}`);
    for (const n of [2, 10]) {
      const source = new DataSource(scope, `Update${n}`, {
        resourceId: `Update${n}`,
        name: `Update${n}`,
        typeProp: 'REDSHIFT',
        folderArns: folders(n),
      });
      expect(Object.keys(source.toCliInput(CliOperation.UPDATE))).not.toContain('FolderArns');
      expect(() => source.toCliInput(CliOperation.CREATE)).toThrow(
        `Update${n}: folderArns holds ${n} entries; create-data-source accepts at most 1 folder arn`,
      );
    }
  });
  it('stops a synthesis with a validation error naming the data source when folderArns holds more than 1', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cfq-ds-synth-'));
    try {
      const folders = (n: number) =>
        Array.from(
          { length: n },
          (_, i) => `arn:aws:quicksight:us-east-1:123456789012:folder/f${i}`,
        );
      const synthOf = (id: string, folderArns: string[]) => {
        const a = new QuickSightApp({
          awsAccountId: '123456789012',
          region: 'us-east-1',
          outdir: join(dir, id),
        });
        new DataSource(a, id, { resourceId: id, name: id, typeProp: 'REDSHIFT', folderArns });
        return a;
      };
      let caught: unknown;
      try {
        synthOf('TwoFolders', folders(2)).synth();
      } catch (e) {
        caught = e;
      }
      expect(ValidationError.isValidationError(caught)).toBe(true);
      const findings = (caught as ValidationError).findings;
      const found = findings.find((f) => f.ruleId === DataSource.FOLDER_LIMIT_RULE_ID);
      expect(found?.path).toBe('TwoFolders');
      expect(found?.message).toContain('accepts at most 1 folder arn');
      // The same source with one arn synthesizes, so the finding is the arn count and nothing else.
      expect(() => synthOf('OneFolder', folders(1)).synth()).not.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it('stops a synthesis with a validation error, not a plain Error from the request builder, when typeProp is one only CloudFormation accepts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cfq-ds-type-'));
    try {
      const synthOf = (id: string, typeProp: string) => {
        const a = new QuickSightApp({
          awsAccountId: '123456789012',
          region: 'us-east-1',
          outdir: join(dir, id),
        });
        const source = new DataSource(a, id, { resourceId: id, name: id, typeProp });
        return { a, source };
      };
      const { a, source } = synthOf('SpiceSource', 'SPICE');
      expect(DataSource.TYPE_PROP_RULE_ID).toBe('CFQ-DATASOURCE-002');
      // validate() stays target-neutral: a caller that renders CloudFormation alone is not refused. Only synth is.
      expect(source.validate().map((f) => f.ruleId)).not.toContain(DataSource.TYPE_PROP_RULE_ID);
      expect(source.toCloudFormation().properties.Type).toBe('SPICE');
      let caught: unknown;
      try {
        a.synth();
      } catch (e) {
        caught = e;
      }
      expect(ValidationError.isValidationError(caught)).toBe(true);
      const found = (caught as ValidationError).findings.find(
        (f) => f.ruleId === DataSource.TYPE_PROP_RULE_ID,
      );
      expect(found?.path).toBe('SpiceSource');
      expect(found?.message).toContain('typeProp "SPICE" is accepted by CloudFormation only');
      // An API type synthesizes and draws no such finding.
      const ok = synthOf('RedshiftSource', 'REDSHIFT');
      expect(ok.source.validate().map((f) => f.ruleId)).not.toContain(DataSource.TYPE_PROP_RULE_ID);
      expect(() => ok.a.synth()).not.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it('stops a synthesis with findings, not a plain Error from the request builder, for alternate parameters with no credential pair and for alternate parameters given twice; validate() stays target-neutral and the request builder still refuses by name', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cfq-ds-alt-'));
    try {
      const alternate = { redshiftParameters: { host: 'h2', port: 5439, database: 'db2' } };
      const pair = { credentialPair: { username: 'reader', password: 'secret' } };
      const synthOf = (id: string, extra: Partial<DataSourceProps>) => {
        const a = new QuickSightApp({
          awsAccountId: '123456789012',
          region: 'us-east-1',
          outdir: join(dir, id),
        });
        const source = new DataSource(a, id, {
          resourceId: id,
          name: id,
          typeProp: 'REDSHIFT',
          parameters: redshift,
          ...extra,
        });
        return { a, source };
      };
      const ruleIdsOf = (a: QuickSightApp): string[] => {
        try {
          a.synth();
        } catch (e) {
          expect(ValidationError.isValidationError(e)).toBe(true);
          return (e as ValidationError).findings.map((f) => f.ruleId);
        }
        return [];
      };
      expect(DataSource.ALTERNATE_PARAMETERS_RULE_ID).toBe('CFQ-DATASOURCE-003');
      expect(DataSource.ALTERNATE_TWICE_RULE_ID).toBe('CFQ-DATASOURCE-004');
      const none = synthOf('NoPair', { alternateParameters: [alternate] });
      expect(none.source.validate().map((f) => f.ruleId)).toEqual([]);
      expect(ruleIdsOf(none.a)).toEqual(['CFQ-DATASOURCE-003']);
      expect(() => none.source.toCliInput(CliOperation.CREATE)).toThrow(
        'NoPair: alternateParameters needs credentials.credentialPair',
      );
      const twice = synthOf('Twice', {
        alternateParameters: [alternate],
        credentials: {
          credentialPair: { ...pair.credentialPair, alternateDataSourceParameters: [alternate] },
        },
      });
      expect(ruleIdsOf(twice.a)).toEqual(['CFQ-DATASOURCE-004']);
      expect(() => twice.source.toCliInput(CliOperation.CREATE)).toThrow(
        'Twice: give the alternate parameters once',
      );
      // One list, with a pair, synthesizes; so does a source that gives no alternates.
      expect(
        ruleIdsOf(synthOf('Fine', { alternateParameters: [alternate], credentials: pair }).a),
      ).toEqual([]);
      expect(ruleIdsOf(synthOf('Plain', {}).a)).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it('lists one doc row per synthesizer finding of the data source, each naming its test file', () => {
    expect(Object.isFrozen(DataSource.SYNTH_RULE_ROWS)).toBe(true);
    expect(DataSource.SYNTH_RULE_ROWS.some((row) => Object.isFrozen(row))).toBe(false);
    expect(DataSource.SYNTH_RULE_ROWS.map((row) => row.id)).toEqual([
      'CFQ-DATASOURCE-001',
      'CFQ-DATASOURCE-002',
      'CFQ-DATASOURCE-003',
      'CFQ-DATASOURCE-004',
    ]);
    for (const row of DataSource.SYNTH_RULE_ROWS) {
      expect(row.testFile).toBe('packages/core/test/constructs/data-source.test.ts');
      expect(row.severity).toBe(RuleSeverity.ERROR);
    }
  });
  it('renders the props it checked: a change to the props object afterwards changes nothing', () => {
    const parameters = { redshiftParameters: { host: 'h', port: 5439, database: 'db' } };
    const folderArns = ['arn:aws:quicksight:us-east-1:123456789012:folder/f1'];
    const ds = new DataSource(app(), 'Frozen', {
      resourceId: 'Frozen',
      name: 'Frozen',
      typeProp: 'REDSHIFT',
      parameters,
      folderArns,
    });
    const before = JSON.stringify([ds.toCliInput(CliOperation.CREATE), ds.toCloudFormation()]);
    parameters.redshiftParameters.host = 'elsewhere';
    folderArns.push('arn:aws:quicksight:us-east-1:123456789012:folder/f2');
    expect(JSON.stringify([ds.toCliInput(CliOperation.CREATE), ds.toCloudFormation()])).toBe(
      before,
    );
  });
});
