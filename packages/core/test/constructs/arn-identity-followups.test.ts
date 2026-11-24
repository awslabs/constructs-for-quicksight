// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { knownFieldsAgree } from '../../src/constructs/arn';
import { QuickSightApp } from '../../src/constructs/app';
import { DataSet } from '../../src/constructs/data-set';
import { DataSource } from '../../src/constructs/data-source';
import { Permissions } from '../../src/constructs/permissions';
import { Topic } from '../../src/constructs/topic';
import type { DatasetMetadata } from '../../src/generated';
import { QsType } from '../../src/types';

const meta: Omit<DatasetMetadata, 'datasetArn'> = {
  datasetName: 'Orders',
  columns: [{ columnName: 'amount', columnFriendlyName: 'Amount' }],
};

describe('ARN comparison reads dynamic references with one parser', () => {
  it('does not read a dynamic-reference region as a conflict between two arns of one data set', () => {
    expect(
      knownFieldsAgree(
        'arn:aws:quicksight:{{resolve:ssm:/r}}:123456789012:dataset/Orders',
        'arn:aws:quicksight:{{region}}:123456789012:dataset/Orders',
      ),
    ).toBe(true);
    expect(
      knownFieldsAgree(
        'arn:aws:quicksight:us-east-1:{{resolve:ssm:/acct}}:dataset/Orders',
        'arn:aws:quicksight:us-east-1:123456789012:dataset/Orders',
      ),
    ).toBe(true);
    // Two literals that differ are still a conflict.
    expect(
      knownFieldsAgree(
        'arn:aws:quicksight:us-east-1:123456789012:dataset/Orders',
        'arn:aws:quicksight:eu-west-1:123456789012:dataset/Orders',
      ),
    ).toBe(false);
  });

  it('accepts a Topic whose dataset arn carries a dynamic-reference region beside a {{region}} own arn', () => {
    const app = new QuickSightApp({ awsAccountId: '123456789012' });
    const source = new DataSource(app, 'W', { resourceId: 'W', name: 'W', typeProp: 'ATHENA' });
    const orders = new DataSet(app, 'Orders', {
      resourceId: 'Orders',
      name: 'Orders',
      dataSource: source,
      table: { name: 'orders', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] },
    });
    expect(orders.arn).toBe('arn:aws:quicksight:{{region}}:123456789012:dataset/Orders');
    const topic = new Topic(app, 'Dyn', {
      resourceId: 'Dyn',
      name: 'Dyn',
      dataSets: [
        {
          dataSet: orders,
          metadata: {
            ...meta,
            datasetArn: 'arn:aws:quicksight:{{resolve:ssm:/r}}:123456789012:dataset/Orders',
          },
        },
      ],
    });
    expect(topic.toDefinition().DataSets[0].DatasetArn).toBe(orders.arn);
    // A different data set id is still a conflict.
    expect(
      () =>
        new Topic(app, 'Other', {
          resourceId: 'Other',
          name: 'Other',
          dataSets: [
            {
              dataSet: orders,
              metadata: {
                ...meta,
                datasetArn: 'arn:aws:quicksight:{{resolve:ssm:/r}}:123456789012:dataset/Elsewhere',
              },
            },
          ],
        }),
    ).toThrow('Other: dataSets[0]: metadata.datasetArn');
  });
});

describe('Permissions.merge refuses a duplicate principal written through a token or a dynamic reference', () => {
  const actions = ['quicksight:DescribeTheme'];
  const literal = 'arn:aws:quicksight:us-east-1:123456789012:user/default/x';
  it('refuses a token partition beside its literal twin', () => {
    expect(() =>
      Permissions.merge([
        Permissions.principal(
          'arn:${Token[AWS.Partition.7]}:quicksight:us-east-1:123456789012:user/default/x',
          actions,
        ),
        Permissions.principal(literal, actions),
      ]),
    ).toThrow(/may name the same principal/);
  });
  it('refuses a {{resolve:ssm:/acct}} account beside its literal twin', () => {
    expect(() =>
      Permissions.merge([
        Permissions.principal(
          'arn:aws:quicksight:us-east-1:{{resolve:ssm:/acct}}:user/default/x',
          actions,
        ),
        Permissions.principal(literal, actions),
      ]),
    ).toThrow(/may name the same principal/);
  });
});

describe('QuickSightApp accepts a whole token as region or partition', () => {
  it('passes a whole token through unchanged', () => {
    const region = '${Token[AWS.Region.4]}';
    const partition = '${Token[AWS.Partition.7]}';
    const app = new QuickSightApp({ region, partition });
    expect(app.identity.region).toBe(region);
    expect(app.identity.partition).toBe(partition);
  });
  it('passes a whole token as the region alone and as the partition alone', () => {
    expect(new QuickSightApp({ region: '${Token[AWS.Region.4]}' }).identity.region).toBe(
      '${Token[AWS.Region.4]}',
    );
    expect(new QuickSightApp({ partition: '${Token[P.9]}' }).identity.partition).toBe(
      '${Token[P.9]}',
    );
  });
  it('refuses a token mixed with literal text, with the pattern message', () => {
    expect(() => new QuickSightApp({ region: 'us-${Token[R.1]}' })).toThrow(
      /QuickSightApp: region .* must match /,
    );
    expect(() => new QuickSightApp({ partition: 'aws-${Token[P.1]}' })).toThrow(
      /QuickSightApp: partition .* must match /,
    );
    expect(() => new QuickSightApp({ region: '${Token[R.1]}${Token[R.2]}' })).toThrow(
      /region .* must match /,
    );
  });
});
