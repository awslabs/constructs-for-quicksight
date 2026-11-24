// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Static source-order checks for the shared output discipline of the smoke programs. The TypeScript program is the
 * contract (smoke/typescript/smoke.ts): stale outputs are removed first, the error probe runs before anything is
 * written, and a failed run leaves no output. The other runtimes are checked here by reading their sources; the
 * behavioral proof for them is the smoke:all run, which executes all five programs and the comparator.
 */

/** What a program's entry point must do, in order: remove, then probe, then write. */
interface Discipline {
  /** One pattern per stale output; each must match before the probe and before the first write. */
  readonly removes: readonly RegExp[];
  /** The call that reads the error name. */
  readonly probe: RegExp;
  /** The calls that write an output file. */
  readonly writes: RegExp;
  /** A step that must run before every removal, for runtimes whose delete throws when the parent is missing. */
  readonly beforeRemoves?: RegExp;
}

/** The text of a function body with whole-line comments blanked, so a comment never satisfies a matcher. */
function withoutLineComments(source: string, marker: string): string {
  return source
    .split('\n')
    .map((line) => (line.trimStart().startsWith(marker) ? '' : line))
    .join('\n');
}

/** Lists what is wrong with the order in `body`; an empty list means the discipline holds. */
function orderProblems(body: string, discipline: Discipline): string[] {
  const problems: string[] = [];
  const write = body.search(discipline.writes);
  const probe = body.search(discipline.probe);
  if (write < 0) problems.push('no output write found');
  if (probe < 0) problems.push('no error probe found');
  if (write >= 0 && probe >= 0 && probe > write) {
    problems.push('the error probe runs after the first write');
  }
  const prepare = discipline.beforeRemoves ? body.search(discipline.beforeRemoves) : -1;
  if (discipline.beforeRemoves && prepare < 0) {
    problems.push(`no step matching ${discipline.beforeRemoves} before the removals`);
  }
  for (const remove of discipline.removes) {
    const at = body.search(remove);
    if (prepare >= 0 && at >= 0 && at < prepare) {
      problems.push(`the removal matching ${remove} runs before ${discipline.beforeRemoves}`);
    }
    if (at < 0) {
      problems.push(`no stale-output removal matching ${remove}`);
    } else if (write >= 0 && at > write) {
      problems.push(`the removal matching ${remove} runs after the first write`);
    } else if (probe >= 0 && at > probe) {
      problems.push(`the removal matching ${remove} runs after the error probe`);
    }
  }
  return problems;
}

const SMOKE_DIR = join(__dirname, '..');

