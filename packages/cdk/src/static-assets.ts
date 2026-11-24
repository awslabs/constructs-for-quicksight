// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { FamilyDashboardOutput, FormulaFile } from '@cfq/core';
import { stage } from '@cfq/widgets';
import { CfnResource, Token } from 'aws-cdk-lib';
import { ICertificate } from 'aws-cdk-lib/aws-certificatemanager';
import {
  AllowedMethods,
  CachePolicy,
  Distribution,
  GeoRestriction,
  HttpVersion,
  SecurityPolicyProtocol,
  ViewerProtocolPolicy,
} from 'aws-cdk-lib/aws-cloudfront';
import { S3BucketOrigin } from 'aws-cdk-lib/aws-cloudfront-origins';
import {
  BlockPublicAccess,
  Bucket,
  BucketEncryption,
  IBucket,
  ObjectOwnership,
} from 'aws-cdk-lib/aws-s3';
import { BucketDeployment, Source } from 'aws-cdk-lib/aws-s3-deployment';
import { S3_SERVER_ACCESS_LOGS_USE_BUCKET_POLICY } from 'aws-cdk-lib/cx-api';
import { Construct } from 'constructs';
import { CdkConstants } from './constants';

/** Writes the metadata cdk-nag reads, without depending on cdk-nag. Only for findings the service forces. */
function suppressNag(resource: CfnResource, rules: { id: string; reason: string }[]): void {
  const existing = resource.getMetadata('cdk_nag')?.rules_to_suppress ?? [];
  resource.addMetadata('cdk_nag', { rules_to_suppress: [...existing, ...rules] });
}

/**
 * The path of the first CDK token in `value`, or undefined. `Token.isUnresolved` is asked of every value and
 * every object key, so string, list and number tokens and `Lazy` or other `IResolvable` values are all found;
 * arrays and plain objects are walked into. A value with its own `toJSON` is replaced by its result before it is
 * asked, with the member name as the argument, as the serializer does, so a token or `IResolvable` that only a
 * `toJSON` returns is found at the member that holds the object. A cycle is not followed (serializing it fails on
 * its own).
 */
function findToken(
  value: unknown,
  at: string,
  key: string = '',
  ancestors: Set<object> = new Set(),
): string | undefined {
  if (value !== null && typeof value === 'object' && ancestors.has(value)) {
    return undefined;
  }
  let current = value;
  if (current !== null && typeof current === 'object' && !Token.isUnresolved(current)) {
    const toJSON = (current as { toJSON?: unknown }).toJSON;
    if (typeof toJSON === 'function') {
      current = toJSON.call(current, key);
    }
  }
  if (Token.isUnresolved(current)) {
    return at;
  }
  if (current === null || typeof current !== 'object') {
    return undefined;
  }
  // The object the caller holds is the ancestor, not the fresh value its toJSON returned.
  ancestors.add(value as object);
  try {
    if (Array.isArray(current)) {
      for (let i = 0; i < current.length; i++) {
        const found = findToken(current[i], `${at}[${i}]`, String(i), ancestors);
        if (found !== undefined) return found;
      }
      return undefined;
    }
    for (const [name, member] of Object.entries(current)) {
      const here = /^[A-Za-z_$][\w$]*$/.test(name)
        ? `${at}.${name}`
        : `${at}[${JSON.stringify(name)}]`;
      if (Token.isUnresolved(name)) return `${here} (the key)`;
      const found = findToken(member, here, name, ancestors);
      if (found !== undefined) return found;
    }
    return undefined;
  } finally {
    ancestors.delete(value as object);
  }
}

