// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { FamilyDashboardOutput, FormulaFile, FormulaPayload, FormulaPayloadBody } from '@cfq/core';
import { stage } from '@cfq/widgets';
import { App, Fn, Lazy, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { Certificate } from 'aws-cdk-lib/aws-certificatemanager';
import { Bucket } from 'aws-cdk-lib/aws-s3';
import { CdkConstants } from '../src/constants';
import { StaticAssets } from '../src/static-assets';

const cdk = () =>
  new Stack(new App(), 'TestStack', { env: { account: '123456789012', region: 'us-east-1' } });
const pages = stage(fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-widgets-')));
const body = { formulas: [{ n: 'Revenue', e: 'sum({amount})' }] };
// <slug>-<12hex>.json, the value FamilyDashboardOutput.formulaFileName carries for this name and body
const salesFile = FormulaFile.fileName('sales', body);

describe('StaticAssets.addFormulaJson', () => {
  test('writes formulas/<FormulaFile.fileName(name, body)> through a second deployment and returns the widget URL for it', () => {
    const stack = cdk();
    const assets = new StaticAssets(stack, 'Assets');
    const url = assets.addFormulaJson('sales', body);
    expect(stack.resolve(url)['Fn::Join'][1][2]).toBe(
      `/static/${pages.widget}?table=../formulas/${salesFile}`,
    );
    const t = Template.fromStack(stack);
    t.resourceCountIs('Custom::CDKBucketDeployment', 2);
    t.hasResourceProperties(
      'Custom::CDKBucketDeployment',
      Match.objectLike({
        DestinationBucketKeyPrefix: CdkConstants.FORMULAS_PREFIX,
        Prune: false,
        DistributionPaths: ['/formulas/*'],
      }),
    );
    // The staged object carries the name core computed, not a name the caller spelled. The template holds
    // only the asset hash, so the name is read from the synthesized asset directory.
    const assembly = App.of(stack)!.synth();
    const staged = fs
      .readdirSync(assembly.directory)
      .filter((entry) => entry.startsWith('asset.'))
      .map((entry) => path.join(assembly.directory, entry, salesFile))
      .filter((file) => fs.existsSync(file));
    expect(staged).toHaveLength(1);
    expect(fs.readFileSync(staged[0], 'utf8')).toBe(FormulaFile.serialize(body));
  });

  test('two names share one formula deployment that carries both files', () => {
    const stack = cdk();
    const assets = new StaticAssets(stack, 'Assets');
    assets.addFormulaJson('sales', { a: 1 });
    assets.addFormulaJson('ops', { b: 2 });
    const t = Template.fromStack(stack);
    t.resourceCountIs('Custom::CDKBucketDeployment', 2);
    // The second name goes through addSource: without it the deployment would carry one source, not two.
    const formulas = Object.values(t.findResources('Custom::CDKBucketDeployment')).filter(
      (r) => r.Properties.DestinationBucketKeyPrefix === CdkConstants.FORMULAS_PREFIX,
    );
    expect(formulas).toHaveLength(1);
    expect(formulas[0].Properties.SourceObjectKeys).toHaveLength(2);
    expect(formulas[0].Properties.SourceBucketNames).toHaveLength(2);
    const assembly = App.of(stack)!.synth();
    const staged = fs
      .readdirSync(assembly.directory)
      .filter((entry) => entry.startsWith('asset.'))
      .flatMap((entry) =>
        [FormulaFile.fileName('sales', { a: 1 }), FormulaFile.fileName('ops', { b: 2 })]
          .map((file) => path.join(assembly.directory, entry, file))
          .filter((file) => fs.existsSync(file)),
      );
    expect(staged).toHaveLength(2);
  });

  test('a file name the widget would not fetch is refused and the name stays free', () => {
    const assets = new StaticAssets(cdk(), 'Assets');
    const spy = jest.spyOn(FormulaFile, 'fileName').mockReturnValueOnce('../x.json');
    try {
      expect(() => assets.addFormulaJson('sales', body)).toThrow(
        /TestStack\/Assets: formula name "sales" yields the file name "\.\.\/x\.json", which the widget would not fetch \(FormulaFile\.PATTERN /,
      );
    } finally {
      spy.mockRestore();
    }
    // the guard runs before the name is recorded, so the same name can still be added
    expect(assets.addFormulaJson('sales', body)).toContain(salesFile);
  });

  test('refuses a body that holds a CDK token and accepts the same shape resolved', () => {
    const open = new Stack(new App(), 'OpenStack');
    const openAssets = new StaticAssets(open, 'Assets');
    // an environment-agnostic stack: its account is a token that resolves only at deploy time
    const withToken = () => openAssets.addFormulaJson('sales', { account: open.account });
    const refusal =
      /OpenStack\/Assets: .*formula bodies take resolved values; resolve tokens before/;
    expect(withToken).toThrow(refusal);
    // control: a stack with a concrete account resolves it at construction, so the same call is fine
    const stack = cdk();
    const assets = new StaticAssets(stack, 'Assets');
    const resolved = () => assets.addFormulaJson('sales', { account: stack.account });
    expect(resolved).not.toThrow();
    expect(stack.account).toBe('123456789012');
  });

  test.each([
    ['a Lazy string', Lazy.string({ produce: () => 'x' })],
    ['a list token', Lazy.list({ produce: () => ['x'] })],
    ['a number token', Lazy.number({ produce: () => 7 })],
    ['a Lazy IResolvable', Lazy.any({ produce: () => ({ x: 1 }) })],
  ])('refuses %s, naming the member, and uploads nothing', (_label, value) => {
    const stack = cdk();
    const assets = new StaticAssets(stack, 'Assets');
    expect(() => assets.addFormulaJson('sales', { a: { b: value } })).toThrow(
      /TestStack\/Assets: the body of formula "sales" holds a CDK token at body\.a\.b; .*resolve tokens before addFormulaJson/,
    );
    // inside an array element too, and the refused name stays free
    expect(() => assets.addFormulaJson('sales', { a: [1, { b: value }] })).toThrow(
      /holds a CDK token at body\.a\[1\]\.b;/,
    );
    Template.fromStack(stack).resourceCountIs('Custom::CDKBucketDeployment', 1);
    expect(() => assets.addFormulaJson('sales', { a: 1 })).not.toThrow();
  });

  test('refuses a token used as an object key', () => {
    const assets = new StaticAssets(cdk(), 'Assets');
    const key = Lazy.string({ produce: () => 'k' });
    expect(() => assets.addFormulaJson('sales', { a: { [key]: 1 } })).toThrow(
      /holds a CDK token at body\.a\[".*"\] \(the key\);/,
    );
  });

  test('a token in a typed output is refused naming addDashboardFormulas, not addFormulaJson', () => {
    const assets = new StaticAssets(cdk(), 'Assets');
    const withToken = {
      d: [],
      dashboards: [],
      topics: [],
      cadences: [
        { name: Lazy.string({ produce: () => 'daily' }), schedule: 'daily' },
      ] as unknown as FormulaPayloadBody['cadences'],
    };
    const output = {
      name: 'sales',
      definition: {} as unknown as FamilyDashboardOutput['definition'],
      formulaPayload: withToken,
      formulaFileName: FormulaPayload.fileName('sales', withToken),
      sheets: [],
    } as FamilyDashboardOutput;
    expect(() => assets.addDashboardFormulas(output)).toThrow(
      /holds a CDK token at body\.cadences\[0\]\.name; formula bodies take resolved values; resolve tokens before addDashboardFormulas$/,
    );
  });

  test.each([
    ['a Lazy string', () => Lazy.string({ produce: () => 'x' })],
    ['a list token', () => Lazy.list({ produce: () => ['x'] })],
    ['Fn.getAzs()', () => Fn.getAzs()],
    ['a number token', () => Lazy.number({ produce: () => 7 })],
    ['a Lazy IResolvable', () => Lazy.any({ produce: () => ({ x: 1 }) })],
  ])('refuses a toJSON that returns %s, naming the member, and uploads nothing', (_label, make) => {
    const stack = cdk();
    const assets = new StaticAssets(stack, 'Assets');
    class Computed {
      toJSON(): unknown {
        return make();
      }
    }
    expect(() => assets.addFormulaJson('sales', { a: { b: new Computed() } })).toThrow(
      /TestStack\/Assets: the body of formula "sales" holds a CDK token at body\.a\.b; .*resolve tokens before addFormulaJson/,
    );
    expect(() => assets.addFormulaJson('sales', { a: [1, new Computed()] })).toThrow(
      /holds a CDK token at body\.a\[1\];/,
    );
    // the serialized text was never hashed or uploaded, and the refused name stays free
    Template.fromStack(stack).resourceCountIs('Custom::CDKBucketDeployment', 1);
    expect(() => assets.addFormulaJson('sales', { a: 1 })).not.toThrow();
  });

  test('a token that only the serialized text holds is refused, naming the member', () => {
    const stack = cdk();
    const assets = new StaticAssets(stack, 'Assets');
    // pure on the first call and a token on the next: the member walk reads the first, the serializer the second
    let calls = 0;
    const flaky = {
      toJSON: (): unknown => (++calls === 1 ? 'x' : Lazy.string({ produce: () => 'x' })),
    };
    expect(() => assets.addFormulaJson('sales', { a: { b: flaky } })).toThrow(
      /TestStack\/Assets: the body of formula "sales" holds a CDK token at body\.a\.b in its serialized form; .*resolve tokens before addFormulaJson/,
    );
    Template.fromStack(stack).resourceCountIs('Custom::CDKBucketDeployment', 1);
    expect(() => assets.addFormulaJson('sales', { a: 1 })).not.toThrow();
  });

  test('a toJSON that returns a fresh value on every call uploads bytes that hash to the name', () => {
    const stack = cdk();
    const assets = new StaticAssets(stack, 'Assets');
    let calls = 0;
    const counter = { toJSON: () => ({ n: ++calls }) };
    const url = assets.addFormulaJson('counted', { c: counter });
    const name = decodeURIComponent(url.split('../formulas/')[1] ?? '');
    // control: a second serialization of the same body would read a different value
    expect(FormulaFile.serialize({ c: counter })).not.toBe(FormulaFile.serialize({ c: counter }));
    const assembly = App.of(stack)!.synth();
    const staged = fs
      .readdirSync(assembly.directory)
      .filter((entry) => entry.startsWith('asset.'))
      .map((entry) => path.join(assembly.directory, entry, name))
      .filter((file) => fs.existsSync(file));
    expect(staged).toHaveLength(1);
    const bytes = fs.readFileSync(staged[0], 'utf8');
    const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 12);
    expect(name).toBe(`counted-${hash}.json`);
  });

  test('a cyclic body is refused with a TypeError that names the member path', () => {
    const stack = cdk();
    const assets = new StaticAssets(stack, 'Assets');
    const cyclic: { [key: string]: unknown } = {};
    cyclic.self = { back: cyclic };
    expect(() => assets.addFormulaJson('sales', { a: cyclic })).toThrow(TypeError);
    expect(() => assets.addFormulaJson('sales', { a: cyclic })).toThrow(
      /cycle at body\.a\.self\.back/,
    );
    expect(() => assets.addFormulaJson('sales', { a: 1 })).not.toThrow();
  });

  test('no bucket is pruned under formulas/: a supplied one or the one the construct creates', () => {
    const own = cdk();
    new StaticAssets(own, 'Assets').addFormulaJson('sales', body);
    const shared = cdk();
    new StaticAssets(shared, 'Assets', {
      bucket: Bucket.fromBucketName(shared, 'Shared', 'shared-assets-bucket'),
    }).addFormulaJson('sales', body);
    const pruneOf = (stack: Stack): unknown[] =>
      Object.values(Template.fromStack(stack).findResources('Custom::CDKBucketDeployment'))
        .filter((r) => r.Properties.DestinationBucketKeyPrefix === CdkConstants.FORMULAS_PREFIX)
        .map((r) => r.Properties.Prune);
    // the dashboards that name these files deploy in a later stack, so a prune would delete files they still use
    expect(pruneOf(own)).toEqual([false]);
    expect(pruneOf(shared)).toEqual([false]);
  });

  test('creates no formula deployment when nothing was added', () => {
    const stack = cdk();
    new StaticAssets(stack, 'Assets');
    Template.fromStack(stack).resourceCountIs('Custom::CDKBucketDeployment', 1);
  });

  test('a name with no ASCII alphanumeric slugs to x and is still a file the widget fetches', () => {
    const assets = new StaticAssets(cdk(), 'Assets');
    // FormulaFile.slug never returns '' (the fallback is 'x'), so every name yields a file matching
    // FormulaFile.PATTERN and the construct's cross-check is unreachable from any caller input.
    const url = assets.addFormulaJson('売上', body);
    expect(url).toMatch(/\?table=\.\.\/formulas\/x-[0-9a-f]{12}\.json$/);
    expect(FormulaFile.fileName('売上', body)).toMatch(/^x-[0-9a-f]{12}\.json$/);
  });

  test('refuses a duplicate name', () => {
    const assets = new StaticAssets(cdk(), 'Assets');
    assets.addFormulaJson('sales', { a: 1 });
    expect(() => assets.addFormulaJson('sales', { a: 2 })).toThrow(
      /TestStack\/Assets: formula name "sales" was already added/,
    );
  });

  test('with a custom domain the returned URL is a literal', () => {
    const stack = cdk();
    const cert = Certificate.fromCertificateArn(
      stack,
      'Cert',
      'arn:aws:acm:us-east-1:123456789012:certificate/11111111-2222-3333-4444-555555555abc',
    );
    const assets = new StaticAssets(stack, 'Assets', {
      certificate: cert,
      domainNames: ['widgets.example.com'],
    });
    expect(assets.addFormulaJson('sales', body)).toBe(
      `https://widgets.example.com/static/${pages.widget}?table=../formulas/${salesFile}`,
    );
  });

  test("names the file with core's FormulaFile: the URL names FormulaFile.fileName(name, body), which matches FormulaFile.PATTERN", () => {
    expect(salesFile).toMatch(/^sales-[0-9a-f]{12}\.json$/);
    expect(new RegExp(FormulaFile.PATTERN).test(salesFile)).toBe(true);
    const url = new StaticAssets(cdk(), 'Assets').addFormulaJson('sales', body);
    expect(url.endsWith(`?table=../formulas/${salesFile}`)).toBe(true);
    // a different body under the same name is a different file: the hash is over FormulaFile.serialize(body)
    expect(FormulaFile.fileName('sales', { formulas: [] })).not.toBe(salesFile);
    // the dashboard NAME is what the caller passes; fileName slugs it, so a name and its slug name the same file
    expect(FormulaFile.fileName('Sales Dashboard', body)).toBe(
      FormulaFile.fileName(FormulaFile.slug('Sales Dashboard'), body),
    );
  });
});

describe('StaticAssets.addDashboardFormulas', () => {
  const payload: FormulaPayloadBody = {
    d: [],
    dashboards: [],
    topics: [],
    cadences: [{ name: 'daily', schedule: 'daily' }] as unknown as FormulaPayloadBody['cadences'],
  };
  const outputFor = (name: string, formulaPayload: FormulaPayloadBody): FamilyDashboardOutput => ({
    name,
    definition: {} as unknown as FamilyDashboardOutput['definition'],
    formulaPayload,
    formulaFileName: FormulaPayload.fileName(name, formulaPayload),
    sheets: [],
  });

  test("uploads the builder's payload under the file name its definition names", () => {
    const stack = cdk();
    const assets = new StaticAssets(stack, 'Assets');
    const output = outputFor('sales', payload);
    assets.addDashboardFormulas(output);
    Template.fromStack(stack).resourceCountIs('Custom::CDKBucketDeployment', 2);
    const assembly = App.of(stack)!.synth();
    const staged = fs
      .readdirSync(assembly.directory)
      .filter((entry) => entry.startsWith('asset.'))
      .map((entry) => path.join(assembly.directory, entry, output.formulaFileName))
      .filter((file) => fs.existsSync(file));
    expect(staged).toHaveLength(1);
    expect(fs.readFileSync(staged[0], 'utf8')).toBe(FormulaPayload.compactJson(payload));
  });

  test('accepts a payload rebuilt in another member order: the same file name, the same bytes', () => {
    const stack = cdk();
    const assets = new StaticAssets(stack, 'Assets');
    const output = outputFor('sales', payload);
    // the same content with the keys in another order, top level and nested: what a struct that went to
    // Python, Java, C# or Go and came back is rebuilt as
    const rebuilt: FamilyDashboardOutput = {
      ...output,
      formulaPayload: {
        cadences: [
          { schedule: 'daily', name: 'daily' },
        ] as unknown as FormulaPayloadBody['cadences'],
        topics: payload.topics,
        dashboards: payload.dashboards,
        d: payload.d,
      },
    };
    expect(JSON.stringify(rebuilt.formulaPayload)).not.toBe(JSON.stringify(payload)); // control: really reordered
    expect(FormulaPayload.fileName('sales', rebuilt.formulaPayload)).toBe(output.formulaFileName);
    expect(() => assets.addDashboardFormulas(rebuilt)).not.toThrow();
    const assembly = App.of(stack)!.synth();
    const staged = fs
      .readdirSync(assembly.directory)
      .filter((entry) => entry.startsWith('asset.'))
      .map((entry) => path.join(assembly.directory, entry, output.formulaFileName))
      .filter((file) => fs.existsSync(file));
    expect(staged).toHaveLength(1);
    expect(fs.readFileSync(staged[0], 'utf8')).toBe(FormulaPayload.compactJson(payload));
  });

  test('refuses an edited payload, naming the dashboard and both file names', () => {
    const stack = cdk();
    const assets = new StaticAssets(stack, 'Assets');
    const output = outputFor('sales', payload);
    // content changed after the builder named the file
    const edited: FamilyDashboardOutput = {
      ...output,
      formulaPayload: { ...payload, topics: [{ name: 'added', datasets: [], questions: [] }] },
    };
    const editedFile = FormulaPayload.fileName('sales', edited.formulaPayload);
    expect(editedFile).not.toBe(output.formulaFileName);
    expect(() => assets.addDashboardFormulas(edited)).toThrow(
      `TestStack/Assets: the formula payload of dashboard "sales" serializes to "${editedFile}", not "${output.formulaFileName}"`,
    );
    // the name is still free for the genuine output, and the refused payload added no source
    expect(() => assets.addDashboardFormulas(output)).not.toThrow();
    const formulas = Object.values(
      Template.fromStack(stack).findResources('Custom::CDKBucketDeployment'),
    ).filter((r) => r.Properties.DestinationBucketKeyPrefix === CdkConstants.FORMULAS_PREFIX);
    expect(formulas).toHaveLength(1);
    expect(formulas[0].Properties.SourceObjectKeys).toHaveLength(1);
  });

  test('refuses a dashboard name added twice', () => {
    const assets = new StaticAssets(cdk(), 'Assets');
    assets.addDashboardFormulas(outputFor('sales', payload));
    expect(() => assets.addDashboardFormulas(outputFor('sales', payload))).toThrow(
      /TestStack\/Assets: formula name "sales" was already added/,
    );
  });

  test('the raw method still takes a plain object', () => {
    const assets = new StaticAssets(cdk(), 'Assets');
    const url = assets.addFormulaJson('plain', { a: 1 });
    const file = FormulaFile.fileName('plain', { a: 1 });
    expect(url.endsWith(`?table=../formulas/${file}`)).toBe(true);
  });
});
