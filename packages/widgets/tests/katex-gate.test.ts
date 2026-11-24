// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ARMS,
  RECORD_DIR_ENV,
  REQUIRED_BY_FLAG,
  createRecordDir,
  finishGate,
  gateProblem,
  readRecord,
  recordArm,
  recordLines,
} from './katex-gate';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-gate-test-'));
const noop = { log: () => undefined };

describe('which arms a flag requires', () => {
  test('CFQ_REQUIRE_KATEX needs the vm and real-KaTeX arms and CFQ_REQUIRE_BROWSER needs the browser arm', () => {
    expect(REQUIRED_BY_FLAG).toEqual({
      CFQ_REQUIRE_KATEX: ['vm-render', 'real-katex'],
      CFQ_REQUIRE_BROWSER: ['browser-visit'],
    });
  });

  test('every required arm is a known arm', () => {
    for (const arms of Object.values(REQUIRED_BY_FLAG)) {
      for (const arm of arms) expect(ARMS).toContain(arm);
    }
  });
});

describe('gateProblem', () => {
  test('a flagged run with every required arm recorded passes', () => {
    expect(gateProblem({ CFQ_REQUIRE_KATEX: '1' }, ['vm-render', 'real-katex'])).toBeNull();
    expect(gateProblem({ CFQ_REQUIRE_BROWSER: '1' }, ['browser-visit'])).toBeNull();
    expect(gateProblem({ CFQ_REQUIRE_KATEX: '1', CFQ_REQUIRE_BROWSER: '1' }, [...ARMS])).toBeNull();
  });

  test('a planted skipped arm fails the run under the flag and names the arm', () => {
    const problem = gateProblem({ CFQ_REQUIRE_KATEX: '1' }, ['vm-render']);
    expect(problem).toContain('CFQ_REQUIRE_KATEX=1');
    expect(problem).toContain('real-katex');
    expect(problem).not.toContain('vm-render arm');
  });

  test('a flagged run that recorded nothing names every arm it needed', () => {
    const problem = gateProblem({ CFQ_REQUIRE_KATEX: '1' }, []);
    expect(problem).toContain('vm-render, real-katex');
  });

  test('the browser flag fails on its own arm, and the katex flag does not ask for it', () => {
    expect(gateProblem({ CFQ_REQUIRE_BROWSER: '1' }, ['vm-render', 'real-katex'])).toContain(
      'browser-visit',
    );
    expect(gateProblem({ CFQ_REQUIRE_KATEX: '1' }, ['vm-render', 'real-katex'])).toBeNull();
  });

  test('both flags set list both failures', () => {
    const problem = gateProblem({ CFQ_REQUIRE_KATEX: '1', CFQ_REQUIRE_BROWSER: '1' }, []);
    expect(problem).toContain('CFQ_REQUIRE_KATEX=1');
    expect(problem).toContain('CFQ_REQUIRE_BROWSER=1');
  });

  test('without the flag a run that skipped every arm passes', () => {
    expect(gateProblem({}, [])).toBeNull();
    expect(gateProblem({ CFQ_REQUIRE_KATEX: undefined }, [])).toBeNull();
  });

  test('only the value 1 sets a flag', () => {
    for (const value of ['0', '', 'true', 'yes', ' 1', '1 ']) {
      expect([value, gateProblem({ CFQ_REQUIRE_KATEX: value }, [])]).toEqual([value, null]);
    }
  });
});

