// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';

const root = join(__dirname, '..');

/** Every tracked path of a checkout, as git lists it. */
function trackedFiles(cwd: string): string[] {
  const listed = spawnSync('git', ['ls-files', '-z'], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 300_000,
  });
  expect(listed.status).toBe(0);
  return listed.stdout.split('\0').filter((name) => name !== '');
}

/** Markdown under these directories is test input, not documentation, and its links are not checked. */
const FIXTURE_DIRECTORY = /(^|\/)(fixtures|testdata)\//;

/**
 * The generated API reference of a jsii package. jsii-docgen writes it from upstream docstrings, so
 * its text holds bracket and parenthesis shapes that are not repository links, and it is several
 * megabytes. It is not link-checked, like yarn.lock in the scrub scan.
 */
const GENERATED_REFERENCE = /^packages\/[^/]+\/API\.md$/;

/** Whether a tracked path is a page whose links are checked. */
function isChecked(name: string): boolean {
  if (!name.endsWith('.md')) return false;
  return !FIXTURE_DIRECTORY.test(name) && !GENERATED_REFERENCE.test(name);
}

/** The Markdown files whose links are checked: every tracked page except fixtures, testdata and generated references. */
function docFiles(names: string[]): string[] {
  return names.filter(isChecked);
}

/** The tracked files, the directories that hold them, and a reader for the text of a Markdown file. */
interface Tree {
  readonly files: Set<string>;
  readonly dirs: Set<string>;
  readonly read: (name: string) => string;
}

function treeOf(names: string[], read: (name: string) => string): Tree {
  const dirs = new Set<string>(['.']);
  for (const name of names) {
    for (let dir = posix.dirname(name); dir !== '.'; dir = posix.dirname(dir)) dirs.add(dir);
  }
  return { files: new Set(names), dirs, read };
}

/** The lines of a text with the lines of fenced code blocks emptied, so nothing in a fence is read as a link or a heading. */
function proseLines(text: string): string[] {
  let fence: { readonly char: string; readonly length: number } | undefined;
  return text.split(/\r?\n/).map((line) => {
    if (fence === undefined) {
      const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      if (open === null) return line;
      fence = { char: open[1][0], length: open[1].length };
      return '';
    }
    const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
    if (close !== null && close[1][0] === fence.char && close[1].length >= fence.length) {
      fence = undefined;
    }
    return '';
  });
}

