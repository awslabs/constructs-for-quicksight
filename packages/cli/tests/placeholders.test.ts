// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { partitionOf, resolvePlaceholders } from '../src/placeholders';

const id = { account: '123456789012', region: 'us-east-1', partition: 'aws' };
// the enclosing entry's datasets map: identifier -> binding; the identifier and the resourceId differ on purpose
const datasets = { Orders: { resourceId: 'orders-ds' } };

describe('resolvePlaceholders', () => {
  it('substitutes whole-string placeholders', () => {
    expect(resolvePlaceholders({ AwsAccountId: '{{account}}' }, id, 'x.json')).toEqual({
      AwsAccountId: '123456789012',
    });
  });

  it('substitutes placeholders inside an ARN string, the partition included', () => {
    const out = resolvePlaceholders(
      { Arn: 'arn:{{partition}}:quicksight:{{region}}:{{account}}:dataset/orders-ds' },
      id,
      'x.json',
    );
    expect(out.Arn).toBe('arn:aws:quicksight:us-east-1:123456789012:dataset/orders-ds');
  });

  it('resolves a dataset placeholder through a resourceId binding to the dataset ARN in the identity partition, region and account', () => {
    const out = resolvePlaceholders(
      { DataSetArn: '${cfq:dataset:Orders}' },
      { ...id, partition: 'aws-cn' },
      'x.json',
      datasets,
    );
    expect(out.DataSetArn).toBe('arn:aws-cn:quicksight:us-east-1:123456789012:dataset/orders-ds');
  });

  it('resolves a dataset placeholder through a dataSetArn binding to that arn as given', () => {
    const external = {
      Ext: { dataSetArn: 'arn:aws-us-gov:quicksight:us-gov-west-1:123456789012:dataset/shared' },
    };
    const out = resolvePlaceholders({ DataSetArn: '${cfq:dataset:Ext}' }, id, 'x.json', external);
    expect(out.DataSetArn).toBe(
      'arn:aws-us-gov:quicksight:us-gov-west-1:123456789012:dataset/shared',
    );
  });

  it('fills the {{...}} placeholders written inside a dataSetArn binding, as it fills them everywhere else', () => {
    const templated = {
      Ext: { dataSetArn: 'arn:{{partition}}:quicksight:{{region}}:{{account}}:dataset/shared' },
    };
    const out = resolvePlaceholders({ DataSetArn: '${cfq:dataset:Ext}' }, id, 'x.json', templated);
    expect(out.DataSetArn).toBe(
      `arn:${id.partition}:quicksight:${id.region}:${id.account}:dataset/shared`,
    );
    expect(() =>
      resolvePlaceholders({ a: '${cfq:dataset:Bad}' }, id, 'x.json', {
        Bad: { dataSetArn: 'arn:aws:quicksight:{{regoin}}:123456789012:dataset/x' },
      }),
    ).toThrow(/x\.json: unknown placeholder \{\{regoin\}\}/);
  });

  it('refuses a dataset placeholder whose identifier is not a key of the datasets map, with the file and path', () => {
    expect(() =>
      resolvePlaceholders(
        { Definition: { DataSetIdentifierDeclarations: [{ DataSetArn: '${cfq:dataset:nope}' }] } },
        id,
        'app%2FSales.cli-input.json',
        datasets,
      ),
    ).toThrow(
      /app%2FSales\.cli-input\.json: unresolved dataset placeholder \$\{cfq:dataset:nope\} at Definition\.DataSetIdentifierDeclarations\[0\]\.DataSetArn: no declaration "nope" in the entry's datasets map/,
    );
  });

  it('refuses a dataset placeholder named like an Object.prototype member, as an identifier with no declaration', () => {
    for (const name of ['constructor', '__proto__']) {
      expect(() =>
        resolvePlaceholders({ a: '${cfq:dataset:' + name + '}' }, id, 'x.json', datasets),
      ).toThrow(new RegExp(`no declaration "${name}" in the entry's datasets map`));
    }
  });

  it('refuses a binding that does not set exactly one of resourceId and dataSetArn', () => {
    expect(() =>
      resolvePlaceholders({ a: '${cfq:dataset:Both}' }, id, 'x.json', {
        Both: {
          resourceId: 'r',
          dataSetArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/r',
        },
      }),
    ).toThrow(/datasets\["Both"\] must set exactly one of resourceId and dataSetArn/);
    expect(() =>
      resolvePlaceholders({ a: '${cfq:dataset:Neither}' }, id, 'x.json', { Neither: {} }),
    ).toThrow(/datasets\["Neither"\] must set exactly one of resourceId and dataSetArn/);
  });

  it('refuses a ${cfq:...} placeholder of another kind', () => {
    expect(() => resolvePlaceholders({ a: '${cfq:bucket:x}' }, id, 'x.json', datasets)).toThrow(
      /unknown placeholder \$\{cfq:bucket:x\}/,
    );
  });

  it('returns a string of 100,000 unclosed ${cfq: openings unchanged, in under 2000 ms', () => {
    const input = '${cfq:'.repeat(100_000);
    let fastest = Infinity;
    let out = '';
    for (let run = 0; run < 5; run++) {
      const started = Date.now();
      out = resolvePlaceholders(input, id, 'x.json');
      fastest = Math.min(fastest, Date.now() - started);
    }
    expect(out).toBe(input);
    expect(fastest).toBeLessThan(2000);
  });

  it('walks arrays and nested objects and leaves non-strings alone', () => {
    const out = resolvePlaceholders({ a: [{ b: '{{region}}' }, 3, true, null] }, id, 'x.json');
    expect(out).toEqual({ a: [{ b: 'us-east-1' }, 3, true, null] });
  });

  it('does not mutate the input', () => {
    const input = { AwsAccountId: '{{account}}' };
    resolvePlaceholders(input, id, 'x.json');
    expect(input.AwsAccountId).toBe('{{account}}');
  });

  it('refuses an unknown placeholder and names the file and path', () => {
    expect(() =>
      resolvePlaceholders(
        { Definition: { Sheets: [{ Name: '{{bucket}}' }] } },
        id,
        'app%2FSales.cli-input.json',
      ),
    ).toThrow(
      /app%2FSales\.cli-input\.json: unknown placeholder \{\{bucket\}\} at Definition\.Sheets\[0\]\.Name/,
    );
  });

  it('refuses when a placeholder is spelled with spaces', () => {
    expect(() => resolvePlaceholders({ a: '{{ account }}' }, id, 'x.json')).toThrow(
      /unknown placeholder \{\{ account \}\}/,
    );
  });

  it('refuses a placeholder named like an Object.prototype member instead of resolving it', () => {
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(() => resolvePlaceholders({ a: '{{' + name + '}}' }, id, 'x.json')).toThrow(
        new RegExp(`unknown placeholder \\{\\{${name}\\}\\}`),
      );
    }
  });
});