const PYTHON: Discipline = {
  removes: [
    /\bout\.unlink\(\s*missing_ok=True\s*\)/,
    /\berror_path\.unlink\(\s*missing_ok=True\s*\)/,
  ],
  probe: /\bread_error_name\(\)/,
  writes: /\.write_text\(/,
};

/** The body of `def main` in the Python program, without comment lines. */
function pythonMain(): string {
  const source = readFileSync(join(SMOKE_DIR, 'python', 'smoke.py'), 'utf8');
  const start = source.indexOf('def main(');
  const end = source.indexOf('\nif __name__', start);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return withoutLineComments(source.slice(start, end), '#');
}

const GO: Discipline = {
  removes: [/\bremoveStale\(\s*out\s*\)/, /\bremoveStale\(\s*errorPath\s*\)/],
  probe: /\breadErrorName\(\)/,
  writes: /\bos\.WriteFile\(/,
};

/** The body of `func main` in the Go program, without comment lines. */
function goMain(): string {
  const source = readFileSync(join(SMOKE_DIR, 'go', 'main.go'), 'utf8');
  const start = source.indexOf('func main(');
  expect(start).toBeGreaterThanOrEqual(0);
  return withoutLineComments(source.slice(start), '//');
}

const JAVA: Discipline = {
  removes: [/\bFiles\.deleteIfExists\(\s*out\s*\)/, /\bFiles\.deleteIfExists\(\s*errorPath\s*\)/],
  probe: /\breadErrorName\(\)/,
  writes: /\bFiles\.writeString\(/,
};

/** The body of `main` in the Java program, without comment lines. */
function javaMain(): string {
  const source = readFileSync(
    join(SMOKE_DIR, 'java', 'src', 'main', 'java', 'io', 'cfq', 'smoke', 'Smoke.java'),
    'utf8',
  );
  const start = source.indexOf('public static void main(');
  expect(start).toBeGreaterThanOrEqual(0);
  return withoutLineComments(source.slice(start), '//');
}

const DOTNET: Discipline = {
  removes: [/\bFile\.Delete\(\s*outPath\s*\)/, /\bFile\.Delete\(\s*errorPath\s*\)/],
  probe: /\bReadErrorName\(\)/,
  writes: /\bFile\.WriteAllText\(/,
  // File.Delete throws DirectoryNotFoundException when the parent directory is missing (a fresh checkout).
  beforeRemoves: /\bDirectory\.CreateDirectory\(\s*outDir\s*\)/,
};

/** The top-level statements of the .NET program from the output path on, without comment lines. */
function dotnetMain(): string {
  const source = readFileSync(join(SMOKE_DIR, 'dotnet', 'Program.cs'), 'utf8');
  const start = source.indexOf('var outPath =');
  expect(start).toBeGreaterThanOrEqual(0);
  return withoutLineComments(source.slice(start), '//');
}

describe('the smoke programs share one output discipline', () => {
  it('the dotnet smoke program probes before it writes and removes stale outputs first', () => {
    expect(orderProblems(dotnetMain(), DOTNET)).toEqual([]);
  });

  it('the dotnet matcher rejects a write-first snippet', () => {
    const good = [
      'Directory.CreateDirectory(outDir);',
      'File.Delete(outPath);',
      'File.Delete(errorPath);',
      'var reading = JsonConvert.SerializeObject(ReadErrorName(), Formatting.Indented);',
      'File.WriteAllText(outPath, text);',
      'File.WriteAllText(errorPath, reading);',
    ].join('\n');
    expect(orderProblems(good, DOTNET)).toEqual([]);

    const deleteBeforeMkdir = [
      'File.Delete(outPath);',
      'File.Delete(errorPath);',
      'Directory.CreateDirectory(outDir);',
      'var reading = JsonConvert.SerializeObject(ReadErrorName(), Formatting.Indented);',
      'File.WriteAllText(outPath, text);',
      'File.WriteAllText(errorPath, reading);',
    ].join('\n');
    expect(orderProblems(deleteBeforeMkdir, DOTNET).length).toBeGreaterThanOrEqual(2);

    const writeFirst = [
      'Directory.CreateDirectory(outDir);',
      'File.Delete(outPath);',
      'File.Delete(errorPath);',
      'File.WriteAllText(outPath, text);',
      'var reading = JsonConvert.SerializeObject(ReadErrorName(), Formatting.Indented);',
      'File.WriteAllText(errorPath, reading);',
    ].join('\n');
    expect(orderProblems(writeFirst, DOTNET)).toContain(
      'the error probe runs after the first write',
    );
    const noRemoval = good
      .split('\n')
      .filter((line) => !line.startsWith('File.Delete'))
      .join('\n');
    expect(orderProblems(noRemoval, DOTNET).length).toBeGreaterThanOrEqual(2);
  });

  it('the java smoke program probes before it writes and removes stale outputs first', () => {
    expect(orderProblems(javaMain(), JAVA)).toEqual([]);
  });

  it('the java matcher rejects a write-first snippet', () => {
    const good = [
      'Files.deleteIfExists(out);',
      'Files.deleteIfExists(errorPath);',
      'String reading = mapper.writeValueAsString(readErrorName());',
      'Files.writeString(out, json, UTF_8);',
      'Files.writeString(errorPath, reading, UTF_8);',
    ].join('\n');
    expect(orderProblems(good, JAVA)).toEqual([]);

    const writeFirst = [
      'Files.deleteIfExists(out);',
      'Files.deleteIfExists(errorPath);',
      'Files.writeString(out, json, UTF_8);',
      'String reading = mapper.writeValueAsString(readErrorName());',
      'Files.writeString(errorPath, reading, UTF_8);',
    ].join('\n');
    expect(orderProblems(writeFirst, JAVA)).toContain('the error probe runs after the first write');
    const noRemoval = good.split('\n').slice(2).join('\n');
    expect(orderProblems(noRemoval, JAVA).length).toBeGreaterThanOrEqual(2);
  });

  it('the go smoke program probes before it writes and removes stale outputs first', () => {
    expect(orderProblems(goMain(), GO)).toEqual([]);
  });

  it('the go matcher rejects a write-first snippet', () => {
    const good = [
      'removeStale(out)',
      'removeStale(errorPath)',
      'reading, err := json.MarshalIndent(readErrorName(), "", "  ")',
      'os.WriteFile(out, data, 0o644)',
      'os.WriteFile(errorPath, reading, 0o644)',
    ].join('\n');
    expect(orderProblems(good, GO)).toEqual([]);

    const writeFirst = [
      'removeStale(out)',
      'removeStale(errorPath)',
      'os.WriteFile(out, data, 0o644)',
      'reading, err := json.MarshalIndent(readErrorName(), "", "  ")',
      'os.WriteFile(errorPath, reading, 0o644)',
    ].join('\n');
    expect(orderProblems(writeFirst, GO)).toContain('the error probe runs after the first write');
    const noRemoval = good.split('\n').slice(2).join('\n');
    expect(orderProblems(noRemoval, GO).length).toBeGreaterThanOrEqual(2);
  });

  it('the python smoke program probes before it writes and removes stale outputs first', () => {
    expect(orderProblems(pythonMain(), PYTHON)).toEqual([]);
  });

  it('the matchers reject a write-first snippet', () => {
    const goodPython = [
      'out.unlink(missing_ok=True)',
      'error_path.unlink(missing_ok=True)',
      'error_name = json.dumps(read_error_name())',
      'out.write_text(text)',
      'error_path.write_text(error_name)',
    ].join('\n');
    expect(orderProblems(goodPython, PYTHON)).toEqual([]);

    const writeFirst = [
      'out.unlink(missing_ok=True)',
      'error_path.unlink(missing_ok=True)',
      'out.write_text(text)',
      'error_name = json.dumps(read_error_name())',
      'error_path.write_text(error_name)',
    ].join('\n');
    expect(orderProblems(writeFirst, PYTHON)).toContain(
      'the error probe runs after the first write',
    );

    const noRemoval = goodPython.split('\n').slice(2).join('\n');
    expect(orderProblems(noRemoval, PYTHON).length).toBeGreaterThanOrEqual(2);

    const removalAfterWrite = [
      'out.write_text(text)',
      'out.unlink(missing_ok=True)',
      'error_path.unlink(missing_ok=True)',
      'read_error_name()',
    ].join('\n');
    expect(orderProblems(removalAfterWrite, PYTHON).length).toBeGreaterThan(0);

    const commentOnly = withoutLineComments('# read_error_name() then out.write_text(x)\n', '#');
    expect(orderProblems(commentOnly, PYTHON)).toContain('no output write found');
  });
});
