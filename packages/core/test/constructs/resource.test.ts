// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { Construct } from 'constructs';
import { QuickSightApp } from '../../src/constructs/app';
import {
  APP_MARKER,
  CliOperation,
  QuickSightResource,
  QuickSightResourceProps,
  ResourceType,
} from '../../src/constructs/resource';
import { RuleEngine } from '../../src/rules';
import { RuleSeverity } from '../../src/types';

/** Minimal concrete resource so the base class can be tested on its own. */
class Probe extends QuickSightResource {
  constructor(scope: Construct, id: string, props: QuickSightResourceProps) {
    super(scope, id, ResourceType.THEME, props);
  }
  public toDefinition(): { [key: string]: unknown } {
    return { Name: 'probe' };
  }
  protected arnKind(): string {
    return 'theme';
  }
  protected idFieldName(): string {
    return 'ThemeId';
  }
  protected requestBody(operation: CliOperation): { [key: string]: unknown } {
    return { Name: 'probe', Op: operation };
  }
  protected cfnProperties(): { [key: string]: unknown } {
    return { Name: 'probe' };
  }
}

const perm = {
  principal: 'arn:aws:quicksight:us-east-1:123456789012:group/default/g',
  actions: ['quicksight:DescribeTheme'],
};

/**
 * A second, independent copy of the package's modules: jest.isolateModules loads every module again (the constructs package
 * included), so the copy's QuickSightResource is a different class object, the shape of a monorepo consumer with two versions
 * of the package. requireActual inside the callback reads the isolated registry, so no `require` is needed.
 */
function loadSecondCopy() {
  let Second!: typeof import('../../src/constructs/resource');
  let SecondApp!: typeof import('../../src/constructs/app');
  jest.isolateModules(() => {
    Second = jest.requireActual<typeof import('../../src/constructs/resource')>(
      '../../src/constructs/resource',
    );
    SecondApp = jest.requireActual<typeof import('../../src/constructs/app')>(
      '../../src/constructs/app',
    );
  });
  class OtherProbe extends Second.QuickSightResource {
    constructor(scope: Construct, id: string, props: QuickSightResourceProps) {
      super(scope, id, Second.ResourceType.THEME, props);
    }
    public toDefinition(): { [key: string]: unknown } {
      return { Name: 'other' };
    }
    protected arnKind(): string {
      return 'theme';
    }
    protected idFieldName(): string {
      return 'ThemeId';
    }
    protected requestBody(): { [key: string]: unknown } {
      return { Name: 'other' };
    }
    protected cfnProperties(): { [key: string]: unknown } {
      return { Name: 'other' };
    }
  }
  return { Second, SecondApp, OtherProbe };
}