export interface StaticAssetsProps {
  /**
   * Bucket to publish into. Default: a new bucket with public access blocked, SSL enforced, S3-managed encryption.
   * An imported bucket (`Bucket.fromBucketName` and the like) gets no bucket policy from this construct: grant the
   * distribution's origin access control read on it yourself, or the pages return 403.
   * No bucket is pruned, a supplied one or the one this construct creates: the deployments add their
   * content-hashed files and delete nothing. Several `StaticAssets` (two stages, two stacks) can share one bucket
   * without removing each other's files, and a dashboard deployed from an earlier version of the formulas keeps
   * the file its definition names: the dashboards live in a stack that deploys after this one, so a prune here
   * would delete the old file while the live dashboard still points at it (404 until the dashboard stack
   * updates, and for good if that update rolls back). Stale files stay until you remove them.
   */
  readonly bucket?: IBucket;
  /**
   * Bucket for S3 and CloudFront access logs. Default: a new bucket; it is the one bucket that is not itself logged.
   * A caller-provided bucket needs `objectOwnership: ObjectOwnership.OBJECT_WRITER` (CloudFront standard logging
   * writes with ACLs, which `BUCKET_OWNER_ENFORCED` forbids).
   */
  readonly logBucket?: IBucket;
  /** Directory `stage()` from `@cfq/widgets` writes the deployable tree into (`static/`, `formulas/`). Default: a fresh temporary directory. */
  readonly assetDirectory?: string;
  /** WAF web ACL ARN to attach to the distribution. Default: none. */
  readonly webAclId?: string;
  /**
   * Countries the distribution serves or refuses (`GeoRestriction.allowlist('US', 'CA')`). Default: none, so
   * cdk-nag reports AwsSolutions-CFR1; set it when every dashboard reader is inside a known set of countries.
   */
  readonly geoRestriction?: GeoRestriction;
  /** ACM certificate (us-east-1) for `domainNames`. Required when `domainNames` is given. */
  readonly certificate?: ICertificate;
  /**
   * Alternate domain names for the distribution. Required when `certificate` is given. The URLs this construct
   * hands out use the first entry that is not a wildcard (`*.example.com` names no host a browser can fetch).
   */
  readonly domainNames?: string[];
}

/**
 * Publishes the `@cfq/widgets` pages through S3 and CloudFront and hands out the URLs that
 * `QuickSightDashboard` substitutes for `${katex_widget_url}`, `${lineage_viewer_url}` and
 * `${formulas_base_url}`.
 *
 * Layout: the tree `stage()` writes (`static/katex-<12hex>.html`, `static/lineage-<12hex>.html`, the
 * vendored libraries under `static/`) and `formulas/<slug>-<12hex>.json` for the per-dashboard formula
 * files. The widget fetches only `../formulas/<slug>-<12hex>.json` relative to its own key, so the two
 * prefixes must stay siblings.
 *
 * Access: the buckets are never public. The distribution reads the asset bucket through origin access
 * control (SigV4 signed by CloudFront, bucket policy scoped to this distribution's ARN). The distribution
 * itself is reachable from any browser, because QuickSight loads the widget page in the viewer's browser;
 * it serves only the widget code and the formula files, so attach `webAclId` where that is not acceptable.
 */
export class StaticAssets extends Construct {
  public readonly bucket: IBucket;
  public readonly logBucket: IBucket;
  public readonly distribution: Distribution;
  /**
   * The deployment that uploads the widget pages under `static/`. A dashboard whose definition names a page
   * depends on it (`node.addDependency(assets.deployment)`), so the page exists before the dashboard is created.
   */
  public readonly deployment: BucketDeployment;
  /** `https://<domain>/static/katex-<12hex>.html`; a token unless `domainNames` is given. */
  public readonly widgetUrl: string;
  /** `https://<domain>/static/lineage-<12hex>.html`. */
  public readonly lineageViewerUrl: string;
  /** `https://<domain>/formulas/`, the prefix the per-dashboard formula files are written under. */
  public readonly formulasBaseUrl: string;
  private formulaDeployment?: BucketDeployment;
  private readonly formulaNames = new Set<string>();

