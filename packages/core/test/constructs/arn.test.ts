// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  ACCOUNT_TOKEN,
  DATASET_PLACEHOLDER_PREFIX,
  datasetPlaceholder,
  hasIdentityPlaceholder,
  inAppDataSetId,
  isWholeOpaque,
  judgeArnOfKind,
  knownFieldsAgree,
  mayNameSamePrincipal,
  REGION_TOKEN,
  resolveIdentity,
  resourceArn,
  trailingResourceId,
} from '../../src/constructs/arn';

describe('resolveIdentity', () => {
  it('passes a complete identity through and substitutes tokens for unset members', () => {
    expect(
      resolveIdentity({ partition: 'aws', region: 'us-east-1', awsAccountId: '123456789012' }),
    ).toEqual({ partition: 'aws', region: 'us-east-1', account: '123456789012' });
    expect(resolveIdentity({ partition: 'aws' })).toEqual({
      partition: 'aws',
      region: REGION_TOKEN,
      account: ACCOUNT_TOKEN,
    });
  });
});

describe('resourceArn', () => {
  it('builds a QuickSight ARN from a resolved identity', () => {
    expect(
      resourceArn(
        { partition: 'aws', region: 'us-east-1', account: '123456789012' },
        'dashboard',
        'sales',
      ),
    ).toBe('arn:aws:quicksight:us-east-1:123456789012:dashboard/sales');
  });
  it('carries tokens through for an app with no account or region', () => {
    expect(resourceArn(resolveIdentity({ partition: 'aws' }), 'dataset', 'orders')).toBe(
      'arn:aws:quicksight:{{region}}:{{account}}:dataset/orders',
    );
  });
  it('refuses an empty id', () => {
    expect(() =>
      resourceArn({ partition: 'aws', region: 'us-east-1', account: '123456789012' }, 'theme', ''),
    ).toThrow('resourceArn: id must not be empty');
  });
  it('builds the ARN with the partition it is given, never a literal aws', () => {
    expect(
      resourceArn(
        { partition: 'aws-us-gov', region: 'us-gov-west-1', account: '123456789012' },
        'dashboard',
        'sales',
      ),
    ).toBe('arn:aws-us-gov:quicksight:us-gov-west-1:123456789012:dashboard/sales');
  });
});

describe('datasetPlaceholder', () => {
  it('spells the dataset placeholder, which is not ARN-shaped', () => {
    expect(datasetPlaceholder('Orders')).toBe('${cfq:dataset:Orders}');
    expect(datasetPlaceholder('Orders').startsWith(DATASET_PLACEHOLDER_PREFIX)).toBe(true);
    expect(datasetPlaceholder('Orders').startsWith('arn:')).toBe(false);
    expect(() => datasetPlaceholder('')).toThrow(
      'datasetPlaceholder: identifier must not be empty',
    );
  });
});

