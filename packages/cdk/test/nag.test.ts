// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { App, Aspects, Aws, CfnParameter, CfnResource, Stack, Token } from 'aws-cdk-lib';
import { Annotations, Match, Template } from 'aws-cdk-lib/assertions';
import { Certificate } from 'aws-cdk-lib/aws-certificatemanager';
import { GeoRestriction } from 'aws-cdk-lib/aws-cloudfront';
import {
  CfnRole,
  CfnRolePolicy,
  ManagedPolicy,
  PolicyStatement,
  Role,
  ServicePrincipal,
} from 'aws-cdk-lib/aws-iam';
import { Function as LambdaFunction } from 'aws-cdk-lib/aws-lambda';
import { Bucket } from 'aws-cdk-lib/aws-s3';
import { AwsSolutionsChecks, NagSuppressions } from 'cdk-nag';
import { StaticAssets } from '../src/static-assets';
import { buildFixtureApp } from './fixtures/full-stack';

// Policy choices left to the consumer; see docs/cdk-nag.md.
const CONSUMER_CHOICES = [
  {
    id: 'AwsSolutions-CFR1',
    reason:
      "The widget must load wherever a dashboard reader is; geo restriction is the consumer's choice (StaticAssetsProps.geoRestriction).",
  },
  {
    id: 'AwsSolutions-CFR2',
    reason: 'Attach a WAF through StaticAssetsProps.webAclId; the fixture passes none.',
  },
];
// The Custom::CDKBucketDeployment singleton is created by aws-cdk-lib under the stack, outside StaticAssets, and
// every BucketDeployment in the stack shares it. Each suppression names the findings it expects, so a wildcard
// grant that is not in this list is still reported (with the one exception docs/cdk-nag.md names: cdk-nag keys
// `Resource::*` by the resource alone, so it cannot tell cloudfront:CreateInvalidation on `*` from any other action).
const SINGLETON_ID = 'Custom::CDKBucketDeployment8693BB64968944B69AAFB0CC9EB8756C';
const SINGLETON_PATH = `/AssetsStack/${SINGLETON_ID}`;
// The only actions the singleton may hold on `*`: the invalidation grant a deployment with a distribution adds.
const INVALIDATION_ACTIONS = ['cloudfront:CreateInvalidation', 'cloudfront:GetInvalidation'];

// The destination bucket's object wildcard as cdk-nag prints it: a bucket this stack creates is named by its ARN
// token (<logicalId.Arn>/*); a bucket imported by name has no logical id, so its ARN is the literal partition-and-name
// form; a bucket imported by a plain ARN string (Bucket.fromBucketArn) is printed as that string. A bucket whose name is
// itself a token (a CfnParameter, an import from another stack) has no entry this helper can spell, so it refuses.
function destinationEntry(assets: StaticAssets): string {
  const arn = Stack.of(assets).resolve(assets.bucket.bucketArn);
  const logicalId = arn?.['Fn::GetAtt']?.[0];
  if (typeof logicalId === 'string') return `Resource::<${logicalId}.Arn>/*`;
  if (typeof arn === 'string') return `Resource::${arn}/*`;
  if (Token.isUnresolved(assets.bucket.bucketName)) {
    throw new Error(
      'destinationEntry: the destination bucket name is a CDK token, so cdk-nag prints a placeholder that this helper cannot spell; read the entry from the finding and name it in appliesTo',
    );
  }
  return `Resource::arn:<AWS::Partition>:s3:::${assets.bucket.bucketName}/*`;
}