describe('the record', () => {
  test('an arm writes one file named for it, and reading the directory lists the arms in order', () => {
    const dir = tmp();
    try {
      const env = { [RECORD_DIR_ENV]: dir };
      recordArm('real-katex', env);
      recordArm('vm-render', env);
      recordArm('vm-render', env);
      expect(fs.readdirSync(dir).sort()).toEqual(['real-katex', 'vm-render']);
      expect(readRecord(dir)).toEqual(['vm-render', 'real-katex']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('files that are not arm names are not read as records', () => {
    const dir = tmp();
    try {
      fs.writeFileSync(path.join(dir, 'real-katex-copy'), 'x');
      fs.writeFileSync(path.join(dir, 'notes'), 'x');
      expect(readRecord(dir)).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a directory that does not exist reads as no arm having run', () => {
    expect(readRecord(path.join(os.tmpdir(), 'cfq-gate-test-missing-directory'))).toEqual([]);
  });

  test('an arm records nothing when no run is collecting records', () => {
    expect(() => recordArm('vm-render', {})).not.toThrow();
  });

  test('a name that is not an arm is refused even when no run is collecting records', () => {
    expect(() => recordArm('real-katex-2' as never, {})).toThrow(/not a KaTeX arm/);
  });
});

describe('the lines printed for a run', () => {
  test('state each flag and whether each arm ran', () => {
    expect(recordLines({ CFQ_REQUIRE_KATEX: '1' }, ['vm-render'])).toEqual([
      'KaTeX arms (CFQ_REQUIRE_KATEX=1, CFQ_REQUIRE_BROWSER=unset)',
      '  vm-render: ran',
      '  real-katex: did not run',
      '  browser-visit: did not run',
    ]);
  });
});

describe('finishGate, which the global teardown calls', () => {
  test('under the flag with an arm missing it prints the record, returns the problem and removes the directory', () => {
    const env: { [key: string]: string | undefined } = { CFQ_REQUIRE_KATEX: '1' };
    const dir = createRecordDir(env);
    expect(env[RECORD_DIR_ENV]).toBe(dir);
    expect(path.dirname(dir)).toBe(os.tmpdir());
    recordArm('vm-render', env);
    const printed: string[] = [];
    const problem = finishGate(env, { log: (line) => printed.push(line) });
    expect(problem).toContain('real-katex');
    expect(printed).toContain('  vm-render: ran');
    expect(printed).toContain('  real-katex: did not run');
    expect(fs.existsSync(dir)).toBe(false);
    expect(env[RECORD_DIR_ENV]).toBeUndefined();
  });

  test('without the flag a run that skipped the arms passes, and the record is still printed', () => {
    const env: { [key: string]: string | undefined } = {};
    const dir = createRecordDir(env);
    const printed: string[] = [];
    expect(finishGate(env, { log: (line) => printed.push(line) })).toBeNull();
    expect(printed[0]).toBe('KaTeX arms (CFQ_REQUIRE_KATEX=unset, CFQ_REQUIRE_BROWSER=unset)');
    expect(printed).toContain('  real-katex: did not run');
    expect(fs.existsSync(dir)).toBe(false);
  });

  test('under both flags with every arm recorded it passes', () => {
    const env: { [key: string]: string | undefined } = {
      CFQ_REQUIRE_KATEX: '1',
      CFQ_REQUIRE_BROWSER: '1',
    };
    createRecordDir(env);
    for (const arm of ARMS) recordArm(arm, env);
    expect(finishGate(env, noop)).toBeNull();
  });

  test('a flagged run that never made a record directory fails for that', () => {
    const problem = finishGate({ CFQ_REQUIRE_BROWSER: '1' }, noop);
    expect(problem).toContain('CFQ_REQUIRE_BROWSER=1');
    expect(problem).toContain('made no record directory');
  });

  test('an unflagged run with no record directory passes', () => {
    expect(finishGate({}, noop)).toBeNull();
  });
});

describe('the jest configuration', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const config = require('../jest.config.js') as { globalSetup?: string; globalTeardown?: string };

  test('runs the gate: setup makes the record directory and teardown checks it', () => {
    expect(config.globalSetup).toBe('<rootDir>/tests/katex-gate-setup.ts');
    expect(config.globalTeardown).toBe('<rootDir>/tests/katex-gate-teardown.ts');
    for (const file of [config.globalSetup, config.globalTeardown]) {
      expect(fs.existsSync(path.join(__dirname, '..', file!.replace('<rootDir>/', '')))).toBe(true);
    }
  });

  test('the setup and teardown files call into the gate module', () => {
    const setup = fs.readFileSync(path.join(__dirname, 'katex-gate-setup.ts'), 'utf8');
    const teardown = fs.readFileSync(path.join(__dirname, 'katex-gate-teardown.ts'), 'utf8');
    expect(setup).toContain('createRecordDir(process.env)');
    expect(teardown).toContain('finishGate(process.env');
    expect(teardown).toContain('throw new Error(problem)');
  });
});

describe('each arm records itself', () => {
  const read = (file: string) => fs.readFileSync(path.join(__dirname, file), 'utf8');

  test('the real-KaTeX and browser test files record their arms inside the describe that skips', () => {
    expect(read('katex-real.test.ts')).toContain("recordArm('real-katex')");
    expect(read('browser.test.ts')).toContain("recordArm('browser-visit')");
  });

  test('the vm arm records itself in the page driver test', () => {
    expect(read('page-driver.test.ts')).toContain("recordArm('vm-render')");
  });
});