describe('isWholeOpaque and judgeArnOfKind (the one opaque-value rule)', () => {
  const token = (n: string) => '${Token[' + n + ']}';
  it('calls one whole CDK token or one whole dynamic reference opaque, and nothing that merely holds one', () => {
    expect(isWholeOpaque(token('TOKEN.12'))).toBe(true);
    expect(isWholeOpaque('{{resolve:ssm:/qs/datasource/orders}}')).toBe(true);
    expect(isWholeOpaque('arn:aws:quicksight:' + token('AWS.Region.4') + ':1:analysis/a')).toBe(
      false,
    );
    expect(isWholeOpaque(token('A.1') + token('B.2'))).toBe(false);
    expect(isWholeOpaque('{{account}}')).toBe(false);
    expect(isWholeOpaque('arn:aws:quicksight:us-east-1:123456789012:analysis/a')).toBe(false);
  });
  it('passes a whole opaque value untouched', () => {
    expect(judgeArnOfKind(token('TOKEN.12'), 'analysis')).toBe('opaque');
    expect(judgeArnOfKind('{{resolve:ssm:/qs/a}}', 'datasource')).toBe('opaque');
  });
  it('judges a plain value, with no brace text, by the same arn shape and never by its tail alone', () => {
    expect(
      judgeArnOfKind('arn:aws:quicksight:us-east-1:123456789012:datasource/W', 'datasource'),
    ).toBe('ok');
    expect(
      judgeArnOfKind('arn:aws:quicksight:us-east-1:123456789012:dataset/W', 'datasource'),
    ).toBe('bad');
    expect(judgeArnOfKind('W', 'datasource')).toBe('bad');
    // Another service's arn, a URL and a prefixed value end in the right segment and are refused, as their braced twins are.
    for (const bad of [
      'arn:aws:s3:::datasource/Warehouse',
      'https://host/q:datasource/Warehouse',
      'x:aws:quicksight:us-east-1:123456789012:datasource/W',
      'arn:aws:quicksight:us-east-1:123456789012:datasource/W/extra',
    ]) {
      expect(judgeArnOfKind(bad, 'datasource')).toBe('bad');
    }
  });
  it('admits a token beside literal text or another token in the id, and a dynamic reference in any slot', () => {
    const analysis = (id: string, region = '{{region}}', account = '{{account}}') =>
      `arn:aws:quicksight:${region}:${account}:analysis/${id}`;
    // The shape a CfnParameter prefix produces, two tokens side by side, and text on both sides of a token.
    expect(
      judgeArnOfKind(
        analysis(token('TOKEN.9') + '-explore', token('AWS.Region.4'), token('AWS.AccountId.2')),
        'analysis',
      ),
    ).toBe('ok');
    expect(judgeArnOfKind(analysis(token('A.1') + token('B.2')), 'analysis')).toBe('ok');
    expect(judgeArnOfKind(analysis('pre-' + token('A.1') + '-post'), 'analysis')).toBe('ok');
    // A whole dynamic reference stands in any slot, the id included.
    expect(
      judgeArnOfKind(
        'arn:aws:quicksight:us-east-1:{{resolve:ssm:/acct}}:datasource/W',
        'datasource',
      ),
    ).toBe('ok');
    expect(judgeArnOfKind(analysis('x', '{{resolve:ssm:/region}}'), 'analysis')).toBe('ok');
    expect(judgeArnOfKind(analysis('{{resolve:ssm:/id}}'), 'analysis')).toBe('ok');
    // It is compared by its literal tail: the account slot reference leaves the id readable.
    expect(
      trailingResourceId(
        'arn:aws:quicksight:us-east-1:{{resolve:ssm:/acct}}:datasource/W',
        'datasource',
      ),
    ).toBe('W');
    // Still refused: a stray service or URL beside a token, text after a token that breaks the shape, an unknown reference.
    for (const bad of [
      'arn:aws:StrayService:{{region}}:{{account}}:analysis/' + token('A.1'),
      'https://' + token('H.1') + '/q:analysis/a',
      analysis(token('A.1') + '/more'),
      analysis('x', '{{oops}}'),
      analysis('{{resolve:ssm:/id}', '{{region}}'),
    ]) {
      expect(judgeArnOfKind(bad, 'analysis')).toBe('bad');
    }
  });
  it('admits a value with brace text only as a QuickSight arn of the kind, with placeholders or tokens in the slots', () => {
    const own = 'arn:aws:quicksight:{{region}}:{{account}}:analysis/Explore';
    const formatted =
      'arn:' +
      token('AWS.Partition.7') +
      ':quicksight:' +
      token('AWS.Region.4') +
      ':' +
      token('AWS.AccountId.2') +
      ':analysis/Explore';
    const partial = 'arn:aws:quicksight:us-east-1:{{account}}:analysis/Explore';
    expect(judgeArnOfKind(own, 'analysis')).toBe('ok');
    expect(judgeArnOfKind(formatted, 'analysis')).toBe('ok');
    expect(judgeArnOfKind(partial, 'analysis')).toBe('ok');
    expect(
      judgeArnOfKind(
        'arn:aws:quicksight:{{region}}:{{account}}:analysis/' + token('ID.1'),
        'analysis',
      ),
    ).toBe('ok');
    // The wrong kind, a missing or nested id, another service, a stray brace text, a URL and an unknown placeholder.
    for (const bad of [
      'arn:aws:quicksight:{{region}}:{{account}}:dashboard/d1',
      'arn:aws:quicksight:{{region}}:{{account}}:analysis/',
      'arn:aws:quicksight:{{region}}:{{account}}:analysis/a/b',
      'arn:aws:s3:{{region}}:{{account}}:analysis/x',
      '{{oops}}:analysis/a',
      'https://${host}/q:analysis/a',
      'arn:aws:quicksight:{{oops}}:{{account}}:analysis/a',
      'x' + own,
    ]) {
      expect(judgeArnOfKind(bad, 'analysis')).toBe('bad');
    }
  });
});