// The CDK asset bucket the deployment reads its sources from, pinned to the stack's own account and region as
// cdk-nag prints them (the literal value, or <AWS::AccountId> and <AWS::Region> in an environment-agnostic stack).
// The bootstrap qualifier stays a wildcard: it is the consumer's own.
function assetBucketEntry(stack: Stack): { regex: string } {
  const part = (value: string, pseudo: string) =>
    (Token.isUnresolved(value) ? `<${pseudo}>` : value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const account = part(stack.account, 'AWS::AccountId');
  const region = part(stack.region, 'AWS::Region');
  return {
    regex: `/^Resource::arn:<AWS::Partition>:s3:::cdk-[a-z0-9]+-assets-${account}-${region}\\/\\*$/`,
  };
}

// `withoutWildcardResource` drops the one entry that can hide another action on `*`, for the control rows.
function bucketDeploymentProvider(
  assets: StaticAssets,
  options: { withoutWildcardResource?: boolean } = {},
) {
  return [
    {
      id: 'AwsSolutions-L1',
      reason: 'Runtime chosen by aws-cdk-lib for its BucketDeployment handler.',
    },
    {
      id: 'AwsSolutions-IAM4',
      reason:
        'AWSLambdaBasicExecutionRole attached by aws-cdk-lib to its BucketDeployment handler.',
      appliesTo: [
        'Policy::arn:<AWS::Partition>:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole',
      ],
    },
    {
      id: 'AwsSolutions-IAM5',
      reason:
        'aws-cdk-lib grants the handler s3:GetObject*, s3:GetBucket*, s3:List*, s3:DeleteObject* and s3:Abort* (the action wildcards) on two buckets only: the destination bucket and its objects (bucket/*), and the CDK asset bucket (bucket/*) it reads the sources from. It also grants cloudfront:CreateInvalidation and cloudfront:GetInvalidation on Resource::* because the deployments pass a distribution; that entry is the only one that can hide another action on *, which the test below checks separately.',
      appliesTo: [
        'Action::s3:GetObject*',
        'Action::s3:GetBucket*',
        'Action::s3:List*',
        'Action::s3:DeleteObject*',
        'Action::s3:Abort*',
        destinationEntry(assets),
        assetBucketEntry(Stack.of(assets)),
        ...(options.withoutWildcardResource ? [] : ['Resource::*']),
      ],
    },
  ];
}

// cdk-nag reports a `Resource::*` finding once per resource, whatever the action, so the suppression above would
// also hide an unrelated action on `*`. This reads the synthesized template instead: every action a statement
// grants on `*` that is not an invalidation action, for the singleton's role only. That role is reached five ways:
// an AWS::IAM::Policy or AWS::IAM::ManagedPolicy that lists it in Roles, an AWS::IAM::RolePolicy whose RoleName is
// its Ref, an AWS::IAM::ManagedPolicy the role names by Ref in its own ManagedPolicyArns (what
// role.addManagedPolicy writes), and the inline Policies of the AWS::IAM::Role itself. A grant on any other
// construct's role (X-Ray tracing, log retention) is not this check's business, so it does not fail a consumer's stack.
function unexpectedActionsOnWildcardResource(stack: Stack): string[] {
  const singleton = stack.node.findChild(SINGLETON_ID) as LambdaFunction;
  const roleId = stack.getLogicalId((singleton.role as Role).node.defaultChild as CfnRole);
  const template = Template.fromStack(stack);
  const documents: { Statement: PolicyDocumentStatement[] }[] = [];
  const attached = {
    ...template.findResources('AWS::IAM::Policy'),
    ...template.findResources('AWS::IAM::ManagedPolicy'),
  };
  for (const resource of Object.values(attached)) {
    const roles: { Ref?: string }[] = resource.Properties.Roles ?? [];
    if (roles.some((role) => role.Ref === roleId)) {
      documents.push(resource.Properties.PolicyDocument);
    }
  }
  for (const resource of Object.values(template.findResources('AWS::IAM::RolePolicy'))) {
    if (resource.Properties.RoleName?.Ref === roleId) {
      documents.push(resource.Properties.PolicyDocument);
    }
  }
  const role = template.findResources('AWS::IAM::Role')[roleId];
  const managed = template.findResources('AWS::IAM::ManagedPolicy');
  for (const arn of role.Properties.ManagedPolicyArns ?? []) {
    const target = arn?.Ref === undefined ? undefined : managed[arn.Ref];
    if (target !== undefined) documents.push(target.Properties.PolicyDocument);
  }
  for (const inline of role.Properties.Policies ?? []) documents.push(inline.PolicyDocument);
  const found: string[] = [];
  for (const document of documents) {
    for (const statement of document.Statement) {
      if (!([] as unknown[]).concat(statement.Resource).includes('*')) continue;
      for (const action of ([] as string[]).concat(statement.Action)) {
        if (!INVALIDATION_ACTIONS.includes(action)) found.push(action);
      }
    }
  }
  return found;
}

interface PolicyDocumentStatement {
  Action: string | string[];
  Resource: unknown;
}

interface NagMetadata {
  rules_to_suppress: { id: string }[];
}

function nagErrors(stack: Stack) {
  return Annotations.fromStack(stack).findError('*', Match.stringLikeRegexp('AwsSolutions-.*'));
}

// CFR1 and CFR2 are warning-level rules, so the consumer suppressions only matter to this check.
function nagWarnings(stack: Stack) {
  return Annotations.fromStack(stack).findWarning('*', Match.stringLikeRegexp('AwsSolutions-.*'));
}

function suppressDocumented(assetsStack: Stack, assets: StaticAssets): void {
  NagSuppressions.addResourceSuppressionsByPath(
    assetsStack,
    '/AssetsStack/Assets/Distribution/Resource',
    CONSUMER_CHOICES,
  );
  NagSuppressions.addResourceSuppressionsByPath(
    assetsStack,
    SINGLETON_PATH,
    bucketDeploymentProvider(assets),
    true,
  );
}

describe('cdk-nag AwsSolutionsChecks', () => {
  test('both fixture stacks pass with only the documented suppressions', () => {
    const { app, stack, assets } = buildFixtureApp();
    const assetsStack = app.node.findChild('AssetsStack') as Stack;
    Aspects.of(app).add(new AwsSolutionsChecks({ verbose: true }));
    suppressDocumented(assetsStack, assets);
    app.synth();
    const text = (m: { id: string; entry: { data?: unknown } }) => `${m.id}: ${m.entry.data}`;
    expect(nagErrors(assetsStack).map(text)).toEqual([]);
    expect(nagErrors(stack).map(text)).toEqual([]);
    // a suppression with no effect, or a new warning-level finding, fails here
    expect(nagWarnings(assetsStack).map(text)).toEqual([]);
    expect(nagWarnings(stack).map(text)).toEqual([]);
  });

  test('without the consumer suppressions the warning-level findings appear', () => {
    const { app, assets } = buildFixtureApp();
    const assetsStack = app.node.findChild('AssetsStack') as Stack;
    Aspects.of(app).add(new AwsSolutionsChecks({ verbose: true }));
    NagSuppressions.addResourceSuppressionsByPath(
      assetsStack,
      SINGLETON_PATH,
      bucketDeploymentProvider(assets),
      true,
    );
    app.synth();
    const messages = nagWarnings(assetsStack).map((m) => String(m.entry.data));
    expect(messages.some((text) => text.includes('AwsSolutions-CFR1'))).toBe(true);
    expect(messages.some((text) => text.includes('AwsSolutions-CFR2'))).toBe(true);
  });

  // What a consumer's other BucketDeployment, or anything else that reaches the shared singleton role, could add.
  function plantedFindings(
    plant: PolicyStatement | ((singleton: LambdaFunction, stack: Stack) => void),
    options: { withoutWildcardResource?: boolean } = {},
  ) {
    const { app, assets } = buildFixtureApp();
    const assetsStack = app.node.findChild('AssetsStack') as Stack;
    Aspects.of(app).add(new AwsSolutionsChecks({ verbose: true }));
    NagSuppressions.addResourceSuppressionsByPath(
      assetsStack,
      '/AssetsStack/Assets/Distribution/Resource',
      CONSUMER_CHOICES,
    );
    NagSuppressions.addResourceSuppressionsByPath(
      assetsStack,
      SINGLETON_PATH,
      bucketDeploymentProvider(assets, options),
      true,
    );
    const singleton = assetsStack.node.findChild(SINGLETON_ID) as LambdaFunction;
    if (plant instanceof PolicyStatement) singleton.addToRolePolicy(plant);
    else plant(singleton, assetsStack);
    app.synth();
    return {
      assetsStack,
      iam5: nagErrors(assetsStack)
        .map((m) => String(m.entry.data))
        .filter((text) => text.includes('AwsSolutions-IAM5')),
    };
  }

  test('a grant on a bucket other than the two expected ones is reported by its resource', () => {
    const planted = plantedFindings(
      new PolicyStatement({
        actions: ['s3:GetObject*'],
        resources: ['arn:aws:s3:::some-other-bucket/*'],
      }),
    );
    const other = planted.iam5.filter((text) => text.includes('some-other-bucket'));
    expect(other).toHaveLength(1);
  });

  test('a non-wildcard action on * is not reported by cdk-nag, and the policy check reports it', () => {
    const clean = buildFixtureApp();
    const cleanStack = clean.app.node.findChild('AssetsStack') as Stack;
    expect(unexpectedActionsOnWildcardResource(cleanStack)).toEqual([]);
    const planted = plantedFindings(
      new PolicyStatement({ actions: ['sqs:SendMessage'], resources: ['*'] }),
    );
    // the limit docs/cdk-nag.md states: the Resource::* suppression keys on the resource alone, so cdk-nag
    // reports nothing at all for the planted grant (a non-wildcard action raises no Action:: finding either)
    expect(planted.iam5).toEqual([]);
    // the check the docs tell a consumer to keep: it names the action
    expect(unexpectedActionsOnWildcardResource(planted.assetsStack)).toEqual(['sqs:SendMessage']);
  });

  test('the Resource::* entry is what hides the planted action: without it the same grant is reported once', () => {
    const plantedGrant = new PolicyStatement({ actions: ['sqs:SendMessage'], resources: ['*'] });
    const wildcard = (text: string) => text.includes('AwsSolutions-IAM5[Resource::*]');
    // control: the fixture's own invalidation grant is already a Resource::* finding when the entry is absent
    const baseline = plantedFindings(() => {}, { withoutWildcardResource: true });
    expect(baseline.iam5.filter(wildcard)).toHaveLength(1);
    // cdk-nag raises Resource::* once per resource, so the planted action adds no second finding and is not named
    const planted = plantedFindings(plantedGrant, { withoutWildcardResource: true });
    expect(planted.iam5.filter(wildcard)).toHaveLength(1);
    expect(planted.iam5.some((text) => text.includes('sqs:SendMessage'))).toBe(false);
  });

  test('an asset bucket of another region is reported; the stack own asset bucket is not', () => {
    const assetBucket = (region: string) =>
      new PolicyStatement({
        actions: ['s3:GetObject*'],
        resources: [`arn:${Aws.PARTITION}:s3:::cdk-hnb659fds-assets-123456789012-${region}/*`],
      });
    const own = plantedFindings(assetBucket('us-east-1'));
    expect(own.iam5).toEqual([]);
    const other = plantedFindings(assetBucket('eu-west-1'));
    expect(
      other.iam5.filter((text) => text.includes('assets-123456789012-eu-west-1')),
    ).toHaveLength(1);
  });

  describe('unexpectedActionsOnWildcardResource covers the singleton role and only it', () => {
    const wildcardGrant = (action: string) =>
      new PolicyStatement({ actions: [action], resources: ['*'] });

    test('a * grant on another construct role passes', () => {
      const { app } = buildFixtureApp();
      const assetsStack = app.node.findChild('AssetsStack') as Stack;
      const other = new Role(assetsStack, 'Other', {
        assumedBy: new ServicePrincipal('lambda.amazonaws.com'),
      });
      other.addToPolicy(wildcardGrant('xray:PutTraceSegments'));
      // the grant is really in the template, so the empty answer is about scope and not about a missing grant
      Template.fromStack(assetsStack).hasResourceProperties(
        'AWS::IAM::Policy',
        Match.objectLike({
          PolicyDocument: {
            Statement: Match.arrayWith([
              Match.objectLike({ Action: 'xray:PutTraceSegments', Resource: '*' }),
            ]),
          },
        }),
      );
      expect(unexpectedActionsOnWildcardResource(assetsStack)).toEqual([]);
    });

    test('an inline * policy on the singleton role fails', () => {
      const planted = plantedFindings((singleton) => {
        const role = (singleton.role as Role).node.defaultChild as CfnRole;
        role.policies = [
          {
            policyName: 'Inline',
            policyDocument: {
              Version: '2012-10-17',
              Statement: [{ Effect: 'Allow', Action: 'sqs:SendMessage', Resource: '*' }],
            },
          },
        ];
      });
      expect(unexpectedActionsOnWildcardResource(planted.assetsStack)).toEqual(['sqs:SendMessage']);
    });

    test('a managed policy attached to the singleton role fails', () => {
      const planted = plantedFindings((singleton, stack) => {
        new ManagedPolicy(stack, 'Managed', {
          statements: [wildcardGrant('sns:Publish')],
          roles: [singleton.role as Role],
        });
      });
      expect(unexpectedActionsOnWildcardResource(planted.assetsStack)).toEqual(['sns:Publish']);
    });

    test('a managed policy the role names in its own ManagedPolicyArns fails', () => {
      const planted = plantedFindings((singleton, stack) => {
        // addManagedPolicy writes the policy into the role's ManagedPolicyArns and leaves the policy's Roles empty
        const policy = new ManagedPolicy(stack, 'ViaArns', {
          statements: [wildcardGrant('sns:Publish')],
        });
        (singleton.role as Role).addManagedPolicy(policy);
      });
      // control: the policy has no Roles, so the Roles route alone would not find it
      const policies = Template.fromStack(planted.assetsStack).findResources(
        'AWS::IAM::ManagedPolicy',
      );
      const viaArns = Object.values(policies).filter((p) =>
        JSON.stringify(p.Properties.PolicyDocument).includes('sns:Publish'),
      );
      expect(viaArns).toHaveLength(1);
      expect(viaArns[0].Properties.Roles).toBeUndefined();
      expect(unexpectedActionsOnWildcardResource(planted.assetsStack)).toEqual(['sns:Publish']);
    });

    test('an AWS::IAM::RolePolicy on the singleton role fails, and one on another role passes', () => {
      const document = {
        Version: '2012-10-17',
        Statement: [{ Effect: 'Allow', Action: 'sqs:SendMessage', Resource: '*' }],
      };
      const planted = plantedFindings((singleton, stack) => {
        const role = (singleton.role as Role).node.defaultChild as CfnRole;
        new CfnRolePolicy(stack, 'OnSingleton', {
          roleName: role.ref,
          policyName: 'OnSingleton',
          policyDocument: document,
        });
      });
      expect(unexpectedActionsOnWildcardResource(planted.assetsStack)).toEqual(['sqs:SendMessage']);

      const { app } = buildFixtureApp();
      const assetsStack = app.node.findChild('AssetsStack') as Stack;
      const other = new Role(assetsStack, 'Other', {
        assumedBy: new ServicePrincipal('lambda.amazonaws.com'),
      });
      new CfnRolePolicy(assetsStack, 'OnOther', {
        roleName: (other.node.defaultChild as CfnRole).ref,
        policyName: 'OnOther',
        policyDocument: document,
      });
      expect(unexpectedActionsOnWildcardResource(assetsStack)).toEqual([]);
    });
  });

  describe('an imported destination bucket', () => {
    function importedBucketStack() {
      const app = new App();
      const stack = new Stack(app, 'AssetsStack', {
        env: { account: '123456789012', region: 'us-east-1' },
      });
      const assets = new StaticAssets(stack, 'Assets', {
        bucket: Bucket.fromBucketName(stack, 'Existing', 'my-existing-bucket'),
      });
      Aspects.of(app).add(new AwsSolutionsChecks({ verbose: true }));
      return { app, stack, assets };
    }
    const importedEntry = 'Resource::arn:<AWS::Partition>:s3:::my-existing-bucket/*';
    const iam5 = (stack: Stack) =>
      nagErrors(stack)
        .map((m) => String(m.entry.data))
        .filter((text) => text.includes('AwsSolutions-IAM5'));

    test('has no logical id: the helper builds the literal ARN entry docs/cdk-nag.md gives', () => {
      const { assets } = importedBucketStack();
      expect(() => destinationEntry(assets)).not.toThrow();
      expect(destinationEntry(assets)).toBe(importedEntry);
    });

    test('imported by a plain ARN string, the entry is that string as cdk-nag prints it', () => {
      const app = new App();
      const stack = new Stack(app, 'AssetsStack', {
        env: { account: '123456789012', region: 'us-east-1' },
      });
      const assets = new StaticAssets(stack, 'Assets', {
        bucket: Bucket.fromBucketArn(stack, 'ByArn', 'arn:aws:s3:::my-arn-bucket'),
      });
      expect(destinationEntry(assets)).toBe('Resource::arn:aws:s3:::my-arn-bucket/*');
    });

    test('a bucket whose name is a token is refused by name rather than given an entry that matches nothing', () => {
      const app = new App();
      const stack = new Stack(app, 'AssetsStack', {
        env: { account: '123456789012', region: 'us-east-1' },
      });
      const name = new CfnParameter(stack, 'BucketName', { type: 'String' });
      const assets = new StaticAssets(stack, 'Assets', {
        bucket: Bucket.fromBucketName(stack, 'ByToken', name.valueAsString),
      });
      expect(() => destinationEntry(assets)).toThrow(
        /destinationEntry: the destination bucket name is a CDK token/,
      );
    });

    test('the documented suppressions cover it, and without its entry the finding names that ARN', () => {
      const covered = importedBucketStack();
      NagSuppressions.addResourceSuppressionsByPath(
        covered.stack,
        SINGLETON_PATH,
        bucketDeploymentProvider(covered.assets),
        true,
      );
      covered.app.synth();
      expect(iam5(covered.stack)).toEqual([]);

      const missing = importedBucketStack();
      const rules = bucketDeploymentProvider(missing.assets).map((rule) =>
        rule.id === 'AwsSolutions-IAM5'
          ? { ...rule, appliesTo: rule.appliesTo?.filter((entry) => entry !== importedEntry) }
          : rule,
      );
      NagSuppressions.addResourceSuppressionsByPath(missing.stack, SINGLETON_PATH, rules, true);
      missing.app.synth();
      expect(iam5(missing.stack).filter((text) => text.includes(importedEntry))).toHaveLength(1);
    });
  });

  test('an extra wildcard grant on the shared deployment role is still reported', () => {
    const { app, assets } = buildFixtureApp();
    const assetsStack = app.node.findChild('AssetsStack') as Stack;
    Aspects.of(app).add(new AwsSolutionsChecks({ verbose: true }));
    suppressDocumented(assetsStack, assets);
    // what another BucketDeployment in a consumer's stack could add to the shared singleton role
    const singleton = assetsStack.node.findChild(
      'Custom::CDKBucketDeployment8693BB64968944B69AAFB0CC9EB8756C',
    ) as LambdaFunction;
    singleton.addToRolePolicy(new PolicyStatement({ actions: ['kms:*'], resources: ['*'] }));
    app.synth();
    const planted = nagErrors(assetsStack).filter((m) => {
      const text = String(m.entry.data);
      return text.includes('AwsSolutions-IAM5') && text.includes('Action::kms:*');
    });
    expect(planted).toHaveLength(1);
  });

  test('the construct itself suppresses only the service-forced findings', () => {
    const { assets } = buildFixtureApp();
    const logBucket = assets.logBucket.node.defaultChild as CfnResource;
    const distribution = assets.distribution.node.defaultChild as CfnResource;
    const logRules = (logBucket.getMetadata('cdk_nag') as NagMetadata).rules_to_suppress;
    const distributionRules = (distribution.getMetadata('cdk_nag') as NagMetadata)
      .rules_to_suppress;
    expect(logRules.map((r) => r.id)).toEqual(['AwsSolutions-S1']);
    expect(distributionRules.map((r) => r.id)).toEqual(['AwsSolutions-CFR4']);
  });

  test('with a certificate the construct does not suppress CFR4', () => {
    const stack = new Stack(new App(), 'T', {
      env: { account: '123456789012', region: 'us-east-1' },
    });
    const cert = Certificate.fromCertificateArn(
      stack,
      'Cert',
      'arn:aws:acm:us-east-1:123456789012:certificate/example',
    );
    const assets = new StaticAssets(stack, 'Assets', {
      certificate: cert,
      domainNames: ['w.example.com'],
    });
    const distribution = assets.distribution.node.defaultChild as CfnResource;
    expect(distribution.getMetadata('cdk_nag')).toBeUndefined();
  });

  test('geoRestriction renders on the distribution and satisfies CFR1 with no suppression', () => {
    const cfr1 = (geoRestriction?: GeoRestriction) => {
      const app = new App();
      const stack = new Stack(app, 'G', { env: { account: '123456789012', region: 'us-east-1' } });
      new StaticAssets(stack, 'Assets', { geoRestriction });
      Aspects.of(app).add(new AwsSolutionsChecks());
      const template = Template.fromStack(stack);
      const warnings = Annotations.fromStack(stack).findWarning(
        '*',
        Match.stringLikeRegexp('AwsSolutions-CFR1.*'),
      );
      return { template, warnings };
    };
    const restricted = cfr1(GeoRestriction.allowlist('US', 'CA'));
    // CloudFront names an allow-list restriction with its own enum literal; the string below is that literal.
    restricted.template.hasResourceProperties(
      'AWS::CloudFront::Distribution',
      Match.objectLike({
        DistributionConfig: Match.objectLike({
          Restrictions: {
            GeoRestriction: { RestrictionType: 'whitelist', Locations: ['US', 'CA'] },
          },
        }),
      }),
    );
    expect(restricted.warnings).toHaveLength(0);
    // control: the same stack without the option is reported
    expect(cfr1().warnings).toHaveLength(1);
  });
});
