// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Expressions, Field, Fn, FunctionCatalog } from '@cfq/core';
import { canonicalize } from '../compare';
import { seedGolden } from '../seed-golden';
import {
  BUILT_TOTAL_AMOUNT,
  TOTAL_AMOUNT,
  errorNamePath,
  main,
  produce,
} from '../typescript/smoke';

/** A fresh directory with a stale pair of outputs in it, the leftovers of an earlier run. */
function staleOutputs(): { outPath: string; errorPath: string } {
  const dir = mkdtempSync(join(tmpdir(), 'cfq-smoke-run-'));
  const outPath = join(dir, 'typescript', 'definition.json');
  const errorPath = errorNamePath(outPath);
  mkdirSync(join(dir, 'typescript'), { recursive: true });
  writeFileSync(outPath, '{"stale": true}\n');
  writeFileSync(errorPath, '{"stale": true}\n');
  return { outPath, errorPath };
}

/**
 * Makes readErrorName() throw: FunctionCatalog.spec returns a spec for the missing function instead of throwing, so the
 * program's `did not throw` refusal fires. The spy is restored by the caller's `finally`.
 */
function forceFailure(): jest.SpyInstance {
  return jest.spyOn(FunctionCatalog, 'spec').mockReturnValue(FunctionCatalog.spec('sum'));
}

describe('the TypeScript smoke program', () => {
  it('asserts the Expressions.parse round trip: the parsed and re-rendered text equals the built text', () => {
    const built = Fn.sum(new Field('amount')).render();
    expect(BUILT_TOTAL_AMOUNT).toBe(built);
    expect(Expressions.parse(built).render()).toBe(built);
    expect(TOTAL_AMOUNT).toBe(built);
  });

  it('writes definition.json and error-name.json, the definition being what produce() returns', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cfq-smoke-run-'));
    const outPath = join(dir, 'typescript', 'definition.json');
    expect(() => main(outPath)).not.toThrow();
    expect(JSON.parse(readFileSync(outPath, 'utf8'))).toEqual(produce().definition);
    const errorName = JSON.parse(readFileSync(errorNamePath(outPath), 'utf8'));
    expect(errorName.language).toBe('typescript');
    expect(errorName.detailMatched).toBe(true);
  });

  it("throws by name when a check fails, and leaves neither output behind, not even an earlier run's", () => {
    const { outPath, errorPath } = staleOutputs();
    const spy = forceFailure();
    try {
      expect(() => main(outPath)).toThrow(
        /FunctionCatalog\.spec\("nosuchfunction"\) did not throw/,
      );
    } finally {
      spy.mockRestore();
    }
    expect(existsSync(outPath)).toBe(false);
    expect(existsSync(errorPath)).toBe(false);
  });

  it("replaces a stale pair of outputs with this run's when the checks pass", () => {
    const { outPath, errorPath } = staleOutputs();
    main(outPath);
    expect(JSON.parse(readFileSync(outPath, 'utf8'))).not.toEqual({ stale: true });
    expect(JSON.parse(readFileSync(errorPath, 'utf8'))).not.toEqual({ stale: true });
  });
});

describe('seed-golden', () => {
  it('writes the canonical form of the definition produce() returns, read from no file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cfq-smoke-golden-'));
    const expectedPath = join(dir, 'expected', 'definition.json');
    seedGolden(expectedPath);
    expect(readFileSync(expectedPath, 'utf8')).toBe(canonicalize(produce().definition) + '\n');
  });

  it('seeds nothing when a check fails: a stale output on disk never becomes the golden', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cfq-smoke-golden-'));
    const expectedPath = join(dir, 'expected', 'definition.json');
    const spy = forceFailure();
    try {
      expect(() => seedGolden(expectedPath)).toThrow(/did not throw/);
    } finally {
      spy.mockRestore();
    }
    expect(existsSync(expectedPath)).toBe(false);
  });

  it('matches the committed golden: the dashboard in the program is the one the golden was seeded from', () => {
    const committed = readFileSync(join(__dirname, '..', 'expected', 'definition.json'), 'utf8');
    expect(canonicalize(produce().definition) + '\n').toBe(committed);
  });
});

describe('the smoke scripts', () => {
  it('install the Python wheel by a glob, so a core version other than 0.0.0 still resolves', () => {
    const scripts = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')).scripts;
    expect(scripts['smoke:python']).toContain('cfq_core-*.whl');
    expect(scripts['smoke:python']).not.toContain('cfq_core-0.0.0');
  });
});