describe('resolvePlaceholders with a __proto__ key', () => {
  it('keeps a key named __proto__ as an own data member, the prototype untouched, nothing dropped', () => {
    const input = JSON.parse(
      '{"AwsAccountId":"{{account}}","__proto__":{"Definition":{"Sheets":[{"SheetId":"hidden","Region":"{{region}}"}]},"Permissions":[{"Principal":"arn:aws:quicksight:us-east-1:123456789012:user/default/x","Actions":["quicksight:DescribeDashboard"]}]}}',
    );
    const out = resolvePlaceholders(input, id, 'x.json');
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(Object.keys(out)).toEqual(['AwsAccountId', '__proto__']);
    const hidden = Object.getOwnPropertyDescriptor(out, '__proto__')!.value as {
      Definition: { Sheets: { Region: string }[] };
    };
    expect(hidden.Definition.Sheets[0].Region).toBe('us-east-1');
    expect(Object.hasOwn(JSON.parse(JSON.stringify(out)), '__proto__')).toBe(true);
    expect((out as Record<string, unknown>)['Definition']).toBeUndefined();
  });
});

describe('partitionOf', () => {
  it('reads the partition field of an ARN and returns undefined for a non-ARN', () => {
    expect(partitionOf('arn:aws:iam::123456789012:user/dev')).toBe('aws');
    expect(partitionOf('arn:aws-cn:quicksight:cn-north-1:123456789012:dashboard/d')).toBe('aws-cn');
    expect(partitionOf('not an arn')).toBeUndefined();
  });
});
