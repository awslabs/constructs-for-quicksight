// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ResourceType } from '@cfq/core';
import { readPlan } from '../../src/apply/readPlan';
import { RESOURCE_OPS, unplannableText } from '../../src/aws/resourceOps';
import { CliExitError, PlanDigestMismatchError } from '../../src/errors';
import { planDigest, stableJson } from '../../src/plan/writePlan';

const ACCOUNT = '123456789012';

/** Writes a plan with its digest recomputed over its content, as `cfq plan` does. */
function writeHashed(file: string, body: Record<string, unknown>): void {
  const rest = { ...body };
  delete rest.digest;
  fs.writeFileSync(file, stableJson({ ...rest, digest: planDigest(rest as never) }));
}

function planBody(): Record<string, unknown> {
  return {
    version: 1,
    account: ACCOUNT,
    region: 'us-east-1',
    assembly: 'cfq.out',
    steps: [
      {
        constructPath: 'app/Sales',
        operation: 'update-dashboard',
        input: { AwsAccountId: ACCOUNT, DashboardId: 'sales-dash', Name: 'Sales', Definition: {} },
        waitFor: 'UPDATE_SUCCESSFUL',
      },
      {
        // The publish step has no body, so no AwsAccountId to compare.
        constructPath: 'app/Sales',
        operation: 'update-dashboard-published-version',
        input: null,
        waitFor: null,
      },
      {
        constructPath: 'app/Sales',
        operation: 'update-dashboard-permissions',
        input: { AwsAccountId: ACCOUNT, DashboardId: 'sales-dash', GrantPermissions: [] },
        waitFor: null,
      },
    ],
  };
}

