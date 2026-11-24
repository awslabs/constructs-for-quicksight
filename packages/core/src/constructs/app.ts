// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { Construct } from 'constructs';
import type { IConstruct } from 'constructs';
import { RuleEngine } from '../rules';
import { isWholeToken, resolveIdentity } from './arn';
import type { AppIdentity } from './arn';
import { writeAssembly } from './manifest';
import type { CloudAssembly } from './manifest';
import { APP_MARKER, QuickSightResource } from './resource';

/** A region name: lowercase words joined by dashes and ending in a number (`us-east-1`, `us-gov-west-1`, `cn-north-1`, `us-isob-east-1`). */
const REGION_PATTERN = /^[a-z]{2,}(?:-[a-z]+)+-[0-9]+$/;
/** A partition name: `aws` or `aws-` and lowercase words (`aws-cn`, `aws-us-gov`, `aws-iso-b`). */
const PARTITION_PATTERN = /^aws(?:-[a-z]+)*$/;

export interface QuickSightAppProps {
  /** Directory `synth()` writes. Default `process.env.CFQ_OUTDIR`, else `cfq.out`. */
  readonly outdir?: string;
  /** Twelve digits. When absent, every rendering carries `{{account}}` for the adapters to resolve. */
  readonly awsAccountId?: string;
  /** When absent, renderings carry `{{region}}`. */
  readonly region?: string;
  /** Default `aws`. */
  readonly partition?: string;
  /** `${region}`, `${partition}`, `${account}` and `${id}` are substituted. Default `QuickSightApp.DEFAULT_CONSOLE_URL_PATTERN`. */
  readonly consoleUrlPattern?: string;
  /** Default `RuleEngine.standard()`. */
  readonly rules?: RuleEngine;
}

export class QuickSightApp extends Construct {
  /**
   * The public console pattern; resolves to the regional console host for the default partition `aws`,
   * `https://us-east-1.quicksight.aws.amazon.com/sn/dashboards/<id>` for a us-east-1 app (for any other partition the host is
   * unverified, and a user there sets `consoleUrlPattern`). Defined in core so `@cfq/core` needs nothing from `@cfq/cdk`; the
   * cdk package re-exports the same value as `CdkConstants.DEFAULT_CONSOLE_URL_PATTERN`. A static, not a module-level const,
   * so every jsii target sees it.
   */
  public static readonly DEFAULT_CONSOLE_URL_PATTERN: string =
    'https://${region}.quicksight.${partition}.amazon.com/sn/dashboards/${id}';

  public readonly outdir: string;
  /** What the app was given; `awsAccountId` and `region` stay undefined when absent, and renderings substitute tokens. */
  public readonly identity: AppIdentity;
  public readonly rules: RuleEngine;
  /** The pattern `dashboardUrl` resolves; the CDK adapter falls back to it when its own prop is unset. */
  public readonly consoleUrlPattern: string;

  constructor(props: QuickSightAppProps = {}) {
    super(undefined as unknown as Construct, '');
    if (props.awsAccountId !== undefined && !/^[0-9]{12}$/.test(props.awsAccountId)) {
      throw new Error(`QuickSightApp: awsAccountId must be 12 digits, got "${props.awsAccountId}"`);
    }
    // An empty string is a value the `??` defaults below would keep, and a later arn would read `arn:aws:quicksight::<account>:`
    // (a missing region) or `mkdir ''` would fail without naming the variable: each is refused here, naming where it came from.
    if (props.outdir === '') {
      throw new Error('QuickSightApp: outdir must not be empty; give a path or omit it');
    }
    if (props.outdir === undefined && process.env.CFQ_OUTDIR === '') {
      throw new Error('QuickSightApp: CFQ_OUTDIR is set but empty; unset it or give a path');
    }
    if (props.region === '') {
      throw new Error(
        'QuickSightApp: region must not be empty; give a region such as "us-east-1", or omit it so renderings carry {{region}}',
      );
    }
    if (props.partition === '') {
      throw new Error(
        'QuickSightApp: partition must not be empty; give a partition such as "aws", or omit it for the default',
      );
    }
    // The empty checks above run first, so an empty value draws its own text and not the pattern's. A region or partition holds
    // no `$`, `{` or `/`, so a value cannot carry a console URL token or a path segment into an arn or a URL.
    // A whole CDK token (`stack.region`, `Aws.PARTITION`, a CfnParameter) stands for a value that does not exist yet and passes
    // unchanged; a token mixed with literal text is judged by the pattern like any other text.
    if (
      props.region !== undefined &&
      !isWholeToken(props.region) &&
      !REGION_PATTERN.test(props.region)
    ) {
      throw new Error(
        `QuickSightApp: region ${JSON.stringify(props.region)} must match ${REGION_PATTERN.source}, such as "us-east-1"`,
      );
    }
    if (
      props.partition !== undefined &&
      !isWholeToken(props.partition) &&
      !PARTITION_PATTERN.test(props.partition)
    ) {
      throw new Error(
        `QuickSightApp: partition ${JSON.stringify(props.partition)} must match ${PARTITION_PATTERN.source}, such as "aws", "aws-cn" or "aws-us-gov"`,
      );
    }
    if (props.consoleUrlPattern === '') {
      throw new Error(
        'QuickSightApp: consoleUrlPattern must not be empty; give a pattern such as "https://${region}.quicksight.${partition}.amazon.com/sn/dashboards/${id}", or omit it for the default',
      );
    }
    this.outdir = props.outdir ?? process.env.CFQ_OUTDIR ?? 'cfq.out';
    this.identity = {
      awsAccountId: props.awsAccountId,
      region: props.region,
      partition: props.partition ?? 'aws',
    };
    this.rules = props.rules ?? RuleEngine.standard();
    this.consoleUrlPattern = props.consoleUrlPattern ?? QuickSightApp.DEFAULT_CONSOLE_URL_PATTERN;
    // The brand `QuickSightResource.app` tests for, so resource.ts needs no value import of this file.
    Object.defineProperty(this, APP_MARKER, { value: true });
  }

  /** `consoleUrlPattern` with `${region}`, `${partition}` and `${account}` from the identity (tokens where unset) and `${id}` from the argument. */
  public dashboardUrl(id: string): string {
    const resolved = resolveIdentity(this.identity);
    const substitutions: { [token: string]: string } = {
      '${region}': resolved.region,
      '${partition}': resolved.partition,
      '${account}': resolved.account,
      '${id}': id,
    };
    // One pass over the pattern: a replacement is never scanned again, so an id that spells `${region}` stays literal and no
    // half-substituted URL is observable. The function form reads no `$` pattern of String.replace.
    return this.consoleUrlPattern.replace(
      /\$\{(?:region|partition|account|id)\}/g,
      (token) => substitutions[token]!,
    );
  }

  /** Every resource in the tree, in construct order (depth first, children after parent). */
  public resources(): QuickSightResource[] {
    const out: QuickSightResource[] = [];
    const walk = (c: IConstruct): void => {
      // The brand test, never `instanceof`: a resource of a second loaded copy of the package counts.
      if (QuickSightResource.isQuickSightResource(c)) {
        out.push(c as QuickSightResource);
      }
      for (const child of c.node.children) {
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  public synth(): CloudAssembly {
    return writeAssembly(this, this.outdir);
  }
}