  constructor(scope: Construct, id: string, props: StaticAssetsProps = {}) {
    super(scope, id);
    if (props.domainNames?.length && !props.certificate) {
      throw new Error(`${this.node.path}: domainNames requires certificate`);
    }
    if (props.certificate && !props.domainNames?.length) {
      throw new Error(`${this.node.path}: certificate requires at least one domainNames entry`);
    }
    const hostName = props.domainNames?.find((name) => !name.startsWith('*.'));
    if (props.domainNames?.length && hostName === undefined) {
      throw new Error(
        `${this.node.path}: domainNames holds only wildcards (${props.domainNames.join(', ')}); add the host name the widget URLs use`,
      );
    }

    // Without this flag aws-cdk-lib 2.x grants S3 server access log delivery with the legacy LogDeliveryWrite
    // ACL on the log bucket (cfn-lint W3045). It is set on this construct, before any child exists, so the
    // grant is a bucket policy statement for the logging service principal whatever the caller's app context says.
    this.node.setContext(S3_SERVER_ACCESS_LOGS_USE_BUCKET_POLICY, true);

    this.logBucket =
      props.logBucket ??
      new Bucket(this, 'LogBucket', {
        blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
        enforceSSL: true,
        encryption: BucketEncryption.S3_MANAGED,
        // CloudFront standard logging writes with ACLs, which BucketOwnerEnforced forbids.
        objectOwnership: ObjectOwnership.OBJECT_WRITER,
      });
    if (!props.logBucket) {
      suppressNag(this.logBucket.node.defaultChild as CfnResource, [
        {
          id: 'AwsSolutions-S1',
          reason:
            "This bucket receives the S3 and CloudFront access logs of StaticAssets and is not itself logged (cdk-nag's documented exception for logging buckets).",
        },
      ]);
    }

    this.bucket =
      props.bucket ??
      new Bucket(this, 'Bucket', {
        blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
        enforceSSL: true,
        encryption: BucketEncryption.S3_MANAGED,
        objectOwnership: ObjectOwnership.BUCKET_OWNER_ENFORCED,
        serverAccessLogsBucket: this.logBucket,
        serverAccessLogsPrefix: 's3/',
      });

    const custom = Boolean(props.certificate);
    this.distribution = new Distribution(this, 'Distribution', {
      comment: `${this.node.path} QuickSight widgets`,
      defaultBehavior: {
        origin: S3BucketOrigin.withOriginAccessControl(this.bucket),
        viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        allowedMethods: AllowedMethods.ALLOW_GET_HEAD,
        cachePolicy: CachePolicy.CACHING_OPTIMIZED,
      },
      httpVersion: HttpVersion.HTTP2_AND_3,
      enableLogging: true,
      logBucket: this.logBucket,
      logFilePrefix: 'cloudfront/',
      webAclId: props.webAclId,
      geoRestriction: props.geoRestriction,
      certificate: props.certificate,
      domainNames: props.domainNames,
      // With the default *.cloudfront.net certificate CloudFront pins the policy to TLSv1 whatever is
      // asked, so the floor is set only when a certificate makes it effective.
      minimumProtocolVersion: custom ? SecurityPolicyProtocol.TLS_V1_2_2021 : undefined,
    });
    if (!custom) {
      suppressNag(this.distribution.node.defaultChild as CfnResource, [
        {
          id: 'AwsSolutions-CFR4',
          reason:
            'With the default *.cloudfront.net certificate CloudFront sets the viewer security policy to TLSv1 regardless of MinimumProtocolVersion; pass certificate and domainNames to enforce TLS 1.2.',
        },
      ]);
    }

    // A fresh directory per construct: two StaticAssets in one process never write over each other's tree.
    const ownTemp = props.assetDirectory === undefined;
    const assetDirectory =
      props.assetDirectory ?? fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-static-assets-'));
    // Writes static/ and formulas/ under assetDirectory; refuses a missing or altered vendored tree.
    const pages = stage(assetDirectory);
    // The page names are content hashes, so a page never changes under its name: nothing under static/ is
    // pruned, or a redeploy would delete the page a dashboard deployed earlier still points at (a 403 through
    // origin access control). Stale pages cost storage only.
    this.deployment = new BucketDeployment(this, 'Widgets', {
      sources: [Source.asset(path.join(assetDirectory, 'static'))],
      destinationBucket: this.bucket,
      destinationKeyPrefix: CdkConstants.STATIC_PREFIX,
      prune: false,
      distribution: this.distribution,
      distributionPaths: [`/${CdkConstants.STATIC_PREFIX}*`],
    });
    if (ownTemp) {
      // Source.asset staged the tree into the assembly when the deployment was created; the temp copy is done.
      // nosemgrep: fs-remove-or-write-non-literal-path -- the directory was created by mkdtemp above, never named by a caller
      fs.rmSync(assetDirectory, { recursive: true, force: true });
    }

    const domain = hostName ?? this.distribution.distributionDomainName;
    this.widgetUrl = `https://${domain}/${CdkConstants.STATIC_PREFIX}${pages.widget}`;
    this.lineageViewerUrl = `https://${domain}/${CdkConstants.STATIC_PREFIX}${pages.lineage}`;
    this.formulasBaseUrl = `https://${domain}/${CdkConstants.FORMULAS_PREFIX}`;
  }

  /**
   * Publish the formula file of one dashboard that `DashboardFamilyBuilder` built: pass an element of
   * `toDashboards()` as it is. The file is uploaded as `formulas/<output.formulaFileName>` with the bytes that
   * name's hash was taken over, so it is the file the dashboard definition's `ContentUrl` already names. This is
   * the method to use from every language. The file name does not depend on member order (core serializes with
   * sorted keys), so an output that went to another language and came back, rebuilt in that language's member
   * order, names the same file.
   *
   * Refused, by dashboard name, when `FormulaFile.fileName(output.name, output.formulaPayload)` is not
   * `output.formulaFileName`: the payload was edited after the builder named it, and the dashboard would point
   * at a file that is never uploaded. Refused too when the payload holds a CDK token (a value that resolves only
   * at deploy time), because the hash would cover the token's placeholder text.
   */
  public addDashboardFormulas(output: FamilyDashboardOutput): void {
    // The spread turns the struct into the object type the raw method takes, as FormulaPayload.compactJson does.
    this.publishFormula(
      output.name,
      { ...output.formulaPayload },
      'addDashboardFormulas',
      output.formulaFileName,
    );
  }