// The markup a heading can hold, as one alternation so that a code span is read before anything inside
// it: group 2 is the text of a code span, group 3 a link label, groups 4 and 5 an emphasis with its
// leading character. An underscore inside a code span is code text and never an emphasis marker.
const CODE_SPAN = /(`+)(.+?)\1/;
const LINK = /!?\[([^\]]*)\]\([^)]*\)/;
const TAG = /<[^>]+>/;
const EMPHASIS = /(^|[^\p{L}\p{N}])_+([^_]+?)_+(?=[^\p{L}\p{N}]|$)/u;
const HEADING_MARKUP = new RegExp(
  [CODE_SPAN, LINK, TAG, EMPHASIS].map((part) => part.source).join('|'),
  'gu',
);

/** What a heading renders as: code text kept as written, link labels kept, HTML tags and emphasis underscores dropped. */
function headingText(raw: string): string {
  const text = raw.replace(HEADING_MARKUP, (...groups: Array<string | undefined>) => {
    const [, , code, label, lead, inner] = groups;
    if (code !== undefined) return code;
    if (label !== undefined) return headingText(label);
    if (inner !== undefined) return `${lead ?? ''}${inner}`;
    return '';
  });
  return text.trim();
}

/** GitHub's heading id: lower case, every character except letters, digits, marks, `_` and `-` removed, spaces to hyphens. */
function slugOf(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, '')
    .replace(/ /g, '-');
}

/** Every fragment a link into this text can name: the heading ids (repeats get -1, -2, ...) and the id or name attributes. */
function anchorsOf(text: string): Set<string> {
  const anchors = new Set<string>();
  const seen = new Map<string, number>();
  const add = (heading: string): void => {
    const base = slugOf(headingText(heading));
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    anchors.add(count === 0 ? base : `${base}-${count}`);
  };
  const lines = proseLines(text);
  lines.forEach((line, index) => {
    const atx = /^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
    if (atx !== null) {
      if (atx[1] !== '') add(atx[1]);
      return;
    }
    const startsParagraph = index === 0 || lines[index - 1].trim() === '';
    const next = lines[index + 1];
    const isListItem = /^ {0,3}([-*+]|\d+[.)])[ \t]/.test(line);
    if (
      line.trim() !== '' &&
      startsParagraph &&
      !isListItem &&
      next !== undefined &&
      /^ {0,3}(=+|-+)[ \t]*$/.test(next)
    ) {
      add(line.trim());
    }
  });
  for (const attribute of lines.join('\n').matchAll(/\b(?:id|name)="([^"]+)"/g)) {
    anchors.add(attribute[1]);
  }
  return anchors;
}

interface Link {
  readonly line: number;
  readonly target: string;
}

/** The destination of the text inside `( )` of an inline link: an angle-bracket form or the first word, without a title. */
function destinationOf(inner: string): string | undefined {
  const trimmed = inner.trim();
  if (trimmed === '') return undefined;
  if (trimmed.startsWith('<')) {
    const close = trimmed.indexOf('>');
    return close < 0 ? undefined : trimmed.slice(1, close);
  }
  return trimmed.split(/\s+/)[0];
}

/** Every link target of a text, outside code: inline and image links, reference definitions, href and src attributes. */
function linksOf(text: string): Link[] {
  const links: Link[] = [];
  proseLines(text).forEach((raw, index) => {
    const line = raw.replace(/(?<!`)(`+)(?!`)(.*?[^`])\1(?!`)/g, (span) => ' '.repeat(span.length));
    const add = (target: string | undefined): void => {
      if (target !== undefined) links.push({ line: index + 1, target });
    };
    let from = 0;
    for (;;) {
      const at = line.indexOf('](', from);
      if (at < 0) break;
      const start = at + 2;
      let depth = 1;
      let end = start;
      for (; end < line.length && depth > 0; end++) {
        const char = line[end];
        if (char === '\\') end++;
        else if (char === '(') depth++;
        else if (char === ')') depth--;
      }
      if (depth === 0) add(destinationOf(line.slice(start, end - 1)));
      from = start;
    }
    // A footnote definition, `[^1]: text`, is not a link definition.
    const definition = /^ {0,3}\[(?!\^)[^\]]+\]:[ \t]*(<[^>]*>|\S+)/.exec(raw);
    if (definition !== null) add(definition[1].replace(/^<|>$/g, ''));
    for (const attribute of line.matchAll(/\b(?:href|src)="([^"]*)"/g)) add(attribute[1]);
  });
  return links;
}

const decode = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/** What is wrong with one relative link in one file, or undefined when it resolves. */
function linkProblem(file: string, target: string, tree: Tree): string | undefined {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) return undefined;
  const hash = target.indexOf('#');
  const fragment = hash < 0 ? '' : decode(target.slice(hash + 1));
  const path = (hash < 0 ? target : target.slice(0, hash)).split('?')[0];
  let resolved = file;
  if (path !== '') {
    const joined = path.startsWith('/')
      ? posix.normalize(decode(path).slice(1))
      : posix.join(posix.dirname(file), decode(path));
    const normal = posix.normalize(joined).replace(/\/$/, '');
    if (normal === '..' || normal.startsWith('../')) return 'points outside the repository';
    resolved = normal === '' ? '.' : normal;
  }
  const isFile = tree.files.has(resolved);
  if (!isFile && !tree.dirs.has(resolved)) return `no tracked file or directory at ${resolved}`;
  if (fragment === '') return undefined;
  if (!isFile) return `the anchor #${fragment} is on a directory`;
  if (resolved.endsWith('.md')) {
    return anchorsOf(tree.read(resolved)).has(fragment)
      ? undefined
      : `${resolved} has no heading or anchor #${fragment}`;
  }
  return /^L\d+(-L\d+)?$/.test(fragment)
    ? undefined
    : `the anchor #${fragment} is on ${resolved}, which is not Markdown`;
}