describe('readPlan', () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-readplan-'));
    file = path.join(dir, 'x.plan.json');
  });
  afterEach(() => {
    jest.restoreAllMocks();
    fs.chmodSync(dir, 0o700);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Runs the call and returns what it threw, failing the row when it returned. */
  function thrown(fn: () => unknown): unknown {
    try {
      fn();
    } catch (e) {
      return e;
    }
    throw new Error('expected readPlan to throw');
  }

  function expectRefusal(fn: () => unknown, message: string): void {
    const e = thrown(fn);
    expect(e).toBeInstanceOf(CliExitError);
    expect((e as Error).message).toBe(message);
  }

  it('reads a well-formed plan, the publish step without an AwsAccountId included', () => {
    writeHashed(file, planBody());
    const plan = readPlan(file);
    expect(plan.steps).toHaveLength(3);
  });

  it("reads a TopicV2 plan whose grant step carries the AWS CLI's name, update-topic-permissions-v2", () => {
    const body = planBody();
    const topic = { AwsAccountId: ACCOUNT, TopicId: 'ask' };
    body.steps = [
      {
        constructPath: 'app/Ask',
        operation: 'create-topic-v2',
        input: { ...topic, Topic: { Name: 'Ask' } },
        waitFor: null,
      },
      {
        constructPath: 'app/Ask',
        operation: 'update-topic-permissions-v2',
        input: { ...topic, GrantPermissions: [] },
        waitFor: null,
      },
    ];
    writeHashed(file, body);
    expect(readPlan(file).steps.map((s) => s.operation)).toEqual([
      'create-topic-v2',
      'update-topic-permissions-v2',
    ]);
  });

  it('reads the steps of a Space, the resources step included, and refuses a resources step of a type that has none', () => {
    const step = (operation: string) => ({
      constructPath: 'app/Hub',
      operation,
      input: { AwsAccountId: ACCOUNT, SpaceId: 'hub' },
      waitFor: null,
    });
    writeHashed(file, {
      ...planBody(),
      steps: [
        step('create-space'),
        step('update-space-resources'),
        step('update-space-permissions'),
      ],
    });
    expect(readPlan(file).steps.map((s) => s.operation)).toEqual([
      'create-space',
      'update-space-resources',
      'update-space-permissions',
    ]);
    writeHashed(file, { ...planBody(), steps: [step('update-topic-resources')] });
    expectRefusal(() => readPlan(file), 'step 1: unknown operation "update-topic-resources"');
  });

  describe('a step for a type that is not plannable', () => {
    // `cfq plan` writes no flow step: the service assigns a flow its FlowId, so a plan could not tell a flow that exists from one that
    // does not. A plan file that holds one was edited by hand, and is refused when it is read, with the steps before it unrun, and
    // a body that carries a FlowId does not get it through.
    const flowBody = { AwsAccountId: ACCOUNT, Name: 'Onboarding', FlowDefinition: { nodes: [] } };
    const withFlowId = { ...flowBody, FlowId: 'a-flow-id' };

    /** The well-formed plan with one more step after its three, written with its digest as `cfq plan` writes a plan. */
    function planWith(step: Record<string, unknown>): void {
      const body = planBody();
      (body.steps as unknown[]).push(step);
      writeHashed(file, body);
    }

    it.each([
      ['create-flow', 'a body without a FlowId', flowBody],
      ['create-flow', 'a body with a FlowId', withFlowId],
      ['update-flow', 'a body with a FlowId', withFlowId],
      [
        'update-flow-permissions',
        'a permissions body',
        { AwsAccountId: ACCOUNT, FlowId: 'a-flow-id', GrantPermissions: [] },
      ],
      // Refused as a flow step, not for the shape of its body: the type is read first.
      ['create-flow', 'no body at all', null],
    ])('refuses a %s step with %s after valid steps', (operation, _body, input) => {
      planWith({ constructPath: 'app/Onboarding', operation, input, waitFor: null });
      expectRefusal(
        () => readPlan(file),
        `step 4 ${operation}: ${unplannableText(ResourceType.FLOW)}`,
      );
    });

    it('refuses every operation of every type whose row says it is not plannable, and no operation of the others', () => {
      const unplannable = Object.values(RESOURCE_OPS).filter((ops) => !ops.plannable);
      expect(unplannable.map((ops) => ops.opSuffix)).toEqual(['flow']);
      let tried = 0;
      for (const ops of Object.values(RESOURCE_OPS)) {
        const operations = [
          ops.create,
          ops.update,
          ...(ops.permissions ? [ops.permissions] : []),
          ...(ops.resources ? [ops.resources] : []),
        ];
        for (const operation of operations) {
          planWith({
            constructPath: 'app/X',
            operation,
            input: { AwsAccountId: ACCOUNT },
            waitFor: null,
          });
          let refusal = '';
          try {
            readPlan(file);
          } catch (e) {
            refusal = (e as Error).message;
          }
          // A plannable type's step reads (its body names the plan's account); an unplannable type's is refused by its type.
          expect(refusal).toBe(
            ops.plannable ? '' : `step 4 ${operation}: ${unplannableText(ResourceType.FLOW)}`,
          );
          tried += 1;
        }
      }
      expect(tried).toBeGreaterThan(20); // a walk that tried nothing would pass
    });
  });

  describe('expectedSha256 is checked against the bytes this call read', () => {
    const shaOf = (file: string): string =>
      crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

    it('accepts the sha256 of the file and reads the plan', () => {
      writeHashed(file, planBody());
      expect(readPlan(file, shaOf(file)).steps).toHaveLength(3);
      expect(readPlan(file, shaOf(file).toUpperCase()).steps).toHaveLength(3);
    });

    it('refuses any other sha256 with the fixed text and no hash, before the digest is looked at', () => {
      writeHashed(file, planBody());
      const other = 'a'.repeat(64);
      const e = thrown(() => readPlan(file, other));
      expect(e).toBeInstanceOf(CliExitError);
      expect((e as Error).message).toBe('plan file differs from the one named by the call');
      // An edited plan with the right sha256 for its edited bytes still reads as an edit: the sha256 check is not the digest check.
      const plan = JSON.parse(fs.readFileSync(file, 'utf8'));
      plan.region = 'eu-west-1';
      fs.writeFileSync(file, stableJson(plan));
      expect(thrown(() => readPlan(file, shaOf(file)))).toBeInstanceOf(PlanDigestMismatchError);
    });

    it('is not consulted when absent', () => {
      writeHashed(file, planBody());
      expect(readPlan(file, undefined).steps).toHaveLength(3);
    });
  });

  describe('a file that cannot be read is not an edited plan', () => {
    // A mode-000 file does not refuse root, so the row is skipped there rather than passing for the wrong reason.
    const runsAsRoot = typeof process.getuid === 'function' && process.getuid() === 0;
    (runsAsRoot ? it.skip : it)(
      'EACCES reads "cannot be read (EACCES)", not a digest mismatch (skipped when the tests run as root)',
      () => {
        writeHashed(file, planBody());
        fs.chmodSync(file, 0o000);
        expectRefusal(() => readPlan(file), 'x.plan.json: cannot be read (EACCES)');
      },
    );

    it('EISDIR: a directory named x.plan.json', () => {
      fs.mkdirSync(file);
      expectRefusal(() => readPlan(file), 'x.plan.json: cannot be read (EISDIR)');
    });

    it('ENOENT between the existence check and the read', () => {
      writeHashed(file, planBody());
      // The reader's `fs` namespace delegates to the module object, so the spy goes there.
      const realFs = jest.requireActual<typeof import('node:fs')>('node:fs');
      const original = realFs.readFileSync;
      jest.spyOn(realFs, 'readFileSync').mockImplementation(((p: unknown, ...rest: unknown[]) => {
        if (p === file) throw Object.assign(new Error('gone'), { code: 'ENOENT' });
        return (original as (...a: unknown[]) => unknown)(p, ...rest);
      }) as never);
      expectRefusal(() => readPlan(file), 'x.plan.json: cannot be read (ENOENT)');
    });

    it('content that is not JSON, or not an object, is still the digest class, worded as not being a plan file', () => {
      for (const bytes of ['{ not json', '[1]', 'null', '']) {
        fs.writeFileSync(file, bytes);
        const e = thrown(() => readPlan(file));
        expect(e).toBeInstanceOf(PlanDigestMismatchError);
        expect((e as Error).message).toBe(
          'x.plan.json is not a plan file (not JSON / not an object)',
        );
      }
    });
  });

  describe('the digest is checked before any other member', () => {
    it('an edited version reads PlanDigestMismatchError, not the version refusal', () => {
      writeHashed(file, planBody());
      const edited = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
      edited.version = 2;
      fs.writeFileSync(file, stableJson(edited)); // the old digest stays
      expect(thrown(() => readPlan(file))).toBeInstanceOf(PlanDigestMismatchError);
    });

    it('an edited account (a non-string) and a removed steps member read the same way', () => {
      const edits: Array<(p: Record<string, unknown>) => void> = [
        (p) => {
          p.account = 7;
        },
        (p) => {
          delete p.steps;
        },
      ];
      for (const edit of edits) {
        writeHashed(file, planBody());
        const edited = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
        edit(edited);
        fs.writeFileSync(file, stableJson(edited));
        expect(thrown(() => readPlan(file))).toBeInstanceOf(PlanDigestMismatchError);
      }
    });

    it('a matching digest over an unsupported version is the version refusal', () => {
      const body = planBody();
      body.version = 2;
      writeHashed(file, body);
      expectRefusal(
        () => readPlan(file),
        'x.plan.json: plan version 2 is not supported (expected 1)',
      );
    });
  });

  describe('every step is a well-formed object (the digest is recomputable, so these are the guard)', () => {
    function withSteps(steps: unknown[]): void {
      const body = planBody();
      body.steps = steps;
      writeHashed(file, body);
    }

    it('refuses a null step, naming its index', () => {
      withSteps([null]);
      expectRefusal(() => readPlan(file), 'step 1: must be a JSON object');
    });

    it('refuses a string step and an array step', () => {
      const good = (planBody().steps as unknown[])[0];
      withSteps([good, 'create-data-source']);
      expectRefusal(() => readPlan(file), 'step 2: must be a JSON object');
      withSteps([good, ['x']]);
      expectRefusal(() => readPlan(file), 'step 2: must be a JSON object');
    });

    it('refuses a step with a missing, empty or non-string constructPath', () => {
      const good = (planBody().steps as Record<string, unknown>[])[0];
      for (const value of [undefined, '', 5, null]) {
        const step: Record<string, unknown> = { ...good };
        if (value === undefined) delete step.constructPath;
        else step.constructPath = value;
        withSteps([step]);
        expectRefusal(() => readPlan(file), 'step 1: constructPath must be a non-empty string');
      }
    });

    it('refuses a body whose AwsAccountId is not the plan account, naming the step, both accounts and the operation', () => {
      const good = (planBody().steps as Record<string, unknown>[])[0];
      withSteps([{ ...good, input: { ...(good.input as object), AwsAccountId: '111122223333' } }]);
      expectRefusal(
        () => readPlan(file),
        `step 1 update-dashboard: the request body names account "111122223333"; the plan account is ${ACCOUNT}`,
      );
    });

    it('refuses a body whose AwsAccountId is not even a string', () => {
      const good = (planBody().steps as Record<string, unknown>[])[0];
      withSteps([{ ...good, input: { ...(good.input as object), AwsAccountId: 123456789012 } }]);
      expectRefusal(
        () => readPlan(file),
        `step 1 update-dashboard: the request body names account 123456789012; the plan account is ${ACCOUNT}`,
      );
    });

    it('refuses a non-publish body with no AwsAccountId: every request in the operation table requires one', () => {
      const good = (planBody().steps as Record<string, unknown>[])[0];
      const input = { ...(good.input as Record<string, unknown>) };
      delete input.AwsAccountId;
      withSteps([{ ...good, input }]);
      expectRefusal(
        () => readPlan(file),
        `step 1 update-dashboard: the request body carries no AwsAccountId; the plan account is ${ACCOUNT}`,
      );
    });

    it('names the second step when only the second body is wrong', () => {
      const steps = planBody().steps as Record<string, unknown>[];
      withSteps([
        steps[0],
        steps[1],
        { ...steps[2], input: { ...(steps[2].input as object), AwsAccountId: '444455556666' } },
      ]);
      expectRefusal(
        () => readPlan(file),
        `step 3 update-dashboard-permissions: the request body names account "444455556666"; the plan account is ${ACCOUNT}`,
      );
    });
  });
});