  /**
   * Publish one raw formula body as `formulas/<FormulaFile.fileName(name, body)>` and return the widget URL that
   * renders it. Use `addDashboardFormulas` for a builder's output; this method is for a body you produced
   * yourself. `name` is the dashboard's name and `body` its payload; the file is named by core's
   * `FormulaFile.fileName`, the one implementation every package shares, and its bytes are
   * `FormulaFile.serialize(body)`, the bytes the name's hash was taken over.
   *
   * The body takes resolved values: a CDK token anywhere in it (a string, list or number token, or a `Lazy` or
   * other `IResolvable` value) is refused, naming the member, because the hash would cover the token's
   * placeholder text while the upload carries the deploy-time value.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  public addFormulaJson(name: string, body: { [key: string]: any }): string {
    return this.publishFormula(name, body, 'addFormulaJson');
  }

  /**
   * The one path both public methods take: the name is computed once here and is the name the upload uses.
   * `expectedFileName` is the name a builder already put in a dashboard definition; a body that does not
   * hash to it is refused.
   */
  private publishFormula(
    name: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
    body: { [key: string]: any },
    method: 'addFormulaJson' | 'addDashboardFormulas',
    expectedFileName?: string,
  ): string {
    if (this.formulaNames.has(name)) {
      throw new Error(`${this.node.path}: formula name ${JSON.stringify(name)} was already added`);
    }
    const token = findToken(body, 'body');
    if (token !== undefined) {
      throw new Error(
        `${this.node.path}: the body of formula ${JSON.stringify(name)} holds a CDK token at ${token}; formula bodies take resolved values; resolve tokens before ${method}`,
      );
    }
    // The body is serialized once, here: toJSON runs during this call and never again on the caller's objects.
    const serialized = FormulaFile.serialize(body);
    // The text is canonical JSON, so parsing it gives plain objects, arrays and scalars, and serializing that copy
    // gives the same text. The copy is walked for tokens, which catches a toJSON that returned a different value
    // when the serializer called it than when the member walk did, and it is what the name's hash is taken over.
    const written: { [key: string]: unknown } = JSON.parse(serialized);
    const writtenToken = findToken(written, 'body');
    if (writtenToken !== undefined) {
      throw new Error(
        `${this.node.path}: the body of formula ${JSON.stringify(name)} holds a CDK token at ${writtenToken} in its serialized form; formula bodies take resolved values; resolve tokens before ${method}`,
      );
    }
    const fileName = FormulaFile.fileName(name, written);
    if (expectedFileName !== undefined && fileName !== expectedFileName) {
      throw new Error(
        `${this.node.path}: the formula payload of dashboard ${JSON.stringify(name)} serializes to ${JSON.stringify(fileName)}, not ${JSON.stringify(expectedFileName)}, the file its definition names; pass the output of toDashboards() unchanged`,
      );
    }
    if (!new RegExp(FormulaFile.PATTERN).test(fileName)) {
      // Unreachable from any input (FormulaFile.slug never returns '' and fileName matches PATTERN by
      // construction); the guard cross-checks the widget's fetch rule against a future core change.
      throw new Error(
        `${this.node.path}: formula name ${JSON.stringify(name)} yields the file name ${JSON.stringify(fileName)}, which the widget would not fetch (FormulaFile.PATTERN ${FormulaFile.PATTERN})`,
      );
    }
    this.formulaNames.add(name);
    // The bytes the hash in fileName was taken over: the one serialization above, never a second one of the body.
    const source = Source.data(fileName, serialized);
    if (!this.formulaDeployment) {
      this.formulaDeployment = new BucketDeployment(this, 'Formulas', {
        sources: [source],
        destinationBucket: this.bucket,
        destinationKeyPrefix: CdkConstants.FORMULAS_PREFIX,
        // Never pruned, as under static/: content-hashed names make a stale file harmless, and the dashboards
        // that name these files are deployed by a stack that runs after this one, so a prune would delete the
        // old file while the live dashboard still points at it (and for good if that stack's update rolls back).
        prune: false,
        distribution: this.distribution,
        distributionPaths: [`/${CdkConstants.FORMULAS_PREFIX}*`],
      });
    } else {
      this.formulaDeployment.addSource(source);
    }
    return `${this.widgetUrl}?table=../${CdkConstants.FORMULAS_PREFIX}${encodeURIComponent(fileName)}`;
  }
}