describe('inAppDataSetId (the match rule)', () => {
  const complete = { partition: 'aws', region: 'us-east-1', awsAccountId: '123456789012' };
  it('returns the trailing dataset id when the arn names the app account and region, and nothing for a same-id arn elsewhere', () => {
    expect(
      inAppDataSetId('arn:aws:quicksight:us-east-1:123456789012:dataset/Orders', complete),
    ).toBe('Orders');
    // The same id in another account, or another region, is an external dataset under a complete identity.
    expect(
      inAppDataSetId('arn:aws:quicksight:us-east-1:other-acct:dataset/Orders', complete),
    ).toBeUndefined();
    expect(
      inAppDataSetId('arn:aws:quicksight:eu-west-1:123456789012:dataset/Orders', complete),
    ).toBeUndefined();
    // No dataset segment: nothing to match.
    expect(
      inAppDataSetId('arn:aws:quicksight:us-east-1:123456789012:dashboard/Orders', complete),
    ).toBeUndefined();
  });
  it('lets the trailing id alone decide when either identity member is unset', () => {
    for (const identity of [
      { partition: 'aws' },
      { partition: 'aws', region: 'us-east-1' },
      { partition: 'aws', awsAccountId: '123456789012' },
    ]) {
      expect(
        inAppDataSetId('arn:aws:quicksight:us-east-1:other-acct:dataset/Orders', identity),
      ).toBe('Orders');
      expect(
        inAppDataSetId('arn:aws:quicksight:eu-west-1:123456789012:dataset/Orders', identity),
      ).toBe('Orders');
    }
  });
  it('is built on the one trailing-id rule: only a QuickSight arn ending in :dataset/<id> names an in-app data set, and a token tail is never returned as a fragment', () => {
    for (const identity of [complete, { partition: 'aws' }]) {
      // A folder named dataset, and an arn of another service that merely ends in dataset/<id>.
      expect(
        inAppDataSetId('arn:aws:quicksight:us-east-1:123456789012:folder/dataset/Orders', identity),
      ).toBeUndefined();
      expect(inAppDataSetId('arn:aws:s3:::dataset/Orders', identity)).toBeUndefined();
      expect(inAppDataSetId('dataset/Orders', identity)).toBeUndefined();
      // A tail that is, or holds, a token gives undefined, never the text of the token.
      expect(
        inAppDataSetId(
          'arn:aws:quicksight:us-east-1:123456789012:dataset/${Token[TOKEN.1]}',
          identity,
        ),
      ).toBeUndefined();
      expect(
        inAppDataSetId(
          'arn:aws:quicksight:us-east-1:123456789012:dataset/Orders-${Token[TOKEN.1]}',
          identity,
        ),
      ).toBeUndefined();
      // A nested id is no data set id.
      expect(
        inAppDataSetId('arn:aws:quicksight:us-east-1:123456789012:dataset/a/Orders', identity),
      ).toBeUndefined();
    }
    // The placeholders of an app with no identity are slots, not a mismatch: the trailing id decides.
    expect(
      inAppDataSetId('arn:aws:quicksight:{{region}}:{{account}}:dataset/Orders', {
        partition: 'aws',
      }),
    ).toBe('Orders');
  });
});

