// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QUOTE_LIMIT, quoted, underCredentials } from '../../src/rules/quote';

const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

describe('quoted truncation and surrogate pairs', () => {
  test('a cut that lands between the halves of a surrogate pair backs off one code unit', () => {
    const q = quoted('a'.repeat(QUOTE_LIMIT - 4) + '\u{1F600}' + 'b'.repeat(10), '/Sheets/0/Name');
    expect(q).toBe('a'.repeat(QUOTE_LIMIT - 4) + '...');
    expect(LONE_SURROGATE.test(q)).toBe(false);
    expect(q.length).toBeLessThanOrEqual(QUOTE_LIMIT);
  });
  test('a surrogate pair that ends exactly at the cut is kept whole', () => {
    const q = quoted('a'.repeat(QUOTE_LIMIT - 5) + '\u{1F600}' + 'b'.repeat(10), '/Sheets/0/Name');
    expect(q).toBe('a'.repeat(QUOTE_LIMIT - 5) + '\u{1F600}...');
    expect(LONE_SURROGATE.test(q)).toBe(false);
    expect(q).toHaveLength(QUOTE_LIMIT);
  });
  test('a value of exactly 200 code units ending in a pair is not cut', () => {
    const v = 'a'.repeat(QUOTE_LIMIT - 2) + '\u{1F600}';
    expect(quoted(v, '')).toBe(v);
  });
});

describe('quoted', () => {
  test('a short value is quoted as is', () =>
    expect(quoted('Region', '/Sheets/0/Name')).toBe('Region'));
  test('a value over 200 characters is cut to 200 with an ellipsis', () => {
    const q = quoted('x'.repeat(300), '/CalculatedFields/0/Expression');
    expect(q).toHaveLength(200);
    expect(q.endsWith('...')).toBe(true);
    expect(q).not.toContain('x'.repeat(198));
  });
  test('a non-string value is quoted as JSON', () =>
    expect(
      quoted(
        1.5,
        '/ParameterDeclarations/0/IntegerParameterDeclaration/DefaultValues/StaticValues/0',
      ),
    ).toBe('1.5'));
  test('a value under a Credentials key, at any depth, is never quoted', () => {
    expect(quoted('p'.repeat(12), '/Credentials/CredentialPair/Password')).toBe('<redacted>');
    expect(quoted('p', '/DataSourceParameters/Credentials/0/Secret')).toBe('<redacted>');
    expect(underCredentials('/Credentials')).toBe(true);
    expect(underCredentials('/Sheets/0/Credentialsx')).toBe(false);
  });
  test('a parent object that holds Credentials never prints the credential values', () => {
    const q = quoted(
      { Credentials: { CredentialPair: { Username: 'u', Password: 'hunter2' } } },
      '',
    );
    expect(q).not.toContain('hunter2');
    expect(q).not.toContain('CredentialPair');
    expect(q).toBe('{"Credentials":"<redacted>"}');
  });
  test('a DataSource body quoted at the root redacts its Credentials and keeps the rest', () => {
    const body = {
      DataSourceId: 'ds-1',
      Type: 'POSTGRESQL',
      Credentials: {
        CredentialPair: { Username: 'admin', Password: 'p4ssw0rd' },
        SecretArn: 'arn:aws:secretsmanager:us-east-1:acct:secret:db',
      },
      DataSourceParameters: { PostgreSqlParameters: { Host: 'db.example.com', Port: 5432 } },
    };
    const q = quoted(body, '');
    expect(q).toContain('<redacted>');
    expect(q).not.toContain('p4ssw0rd');
    expect(q).not.toContain('admin');
    expect(q).not.toContain('secretsmanager');
    expect(q).toContain('db.example.com');
  });
  test('Credentials is redacted at any depth inside an array or a nested object', () => {
    const q = quoted(
      [{ Wrapper: { Credentials: { Token: 'tok-123', SecretArn: 'arn-x' } } }],
      '/Sources',
    );
    expect(q).not.toContain('tok-123');
    expect(q).not.toContain('arn-x');
    expect(q).toBe('[{"Wrapper":{"Credentials":"<redacted>"}}]');
  });
  test('an object with no Credentials key is quoted as JSON', () => {
    expect(quoted({ Name: 'Sales', Count: 2, Tags: ['a'] }, '/Sheets/0')).toBe(
      '{"Name":"Sales","Count":2,"Tags":["a"]}',
    );
  });
  test('a key that only starts with Credentials is not redacted', () => {
    expect(quoted({ CredentialsNote: 'visible' }, '')).toBe('{"CredentialsNote":"visible"}');
  });
  test('a redacted object value is still cut to 200 characters', () => {
    const q = quoted({ Name: 'n'.repeat(400), Credentials: { Password: 'hunter2' } }, '');
    expect(q).toHaveLength(200);
    expect(q.endsWith('...')).toBe(true);
    expect(q).not.toContain('hunter2');
  });
});