describe('QuickSightResource', () => {
  it('takes its type from the constructor, resolves identity from the app and derives the ARN', () => {
    const app = new QuickSightApp({ awsAccountId: '123456789012', region: 'us-east-1' });
    const r = new Probe(app, 'Brand', { resourceId: 'Brand' });
    expect(r.resourceType).toBe(ResourceType.THEME);
    expect(r.resourceId).toBe('Brand');
    expect(r.arn).toBe('arn:aws:quicksight:us-east-1:123456789012:theme/Brand');
  });
  it('uses tokens when the app has no account or region', () => {
    const app = new QuickSightApp();
    const r = new Probe(app, 'Brand', { resourceId: 'brand-theme' });
    expect(r.arn).toBe('arn:aws:quicksight:{{region}}:{{account}}:theme/brand-theme');
    expect(r.toCliInput(CliOperation.CREATE).AwsAccountId).toBe('{{account}}');
  });
  it('create input carries id, body, Permissions and Tags; update input carries none of Permissions/Tags', () => {
    const app = new QuickSightApp({ awsAccountId: '123456789012', region: 'us-east-1' });
    const r = new Probe(app, 'Brand', {
      resourceId: 'Brand',
      permissions: [perm],
      tags: { team: 'bi' },
    });
    expect(r.toCliInput(CliOperation.CREATE)).toEqual({
      AwsAccountId: '123456789012',
      ThemeId: 'Brand',
      Name: 'probe',
      Op: 'create',
      Permissions: [{ Principal: perm.principal, Actions: perm.actions }],
      Tags: [{ Key: 'team', Value: 'bi' }],
    });
    const update = r.toCliInput(CliOperation.UPDATE);
    expect(update).not.toHaveProperty('Permissions');
    expect(update).not.toHaveProperty('Tags');
    expect(update.Op).toBe('update');
  });
  it('renders the grants it was given as they were at construction: a grant object or action list changed afterwards changes nothing', () => {
    const app = new QuickSightApp();
    const grant = { principal: perm.principal, actions: [...perm.actions] };
    const probe = new Probe(app, 'Grants', { resourceId: 'Grants', permissions: [grant] });
    const before = JSON.stringify([probe.permissions, probe.toPermissionsCliInput()]);
    grant.actions.push('quicksight:DeleteTheme');
    grant.principal = 'arn:aws:quicksight:us-east-1:123456789012:group/default/other';
    expect(JSON.stringify([probe.permissions, probe.toPermissionsCliInput()])).toBe(before);
    expect(probe.permissions[0]).not.toBe(grant);
  });
  it('permissions input is the update-*-permissions body, or undefined when there are none', () => {
    const app = new QuickSightApp({ awsAccountId: '123456789012', region: 'us-east-1' });
    expect(
      new Probe(app, 'A', { resourceId: 'A', permissions: [perm] }).toPermissionsCliInput(),
    ).toEqual({
      AwsAccountId: '123456789012',
      ThemeId: 'A',
      GrantPermissions: [{ Principal: perm.principal, Actions: perm.actions }],
    });
    expect(new Probe(app, 'B', { resourceId: 'B' }).toPermissionsCliInput()).toBeUndefined();
  });
  it('toCloudFormation carries cfnType, account, id, Permissions and Tags', () => {
    const app = new QuickSightApp({ awsAccountId: '123456789012', region: 'us-east-1' });
    const r = new Probe(app, 'Brand', {
      resourceId: 'Brand',
      permissions: [perm],
      tags: { team: 'bi' },
    });
    expect(r.toCloudFormation()).toEqual({
      cfnType: 'AWS::QuickSight::Theme',
      properties: {
        AwsAccountId: '123456789012',
        ThemeId: 'Brand',
        Name: 'probe',
        Permissions: [{ Principal: perm.principal, Actions: perm.actions }],
        Tags: [{ Key: 'team', Value: 'bi' }],
      },
    });
  });
  it('refuses an empty resourceId, a duplicate principal and a root that is not a QuickSightApp', () => {
    const app = new QuickSightApp();
    expect(() => new Probe(app, 'Empty', { resourceId: '' })).toThrow(
      'Empty: resourceId must not be empty',
    );
    // A resourceId that is not a string is refused with the same text and leaves no node: a number would otherwise be written
    // into the request as a number, and undefined would surface as a bare TypeError.
    for (const [id, bad] of [
      ['Missing', undefined],
      ['Number', 7],
      ['Null', null],
    ] as const) {
      expect(() => new Probe(app, id, { resourceId: bad as never })).toThrow(
        `${id}: resourceId must not be empty`,
      );
      expect(app.node.tryFindChild(id)).toBeUndefined();
    }
    expect(() => new Probe(app, 'Dup', { resourceId: 'Dup', permissions: [perm, perm] })).toThrow(
      'appears twice',
    );
    const bare = new (class extends Construct {
      constructor() {
        super(undefined as unknown as Construct, 'root');
      }
    })();
    // constructs 10.5.0 drops only EMPTY ids from Node.path, so the app's '' root contributes no segment while a named root
    // does: a child `X` of a root named `root` has the path `root/X`.
    expect(() => new Probe(bare, 'X', { resourceId: 'X' }).app).toThrow(
      'Probe at root/X: the construct tree root must be a QuickSightApp',
    );
  });
  it('validate delegates to the app rule engine with the RuleContext and returns its findings', () => {
    const seen: unknown[] = [];
    const spy = {
      id: 'CFQ-TEST-000',
      severity: RuleSeverity.ERROR,
      summary: 's',
      check: (ctx: unknown) => {
        seen.push(ctx);
        return [];
      },
    };
    const app = new QuickSightApp({ rules: new RuleEngine([spy]) });
    const r = new Probe(app, 'V', { resourceId: 'V' });
    expect(r.validate()).toEqual([]);
    expect(seen).toStrictEqual([
      {
        resourceType: 'Theme',
        resourceId: 'V',
        resource: r,
        definition: { Name: 'probe' },
        schema: undefined,
        datasetSchemas: undefined,
        knownDatasetIdentifiers: undefined,
        app,
      },
    ]);
  });
  it('refuses a request or a template that still carries an unresolvable dataset placeholder, and leaves toDefinition alone', () => {
    class Unresolved extends Probe {
      protected requestBody(): { [key: string]: unknown } {
        return { Name: 'probe', Source: '${cfq:dataset:Orders}' };
      }
      protected cfnProperties(): { [key: string]: unknown } {
        return this.requestBody();
      }
    }
    const r = new Unresolved(new QuickSightApp(), 'U', { resourceId: 'U' });
    expect(() => r.toCliInput(CliOperation.CREATE)).toThrow(
      'U: the create request still carries the dataset placeholder ${cfq:dataset:Orders}; "Orders" is not an identifier this resource binds to a DataSet in the app and no real ARN was given (rule CFQ-DATASET-004 reports it at synth)',
    );
    expect(() => r.toCloudFormation()).toThrow(
      'U: the CloudFormation template still carries the dataset placeholder ${cfq:dataset:Orders}',
    );
    expect(r.toDefinition()).toEqual({ Name: 'probe' });
  });
  it('refuses a body whose one member holds 50,000 dataset openings with a short message, in under 2000 ms', () => {
    const openings = '${cfq:dataset:'.repeat(50_000);
    class LongText extends Probe {
      protected requestBody(): { [key: string]: unknown } {
        return { Name: 'probe', Source: openings };
      }
      protected cfnProperties(): { [key: string]: unknown } {
        return this.requestBody();
      }
    }
    const r = new LongText(new QuickSightApp(), 'U', { resourceId: 'U' });
    let message = '';
    let fastest = Infinity;
    for (let run = 0; run < 5; run++) {
      const started = Date.now();
      try {
        r.toCliInput(CliOperation.CREATE);
      } catch (e) {
        message = (e as Error).message;
      }
      fastest = Math.min(fastest, Date.now() - started);
    }
    expect(message).toContain('U: the create request still carries ');
    expect(message).toContain(
      ', which starts a dataset placeholder with no closing brace (rule CFQ-DATASET-004 reports it at synth), at /Source',
    );
    expect(message.length).toBeLessThan(500);
    expect(fastest).toBeLessThan(2000);
  });

  it('reads each string on its own: an opening with no closing brace is refused at its path, though a later string holds a brace', () => {
    class Split extends Probe {
      protected requestBody(): { [key: string]: unknown } {
        return { Name: 'probe', A: 'x ${cfq:dataset:Orders', B: 'y}' };
      }
      protected cfnProperties(): { [key: string]: unknown } {
        return this.requestBody();
      }
    }
    const r = new Split(new QuickSightApp(), 'U', { resourceId: 'U' });
    expect(() => r.toCliInput(CliOperation.CREATE)).toThrow(
      'U: the create request still carries ${cfq:dataset:Orders, which starts a dataset placeholder with no closing brace (rule CFQ-DATASET-004 reports it at synth), at /A',
    );
    expect(() => r.toCloudFormation()).toThrow(
      'U: the CloudFormation template still carries ${cfq:dataset:Orders, which starts a dataset placeholder with no closing brace (rule CFQ-DATASET-004 reports it at synth), at /A',
    );
  });

  it('refuses an opening with no closing brace in a key, and does not read the key of a member set to undefined', () => {
    const openKey = '${cfq:dataset:x';
    const leftOutKey = '${cfq:dataset:Orders}';
    class InKey extends Probe {
      protected requestBody(): { [key: string]: unknown } {
        return { Name: 'probe', [openKey]: 1 };
      }
      protected cfnProperties(): { [key: string]: unknown } {
        return this.requestBody();
      }
    }
    class LeftOut extends Probe {
      protected requestBody(): { [key: string]: unknown } {
        return { Name: 'probe', [leftOutKey]: undefined };
      }
      protected cfnProperties(): { [key: string]: unknown } {
        return this.requestBody();
      }
    }
    const app = new QuickSightApp();
    const inKey = new InKey(app, 'K', { resourceId: 'K' });
    expect(() => inKey.toCliInput(CliOperation.CREATE)).toThrow(
      'K: the create request still carries ${cfq:dataset:x, which starts a dataset placeholder with no closing brace, in the key at /${cfq:dataset:x',
    );
    const leftOut = new LeftOut(app, 'L', { resourceId: 'L' });
    expect(() => leftOut.toCliInput(CliOperation.CREATE)).not.toThrow();
    expect(() => leftOut.toCloudFormation()).not.toThrow();
  });

  it('quotes a placeholder of more than 200 characters cut, in the message of the refusal', () => {
    const long = '${cfq:dataset:' + 'x'.repeat(300) + '}';
    class Long extends Probe {
      protected requestBody(): { [key: string]: unknown } {
        return { Name: 'probe', Source: long };
      }
      protected cfnProperties(): { [key: string]: unknown } {
        return this.requestBody();
      }
    }
    const r = new Long(new QuickSightApp(), 'U', { resourceId: 'U' });
    let message = '';
    try {
      r.toCliInput(CliOperation.CREATE);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain(
      'U: the create request still carries the dataset placeholder ${cfq:dataset:xxx',
    );
    expect(message).not.toContain('x'.repeat(201));
    expect(message.length).toBeLessThan(700);
  });

  it('names the path of an unbound placeholder, and names the rule only when the placeholder is in a value', () => {
    const placeholderKey = '${cfq:dataset:Orders}';
    class InValue extends Probe {
      protected requestBody(): { [key: string]: unknown } {
        return { Name: 'probe', Source: '${cfq:dataset:Orders}' };
      }
      protected cfnProperties(): { [key: string]: unknown } {
        return this.requestBody();
      }
    }
    class InKey extends Probe {
      protected requestBody(): { [key: string]: unknown } {
        return { Name: 'probe', [placeholderKey]: 1 };
      }
      protected cfnProperties(): { [key: string]: unknown } {
        return this.requestBody();
      }
    }
    const app = new QuickSightApp();
    const inValue = new InValue(app, 'V', { resourceId: 'V' });
    expect(() => inValue.toCliInput(CliOperation.CREATE)).toThrow(
      'V: the create request still carries the dataset placeholder ${cfq:dataset:Orders}; "Orders" is not an identifier this resource binds to a DataSet in the app and no real ARN was given (rule CFQ-DATASET-004 reports it at synth), at /Source',
    );
    const inKey = new InKey(app, 'K', { resourceId: 'K' });
    let message = '';
    try {
      inKey.toCliInput(CliOperation.CREATE);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain(
      'K: the create request still carries the dataset placeholder ${cfq:dataset:Orders}; "Orders" is not an identifier this resource binds to a DataSet in the app and no real ARN was given, in the key at /${cfq:dataset:Orders}',
    );
    expect(message).not.toContain('CFQ-DATASET-004');
  });

  it('shows a key at or below a Credentials member as <redacted> in the path it names', () => {
    const openKey = '${cfq:dataset:x';
    const unboundKey = '${cfq:dataset:Secret}';
    class OpenKey extends Probe {
      protected requestBody(): { [key: string]: unknown } {
        return { Name: 'probe', Credentials: { [openKey]: 'p' } };
      }
      protected cfnProperties(): { [key: string]: unknown } {
        return this.requestBody();
      }
    }
    class UnboundKey extends Probe {
      protected requestBody(): { [key: string]: unknown } {
        return { Name: 'probe', Credentials: { [unboundKey]: 'p' } };
      }
      protected cfnProperties(): { [key: string]: unknown } {
        return this.requestBody();
      }
    }
    const app = new QuickSightApp();
    const open = new OpenKey(app, 'O', { resourceId: 'O' });
    const unbound = new UnboundKey(app, 'B', { resourceId: 'B' });
    expect(() => open.toCliInput(CliOperation.CREATE)).toThrow(
      'O: the create request still carries <redacted>, which starts a dataset placeholder with no closing brace, in the key at /Credentials/<redacted>',
    );
    expect(() => unbound.toCliInput(CliOperation.CREATE)).toThrow(
      'B: the create request still carries the dataset placeholder <redacted>; <redacted> is not an identifier this resource binds to a DataSet in the app and no real ARN was given, in the key at /Credentials/<redacted>',
    );
  });

  it('checks a resource id of 50,000 token openings in under 2000 ms, by its literal text', () => {
    const id = '${Token['.repeat(50_000);
    let message = '';
    let fastest = Infinity;
    for (let run = 0; run < 5; run++) {
      const started = Date.now();
      try {
        new Probe(new QuickSightApp(), `P${run}`, { resourceId: id });
      } catch (e) {
        message = (e as Error).message;
      }
      fastest = Math.min(fastest, Date.now() - started);
    }
    expect(message).toBe(
      'P4: resourceId must be 1 to 512 characters of letters, digits, underscores and dashes',
    );
    expect(fastest).toBeLessThan(2000);
  });
  it('lets a placeholder through when the resource binds its identifier to a DataSet in the app (an env-agnostic app leaves it for the next resolver)', () => {
    // The identifier is the declaration's, not a resourceId, so the base class asks the subclass which identifiers it binds
    // (the definition resources answer from their dataSet declarations).
    class Bound extends Probe {
      protected requestBody(): { [key: string]: unknown } {
        return { Name: 'probe', Source: '${cfq:dataset:Orders}' };
      }
      protected cfnProperties(): { [key: string]: unknown } {
        return this.requestBody();
      }
      protected boundDatasetIdentifiers(): string[] {
        return ['Orders'];
      }
    }
    const app = new QuickSightApp();
    const r = new Bound(app, 'U', { resourceId: 'U' });
    expect(r.toCliInput(CliOperation.CREATE).Source).toBe('${cfq:dataset:Orders}');
    expect(r.toCloudFormation().properties.Source).toBe('${cfq:dataset:Orders}');
  });
  it('assertSameApp(), called last by a subclass constructor, refuses a reference into another QuickSightApp with the one full text, a same-app reference passes, and every dependencies() read judges the edges again', () => {
    // The protected member judges referencedResources(), the protected jsii-visible hook, which the last-statement call
    // reaches with the subclass's own fields set; the text names this resource's path and the foreign one's.
    class Linked extends Probe {
      constructor(
        scope: Construct,
        id: string,
        props: QuickSightResourceProps,
        private readonly target: QuickSightResource,
      ) {
        super(scope, id, props);
        this.assertSameApp();
      }
      protected referencedResources(): QuickSightResource[] {
        return [this.target];
      }
    }
    const app = new QuickSightApp();
    const other = new QuickSightApp();
    const foreign = new Probe(other, 'Target', { resourceId: 'Target' });
    expect(() => new Linked(app, 'L', { resourceId: 'L' }, foreign)).toThrow(
      'L: depends on Target, which belongs to a different QuickSightApp',
    );
    const own = new Probe(app, 'Own', { resourceId: 'Own' });
    const linked = new Linked(app, 'M', { resourceId: 'M' }, own);
    expect(linked.dependencies()).toEqual([own]);
    // No memo: an edge that turns foreign after construction is refused at the next dependencies() read.
    (linked as unknown as { target: QuickSightResource }).target = foreign;
    expect(() => linked.dependencies()).toThrow(
      'M: depends on Target, which belongs to a different QuickSightApp',
    );
    expect(() => linked.dependencies()).toThrow(
      'M: depends on Target, which belongs to a different QuickSightApp',
    );
  });
  it("judges a referenced resource by its construct tree root, so one under a bare root takes the foreign-app text and never the app getter's", () => {
    class Linked extends Probe {
      constructor(
        scope: Construct,
        id: string,
        props: QuickSightResourceProps,
        private readonly target: QuickSightResource,
      ) {
        super(scope, id, props);
        this.assertSameApp();
      }
      protected referencedResources(): QuickSightResource[] {
        return [this.target];
      }
    }
    const bare = new (class extends Construct {
      constructor() {
        super(undefined as unknown as Construct, 'bareRoot');
      }
    })();
    const underBare = new Probe(bare, 'Loose', { resourceId: 'Loose' });
    expect(() => new Linked(new QuickSightApp(), 'L', { resourceId: 'L' }, underBare)).toThrow(
      'L: depends on bareRoot/Loose, which belongs to a different QuickSightApp',
    );
  });
  it('dependencies() lists a resource referenced twice once', () => {
    class Twice extends Probe {
      constructor(
        scope: Construct,
        id: string,
        props: QuickSightResourceProps,
        private readonly target: QuickSightResource,
      ) {
        super(scope, id, props);
        this.assertSameApp();
      }
      protected referencedResources(): QuickSightResource[] {
        return [this.target, this.target];
      }
    }
    const app = new QuickSightApp();
    const own = new Probe(app, 'Own', { resourceId: 'Own' });
    expect(new Twice(app, 'T', { resourceId: 'T' }, own).dependencies()).toEqual([own]);
  });
  it('assertSameApp() refuses an entry of referencedResources() that is not a QuickSightResource with the pinned text, before any root is compared', () => {
    class Odd extends Probe {
      constructor(
        scope: Construct,
        id: string,
        props: QuickSightResourceProps,
        private readonly edges: unknown[],
      ) {
        super(scope, id, props);
        this.assertSameApp();
      }
      // A user override that forgot the `super` spread still runs: the base's list is [].
      protected referencedResources(): QuickSightResource[] {
        return this.edges as QuickSightResource[];
      }
    }
    const app = new QuickSightApp();
    const foreign = new Probe(new QuickSightApp(), 'Target', { resourceId: 'Target' });
    // The type check runs over the whole list before any root is compared: a foreign resource AHEAD of the bad entry does not
    // change the text, and a bare Construct, a string and a number are each refused the same way.
    expect(() => new Odd(app, 'S', { resourceId: 'S' }, [foreign, 'Target'])).toThrow(
      'S: referencedResources() returned a value that is not a QuickSightResource',
    );
    expect(() => new Odd(app, 'C', { resourceId: 'C' }, [new Construct(app, 'Plain')])).toThrow(
      'C: referencedResources() returned a value that is not a QuickSightResource',
    );
    expect(() => new Odd(app, 'N', { resourceId: 'N' }, [42])).toThrow(
      'N: referencedResources() returned a value that is not a QuickSightResource',
    );
    // A plain Error like the foreign-app text, never a CfqError.
    let caught: unknown;
    try {
      new Odd(app, 'P', { resourceId: 'P' }, ['x']);
    } catch (e) {
      caught = e;
    }
    expect((caught as Error).constructor).toBe(Error);
  });
  it("assertSameApp() skips a null or undefined entry of referencedResources(), a user subclass field initializer the package constructor's call runs before, and the next dependencies() read sees it set", () => {
    // A concrete class of the package shape: its constructor's last statement is the call.
    class Concrete extends Probe {
      constructor(scope: Construct, id: string, props: QuickSightResourceProps) {
        super(scope, id, props);
        this.assertSameApp();
      }
    }
    const app = new QuickSightApp();
    const own = new Probe(app, 'Own', { resourceId: 'Own' });
    // A user subclass whose edge is a FIELD INITIALIZER: TypeScript runs it after Concrete's constructor returns, so the call at
    // the end of that constructor reads the override with `extra` still undefined. The base skips the entry instead of failing
    // with a TypeError or the foreign-app text; the subclass accumulates its edge with the super spread.
    class User extends Concrete {
      private readonly extra: QuickSightResource = own;
      protected referencedResources(): QuickSightResource[] {
        return [...super.referencedResources(), this.extra];
      }
    }
    const u = new User(app, 'U', { resourceId: 'U' });
    // Once the field is set, the record carries the edge; nothing was memoized from the constructor's read.
    expect(u.dependencies()).toEqual([own]);
    // An explicit null or undefined among real entries is left out of the record and refuses nothing.
    class Sparse extends Concrete {
      protected referencedResources(): QuickSightResource[] {
        return [
          ...super.referencedResources(),
          ...([undefined, own, null] as unknown as QuickSightResource[]),
        ];
      }
    }
    expect(new Sparse(app, 'Sp', { resourceId: 'Sp' }).dependencies()).toEqual([own]);
  });
  it("isQuickSightResource is the BRAND test: true for a resource of a second loaded copy of the package, which the class of this copy does not recognize by prototype, and false for a plain object, null and a bare Construct; assertSameApp() uses it, so the other copy's real resource is judged by its app and never refused as a non-resource", () => {
    const { Second, SecondApp, OtherProbe } = loadSecondCopy();
    expect(Second.QuickSightResource).not.toBe(QuickSightResource);
    const foreignCopy = new OtherProbe(new SecondApp.QuickSightApp(), 'Copy', {
      resourceId: 'Copy',
    });
    // The control: a prototype test against this copy's class does not see the other copy's resource, the brand test does.
    expect(foreignCopy).not.toBeInstanceOf(QuickSightResource);
    expect(QuickSightResource.isQuickSightResource(foreignCopy)).toBe(true);
    const app = new QuickSightApp();
    expect(
      QuickSightResource.isQuickSightResource(new Probe(app, 'Mine', { resourceId: 'Mine' })),
    ).toBe(true);
    for (const notAResource of [
      {},
      { resourceId: 'x' },
      null,
      undefined,
      'x',
      42,
      new Construct(app, 'Plain'),
    ]) {
      expect(QuickSightResource.isQuickSightResource(notAResource)).toBe(false);
    }
    // assertSameApp() reads the static: the other copy's resource is a resource, so it is judged by its app (a different root,
    // the foreign-app text) and not refused with the non-resource text.
    class Edge extends Probe {
      constructor(
        scope: Construct,
        id: string,
        props: QuickSightResourceProps,
        private readonly target: unknown,
      ) {
        super(scope, id, props);
        this.assertSameApp();
      }
      protected referencedResources(): QuickSightResource[] {
        return [this.target as QuickSightResource];
      }
    }
    expect(() => new Edge(app, 'E', { resourceId: 'E' }, foreignCopy)).toThrow(
      'E: depends on Copy, which belongs to a different QuickSightApp',
    );
  });
  it("a resource of a second loaded copy under this copy's app reads the app and is listed by resources(): the app marker is shared by Symbol.for, and resources() tests the brand and never instanceof", () => {
    const { OtherProbe } = loadSecondCopy();
    const app = new QuickSightApp({ awsAccountId: '123456789012', region: 'us-east-1' });
    const mixed = new OtherProbe(app, 'Mixed', { resourceId: 'Mixed' });
    expect(mixed.app).toBe(app);
    expect(app.resources()).toContain(mixed);
    expect(mixed.arn).toBe('arn:aws:quicksight:us-east-1:123456789012:theme/Mixed');
  });
  it("a resource of this copy under a second loaded copy's app reads its arn without throwing", () => {
    const { SecondApp } = loadSecondCopy();
    const otherApp = new SecondApp.QuickSightApp({
      awsAccountId: '123456789012',
      region: 'us-east-1',
    });
    const mine = new Probe(otherApp, 'Mine', { resourceId: 'Mine' });
    expect(mine.arn).toBe('arn:aws:quicksight:us-east-1:123456789012:theme/Mine');
    expect(otherApp.resources()).toContain(mine);
  });
  it('takes the app from a root that carries the marker itself, and refuses a root that only inherits it from its prototype', () => {
    class Inheriting extends Construct {
      constructor() {
        super(undefined as unknown as Construct, 'inheriting');
      }
    }
    Object.defineProperty(Inheriting.prototype, APP_MARKER, { value: true });
    expect(() => new Probe(new Inheriting(), 'X', { resourceId: 'X' }).app).toThrow(
      'Probe at inheriting/X: the construct tree root must be a QuickSightApp',
    );
    const app = new QuickSightApp();
    expect(new Probe(app, 'Own', { resourceId: 'Own' }).app).toBe(app);
  });
  describe('a refused construction leaves no node behind', () => {
    class Linked extends Probe {
      constructor(
        scope: Construct,
        id: string,
        props: QuickSightResourceProps,
        private readonly target: QuickSightResource,
      ) {
        super(scope, id, props);
        this._assertSameAppOrRefuse();
      }
      protected referencedResources(): QuickSightResource[] {
        return [this.target];
      }
    }
    it('removes the node when the constructor check (_assertSameAppOrRefuse) refuses, so app.resources() is empty and the id can be used again', () => {
      const app = new QuickSightApp();
      const foreign = new Probe(new QuickSightApp(), 'Target', { resourceId: 'Target' });
      expect(() => new Linked(app, 'L', { resourceId: 'L' }, foreign)).toThrow(
        'L: depends on Target, which belongs to a different QuickSightApp',
      );
      expect(app.resources()).toEqual([]);
      expect(app.node.tryFindChild('L')).toBeUndefined();
      const own = new Probe(app, 'Own', { resourceId: 'Own' });
      const again = new Linked(app, 'L', { resourceId: 'L' }, own);
      expect(app.resources()).toEqual([own, again]);
    });
    it('removes the node when the base refuses an empty resourceId or a duplicate principal', () => {
      const app = new QuickSightApp();
      expect(() => new Probe(app, 'Empty', { resourceId: '' })).toThrow(
        'Empty: resourceId must not be empty',
      );
      expect(() => new Probe(app, 'Dup', { resourceId: 'Dup', permissions: [perm, perm] })).toThrow(
        'appears twice',
      );
      expect(app.node.children).toEqual([]);
    });
    it('lets a concrete class refuse its own input the same way and rethrows the error it was given', () => {
      class Strict extends Probe {
        constructor(scope: Construct, id: string, props: QuickSightResourceProps) {
          super(scope, id, props);
          if (props.resourceId === 'bad') {
            this._refuse(new RangeError(`${this.node.path}: bad is not a resource id`));
          }
          this._assertSameAppOrRefuse();
        }
      }
      const app = new QuickSightApp();
      let caught: unknown;
      try {
        new Strict(app, 'S', { resourceId: 'bad' });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(RangeError);
      expect((caught as Error).message).toBe('S: bad is not a resource id');
      expect(app.resources()).toEqual([]);
      expect(new Strict(app, 'S', { resourceId: 'good' }).resourceId).toBe('good');
    });
    it('assertSameApp() is a pure check: called from an ordinary method after an edge turned foreign it throws and the live resource stays in the tree', () => {
      class Checked extends Probe {
        public target: QuickSightResource | undefined;
        constructor(
          scope: Construct,
          id: string,
          props: QuickSightResourceProps,
          target: QuickSightResource,
        ) {
          super(scope, id, props);
          this.target = target;
        }
        public check(): void {
          this.assertSameApp();
        }
        protected referencedResources(): QuickSightResource[] {
          return this.target === undefined ? [] : [this.target];
        }
      }
      const app = new QuickSightApp();
      const own = new Probe(app, 'Own', { resourceId: 'Own' });
      const foreign = new Probe(new QuickSightApp(), 'Target', { resourceId: 'Target' });
      const checked = new Checked(app, 'C', { resourceId: 'C' }, own);
      checked.target = foreign;
      expect(() => checked.check()).toThrow(
        'C: depends on Target, which belongs to a different QuickSightApp',
      );
      // The node is still the tree's: it is listed, found by id, and still reaches the app.
      expect(app.resources()).toEqual([own, checked]);
      expect(app.node.tryFindChild('C')).toBe(checked);
      expect(checked.app).toBe(app);
    });
    it('does not remove the node of a resource whose dependencies() read refuses later: the read is a check, not a construction', () => {
      const app = new QuickSightApp();
      const own = new Probe(app, 'Own', { resourceId: 'Own' });
      const foreign = new Probe(new QuickSightApp(), 'Target', { resourceId: 'Target' });
      const linked = new Linked(app, 'M', { resourceId: 'M' }, own);
      (linked as unknown as { target: QuickSightResource }).target = foreign;
      expect(() => linked.dependencies()).toThrow('M: depends on Target');
      expect(app.resources()).toEqual([own, linked]);
    });
  });
  describe('the request or template a resource renders holds only values that render', () => {
    class Cyclic extends Probe {
      protected requestBody(): { [key: string]: unknown } {
        const body: { [key: string]: unknown } = { Name: 'cyclic' };
        body.Self = body;
        return body;
      }
      protected cfnProperties(): { [key: string]: unknown } {
        return this.requestBody();
      }
    }
    class Holding extends Probe {
      constructor(
        scope: Construct,
        id: string,
        props: QuickSightResourceProps,
        private readonly held: unknown,
      ) {
        super(scope, id, props);
      }
      protected requestBody(): { [key: string]: unknown } {
        return { Name: 'holding', Held: this.held };
      }
      protected cfnProperties(): { [key: string]: unknown } {
        return this.requestBody();
      }
    }
    it('refuses a cyclic body with the path it closes at, instead of a TypeError from JSON.stringify', () => {
      const r = new Cyclic(new QuickSightApp(), 'C', { resourceId: 'C' });
      expect(() => r.toCliInput(CliOperation.CREATE)).toThrow(
        'C: the create request: $.Self.Self refers back to $.Self; only plain objects, arrays and scalars render',
      );
      expect(() => r.toCliInput(CliOperation.UPDATE)).toThrow(
        'C: the update request: $.Self.Self refers back to $.Self',
      );
      expect(() => r.toCloudFormation()).toThrow(
        'C: the CloudFormation template: $.Self.Self refers back to $.Self',
      );
    });
    it.each([
      ['a function', () => () => 1, 'a function'],
      ['a symbol', () => Symbol('s'), 'a symbol'],
      ['a bigint', () => BigInt(1), 'a bigint'],
      ['NaN', () => Number.NaN, 'a non-finite number'],
      ['Infinity', () => Number.POSITIVE_INFINITY, 'a non-finite number'],
      // The body rule is the full plain-object rule: JSON.stringify would write a Date as text, a class instance as its fields.
      ['a Date', () => new Date(0), 'an instance of Date'],
      [
        'a class instance',
        () =>
          new (class Widget {
            public readonly size = 1;
          })(),
        'an instance of Widget',
      ],
    ])(
      'refuses %s with its path, where JSON.stringify would drop it, null it, write it as text or throw without one',
      (_label, make, kind) => {
        const r = new Holding(new QuickSightApp(), 'H', { resourceId: 'H' }, make());
        expect(() => r.toCliInput(CliOperation.CREATE)).toThrow(
          `H: the create request: $.Held is ${kind}`,
        );
      },
    );
    it('refuses an undefined array entry with its index, where JSON.stringify would write null', () => {
      const r = new Holding(new QuickSightApp(), 'A', { resourceId: 'A' }, ['arn', undefined]);
      expect(() => r.toCliInput(CliOperation.CREATE)).toThrow(
        'A: the create request: $.Held[1] is an undefined array entry',
      );
      expect(() => r.toCloudFormation()).toThrow(
        'A: the CloudFormation template: $.Held[1] is an undefined array entry',
      );
    });
    it('refuses a hole in a sparse array like an undefined entry, because forEach skips it and JSON.stringify writes null', () => {
      const held: unknown[] = new Array<unknown>(2);
      held[0] = 'arn';
      const r = new Holding(new QuickSightApp(), 'S', { resourceId: 'S' }, held);
      expect(() => r.toCliInput(CliOperation.CREATE)).toThrow(
        'S: the create request: $.Held[1] is an undefined array entry; it would be written as null; remove the entry',
      );
    });
    it('still renders a plain body, and a placeholder is still found in it (pins kept behavior)', () => {
      const r = new Holding(new QuickSightApp(), 'P', { resourceId: 'P' }, { Nested: [1, 'two'] });
      expect(r.toCliInput(CliOperation.CREATE).Held).toEqual({ Nested: [1, 'two'] });
      const unbound = new Holding(
        new QuickSightApp(),
        'U',
        { resourceId: 'U' },
        '${cfq:dataset:X}',
      );
      expect(() => unbound.toCliInput(CliOperation.CREATE)).toThrow('dataset placeholder');
    });
  });
});

/** A probe of a chosen resource type that also runs the base's optional-string check on a `name` prop. */
class Typed extends QuickSightResource {
  constructor(
    scope: Construct,
    id: string,
    type: ResourceType,
    props: QuickSightResourceProps & { name?: string },
    max = 2048,
  ) {
    super(scope, id, type, props);
    this._refuseOptionalString('name', props.name, max);
  }
  public toDefinition(): { [key: string]: unknown } {
    return {};
  }
  protected arnKind(): string {
    return 'theme';
  }
  protected idFieldName(): string {
    return 'ThemeId';
  }
  protected requestBody(): { [key: string]: unknown } {
    return {};
  }
  protected cfnProperties(): { [key: string]: unknown } {
    return {};
  }
}

describe('lengths and ids', () => {
  const emoji = '\u{1F600}';
  it('counts a name in code points, as the service does', () => {
    const a = new QuickSightApp();
    // 2,048 emoji are 4,096 UTF-16 units and 2,048 characters: accepted; 2,049 are refused.
    expect(
      () =>
        new Typed(a, 'Max', ResourceType.THEME, { resourceId: 'Max', name: emoji.repeat(2048) }),
    ).not.toThrow();
    expect(
      () =>
        new Typed(a, 'Over', ResourceType.THEME, { resourceId: 'Over', name: emoji.repeat(2049) }),
    ).toThrow('Over: name must be 1 to 2048 characters');
    // 512 emoji plus one ASCII letter are 1,025 units and 513 characters: accepted at a 1,024 limit.
    expect(
      () =>
        new Typed(
          a,
          'Units',
          ResourceType.THEME,
          { resourceId: 'Units', name: `${emoji.repeat(512)}a` },
          1024,
        ),
    ).not.toThrow();
  });
  it('checks the resource id against the pattern of its own type', () => {
    const a = new QuickSightApp();
    // The Create pages give a data source and a data set id no pattern: a dot is accepted there.
    expect(
      () => new Typed(a, 'Src', ResourceType.DATA_SOURCE, { resourceId: 'a.b' }),
    ).not.toThrow();
    // A dashboard, an analysis and a theme id are 1 to 512 characters of [\w-].
    for (const type of [ResourceType.DASHBOARD, ResourceType.ANALYSIS, ResourceType.THEME]) {
      expect(() => new Typed(a, `T${type}`, type, { resourceId: 'a.b' })).toThrow(
        `T${type}: resourceId must be 1 to 512 characters of letters, digits, underscores and dashes`,
      );
      expect(() => new Typed(a, `L${type}`, type, { resourceId: 'i'.repeat(513) })).toThrow(
        'resourceId must be 1 to 512 characters',
      );
      expect(
        () => new Typed(a, `K${type}`, type, { resourceId: `${'i'.repeat(511)}-` }),
      ).not.toThrow();
    }
    // An unresolved CDK token or dynamic reference is not judged; the literal text around it is.
    for (const id of [
      '${Token[Stage.7]}',
      '${Token[Stage.7]}-sales',
      'sales-{{resolve:ssm:/stage}}',
    ]) {
      expect(
        () => new Typed(a, `Tok${id.length}`, ResourceType.DASHBOARD, { resourceId: id }),
      ).not.toThrow();
    }
    expect(
      () =>
        new Typed(a, 'TokBad', ResourceType.DASHBOARD, { resourceId: '${Token[Stage.7]}.sales' }),
    ).toThrow('TokBad: resourceId must be 1 to 512 characters');
    // A refusal leaves no node behind.
    expect(a.node.tryFindChild('TDashboard')).toBeUndefined();
  });
});
