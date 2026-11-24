// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
// The real helper, for the byte-for-byte message comparison below. This file mocks nothing.
import { confinePath } from '@cfq/cli/paths';
import {
  PLAN_SUFFIX,
  PLAN_SUFFIX_REFUSAL,
  DEFAULT_PLAN_NAME,
  PlanPathError,
  resolvePlanPath,
  sha256Of,
  readPlanFile,
} from '../src/plan_file';

describe('plan_file', () => {
  // Every path is taken through fs.realpathSync.native once, because os.tmpdir() may itself be a symlink and the
  // native form is the one confinePath uses.
  let assemblyDir: string;
  let outside: string;
  beforeEach(() => {
    assemblyDir = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-mcp-assembly-')),
    );
    outside = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-mcp-outside-')));
  });
  afterEach(() => {
    for (const d of [assemblyDir, outside]) fs.rmSync(d, { recursive: true, force: true });
  });

  test('constants, including the fixed planPath refusal text byte for byte', () => {
    expect(PLAN_SUFFIX).toBe('.plan.json');
    expect(DEFAULT_PLAN_NAME).toBe('cfq.plan.json');
    expect(DEFAULT_PLAN_NAME.endsWith(PLAN_SUFFIX)).toBe(true);
    expect(PLAN_SUFFIX_REFUSAL).toBe(
      'planPath must end in .plan.json (the gitignore guidance covers *.plan.json)',
    );
  });

  test('default is <assemblyDir>/cfq.plan.json', () => {
    expect(resolvePlanPath(assemblyDir)).toBe(path.join(assemblyDir, 'cfq.plan.json'));
  });

  test('an explicit planPath inside the assembly with the suffix is accepted and returned resolved', () => {
    expect(resolvePlanPath(assemblyDir, path.join(assemblyDir, 'sales.plan.json'))).toBe(
      path.join(assemblyDir, 'sales.plan.json'),
    );
  });

  test('the suffix check runs first and a bare .plan.json refuses too, each with the fixed text whatever else is wrong with the path; a confinement refusal is the cli class with its message unchanged', () => {
    // A relative bad name, an absolute bad name, no suffix at all, a bare suffix, and a bad name outside the assembly:
    // every one draws the suffix text, because that check comes before the relative test and before the walk.
    for (const bad of [
      'plan.json',
      path.join(assemblyDir, 'plan.json'),
      path.join(assemblyDir, 'cfq.json'),
      path.join(assemblyDir, '.plan.json'),
      path.join(outside, 'plan.json'),
    ]) {
      let caught: unknown;
      try {
        resolvePlanPath(assemblyDir, bad);
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(PlanPathError);
      expect((caught as Error).message).toBe(PLAN_SUFFIX_REFUSAL);
    }
    // A confinement refusal: the error is the cli's class (nothing is renamed here), and its message is what
    // confinePath throws for the same candidate.
    const outsidePlan = path.join(outside, 'x.plan.json');
    let expected = '';
    try {
      confinePath(assemblyDir, outsidePlan, PLAN_SUFFIX);
    } catch (e) {
      expected = (e as Error).message;
    }
    expect(expected).toMatch(/does not resolve to a strict descendant of/);
    let caught: unknown;
    try {
      resolvePlanPath(assemblyDir, outsidePlan);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(PlanPathError);
    expect((caught as Error).name).toBe('PlanPathError');
    expect((caught as Error).message).toBe(expected);
  });

  test('a relative planPath is joined onto <assemblyDir> as assemblyDir + path.sep + planPath before the cli sees it, so the helper never meets a relative candidate', () => {
    expect(resolvePlanPath(assemblyDir, 'sales.plan.json')).toBe(
      path.join(assemblyDir, 'sales.plan.json'),
    );
    expect(resolvePlanPath(assemblyDir, ['nested', 'sales.plan.json'].join(path.sep))).toBe(
      path.join(assemblyDir, 'nested', 'sales.plan.json'),
    );
    expect(fs.existsSync(path.join(assemblyDir, 'nested'))).toBe(false); // joined, judged, nothing created
    // Joined by concatenation, never path.resolve(): the `..` reaches the walk and is judged outside the assembly.
    expect(() => resolvePlanPath(assemblyDir, ['..', 'x.plan.json'].join(path.sep))).toThrow(
      /does not resolve to a strict descendant of/,
    );
  });

  test('refuses a planPath outside the assembly, by string and by `..`', () => {
    expect(() => resolvePlanPath(assemblyDir, path.join(outside, 'x.plan.json'))).toThrow(
      PlanPathError,
    );
    expect(() =>
      resolvePlanPath(
        assemblyDir,
        path.join(assemblyDir, '..', path.basename(assemblyDir) + '-x.plan.json'),
      ),
    ).toThrow(PlanPathError);
  });

  test('refuses a planPath that escapes the assembly through a symlinked directory (realpath, not string)', () => {
    fs.symlinkSync(outside, path.join(assemblyDir, 'link'));
    const viaLink = path.join(assemblyDir, 'link', 'x.plan.json');
    expect(viaLink.startsWith(assemblyDir + path.sep)).toBe(true); // the string passes; the realpath must not
    expect(() => resolvePlanPath(assemblyDir, viaLink)).toThrow(PlanPathError);
    expect(fs.existsSync(path.join(outside, 'x.plan.json'))).toBe(false);
  });

  test('refuses a planPath whose file is a symlink to a file outside the assembly', () => {
    const target = path.join(outside, 'elsewhere.plan.json');
    fs.writeFileSync(target, JSON.stringify({ steps: [] }));
    fs.symlinkSync(target, path.join(assemblyDir, 'cfq.plan.json'));
    expect(() => resolvePlanPath(assemblyDir)).toThrow(PlanPathError);
  });

  test('refuses a planPath that is a dangling symlink, and a live link to a directory inside the assembly: a link directly under the assembly is walked with lstat, refused and never followed', () => {
    // Dangling: existsSync follows the link and reads false, so a walk built on it would take the link for a missing
    // file and pass, and the writer would then write through it outside the assembly.
    fs.symlinkSync(
      path.join(outside, 'nowhere.plan.json'),
      path.join(assemblyDir, 'cfq.plan.json'),
    );
    expect(() => resolvePlanPath(assemblyDir)).toThrow(PlanPathError);
    expect(() => resolvePlanPath(assemblyDir)).toThrow(
      /is a symlink below .* does not resolve to a strict descendant of/,
    );
    expect(fs.existsSync(path.join(outside, 'nowhere.plan.json'))).toBe(false); // nothing written through the link
    // Live and pointing inside the assembly: refused all the same, since a link is never followed below the root.
    fs.mkdirSync(path.join(assemblyDir, 'real'));
    fs.symlinkSync(path.join(assemblyDir, 'real'), path.join(assemblyDir, 'alias'));
    expect(() =>
      resolvePlanPath(assemblyDir, path.join(assemblyDir, 'alias', 'x.plan.json')),
    ).toThrow(PlanPathError);
    expect(fs.readdirSync(path.join(assemblyDir, 'real'))).toEqual([]);
  });

  test('refuses to overwrite an existing file that is not a plan (not JSON, or JSON with no "steps" key): a pre-check made here, before runPlan is ever called', () => {
    // The window between this read and the cli writer's rename is not closed: a non-plan file placed at the target after
    // the pre-check is replaced by the rename. This test stages no such race.
    const file = path.join(assemblyDir, 'cfq.plan.json');
    fs.writeFileSync(file, 'not json');
    expect(() => resolvePlanPath(assemblyDir)).toThrow(/not a plan/);
    fs.writeFileSync(file, JSON.stringify({ version: 1, resources: [] })); // a manifest copied to the wrong name
    expect(() => resolvePlanPath(assemblyDir)).toThrow(/not a plan/);
    expect(fs.readFileSync(file, 'utf8')).toBe(JSON.stringify({ version: 1, resources: [] })); // untouched
    // The pre-check stats first, so a directory at the path is named for what it is.
    const dirAtPath = path.join(assemblyDir, 'dir.plan.json');
    fs.mkdirSync(dirAtPath);
    expect(() => resolvePlanPath(assemblyDir, dirAtPath)).toThrow(/is a directory, not a plan/);
    expect(() => resolvePlanPath(assemblyDir, dirAtPath)).toThrow(PlanPathError);
    expect(fs.statSync(dirAtPath).isDirectory()).toBe(true); // untouched
  });

  test('an existing plan (a "steps" key) may be overwritten', () => {
    const file = path.join(assemblyDir, 'cfq.plan.json');
    fs.writeFileSync(file, JSON.stringify({ version: 1, steps: [] }));
    expect(resolvePlanPath(assemblyDir)).toBe(file);
  });

  test('accepts a planPath whose directory does not exist yet and creates nothing: the missing components are rejoined onto the deepest existing ancestor', () => {
    const fresh = path.join(assemblyDir, 'missing', 'x.plan.json');
    expect(resolvePlanPath(assemblyDir, fresh)).toBe(fresh);
    expect(fs.existsSync(path.join(assemblyDir, 'missing'))).toBe(false); // the writer makes the directory when it writes
  });

  test('refuses a missing tail that climbs through `..` (or holds `.`) instead of rejoining it, creating nothing', () => {
    // Built by join on the separator, never path.join, which would collapse the `..` away before confinePath saw it.
    const escaped = path.basename(assemblyDir) + '-x.plan.json';
    const climbing = [assemblyDir, 'missing', '..', '..', escaped].join(path.sep);
    expect(() => resolvePlanPath(assemblyDir, climbing)).toThrow(PlanPathError);
    expect(() =>
      resolvePlanPath(assemblyDir, [assemblyDir, 'missing', '.', 'x.plan.json'].join(path.sep)),
    ).toThrow(PlanPathError);
    expect(fs.existsSync(path.join(assemblyDir, 'missing'))).toBe(false);
    expect(fs.existsSync(path.join(path.dirname(assemblyDir), escaped))).toBe(false); // nothing climbed out of the assembly
  });

  test('does no lexical normalization before the walk: <assemblyDir>/link/../x.plan.json is judged through the symlinked ancestor, never folded to <assemblyDir>/x.plan.json', () => {
    fs.symlinkSync(outside, path.join(assemblyDir, 'link'));
    // path.resolve() or path.normalize() would read this as <assemblyDir>/x.plan.json, a descendant.
    const throughLink = [assemblyDir, 'link', '..', 'x.plan.json'].join(path.sep);
    expect(() => resolvePlanPath(assemblyDir, throughLink)).toThrow(PlanPathError);
    expect(fs.existsSync(path.join(path.dirname(outside), 'x.plan.json'))).toBe(false);
  });

  test("admits a symlink that is the assembly's own last component, because its parent prefix neither equals nor lies under the real assembly, and the final strict-descendant test judges where it leads", () => {
    // The alias sits beside the real assembly, in its parent directory.
    const alias = path.join(
      path.dirname(assemblyDir),
      `cfq-mcp-alias-${crypto.randomBytes(4).toString('hex')}`,
    );
    fs.symlinkSync(assemblyDir, alias);
    try {
      expect(resolvePlanPath(alias)).toBe(path.join(assemblyDir, 'cfq.plan.json'));
      expect(resolvePlanPath(alias, path.join(alias, 'nested', 'x.plan.json'))).toBe(
        path.join(assemblyDir, 'nested', 'x.plan.json'),
      );
      expect(fs.existsSync(path.join(assemblyDir, 'nested'))).toBe(false); // judged, nothing created
      // The same target linked from below the assembly is refused: its parent prefix lies under the real root.
      fs.mkdirSync(path.join(assemblyDir, 'own'));
      fs.symlinkSync(assemblyDir, path.join(assemblyDir, 'own', 'back'));
      expect(() =>
        resolvePlanPath(assemblyDir, path.join(assemblyDir, 'own', 'back', 'y.plan.json')),
      ).toThrow(/is a symlink below .* does not resolve to a strict descendant of/);
    } finally {
      fs.unlinkSync(alias);
    }
  });

  test("the real paths are the kernel's (fs.realpathSync.native): a `..` after a symlink in the existing part is judged through the link, where the JavaScript fs.realpathSync folds it lexically and reads a path that is not there", () => {
    // asm is the assembly; alias, in the real assembly's grandparent, links to it. The candidate climbs out of the alias
    // with `..` and comes back down by the assembly's real name. The kernel reads <grandparent>/alias/.. as the
    // assembly's real parent, so the path exists and resolves under the assembly; a lexical collapse reads
    // <grandparent>/<assembly name>, which does not exist, and the JavaScript realpathSync throws ENOENT instead of judging.
    const hex = crypto.randomBytes(4).toString('hex');
    const asm = path.join(assemblyDir, `asm-${hex}`); // assemblyDir is the real tmp directory, so its parent is real
    fs.mkdirSync(asm);
    fs.writeFileSync(
      path.join(asm, 'manifest.json'),
      JSON.stringify({ version: 1, resources: [] }),
    );
    const alias = path.join(path.dirname(assemblyDir), `cfq-mcp-alias2-${hex}`);
    fs.symlinkSync(asm, alias);
    try {
      const climbBack = [alias, '..', path.basename(asm), 'fresh', 'z.plan.json'].join(path.sep);
      expect(resolvePlanPath(alias, climbBack)).toBe(path.join(asm, 'fresh', 'z.plan.json'));
      expect(fs.existsSync(path.join(path.dirname(alias), path.basename(asm)))).toBe(false); // the lexical reading names a path that is not there
      expect(fs.existsSync(path.join(asm, 'fresh'))).toBe(false);
    } finally {
      fs.unlinkSync(alias);
    }
  });

  test('sha256Of and readPlanFile agree with node:crypto, and a missing file is a PlanPathError', () => {
    const file = path.join(assemblyDir, 'cfq.plan.json');
    const bytes = Buffer.from(JSON.stringify({ version: 1, steps: [] }));
    fs.writeFileSync(file, bytes);
    const expected = crypto.createHash('sha256').update(bytes).digest('hex');
    expect(sha256Of(bytes)).toBe(expected);
    expect(sha256Of(bytes)).toMatch(/^[0-9a-f]{64}$/);
    expect(readPlanFile(file)).toEqual({ bytes, sha256: expected });
    expect(() => readPlanFile(path.join(assemblyDir, 'nope.plan.json'))).toThrow(PlanPathError);
  });

  // Characterization: each case below is green on the current code and pins behavior that no other test asserted:
  // digest sensitivity of the plan reader and confinement of resolved plan paths.
  describe('path confinement ignores plan content', () => {
    const plan = {
      version: 1,
      account: '123456789012',
      region: 'us-east-1',
      assembly: '/synth/out',
      steps: [
        {
          constructPath: 'App/Sales',
          operation: 'create-dashboard',
          input: { AwsAccountId: '123456789012' },
          waitFor: 'CREATION_SUCCESSFUL',
        },
      ],
      digest: 'f'.repeat(64),
    };

    test('payload check: the planSha256 apply compares is the sha256 of the file bytes, so an edited account, a changed account, and a reformat with the same JSON value each change it', () => {
      const file = path.join(assemblyDir, 'cfq.plan.json');
      const original = Buffer.from(JSON.stringify(plan, null, 2));
      fs.writeFileSync(file, original);
      const first = readPlanFile(file);
      expect(first.sha256).toBe(sha256Of(original));

      const variants = [
        JSON.stringify(plan, null, 2).replace('123456789012', '111122223333'), // another account in the first occurrence
        JSON.stringify({ ...plan, account: '444455556666' }, null, 2), // a different account
        JSON.stringify(plan), // the same value, different bytes
        JSON.stringify(plan, null, 2) + '\n', // a trailing newline
      ];
      const seen = new Set([first.sha256]);
      for (const text of variants) {
        fs.writeFileSync(file, text);
        const next = readPlanFile(file);
        expect(next.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(next.sha256).not.toBe(first.sha256);
        seen.add(next.sha256);
      }
      expect(seen.size).toBe(variants.length + 1); // no two variants collide either
    });

    test('payload check: a plan whose steps name a construct path that climbs out of the assembly does not move the plan path, which is judged on the path alone', () => {
      // constructPath is a construct-tree address, never a file name: the plan content takes no part in where the plan
      // file may live, so a hostile step cannot widen the confinement.
      const hostile = {
        ...plan,
        assembly: outside,
        steps: [{ ...plan.steps[0], constructPath: '../../outside/App/Sales' }],
      };
      const file = path.join(assemblyDir, 'cfq.plan.json');
      fs.writeFileSync(file, JSON.stringify(hostile));
      expect(resolvePlanPath(assemblyDir)).toBe(file);
      // and the same content at a path outside the assembly is still refused
      const elsewhere = path.join(outside, 'cfq.plan.json');
      fs.writeFileSync(elsewhere, JSON.stringify(hostile));
      expect(() => resolvePlanPath(assemblyDir, elsewhere)).toThrow(PlanPathError);
    });
  });
});