describe('hasIdentityPlaceholder', () => {
  it('finds the app account and region placeholders anywhere in a value, and nothing else', () => {
    expect(hasIdentityPlaceholder('arn:aws:quicksight:{{region}}:{{account}}:dataset/x')).toBe(
      true,
    );
    expect(hasIdentityPlaceholder('a{{account}}b')).toBe(true);
    expect(hasIdentityPlaceholder('{{region}}')).toBe(true);
    // Anchored on both braces and the exact name: a fragment, another case or another name is not one.
    expect(hasIdentityPlaceholder('{{account}')).toBe(false);
    expect(hasIdentityPlaceholder('{account}}')).toBe(false);
    expect(hasIdentityPlaceholder('{{ACCOUNT}}')).toBe(false);
    expect(hasIdentityPlaceholder('{{ account }}')).toBe(false);
    // A CloudFormation dynamic reference and a CDK token are not identity placeholders.
    expect(hasIdentityPlaceholder('{{resolve:ssm:/path/to/arn}}')).toBe(false);
    expect(hasIdentityPlaceholder('arn:aws:quicksight:${Token[TOKEN.1]}:1:dataset/x')).toBe(false);
    expect(hasIdentityPlaceholder('')).toBe(false);
  });
});

describe('trailingResourceId', () => {
  it('returns the id of an arn ending in :<kind>/<id>, anchored at both ends', () => {
    expect(trailingResourceId('arn:aws:quicksight:us-east-1:1:dataset/Orders', 'dataset')).toBe(
      'Orders',
    );
    expect(
      trailingResourceId('arn:aws:quicksight:{{region}}:{{account}}:datasource/W', 'datasource'),
    ).toBe('W');
    // A different kind, a kind that is only a suffix of the segment, and a kind not after a colon give nothing.
    expect(
      trailingResourceId('arn:aws:quicksight:us-east-1:1:dataset/Orders', 'datasource'),
    ).toBeUndefined();
    expect(
      trailingResourceId('arn:aws:quicksight:us-east-1:1:mydataset/Orders', 'dataset'),
    ).toBeUndefined();
    expect(
      trailingResourceId('arn:aws:quicksight:us-east-1:1:folder/dataset/Orders', 'dataset'),
    ).toBeUndefined();
    // A nested id, an empty id and trailing text after the id give nothing.
    expect(
      trailingResourceId('arn:aws:quicksight:us-east-1:1:dataset/a/b', 'dataset'),
    ).toBeUndefined();
    expect(
      trailingResourceId('arn:aws:quicksight:us-east-1:1:dataset/', 'dataset'),
    ).toBeUndefined();
    expect(
      trailingResourceId('arn:aws:quicksight:us-east-1:1:dataset/Orders/', 'dataset'),
    ).toBeUndefined();
    // An id that is a token or a dynamic reference gives undefined instead of a fragment of it.
    expect(
      trailingResourceId('arn:aws:quicksight:us-east-1:1:dataset/${Token[TOKEN.1]}', 'dataset'),
    ).toBeUndefined();
    expect(
      trailingResourceId('arn:aws:quicksight:us-east-1:1:dataset/{{resolve:ssm:/p}}', 'dataset'),
    ).toBeUndefined();
  });
});

