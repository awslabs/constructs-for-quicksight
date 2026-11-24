// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { stage } from '@cfq/widgets';
import { App, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { Certificate } from 'aws-cdk-lib/aws-certificatemanager';
import { Bucket, ObjectOwnership } from 'aws-cdk-lib/aws-s3';
import { BucketDeployment } from 'aws-cdk-lib/aws-s3-deployment';
import { CdkConstants } from '../src/constants';
import { StaticAssets } from '../src/static-assets';

const cdk = () =>
  new Stack(new App(), 'TestStack', { env: { account: '123456789012', region: 'us-east-1' } });
const tmp = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
// The page names are content hashes, so staging once here yields the names the construct computes.
const pages = stage(tmp('cfq-widgets-'));

const CERT_ARN = 'arn:aws:acm:us-east-1:123456789012:certificate/widgets-example';

describe('StaticAssets', () => {
  test('creates a locked-down asset bucket logging to a log bucket', () => {
    const stack = cdk();
    new StaticAssets(stack, 'Assets');
    const t = Template.fromStack(stack);
    t.resourceCountIs('AWS::S3::Bucket', 2);
    t.hasResourceProperties(
      'AWS::S3::Bucket',
      Match.objectLike({
        PublicAccessBlockConfiguration: {
          BlockPublicAcls: true,
          BlockPublicPolicy: true,
          IgnorePublicAcls: true,
          RestrictPublicBuckets: true,
        },
        BucketEncryption: {
          ServerSideEncryptionConfiguration: [
            { ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } },
          ],
        },
        OwnershipControls: { Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }] },
        LoggingConfiguration: Match.objectLike({ LogFilePrefix: 's3/' }),
      }),
    );
    // every bucket policy denies non-TLS access
    const policies = Object.values(t.findResources('AWS::S3::BucketPolicy'));
    expect(policies.length).toBe(2);
    for (const p of policies) {
      expect(JSON.stringify(p.Properties.PolicyDocument)).toContain(
        '"aws:SecureTransport":"false"',
      );
    }
  });

  test('renders no legacy AccessControl property on any bucket, with or without the caller enabling the CDK feature flag', () => {
    const plain = cdk();
    new StaticAssets(plain, 'Assets');
    new StaticAssets(plain, 'Second');
    const flagged = new Stack(
      new App({ context: { '@aws-cdk/aws-s3:serverAccessLogsUseBucketPolicy': true } }),
      'FlaggedStack',
      { env: { account: '123456789012', region: 'us-east-1' } },
    );
    new StaticAssets(flagged, 'Assets');
    for (const stack of [plain, flagged]) {
      const buckets = Object.values(Template.fromStack(stack).findResources('AWS::S3::Bucket'));
      expect(buckets.length).toBeGreaterThanOrEqual(2);
      for (const bucket of buckets) {
        expect(Object.keys(bucket.Properties)).not.toContain('AccessControl');
      }
    }
  });

  test('grants the S3 logging service on the log bucket by bucket policy, scoped to the asset bucket', () => {
    const stack = cdk();
    new StaticAssets(stack, 'Assets');
    const t = Template.fromStack(stack);
    const policies = Object.values(t.findResources('AWS::S3::BucketPolicy'));
    const grants = policies.flatMap((policy) =>
      (policy.Properties.PolicyDocument.Statement as Record<string, unknown>[])
        .filter(
          (statement) =>
            JSON.stringify(statement.Principal) === '{"Service":"logging.s3.amazonaws.com"}',
        )
        .map((statement) => ({ policy, statement })),
    );
    expect(grants).toHaveLength(1);
    const { policy, statement } = grants[0];
    expect(statement.Effect).toBe('Allow');
    expect(statement.Action).toBe('s3:PutObject');
    // the policy is attached to the log bucket, and the grant covers only the S3 server-access-log prefix
    expect(JSON.stringify(policy.Properties.Bucket)).toContain('LogBucket');
    expect(JSON.stringify(statement.Resource)).toContain('/s3/*');
    expect(JSON.stringify(statement.Condition)).toContain('"aws:SourceAccount":"123456789012"');
    expect(JSON.stringify(statement.Condition)).toContain('aws:SourceArn');
  });

  test('serves the bucket through CloudFront with origin access control, HTTPS only, logging on', () => {
    const stack = cdk();
    const assets = new StaticAssets(stack, 'Assets');
    const t = Template.fromStack(stack);
    t.resourceCountIs('AWS::CloudFront::OriginAccessControl', 1);
    t.hasResourceProperties('AWS::CloudFront::OriginAccessControl', {
      OriginAccessControlConfig: Match.objectLike({
        OriginAccessControlOriginType: 's3',
        SigningBehavior: 'always',
        SigningProtocol: 'sigv4',
      }),
    });
    t.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        Enabled: true,
        HttpVersion: 'http2and3',
        DefaultCacheBehavior: Match.objectLike({
          ViewerProtocolPolicy: 'redirect-to-https',
          AllowedMethods: ['GET', 'HEAD'],
        }),
        Origins: [
          Match.objectLike({
            OriginAccessControlId: Match.anyValue(),
            S3OriginConfig: { OriginAccessIdentity: '' },
          }),
        ],
        Logging: Match.objectLike({ Prefix: 'cloudfront/' }),
      }),
    });
    // the bucket policy lets only this distribution read
    const policyText = JSON.stringify(
      Object.values(t.findResources('AWS::S3::BucketPolicy')).map(
        (p) => p.Properties.PolicyDocument,
      ),
    );
    expect(policyText).toContain('cloudfront.amazonaws.com');
    expect(policyText).toContain('AWS:SourceArn');
    expect(assets.distribution).toBeDefined();
  });

  test('stages the @cfq/widgets pages into assetDirectory, deploys static/ without pruning and invalidates it', () => {
    const stack = cdk();
    const assetDirectory = tmp('cfq-static-assets-');
    const assets = new StaticAssets(stack, 'Assets', { assetDirectory });
    const t = Template.fromStack(stack);
    // Page names are content hashes: an older page a deployed dashboard still points at is never pruned away.
    t.hasResourceProperties(
      'Custom::CDKBucketDeployment',
      Match.objectLike({
        DestinationBucketKeyPrefix: CdkConstants.STATIC_PREFIX,
        Prune: false,
        DistributionPaths: ['/static/*'],
      }),
    );
    expect(assets.deployment).toBeInstanceOf(BucketDeployment);
    expect(assets.deployment.node.path).toBe('TestStack/Assets/Widgets');
    // the staged tree is what stage() writes: the two content-hashed pages and the vendored libraries under static/
    expect(pages.widget).toMatch(/^katex-[0-9a-f]{12}\.html$/);
    expect(pages.lineage).toMatch(/^lineage-[0-9a-f]{12}\.html$/);
    expect(fs.existsSync(path.join(assetDirectory, 'static', pages.widget))).toBe(true);
    expect(fs.existsSync(path.join(assetDirectory, 'static', pages.lineage))).toBe(true);
    expect(fs.existsSync(path.join(assetDirectory, 'static', 'katex', 'katex.min.js'))).toBe(true);
    expect(fs.existsSync(path.join(assetDirectory, 'static', 'd3.min.js'))).toBe(true);
    // the deployment's source is <assetDirectory>/static itself: the synthesized asset has the widget page at its root
    const assembly = App.of(stack)!.synth();
    const assetDirs = fs
      .readdirSync(assembly.directory)
      .filter((name) => name.startsWith('asset.'))
      .map((name) => path.join(assembly.directory, name));
    const staged = assetDirs.find((dir) => fs.existsSync(path.join(dir, pages.widget)));
    expect(staged).toBeDefined();
    expect(fs.existsSync(path.join(staged!, 'katex', 'katex.min.js'))).toBe(true);
    expect(fs.existsSync(path.join(staged!, 'static'))).toBe(false);
  });

  test('removes the temporary asset directory it made once the tree is staged, and keeps a given one', () => {
    // Other test files make their own temporary directories at the same time, so the construct gets a private
    // temp root for this row (os.tmpdir() reads TMPDIR on each call) and the root must be empty afterwards.
    const root = tmp('cfq-static-assets-root-');
    const previous = process.env.TMPDIR;
    process.env.TMPDIR = root;
    try {
      const stack = cdk();
      new StaticAssets(stack, 'Assets');
      expect(fs.readdirSync(root)).toEqual([]);
    } finally {
      if (previous === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previous;
    }
    const assetDirectory = tmp('cfq-static-assets-given-');
    new StaticAssets(cdk(), 'Given', { assetDirectory });
    expect(fs.existsSync(path.join(assetDirectory, 'static', pages.widget))).toBe(true);
  });

  test('widgetUrl, lineageViewerUrl and formulasBaseUrl point at the distribution domain', () => {
    const stack = cdk();
    const assets = new StaticAssets(stack, 'Assets');
    const cases: Array<[string, string]> = [
      [assets.widgetUrl, `/static/${pages.widget}`],
      [assets.lineageViewerUrl, `/static/${pages.lineage}`],
      [assets.formulasBaseUrl, '/formulas/'],
    ];
    for (const [url, tail] of cases) {
      const resolved = stack.resolve(url);
      expect(resolved['Fn::Join'][1][0]).toBe('https://');
      expect(resolved['Fn::Join'][1][1]['Fn::GetAtt'][1]).toBe('DomainName');
      expect(resolved['Fn::Join'][1][2]).toBe(tail);
    }
  });

  test('uses a custom domain, certificate and TLS 1.2 when given', () => {
    const stack = cdk();
    const cert = Certificate.fromCertificateArn(stack, 'Cert', CERT_ARN);
    const assets = new StaticAssets(stack, 'Assets', {
      certificate: cert,
      domainNames: ['widgets.example.com'],
      webAclId: 'arn:aws:wafv2:us-east-1:123456789012:global/webacl/w/1',
    });
    Template.fromStack(stack).hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        Aliases: ['widgets.example.com'],
        ViewerCertificate: Match.objectLike({
          MinimumProtocolVersion: 'TLSv1.2_2021',
          SslSupportMethod: 'sni-only',
        }),
        WebACLId: 'arn:aws:wafv2:us-east-1:123456789012:global/webacl/w/1',
      }),
    });
    expect(assets.widgetUrl).toBe(`https://widgets.example.com/static/${pages.widget}`);
    expect(assets.formulasBaseUrl).toBe('https://widgets.example.com/formulas/');
  });

  test('builds the URLs on the first non-wildcard alias and refuses an all-wildcard list', () => {
    const stack = cdk();
    const cert = Certificate.fromCertificateArn(stack, 'Cert', CERT_ARN);
    const assets = new StaticAssets(stack, 'Assets', {
      certificate: cert,
      domainNames: ['*.example.com', 'widgets.example.com'],
    });
    expect(assets.widgetUrl).toBe(`https://widgets.example.com/static/${pages.widget}`);
    Template.fromStack(stack).hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({ Aliases: ['*.example.com', 'widgets.example.com'] }),
    });
    expect(
      () => new StaticAssets(stack, 'Wild', { certificate: cert, domainNames: ['*.example.com'] }),
    ).toThrow(/TestStack\/Wild: domainNames holds only wildcards \(\*\.example\.com\)/);
  });

  test('accepts a caller-provided bucket and log bucket and creates none', () => {
    const stack = cdk();
    const bucket = new Bucket(stack, 'Mine', { enforceSSL: true });
    // CloudFront standard logging writes with ACLs, so a caller's log bucket allows object-writer ownership.
    const logs = new Bucket(stack, 'MyLogs', {
      enforceSSL: true,
      objectOwnership: ObjectOwnership.OBJECT_WRITER,
    });
    const assets = new StaticAssets(stack, 'Assets', { bucket, logBucket: logs });
    expect(assets.bucket).toBe(bucket);
    expect(assets.logBucket).toBe(logs);
    Template.fromStack(stack).resourceCountIs('AWS::S3::Bucket', 2);
  });

  test('refuses domainNames without a certificate and a certificate without domainNames', () => {
    expect(() => new StaticAssets(cdk(), 'A', { domainNames: ['w.example.com'] })).toThrow(
      /TestStack\/A: domainNames requires certificate/,
    );
    const stack = cdk();
    const cert = Certificate.fromCertificateArn(stack, 'Cert', CERT_ARN);
    expect(() => new StaticAssets(stack, 'B', { certificate: cert })).toThrow(
      /TestStack\/B: certificate requires at least one domainNames entry/,
    );
  });
});
