// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  EXCLUDED_FILES,
  EXCLUDED_PREFIXES,
  filesMissingHeader,
  hasHeader,
  headerLines,
  inScope,
  staleExclusions,
  trackedFiles,
  withHeader,
} from '../scripts/license-headers';

const root = join(__dirname, '..');

describe('license headers', () => {
  it('every tracked first-party source file carries the two header lines in its first three lines', () => {
    expect(filesMissingHeader(root)).toEqual([]);
  });

  it('names a file that lacks the header (a planted control, reported by the checker function)', () => {
    const planted = readFileSync(join(root, 'test/fixtures/headers/missing.ts'), 'utf8');
    expect(hasHeader(planted, 'test/fixtures/headers/missing.ts')).toBe(false);
    // The fixture directory is excluded from the tree assertion, so the control is judged by the function alone.
    expect(inScope('test/fixtures/headers/missing.ts')).toBe(false);
    expect(inScope('packages/core/src/planted.ts')).toBe(true);
    expect(hasHeader(planted, 'packages/core/src/planted.ts')).toBe(false);
  });

  it('accepts the header after a shebang and rejects it past the third line', () => {
    const lines = headerLines('x.sh')!;
    expect(hasHeader(`#!/usr/bin/env bash\n${lines.join('\n')}\n\nset -e\n`, 'x.sh')).toBe(true);
    expect(hasHeader(`\n\n\n${lines.join('\n')}\n`, 'x.sh')).toBe(false);
    expect(hasHeader(`// only one line\n${lines[0]}\n`, 'x.ts')).toBe(false);
  });

  it('adds the header after a shebang, keeps a use-strict directive after it, and is idempotent', () => {
    const sh = withHeader('#!/usr/bin/env bash\nset -e\n', 'a.sh');
    expect(sh).toBe(
      '#!/usr/bin/env bash\n# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.\n# SPDX-License-Identifier: Apache-2.0\n\nset -e\n',
    );
    const js = withHeader("'use strict';\nmodule.exports = {};\n", 'a.js');
    expect(js.split('\n').slice(0, 4)).toEqual([
      '// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.',
      '// SPDX-License-Identifier: Apache-2.0',
      '',
      "'use strict';",
    ]);
    expect(withHeader(js, 'a.js')).toBe(js);
    expect(withHeader(sh, 'a.sh')).toBe(sh);
  });

  it('uses the comment syntax of each language', () => {
    expect(headerLines('A.java')![0]).toBe(
      '// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.',
    );
    expect(headerLines('a.go')![1]).toBe('// SPDX-License-Identifier: Apache-2.0');
    expect(headerLines('A.cs')![1]).toBe('// SPDX-License-Identifier: Apache-2.0');
    expect(headerLines('a.py')![1]).toBe('# SPDX-License-Identifier: Apache-2.0');
    expect(headerLines('a.sh')![0]).toBe(
      '# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.',
    );
    expect(headerLines('a.json')).toBeUndefined();
    expect(headerLines('a.md')).toBeUndefined();
  });

  it('lists the exclusions and every excluded directory has tracked files under it', () => {
    expect([...EXCLUDED_PREFIXES]).toEqual([
      'adapters/dotnet/Cfq.EfCore/tests/Cfq.EfCore.Tests/Fixtures/',
      'adapters/go/cfq-ent/fixtures/',
      'adapters/go/cfq-gorm/fixtures/',
      'adapters/java/cfq-jpa/src/test/java/io/cfq/jpa/fixtures/',
      'test/fixtures/headers/',
    ]);
    expect([...EXCLUDED_FILES]).toEqual([
      'packages/cdk/test/fixtures/quickstart-stack/stack.ts',
      'smoke/typescript/quickstart.ts',
    ]);
    expect(staleExclusions(root)).toEqual([]);
  });

  it('counts the first-party files it checks (a vacuous scan fails)', () => {
    const checked = trackedFiles(root).filter(inScope);
    expect(checked.length).toBeGreaterThan(500);
    expect(checked).toContain('.projenrc.ts');
    expect(checked).toContain('packages/core/src/expr/functions.ts');
    expect(checked).toContain('packages/core/src/generated/model.ts');
    // Helpers and entry points that live in fixtures directories are first-party code, not test data.
    expect(checked).toContain('packages/schema-gen/tests/fixtures/load-fixture.ts');
    expect(checked).toContain('packages/cdk/test/fixtures/full-stack.ts');
    expect(checked).toContain('packages/cdk/test/fixtures/synth.ts');
    expect(checked).toContain('packages/cdk/test/fixtures/quickstart-stack/app.ts');
    expect(checked).toContain('packages/cli/tests/fixtures/apps/core-app.ts');
    expect(checked).toContain('packages/core/test/rules/fixtures/example-plugin.ts');
    expect(checked).toContain('packages/widgets/tests/fixtures/graph.ts');
    expect(checked).not.toContain('packages/cdk/test/fixtures/quickstart-stack/stack.ts');
  });
});
