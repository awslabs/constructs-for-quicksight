// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Static source-order checks for the Python smoke program's DataPrepStepError catch probe. The probe provokes the
 * exported error through the generated Python package and records whether the thrown error is catchable as the
 * exported class. Like output-discipline.test.ts, this module reads the source only; the behavioral proof is the
 * smoke:python run, whose error-name.json carries the recorded `dataPrepStepErrorCatch` block.
 */

const SMOKE_DIR = join(__dirname, '..');

/** The text with whole-line comments blanked, so a comment never satisfies a matcher. */
function withoutLineComments(source: string): string {
  return source
    .split('\n')
    .map((line) => (line.trimStart().startsWith('#') ? '' : line))
    .join('\n');
}

/** The text of the top-level function `name`, up to the next top-level statement; undefined when absent. */
function functionBody(source: string, name: string): string | undefined {
  const start = source.indexOf(`\ndef ${name}(`);
  if (start < 0) return undefined;
  const rest = source.slice(start + 1);
  const next = rest.slice(1).search(/\n(?:def |if __name__)/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

/** Lists what is wrong with the catch probe in a Python program source; an empty list means it is in place. */
function catchProbeProblems(source: string): string[] {
  const problems: string[] = [];
  const code = `\n${withoutLineComments(source)}`;
  const probe = functionBody(code, 'read_dataprep_catch');
  if (probe === undefined) {
    problems.push('no read_dataprep_catch function found');
  } else {
    const typed = probe.search(/\bexcept\s+qs\.DataPrepStepError\b/);
    const outer = probe.search(/\bexcept\s+Exception\b/);
    if (typed < 0) problems.push('the probe has no except arm naming qs.DataPrepStepError');
    if (outer < 0) problems.push('the probe has no outer except Exception arm');
    if (typed >= 0 && outer >= 0 && outer < typed) {
      problems.push('the outer except Exception arm comes before the DataPrepStepError arm');
    }
  }
  const mainStart = code.indexOf('\ndef main(');
  const mainEnd = code.indexOf('\nif __name__', mainStart);
  if (mainStart < 0 || mainEnd < mainStart) {
    problems.push('no main function found');
    return problems;
  }
  const main = code.slice(mainStart, mainEnd);
  const call = main.search(/\bread_dataprep_catch\(\)/);
  const write = main.search(/\.write_text\(/);
  if (call < 0) problems.push('main never calls read_dataprep_catch()');
  if (write < 0) problems.push('no output write found');
  if (call >= 0 && write >= 0 && call > write) {
    problems.push('the catch probe runs after the first write');
  }
  return problems;
}

describe('the python smoke program probes whether DataPrepStepError is catchable', () => {
  it('the python smoke program defines and runs the dataprep catch probe before it writes', () => {
    const source = readFileSync(join(SMOKE_DIR, 'python', 'smoke.py'), 'utf8');
    expect(catchProbeProblems(source)).toEqual([]);
  });

  it('the matchers reject a probe-after-write snippet', () => {
    const good = [
      'def read_dataprep_catch() -> dict:',
      '    try:',
      '        qs.DataPrepV2.from_json({})',
      '    except qs.DataPrepStepError as e:',
      '        return {"caught": True}',
      '    except Exception as e:',
      '        return {"caught": False}',
      '',
      'def main(out_path: str) -> None:',
      '    catch = read_dataprep_catch()',
      '    out.write_text(text)',
      '',
      'if __name__ == "__main__":',
      '    main("x")',
    ].join('\n');
    expect(catchProbeProblems(good)).toEqual([]);

    const writeFirst = good.replace(
      '    catch = read_dataprep_catch()\n    out.write_text(text)',
      '    out.write_text(text)\n    catch = read_dataprep_catch()',
    );
    expect(catchProbeProblems(writeFirst)).toContain('the catch probe runs after the first write');

    const noDefinition = good.replace('def read_dataprep_catch()', 'def other_probe()');
    expect(catchProbeProblems(noDefinition)).toContain('no read_dataprep_catch function found');

    const noTypedArm = good.replace('except qs.DataPrepStepError as e', 'except ValueError as e');
    expect(catchProbeProblems(noTypedArm)).toContain(
      'the probe has no except arm naming qs.DataPrepStepError',
    );

    const outerFirst = good
      .replace('except qs.DataPrepStepError as e', 'except Exception as first')
      .replace('    except Exception as e:\n', '    except qs.DataPrepStepError as second:\n');
    expect(catchProbeProblems(outerFirst)).toContain(
      'the outer except Exception arm comes before the DataPrepStepError arm',
    );

    const neverCalled = good.replace('    catch = read_dataprep_catch()\n', '');
    expect(catchProbeProblems(neverCalled)).toContain('main never calls read_dataprep_catch()');

    const commentOnly = good.replace(
      '    catch = read_dataprep_catch()',
      '    # catch = read_dataprep_catch()',
    );
    expect(catchProbeProblems(commentOnly)).toContain('main never calls read_dataprep_catch()');
  });
});
