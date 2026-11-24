// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QuickSightClient } from '@aws-sdk/client-quicksight';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { mockClient } from 'aws-sdk-client-mock';
import { createAwsContext } from '../../src/aws/context';

const ACCOUNT = '123456789012';
const REGION_VARIABLES = ['AWS_REGION', 'AWS_DEFAULT_REGION'] as const;

/** Runs `body` with the two region variables set to `values`; a variable left out is removed. */
async function withRegionEnv(
  values: Partial<Record<(typeof REGION_VARIABLES)[number], string>>,
  body: () => Promise<void>,
): Promise<void> {
  const saved = REGION_VARIABLES.map((name) => [name, process.env[name]] as const);
  for (const name of REGION_VARIABLES) {
    const value = values[name];
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
  try {
    await body();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  }
}

describe('createAwsContext', () => {
  const stsMock = mockClient(STSClient);
  beforeEach(() => stsMock.reset());

  it('reads the account id from STS and keeps the region', async () => {
    stsMock
      .on(GetCallerIdentityCommand)
      .resolves({ Account: ACCOUNT, Arn: `arn:aws:iam::${ACCOUNT}:user/dev` });
    const ctx = await createAwsContext(
      { region: 'us-west-2' },
      { sts: new STSClient({ region: 'us-west-2' }) },
    );
    expect(ctx.identity).toEqual({ account: ACCOUNT, region: 'us-west-2', partition: 'aws' });
    expect(ctx.quicksight).toBeInstanceOf(QuickSightClient);
    expect(await ctx.quicksight.config.region()).toBe('us-west-2');
  });

  it('reads the partition from the caller ARN and defaults it to aws when the response has none', async () => {
    stsMock
      .on(GetCallerIdentityCommand)
      .resolves({ Account: ACCOUNT, Arn: `arn:aws-cn:iam::${ACCOUNT}:user/dev` });
    const cn = await createAwsContext(
      { region: 'cn-north-1' },
      { sts: new STSClient({ region: 'cn-north-1' }) },
    );
    expect(cn.identity.partition).toBe('aws-cn');
    stsMock.on(GetCallerIdentityCommand).resolves({ Account: ACCOUNT });
    const bare = await createAwsContext(
      { region: 'us-east-1' },
      { sts: new STSClient({ region: 'us-east-1' }) },
    );
    expect(bare.identity.partition).toBe('aws');
  });

  it('refuses when no region is given and the environment has none', async () => {
    await withRegionEnv({}, async () => {
      await expect(createAwsContext({})).rejects.toThrow(
        /--region is required \(no AWS_REGION in the environment\)/,
      );
    });
  });

  it('falls back to AWS_REGION, then to AWS_DEFAULT_REGION, from the environment', async () => {
    stsMock.on(GetCallerIdentityCommand).resolves({ Account: ACCOUNT });
    await withRegionEnv({ AWS_REGION: 'eu-west-1', AWS_DEFAULT_REGION: 'ap-south-1' }, async () => {
      const ctx = await createAwsContext({}, { sts: new STSClient({ region: 'eu-west-1' }) });
      expect(ctx.identity.region).toBe('eu-west-1');
    });
    await withRegionEnv({ AWS_DEFAULT_REGION: 'ap-south-1' }, async () => {
      const ctx = await createAwsContext({}, { sts: new STSClient({ region: 'ap-south-1' }) });
      expect(ctx.identity.region).toBe('ap-south-1');
    });
  });

  it('refuses when STS returns no account', async () => {
    stsMock.on(GetCallerIdentityCommand).resolves({});
    await expect(
      createAwsContext({ region: 'us-east-1' }, { sts: new STSClient({ region: 'us-east-1' }) }),
    ).rejects.toThrow(/GetCallerIdentity returned no account id/);
  });

  it('rejects with the STS error when GetCallerIdentity fails', async () => {
    stsMock.on(GetCallerIdentityCommand).rejects(new Error('no credentials'));
    await expect(
      createAwsContext({ region: 'us-east-1' }, { sts: new STSClient({ region: 'us-east-1' }) }),
    ).rejects.toThrow('no credentials');
  });
});
