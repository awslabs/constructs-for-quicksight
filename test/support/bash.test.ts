// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import * as ts from 'typescript';
import { NO_STARTUP_FILES, spawnBash, spawnBashWithin } from './bash';

// spawnBash (test/support/bash.ts) starts the root tests' shells that run a command string or read their standard input. The first
// tests plant startup files that print a marker in a directory of their own and give the shell that directory as its HOME; others
// give it a PATH that holds no bash, a script on its standard input, or a TERM trap that outlasts a short limit. The last ones read
// every TypeScript file under test/ but spawnBash's file and this one (HELPER_FILES), and find a bash that is started with a
// command string or its standard input, or with an argument list that cannot be read, in the forms written out in the source that
// bashCommandSpawns reads. This file starts bash itself only in the planted controls of the first tests.

/** What a planted .bashrc prints. */
const MARKER = 'cfq-planted-startup-file';

/**
 * What a planted BASH_ENV file prints. It is not MARKER, so a shell that read the planted .bashrc instead cannot pass for one that
 * read the BASH_ENV file.
 */
const ENV_MARKER = 'cfq-planted-bash-env-file';

/** The repository root. */
const ROOT = join(__dirname, '..', '..');

/** Runs `body` with a directory of its own, whose .bashrc prints MARKER, as the HOME it gives the shell; removed afterwards. */
function withPlantedHome<T>(body: (home: string) => T): T {
  const home = mkdtempSync(join(tmpdir(), 'cfq-bash-home-'));
  try {
    writeFileSync(join(home, '.bashrc'), `echo ${MARKER}\n`);
    return body(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

describe('spawnBash', () => {
  test('a bash -c that it starts reads no .bashrc, though node gives the shell a socket for its input and no SHLVL', () => {
    withPlantedHome((home) => {
      const env = { PATH: process.env.PATH ?? '', HOME: home };
      // Planted control: the same bash -c started by spawnSync alone, as the tests started it before, reads the planted file, so
      // this host is one where the check below can fail.
      const plain = spawnSync('bash', ['-c', 'echo body'], { cwd: home, env, encoding: 'utf8' });
      expect(plain.stdout).toBe(`${MARKER}\nbody\n`);
      const run = spawnBash(['-c', 'echo body'], { cwd: home, env });
      expect([run.status, run.stdout, run.stderr]).toEqual([0, 'body\n', '']);
    });
  });

  test('it refuses an environment that holds BASH_ENV, whose file a non-interactive bash reads even with --noprofile --norc', () => {
    withPlantedHome((home) => {
      const file = join(home, 'bash-env.sh');
      writeFileSync(file, `echo ${ENV_MARKER}\n`);
      const env = { PATH: process.env.PATH ?? '', HOME: home, BASH_ENV: file };
      // Planted control: bash started with spawnBash's own options in that environment still reads the file that BASH_ENV names,
      // and prints that file's marker, not the .bashrc's.
      const plain = spawnSync('bash', [...NO_STARTUP_FILES, '-c', 'echo body'], {
        cwd: home,
        env,
        encoding: 'utf8',
      });
      expect(plain.stdout).toBe(`${ENV_MARKER}\nbody\n`);
      expect(() => spawnBash(['-c', 'echo body'], { cwd: home, env })).toThrow(/BASH_ENV/);
    });
  });

  test('it throws the error spawnSync reports, such as a bash that is not on the PATH it is given', () => {
    const empty = mkdtempSync(join(tmpdir(), 'cfq-bash-no-path-'));
    try {
      const env = { PATH: empty };
      // Planted control: spawnSync alone, with that PATH, reports the missing bash only in the error of its result.
      const plain = spawnSync('bash', ['-c', 'true'], { env, encoding: 'utf8' });
      expect([plain.status, (plain.error as NodeJS.ErrnoException | undefined)?.code]).toEqual([
        null,
        'ENOENT',
      ]);
      expect(() => spawnBash(['-c', 'true'], { env })).toThrow(/ENOENT/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  test('it gives the shell the input it is passed on its standard input', () => {
    withPlantedHome((home) => {
      const env = { PATH: process.env.PATH ?? '', HOME: home };
      const run = spawnBash(['-s'], { cwd: home, env, input: 'echo from-input\n' });
      expect([run.status, run.stdout, run.stderr]).toEqual([0, 'from-input\n', '']);
      // Control: the same shell with no input reads the end of its input at once and prints nothing.
      const none = spawnBash(['-s'], { cwd: home, env });
      expect([none.status, none.stdout, none.stderr]).toEqual([0, '', '']);
    });
  });

  test('it stops a shell that traps TERM when its limit passes, since spawnSync sends it SIGKILL', () => {
    withPlantedHome((home) => {
      const env = { PATH: process.env.PATH ?? '', HOME: home };
      // bash runs a TERM trap only after the foreground sleep ends, 30 s on, so under SIGTERM this call would wait that long.
      const script = "trap 'exit 1' TERM; sleep 30";
      const started = Date.now();
      expect(() => spawnBashWithin(1_000, ['-c', script], { cwd: home, env })).toThrow(/ETIMEDOUT/);
      expect(Date.now() - started).toBeLessThan(10_000);
    });
  });
});

/** spawnBash's own file and this one, the two files where a test starts bash itself on purpose. */
const HELPER_FILES = ['test/support/bash.ts', 'test/support/bash.test.ts'];

/** A spread (...flags) among the words a spawn gives bash: words that cannot be read here. */
const SPREAD = Symbol('spread');

/** Any other expression among those words, such as a variable that holds a script path; it is taken for an operand. */
const OTHER = Symbol('other');

/** A word that a spawn gives bash after its name: the text of a string written out, SPREAD or OTHER. */
type Word = string | typeof SPREAD | typeof OTHER;

/**
 * What the words bash is given after its name leave it to do: read a command string (-c) or its standard input (-s), run an
 * operand such as a script path, read its standard input because no operand is left, or a thing that cannot be read here,
 * because a spread comes before the first operand or the list is not written out at all (readArgumentList).
 */
type Reading = 'command' | 'operand' | 'none' | 'unread';

/** Whether a string names bash: bash itself, or a path that ends in /bash. */
function namesBash(text: string): boolean {
  return text === 'bash' || text.endsWith('/bash');
}

/** The text of a string literal or of a template literal with no substitution; undefined for any other node. */
function literalText(node: ts.Node): string | undefined {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
    ? node.text
    : undefined;
}

/** The word that an expression of an argument list gives bash. */
function wordOf(node: ts.Expression): Word {
  if (ts.isSpreadElement(node)) return SPREAD;
  return literalText(node) ?? OTHER;
}

/** The long options of bash that take the next word as their value. */
const LONG_OPTIONS_WITH_A_VALUE = ['--rcfile', '--init-file'];

/**
 * How bash reads the words it is given after its name, by the part of bash's option rules modeled here: a long option (--norc) is
 * passed over, and --rcfile and --init-file take the next word as their value; a cluster that holds o or O takes the next word as
 * its value (-eo pipefail); and -c or -s after a -, alone or in a cluster such as -ec, makes bash read a command string or its
 * standard input. The options end at -- and at a lone -, which bash reads the same way, at the first word that is not an option (a
 * script path) and at OTHER, which is taken for an operand. When they end with no operand, bash reads its standard input. A spread
 * may hold any word, so once one comes before the first operand the words cannot be read, unless a -c or -s follows it. Not
 * modeled: c or s after a + (+c), a cluster with two o's, a long option written with one dash (-noprofile), a lone +, a spread
 * right after -- or -, which is taken for an operand though it may be empty, and -i, -l or --login ahead of a script path, with
 * which bash reads its startup files before it runs the script, unless other options or posix mode change which files it reads
 * (bash(1), INVOCATION). The guard also does not read an exec or execSync command line written as a template with a substitution
 * or as a string concatenation (`bash -c ${script}`, 'bash -c ' + script).
 */
function readOptions(words: readonly Word[]): Reading {
  let spread = false;
  const end = (operand: boolean): Reading => {
    if (spread) return 'unread';
    return operand ? 'operand' : 'none';
  };
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    if (word === SPREAD) {
      spread = true;
    } else if (word === OTHER) {
      return end(true);
    } else if (word === '--' || word === '-') {
      return end(i + 1 < words.length);
    } else if (word.startsWith('--')) {
      if (LONG_OPTIONS_WITH_A_VALUE.includes(word)) i += 1;
    } else if (!/^[-+][A-Za-z]+$/.test(word)) {
      return end(true);
    } else if (word.startsWith('-') && /[cs]/.test(word)) {
      return 'command';
    } else if (/[oO]/.test(word)) {
      i += 1;
    }
  }
  return end(false);
}

/** Whether a reading leaves bash reading a command string or its standard input. */
function readsInput(reading: Reading): boolean {
  return reading === 'command' || reading === 'none';
}

/** The child_process calls whose first argument is the program and whose second is its argument list. */
const STARTS_A_PROGRAM = ['spawn', 'spawnSync', 'execFile', 'execFileSync'];

/** Whether a call is one of STARTS_A_PROGRAM, by its name or as a property (cp.spawnSync). */
function startsAProgram(callee: ts.Expression): boolean {
  if (ts.isIdentifier(callee)) return STARTS_A_PROGRAM.includes(callee.text);
  return ts.isPropertyAccessExpression(callee) && STARTS_A_PROGRAM.includes(callee.name.text);
}

/**
 * How bash reads the argument list that a call to spawn, spawnSync, execFile or execFileSync gives it: no list, or options in its
 * place, leaves bash no operand, and a list that is not written out (a variable or a call in its place) cannot be read.
 */
function readArgumentList(list: ts.Expression | undefined): Reading {
  if (list === undefined || ts.isObjectLiteralExpression(list)) return 'none';
  if (!ts.isArrayLiteralExpression(list)) return 'unread';
  return readOptions(list.elements.map(wordOf));
}

/**
 * The places in one TypeScript file where bash is started with a command string or its standard input, or with an argument list
 * that cannot be read, each as "path:line", in the three forms that are written out in the source:
 * - a list that holds bash, when the words after bash reach -c or -s;
 * - a call that names bash and then a list, the same way. A call to spawn, spawnSync, execFile or execFileSync whose first
 *   argument names bash is reported as well when bash is left no operand, so that it reads its standard input, and when its list
 *   cannot be read: a variable or a call in its place, or a spread before the first operand;
 * - a command line given to exec or execSync by name, or to execSync as a property (cp.execSync), when its first word names bash
 *   and the words after it reach -c or -s or leave bash no operand.
 * A list alone does not show that bash runs, so a list with no operand, such as a list of shells, is not reported. A bash that any
 * other expression names, or a list that is built elsewhere and given to any other call, is not seen. Nor is a command line given
 * to exec as a property, so that the exec of a RegExp passes, or one in which bash comes after another word (env bash -c ...).
 */
function bashCommandSpawns(path: string, text: string): string[] {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const places: string[] = [];
  const place = (node: ts.Node): void => {
    places.push(`${path}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isArrayLiteralExpression(node)) {
      // ['bash', '-c', text]: the words that follow bash in the same list.
      const elements = node.elements;
      elements.forEach((element, index) => {
        const name = literalText(element);
        if (
          name !== undefined &&
          namesBash(name) &&
          readOptions(elements.slice(index + 1).map(wordOf)) === 'command'
        ) {
          place(element);
        }
      });
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const args = node.arguments;
      const first = args.length > 0 ? literalText(args[0]) : undefined;
      if (startsAProgram(callee) && first !== undefined && namesBash(first)) {
        // spawnSync('bash', list, options): the list that the call gives bash, or none.
        const reading = readArgumentList(args[1]);
        if (readsInput(reading) || reading === 'unread') place(args[0]);
      } else {
        // f('bash', ['-c', text]): the list that follows bash among the arguments of any other call.
        args.forEach((argument, index) => {
          const name = literalText(argument);
          const next = args[index + 1];
          if (
            name !== undefined &&
            namesBash(name) &&
            next !== undefined &&
            ts.isArrayLiteralExpression(next) &&
            readOptions(next.elements.map(wordOf)) === 'command'
          ) {
            place(argument);
          }
        });
      }
      // execSync('bash -c text'): a command line, which a shell reads, that starts bash so, or with no operand.
      const runsLine =
        (ts.isIdentifier(callee) && (callee.text === 'exec' || callee.text === 'execSync')) ||
        (ts.isPropertyAccessExpression(callee) && callee.name.text === 'execSync');
      if (runsLine && first !== undefined) {
        const [program = '', ...words] = first.trim().split(/\s+/);
        if (namesBash(program) && readsInput(readOptions(words))) place(args[0]);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return places;
}

/** The .ts files under `root`/test, each as its path from `root` with / between the parts, in order. */
function testFiles(root: string): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(path);
      } else if (entry.isFile() && entry.name.endsWith('.ts')) {
        files.push(relative(root, path).split(sep).join('/'));
      }
    }
  };
  walk(join(root, 'test'));
  return files.sort();
}

/** The places under `root`/test that start bash in a way bashCommandSpawns reports, outside HELPER_FILES. */
function bashSpawnsOutsideTheHelper(root: string): string[] {
  return testFiles(root)
    .filter((path) => !HELPER_FILES.includes(path))
    .flatMap((path) => bashCommandSpawns(path, readFileSync(join(root, path), 'utf8')));
}

/** Writes `files` (a path from the root, then its text) under a directory of their own, runs `body` on it, and removes it. */
function withPlantedTree<T>(files: Readonly<Record<string, string>>, body: (root: string) => T): T {
  const root = mkdtempSync(join(tmpdir(), 'cfq-bash-spawns-'));
  try {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    return body(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** The places reported in a planted test/planted.test.ts that holds `lines`, one per line. */
function plantedPlaces(lines: readonly string[]): string[] {
  return withPlantedTree({ 'test/planted.test.ts': `${lines.join('\n')}\n` }, (root) =>
    bashSpawnsOutsideTheHelper(root),
  );
}

describe('the bash spawns of the root tests', () => {
  test('a planted tree that starts bash with a command string in each of the forms read here is reported place by place', () => {
    const planted = [
      "spawnSync('bash', ['-c', 'true']);",
      'spawnSync(',
      "  '/bin/bash',",
      "  ['-eo', 'pipefail', '-c', text],",
      ');',
      "const argv = ['bash', '-s'];",
      "execFileSync('bash', ['--norc', '-ec', 'true']);",
      "spawn('bash', [...flags, '-c', text]);",
      "execSync('bash -c true');",
      "spawnSync('bash', ['--rcfile', '/dev/null', '-c', text]);",
      "spawnSync('bash', ['--init-file', '/dev/null', '-c', text]);",
      "spawnSync('bash', ['-O', 'extglob', '-c', text]);",
      "runCommand('bash', ['-c', text]);",
      "exec('bash -c true', done);",
      "cp.execSync('bash -s', { input: script });",
      'execSync(`bash -c true`);',
    ];
    expect(plantedPlaces(planted)).toEqual(
      [1, 3, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16].map((line) => `test/planted.test.ts:${line}`),
    );
  });

  test('a planted tree that starts bash with no operand, so that it reads its standard input, is reported place by place', () => {
    const planted = [
      "spawnSync('bash', [], { input: script });",
      "spawnSync('bash', ['--noprofile', '--norc'], { input: script, env: process.env });",
      "spawnSync('bash', { input: script });",
      "spawnSync('bash');",
      "execSync('bash', { input: script });",
      "spawnSync('bash', ['-'], { input: script });",
      "execSync('bash -', { input: script });",
      "spawnSync('bash', ['--'], { input: script });",
    ];
    expect(plantedPlaces(planted)).toEqual(
      [1, 2, 3, 4, 5, 6, 7, 8].map((line) => `test/planted.test.ts:${line}`),
    );
  });

  test('a planted tree that gives bash an argument list that cannot be read is reported place by place', () => {
    const planted = [
      "spawnSync('bash', argv, { cwd: dir, env });",
      "cp.spawnSync('bash', ['-e', ...rest]);",
      "execFileSync('bash', wordsOf(job), { input });",
      "spawnSync('bash', [...flags, scriptPath]);",
      "execFile('bash', argv, done);",
      "spawn('bash', argv);",
    ];
    expect(plantedPlaces(planted)).toEqual(
      [1, 2, 3, 4, 5, 6].map((line) => `test/planted.test.ts:${line}`),
    );
  });

  test('a planted tree of the forms that pass is read whole and reports nothing', () => {
    const passing = [
      "spawnBash(['-c', 'true'], { env: {} });",
      "spawnSync('bash', [script, '-s']);",
      "spawnSync('bash', ['scripts/x.sh', '-c']);",
      "spawnSync('bash', ['--noprofile', '--norc', 'x.sh']);",
      "spawnSync('bash', ['--rcfile', '/dev/null', 'x.sh']);",
      "spawnSync('bash', ['--init-file', '/dev/null', 'x.sh']);",
      "spawnSync('bash', ['-O', 'extglob', 'x.sh']);",
      "spawn('bash', [scriptPath]);",
      "execFile('bash', [scriptPath], done);",
      "runCommand('bash', [scriptPath, '-c']);",
      "exec('bash scripts/x.sh', done);",
      "cp.execSync('bash scripts/x.sh');",
      'execSync(`bash scripts/x.sh`);',
      // After a lone - or --, bash takes the next word for a script path, even one that looks like an option.
      "spawnSync('bash', ['-', scriptPath]);",
      "execSync('bash - scripts/x.sh');",
      "spawnSync('bash', ['--', '-c', 'true']);",
      // A script path first and a spread after it, as test/release-check.test.ts and test/scrub-check.test.ts start bash.
      "spawnSync('bash', [scriptPath, ...args], { encoding: 'utf8' });",
      "spawnSync('bash', [join(repoRoot, script), '--help'], options);",
      "const command = ['bash', 'scripts/scrub-check.sh', '--generic-only'];",
      "const tools = ['bash', 'sh', 'git'];",
      "const shells = ['sh', 'bash'];",
      "noLocaleEnv(['bash'], unmodeled);",
      "spawnSync('sh', ['-c', 'true']);",
      "spawnSync('sh', argv);",
      "run('bash', argv);",
      "expect(shell).toBe('bash');",
      "expect(line).toContain('bash -c');",
      "pattern.exec('bash -c true');",
      "// spawnSync('bash', ['-c', 'true']);",
      "const quoted = \"spawnSync('bash', ['-c', 'true'])\";",
    ];
    const direct = "spawnSync('bash', ['-c', 'true']);\n";
    const files = {
      'test/other.test.ts': `${passing.join('\n')}\n`,
      'test/support/bash.ts': direct,
      'test/support/bash.test.ts': direct,
    };
    withPlantedTree(files, (root) => {
      expect(testFiles(root)).toEqual([
        'test/other.test.ts',
        'test/support/bash.test.ts',
        'test/support/bash.ts',
      ]);
      expect(bashSpawnsOutsideTheHelper(root)).toEqual([]);
    });
  });

  test('no root test starts bash with a command string, its standard input or a list that cannot be read, but through spawnBash', () => {
    // The walk reads the files that start bash with a script path first and a spread after it, which pass.
    expect(testFiles(ROOT)).toEqual(
      expect.arrayContaining([
        'test/ci-supply-chain.test.ts',
        'test/release-check.test.ts',
        'test/scrub-check.test.ts',
        ...HELPER_FILES,
      ]),
    );
    expect(bashSpawnsOutsideTheHelper(ROOT)).toEqual([]);
  });
});
