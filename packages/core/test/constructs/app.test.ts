// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { mkdtempSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Construct } from 'constructs';
import { QuickSightApp } from '../../src/constructs/app';
import {
  CliOperation,
  QuickSightResource,
  QuickSightResourceProps,
  ResourceType,
} from '../../src/constructs/resource';
import { RuleEngine } from '../../src/rules';

class Leaf extends QuickSightResource {
  constructor(scope: Construct, id: string, props: QuickSightResourceProps) {
    super(scope, id, ResourceType.FOLDER, props);
  }
  public toDefinition(): { [key: string]: unknown } {
    return {};
  }
  protected arnKind(): string {
    return 'folder';
  }
  protected idFieldName(): string {
    return 'FolderId';
  }
  protected requestBody(_operation: CliOperation): { [key: string]: unknown } {
    return {};
  }
  protected cfnProperties(): { [key: string]: unknown } {
    return {};
  }
}

describe('QuickSightApp', () => {
  const priorOutdir = process.env.CFQ_OUTDIR;
  beforeEach(() => {
    delete process.env.CFQ_OUTDIR;
  });
  afterAll(() => {
    if (priorOutdir === undefined) {
      delete process.env.CFQ_OUTDIR;
    } else {
      process.env.CFQ_OUTDIR = priorOutdir;
    }
  });

  it('defaults outdir, partition and console url pattern; identity carries no account or region until given', () => {
    const app = new QuickSightApp();
    expect(app.outdir).toBe('cfq.out');
    expect(app.identity).toEqual({ awsAccountId: undefined, region: undefined, partition: 'aws' });
    expect(app.dashboardUrl('sales')).toBe(
      'https://{{region}}.quicksight.aws.amazon.com/sn/dashboards/sales',
    );
  });
  it('reads CFQ_OUTDIR when no outdir is given, and an explicit outdir wins over it', () => {
    process.env.CFQ_OUTDIR = 'from-env';
    expect(new QuickSightApp().outdir).toBe('from-env');
    expect(new QuickSightApp({ outdir: 'explicit' }).outdir).toBe('explicit');
  });
  it('resolves the console url with a region and records the identity it was given', () => {
    const app = new QuickSightApp({ region: 'eu-west-1', awsAccountId: '123456789012' });
    expect(app.identity).toEqual({
      awsAccountId: '123456789012',
      region: 'eu-west-1',
      partition: 'aws',
    });
    expect(app.dashboardUrl('sales')).toBe(
      'https://eu-west-1.quicksight.aws.amazon.com/sn/dashboards/sales',
    );
  });
  it('refuses an empty outdir, naming the argument and what to do', () => {
    expect(() => new QuickSightApp({ outdir: '' })).toThrow(
      'QuickSightApp: outdir must not be empty; give a path or omit it',
    );
  });
  it('refuses a CFQ_OUTDIR that is set but empty, naming the variable, and lets an explicit outdir win over it', () => {
    process.env.CFQ_OUTDIR = '';
    expect(() => new QuickSightApp()).toThrow(
      'QuickSightApp: CFQ_OUTDIR is set but empty; unset it or give a path',
    );
    expect(new QuickSightApp({ outdir: 'explicit' }).outdir).toBe('explicit');
  });
  it('refuses an empty region and an empty partition, which would render arn:aws:quicksight::<account>:...', () => {
    expect(() => new QuickSightApp({ region: '' })).toThrow(
      'QuickSightApp: region must not be empty; give a region such as "us-east-1", or omit it so renderings carry {{region}}',
    );
    expect(() => new QuickSightApp({ partition: '' })).toThrow(
      'QuickSightApp: partition must not be empty; give a partition such as "aws", or omit it for the default',
    );
  });
  it('refuses an empty consoleUrlPattern, which the ?? default would keep and dashboardUrl would resolve to an empty string', () => {
    expect(() => new QuickSightApp({ consoleUrlPattern: '' })).toThrow(
      'QuickSightApp: consoleUrlPattern must not be empty; give a pattern such as "https://${region}.quicksight.${partition}.amazon.com/sn/dashboards/${id}", or omit it for the default',
    );
  });
  it('synthesizes an app with no resources into an empty manifest and a .gitignore of *', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'cfq-app-'));
    try {
      const outdir = join(scratch, 'out');
      const assembly = new QuickSightApp({ outdir }).synth();
      expect(assembly.directory).toBe(outdir);
      expect(assembly.warnings).toEqual([]);
      expect(JSON.parse(readFileSync(join(outdir, 'manifest.json'), 'utf8'))).toEqual({
        version: 1,
        identity: { partition: 'aws' },
        resources: [],
        complete: true,
      });
      expect(readFileSync(join(outdir, '.gitignore'), 'utf8')).toBe('*\n');
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
  it('refuses a malformed account id', () => {
    expect(() => new QuickSightApp({ awsAccountId: '12345' })).toThrow(
      'QuickSightApp: awsAccountId must be 12 digits, got "12345"',
    );
  });
  it('substitutes partition and account into a custom pattern, and exposes the pattern and the default', () => {
    const custom = 'https://${region}.quicksight.${partition}.example/${account}/${id}';
    const app = new QuickSightApp({
      region: 'us-west-2',
      awsAccountId: '123456789012',
      partition: 'aws-us-gov',
      consoleUrlPattern: custom,
    });
    expect(app.consoleUrlPattern).toBe(custom);
    expect(app.dashboardUrl('d1')).toBe(
      'https://us-west-2.quicksight.aws-us-gov.example/123456789012/d1',
    );
    expect(new QuickSightApp({ consoleUrlPattern: custom }).dashboardUrl('d1')).toBe(
      'https://{{region}}.quicksight.aws.example/{{account}}/d1',
    );
    expect(new QuickSightApp().consoleUrlPattern).toBe(QuickSightApp.DEFAULT_CONSOLE_URL_PATTERN);
    expect(QuickSightApp.DEFAULT_CONSOLE_URL_PATTERN).toBe(
      'https://${region}.quicksight.${partition}.amazon.com/sn/dashboards/${id}',
    );
  });
  it('uses the standard rule engine when none is given', () => {
    expect(new QuickSightApp().rules).toBeInstanceOf(RuleEngine);
    expect(new QuickSightApp({ rules: new RuleEngine([]) }).rules.rules).toEqual([]);
  });
  it('lists the resources of its tree in construct order, parent before children, and nothing that is not a resource', () => {
    const app = new QuickSightApp();
    const first = new Leaf(app, 'First', { resourceId: 'first' });
    const plain = new Construct(app, 'Plain');
    const nested = new Leaf(plain, 'Nested', { resourceId: 'nested' });
    const second = new Leaf(app, 'Second', { resourceId: 'second' });
    expect(app.resources()).toEqual([first, nested, second]);
    expect(new QuickSightApp().resources()).toEqual([]);
  });
  it('checks the empty region first, then the region and partition patterns', () => {
    // The empty text wins: no pattern text is mentioned.
    expect(() => new QuickSightApp({ region: '' })).toThrow(/region must not be empty/);
    expect(() => new QuickSightApp({ region: '' })).not.toThrow(/must match/);
    expect(() => new QuickSightApp({ region: 'us-east-1x' })).toThrow(
      /QuickSightApp: region "us-east-1x" must match /,
    );
    expect(() => new QuickSightApp({ region: 'us-east-1/../x' })).toThrow(/region .* must match /);
    expect(() => new QuickSightApp({ region: '${partition}' })).toThrow(/region .* must match /);
    expect(() => new QuickSightApp({ partition: 'aws cn' })).toThrow(
      /QuickSightApp: partition "aws cn" must match /,
    );
    expect(() => new QuickSightApp({ partition: '' })).toThrow(/partition must not be empty/);
    // The partitions and regions the service lists pass.
    for (const region of [
      'us-east-1',
      'eu-west-3',
      'us-gov-west-1',
      'cn-north-1',
      'us-isob-east-1',
      'eusc-de-east-1',
    ]) {
      expect(new QuickSightApp({ region }).identity.region).toBe(region);
    }
    for (const partition of ['aws', 'aws-cn', 'aws-us-gov', 'aws-iso-b', 'aws-eusc']) {
      expect(new QuickSightApp({ partition }).identity.partition).toBe(partition);
    }
  });
  it('builds the dashboard url in one pass: a substituted value is never scanned again', () => {
    const app = new QuickSightApp({
      region: 'us-east-1',
      awsAccountId: '123456789012',
      consoleUrlPattern: 'https://${region}.example/${account}/${id}',
    });
    expect(app.dashboardUrl('${region}')).toBe('https://us-east-1.example/123456789012/${region}');
    expect(app.dashboardUrl('${account}')).toBe(
      'https://us-east-1.example/123456789012/${account}',
    );
    // A region or partition that carries a later token cannot be built, so no URL is half substituted.
    expect(() => new QuickSightApp({ region: 'a${partition}' })).toThrow(/region .* must match /);
  });
});
