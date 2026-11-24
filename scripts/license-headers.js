// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

'use strict';

/**
 * License-header rules for the first-party source files of this repository, shared by
 * test/license-headers.test.ts (the check) and `node scripts/license-headers.js --fix` (the one-time and
 * repeatable fix).
 *
 * Every first-party source file starts with the two-line header the LICENSE and NOTICE imply, as line
 * comments in the language's syntax: `//` for TypeScript, JavaScript, Go, Java and C#, `#` for Python and
 * shell. After a shebang line when there is one, and before anything else, a blank line after it.
 *
 * Usage: node scripts/license-headers.js --check   list the files that lack the header, exit 1 if any
 *        node scripts/license-headers.js --fix     add the header to those files in place
 * Run from the repository root.
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const COPYRIGHT = 'Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.';
const SPDX = 'SPDX-License-Identifier: Apache-2.0';

/** Extensions that carry a header, and the line-comment marker of each. */
const COMMENT_MARKER = {
  '.ts': '//',
  '.js': '//',
  '.mjs': '//',
  '.cjs': '//',
  '.go': '//',
  '.java': '//',
  '.cs': '//',
  '.py': '#',
  '.sh': '#',
};

/**
 * Directory prefixes (repository-relative, forward slashes, trailing slash) whose files are test data or
 * planted inputs, not first-party code: the entity and model fixtures the Go, Java and C# adapters' tests
 * read as input, and the planted header control. Hand-written helpers,
 * sample programs and build entry points that merely live in a fixtures directory are first-party and carry
 * the header. The check fails when an entry names a directory that no tracked file is under, so a stale
 * entry cannot linger.
 */
const EXCLUDED_PREFIXES = [
  'adapters/dotnet/Cfq.EfCore/tests/Cfq.EfCore.Tests/Fixtures/',
  'adapters/go/cfq-ent/fixtures/',
  'adapters/go/cfq-gorm/fixtures/',
  'adapters/java/cfq-jpa/src/test/java/io/cfq/jpa/fixtures/',
  'test/fixtures/headers/',
];

/**
 * Single files left without the header because a test or the documentation compares them byte for byte with
 * a page block, so a header would have to appear in the documentation: the program docs/quickstart.md shows
 * and the stack the CDK quickstart snippet test compares. The check fails when an entry names a file that is
 * not tracked.
 */
const EXCLUDED_FILES = [
  'packages/cdk/test/fixtures/quickstart-stack/stack.ts',
  'smoke/typescript/quickstart.ts',
];

/** The two header lines for a file, or undefined when its extension carries none. */
function headerLines(file) {
  const marker = COMMENT_MARKER[path.extname(file)];
  return marker === undefined ? undefined : [`${marker} ${COPYRIGHT}`, `${marker} ${SPDX}`];
}

/** True when the file is first-party source that must carry the header. */
function inScope(file) {
  return (
    headerLines(file) !== undefined &&
    !EXCLUDED_FILES.includes(file) &&
    !EXCLUDED_PREFIXES.some((prefix) => file.startsWith(prefix))
  );
}

/** True when both header lines are among the first three lines (a shebang line may come first). */
function hasHeader(text, file) {
  const wanted = headerLines(file);
  const head = text.split('\n').slice(0, 3);
  return wanted.every((line) => head.includes(line));
}

/** The text with the header added after a shebang line and before everything else; unchanged when present. */
function withHeader(text, file) {
  if (hasHeader(text, file)) return text;
  const header = headerLines(file).join('\n');
  let shebang = '';
  let rest = text;
  if (text.startsWith('#!')) {
    const end = text.indexOf('\n');
    shebang = end === -1 ? `${text}\n` : text.slice(0, end + 1);
    rest = end === -1 ? '' : text.slice(end + 1);
  }
  rest = rest.replace(/^\n+/, '');
  return rest === '' ? `${shebang}${header}\n` : `${shebang}${header}\n\n${rest}`;
}

/** Every tracked file under root, repository-relative (git ls-files, never a tree walk). */
function trackedFiles(root) {
  const out = execFileSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.split('\0').filter((f) => f !== '');
}

/** The in-scope tracked files under root whose text lacks the header. */
function filesMissingHeader(root) {
  return trackedFiles(root).filter(
    (file) => inScope(file) && !hasHeader(fs.readFileSync(path.join(root, file), 'utf8'), file),
  );
}

/** The exclusion entries that no tracked file is under (a directory) or equal to (a file). */
function staleExclusions(root) {
  const tracked = trackedFiles(root);
  return [
    ...EXCLUDED_PREFIXES.filter((prefix) => !tracked.some((f) => f.startsWith(prefix))),
    ...EXCLUDED_FILES.filter((file) => !tracked.includes(file)),
  ];
}

function main(argv) {
  const root = process.cwd();
  const mode = argv[0];
  if (mode !== '--check' && mode !== '--fix') {
    process.stderr.write('usage: node scripts/license-headers.js --check | --fix\n');
    return 64;
  }
  const missing = filesMissingHeader(root);
  if (mode === '--fix') {
    for (const file of missing) {
      const abs = path.join(root, file);
      fs.writeFileSync(abs, withHeader(fs.readFileSync(abs, 'utf8'), file));
    }
    process.stdout.write(`license headers added to ${missing.length} file(s)\n`);
    return 0;
  }
  for (const file of missing) process.stdout.write(`${file}\n`);
  return missing.length === 0 ? 0 : 1;
}

module.exports = {
  COMMENT_MARKER,
  EXCLUDED_FILES,
  EXCLUDED_PREFIXES,
  filesMissingHeader,
  hasHeader,
  headerLines,
  inScope,
  staleExclusions,
  trackedFiles,
  withHeader,
};

if (require.main === module) process.exitCode = main(process.argv.slice(2));