describe('knownFieldsAgree and mayNameSamePrincipal', () => {
  const literal = 'arn:aws:quicksight:us-east-1:123456789012:user/default/x';
  it('exports knownFieldsAgree from this module: a slot that is a placeholder or a token is not known to differ', () => {
    expect(
      knownFieldsAgree(literal, 'arn:aws:quicksight:us-east-1:${account}:user/default/x'),
    ).toBe(true);
    expect(
      knownFieldsAgree(literal, 'arn:aws:quicksight:eu-west-1:123456789012:user/default/x'),
    ).toBe(false);
    expect(
      knownFieldsAgree(literal, 'arn:aws:quicksight:us-east-1:111122223333:user/default/x'),
    ).toBe(false);
    expect(knownFieldsAgree('not an arn', literal)).toBe(true);
  });
  it('says two arns may name one principal when the known fields agree, one carries a placeholder and the rest is equal', () => {
    expect(
      mayNameSamePrincipal('arn:aws:quicksight:us-east-1:${account}:user/default/x', literal),
    ).toBe(true);
    expect(
      mayNameSamePrincipal(literal, 'arn:aws:quicksight:{{region}}:123456789012:user/default/x'),
    ).toBe(true);
    // Two equal literals are one string, not a pair that "may" name the same principal; the merge sees them as equal already.
    expect(mayNameSamePrincipal(literal, literal)).toBe(false);
    expect(
      mayNameSamePrincipal('arn:aws:quicksight:us-east-1:${account}:user/default/y', literal),
    ).toBe(false);
    expect(
      mayNameSamePrincipal('arn:aws:quicksight:eu-west-1:${account}:user/default/x', literal),
    ).toBe(false);
    expect(
      mayNameSamePrincipal(literal, 'arn:aws:quicksight:us-east-1:111122223333:user/default/x'),
    ).toBe(false);
    expect(mayNameSamePrincipal(literal, 'arn:aws:iam::123456789012:user/x')).toBe(false);
    // A token partition and a dynamic reference (which holds colons) in a slot are unresolved slots, not literals.
    expect(
      mayNameSamePrincipal(
        'arn:${Token[AWS.Partition.7]}:quicksight:us-east-1:123456789012:user/default/x',
        literal,
      ),
    ).toBe(true);
    expect(
      mayNameSamePrincipal(
        'arn:aws:quicksight:us-east-1:{{resolve:ssm:/acct}}:user/default/x',
        literal,
      ),
    ).toBe(true);
    expect(
      mayNameSamePrincipal(
        'arn:aws:quicksight:us-east-1:{{resolve:ssm:/acct}}:user/default/y',
        literal,
      ),
    ).toBe(false);
  });
  it('answers for two arns of 100,000 unclosed openings each, in under 2000 ms', () => {
    const a = 'arn:aws:quicksight:' + '{{'.repeat(100_000) + ':123456789012:user/default/x';
    const b = 'arn:aws:quicksight:' + '${'.repeat(100_000) + ':123456789012:user/default/x';
    // The fastest of five runs, so one slow moment on a busy runner cannot fail the test while a
    // quadratic scan still would.
    let fastestMay = Infinity;
    let fastestAgree = Infinity;
    let may = false;
    let agree = false;
    for (let run = 0; run < 5; run++) {
      const t0 = Date.now();
      may = mayNameSamePrincipal(a, b);
      const t1 = Date.now();
      agree = knownFieldsAgree(a, b);
      const t2 = Date.now();
      fastestMay = Math.min(fastestMay, t1 - t0);
      fastestAgree = Math.min(fastestAgree, t2 - t1);
    }
    expect(may).toBe(true);
    expect(agree).toBe(true);
    expect(fastestMay).toBeLessThan(2000);
    expect(fastestAgree).toBeLessThan(2000);
  });
  it('answers for an arn of 100,000 openings closed by one brace at the end, in under 2000 ms', () => {
    // Every `{{` is followed by the one `}`, and the character after it is not a second `}`, so
    // each opening finds that brace and fails; the scan must reuse the lookup, not repeat it.
    const c = 'arn:aws:quicksight:' + '{{'.repeat(100_000) + '}:123456789012:user/default/x';
    const b = 'arn:aws:quicksight:' + '${'.repeat(100_000) + ':123456789012:user/default/x';
    let fastest = Infinity;
    let may = false;
    let agree = false;
    for (let run = 0; run < 5; run++) {
      const t0 = Date.now();
      may = mayNameSamePrincipal(c, b);
      agree = knownFieldsAgree(c, b);
      fastest = Math.min(fastest, Date.now() - t0);
    }
    expect(may).toBe(true);
    expect(agree).toBe(true);
    expect(fastest).toBeLessThan(2000);
  });
  it('judges an arn whose id holds 50,000 token openings in under 2000 ms', () => {
    // The id slot reads a token with `[^\]]+` inside a pattern anchored at both ends, so one
    // attempt reads the text once; this pins that the judgment stays linear on such an id.
    const arn = 'arn:aws:quicksight:us-east-1:123456789012:dashboard/' + '${Token['.repeat(50_000);
    let fastest = Infinity;
    let verdict = '';
    for (let run = 0; run < 5; run++) {
      const started = Date.now();
      verdict = judgeArnOfKind(arn, 'dashboard');
      fastest = Math.min(fastest, Date.now() - started);
    }
    expect(verdict).toBe('bad');
    expect(fastest).toBeLessThan(2000);
  });
});