/** Every unresolved relative link of the given files, as `file:line: target: reason`. */
function linkProblems(tree: Tree, files: string[]): string[] {
  const problems: string[] = [];
  for (const file of files) {
    for (const { line, target } of linksOf(tree.read(file))) {
      const problem = linkProblem(file, target, tree);
      if (problem !== undefined) problems.push(`${file}:${line}: ${target}: ${problem}`);
    }
  }
  return problems;
}

describe('relative links in the docs', () => {
  const names = trackedFiles(root);
  const tree = treeOf(names, (name) => readFileSync(join(root, name), 'utf8'));
  const files = docFiles(names);

  test('every tracked Markdown page is checked, except the ones under fixtures and testdata', () => {
    const pages = [
      'README.md',
      'CONTRIBUTING.md',
      'RELEASE.md',
      'docs/rules.md',
      'adapters/README.md',
      'packages/cli/README.md',
      'smoke/README.md',
      'tools/parity/README.md',
      'tools/jsii-dry/README.md',
    ];
    for (const page of pages) expect(files).toContain(page);
    expect(files.some((name) => FIXTURE_DIRECTORY.test(name))).toBe(false);
    expect(names.some((name) => name.endsWith('.md') && FIXTURE_DIRECTORY.test(name))).toBe(true);
  });

  test('the generated API references are tracked and are not checked', () => {
    const references = ['packages/core/API.md', 'packages/cdk/API.md'];
    for (const reference of references) {
      expect(names).toContain(reference);
      expect(files).not.toContain(reference);
    }
  });

  test('every relative link resolves to a tracked file or directory and every #anchor to a heading in its target', () => {
    expect(linkProblems(tree, files)).toEqual([]);
  });

  describe('the docs index', () => {
    const readmePattern = /^(packages\/[^/]+|adapters|tools\/[^/]+|smoke)\/README\.md$/;

    /** The tracked README files of the packages, adapters, tools and smoke programs that `index` does not link. */
    function unlinked(index: string, tracked: string[]): string[] {
      const linked = new Set(
        linksOf(index).map(({ target }) =>
          posix.normalize(posix.join('docs', target.split('#')[0])),
        ),
      );
      return tracked.filter((name) => readmePattern.test(name) && !linked.has(name));
    }

    test('docs/README.md links every package, adapter, tool and smoke README', () => {
      expect(unlinked(tree.read('docs/README.md'), names)).toEqual([]);
    });

    test('docs/README.md links the measurement records', () => {
      const index = tree.read('docs/README.md');
      expect(linksOf(index).map(({ target }) => target)).toContain('measurements/README.md');
    });

    test('the index check reports a README that the index does not link', () => {
      // Planted control: an index with one known link removed yields exactly that path, and an index
      // with every link present yields nothing.
      const tracked = ['packages/core/README.md', 'smoke/README.md', 'tools/parity/README.md'];
      const core = '[a](../packages/core/README.md)';
      const smoke = '[b](../smoke/README.md)';
      const parity = '[c](../tools/parity/README.md#x)';
      expect(unlinked(`${core} ${smoke} ${parity}`, tracked)).toEqual([]);
      expect(unlinked(`${core} ${parity}`, tracked)).toEqual(['smoke/README.md']);
    });
  });

  test('heading ids follow the GitHub rules', () => {
    const slug = (heading: string): string => slugOf(headingText(heading));
    expect(slug('Install and `yarn` setup')).toBe('install-and-yarn-setup');
    expect(slug('A.B (c) & d')).toBe('ab-c--d');
    expect(slug('[Linked *text*](x.md) here')).toBe('linked-text-here');
    expect(slug('_emphasis_ and snake_case_name')).toBe('emphasis-and-snake_case_name');
    expect(slug('`__init__` x')).toBe('__init__-x');
    expect(slug('`<T>` and _x_')).toBe('t-and-x');
  });

  describe('the checker', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'docs-links-'));
    afterAll(() => rmSync(scratch, { recursive: true, force: true }));

    // One line per branch of the parser. A line with a problem names the text its report must contain;
    // a line without one must pass. The files live only in the scratch directory, so the case reads
    // nothing from the repository.
    type Planted = [line: string, problem?: string];
    const planted: Planted[] = [
      ['# Planted'],
      [''],
      ['[ok](planted-target.md#target-page) and [ok](#planted)'],
      ['[x](no-such-page.md)', 'docs/no-such-page.md'],
      ['[x](planted-target.md#no-such-heading)', '#no-such-heading'],
      ['[x](#nowhere)', '#nowhere'],
      ['[ok](https://example.com/no-such.md) and `[ok](no-such-code.md)`'],
      [''],
      ['## Same'],
      ['## Same'],
      ['[ok](#same) [ok](#same-1) [x](#same-2)', '#same-2'],
      [''],
      ['```'],
      ['[ok](no-such-fence.md)'],
      ['```'],
      ['[ok](../data), [ok](../data/notes.txt#L2)'],
      ['[x](../data/no-such.txt)', 'data/no-such.txt'],
      ['[x](../data/notes.txt#top)', 'not Markdown'],
      ['[ok]: planted-target.md#target-page'],
      ['[x]: no-such-ref.md', 'docs/no-such-ref.md'],
      ['[^1]: A footnote is not a link definition.'],
      ['<a href="planted-target.md#html-anchor">ok</a>'],
      ['<img src="no-such-image.png">', 'docs/no-such-image.png'],
      ['[ok](<planted-target.md#target-page> "title")'],
      ['[x](<no such file.md>)', 'docs/no such file.md'],
      ['[ok](planted-target.md#setext-heading) [ok](planted-target.md#named-anchor)'],
      ['[ok](/data/notes.txt)'],
      ['[x](/no-such-root.txt)', 'no-such-root.txt'],
      ['[x](../../elsewhere.md)', 'outside the repository'],
      ['[ok](planted%2Dtarget.md#%5F%5Finit%5F%5F-options)'],
      ['[x](no%2Dsuch.md)', 'docs/no-such.md'],
      ['[ok](planted-target.md#__init__-options)'],
      ['[x](planted-target.md#init-options)', '#init-options'],
      [''],
    ];
    const plantedFiles: Record<string, string> = {
      'docs/planted.md': planted.map(([line]) => line).join('\n'),
      'docs/planted-target.md': [
        '# Target page',
        '',
        'Setext heading',
        '--------------',
        '',
        '<a id="html-anchor"></a>',
        '<a name="named-anchor"></a>',
        '',
        '## `__init__` options',
        '',
      ].join('\n'),
      'data/notes.txt': 'one\ntwo\n',
    };

    test('reports each planted broken link by file and line and passes the valid ones', () => {
      for (const [name, text] of Object.entries(plantedFiles)) {
        mkdirSync(join(scratch, posix.dirname(name)), { recursive: true });
        writeFileSync(join(scratch, name), text);
      }
      const plantedTree = treeOf(Object.keys(plantedFiles), (name) =>
        readFileSync(join(scratch, name), 'utf8'),
      );
      const expected = planted.flatMap(([, problem], index) =>
        problem === undefined ? [] : [{ at: `docs/planted.md:${index + 1}`, problem }],
      );
      expect(expected).toHaveLength(13);
      const problems = linkProblems(plantedTree, ['docs/planted.md']);
      const reported = problems.map((problem) => problem.split(': ')[0]);
      expect(reported).toEqual(expected.map(({ at }) => at));
      expected.forEach(({ problem }, index) => expect(problems[index]).toContain(problem));
    });
  });
});
