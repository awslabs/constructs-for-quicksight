// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QuickSightClient } from '@aws-sdk/client-quicksight';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import { refuse } from '../errors';
import { Identity, partitionOf } from '../placeholders';

export interface AwsOptions {
  readonly region?: string;
  readonly profile?: string;
}

export interface AwsContext {
  readonly quicksight: QuickSightClient;
  readonly identity: Identity;
}

export function resolveRegion(opts: AwsOptions): string {
  const region = opts.region ?? process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION;
  if (!region) refuse('--region is required (no AWS_REGION in the environment)');
  return region;
}

/**
 * Credentials come from the SDK default chain only; `profile` is a hint to that
 * chain, not a separate credential source. The account id and the partition are read
 * from STS on every call, with or without a profile, so the `{{account}}` and
 * `{{partition}}` placeholders, and every dataset ARN `cfq plan` builds, name the
 * account and partition the calls will run against.
 */
export async function createAwsContext(
  opts: AwsOptions,
  deps: { sts?: STSClient; quicksight?: QuickSightClient } = {},
): Promise<AwsContext> {
  const region = resolveRegion(opts);
  const credentials = fromNodeProviderChain(opts.profile ? { profile: opts.profile } : {});
  const sts = deps.sts ?? new STSClient({ region, credentials });
  const who = await sts.send(new GetCallerIdentityCommand({}));
  if (!who.Account) refuse('GetCallerIdentity returned no account id');
  const partition = (who.Arn && partitionOf(who.Arn)) || 'aws';
  const quicksight = deps.quicksight ?? new QuickSightClient({ region, credentials });
  return { quicksight, identity: { account: who.Account, region, partition } };
}
