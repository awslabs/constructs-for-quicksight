// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { spawnBash } from './support/bash';
import {
  fencesOf,
  flat,
  headingsOf,
  inOneSentence,
  itemOf,
  missingPhrases,
  namedItemsOf,
  proseOf,
  sectionOf,
  sentencesOf,
  subsectionOf,
} from './support/markdown';
import {
  ADAPTER_PYPROJECT,
  adapterIdentity,
  adapterIdentityOf,
  buildRequirements,
  normalizeProjectName,
  projectDependencies,
} from './support/pyproject';
import {
  gitBlobId,
  V1_ADAPTER_PYPROJECT_BLOB,
  V1_ADAPTER_PYPROJECT_TEXT,
  V1_COMMIT,
} from './support/v1-adapter';
import { environmentOf, needsOf } from './support/workflow-jobs';

const repoRoot = join(__dirname, '..');
const read = (path: string): string => readFileSync(join(repoRoot, path), 'utf8');

/** A pip install command, as `pip install`, `pip3 install`, `python3 -m pip install` or `uv pip install` spell it. */
const PIP_INSTALL = /\bpip3?\s+install\b/;

/** The attributes of one XML element, `name="value"` or `name='value'`, in any order and with any other attribute beside them. */
const attributesOf = (element: string): Map<string, string> =>
  new Map(
    [...element.matchAll(/([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(
      (match): [string, string] => [match[1], match[2] ?? match[3]],
    ),
  );

/**
 * What is wrong with a nuget.config of the install page, one text per problem. By default NuGet searches every configured source for
 * a package it downloads, so a directory added beside nuget.org leaves it open which source serves a name that someone else may have
 * published on nuget.org, and Cfq.Cdk depends on Cfq.Core by name. The config is safe when it clears the sources of the machine, maps
 * `Cfq.*` to the directories of the packages alone (a source that is a URL maps no name of Cfq), and leaves every other name to the
 * sources that are URLs.
 *
 * The reader cuts every `packageSources` block and every `packageSourceMapping` block out of the text, with its comments left out,
 * and reads only what stands in them: an `<add>` of another block (a setting such as `globalPackagesFolder`) is no source. A config
 * that holds more than one block of either kind is a problem of its own, and all the blocks are read, so that a source or a mapping
 * that a second block adds is checked as the first one's are. Each `<add>` is read by its attributes, in any order, in either kind
 * of quotes and with any other attribute beside them, and one that has no key or no value is a problem of its own, so that a source
 * that cannot be read is never skipped. A key that the mapping names and the sources do not is a problem as well, since NuGet
 * ignores it and its patterns are then checked by nothing else.
 */
const nugetConfigProblems = (config: string): string[] => {
  const problems: string[] = [];
  let text = config;
  for (let previous = ''; previous !== text;) {
    previous = text;
    text = text.replace(/<!--[\s\S]*?-->/g, '');
  }
  const blocksOfElement = (name: string): string[] => {
    const element = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'g');
    return [...text.matchAll(element)].map((found) => found[1]);
  };
  const sourcesBlocks = blocksOfElement('packageSources');
  const mappingBlocks = blocksOfElement('packageSourceMapping');
  for (const [name, blocks] of [
    ['packageSources', sourcesBlocks],
    ['packageSourceMapping', mappingBlocks],
  ] as const) {
    if (blocks.length > 1) {
      problems.push(`the config has ${blocks.length} ${name} blocks and must have one`);
    }
  }
  if (
    sourcesBlocks.length === 0 ||
    !sourcesBlocks.every((block) => /^\s*<clear\s*\/>/.test(block))
  ) {
    problems.push(
      'packageSources does not start with <clear />, so a source of the machine stays enabled',
    );
  }
  const sources = new Map<string, string>();
  for (const [element] of sourcesBlocks.join('\n').matchAll(/<add\b[^>]*>/g)) {
    const attributes = attributesOf(element);
    const key = attributes.get('key');
    const value = attributes.get('value');
    if (key === undefined || key === '' || value === undefined || value === '') {
      problems.push(`the source ${element} cannot be read: it has no key or no value in quotes`);
    } else {
      sources.set(key, value);
    }
  }
  const mapped = new Map<string, string[]>();
  const mappings = mappingBlocks
    .join('\n')
    .matchAll(/<packageSource\b([^>]*?)(?:\/>|>([\s\S]*?)<\/packageSource>)/g);
  for (const [, opening, body] of mappings) {
    const key = attributesOf(opening).get('key');
    if (key === undefined || key === '') {
      problems.push(
        `a packageSource of the mapping has no key in quotes: <packageSource${opening}>`,
      );
      continue;
    }
    const patterns = mapped.get(key) ?? [];
    for (const [element] of (body ?? '').matchAll(/<package\b[^>]*>/g)) {
      const pattern = attributesOf(element).get('pattern');
      if (pattern === undefined || pattern === '') {
        problems.push(`the mapping of ${key} has a package element with no pattern: ${element}`);
      } else {
        patterns.push(pattern);
      }
    }
    mapped.set(key, patterns);
  }
  if (sources.size === 0) problems.push('no source is listed');
  if (mappingBlocks.length === 0 || mapped.size === 0) {
    problems.push('there is no packageSourceMapping');
  }
  for (const [key, value] of sources) {
    const patterns = mapped.get(key);
    if (patterns === undefined) {
      problems.push(`the source ${key} has no mapping`);
    } else if (/^https?:\/\//.test(value)) {
      if (patterns.some((pattern) => /^cfq/i.test(pattern))) {
        problems.push(`the source ${key} is a URL and maps ${patterns.join(', ')}`);
      }
    } else if (patterns.join(',') !== 'Cfq.*') {
      problems.push(`the directory ${key} maps ${patterns.join(', ')} and not Cfq.*`);
    }
  }
  for (const key of mapped.keys()) {
    if (!sources.has(key)) problems.push(`the mapping of ${key} names no source`);
  }
  return problems;
};

/** What these tests read of a package.json: its name and version, its peer dependencies, its repository, the Python distribution name and the NuGet package id. */
interface PackageManifest {
  readonly name: string;
  readonly version: string;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly repository: { readonly url: string };
  readonly jsii: {
    readonly targets: {
      readonly python: { readonly distName: string };
      readonly dotnet: { readonly packageId: string };
    };
  };
}

/** One step of a job of release.yml as these tests read it: its name, the action it uses or the commands it runs. */
interface ReleaseStep {
  readonly name?: string;
  readonly uses?: string;
  readonly run?: string;
}

/** One job of release.yml as these tests read it: the environment it waits on, the jobs it needs, where it runs and what it hands on. */
interface ReleaseJob {
  /** A name, or an object with a `name:` (the form that also takes a `url:`): both make the job wait on that environment. */
  readonly environment?: string | { readonly name: string };
  readonly needs?: string | readonly string[];
  /** The container that the steps run in: its image, or an object that names the image. A job with none runs on the runner. */
  readonly container?: string | { readonly image: string };
  readonly outputs?: Readonly<Record<string, string>>;
  readonly steps?: readonly ReleaseStep[];
}

/** What these tests read of release.yml: when it runs, and its jobs with the environment each one waits on and the jobs it needs. */
interface ReleaseWorkflow {
  readonly on: {
    readonly push: { readonly tags: readonly string[] };
    readonly workflow_dispatch: { readonly inputs: Readonly<Record<string, unknown>> };
  };
  readonly jobs: Readonly<Record<string, ReleaseJob>>;
}

/** The image of the container that a job runs in, or `undefined` for a job that runs on the runner itself. */
const imageOf = (job: ReleaseJob): string | undefined =>
  typeof job.container === 'string' ? job.container : job.container?.image;

/** The commands of the run steps of a job, one step after the other. */
const runsOf = (job: ReleaseJob): string =>
  (job.steps ?? []).map((step) => step.run ?? '').join('\n');

/** The numbers that the page writes out as words when it states a count that the workflow has, for example how often a read is repeated. */
const NUMBER_WORDS: Readonly<Partial<Record<number, string>>> = {
  4: 'four',
  5: 'five',
  20: 'twenty',
};

/** The word for a count. A count that the table lacks stops here and names the table, so that it is never read as a phrase that RELEASE.md lacks. */
const wordFor = (count: number): string => {
  const word = NUMBER_WORDS[count];
  if (word === undefined) {
    throw new Error(
      `NUMBER_WORDS has no word for ${String(count)}: add it to the table of the tests`,
    );
  }
  return word;
};

/**
 * How the release step reads the published Release back: how many times it asks whether GitHub reports the Release as immutable
 * and how many seconds it waits between two asks, read from the loop that does it. `undefined` when the script has no such loop, or
 * when the loop stops at another count than the list it runs over holds.
 */
function immutableReadOf(script: string): { attempts: number; pause: number } | undefined {
  const found =
    /immutable=""\nfor attempt in ([0-9 ]+); do[\s\S]*?\[ "\$\{attempt\}" -lt (\d+) \]; then sleep (\d+); fi/.exec(
      script,
    );
  if (found === null) return undefined;
  const attempts = found[1].trim().split(/\s+/).length;
  return Number(found[2]) === attempts ? { attempts, pause: Number(found[3]) } : undefined;
}

/**
 * What the publishing edit of `github-release` does, read from the script of the job (`undefined` when the script has no edit).
 * `setsTagTitleNotes`: the `publish=(...)` array holds the draft flag, the tag, the title and the file of the notes, and the edit
 * passes the array on. `notesFromSums`: the file of the notes is written from `SHA256SUMS`, the file of this run. `oneEdit`: the
 * script makes one edit, so every run that publishes sets those fields. `tagReadLast`: the tag is read as the last call before the
 * edit, with nothing between the read and the edit but the comparison, and the comparison ends the job (`exit 1`) before the edit
 * when the tag names another commit than the one that was built. The comparison is the first `if` after the read, and its own `fi`
 * is the last line before the edit, so that a call in a second guard after it, which the first `fi` does not close, is none of it.
 * The comparison has one branch and no `else` or `elif` of its own: a second branch is a path to the edit that the `exit 1` before
 * the `fi` does not end, and a call in an `elif` is a call between the read and the edit.
 *
 * An edit is what `editsOf` counts in a command of the script: `gh release edit`, with any flags of
 * `gh release` before `edit`, and a method flag (`-X`, `--method`, `--request`) whose value reads
 * PATCH in any case or holds an expansion, since the shell may fill in PATCH. Method flags are
 * read in every command, so a function or a variable that stands for gh counts too; the capital -X
 * of ssh, rsync, tar and ls is none where the command has no word gh or curl. The text that eval
 * or a shell given -c runs is read again as a script, and so is a here-document given to a shell
 * that has no -c; the body of any other here-document is skipped up to its delimiter. The first
 * line that starts an edit is the publishing edit, and a command that holds two edits holds two.
 * The script is read as the shell reads it: a backslash at the end of a line joins the next one,
 * unless an unquoted comment comes first and ends the line, and a comment line and a blank line
 * are left out.
 */
interface PublishEdit {
  readonly setsTagTitleNotes: boolean;
  readonly notesFromSums: boolean;
  readonly oneEdit: boolean;
  readonly tagReadLast: boolean;
}

/**
 * The index of the line that closes the `if` that the first line of `lines` opens, or -1 when none does, or when that `if` has a
 * second branch of its own. Each line that starts an `if` opens one (a whole `if ...; fi` on one line opens none) and each `fi`
 * closes the innermost, so an `if` inside the branch is closed by its own `fi`, and an `else` or `elif` of that inner `if` is none
 * of the comparison's. An `else` or `elif` at the depth of the comparison itself ends the search with -1.
 */
function closingOf(lines: readonly string[]): number {
  let depth = 0;
  for (let at = 0; at < lines.length; at += 1) {
    if (/^if\s/.test(lines[at]) && !/;\s*fi$/.test(lines[at])) {
      depth += 1;
    } else if (depth === 1 && /^(else|elif)(\s|$)/.test(lines[at])) {
      return -1;
    } else if (lines[at] === 'fi') {
      depth -= 1;
      if (depth === 0) return at;
    }
  }
  return -1;
}

/**
 * A word of a shell command as the shell reads it: what is left when the quotes and the
 * backslashes are taken out, with a command substitution as it is written, and whether it holds an
 * expansion (a `$` or a backtick that is neither in single quotes nor escaped), so that its value
 * is known only when the shell runs.
 */
interface ShellWord {
  readonly text: string;
  readonly expands: boolean;
}

/**
 * A command of a script as its words, the text of each here-document that it is given, and the
 * offset of its first word in the script.
 */
interface ShellCommand {
  readonly words: readonly ShellWord[];
  readonly fed: readonly string[];
  readonly at: number;
}

/**
 * The commands of a script. A command ends at `;`, `&`, `|`, a newline or a parenthesis, and the
 * commands of a command substitution (`$(...)` or backticks) are read as commands of their own. A
 * word ends at a blank, at one of those characters, at `<` or at `>`, and its quotes and
 * backslashes are read as the shell reads them, except that `$'...'` is read as a `$` and a
 * single-quoted word. The elements of `name=(...)` and `name+=(...)` are one command, over lines. A
 * `#` where a word could start begins a comment. The body of a here-document, from the line after
 * its `<<` up to the line that is its delimiter, is no command and holds no quote: it is kept as
 * text with the command that is given it, and no substitution in it is read; a `<<` with no such
 * line after it is no here-document, and the lines stay commands. This is a reader and no parser:
 * it throws when a quote never closes, and it does not check that a substitution or a parenthesis
 * does.
 */
function commandsOf(text: string): ShellCommand[] {
  const commands: ShellCommand[] = [];
  // The here-documents that the line so far has opened: the delimiter, whether `<<-` strips the
  // tabs before it, and the texts that the command they are given to has.
  const opened: { delimiter: string; tabs: boolean; into: string[] }[] = [];
  let pos = 0;

  // The word that starts at `pos`. A command substitution inside it is read on the spot, and its
  // commands are added before the command that holds the word. The word keeps the substitution as
  // it is written, so that `-X"$(cmd)"` is a flag with a value.
  function readWord(closing: string): ShellWord {
    let word = '';
    let expands = false;
    let inDouble = false;
    while (pos < text.length) {
      const char = text.charAt(pos);
      if (!inDouble && (/[\s;&|<>()]/.test(char) || char === closing)) {
        // A `(` right after `name=` or `name+=` opens an array, whose elements are a command.
        if (char === '(' && /^[A-Za-z_]\w*\+?=$/.test(word)) {
          pos += 1;
          readList(')', true);
        }
        break;
      }
      if (char === '\\') {
        // Outside double quotes a backslash takes itself out and keeps the next character as it is.
        // Inside, it does that only before a character that the shell escapes there. A backslash
        // and a newline are both taken out: the line goes on.
        const next = text.charAt(pos + 1);
        const escapes = !inDouble || '$`"\\'.includes(next);
        if (next !== '\n') word += escapes ? next : char + next;
        pos += 2;
      } else if (char === "'" && !inDouble) {
        const close = text.indexOf("'", pos + 1);
        if (close < 0) throw new Error('A single quote never closes.');
        word += text.slice(pos + 1, close);
        pos = close + 1;
      } else if (char === '"') {
        inDouble = !inDouble;
        pos += 1;
      } else if (char === '$' && text.charAt(pos + 1) === '(') {
        const from = pos;
        expands = true;
        pos += 2;
        readList(')', false);
        word += text.slice(from, pos);
      } else if (char === '`') {
        const from = pos;
        expands = true;
        pos += 1;
        readList('`', false);
        word += text.slice(from, pos);
      } else {
        if (char === '$') expands = true;
        word += char;
        pos += 1;
      }
    }
    if (inDouble) throw new Error('A double quote never closes.');
    return { text: word, expands };
  }

  // The bodies of the here-documents that the line which ends at `pos` has opened. Each runs up to
  // a line that is its delimiter, and is handed to the command that opened it. Where no line is
  // the delimiter, the `<<` was no here-document (`$((1 << 2))`), and the lines stay commands.
  function takeBodies(): void {
    for (const { delimiter, tabs, into } of opened.splice(0)) {
      let end = pos;
      while (end < text.length) {
        const next = text.indexOf('\n', end);
        const stop = next < 0 ? text.length : next;
        const line = text.slice(end, stop);
        if ((tabs ? line.replace(/^\t+/, '') : line) === delimiter) {
          into.push(text.slice(pos, end));
          pos = Math.min(stop + 1, text.length);
          break;
        }
        end = stop + 1;
      }
    }
  }

  // The commands up to the character `closing` (`)` or a backtick), or up to the end of the text.
  // With `array`, the list is the elements of an array assignment: one command, over lines.
  function readList(closing: string, array: boolean): void {
    let words: ShellWord[] = [];
    let fed: string[] = [];
    let start = 0;
    let depth = 0;
    const flush = (): void => {
      if (words.length > 0) commands.push({ words, fed, at: start });
      words = [];
      fed = [];
    };
    while (pos < text.length) {
      const char = text.charAt(pos);
      if (char === '`' && closing === '`') {
        pos += 1;
        break;
      } else if (char === ')' && depth === 0 && closing === ')') {
        pos += 1;
        break;
      } else if (char === '(' || char === ')') {
        pos += 1;
        flush();
        depth = Math.max(0, depth + (char === '(' ? 1 : -1));
      } else if (char === '\n' && !array) {
        pos += 1;
        flush();
        takeBodies();
      } else if (';&|'.includes(char)) {
        pos += 1;
        if (!array) flush();
      } else if (text.startsWith('<<<', pos)) {
        pos += 3;
      } else if (text.startsWith('<<', pos)) {
        pos += 2;
        const tabs = text.charAt(pos) === '-';
        if (tabs) pos += 1;
        while (pos < text.length && ' \t'.includes(text.charAt(pos))) pos += 1;
        const delimiter = readWord(closing).text;
        if (delimiter !== '') opened.push({ delimiter, tabs, into: fed });
      } else if (/\s/.test(char) || char === '<' || char === '>') {
        pos += 1;
      } else if (char === '#') {
        while (pos < text.length && text.charAt(pos) !== '\n') pos += 1;
      } else {
        if (words.length === 0) start = pos;
        words.push(readWord(closing));
      }
    }
    flush();
  }

  readList('', false);
  return commands;
}

/**
 * The value that a flag word gives to the method of a request, or `undefined` for a word that is no
 * method flag. The flags are `--method` and `--request`, with the value after an equals sign or in
 * the next word, and, when `short` is true, `-X`, alone or last in a cluster of short flags
 * (`-iX`), with the value attached (`-XPATCH`, `-X=PATCH`) or in the next word. The empty string
 * says that the value is the next word, and an equals sign with nothing after it says the same.
 * The flags are case sensitive, as gh and curl take them. A short flag before the X that takes a
 * value of its own (`curl -oX file`) is not told apart. Both can count an edit too many.
 */
function methodFlagValue(word: string, short: boolean): string | undefined {
  const long = /^--(?:method|request)(?:=([\s\S]*))?$/.exec(word);
  if (long !== null) return long[1] ?? '';
  return short ? /^-[A-Za-z]*?X=?([\s\S]*)$/.exec(word)?.[1] : undefined;
}

/**
 * Whether the words after `gh` make `gh release edit`: `edit` is the subcommand of `release`, after
 * the flags of `release`, of which `-R` and `--repo` take the next word as their value.
 */
function releaseEditIn(args: readonly ShellWord[]): boolean {
  if (args[0]?.text !== 'release') return false;
  let at = 1;
  while (args[at]?.text.startsWith('-')) {
    at += /^(?:-R|--repo)$/.test(args[at].text) ? 2 : 1;
  }
  return args[at]?.text === 'edit';
}

/** The programs that take a capital -X for something other than the method of a request. */
const TAKE_X_ELSEWHERE = ['ssh', 'rsync', 'tar', 'ls'];

/** The shells whose `-c` word, and whose here-documents, are read as a script. */
const SHELLS = ['sh', 'bash', 'dash', 'zsh', 'ksh', 'ash'];

/** The flag of a shell that takes its script from the next word: `-c`, alone or in a cluster. */
const SCRIPT_FLAG = /^-[A-Za-z]*c[A-Za-z]*$/;

/** Whether a word is one of the programs, by its name with the directory taken off. */
const isProgram = (word: ShellWord, names: readonly string[]): boolean =>
  names.includes(word.text.slice(word.text.lastIndexOf('/') + 1));

/**
 * The edits that the words of one command make. `gh release edit` is one edit, with any flags of
 * `gh release` between `release` and `edit` (`-R x`, `--repo x`, `--repo=x`). A method flag is one
 * when its value reads PATCH in any case or holds an expansion, since the shell may fill in PATCH
 * there. Method flags count in every command, so a function or a variable that stands for gh
 * counts; the capital -X of the programs that take it for something else (`ssh -X "${host}"`,
 * `rsync -aX "${src}/"`, `tar -X "${excludes}"`, `ls -X "${dir}"`) is no method, unless the
 * command has a word gh or curl.
 */
function wordEditsOf(words: readonly ShellWord[]): number {
  const call = words.findIndex((word) => isProgram(word, ['gh', 'curl']));
  const gh = call >= 0 && isProgram(words[call], ['gh']);
  const elsewhere = call < 0 && words.some((word) => isProgram(word, TAKE_X_ELSEWHERE));
  let edits = gh && releaseEditIn(words.slice(call + 1)) ? 1 : 0;
  words.forEach((flag, at) => {
    const attached = methodFlagValue(flag.text, !elsewhere);
    if (attached === undefined) return;
    const method = attached === '' ? words[at + 1] : { text: attached, expands: flag.expands };
    if (method === undefined) return;
    if (/^patch$/i.test(method.text) || method.expands) edits += 1;
  });
  return edits;
}

/** The edits of a script that is given as text: those of its commands, added up. */
function editsInScript(script: string): number {
  return commandsOf(script).reduce((total, command) => total + editsOf(command), 0);
}

/**
 * How many edits of a Release a command makes. When the command is `eval`, the words that it is
 * given are run as a script, and that is all it does. Any other command makes the edits of its
 * words (see `wordEditsOf`) and those of the scripts that it runs: the word after the `-c` of a
 * shell, or, when it has a shell word and no `-c`, each here-document that it is given.
 */
function editsOf({ words, fed }: ShellCommand): number {
  const nameAt = words.findIndex((word) => !/^[A-Za-z_]\w*=/.test(word.text));
  if (words[nameAt]?.text === 'eval') {
    const given = words.slice(nameAt + 1).map((word) => word.text);
    return editsInScript(given.join(' '));
  }
  const shell = words.findIndex((word) => isProgram(word, SHELLS));
  let scripts: string[] = [];
  if (shell >= 0) {
    const flag = words.findIndex((word, at) => at > shell && SCRIPT_FLAG.test(word.text));
    scripts = flag < 0 ? [...fed] : words.slice(flag + 1, flag + 2).map((word) => word.text);
  }
  return scripts.reduce((total, script) => total + editsInScript(script), wordEditsOf(words));
}

/** Whether a line ends in a backslash that the shell takes as a continuation: an odd number. */
const continues = (line: string): boolean => (/\\+$/.exec(line)?.[0].length ?? 0) % 2 === 1;

/**
 * The line without its comment: what stands before the first `#` that starts the line or follows a
 * blank or one of `;&|<>()` outside quotes, where `commandsOf` ends a word too. An escaped blank,
 * and the `)` that ends a command substitution, are not told apart from the ones that end a word.
 * Quotes are followed within the line only.
 */
function withoutComment(line: string): string {
  let quote = '';
  for (let at = 0; at < line.length; at += 1) {
    const char = line.charAt(at);
    if (char === '\\' && quote !== "'") {
      at += 1;
    } else if (quote !== '') {
      if (char === quote) quote = '';
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (char === '#' && (at === 0 || /[\s;&|<>()]/.test(line.charAt(at - 1)))) {
      return line.slice(0, at);
    }
  }
  return line;
}

/**
 * The lines of a script as the shell reads them: a line that ends in a backslash is joined to the
 * next one, unless a comment comes before the backslash (a comment ends at the end of its line,
 * whether it stands on a line of its own or after code), each line is trimmed, and a comment line
 * and a blank line are left out, since neither is a command. Lines are read before quotes and
 * here-documents are, so in a quoted string or a here-document body that runs over several lines a
 * line that starts with `#`, or is blank, is left out and each line is trimmed, and in a
 * single-quoted string a trailing backslash joins; the shell does none of that.
 */
function logicalLinesOf(script: string): string[] {
  const lines: string[] = [];
  let open = '';
  for (const physical of script.split('\n')) {
    const line = open + physical;
    const text = line.trim();
    if (continues(withoutComment(line))) {
      open = line.slice(0, -1);
    } else {
      open = '';
      if (text !== '' && !text.startsWith('#')) lines.push(text);
    }
  }
  if (open.trim() !== '') lines.push(open.trim());
  return lines;
}

/** The edits of the commands that start in each of `lines`, read as one script. */
function editsByLine(lines: readonly string[]): number[] {
  const text = lines.join('\n');
  const edits = lines.map(() => 0);
  for (const command of commandsOf(text)) {
    const count = editsOf(command);
    if (count > 0) edits[text.slice(0, command.at).split('\n').length - 1] += count;
  }
  return edits;
}

function publishEditOf(script: string): PublishEdit | undefined {
  // A comment line and a blank line are no command, whatever a comment names, so they are left out
  // before any index is read.
  const lines = logicalLinesOf(script);
  const edits = editsByLine(lines);
  const editAt = edits.findIndex((count) => count > 0);
  if (editAt < 0) return undefined;
  const publish = lines.find((line) => line.startsWith('publish=(')) ?? '';
  const tagRead = 'now="$(gh api "repos/${GH_REPO}/commits/refs/tags/${TAG}" --jq .sha)"';
  const readAt = lines.slice(0, editAt).lastIndexOf(tagRead);
  const between = readAt < 0 ? [] : lines.slice(readAt + 1, editAt);
  const last = between.length - 1;
  return {
    setsTagTitleNotes:
      ['-F draft=false', '-f tag_name="${TAG}"', '-f name="${TAG}"', '-F body=@"${notes}"'].every(
        (field) => publish.includes(field),
      ) && lines[editAt].includes('"${publish[@]}"'),
    notesFromSums: lines.some(
      (line, at) => line === "sed 's/^/    /' SHA256SUMS" && lines[at + 1] === '} > "${notes}"',
    ),
    oneEdit: edits.reduce((total, count) => total + count, 0) === 1,
    tagReadLast:
      readAt >= 0 &&
      last >= 2 &&
      between[0] === 'if [ "${now}" != "${SHA}" ]; then' &&
      closingOf(between) === last &&
      between[last - 1] === 'exit 1',
  };
}

/**
 * A read of a secret in any spelling that GitHub accepts: `secrets.X`, `secrets['X']`, `toJSON(secrets)`, and the `secrets` key of a
 * job (`secrets: inherit`). The names of the contexts are not case sensitive.
 */
const READS_SECRETS = /\bsecrets\b/i;

/** Every job that waits on an environment, as [job, environment]: the jobs of a workflow whose approval a person gives. */
const jobsWaitingOnAnEnvironment = (jobs: ReleaseWorkflow['jobs']): [string, string][] =>
  Object.entries(jobs).flatMap(([id, job]): [string, string][] => {
    const name = environmentOf(job);
    return name === undefined ? [] : [[id, name]];
  });

const manifestOf = (pkg: string): PackageManifest =>
  JSON.parse(read(`packages/${pkg}/package.json`)) as PackageManifest;

/**
 * True when `.projenrc.ts` sets the version: the one line `const VERSION = '<version>';`, whose
 * value `yarn projen` writes into the package.json of both packages. The number that stands
 * anywhere else in the file (a comment, the floor of a peer dependency such as `@cfq/core@^1.0.0`)
 * sets nothing, so it is not read, and a commented-out line is none.
 */
const projenrcSetsVersion = (source: string, version: string): boolean => {
  const declared = [...source.matchAll(/^const VERSION = '([^']*)';$/gm)].map((found) => found[1]);
  return declared.length === 1 && declared[0] === version;
};

/**
 * True when both texts stand in `text` and `later` stands after `earlier`. `indexOf` answers -1
 * for a text that is not there, and every position is above -1, so a bare comparison of the two
 * passes when `earlier` is missing: an item that is renumbered would turn the check into a
 * vacuous one.
 */
const standsAfter = (text: string, later: string, earlier: string): boolean => {
  const first = text.indexOf(earlier);
  return first >= 0 && text.indexOf(later) > first;
};

/**
 * The `owner/name` of the GitHub repository that a package.json names as its repository, as the `gh api repos/<owner>/<name>` calls
 * and the addresses of the release assets in the pages write it. The field holds a URL. `new URL` throws on an scp-style address
 * (`git@github.com:owner/name.git` gives "Invalid URL"), and it reads `ssh://`, `git://` and `git+https://` forms as well as
 * `https://`, with or without the `.git`, so each of those gives the same slug. `github:owner/name` has no host. Every address that
 * the tests build from the slug is a github.com address, so a URL of another host, and a path that is not `owner/name`, are errors
 * that name the field, and no slug that would build a wrong address.
 */
const repositorySlugOf = (url: string): string => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(
      `The repository url "${url}" is no URL (an scp-style address is none): use https://github.com/<owner>/<name>.git`,
    );
  }
  const slug = parsed.pathname.replace(/^\//, '').replace(/\.git$/, '');
  if (parsed.hostname !== 'github.com' || !/^[^/]+\/[^/]+$/.test(slug)) {
    throw new Error(
      `The repository url "${url}" is not the URL of a repository on github.com: https://github.com/<owner>/<name>.git`,
    );
  }
  return slug;
};

/** The `owner/name` of the GitHub repository that the packages name as theirs. */
const repositorySlug = (): string => repositorySlugOf(manifestOf('core').repository.url);

/** A distribution name in the form a wheel file name carries: lower case, with `_` for each run of `-`, `_` and `.`. */
const wheelName = (distribution: string): string =>
  distribution.toLowerCase().replace(/[-_.]+/g, '_');

/** The distribution names of the three Python packages in the order the pages list them: core, cdk, the adapter. */
const pythonDistributions = (): [string, string, string] => [
  manifestOf('core').jsii.targets.python.distName,
  manifestOf('cdk').jsii.targets.python.distName,
  adapterIdentity().name,
];

/** The NuGet package ids of the two .NET packages, core first, as the packages spell them: `Cfq.Core` and `Cfq.Cdk`. */
const dotnetPackageIds = (): [string, string] => [
  manifestOf('core').jsii.targets.dotnet.packageId,
  manifestOf('cdk').jsii.targets.dotnet.packageId,
];

/**
 * Whether the two Python packages that the install page lists beside the core wheel depend on the core package by name: the CDK
 * package, when it lists the core package (`@cfq/core`) among its peer dependencies, which jsii hands to the Python package as a
 * requirement of the core distribution, and the adapter, when the `dependencies` of its pyproject.toml name the core distribution
 * (in any spelling of the name that an installer reads as the same). The claims of RELEASE.md and of the install page say that both
 * do, and this reads the packages that they say it of.
 */
const dependOnCore = (
  cdk: PackageManifest,
  corePackage: string,
  adapterPyproject: string,
  coreDistribution: string,
): { cdk: boolean; adapter: boolean } => ({
  cdk: Object.keys(cdk.peerDependencies ?? {}).includes(corePackage),
  adapter: projectDependencies(adapterPyproject).some(
    (need) => normalizeProjectName(need.name) === normalizeProjectName(coreDistribution),
  ),
});

/** The three names as a sentence writes them: "`cfq-core`, `cfq-cdk` and `cfq-sqlalchemy`", from the packages and not from the page. */
const namesOfThree = (): string => {
  const [core, cdk, adapter] = pythonDistributions();
  return `\`${core}\`, \`${cdk}\` and \`${adapter}\``;
};

/** A dependency that the Requirements table of the install page gives a range for, and the packages whose `peerDependencies` the row names, each of which declares it. */
type PeerRow = readonly [dependency: string, packages: readonly PackageManifest[]];

/**
 * The packages that declare each dependency of the Requirements table as a peer dependency, by name
 * and in the order of the manifests under packages/ (the order of their directories). The rows that
 * `requirementProblems` reads are held to this list, so a package that stops declaring a dependency
 * and a package that starts to declare one are each reported by name, until the list is changed
 * together with the page and the changelog.
 */
const PINNED_DECLARERS: Readonly<Record<string, readonly string[]>> = {
  constructs: ['@cfq/cdk', '@cfq/cli', '@cfq/core'],
  'aws-cdk-lib': ['@cfq/cdk'],
};

/**
 * The ranges that the Requirements table of a page gives for a dependency, one for each row whose first cell is that dependency in a code
 * span: the first code span of its version cell. A table gives a dependency one row, so any other count is a problem that the caller
 * reports.
 */
const requirementRanges = (install: string, dependency: string): string[] =>
  sectionOf(install, 'Requirements')
    .split('\n')
    .map((line) => line.split('|').map((cell) => cell.trim()))
    .filter((cells) => cells[1] === `\`${dependency}\``)
    .map((cells) => /^`([^`]+)`/.exec(cells.at(2) ?? '')?.[1] ?? '');

/**
 * What is wrong with the Requirements table of the install page against the peer dependencies that the packages declare, one text per
 * problem: a dependency whose row is not there once, a package that PINNED_DECLARERS names and that the packages of the row leave out,
 * a package in the row that PINNED_DECLARERS does not name, and a package that declares, as its peer dependency, another range than the
 * row gives. Every package of a row declares its dependency, because `peerRowsOf` builds the rows with the test that the declarers
 * use, so a package that stops declaring one is a pinned declarer that the row leaves out. These are the floors that the packages are
 * built and tested against, so a floor that moves in the packages moves the table with it, or the page tells every reader a version
 * that the packages no longer ask for.
 */
const requirementProblems = (install: string, peers: readonly PeerRow[]): string[] =>
  peers.flatMap(([dependency, packages]) => {
    const ranges = requirementRanges(install, dependency);
    if (ranges.length !== 1) {
      return [`the Requirements table has ${ranges.length} rows for ${dependency}, and needs 1`];
    }
    const pinned = PINNED_DECLARERS[dependency] ?? [];
    const held = packages.map(({ name }) => name);
    const gone = pinned.filter((name) => !held.includes(name));
    const added = held.filter((name) => !pinned.includes(name));
    return [
      ...gone.map(
        (name) => `${name} is pinned as a declarer of ${dependency} and does not declare it`,
      ),
      ...added.map(
        (name) => `${name} declares ${dependency} and is not pinned as a declarer of it`,
      ),
      ...packages.flatMap(({ name, peerDependencies }) => {
        const declared = peerDependencies?.[dependency];
        return declared === ranges[0]
          ? []
          : [`${dependency} is ${ranges[0]} on the page and ${declared} in ${name}`];
      }),
    ];
  });

/**
 * The version cell of each row of the Requirements table whose first cell is `dependency` in a
 * code span, one for each row. A table gives a dependency one row, so any other count is a
 * problem that the caller reports.
 */
const requirementCells = (install: string, dependency: string): string[] =>
  sectionOf(install, 'Requirements')
    .split('\n')
    .map((line) => line.split('|').map((cell) => cell.trim()))
    .filter((cells) => cells[1] === `\`${dependency}\``)
    .map((cells) => cells.at(2) ?? '');

/**
 * The manifests of the packages under packages/, in the order of their directories: each directory
 * that holds a package.json.
 */
const packageManifests = (): PackageManifest[] =>
  readdirSync(join(repoRoot, 'packages'))
    .sort()
    .filter((directory) => existsSync(join(repoRoot, 'packages', directory, 'package.json')))
    .map((directory) => manifestOf(directory));

/**
 * Whether a manifest declares `dependency` as a peer dependency. The names of the declarers and
 * the rows of the Requirements table are both built with this one test, so a manifest is in a row
 * exactly when it is a declarer, whatever name it keeps.
 */
const declaresPeer = (manifest: PackageManifest, dependency: string): boolean =>
  manifest.peerDependencies?.[dependency] !== undefined;

/**
 * The names of the packages among `manifests` that declare a peer dependency on `dependency`, in
 * the order of the manifests.
 */
const peerDeclarers = (dependency: string, manifests: readonly PackageManifest[]): string[] =>
  manifests.filter((manifest) => declaresPeer(manifest, dependency)).map(({ name }) => name);

/**
 * The rows of the Requirements table as `requirementProblems` reads them: each of `dependencies`
 * with every package among `manifests` that declares it as a peer dependency, in the order of the
 * manifests. One list of manifests gives both the packages that the row of a dependency must name
 * and the packages whose range it must match.
 */
const peerRowsOf = (
  dependencies: readonly string[],
  manifests: readonly PackageManifest[],
): PeerRow[] =>
  dependencies.map((dependency): PeerRow => {
    const declarers = manifests.filter((manifest) => declaresPeer(manifest, dependency));
    return [dependency, declarers];
  });

/**
 * What is wrong with the packages that the Requirements row of a dependency names for the floor of
 * a checkout, one text per problem: a row that is not there once, or that gives no floors in the
 * form of RELEASE_FLOORS, a package that declares the dependency as a peer dependency and that
 * the row leaves out, and a package that the row names and that does not declare it. A row names
 * a package in a code span, as `@cfq/cli`. The packages that it names for the Release are read by
 * `releasePackageProblems`.
 */
const peerPackageProblems = (
  install: string,
  dependency: string,
  manifests: readonly PackageManifest[],
): string[] => {
  const rows = requirementCells(install, dependency);
  if (rows.length !== 1) {
    return [`the Requirements table has ${rows.length} rows for ${dependency}, and needs 1`];
  }
  const floors = releaseFloorOf(install, dependency);
  if (floors === undefined) {
    return [`the row of ${dependency} gives no floor of a checkout and of a Release`];
  }
  const named = floors.checkoutPackages;
  const declared = peerDeclarers(dependency, manifests);
  const missing = declared.filter((name) => !named.includes(name));
  const stray = named.filter((name) => !declared.includes(name));
  return [
    ...missing.map((name) => `${name} declares ${dependency} and its row does not name it`),
    ...stray.map((name) => `the row of ${dependency} names ${name}, which does not declare it`),
  ];
};

/** The names of the packages that a text writes in code spans, as `@cfq/cli`, in the order it writes them. */
const packagesIn = (text: string): string[] =>
  [...text.matchAll(/`(@cfq\/[a-z-]+)`/g)].map((match) => match[1]);

/**
 * The form of the floors in the Requirements row of a dependency: the range of a checkout and the
 * packages that it is for, then the range that the packages of the Release asked for, that
 * Release and the packages that it is for, as in "`^10.5.0` in a checkout, a peer dependency of
 * `@cfq/core` and `@cfq/cdk`, and `^10.0.0` in the Release `v1.0.0`, a peer dependency of
 * `@cfq/core` and `@cfq/cdk`". The groups are the range of the checkout, its packages, the range
 * of the Release, its version and its packages.
 */
const RELEASE_FLOORS =
  /^`([^`]+)` in a checkout, a peer dependency of (.+?), and `([^`]+)` in the Release `v(\d+\.\d+\.\d+)`, a peer dependency of (.+)$/;

/**
 * The floors that the Requirements row of a dependency gives, in the form of RELEASE_FLOORS, or
 * `undefined` for a row of another form: the range of a checkout and the packages that it is for,
 * and the range of a Release, its version and the packages that it is for.
 */
const releaseFloorOf = (install: string, dependency: string) => {
  const found = RELEASE_FLOORS.exec(requirementCells(install, dependency)[0] ?? '');
  return found === null
    ? undefined
    : {
        checkout: found[1],
        checkoutPackages: packagesIn(found[2]),
        release: found[3],
        version: found[4],
        releasePackages: packagesIn(found[5]),
      };
};

/**
 * What is wrong with the packages that the Requirements row of a dependency names for the floor of
 * its Release, one text per problem: a row that gives no floors in the form of RELEASE_FLOORS, no
 * package at all, and a package that the install commands of the Release do not install. The
 * Release has the floor for the packages that it ships, and "Install from a GitHub Release" names
 * them by their tarballs (`<release>/cfq-core-1.0.0.tgz`), so a package with none, as `@cfq/cli`,
 * which a checkout builds and the Release does not carry, is no package of the Release.
 */
const releasePackageProblems = (install: string, dependency: string): string[] => {
  const floors = releaseFloorOf(install, dependency);
  if (floors === undefined) {
    return [`the row of ${dependency} gives no floor of a checkout and of a Release`];
  }
  const tarballs = sectionOf(install, 'Install from a GitHub Release').matchAll(
    /<release>\/cfq-([a-z]+)-\d+\.\d+\.\d+\.tgz/g,
  );
  const installed = [...tarballs].map((match) => `@cfq/${match[1]}`);
  const missing = floors.releasePackages.filter((name) => !installed.includes(name));
  return [
    ...(floors.releasePackages.length === 0
      ? [`the row of ${dependency} names no package for the floor of the Release`]
      : []),
    ...missing.map(
      (name) =>
        `the row of ${dependency} names ${name} for the Release, which has no tarball of it`,
    ),
  ];
};

/**
 * The section of a changelog for the release `version`: its heading `## <version>: <title>` and
 * what stands under it, or `''`.
 */
const releaseSectionOf = (changelog: string, version: string): string => {
  const heading = headingsOf(changelog).find(
    ({ level, title }) => level === 2 && title.startsWith(`${version}: `),
  );
  return heading === undefined ? '' : sectionOf(changelog, heading.title);
};

/**
 * The peer range that a changelog states for `dependency` in the release `version`: the one line
 * of the section of that release that says it as "Peer dependency on `aws-cdk-lib` `^2.156.0`",
 * wherever in the section the line stands. Each release states each floor in the section of its
 * own, and `## Unreleased` states the floors that the next release will have, so nothing is read
 * from another section: the releases below it, a sentence that moves a range and the entry of
 * Unreleased give no floor of this release. It throws when the section has no such line, with a
 * message that names the release and the dependency and says what to write, so a floor that
 * nothing states is never read as one that matches.
 */
const statedFloorOf = (changelog: string, version: string, dependency: string): string => {
  const names = new RegExp(`Peer dependency on \`${dependency}\` \`([^\`]+)\``);
  const stated = names.exec(flat(releaseSectionOf(changelog, version)))?.[1];
  if (stated === undefined) {
    throw new Error(
      `the section of ${version} states no floor of ${dependency}; state it there as ` +
        `"Peer dependency on \`${dependency}\` \`<range>\`"`,
    );
  }
  return stated;
};

/**
 * What is wrong with the floors that the Requirements rows of `dependencies` give in `install`,
 * against what `changelog` states, one text per problem, each naming its row: a row that gives no
 * floor of a checkout and of a Release, a row whose Release is not the newest one of the
 * changelog, a floor that is not the one that the changelog states for that release, and a row
 * that the changelog cannot answer for, because it records no release or its section states no
 * floor of that dependency, which is reported with the reason. Every row is read, so a row that
 * cannot be checked is one problem and the problems of the other rows stay. All are texts, so a
 * test can plant a page and a changelog and read them as it reads the real ones.
 */
const floorProblems = (
  install: string,
  changelog: string,
  dependencies: readonly string[],
): string[] =>
  dependencies.flatMap((dependency) => {
    const given = releaseFloorOf(install, dependency);
    if (given === undefined) {
      return [`the row of ${dependency} gives no floor of a checkout and of a Release`];
    }
    let released: string;
    let stated: string;
    try {
      released = releasedVersionOf(changelog);
      stated = statedFloorOf(changelog, released, dependency);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return [`the row of ${dependency} cannot be checked against the changelog: ${reason}`];
    }
    const problems: string[] = [];
    if (given.version !== released) {
      problems.push(
        `the row of ${dependency} names the Release v${given.version}, and the newest is v${released}`,
      );
    }
    if (given.release !== stated) {
      problems.push(
        `the row of ${dependency} gives ${given.release} for the Release, and the changelog states ${stated}`,
      );
    }
    return problems;
  });

/**
 * What is wrong with the floors that `changelog` states for the release `version`, set against the
 * peer ranges that the packages declare, one text per package whose range the section of that
 * release does not state: each of `peers` is a dependency with the packages that declare it, and
 * the line of the section for that dependency is the range of every one of them. A section that has
 * no line for a dependency throws, as `statedFloorOf` does.
 */
const declaredFloorProblems = (
  changelog: string,
  version: string,
  peers: readonly PeerRow[],
): string[] => {
  const problems: string[] = [];
  for (const [dependency, packages] of peers) {
    const stated = statedFloorOf(changelog, version, dependency);
    for (const { name, peerDependencies } of packages) {
      const declared = peerDependencies?.[dependency];
      if (declared !== stated) {
        problems.push(
          `${dependency} is ${declared} in ${name}, and the changelog states ${stated}`,
        );
      }
    }
  }
  return problems;
};

/**
 * The options that make a span hold what is installed, in every installer, whether or not the
 * reference of that installer has them: `-r` and its long forms (`--requirement`, and the
 * `--requirements` that uv spells it with) take a requirements file.
 */
const INSTALLED_EVERYWHERE = '-r --requirement --requirements';

/**
 * The options that take no value in the reference of every installer here: `-q` (`--quiet`) and
 * `-v` (`--verbose`). The repeats of them that the installers read (`-qq`, `-vv`) are other words,
 * and are read as options that take a value.
 */
const FLAGS_EVERYWHERE = '-q --quiet -v --verbose';

/**
 * The installers that look a bare name up in the index that they are set to, each with the words
 * that spell it, as a pattern (`pip3?\s+install` is also the pip of `python -m pip install` and
 * `uv pip install`), and the options of it beside INSTALLED_EVERYWHERE and FLAGS_EVERYWHERE: the
 * ones whose value is what it installs (`installed`), and the ones that take no value (`flags`). A
 * code span that holds such an option together with its value holds an argument of its installer.
 * An option has that role only in the installer whose reference gives it, and is an option like
 * any other in the rest. `uv tool install` and `pipx install` still need their package, so the
 * options of them that name more to install beside it hold no argument of the command: they take
 * a value and leave the span bare. Where `-e` (`--editable`) is a flag, the project that it goes
 * with is the word after it, an argument like any word after a flag. The flags are no census: a
 * word that is not exactly a name in the lists of its installer is read as an option that takes a
 * value, so that the span stays bare and the name after it is read. That holds for an option that
 * a list lacks and for letters glued into one short option (`-ef`, `-vv`), which no list holds,
 * even where the installer reads them as several flags. The references, by installer:
 * - `pip install` (https://pip.pypa.io/en/stable/cli/pip_install/) and `uv pip install`
 *   (https://docs.astral.sh/uv/reference/cli/#uv-pip-install): `-e` (`--editable`) installs a
 *   project, `--group` a dependency group, and `--requirements-from-script` of pip the
 *   dependencies of a script. One pattern spells both, so `uv pip install` is read with
 *   `--requirements-from-script` too, which its reference does not list. No value: `-U`
 *   (`--upgrade`), `--no-deps`, `--user`, `--pre`, `--force-reinstall` and `--require-hashes`. The
 *   reference of uv lists `--user` and has no `--pre`, and it spells `--force-reinstall` as an
 *   alias of `--reinstall`;
 * - `uv tool install` (https://docs.astral.sh/uv/reference/cli/#uv-tool-install), whose argument
 *   `<PACKAGE>` is required: `--with` (`-w`), `--with-editable`, `--with-requirements` and
 *   `--with-executables-from` name more to install, so none is an option of `installed`. It has
 *   no `--from`, which `uv tool run` has. No value: `-U` (`--upgrade`), `-e` (`--editable`),
 *   `--force` and `--reinstall`;
 * - `pipx install` (https://pipx.pypa.io/stable/reference/cli.html), whose `package_spec` is
 *   required, one name or more: `--preinstall` names a package that is installed first, and
 *   `--lock` the pylock.toml file that the environment is installed from, so none is an option of
 *   `installed`. It has no `--spec`, which `pipx run` has. No value: `-U` (`--upgrade`), `-e`
 *   (`--editable`), `-f` (`--force`), `--include-deps` and `--system-site-packages`;
 * - `uv add` (https://docs.astral.sh/uv/reference/cli/#uv-add): none. `--group` says where the
 *   name goes. No value: `-U` (`--upgrade`), `--editable` (it has no `-e`), `--reinstall`
 *   (`--force-reinstall`) and `--dev`;
 * - `poetry add` (https://python-poetry.org/docs/cli/#add): none. `--group` says where the name
 *   goes. No value: `-D` (`--dev`), `-e` (`--editable`), `--allow-prereleases`, `--dry-run` and
 *   `--lock`.
 */
const INSTALLERS = [
  {
    words: String.raw`pip3?\s+install`,
    installed: '-e --editable --requirements-from-script --group',
    flags: '-U --upgrade --no-deps --user --pre --force-reinstall --require-hashes',
  },
  {
    words: String.raw`pipx\s+install`,
    installed: '',
    flags: '-U --upgrade -e --editable -f --force --include-deps --system-site-packages',
  },
  {
    words: String.raw`uv\s+add`,
    installed: '',
    flags: '-U --upgrade --editable --reinstall --force-reinstall --dev',
  },
  {
    words: String.raw`uv\s+tool\s+install`,
    installed: '',
    flags: '-U --upgrade -e --editable --force --reinstall',
  },
  {
    words: String.raw`poetry\s+add`,
    installed: '',
    flags: '-D --dev -e --editable --allow-prereleases --dry-run --lock',
  },
];

/** The words that spell an installer, as the alternatives of a pattern. */
const INSTALLER = `(?:${INSTALLERS.map(({ words }) => words).join('|')})`;

/**
 * Each place where an installer starts in a text, with the text after it in the first group. An
 * installer ends at a space, a mark of punctuation or the end of the text, and not at more of a
 * name (`pip installer`, `pip install-time`).
 */
const EACH_INSTALLER = new RegExp(String.raw`\b${INSTALLER}(?![\w-])(?=([\s\S]*))`, 'g');

/** A text that holds an installer, with words after it or without. */
const HOLDS_INSTALLER = new RegExp(String.raw`\b${INSTALLER}(?![\w-])`);

/**
 * Each installer as a pattern that finds where it starts in a code span, with the text after it in
 * the first group, the names of the options of it whose value is what it installs, and the names
 * of the options of it that take no value: those of every installer and its own.
 */
const BARE_CHECKS = INSTALLERS.map(({ words, installed, flags }) => ({
  at: new RegExp(String.raw`\b(?:${words})(?![\w-])(?=([\s\S]*))`, 'g'),
  installed: `${INSTALLED_EVERYWHERE} ${installed}`.match(/\S+/g) ?? [],
  flags: `${FLAGS_EVERYWHERE} ${flags}`.match(/\S+/g) ?? [],
}));

/**
 * A word of a command: the characters between spaces, in which a quoted string that starts a word
 * and ends a word (`"my env/bin"`) is one piece, whatever it holds. A quote mark inside a word, or
 * one that closes nothing, is a character like any other.
 */
const COMMAND_WORD = /(?:[^\s'"]|(?<!\w)'[^']*'(?!\w)|(?<!\w)"[^"]*"(?!\w)|['"])+/g;

/**
 * True when a word is one of the options `names` as it is written: `--group`, `--group=dev`, or a
 * short option with its value glued to it (`-rrequirements.txt`).
 */
const isOptionOf = (word: string, names: readonly string[]): boolean =>
  names.some((name) => {
    if (name.startsWith('--')) return word === name || word.startsWith(`${name}=`);
    return word.startsWith(name);
  });

/**
 * True when the words after an installer hold no argument of it: each is an option (it starts with
 * a hyphen) or the one word right after an option that takes a value, which is read as its value
 * (`--python .venv`, as ci.yml writes it). An option with its value after an equals sign
 * (`--python=.venv`) is one word and takes none after it. The first word that is neither an
 * option nor the value of one is an argument of the installer and makes the span the whole
 * command, a word after the value of an option (`--python .venv ../core.whl`) included.
 * An option whose value is what the installer installs (`installed`) makes the span the whole
 * command when the span holds the value: the word after the option, a value after an equals sign,
 * or one glued to a short option (`-r requirements.txt`, `--requirement=file`, `-rfile`). When
 * the option is the last word of the span and is written as its name alone (`-r`, `-e`), its
 * value stands after the span: the span holds no argument, and the words after it are the
 * arguments.
 * Besides those, the rule names no option that takes a value, because a list of them fails open:
 * an option that it lacks would make the span a whole command and hide the name after it without a
 * sign. It names the options that take none (`flags`, each from the reference of its installer),
 * and the word after one is an argument of the installer (`--upgrade pip`, `--dev pytest`), so the
 * span is the whole command. An option that the lists lack is read as taking the word after it, so
 * the span stays bare and the name after it is read: the lists fail closed. They fail open when
 * `flags` holds an option that takes a value, and when `installed` holds an option whose value is
 * not what the installer installs while its package argument is still required (`--with` of
 * `uv tool install`), so each entry follows the reference of its own installer.
 */
const takesNoArgument = (
  words: readonly string[],
  installed: readonly string[],
  flags: readonly string[],
): boolean => {
  let afterOption = false;
  for (const [index, word] of words.entries()) {
    if (word.startsWith('-')) {
      const valueIsAfterSpan = index === words.length - 1 && installed.includes(word);
      if (isOptionOf(word, installed) && !valueIsAfterSpan) return false;
      afterOption = !word.includes('=') && !flags.includes(word);
    } else if (afterOption) {
      afterOption = false;
    } else {
      return false;
    }
  }
  return true;
};

/**
 * True when a code span holds an installer and no argument of it, so that its arguments stand
 * outside the span and the words after the span in the sentence are read as them. A span that
 * holds several installers is bare when the words after one of them hold no argument of it.
 */
const isBareInstaller = (span: string): boolean => {
  for (const { at, installed, flags } of BARE_CHECKS) {
    for (const [, rest] of span.matchAll(at)) {
      if (takesNoArgument(rest.match(COMMAND_WORD) ?? [], installed, flags)) return true;
    }
  }
  return false;
};

/** The start of a word that is a project name: the characters of a name, which end at the first other one (`[`, `<`, `=`, `;`, `@`, `,`, a quote). */
const PROJECT_NAME_START = /^[A-Za-z0-9][A-Za-z0-9._-]*/;

/** A code span of one block of prose: the text between a run of backticks and the next run, with no backtick in it. */
const CODE_SPAN = /`+([^`]+)`+/g;

/** What a code span that holds an installer is in the sentence around it: no name starts with it, and no installer is in it. */
const SPAN_MARK = '\u0001';

/** A line that starts a block of its own in a paragraph: an item of a list or a row of a table. */
const BLOCK_START = /^[ \t]*(?:[-*+][ \t]|\d+[.)][ \t]|\|)/;

/**
 * The blocks of a paragraph, each of its lines joined by a space, so that a command that the text wraps over lines is one string
 * and that an item or a row never runs into the one after it.
 */
const blocksOf = (paragraph: string): string[] => {
  const blocks: string[][] = [];
  for (const line of paragraph.split('\n')) {
    if (blocks.length === 0 || BLOCK_START.test(line)) blocks.push([line]);
    else blocks[blocks.length - 1].push(line);
  }
  return blocks.map((lines) => lines.join(' '));
};

/**
 * The marks of the prose around a word: backticks, quotes, brackets and marks of emphasis before
 * it, and those and marks of punctuation after it.
 */
const AROUND_WORD = /^[`"'(*_~]+|[`"')*_~.,:!?]+$/g;

/**
 * The start of a text, as far as the first semicolon or border of a table cell that no quotes
 * hold. Quotes hold a stop when they start a word and end a word (`"cfq-core; python_version <
 * '3.9'"`, `'a|b'`). A quote mark inside a word (the apostrophe of `core's`), or one that closes
 * nothing, is a character like any other.
 */
const BEFORE_STOP = /^(?:[^;|'"]+|(?<!\w)'[^']*'(?!\w)|(?<!\w)"[^"]*"(?!\w)|['"])*/;

/**
 * The words that an installer takes from the text after it, the same for an installer in plain
 * words and for one in backticks (whose command is the span and the rest of its sentence): those
 * that come before the first semicolon or border of a table cell outside of quotes, so that a name
 * in the next clause or in the next cell is no argument of the installer. A comma is no end: an
 * extras list (`'.[sqlmodel,test]'`) and a version range (`'boto3>=1,<2'`) hold one, and a name
 * after them is still an argument. Each word is stripped of the marks of the prose around it.
 */
const wordsAfterInstaller = (rest: string): string[] => {
  const taken = BEFORE_STOP.exec(rest)?.[0] ?? '';
  return taken.split(/\s+/).map((word) => word.replace(AROUND_WORD, ''));
};

/**
 * The commands that a markdown text shows, one string each: every line of a fenced block, and for
 * each block of the prose (an item, a row or a paragraph) every code span in it and every sentence
 * of it. A line that ends in a backslash continues on the next one, and a span or a sentence that
 * the text wraps over lines is one string. In a sentence, a code span that holds an installer is
 * a mark: it is a command by itself, and the words beside it are no arguments of that command. A
 * span that holds an installer and no argument (isBareInstaller) is one command more, made of the
 * span and the rest of its first sentence, in which the code spans stand as their text: the reader
 * reads an installer with a name in backticks or plain words after it as one command, and
 * namedInstalls takes the words after it as it takes them after an installer in plain words.
 */
const shownCommands = (markdown: string): string[] => {
  const joined = markdown.replace(/\\\r?\n/g, ' ');
  const commands = fencesOf(joined).flatMap((block) => block.split('\n'));
  for (const paragraph of proseOf(joined).split(/\n[ \t]*\n/)) {
    for (const block of blocksOf(paragraph)) {
      commands.push(...[...block.matchAll(CODE_SPAN)].map((span) => span[1]));
      // Cut at its code spans, a block keeps their text: the parts at odd places are the spans, and
      // the parts between them are the text around.
      const parts = block.split(CODE_SPAN);
      for (const [index, part] of parts.entries()) {
        if (index % 2 === 1 && isBareInstaller(part)) {
          const rest = sentencesOf(parts.slice(index + 1).join('')).at(0) ?? '';
          commands.push(`${part} ${rest}`);
        }
      }
      const sentence = block.replace(CODE_SPAN, (_span: string, text: string) =>
        HOLDS_INSTALLER.test(text) ? SPAN_MARK : text,
      );
      commands.push(...sentencesOf(sentence));
    }
  }
  return commands;
};

/** A link of markdown, `[text](target)` or `[text][label]`: a reader of the page sees its text. */
const MARKDOWN_LINK = /\[([^\]]*)\](?:\([^)]*\)|\[[^\]]*\])/g;

/** The marks of emphasis (`_`, `*`, `**`, `~~`) at the start or the end of a word. */
const EMPHASIS_AT_EDGE = /^[_*~]+|[_*~]+$/g;

/**
 * A command as a reader of the page sees it: a link is its text, and a word has none of the marks
 * of emphasis at its edges, so `[cfq-core](https://example.test)`, `_cfq-core_` and `**cfq-core**`
 * read as `cfq-core`. A mark inside a word is part of it (`cfq_core`, `cfq_core-*.whl`).
 */
const renderedOf = (command: string): string => {
  const linked = command.replace(MARKDOWN_LINK, '$1');
  return linked.replace(/\S+/g, (word) => word.replace(EMPHASIS_AT_EDGE, ''));
};

/**
 * True when one of the words is a name of `names`, as an installer reads a word (namedInstalls): a
 * word with a `/` is a path or a URL, one that ends in a file extension is a file, and a name that
 * a word `@` follows is a direct reference.
 */
const namesOneOf = (words: readonly string[], names: ReadonlySet<string>): boolean =>
  words.some((word, index) => {
    if (word.includes('/') || /\.(?:whl|tar\.gz|zip)$/.test(word)) return false;
    const name = PROJECT_NAME_START.exec(word)?.[0];
    if (name === undefined || words[index + 1] === '@') return false;
    return names.has(normalizeProjectName(name));
  });

/**
 * The commands of a markdown text that install one of the distributions by its name, so that an
 * installer looks the name up in an index and takes whatever its registrant uploaded. A command is
 * read as the page shows it (renderedOf), so `[cfq-core](url)`, `_cfq-core_` and `**cfq-core**`
 * are `cfq-core`. An installer reads a name as PEP 503 does, so `cfq_core`, `Cfq.Core` and
 * `CFQ-CORE` are `cfq-core`. A word is stripped of the backticks, quotes, marks of emphasis and
 * punctuation of the prose around it, and its name ends at the first character that a name has
 * none of, so `cfq-core[extra]>=1`, `cfq-core;python_version<"3.9"` and `cfq-core,cfq-cdk` all
 * name `cfq-core`. A word with a `/` is a path or a URL and one that ends in `.whl`, `.tar.gz` or
 * `.zip` is a file, so neither is a name for an index, and a name that a word `@` follows is a
 * direct reference to a URL, which no index serves. Each installer of a command is read, and its
 * words are those of wordsAfterInstaller, so that a second install after a semicolon is found.
 */
const namedInstalls = (markdown: string, distributions: readonly string[]): string[] => {
  const names = new Set(distributions.map(normalizeProjectName));
  const installs = shownCommands(markdown).filter((command) => {
    for (const [, rest] of renderedOf(command).matchAll(EACH_INSTALLER)) {
      if (namesOneOf(wordsAfterInstaller(rest), names)) return true;
    }
    return false;
  });
  return [...new Set(installs)];
};

/** True when a text holds a command that installs one of the three Python distributions by its name. */
const installsByName = (text: string): boolean =>
  namedInstalls(text, pythonDistributions()).length > 0;

/**
 * `PyPI` in any case, wherever its letters stand: as a word of its own (`pypi.org`, `PyPI's`), in a
 * compound (`PyPI-hosted`, `non-PyPI`, `TestPyPI`) and between marks of emphasis (`_PyPI_`). The
 * `not.toContain('PyPI')` checks that this replaces found each of them. A name that holds the
 * letters inside, such as `gh-action-pypi-publish` or `pypiserver`, is found too: the pages that
 * the checks read hold none, and the job and the action that upload to the index are mentions of
 * it, so no name is cut out.
 */
const PYPI_LETTERS = /pypi/gi;

/** Where a text names PyPI, each name as it is written there. */
const pypiNamesIn = (text: string): string[] => text.match(PYPI_LETTERS) ?? [];

/** Every tracked markdown file of the checkout, as a path from its root. A tree that git cannot list is an error, and no empty list. */
const trackedMarkdown = (): string[] => {
  const listed = spawnSync('git', ['ls-files', '-z', '--', '*.md'], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 300_000,
  });
  if (listed.status !== 0) {
    throw new Error(`git ls-files exited with ${String(listed.status)}: ${listed.stderr}`);
  }
  return listed.stdout.split('\0').filter((name) => name !== '');
};

/** The labels of a semver pre-release as a PEP 440 version writes them. */
const PRE_RELEASE_LABELS: Readonly<Record<string, string>> = { alpha: 'a', beta: 'b', rc: 'rc' };

/**
 * A version as the names of the Python files carry it. A plain X.Y.Z is written the same in a tag and in a file name. A
 * pre-release is not: 1.1.0-rc.1 is written 1.1.0rc1 (PEP 440), by the build of the jsii packages and by the adapter's build
 * backend alike. The three labels spelled out here are the ones this repository releases under; any other suffix throws, so a
 * spelling this test does not know cannot pass for a file name the release does not make.
 */
const pythonVersion = (version: string): string => {
  const match = /^(\d+\.\d+\.\d+)(?:-(alpha|beta|rc)\.(\d+))?$/.exec(version);
  if (match === null) {
    throw new Error(
      `The version ${version} has a pre-release suffix that these tests cannot spell as a PEP 440 file name; teach pythonVersion the spelling`,
    );
  }
  return match[2] === undefined
    ? match[1]
    : `${match[1]}${PRE_RELEASE_LABELS[match[2]]}${match[3]}`;
};

/** The file name of the wheel of a Python distribution at a version: the distribution in wheel form, the version, and the tag of a pure Python wheel. */
const wheelFile = (distribution: string, version: string): string =>
  `${wheelName(distribution)}-${pythonVersion(version)}-py3-none-any.whl`;

/**
 * The file name of the sdist of a Python distribution at a version: the distribution in wheel form and the version, spelled as
 * PEP 440 spells it like the version of a wheel, so a pre-release has the same spelling in both names. The release stages
 * `<normalized distribution>-*.tar.gz` (scripts/release-check.sh), and the adapter's sdist has the same form.
 */
const sdistFile = (distribution: string, version: string): string =>
  `${wheelName(distribution)}-${pythonVersion(version)}.tar.gz`;

/** True when the version `a` (major, minor, patch) is higher than `b`: the parts are compared as numbers, so 1.10.0 is above 1.9.0. */
const isHigher = (a: readonly number[], b: readonly number[]): boolean => {
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] > b[index];
  }
  return false;
};

/**
 * The version of the highest release that a changelog records: the highest heading `## <version>: <title>` of a plain X.Y.Z,
 * wherever it stands in the file, and as a markdown reader finds it: a line in a fenced block is no heading. The order of the
 * sections does not change the release that the page follows, and the parts of a version are compared as numbers. The workflow
 * releases the line that the default branch carries and no older one (RELEASE.md, "After a release is published"), so no heading
 * of an older line is expected below the highest one, and one that stands there anyway is not the release that the page installs.
 * `## Unreleased` and `## Versioning` are no release. A pre-release heading is none either: the install page tells a reader to
 * install the highest stable release, and a pre-release has no stand-in on it but the paragraph that says how its files are
 * spelled. Throws when the text has no such heading.
 */
const releasedVersionOf = (changelog: string): string => {
  const found = headingsOf(changelog).flatMap(
    ({ level, line }): { parts: number[]; text: string }[] => {
      const match = level === 2 ? /^## (\d+)\.(\d+)\.(\d+): /.exec(line) : null;
      if (match === null) return [];
      return [
        {
          parts: [Number(match[1]), Number(match[2]), Number(match[3])],
          text: `${match[1]}.${match[2]}.${match[3]}`,
        },
      ];
    },
  );
  if (found.length === 0) {
    throw new Error('the changelog has no heading of a released version ("## <version>: <title>")');
  }
  return found.reduce((best, each) => (isHigher(each.parts, best.parts) ? each : best)).text;
};

/**
 * The version that the install page installs: the highest release that CHANGELOG.md records. It is never the version that the
 * packages declare. The version of the packages is raised before the release exists, and a page that follows it points readers
 * at a Release that is not there yet (or at a pre-release) from the commit that raises it until the owner approves the run. The
 * page and the changelog move together, in the commit that follows a published release (see "After a release is published" in
 * RELEASE.md).
 */
const releasedVersion = (): string => releasedVersionOf(read('CHANGELOG.md'));

/** The form of the heading of a release: `X.Y.Z: <title>`, a pre-release written `-alpha.N`, `-beta.N` or `-rc.N`. */
const RELEASE_HEADING = new RegExp(
  `^\\d+\\.\\d+\\.\\d+(?:-(?:${Object.keys(PRE_RELEASE_LABELS).join('|')})\\.\\d+)?: \\S`,
);

/**
 * What is wrong with the headings of a changelog that look like the heading of a release, one text per heading. Every level-two
 * heading that a markdown reader finds is read (up to three spaces of indentation, a tab or several spaces after the hashes, none
 * inside a fenced block), and one whose text starts like a version is meant to record a release: with a digit, with `v` or `V` and
 * a digit, or with `[` and either, as in `## [1.1.0] - 2026-01-01`. The one form that `releasedVersionOf` reads is `## X.Y.Z:
 * <title>` at the start of the line, with one space after the hashes. A heading of another form (`## 1.1: later`, `## 1.1.0 -
 * later`, `## v1.1.0: later`, `## V1.1.0: later`, `##<tab>1.1.0: later`, `  ## 1.1.0: later`) is skipped by it without a word, and
 * the page keeps following an older release.
 */
const headingProblems = (changelog: string): string[] =>
  headingsOf(changelog)
    .filter(({ level, title }) => level === 2 && /^\[?[vV]?\d/.test(title))
    .filter(({ line }) => !(line.startsWith('## ') && RELEASE_HEADING.test(line.slice(3))))
    .map(({ line }) => `the heading "${line}" is not of the form "## X.Y.Z: <title>"`);

/** The three numbers of a version, a pre-release suffix left out: 1.1.0-rc.1 is 1.1.0. */
const tripleOf = (version: string): number[] => version.split('-')[0].split('.').map(Number);

/**
 * What is wrong with the release that a changelog records, set against the version of the packages. The release is at most the
 * version of the packages: a heading above it names a release that the tree cannot have made, and every file that follows the
 * changelog would follow the mistyped heading (`## 11.0.0:` for `## 1.1.0:`) to a Release that does not exist. While the packages
 * are at a pre-release of X.Y.Z, X.Y.Z itself is not released yet, so the release is below it.
 */
const ceilingProblems = (released: string, version: string): string[] => {
  const found = tripleOf(released);
  const base = tripleOf(version);
  if (isHigher(found, base)) {
    return [
      `the changelog records the release ${released}, which is above the version of the packages, ${version}`,
    ];
  }
  if (version.includes('-') && !isHigher(base, found)) {
    return [
      `the changelog records the release ${released}, but the packages are at ${version}, a pre-release of that version, which is not released yet`,
    ];
  }
  return [];
};

/** A version as the packages and a tag spell it: X.Y.Z, and the pre-release suffix of a tag (`-rc.1`) when one follows. */
const TAG_VERSION = String.raw`\d+\.\d+\.\d+(?:-(?:${Object.keys(PRE_RELEASE_LABELS).join('|')})\.\d+)?`;

/**
 * A sentence of a document that states a version: the file, what the sentence is, a pattern whose one group is the version it
 * states, and the section of the file that the sentence stands in (the whole file when there is none).
 */
type StatementRow = [file: string, what: string, pattern: RegExp, section?: string];

/** The versions that a pattern finds in a text. The text is read with its line breaks joined, so a sentence that wraps is found. */
const statedIn = (pattern: RegExp, text: string): string[] =>
  [...flat(text).matchAll(new RegExp(pattern.source, 'g'))].map((match) => match[1]);

/** The versions that a sentence states in a file, read in the section of the file that the sentence stands in. */
const statedBy = ([, , pattern, section]: StatementRow, text: string): string[] =>
  statedIn(pattern, section === undefined ? text : sectionOf(text, section));

/** A version as the names of the artifacts spell it: X.Y.Z, and the pre-release suffix of a tag (`-rc.1`) or of a Python file name (`rc1`) when one follows. */
const ARTIFACT_VERSION = String.raw`\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+|(?:a|b|rc)\d+)?`;

/**
 * The form of the names of the files of a Python package, the wheel and the sdist
 * (`cfq_core-1.0.0-py3-none-any.whl`, `cfq_core-1.0.0.tar.gz`). The tool that makes them spells a
 * pre-release as PEP 440 does (`1.1.0rc1`), and the tool of every other form spells it as the tag
 * does (`1.1.0-rc.1`).
 */
const PYTHON_FILE_VERSION = new RegExp(
  String.raw`\bcfq_(?:core|cdk|sqlalchemy)-(${ARTIFACT_VERSION})(?:-py3-none-any\.whl|\.tar\.gz)`,
  'g',
);

/**
 * The places where a page names the version of one of the packages, each in the form that the name of an artifact has, with the
 * version as the one group: the tarball of the TypeScript package (`core@1.0.0.jsii.tgz`), the wheel and the sdist of a Python
 * package (`cfq_core-1.0.0-py3-none-any.whl`, `cfq_core-1.0.0.tar.gz`), the NuGet package (`Cfq.Core.1.0.0.nupkg`), the directory
 * of the Java artifact (`cfq-core/1.0.0/`), the Maven dependency on one of the two artifacts (`<artifactId>cfq-core</artifactId>`
 * and then `<version>1.0.0</version>`) and the reference to one of the two NuGet packages (`Include="Cfq.Core" Version="1.0.0"`).
 */
const ARTIFACT_VERSIONS: readonly RegExp[] = [
  new RegExp(String.raw`\b(?:core|cdk)@(${ARTIFACT_VERSION})\.jsii\.tgz`, 'g'),
  PYTHON_FILE_VERSION,
  new RegExp(String.raw`\bCfq\.(?:Core|Cdk)\.(${ARTIFACT_VERSION})\.nupkg`, 'g'),
  new RegExp(String.raw`\bcfq-(?:core|cdk)/(${ARTIFACT_VERSION})/`, 'g'),
  new RegExp(
    String.raw`<artifactId>cfq-(?:core|cdk)</artifactId>\s*<version>(${ARTIFACT_VERSION})</version>`,
    'g',
  ),
  new RegExp(
    String.raw`<PackageReference\s+Include="Cfq\.(?:Core|Cdk)"\s+Version="(${ARTIFACT_VERSION})"`,
    'g',
  ),
];

/**
 * One place where a text names the version of a package in the form of an artifact name: the
 * version, where it starts, and whether the form is the one of the Python files, which spells a
 * pre-release the PEP 440 way.
 */
interface VersionAt {
  readonly at: number;
  readonly version: string;
  readonly python: boolean;
}

/** The places of the versions that ARTIFACT_VERSIONS read in a text, in the order they stand, whichever form each is in. */
const versionsAt = (text: string): VersionAt[] =>
  ARTIFACT_VERSIONS.flatMap((pattern) =>
    [...text.matchAll(pattern)].map((match) => ({
      at: (match.index ?? 0) + match[0].lastIndexOf(match[1]),
      version: match[1],
      python: pattern === PYTHON_FILE_VERSION,
    })),
  ).sort((a, b) => a.at - b.at);

/**
 * The versions that a text names as the version of a package, in the order they stand: those that stand in the name of an artifact
 * of the project, in one of the forms of ARTIFACT_VERSIONS, with the pre-release suffix of a tag (`-rc.1`) or of a Python file name
 * (`rc1`) when one follows. No other number counts: the version of a tool or of a dependency (`>=8.0.11`, `Node 22.13.0`, the
 * `Version="8.0.11"` of another package, the `<version>` of another artifact), a range such as `^10.0.0`, and a number that is a
 * part of another (`10.0.0` inside `2.10.0.1`) name no version of a package, so a line about them is no stale version.
 */
const versionsIn = (text: string): string[] => versionsAt(text).map(({ version }) => version);

/**
 * The versions in a text that are not the version of the packages, each as the form it stands in
 * spells it: the names of the Python files the PEP 440 way and every other form the tag's way. The
 * other spelling in a form is stale as well, since the tool that makes the artifact never writes
 * it. The text of a page that follows the packages has none.
 */
const staleVersionsIn = (text: string, version: string): string[] => {
  const python = pythonVersion(version);
  return versionsAt(text)
    .filter((place) => place.version !== (place.python ? python : version))
    .map((place) => place.version);
};

/**
 * A number that is a version as the names of the artifacts spell it, whole, with the pre-release suffix that follows it: a number
 * that is part of a longer one (`10.0.0` in `2.10.0.1`, `1.0.0` in `11.0.0` or in `1.0.0.1`) is none.
 */
const VERSION_NUMBER = new RegExp(String.raw`(?<!\d\.|\d)${ARTIFACT_VERSION}(?!\d|\.\d)`, 'g');

/** The line of a text that holds the character at `at`. */
const lineAt = (text: string, at: number): string => {
  const end = text.indexOf('\n', at);
  return text.slice(text.lastIndexOf('\n', at) + 1, end === -1 ? text.length : end);
};

/**
 * The line of each place where a text holds a version as a number of its own in a form that
 * `versionsIn` does not read: the jar of a Maven command, a sentence, a tag. The version is any
 * one, the version of the packages and every other, since only the forms of ARTIFACT_VERSIONS are
 * held to the version and a place outside them would stay behind, unnamed, when a commit raises
 * it. RELEASE.md says that the test fails on a commit where one of the sections of the checkout
 * route names another version than the packages. One entry for each place.
 */
const unreadVersionsIn = (text: string): string[] => {
  const read = new Set(versionsAt(text).map(({ at }) => at));
  return [...text.matchAll(VERSION_NUMBER)]
    .filter((match) => !read.has(match.index ?? 0))
    .map((match) => lineAt(text, match.index ?? 0));
};

/** The address that the assets of every release are attached under: the tag follows it. It names the repository that the packages name. */
const RELEASES_DOWNLOAD = `https://github.com/${repositorySlug()}/releases/download`;

/** The URL under which the assets of the newest release are attached: the tag is the version pin. */
const assetBase = (): string => `${RELEASES_DOWNLOAD}/v${releasedVersion()}`;

/**
 * What is wrong with the way a block of the install page pins its wheels, one text per problem. The block reads the digest of a
 * wheel into a variable by the file name of the wheel, `core_sha="$(wheel_sha "cfq_core-${version}-py3-none-any.whl")"`, and
 * writes each wheel as a line of a here-document that ends in the fragment of that variable,
 * `cfq-core @ ${release}/cfq_core-${version}-py3-none-any.whl#sha256=${core_sha:?}`. Every line of the here-document is a
 * requirement of the file, so a line that is a name alone (`cfq-core`) or a name and a version (`cfq-core==1.0.0`) is read as what
 * it is, a lookup by name that no variable pins. A requirement is a problem unless it has that form, names the distribution of its
 * own file, and ends in a variable that was read from that very file, with the `:?` that stops an empty one. A digest written out,
 * a variable with no stop, a URL with no fragment, a line with no URL and the variable of another wheel are each refused, and so is
 * a block with no here-document, which holds no line to read.
 *
 * A here-document whose delimiter is quoted (`<<'EOF'`, `<<"EOF"`, `<<\EOF`) is refused as well:
 * the shell expands nothing in it, so `${release}` is no address, and `${core_sha:?}` stops
 * nothing, since the lines reach the file as they stand.
 *
 * A here-string (`<<< word`) is no here-document: it hands one word to a command and has no lines
 * to read and no word that closes it, so it is not read as an opening, and a here-document beside
 * it is.
 */
function pinProblems(block: string): string[] {
  const problems: string[] = [];
  const lines = block.split('\n');
  const readFrom = new Map<string, string>();
  for (const found of block.matchAll(/^(\w+)="\$\(wheel_sha "([^"]+)"\)"$/gm)) {
    readFrom.set(found[1], found[2]);
  }
  // The opening of a here-document and the word that closes it, as it is written: the word ends at
  // a space or at a character that the shell reads on its own. A `<<` with another `<` beside it is
  // part of `<<<`, the here-string, and is not read.
  const opening = /(?<!<)<<(?!<)-?\s*([^\s;&|()<>]+)/;
  const open = lines.findIndex((line) => opening.test(line));
  if (open === -1) return ['the block has no here-document, so there is no line to read'];
  const word = opening.exec(lines[open])?.[1] ?? '';
  // A quote or a backslash in the word quotes the delimiter, and the closing line is the word with
  // them removed, as the shell removes them.
  const delimiter = word.replace(/["'\\]/g, '');
  if (delimiter !== word) {
    problems.push(
      'the here-document has a quoted delimiter, so the shell expands no variable in its lines',
    );
  }
  const end = lines.findIndex((line, at) => at > open && line === delimiter);
  if (end === -1) problems.push(`the here-document is not closed by a line of ${delimiter}`);
  const body = lines.slice(open + 1, end === -1 ? lines.length : end).filter((each) => each !== '');
  if (body.length === 0) problems.push('the here-document holds no requirement');
  for (const line of body) {
    const found = /^([\w-]+) @ \$\{release\}\/([^#\s]+\.whl)#sha256=\$\{(\w+):\?\}$/.exec(line);
    if (found === null) {
      problems.push(`not a requirement pinned by a variable with the :? stop: ${line}`);
      continue;
    }
    const [, name, file, variable] = found;
    if (!file.startsWith(`${wheelName(name)}-`)) problems.push(`${name} lists the file ${file}`);
    if (readFrom.get(variable) !== file) {
      problems.push(
        `${name} is pinned with ${variable}, which is read from ${readFrom.get(variable) ?? 'no file'}, not from ${file}`,
      );
    }
  }
  return problems;
}

/** The text of a file, or `undefined` when there is none. */
function textOrUndefined(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

/**
 * What one run of a block of the install page left behind: how bash ended, what it wrote, the arguments of the one call of curl (or
 * `undefined` when the block never called it), the text of the file the block writes (or `undefined` when there is none), the
 * names that the directory held when the block ended, and the text of each file that the run was asked to read back, by its path
 * (`undefined` for a file that is not there).
 */
interface BlockRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly curlArguments: string | undefined;
  readonly written: string | undefined;
  readonly files: readonly string[];
  readonly readBack: Readonly<Record<string, string | undefined>>;
}

/**
 * What a run of a block changes beyond the default: shell text that runs before the block, variables of its environment, and the
 * paths in the scratch directory whose text is read when the block has ended.
 */
interface BlockOptions {
  readonly prelude?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly readBack?: readonly string[];
}

/**
 * Runs `script` in bash as a reader's bash runs it (no `-e`), in a scratch directory of its own that holds `files`, with a minimal
 * environment, the C locale and no startup file (spawnBash starts it with --noprofile --norc, so the startup files of the machine
 * that runs the tests do not change the run). `curl` is a function that records its arguments in curl-arguments.txt and then does
 * `curlBody`, so nothing reaches GitHub; every other program the script calls (awk, cat, grep) is the host's. `written` names the
 * file to read back.
 */
function runBlock(
  script: string,
  curlBody: string,
  files: Record<string, string>,
  written: string,
  options: BlockOptions = {},
): BlockRun {
  const dir = mkdtempSync(join(tmpdir(), 'cfq-install-'));
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    const standIn = `curl() { printf "%s\\n" "$*" > curl-arguments.txt; ${curlBody}; }\n${options.prelude ?? ''}`;
    const result = spawnBash(['-c', `${standIn}${script}`], {
      cwd: dir,
      env: { PATH: process.env.PATH ?? '', LC_ALL: 'C', ...options.env },
    });
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      curlArguments: textOrUndefined(join(dir, 'curl-arguments.txt'))?.trimEnd(),
      written: textOrUndefined(join(dir, written)),
      files: readdirSync(dir).sort(),
      readBack: Object.fromEntries(
        (options.readBack ?? []).map((name) => [name, textOrUndefined(join(dir, name))]),
      ),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Runs the block of the install page that writes the requirements file, in a directory that holds a stale requirements file of
 * `version`, the version that the block sets. The `curl` of the block copies `sums` to SHA256SUMS.
 */
const runRequirementsBlock = (block: string, sums: string, version: string): BlockRun =>
  runBlock(
    block,
    'cp sums.txt SHA256SUMS',
    { 'sums.txt': sums, [requirementsFileOf(version)]: 'stale line\n' },
    requirementsFileOf(version),
  );

/**
 * The environment variable VIRTUAL_ENV of a run of the install block, as the shell of a reader has it when a virtual environment is
 * active: unset, or the directory `.venv` of the run under one of its spellings (the path, the path with a slash after it, a link to
 * it), or another directory that exists. Each value is shell text that runs before the block, in the scratch directory.
 */
const ACTIVE_ENVIRONMENTS = {
  none: '',
  this: 'export VIRTUAL_ENV="$PWD/.venv"\n',
  'this, with a slash': 'export VIRTUAL_ENV="$PWD/.venv/"\n',
  'this, through a link': 'ln -s .venv here && export VIRTUAL_ENV="$PWD/here"\n',
  another: 'mkdir -p other && export VIRTUAL_ENV="$PWD/other"\n',
} as const;

/** One of the keys of ACTIVE_ENVIRONMENTS. */
type ActiveEnvironment = keyof typeof ACTIVE_ENVIRONMENTS;

/**
 * Runs the block of the install page that makes the environment and installs the requirements file of `version`, which the block
 * above it has set, in a directory that holds `files` and a `.venv` with a file of its own, `.venv/marker`. `python3` is a function
 * that records its arguments in python3-calls.txt, empties `.venv` when it is called with `--clear`, as the real one does, and
 * makes `.venv/bin/pip` from pip-stub.sh, a pip that records its arguments in pip-calls.txt, so nothing is installed and those two
 * files show whether python3 and pip ran and with what, and the marker shows whether the `.venv` that was there survived. With
 * `after`, a command that follows the block, the run is one of a script under `set -e`: the block ends it when the block fails, so
 * that `after` shows on stdout only when the block did not stop the script. `active` is the environment that the shell has active.
 */
const runInstallBlock = (
  block: string,
  files: Record<string, string>,
  version: string,
  after?: string,
  active: ActiveEnvironment = 'none',
): BlockRun =>
  runBlock(
    `${block}${after ?? ''}`,
    'false',
    { 'pip-stub.sh': '#!/bin/sh\nprintf "%s\\n" "$*" >> pip-calls.txt\n', ...files },
    'pip-calls.txt',
    {
      env: { version },
      prelude: [
        after === undefined ? '' : 'set -e\n',
        'python3() { printf "%s\\n" "$*" >> python3-calls.txt; case " $* " in *" --clear "*) rm -rf .venv;; esac; mkdir -p .venv/bin && cp pip-stub.sh .venv/bin/pip && chmod +x .venv/bin/pip; }\n',
        "mkdir -p .venv && printf 'kept\\n' > .venv/marker\n",
        ACTIVE_ENVIRONMENTS[active],
      ].join(''),
      readBack: ['.venv/marker', 'python3-calls.txt'],
    },
  );

/**
 * The stand-in for `fetch` that a command of the install page that reads the GitHub API runs against. It records the address in
 * fetch-url.txt and answers with the status of status.txt (200 when there is none) and the text of response.json, which `json()`
 * parses as the real one does, so an answer that is no JSON rejects. With no response.json the call itself rejects, as a fetch does
 * when there is no network.
 */
const FETCH_STAND_IN = [
  "const { existsSync, readFileSync, writeFileSync } = require('node:fs');",
  'globalThis.fetch = async (url) => {',
  "  writeFileSync('fetch-url.txt', String(url));",
  "  if (!existsSync('response.json')) throw new TypeError('fetch failed');",
  "  const status = existsSync('status.txt') ? Number(readFileSync('status.txt', 'utf8')) : 200;",
  '  return {',
  '    ok: status >= 200 && status < 300,',
  '    status,',
  "    json: async () => JSON.parse(readFileSync('response.json', 'utf8')),",
  '  };',
  '};',
  '',
].join('\n');

/**
 * Runs a command of the install page that calls `node -e` on the GitHub API, as the page writes it: Node loads the stand-in for
 * `fetch` first, from NODE_OPTIONS, and the answer is `response` with `status` (none: the fetch fails; 200 when there is no status).
 * The address that was fetched is `written`.
 */
const runFetchCommand = (
  command: string,
  response: string | undefined,
  status?: number,
): BlockRun =>
  runBlock(
    command,
    'false',
    {
      'fetch-stand-in.js': FETCH_STAND_IN,
      ...(response === undefined ? {} : { 'response.json': response }),
      ...(status === undefined ? {} : { 'status.txt': String(status) }),
    },
    'fetch-url.txt',
    {
      env: {
        NODE_OPTIONS: '--require=./fetch-stand-in.js',
        PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ''}`,
      },
    },
  );

/** The title of the subsection of "Release workflow" in RELEASE.md that describes what github-release checks. */
const GITHUB_CHECKS_HEADING = 'What github-release checks';

/**
 * What RELEASE.md and the header of release.yml say a swap of a file comes to when it happens between the last read of the draft and
 * the publishing edit: it is published, and locked. Each is one phrase from the swap to the verdict, and no pair of fragments, so
 * a text that says where a swap is caught and what is published and locked in two other clauses does not meet it (planted control in
 * the test of what github-release checks).
 */
const SWAP_SENTENCES = {
  header:
    'swapped between the last read of the draft and the edit that publishes it is published and locked',
  release:
    'The publishing edit has no condition on the files, so a swap between that last read and the edit is published and locked',
} as const;

/**
 * What RELEASE.md says of the compare of the downloaded `SHA256SUMS` with the digest that
 * `stage-release` handed on, and where it stands.
 */
const COMPARE_AFTER_DOWNLOAD =
  'the step right after the download compares the downloaded `SHA256SUMS` with the sha256 that `stage-release` handed on';

/** A step of a job as these tests read it, with the environment that it sets. */
type StepWithEnvironment = ReleaseStep & { readonly env?: Readonly<Record<string, string>> };

/** The output of `stage-release` that carries the sha256 of the `SHA256SUMS` that it wrote. */
const STAGED_SUMS_OUTPUT = 'needs.stage-release.outputs.sums_sha256';

/**
 * True when the one step of a job that takes the sha256 of `SHA256SUMS` that `stage-release`
 * handed on, in its environment, is the step right after the one that downloads the artifact: the
 * place that COMPARE_AFTER_DOWNLOAD gives it. False when that step comes first or later, when
 * there is none or more than one, and when the job downloads nothing.
 */
const compareFollowsDownload = (job: ReleaseJob): boolean => {
  const steps: readonly StepWithEnvironment[] = job.steps ?? [];
  // A value that YAML reads as a number or a boolean is no expression, so it is read as text.
  const takesStagedSums = (step: StepWithEnvironment): boolean =>
    Object.values(step.env ?? {}).some((value) => String(value).includes(STAGED_SUMS_OUTPUT));
  const download = steps.findIndex((step) =>
    (step.uses ?? '').startsWith('actions/download-artifact'),
  );
  const compares = steps.flatMap((step, at) => (takesStagedSums(step) ? [at] : []));
  return download !== -1 && compares.length === 1 && compares[0] === download + 1;
};

/**
 * What each numbered item of "Release workflow" in RELEASE.md says, as the short phrases that carry its claims. A phrase is a few
 * words of the sentence that makes the claim, so a copy edit that keeps the claim keeps the phrase. An item is the text of its own
 * job, so a claim that moves to another job is a change. The item of `github-release` is read together with the subsection that
 * describes its checks. What each job does is held to release.yml by the test of the facts below,
 * and to its runs on stand-in programs by github-actions.test.ts; this table holds the page to saying it.
 */
const JOB_CLAIMS: Readonly<Record<string, readonly string[]>> = {
  'verify-tag': [
    'resolves the tag to a commit',
    'is not in the history of the default branch',
    'a tag is never moved to make that true',
    'The `ci-gate` check run of `ci.yml` on the commit must have succeeded',
    'has no `ci-gate` check run at all is refused',
    'a push of `ci.yml` to the default branch',
    'count for nothing',
    'Such a run cannot satisfy the check',
    'A failed run counts however old it is',
    'a scheduled run that passed proves only the scheduled jobs',
    'The way on is to re-run the failed run',
    'or to tag a later commit',
    'tag a commit that was the head of a push to the default branch',
    'the one `v1.0.0` is pinned to, has no such check run and is exempt',
    'stops when it has no required reviewer, or when administrators can bypass its protection rules',
  ],
  'build-release': [
    'runs `yarn release:build` on that commit',
    'in the jsii superchain image',
    'stages the assets under the names above',
    'hands the sha256 of each staged file on as the output of the job',
    'and the files as an artifact',
  ],
  'build-adapter': [
    'runs beside `build-release`',
    'on a runner of its own',
    'wheel and sdist with uv',
    'shares no machine, no container and no directory',
    'The uv version is pinned in the workflow',
    'pinned to a version and to file hashes in `tools/adapter-build-constraints.txt`',
    'the one of the commit of the tag when that commit holds one',
    'in the `adapter-build` job of `ci.yml` and `.gitlab-ci.yml`, a job that waits for nothing',
    'every release but `v1.0.0` needs a passing `ci-gate` run on the commit of its tag',
    'the adapter and the file of such a release are the pair that run built',
    'a constraints file that has gone stale fails at the start of the run of the change that made it',
    'so `v1.0.0` is released by a dispatch',
    'the job takes the file of the commit the workflow runs from',
    'is built by no run of CI',
    'holds that adapter to the committed file on every change',
    'says which of the two files the build used, and its sha256',
    'compares the two as text',
    "carry the PEP 440 spelling of the tag's version",
    'hands the two files on as an artifact, and their sha256 as the output of the job',
  ],
  'stage-release': [
    'merges the two artifacts',
    'writes `SHA256SUMS` over exactly the files it merged',
    'It runs no code from either build',
    'no job can change the output of another',
    'against the digests that the job which made it handed on',
    'whichever job put it there',
    'an adapter artifact that holds anything but its wheel and its sdist, one of each',
    'hands the sha256 of the `SHA256SUMS` it wrote on as the output of the job',
  ],
  'github-release': [
    'waits for approval in the `release` environment, makes the Release of the tag as a draft, attaches the files that the draft lacks and publishes it',
    'The subsection "What github-release checks", below the list, says what the job checks, in what order, and what the checks leave open',
    'waits for approval in the `release` environment',
    COMPARE_AFTER_DOWNLOAD,
    'unless the directory holds exactly the files that `SHA256SUMS` lists, each with its listed sha256',
    'in its log and on the summary of the run',
    'among the Releases of the repository (it stops when GitHub lists more than one)',
    'names the Release by its id from the first read on',
    'every upload names the Release by that id',
    'attaches the assets that the draft lacks, reads the draft and the tag once more and publishes the Release',
    'compares every attached file with the staged one',
    'the name, the size and the sha256 that GitHub reports for the asset',
    'for an asset with none, the job downloads the asset and hashes it',
    'unless exactly the staged files are attached',
    SWAP_SENTENCES.release,
    'it grows by one download for each asset that GitHub reports no sha256 for',
    'a tag that moved in the window shows there too',
    'so the repair is a new version',
    'changes nothing, and also records the sha256 of the `SHA256SUMS` attached to the Release',
    'a re-run that finds every file attached already included',
    'as the last call before the edit, the job reads the tag once more and stops, with the draft left unpublished, if the tag names another commit than the one that was built',
    "The edit sets the tag, the title and the notes, which it writes from the run's own `SHA256SUMS`, on every run that publishes a draft",
    'so notes that an earlier run or a person left on the draft do not reach the published Release',
    'reads the Release back, compares its files again, reads the tag again',
    'GitHub reports the Release as immutable',
    'The job writes the Release and starts no workflow',
    'it holds `contents: write`, and `actions` at read only',
  ],
  'dispatch-docs': [
    'runs once `github-release` has passed',
    'which means that GitHub reports the Release as published and immutable',
    'starts the docs run of the release',
    'dispatches `docs-deploy.yml` on `main` with the tag as the input',
    'so a pre-release starts no docs run',
    'The dispatch needs `actions: write`',
    'the job holds that permission and nothing else',
    'it has no checkout and no action',
    'it names no environment',
    'The job reports only that GitHub accepted the dispatch, not how the docs run ends',
    'a docs run that fails leaves the Release published',
    'A dispatch that GitHub refuses fails `dispatch-docs` and no other job',
    '`github-release` stays passed and the Release stays final',
    'the red run is how the owner sees that the docs run is owed',
    'puts the command that starts the docs run by hand on the summary of the run before it stops',
  ],
};

/** What the subsections "What github-release checks" and "When github-release stops" say about a re-run of `github-release`, about what stops a draft or a published Release, and about a stop after `github-release` has passed. */
const RERUN_CLAIMS: readonly string[] = [
  'Re-run failed jobs',
  'never overwrites an asset, replaces one or deletes one',
  'A draft that holds only some of the staged files',
  'the run before stopped part of the way through the upload, is completed',
  'by name, size and sha256',
  'uploads only the files that the draft lacks',
  'stops the job before anything is uploaded to it',
  'a draft with a file that is not uploaded in full',
  "A published Release that carries only some of this build's asset names, or none of them, also stops the job",
  'A draft that holds a file this build did not stage stops the job too',
  'A draft that lost a staged file meanwhile stops the job as well, and a re-run of the failed jobs uploads that file',
  'the owner deletes that file from the draft Release of the tag, or deletes the whole draft, and re-runs the failed jobs of the same run',
  'which uploads the files that the draft lacks (every file, when the whole draft is gone)',
  'A new run builds the files again and need not produce the same bytes, so it needs the draft Release deleted first',
  'A published Release that stops the job is repaired by hand',
  'A stop after `github-release` has passed does not touch the Release',
  'fails `dispatch-docs` and no other job: `github-release` stays passed, the red run is how the owner sees that the docs run is owed',
  'The commit that records the Release (see "After a release is published") does not wait for it',
  'Re-running `dispatch-docs` needs no approval, since the job names no environment',
  '"Re-run failed jobs" runs it alone',
];

/** What the second bullet after the list says about a Release that GitHub does not report as immutable, and about what the owner does then. */
const NOT_IMMUTABLE_CLAIMS: readonly string[] = [
  'fails the job, and a re-run does not cure it',
  'Release immutability applies only to the Releases published after it is switched on',
  'switching it on afterwards does not lock a Release that was published without it',
  'a re-run reads the same Release and fails the same way',
  'so the repair of such a Release is a new version',
  'or that GitHub had not yet reported the flag when the job gave up',
  'The owner works through these steps in order and deletes last',
  '`true` means that the Release is locked: nothing is deleted',
  'in the attempt that published the Release',
  'is no reference, because it matches whatever is attached',
  '`gh release delete <tag>` keeps the tag unless `--cleanup-tag` is given',
  'which reuses its build',
  'need not produce the same bytes',
  'the owner cuts the next patch version instead of rebuilding the tag',
  'GitHub allows a re-run up to 30 days after the run',
  'creates a draft, attaches the files and publishes it with the setting on',
  'This repository has the setting on, so a failure means either',
];

/** What the paragraphs about the settings outside the repository say: the environment, release immutability, the tag ruleset and the one step that waits for a person. */
const SETTINGS_CLAIMS: readonly string[] = [
  "Three settings outside the repository's files are in place",
  'It has a required reviewer, the repository owner',
  '"Enable release immutability"',
  'Release immutability is on',
  "The one step of the workflow run that waits for a person is the owner's approval of the `release` environment",
  'are done by the owner before the run starts',
  'stops the release when it has no required reviewer, or when administrators can bypass its protection rules',
  'starts that job alone and keeps the success of `verify-tag`',
  'administrators allowed to bypass it in between',
  "Four more settings are the owner's to make, once, in the repository settings",
  '"Allow administrators to bypass configured protection rules" is off',
  'GitHub creates an environment with that setting on',
  "a repository administrator can start the waiting `github-release` job without the reviewer's approval",
  'stop the release, with a message that names the setting, unless it is off',
  'The tag ruleset `v-tags-owner-only`',
  '"Restrict creations"',
  '"Restrict updates"',
  '"Restrict deletions"',
  'the repository admin role as its only bypass actor',
  'no one moves or deletes one',
  'A tag that was moved runs the `release.yml` of the commit it names now',
];

/** What the version step of "Before any publish" says: where the version is set, what stops a release when the files differ, and which parts of the docs move with it. */
const BEFORE_CLAIMS: readonly string[] = [
  'The version is set in `.projenrc.ts`',
  'the `[project]` table of `adapters/python/cfq-sqlalchemy/pyproject.toml`',
  "The release workflow stops unless that file says the tag's version",
  'fails on a commit where it is not the version of the two packages',
  'The same commit changes the version in the checkout half of `docs/install.md`',
  'the output table of "Build the packages" and the commands of "Use the packages from a checkout"',
  'the same test fails on a commit where one of them names another version than the packages',
  'The same commit changes the version in the three sentences that say which version the packages are at',
  '"Package identifiers" in `docs/install.md`, the sentence in `packages/core/README.md` and the one in `docs/limitations.md`',
  'They describe the packages of the tree and not a Release',
  'jsii packs `packages/core/README.md` into the npm tarball, the Python wheel and the NuGet package',
  'the test fails on a commit where one of these sentences names another version than the packages',
  'The Release half of the install page, the changelog and the status lines stay at the previous release until this one is published',
];

/** What "After a release is published" says: the one commit that records a release, every place that carries its version, the test that holds the page to the changelog, and what a pre-release and a tagged tree look like. */
const AFTER_CLAIMS: readonly string[] = [
  'leaves them alone, except for the checkout half of `docs/install.md` and the sentences that say which version the packages are at (step 4 of "Before any publish")',
  'When `github-release` has passed for a stable release',
  'which means that GitHub reports the Release as immutable, one commit records it',
  'does not hold that commit back, a dispatch that GitHub refused included',
  'A dispatch that GitHub refuses fails `dispatch-docs` instead',
  'rename `## Unreleased` to `## <version>: <title>`',
  'start a new `## Unreleased` section above it whose first line is "Changes since <version> are recorded here."',
  'The section of a release states each peer floor of the packages (`constructs` and `aws-cdk-lib`) as a line "Peer dependency on `<dependency>` `<range>`"',
  '`## Unreleased` states the floors that the next release will have, so the section that is renamed already holds them',
  'Give the new `## Unreleased` section the same two lines, with the ranges that the packages declare now',
  'In the "Versioning" paragraph, change the version in the sentence that says every published package is at it',
  'the asset URLs and tarball names, the `tag` and `version` of the Python block, the Maven and NuGet versions',
  'the version in the `gh api` and `node -e` lines that read the immutable flag',
  'the version in the sentence that says what the version in the commands stands for',
  'In the Requirements table of the same page, change the Release that each floor cell names to the new one',
  'and the floor of that Release to the one that the changelog states for the new release',
  'Change the version in the `Status` line of `README.md`',
  'takes the version that the install page must carry from the highest `## <version>: <title>` heading of the changelog that is a plain `X.Y.Z`',
  'or one of the sentences of steps 1 and 3, carries another version',
  'It also fails when a floor cell of the Requirements table (step 2) names another Release than that one, or gives a floor for it other than the one that the section of that release states',
  'or when a package declares a peer range that the lines of `## Unreleased` do not state, so that a range that moves without its line is found in the commit that moved it',
  'A pre-release changes none of these files',
  'The workflow releases the line that the default branch carries, and no older one',
  '`verify-tag` takes only a commit from the history of the default branch',
  'such as `1.0.1` made from `v1.0.0` after `1.1.0`, is refused',
  'A fix for an earlier release goes out in the next version of the line that the branch carries',
  'Releasing an older line would need a change to `verify-tag` and to the rule above that the install page follows the highest release',
  'What a tagged tree looks like: the commit that a tag names is the commit that raised the version',
  'the packages, the checkout half of the install page, the sentences that say which version the packages are at, and the artifacts carry the new version',
  'That is the price of the rule that the install page never points at a Release that is not there',
  'keep the version of the install page in a one-line marker that this step bumps',
];

/** What the section "Release workflow" says of PyPI: no job in an environment of that name and no publisher, why an old tag still matters, and what the owner does about it. */
const NO_PYPI_CLAIMS: readonly string[] = [
  'An environment named `pypi` is kept as a blocker',
  'does not use an environment named `pypi` or a PyPI publisher',
  'nothing in it publishes to PyPI',
  'GitHub creates an environment that a job names when none exists',
  'without a reviewer or a deployment policy',
  'a rule that the owner tags only a commit that carries the `verify-tag` job of this workflow would depend on one person remembering it',
  'a deployment policy that admits no branch and no tag',
  'a job of an earlier workflow that names it cannot run',
  'removes any PyPI publisher that was set up for the earlier one',
];

/** The name that GitHub gives the environment setting which lets an administrator start a job that waits for a reviewer without the reviewer. */
const ADMIN_BYPASS_SETTING = 'Allow administrators to bypass configured protection rules';

/** What the section "PyPI names" says: nothing here claims a name, what that leaves open, why the install page lists the core wheel, who claims a name and how, and why no pending publisher is kept. The three names are added from the packages. */
const PYPI_NAMES_CLAIMS: readonly string[] = [
  'This project publishes nothing to PyPI',
  'no step in this repository claims a name there',
  'anyone can register them',
  'a lookup of one by name returns whatever its registrant uploaded',
  'therefore writes a requirements file that lists the core wheel and the digest of each wheel',
  "Claiming a name takes a first upload to PyPI under the owner's account",
  'neither a step of the release workflow nor a step of this file',
  'PyPI creates the project, and holds the name, only when the publisher is first used to upload',
  'another user who registers the name first invalidates it',
  '(https://docs.pypi.org/trusted-publishers/creating-a-project-through-oidc/)',
  'such a registration would hold no name, so none is kept',
];

/** What the changelog says of the PyPI names: the owner claims them, with a first upload, and anyone can register them until then. */
const CHANGELOG_PYPI_CLAIMS: readonly string[] = [
  'The owner has to claim the PyPI names',
  'with a first upload',
  'anyone can register them until then',
];

/**
 * The entries of the changelog that these tests hold to what they claim, each by the words its list item opens with. An entry is
 * read by itself (`changelogEntry`), so a claim is met only by the entry that makes it: the same words in another item, in the
 * section of an older release or in a later entry do not stand for it, and an opening that no item has, or that two items have,
 * is an error. The entries stand under `## Unreleased` and the release commit renames that heading, so the entry is found by its
 * opening before the release and after it.
 */
const CHANGELOG_ENTRIES = {
  workflow: 'release.yml makes a GitHub Release from a `v*` tag',
  adapterBuild: 'The wheel and sdist of the adapter are built with a build backend',
  distribution: 'Distribution is a GitHub Release of each tag',
} as const;

/** The text of one entry of a changelog, white space made one space. */
const changelogEntryOf = (changelog: string, entry: keyof typeof CHANGELOG_ENTRIES): string =>
  itemOf(changelog, CHANGELOG_ENTRIES[entry]);

/** The text of one entry of CHANGELOG.md. */
const changelogEntry = (entry: keyof typeof CHANGELOG_ENTRIES): string =>
  changelogEntryOf(read('CHANGELOG.md'), entry);

/** The page of the PyPI documentation that the section "PyPI names" cites for a pending publisher: the one address of that host that RELEASE.md carries. */
const PYPI_CITATION = 'https://docs.pypi.org/trusted-publishers/creating-a-project-through-oidc/';

/**
 * What a text of RELEASE.md says about PyPI that it may not, one entry for each spelling found.
 * These are banned everywhere in the file: the job and the action that publish, the commands that
 * upload (`uv publish`, `twine upload`, and the publish commands of `hatch`, `poetry`, `flit` and
 * `pdm`), the registration of a publisher by the name of the feature (`trusted publishing`), and
 * every address of the host (`pypi.org`, which the upload endpoint, the test index and the
 * documentation share, and `files.pythonhosted.org`, which serves the files), the citation above
 * excepted. It is taken out first, and PYPI_NAMES_CLAIMS holds its sentence. The words `pending
 * publisher` are banned outside the section "PyPI names", which says why none is kept. The text is
 * read with its line breaks joined and in lower case, so a phrase that the file wraps over two
 * lines or capitalizes is found.
 */
const pypiProblems = (document: string): string[] => {
  const withoutCitation = document.replace(PYPI_CITATION, '');
  const everywhere = flat(withoutCitation).toLowerCase();
  const outsideNames = flat(
    withoutCitation.replace(sectionOf(withoutCitation, 'PyPI names'), ''),
  ).toLowerCase();
  return [
    ...[
      'publish-pypi',
      'gh-action-pypi-publish',
      'uv publish',
      'twine upload',
      'hatch publish',
      'poetry publish',
      'flit publish',
      'pdm publish',
      'trusted publishing',
      'pypi.org',
      'files.pythonhosted.org',
    ].filter((spelling) => everywhere.includes(spelling)),
    ...['pending publisher'].filter((spelling) => outsideNames.includes(spelling)),
  ];
};

/**
 * Where in RELEASE.md a text says to look: the headings that it names after the file (`RELEASE.md, "What github-release checks"`,
 * `RELEASE.md ("Release workflow", "What github-release checks")`), and the pointers that name a position in a list instead
 * (`RELEASE.md ("Release workflow", item 5)`, `RELEASE.md, item 5`), each as the text that matched, up to the number. The comment marks at the start
 * of a line are dropped and the text is read with its line breaks joined, so a pointer that a comment wraps is found. A number in a
 * list moves when a job is added, so a pointer by number is a defect, and a heading that the page does not have points at nothing.
 */
const releasePointersIn = (text: string): { headings: string[]; numbered: string[] } => {
  const joined = flat(text.replace(/^[ \t]*#[ \t]?/gm, ''));
  const headings: string[] = [];
  const numbered: string[] = [];
  for (const match of joined.matchAll(/RELEASE\.md,? ?\(?((?:"[^"]+",? ?)*)(item \d+)?/g)) {
    headings.push(...[...match[1].matchAll(/"([^"]+)"/g)].map((quoted) => quoted[1]));
    if (match[2] !== undefined) numbered.push(match[0].trim());
  }
  return { headings, numbered };
};

type InstallClaimSet =
  | 'python-warning'
  | 'python-digest'
  | 'python-environment'
  | 'python-spelling'
  | 'immutable-tag'
  | 'immutable-flag'
  | 'dotnet-notes'
  | 'checkout-python'
  | 'changelog-immutable'
  | 'changelog-requirements'
  | 'changelog-spelling';

/** The pre-release version, spelled as its tag spells it without the `v`, that the install page gives as the example of the Python spelling. */
const PRE_RELEASE = '1.1.0-rc.1';

/** The version in the example of a line from earlier instructions that the install page quotes: the first release's, which no release commit moves. */
const EARLIER_INSTRUCTIONS_VERSION = '1.0.0';

/** The requirements file of one version, as the install page names it: the version is in the name, so the file of another version is never installed in its place. */
const requirementsFileOf = (version: string): string => `requirements-cfq-${version}.txt`;

/** The name of that file as the page writes it in its commands, where the shell fills in the `version` that the page has set. */
const REQUIREMENTS_FILE = requirementsFileOf('${version}');

/** What the install block says on stderr before it stops, when `.venv` is the virtual environment that the shell has active. */
const ACTIVE_ENVIRONMENT_STOP =
  '.venv is the active environment, and this block deletes it: run deactivate first';

/**
 * The commands that make a virtual environment, as a page shows them: a line of a fenced block that starts with the command, and a
 * code span of the prose. Each is one line of text, with the blanks and line breaks inside it made one blank.
 */
const venvCommandsIn = (text: string): string[] => [
  ...[...text.matchAll(/^[ \t]*(python3? -m venv\b.*)$/gm)].map((found) => found[1].trim()),
  ...[...text.matchAll(/`+(python3? -m venv\b[^`]*)`+/g)].map((found) =>
    found[1].replace(/\s+/g, ' ').trim(),
  ),
];

/**
 * What is wrong with each command that makes an environment: it does not clear one that exists. pip keeps a package of the same
 * version that an environment already holds, downloads the wheel and checks its digest, and installs nothing, so the package that an
 * earlier install left there is the one that runs, and a local wheel of that version is skipped. The option is read as a word, in any
 * place among the options and the directory.
 */
const venvProblems = (commands: readonly string[]): string[] =>
  commands
    .filter((command) => !command.split(/\s+/).includes('--clear'))
    .map(
      (command) =>
        `\`${command}\` does not clear an environment that exists, which keeps its packages`,
    );

/** The names, the versions and the file name that the sentences of the install claims carry. Each has one place, so a rename fails there and in no set. */
interface InstallNames {
  /** The distribution name of the core wheel, which the other two Python packages depend on by name. */
  readonly core: string;
  /** The folders that NuGet writes for the two .NET packages, core first: the package id in lower case. */
  readonly nugetFolders: readonly [string, string];
  /** The pre-release version of the example of the Python spelling. */
  readonly pre: string;
  /** The version in the example of a lookup by name that earlier instructions held. */
  readonly earlier: string;
  /** The requirements file of the Python install. */
  readonly requirements: string;
}

/** The names of the install claims: the distribution and the package ids from the packages, the rest from the constants above. */
const installNames = (): InstallNames => {
  const [coreId, cdkId] = dotnetPackageIds();
  return {
    core: pythonDistributions()[0],
    nugetFolders: [coreId.toLowerCase(), cdkId.toLowerCase()],
    pre: PRE_RELEASE,
    earlier: EARLIER_INSTRUCTIONS_VERSION,
    requirements: REQUIREMENTS_FILE,
  };
};

/**
 * What the install page and the changelog say about installing from a Release, one set for each test that holds them, each phrase a
 * few words of the sentence that makes a claim. The names, versions and file names that the sentences carry come in as `names`,
 * which `installNames` reads from the packages and from the constants above, so no set holds one of them. The sets of the page are
 * held by the section or subsection that the test names: the Python warning and the requirements file by the Python subsection, the
 * .NET notes by the .NET subsection, the tag and the immutable flag by the whole section "Install from a GitHub Release", and the
 * checkout route by its own Python subsection. The sets of the changelog are held by its entry on the distribution.
 */
const installClaims = ({
  core,
  nugetFolders,
  pre,
  earlier,
  requirements,
}: InstallNames): Readonly<Record<InstallClaimSet, readonly string[]>> => ({
  'python-warning': [
    'This project publishes nothing to PyPI',
    'fetches whatever another party has registered under that name',
    `both depend on \`${core}\` by name`,
    'so the requirements file below lists the core wheel beside the others',
    'pip meets that dependency from the Release and not from an index',
    'Delete the line of a wheel you do not use',
    `keep the \`${core}\` line whichever lines you delete`,
    'because the other two depend on it by name',
    'A line that names one of the three without a URL',
    `such as \`${core}==${earlier}\` from earlier instructions`,
    'is a lookup by name: delete it',
  ],
  'python-digest': [
    'so the fragment shows that the wheel and the `SHA256SUMS` of the Release agree',
    'it is not a pin to bytes that you checked yourself',
    `Keep \`${requirements}\` with its digests`,
    'install from it later and in CI',
    'held to the bytes it names and not to whatever the Release serves then',
    'The block stops, with a message on stderr and a status that is not 0, when the file of that `version` is missing or empty',
    'because pip installs nothing from an empty file and exits 0',
    'and it does so before it touches `.venv`, so a `.venv` that is there stays as it was',
    'A script that runs the block under `set -e` stops there as well',
    'the install reads the file of that version only: the file of an earlier version is never installed in its place, and when the block above failed and no file of that version was kept, the install stops',
  ],
  'python-environment': [
    'into a new virtual environment',
    'The block deletes the directory `.venv` and builds it again',
    'so it removes what `.venv` holds now',
    'it stops while `.venv` is the virtual environment that is active in the shell: run `deactivate` first',
    '`--clear` empties `.venv` when it exists',
    'pip keeps a package of the same version that the environment already holds',
    'It downloads the wheel and checks its digest, and then installs nothing',
    'what runs is not the wheel that the digest names',
    'An environment that has ever installed one of these names by name is rebuilt, not reused',
    'Install them into an environment that `python3 -m venv --clear .venv` made',
    'pip skips a local wheel when the environment already holds the same version',
    'the wheel you checked is not the one that is installed',
  ],
  'python-spelling': [
    'The file names of the Python wheels and sdists carry the PEP 440 spelling of the version',
    'while the files of the other languages keep the spelling of the tag',
    'Set `tag` to the tag you install and `version` to that spelling of its version',
    'is then the `<release>` of the other commands',
    `as every wheel does when \`version\` is spelled as the tag spells a pre-release (\`${pre}\`)`,
    'The `${...:?}` then makes the command that writes the file fail and name the variable',
    'the `mv` after it does not run',
    `so a \`${requirements}\` that you kept from an earlier run for that version stays as it was`,
    'Its wheel carries the version of the Release, as the other wheels do',
    'the release workflow stops unless the version of the adapter is the one of the tag',
  ],
  'immutable-tag': [
    'The tag in the URL is the version pin',
    'the assets and the tag of a Release that GitHub reports as immutable cannot change',
    'prints `true` for a Release that is immutable',
    'which the Release page shows as an Immutable label below its title',
    'Release immutability applies only to the Releases that were published after the setting was switched on',
  ],
  'immutable-flag': [
    'Without the GitHub CLI, the public API answers the same question with no login',
    'Node (22.13 or later, as above) reads the answer as JSON whatever way the API lays it out',
    'That command prints `true` for a Release that is immutable, too',
    'stops with an error that names the HTTP status when GitHub answers with anything but success',
    'Only `true` confirms it',
    '`false` means the Release can still be changed',
    'so its tag and its `SHA256SUMS` pin nothing',
    '`undefined`, an error or no output confirms nothing',
    'Do not install from a Release until you have read `true`',
  ],
  'dotnet-notes': [
    'do not add them with `dotnet add package`',
    '(`dotnet package add` in the .NET 10 SDK)',
    'which sends the package names to every configured source, nuget.org included, whatever the mapping says',
    'older tooling ignores it',
    `delete the folders \`${nugetFolders[0]}\` and \`${nugetFolders[1]}\` (NuGet writes a package id in lower case)`,
    'from the folder that `dotnet nuget locals global-packages --list` prints, and restore again',
    'leaves every other package of the folder as it is',
  ],
  'checkout-python': [
    'Name the local core wheel in the same command as the wheel you install',
    'so a checkout has no wheel for it until you build one',
    'The build goes to a new temporary directory',
    'finds one file and not the wheels that earlier builds left behind',
    'To work on the adapter itself, use the editable install in its README',
    'the warning in the Python section of "Install from a GitHub Release" applies here as well',
  ],
  'changelog-immutable': [
    'or a `node -e` read of the public API when the GitHub CLI is not installed',
    'immutability applies only to the Releases published after the setting was on',
  ],
  'changelog-requirements': [
    'sets the tag and the version once and writes a requirements file named by the version, with one line for each wheel',
    "the adapter's included",
    'each at its tag-pinned URL and pinned to its digest in `SHA256SUMS`',
    'one `pip install -r` installs the file',
    'A wheel that the Release does not list stops the command that writes the file, which leaves the file that was there as it was',
    'the install command stops, with a message, on a file of that version that is missing or empty, so nothing is installed unpinned',
    'the file of an earlier version is never installed in its place',
    'The environment is made with `python3 -m venv --clear .venv`',
    'because pip keeps a package of the same version that an environment already holds',
    'That command comes after the check of the file, so a run that stops leaves `.venv` as it was',
    'the block stops while `.venv` is the active environment',
  ],
  'changelog-spelling': [
    'the wheels and sdists of the Python packages carry the PEP 440 spelling of the version',
    "where the files of the other languages keep the tag's",
  ],
});

const INSTALL_CLAIMS = installClaims(installNames());

/**
 * The files of the repository that a text names in backticks, each once: a token with a file extension, as `docs/install.md`,
 * `README.md` or `.projenrc.ts`. A bare name of a workflow file (`ci.yml`) is the file of that name under .github/workflows, and a
 * file of the owner's that the repository does not hold (`scripts/scrub-denylist.local.txt`) is left out.
 */
const repositoryFilesNamedIn = (text: string): string[] =>
  [
    ...new Set(
      [...text.matchAll(/`([\w./-]+\.(?:md|ts|toml|ya?ml|json|txt|sh|js))`/g)].map(
        (match) => match[1],
      ),
    ),
  ]
    .filter((name) => !name.includes('.local.'))
    .map((name) => (/^[\w-]+\.ya?ml$/.test(name) ? `.github/workflows/${name}` : name));

describe('GitHub Releases are the distribution channel', () => {
  const release = read('RELEASE.md');
  const distribution = flat(sectionOf(release, 'Distribution: GitHub Releases'));
  const registries = flat(sectionOf(release, 'Registry releases (later, owner-gated)'));

  test('RELEASE.md opens its publishing sections with the GitHub Release channel', () => {
    expect(distribution).not.toBe('');
    expect(release.indexOf('## Distribution: GitHub Releases')).toBeLessThan(
      release.indexOf('## Registry releases (later, owner-gated)'),
    );
    expect(distribution).toContain('GitHub Release');
    expect(distribution).toContain(`github.com/${repositorySlug()}`);
  });

  test('the distribution section lists every asset kind and the sha256 checksums file', () => {
    for (const asset of [
      'dist/js/*.tgz',
      'dist/python/*.whl',
      'sdist',
      'dist/java/',
      'jar',
      'pom',
      'dist/dotnet/*.nupkg',
      'dist/go/',
    ]) {
      expect(distribution).toContain(asset);
    }
    expect(distribution).toMatch(/SHA256SUMS/);
    expect(distribution).toMatch(/sha256/i);
    // A download of some of the assets is checked beside its SHA256SUMS: the option skips the files that were not downloaded.
    expect(distribution).toContain('sha256sum -c --ignore-missing SHA256SUMS');
  });

  test('the release publishes to no registry, and the registry steps sit under the later section', () => {
    expect(distribution).toContain('The release publishes to no registry');
    expect(registries).not.toBe('');
    for (const registry of ['npm publish', 'Maven Central', 'dotnet nuget push', 'Go']) {
      expect(registries).toContain(registry);
      expect(distribution).not.toContain(registry === 'Go' ? 'go proxy' : registry);
    }
    // No step publishes the Python packages, by CI or by hand.
    expect(registries).not.toContain('uv publish');
    expect(registries).toMatch(/namespace/i);
    expect(registries).toMatch(/owner/i);
  });

  test('the distribution section says the tag in an asset URL is the version pin, and that only a Release that GitHub reports as immutable cannot change', () => {
    expect(distribution).toContain('The tag in an asset URL is the version pin');
    expect(distribution).toContain(
      'the assets and the tag of a Release that GitHub reports as immutable cannot change',
    );
    // The page of the install says the same (below). A Release that was published before the setting was on can still be changed,
    // so neither text says it of every published Release, or of a Release for as long as the setting is on.
    expect(distribution).not.toContain('the assets of a published Release cannot change');
    expect(distribution).not.toContain('with release immutability on, the assets');
  });

  test('the distribution section lists the wheel and the sdist of the Python adapter under the names its pyproject.toml sets, at the version of the release', () => {
    const adapter = adapterIdentity();
    expect(adapter.name).toBe('cfq-sqlalchemy');
    const file = wheelName(adapter.name);
    expect(distribution).toContain(
      'the Python adapter `cfq-sqlalchemy`, from `adapters/python/cfq-sqlalchemy`',
    );
    expect(distribution).toContain(`\`${file}-<version>-py3-none-any.whl\``);
    expect(distribution).toContain(`\`${file}-<version>.tar.gz\``);
    expect(
      missingPhrases(distribution, [
        "The version is the release's",
        "the workflow stops unless the `version` in the adapter's `pyproject.toml` is the tag's",
        'carry the PEP 440 spelling of it',
      ]),
    ).toEqual([]);
  });

  test('the three Python packages carry the version of the release, which is the one of the tag', () => {
    // The workflow stops unless each of the three says the tag's version, so a file name is made by one release only.
    const packageVersion = manifestOf('core').version;
    expect(manifestOf('cdk').version).toBe(packageVersion);
    expect(adapterIdentity().version).toBe(packageVersion);
  });

  test('the old per-registry heading is gone', () => {
    expect(release).not.toContain('## Publishing steps (owner, per registry; none run by CI)');
  });
});

describe('RELEASE.md describes the release workflow', () => {
  const release = read('RELEASE.md');
  const section = flat(sectionOf(release, 'Release workflow'));
  /** The subsection that describes what github-release checks, which the item of the list and the comments of the workflow point at. */
  const githubChecks = flat(
    subsectionOf(sectionOf(release, 'Release workflow'), GITHUB_CHECKS_HEADING),
  );
  const workflow = parse(read('.github/workflows/release.yml')) as ReleaseWorkflow;
  const jobIds = Object.keys(workflow.jobs);
  /** What the reader finds in the script of github-release: the one edit, every fact true. */
  const jobPublishes: PublishEdit = {
    setsTagTitleNotes: true,
    notesFromSums: true,
    oneEdit: true,
    tagReadLast: true,
  };
  /** True when the text holds every one of the phrases. */
  const says = (text: string, ...phrases: string[]): boolean =>
    missingPhrases(text, phrases).length === 0;

  test('the section sits after the distribution and before the build description', () => {
    expect(section).not.toBe('');
    expect(release.indexOf('## Distribution: GitHub Releases')).toBeLessThan(
      release.indexOf('## Release workflow'),
    );
    expect(release.indexOf('## Release workflow')).toBeLessThan(
      release.indexOf('## What the build produces'),
    );
  });

  test('it names the workflow file and every job of that file', () => {
    expect(section).toContain('.github/workflows/release.yml');
    expect(jobIds.length).toBeGreaterThan(0);
    for (const id of jobIds) expect(section).toContain(`\`${id}\``);
  });

  test('the numbered list of jobs follows the needs of the workflow: it names every job once, and each job comes after the jobs it needs', () => {
    // The list follows "The jobs run in this order", so the order is read against the graph of the workflow and not as a sentence.
    const listed = [...sectionOf(release, 'Release workflow').matchAll(/^\d+\. `([a-z-]+)`/gm)].map(
      (match) => match[1],
    );
    expect([...listed].sort()).toEqual([...jobIds].sort());
    const needsOfId = (id: string): string[] => needsOf(workflow.jobs[id]);
    expect(jobIds.flatMap(needsOfId).length).toBeGreaterThan(0);
    for (const id of listed) {
      for (const need of needsOfId(id)) {
        expect([id, need, listed.indexOf(need) < listed.indexOf(id)]).toEqual([id, need, true]);
      }
    }
  });

  test('verify-tag takes exactly the pre-release labels that a Python file name is spelled from and no number with a leading zero, and the section names them and says why no other is taken', () => {
    // The labels come from the table that spells a tag as a PEP 440 version, so a label cannot be taken by the workflow that the
    // file names of the three Python packages are not spelled from.
    const labels = Object.keys(PRE_RELEASE_LABELS);
    const form = /\[\[ "\$\{tag\}" =~ (\S+) \]\]/.exec(read('.github/workflows/release.yml'))?.[1];
    expect(form).toBe(
      String.raw`^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-(${labels.join('|')})\.(0|[1-9][0-9]*))?$`,
    );
    for (const label of labels) {
      expect([label, section.includes(`\`-${label}.<n>\``)]).toEqual([label, true]);
    }
    expect(section).toContain('No number has a leading zero');
    expect(section).toContain('refuses any other suffix');
    expect(section).toContain('spells `-pre.<n>` as `.dev<n>`');
  });

  test('no step or setting of a PyPI upload is left in RELEASE.md, and the section names PyPI only for what the workflow does not do and what it fetches', () => {
    // The spellings of an upload are what is banned (pypiProblems): the section may still say that the workflow uses no PyPI
    // environment or publisher, and where the hashed build requirements of the adapter come from, which the bare word would have
    // refused. The upload commands, the publish job and action, the name of the feature that registers a publisher and every address
    // of the host are banned everywhere in the file, the one citation of the section "PyPI names" excepted, which stands in the file
    // once. The words of a registration of a publisher are banned outside that section, which says why none is kept.
    expect(sectionOf(release, 'PyPI names')).not.toBe('');
    expect(release.split(PYPI_CITATION)).toHaveLength(2);
    expect(pypiProblems(release)).toEqual([]);
    // The reader finds each spelling in the forms that a page can write it (planted control, one input for each): wrapped over two
    // lines, capitalized, as the host of the upload endpoint, of the test index or of a project page, and beside the citation. The
    // section "PyPI names" is exempt from the words of a pending publisher only, and the citation alone raises nothing.
    const plantedNames =
      '## PyPI names\n\nA pending publisher claims nothing.\n\n## Next\n\ntext\n';
    for (const [text, found] of [
      ['the publish-pypi job', ['publish-pypi']],
      ['uses: pypa/gh-action-pypi-publish@release/v1', ['gh-action-pypi-publish']],
      ['run uv\npublish', ['uv publish']],
      ['run `twine upload dist/*`', ['twine upload']],
      ['the Trusted\nPublishing of the index', ['trusted publishing']],
      ['https://upload.pypi.org/legacy/', ['pypi.org']],
      ['https://test.pypi.org/simple/', ['pypi.org']],
      ['the files of PyPI.org', ['pypi.org']],
      [`${PYPI_CITATION} and https://pypi.org/project/cfq-core/`, ['pypi.org']],
      ['a pending\npublisher claims nothing', ['pending publisher']],
      [`${plantedNames}\nA pending publisher here.\n`, ['pending publisher']],
      ['## PyPI names\n\nTrusted publishing claims nothing.\n', ['trusted publishing']],
      [plantedNames, []],
      [`The page of the PyPI documentation (${PYPI_CITATION}) says it.`, []],
      ['The names of PyPI are not claimed.', []],
    ] as [string, string[]][]) {
      expect([text, pypiProblems(text)]).toEqual([text, found]);
    }
    expect(flat(release)).not.toContain('`pypi` environment');
    // What the workflow does not use is said once, with the reason an old tag still matters. The two facts that the claims rest on are
    // read where they are held in full, and not again here: the one job that waits on an environment is `github-release`, on
    // `release` (the test of the environments, below), and the workflow has the `verify-tag` job that the owner tags for (the list of
    // jobs, which names every job of the workflow, and the test of the facts, which reads that job).
    expect(missingPhrases(section, NO_PYPI_CLAIMS)).toEqual([]);
  });

  test('the reader of the PyPI spellings finds the publish command of each build tool and the host of the files, in the forms a page can write them (planted control)', () => {
    // The publish commands of hatch, poetry, flit and pdm upload to the index as `uv publish` and
    // `twine upload` do, and the files of the index are served from files.pythonhosted.org, which
    // is no address of pypi.org. Each is found wrapped over two lines, capitalized and in code, in
    // the section "PyPI names" too, which is exempt from the words of a pending publisher only.
    for (const [text, found] of [
      ['run hatch publish', ['hatch publish']],
      ['run `poetry publish --build`', ['poetry publish']],
      ['run flit\npublish', ['flit publish']],
      ['Run PDM Publish', ['pdm publish']],
      ['## PyPI names\n\nRun hatch publish here.\n', ['hatch publish']],
      ['https://files.pythonhosted.org/packages/', ['files.pythonhosted.org']],
      ['the files of Files.PythonHosted.org', ['files.pythonhosted.org']],
      ['hatchling builds, and poetry, flit and pdm are named without a command', []],
    ] as [string, string[]][]) {
      expect([text, pypiProblems(text)]).toEqual([text, found]);
    }
  });

  test('RELEASE.md says the PyPI names are the owner to claim, that nothing here claims one, why the install page lists the core wheel with the others, and why no pending publisher is registered ahead of a claim', () => {
    const names = flat(sectionOf(release, 'PyPI names'));
    expect(names).not.toBe('');
    // It follows the registry steps, which hold no step for PyPI.
    expect(release.indexOf('## Registry releases (later, owner-gated)')).toBeLessThan(
      release.indexOf('## PyPI names'),
    );
    // The claims of the section, with the three names read from the packages. Two of the claims say that the CDK package and the
    // adapter depend on the core distribution by name, which is why the install page lists the core wheel with the others, each with
    // its digest: the lines after this read that dependency from the two packages (the peer dependencies of the CDK package, the
    // `dependencies` of the pyproject.toml of the adapter), so that a package that stops depending on the core one fails here and
    // not only on the page. Claiming is the owner's first upload and no step of the workflow or of this file, and a pending publisher
    // claims nothing, which is why none is kept (the primary source is cited).
    const [core, cdk, adapter] = pythonDistributions();
    expect(
      missingPhrases(names, [
        ...PYPI_NAMES_CLAIMS,
        `Until the owner claims the names ${namesOfThree()}`,
        `\`${cdk}\` and \`${adapter}\` depend on \`${core}\` by name`,
      ]),
    ).toEqual([]);
    const corePackage = manifestOf('core').name;
    const cdkManifest = manifestOf('cdk');
    const adapterPyproject = read(ADAPTER_PYPROJECT);
    expect(dependOnCore(cdkManifest, corePackage, adapterPyproject, core)).toEqual({
      cdk: true,
      adapter: true,
    });
    // The reader finds each way to lose the dependency (planted control): a CDK package with no peer dependency on the core package,
    // an adapter that lists no core distribution, the core distribution spelled as an installer reads it as the same name, and a
    // `dependencies` list on one line.
    const noPeer = { ...cdkManifest, peerDependencies: { 'aws-cdk-lib': '^2.156.0' } };
    expect(dependOnCore(noPeer, corePackage, adapterPyproject, core).cdk).toBe(false);
    const adapterReads = (pyproject: string): boolean =>
      dependOnCore(cdkManifest, corePackage, pyproject, core).adapter;
    const withoutCore = adapterPyproject.replace(`  "${core}",\n`, '');
    expect(withoutCore).not.toBe(adapterPyproject);
    expect(adapterReads(withoutCore)).toBe(false);
    const respelled = adapterPyproject.replace(
      `"${core}"`,
      `"${core.toUpperCase().replace('-', '_')}"`,
    );
    expect(respelled).not.toBe(adapterPyproject);
    expect(adapterReads(respelled)).toBe(true);
    const oneLine = '[project]\nname = "x"\ndependencies = ["sqlalchemy>=2.0,<3"]\n';
    expect(adapterReads(oneLine)).toBe(false);
    expect(adapterReads(oneLine.replace('sqlalchemy>=2.0,<3', core))).toBe(true);
    // The changelog says that the owner claims the names, in one sentence of its entry on the release workflow, and sends the reader
    // to this page for the rest. The entry is read by itself, so a sentence of another entry cannot stand for it.
    const claimed = [...CHANGELOG_PYPI_CLAIMS, `the PyPI names ${namesOfThree()}`];
    const workflowEntry = changelogEntry('workflow');
    expect(missingPhrases(workflowEntry, claimed)).toEqual([]);
    expect(inOneSentence(workflowEntry, claimed)).toBe(true);
    // The reader holds the claim to the entry and to one sentence (planted control): the same words in another item, or in the item
    // of an older release, meet nothing, and the parts of the claim in two sentences of the entry are no claim. The text as a whole
    // does hold them, which is what a read of the whole file would have taken for the claim.
    const sentence = `The owner has to claim the PyPI names ${namesOfThree()} with a first upload, and anyone can register them until then.`;
    const planted = [
      '## Unreleased',
      '',
      `- ${CHANGELOG_ENTRIES.workflow}. It builds the packages.`,
      `- Another item. ${sentence}`,
      '',
      '## 1.0.0: older',
      '',
      `- An older item. ${sentence}`,
      '',
    ].join('\n');
    expect(missingPhrases(flat(planted), claimed)).toEqual([]);
    expect(missingPhrases(changelogEntryOf(planted, 'workflow'), claimed)).toEqual(claimed);
    const apart = `- ${CHANGELOG_ENTRIES.workflow}. ${sentence.replace(', and anyone', '. Some say anyone')}`;
    expect(missingPhrases(changelogEntryOf(apart, 'workflow'), claimed)).toEqual([]);
    expect(inOneSentence(changelogEntryOf(apart, 'workflow'), claimed)).toBe(false);
  });

  test('no tracked markdown file tells a reader to install one of the three names by name, in any spelling of the name or of the installer, and the sentence of the install page that refuses the command is the only place that holds it (planted control)', () => {
    const distributions = pythonDistributions();
    // RELEASE.md says that no page does, so every tracked markdown file is read. The list is read before it is trusted: a tree
    // that git cannot list gives an empty one, and then nothing would be checked.
    const pages = trackedMarkdown();
    for (const known of [
      'README.md',
      'RELEASE.md',
      'CHANGELOG.md',
      'docs/install.md',
      'packages/core/README.md',
      'adapters/python/cfq-sqlalchemy/README.md',
    ]) {
      expect(pages).toContain(known);
    }
    // The one exemption is the first paragraph of the Python subsection of the install page, which names the command once, to
    // refuse it. The reader still finds the command there, so that the exemption covers that one command and nothing else.
    const install = read('docs/install.md');
    const warning = subsectionOf(
      sectionOf(install, 'Install from a GitHub Release'),
      'Python',
    ).split('\n\n')[1];
    expect(install.split(warning)).toHaveLength(2);
    expect(namedInstalls(warning, distributions)).toEqual([`pip install ${distributions[0]}`]);
    for (const page of pages) {
      const text = page === 'docs/install.md' ? install.replace(warning, '') : read(page);
      expect([page, namedInstalls(text, distributions)]).toEqual([page, []]);
    }
    // The reader finds the name in each way that a page can write it (planted control, one input for each case): after the value of
    // an option, with a version, extras, a marker, a comma list or a specifier, quoted, on a line that continues another; as an
    // underscore, case or dot spelling that the installer reads as the same name; in a sentence, in backticks, with the full stop
    // after it, in a code span that the text wraps over two lines; as the argument of the other installers; and in a sentence of
    // plain words that holds a code span beside the command, that the text wraps over two lines, that is an item of a list whose
    // line wraps, or whose name stands in backticks after the installer.
    for (const command of [
      'pip install cfq-core',
      'pip3 install cfq-cdk==1.0.0',
      'python3 -m pip install --upgrade "cfq-sqlalchemy"',
      'uv pip install --python .venv cfq-sqlalchemy',
      'uv pip install --python .venv \\\n  ../core.whl \\\n  cfq-cdk[extra]>=1',
      'pip install cfq_core',
      'pip install CFQ-Core',
      'pip install Cfq.Cdk',
      'pip install "cfq-core; python_version >= \'3.9\'"',
      'pip install cfq-core,cfq-cdk',
      'pip install cfq-core<2',
      'pip install cfq-core~=1.0',
      'pip install cfq-core!=1.0.1',
      'pip install cfq-core@1.0.0',
      'Run `pip install cfq-core` first.',
      'Run `pip install\ncfq-core` first.',
      'Then run "pip install cfq-sqlalchemy".',
      'To install it, run pip install cfq-core.',
      'Run pip install cfq-core, then see `docs/install.md`.',
      'Run pip install\ncfq-core first.',
      'Run pip install `cfq-core` first.',
      '- Run pip install\n  cfq-sqlalchemy first.',
      'pipx install cfq-core',
      'uv add cfq-cdk',
      'uv tool install cfq-core',
      'poetry add "cfq-core>=1"',
      '```sh\npip install cfq_cdk\n```',
      // An item of a numbered list and a row of a table are each a command of their own.
      '1. pip install cfq-core',
      '| pip install cfq-core |',
    ]) {
      expect([command, installsByName(command)]).toEqual([command, true]);
    }
    // It passes a wheel path or file name, an sdist, a direct reference to a URL spelled with and
    // without spaces (to a wheel, and to a repository, which is no file name), a path to a project
    // (one that ends in the name and a slash included), a requirements file, the name of another
    // project, a sentence that installs nothing, a command that is no install, and a name that
    // stands outside the code span of a whole install command beside it, in the next sentence, in
    // the next item of a list (a bullet and a number) or in the next row of a table.
    for (const command of [
      'uv pip install --python .venv ../../../packages/core/dist/python/cfq_core-*.whl',
      'pip install cfq_core-1.0.0-py3-none-any.whl',
      'pip install cfq-core-1.0.0.tar.gz',
      'pip install "cfq-core @ https://example.test/cfq_core-1.0.0-py3-none-any.whl#sha256=ab"',
      'pip install cfq-core@https://example.test/cfq_core-1.0.0-py3-none-any.whl',
      'pip install cfq-core@git+https://example.test/cfq-core.git',
      'pip install cfq-core/',
      "uv pip install --python .venv -e '.[sqlmodel,test]' adapters/python/cfq-sqlalchemy",
      'pip install -r requirements-cfq.txt',
      'pip install cfq-corelib',
      'cfq-core is a name that nobody here has claimed',
      'Run `pip install -r requirements-cfq.txt`, which lists `cfq-core` and the others.',
      'pip list | grep cfq-core',
      '```sh\nuv add --dev pytest\n```\nThe name `cfq-core` is not installed by name.',
      'Run pip install -r requirements-cfq.txt. The name cfq-core is yours to claim.',
      '- Do not run pip install\n- cfq-core is not on PyPI',
      '1. Run pip install -r requirements-cfq.txt\n2. Check that cfq-core is listed',
      '| Command | pip install -r requirements-cfq.txt |\n| Name | cfq-core |',
    ]) {
      expect([command, installsByName(command)]).toEqual([command, false]);
    }
  });

  test('a link is read as its text and the marks of emphasis at the edges of a word are taken off, so a name that a page links or emphasizes is still installed by name (planted control)', () => {
    // A reader of the page sees the text of a link and no `_`, `*`, `**` or `~~` around a word. The
    // name is found as the text of a link (inline, by reference, with a code span as its text, or
    // as the whole command), in each kind of emphasis, with a full stop after the mark, in
    // emphasis that holds a link, and with the installer inside the emphasis.
    for (const command of [
      'pip install [cfq-core](https://example.test/cfq-core)',
      'Run pip install [cfq-core](https://example.test/cfq-core).',
      'pip install [`cfq-core`](https://example.test/cfq-core)',
      'Run [pip install cfq-core](https://example.test/install).',
      'pip install [cfq-core][package]',
      'pip install *cfq-core*',
      'pip install **cfq-core**',
      'pip install _cfq-core_',
      'Run pip install __cfq-core__.',
      'pip install ~~cfq-core~~',
      'pip install _[cfq-core](https://example.test/cfq-core)_',
      'Run _pip install cfq-core_ first.',
    ]) {
      expect([command, installsByName(command)]).toEqual([command, true]);
    }
    // The target of a link is no name, the text of a link is no name when it names none, and the
    // emphasized name of the next sentence is no argument of the installer before it.
    for (const command of [
      'Run pip install -r [requirements](https://example.test/cfq-core/requirements.txt).',
      'pip install [the core wheel](https://example.test/cfq_core-1.0.0-py3-none-any.whl)',
      'Run pip install -r requirements-cfq.txt. _cfq-core_ is yours to claim.',
    ]) {
      expect([command, installsByName(command)]).toEqual([command, false]);
    }
  });

  test('a name after a code span that holds an installer and no argument of it is an argument of that installer, up to the end of its sentence or the stop that ends the words sooner (planted control)', () => {
    // A code span that holds an installer and an argument of it is the whole command, and the words
    // beside it are no arguments. A span that ends at the installer, or has only options after it,
    // is not: its arguments stand outside it, so the words that follow it in the sentence are read
    // as the words after an installer in plain text, up to the end of the sentence or the first
    // stop (the test of the stops below holds them).
    for (const command of [
      'Run `pip install` cfq-core.',
      'Run `pip install` `cfq-core`.',
      'Run `pip install --upgrade` cfq-cdk first.',
      'Run `uv pip install` cfq-sqlalchemy.',
      'Run `pip install`\ncfq-core first.',
      '1. Run `pip install` cfq-core',
      // A span that holds several installers is bare when the words after one of them hold no
      // argument of it: here the first installer holds a requirements file and the last holds none.
      'Run `pip install -r requirements-cfq.txt && pip install` cfq-core.',
      'Run `uv pip install -r requirements-cfq.txt && uv tool install` cfq-core.',
    ]) {
      expect([command, installsByName(command)]).toEqual([command, true]);
    }
    // The span with its argument inside stays the whole command, and a name in the next sentence is
    // no argument of the span. So does a span in which each of its installers holds an argument.
    for (const command of [
      'Run `pip install -r requirements-cfq.txt`, which lists `cfq-core` and the others.',
      'Run `pip install`. The name cfq-core is yours to claim.',
      'Run `pip install -r requirements-cfq.txt && pip install -r requirements-dev.txt` cfq-core.',
      'Run `pip install -r requirements-cfq.txt && uv add -r requirements-dev.txt` cfq-core.',
    ]) {
      expect([command, installsByName(command)]).toEqual([command, false]);
    }
  });

  test('in a code span that holds an installer, an option and the one word after it are no argument of the installer, unless the option takes no value, so a name after the span is installed by name (planted control)', () => {
    // The house style is an option and its value as two words (`--python .venv`, as ci.yml writes
    // it). The value belongs to the option, so a span in which every word is an option, or the word
    // right after an option that takes a value, has no argument of the installer, and the words
    // after it in the sentence are read as arguments. Besides the options whose value is what an
    // installer installs (the next tests hold them), the reader names no option that takes a
    // value, since a list of them fails open: an option that it lacks would make the span a whole
    // command, and the name after the span would go unread with no sign. It names the options that
    // take none (a test below holds them), and that list fails closed: an option that it lacks is
    // read as taking the word after it. One input for each kind of option that takes a value: the
    // environment, the sources, the constraint files, the place of the install, the platform and
    // the kinds of file, and the settings of a build, then resolution, caches, networks, output,
    // extras and groups, and last a value after an equals sign or in quotes and an option that no
    // reference lists.
    for (const command of [
      'Run `uv pip install --python .venv` cfq-core.',
      'Run `pip install -i https://test.pypi.org/simple/` cfq-core.',
      'Run `pip install -c constraints.txt` cfq-cdk.',
      'Run `pip install --target lib` cfq-core.',
      'Run `pip install --platform manylinux2014_x86_64` cfq-core.',
      'Run `pip install --only-binary :all:` cfq-core.',
      'Run `pip install -C editable_mode=strict` cfq-core.',
      'Run `uv pip install --python .venv --upgrade` cfq-sqlalchemy.',
      'Run `uv pip install --upgrade --python .venv` cfq-core.',
      'Run `uv pip install --python .venv --index-url https://example.test/simple` cfq-core.',
      'Run `uv pip install --python .venv --build-constraints tools/constraints.txt` cfq-core.',
      'Run `uv pip install --python .venv`\ncfq-core first.',
      '| `uv pip install --python .venv` cfq-core |',
      // Resolution, caches, networks, output, extras and groups, and the source of a package.
      'Run `pip install --upgrade-strategy eager` cfq-core.',
      'Run `uv pip install --index-strategy unsafe-best-match` cfq-core.',
      'Run `pip install --cache-dir /tmp/c` cfq-core.',
      'Run `pip install --cert ca.pem` cfq-core.',
      'Run `pip install --proxy http://proxy.example.test:3128` cfq-core.',
      'Run `pip install --timeout 30` cfq-core.',
      'Run `pip install --extra-index-url https://a.test/simple --trusted-host a.test` cfq-core.',
      'Run `uv pip install --keyring-provider subprocess` cfq-core.',
      'Run `pip install --progress-bar off` cfq-core.',
      'Run `uv pip install --color never` cfq-core.',
      'Run `uv pip install --extra test` cfq-core.',
      'Run `uv add --group dev` cfq-core.',
      'Run `poetry add --group dev` cfq-core.',
      'Run `poetry add --source internal` cfq-core.',
      // A value after an equals sign stays in the word of its option, a quoted value is one word,
      // and an option that no reference lists takes the word after it like any other.
      'Run `uv pip install --python=.venv` cfq-core.',
      'Run `uv pip install --python "my env/bin/python"` cfq-core.',
      'Run `uv pip install --some-future-option value` cfq-core.',
      // A flag that no list holds, followed by a path, reads as an option and its value, so the
      // name after the span is read as an argument although the span holds one. This is accepted: a
      // page written that way is flagged where someone can see it, and a list of the options that
      // take a value would miss every option that it lacks without a sign. Letters glued into one
      // short option (`-ef`) are a word that no list holds as well, the same as a repeat (`-vv`).
      'Run `pip install --no-build-isolation ../core.whl` cfq-cdk.',
      'Run `pipx install -ef .` cfq-core.',
    ]) {
      expect([command, installsByName(command)]).toEqual([command, true]);
    }
    // A word that is no option and does not follow an option that takes a value is an argument of
    // the installer, so the span that holds it is the whole command: a path after the value of an
    // option, after an option whose value follows an equals sign, and the words after a flag that
    // takes no value (`--no-deps ../core.whl`, a flag that the installer lists).
    for (const command of [
      'Run `uv pip install --python .venv ../core.whl` cfq-core.',
      'Run `uv pip install --python=.venv ../core.whl` cfq-core.',
      'Run `pip install --upgrade pip setuptools` cfq-core.',
      'Run `pip install --no-deps ../core.whl` cfq-cdk.',
    ]) {
      expect([command, installsByName(command)]).toEqual([command, false]);
    }
  });

  test('an option whose value is what an installer installs holds its argument in the span, in each spelling and for each installer that has the option (planted control)', () => {
    // `-r`, `--requirement` and `--requirements` are read as taking a requirements file in every
    // installer, and `-e`, `--editable`, `--group` and `--requirements-from-script` as taking what
    // is installed in `pip install` and `uv pip install`: a project, a dependency group, the
    // dependencies of a script. A span that holds one together with its value is the whole
    // command, whether the value is the word after the option (as its reference gives it), after
    // an equals sign, or glued to a short option, so the name beside the span is no argument of
    // it. A span that ends at the option, with its value after the span, holds no argument (the
    // next test). The rest is by installer. `--editable` is a flag in `uv add`, `uv tool install`,
    // `pipx install` and `poetry add`, and `-e` is its short form in the last three, so the
    // project that they go with is the word after them, an argument of the installer (the test two
    // after this one). `--group` of `uv add` and `poetry add` says where the name goes, and the
    // options of `uv tool install` and `pipx install` that name more to install beside the
    // package, which both commands still need, are options like any other there: each takes the
    // word after it and leaves the span bare.
    for (const command of [
      // pip install, https://pip.pypa.io/en/stable/cli/pip_install/
      'Run `pip install -r requirements-cfq.txt` cfq-core.',
      'Run `pip install -rrequirements-cfq.txt` cfq-core.',
      'Run `pip install --requirement requirements-cfq.txt` cfq-core.',
      'Run `pip install --requirement=requirements-cfq.txt` cfq-core.',
      'Run `pip install -e .` cfq-core.',
      'Run `pip install -e.` cfq-core.',
      'Run `pip install --editable .` cfq-core.',
      'Run `pip install --editable=.` cfq-core.',
      'Run `pip install --requirements-from-script tools/script.py` cfq-core.',
      'Run `pip install --group dev` cfq-core.',
      'Run `pip install --group=dev` cfq-core.',
      // uv pip install, https://docs.astral.sh/uv/reference/cli/#uv-pip-install
      'Run `uv pip install --requirements requirements-cfq.txt` cfq-core.',
      'Run `uv pip install --requirements=requirements-cfq.txt` cfq-core.',
      'Run `uv pip install --requirement requirements-cfq.txt` cfq-core.',
      'Run `uv pip install -e .` cfq-core.',
      'Run `uv pip install --editable .` cfq-core.',
      'Run `uv pip install --group dev` cfq-core.',
      'Run `uv pip install --python .venv -r requirements-cfq.txt` cfq-core.',
      'Run `uv pip install --python .venv -e .` cfq-core.',
      // uv add, https://docs.astral.sh/uv/reference/cli/#uv-add
      'Run `uv add -r requirements-cfq.txt` cfq-core.',
      'Run `uv add --requirement requirements-cfq.txt` cfq-core.',
      'Run `uv add --requirements requirements-cfq.txt` cfq-core.',
      'Run `uv add --editable ../core` cfq-core.',
      // uv tool install, https://docs.astral.sh/uv/reference/cli/#uv-tool-install
      'Run `uv tool install -e .` cfq-core.',
      // pipx install, https://pipx.pypa.io/stable/reference/cli.html
      'Run `pipx install --editable .` cfq-core.',
      // poetry add, https://python-poetry.org/docs/cli/#add
      'Run `poetry add -e ../core` cfq-core.',
      'Run `poetry add --editable ../core` cfq-core.',
    ]) {
      expect([command, installsByName(command)]).toEqual([command, false]);
    }
    // The same names where the reference of the installer gives them no such role. An option that
    // takes a value takes the word after it, and a flag ends the span, so each span stays bare and
    // the name after it is read. The options of `uv tool install` and `pipx install` that name more
    // to install (`--with`, its short `-w` and the options of its kind, `--preinstall` and
    // `--lock`) only add to the package that both commands require, which is the name after the
    // span.
    for (const command of [
      'Run `uv add --group dev` cfq-core.',
      'Run `poetry add --group dev` cfq-core.',
      'Run `poetry add --lock` cfq-core.',
      // uv tool install, https://docs.astral.sh/uv/reference/cli/#uv-tool-install
      'Run `uv tool install -w tox` cfq-core.',
      'Run `uv tool install --with tox` cfq-core.',
      'Run `uv tool install --with=tox` cfq-core.',
      'Run `uv tool install --with-editable .` cfq-core.',
      'Run `uv tool install --with-requirements tools/tool-requirements.txt` cfq-core.',
      'Run `uv tool install --with-executables-from tox` cfq-core.',
      // pipx install, https://pipx.pypa.io/stable/reference/cli.html
      'Run `pipx install --preinstall wheel` cfq-core.',
      'Run `pipx install --lock pylock.toml` cfq-core.',
    ]) {
      expect([command, installsByName(command)]).toEqual([command, true]);
    }
  });

  test('a code span that ends at an option whose value is what an installer installs, with the value after the span, holds no argument of it, so the words after the span are read as its arguments (planted control)', () => {
    // An option whose value is what an installer installs holds its argument in the span when the
    // span holds the value: the word after the option, a value after an equals sign, or one glued
    // to a short option (the test before this one). A span that ends at the name of such an option
    // holds no value, which is the first word after the span. So the span holds no argument of the
    // installer, and the words after it, up to the end of the sentence or the first stop, are read
    // as its arguments, the value of the option first, and a name among them is installed by name.
    // `-e` takes a path or a VCS URL, and `--group` the name of a dependency group, in pip
    // (https://pip.pypa.io/en/stable/cli/pip_install/).
    for (const command of [
      'Run `pip install -r` requirements-cfq.txt cfq-core.',
      'Run `pip install --group` dev cfq-core.',
      'Run `pip install -e` ../core cfq-core.',
    ]) {
      expect([command, installsByName(command)]).toEqual([command, true]);
    }
  });

  test('a flag that goes with the project holds it only when a word that is no option follows it, so a code span that ends at the flag, or at flags after it, holds no argument (planted control)', () => {
    // `--editable` is a flag in `uv add`, `uv tool install`, `pipx install` and `poetry add`, and
    // `-e` is its short form in the last three. The project that it goes with is the word after
    // it, which the span holds when that word is no option. When another option follows the flag,
    // or the span ends there, the flag holds no project: a span with no other argument leaves the
    // project after the span, and the words after the span are read as its arguments.
    for (const command of [
      'Run `pipx install --editable --force` cfq-core.',
      'Run `pipx install -e -f` cfq-core.',
      'Run `uv tool install --editable --force` cfq-core.',
      'Run `uv tool install -e --upgrade` cfq-core.',
      'Run `uv add --editable --dev` cfq-core.',
      'Run `poetry add -e --dry-run` cfq-core.',
      // `-e` takes no value in these installers, so letters glued to it (`-ef`) are no value of it,
      // and no list holds such a word. It is read as an option that takes the word after it, which
      // here stands after the span, so the span holds no argument, as at a flag.
      'Run `pipx install -ef` cfq-core.',
      'Run `uv tool install -eU` cfq-core.',
      'Run `poetry add -eD` cfq-core.',
    ]) {
      expect([command, installsByName(command)]).toEqual([command, true]);
    }
    // A word that is no option, after the flag or after flags that follow it, is an argument of the
    // installer, so the span is the whole command and the name after it is no argument of it.
    for (const command of [
      'Run `pipx install --editable --force .` cfq-core.',
      'Run `uv tool install --force -e .` cfq-core.',
      'Run `poetry add --dry-run -e ../core` cfq-core.',
    ]) {
      expect([command, installsByName(command)]).toEqual([command, false]);
    }
  });

  test('an option that takes no value in its installer leaves the word after it to the installer, so a code span that holds the option and a word is the whole command, and the name after the span is no argument of it (planted control)', () => {
    // Each installer lists the options that take no value, each from its reference, so the word
    // after one is an argument of the installer and no value of the option. A span that holds a
    // flag and a word is then the whole command, as the span of a page that readies pip before it
    // installs a wheel (`python -m pip install --upgrade pip`) is, and the words after the span are
    // no arguments of it. One input for each option of each list, and for each spelling of the `-q`
    // and `-v` that every installer has; the `-e` and `--editable` of the lists are in the test
    // before this one.
    for (const command of [
      // pip install, https://pip.pypa.io/en/stable/cli/pip_install/, and uv pip install,
      // https://docs.astral.sh/uv/reference/cli/#uv-pip-install
      'Run `python -m pip install --upgrade pip` before you install the `cfq-core` wheel.',
      'Run `python -m pip install -U pip` before you install the `cfq-core` wheel.',
      'Run `python -m pip install --user tox` before you install the `cfq-core` wheel.',
      'Run `python -m pip install --force-reinstall tox` before you install the `cfq-core` wheel.',
      'Run `python -m pip install --no-deps tox` before you install the `cfq-core` wheel.',
      'Run `pip install --pre tox` cfq-core.',
      'Run `pip install --require-hashes tox` cfq-core.',
      'Run `pip install -q tox` cfq-core.',
      'Run `pip install --quiet tox` cfq-core.',
      'Run `pip install -v tox` cfq-core.',
      'Run `pip install --verbose tox` cfq-core.',
      'Run `uv pip install --upgrade tox` cfq-core.',
      // pipx install, https://pipx.pypa.io/stable/reference/cli.html
      'Run `pipx install --upgrade tox` cfq-core.',
      'Run `pipx install -U tox` cfq-core.',
      'Run `pipx install --force tox` cfq-core.',
      'Run `pipx install -f tox` cfq-core.',
      'Run `pipx install --include-deps tox` cfq-core.',
      'Run `pipx install --system-site-packages tox` cfq-core.',
      'Run `pipx install --quiet tox` cfq-core.',
      // uv add, https://docs.astral.sh/uv/reference/cli/#uv-add
      'Run `uv add --upgrade tox` cfq-core.',
      'Run `uv add -U tox` cfq-core.',
      'Run `uv add --reinstall tox` cfq-core.',
      'Run `uv add --force-reinstall tox` cfq-core.',
      'Run `uv add --dev pytest` cfq-core.',
      'Run `uv add --verbose pytest` cfq-core.',
      // uv tool install, https://docs.astral.sh/uv/reference/cli/#uv-tool-install
      'Run `uv tool install --upgrade tox` cfq-core.',
      'Run `uv tool install -U tox` cfq-core.',
      'Run `uv tool install --force tox` cfq-core.',
      'Run `uv tool install --reinstall tox` cfq-core.',
      'Run `uv tool install -q tox` cfq-core.',
      // poetry add, https://python-poetry.org/docs/cli/#add
      'Run `poetry add --dev pytest` cfq-core.',
      'Run `poetry add -D pytest` cfq-core.',
      'Run `poetry add --allow-prereleases tox` cfq-core.',
      'Run `poetry add --dry-run tox` cfq-core.',
      'Run `poetry add --lock tox` cfq-core.',
      'Run `poetry add -v tox` cfq-core.',
    ]) {
      expect([command, installsByName(command)]).toEqual([command, false]);
    }
    // The same spelling in an installer that does not list it is read as an option and the word
    // after it, so the span stays bare and the name after it is read: `-f` takes a value
    // (`--find-links`) in pip and is a flag (`--force`) in pipx, and `--lock` takes a value in
    // `pipx install` and is a flag in `poetry add`.
    for (const command of [
      'Run `pip install -f wheels` cfq-core.',
      'Run `pipx install --lock pylock.toml` cfq-core.',
    ]) {
      expect([command, installsByName(command)]).toEqual([command, true]);
    }
  });

  test('the words that an installer takes end at a semicolon and at the border of a table cell that no quote holds, and at no comma, whether the installer stands in backticks or in plain words (planted control)', () => {
    // An installer takes the words that follow it in its sentence, as far as the first semicolon or
    // border of a table cell outside of quotes. They are the same words when the installer stands
    // in backticks and when it stands in plain words, so each input is read twice, as written and
    // with its backticks taken off. A name before a stop is an argument, and so is a name after a
    // comma (one inside an extras list or a version range included), a name after a semicolon that
    // a quote holds (an environment marker), and the name of a second installer after the stop of
    // the first.
    const inPlainWords = (sentence: string): string => sentence.replaceAll('`', '');
    for (const sentence of [
      'Run `pip install` cfq-core, then see `docs/install.md`.',
      'Run `pip install` cfq-core; then see `docs/install.md`.',
      'Run `pip install` `cfq-core`, `cfq-cdk` and the others.',
      '| `pip install` cfq-core | the core wheel |',
      'Run `pip install`, then run pip install cfq-core.',
      'Install it with `pip install`, for example `cfq-core`.',
      'Run `uv add` with the three names, `cfq-core`, `cfq-cdk` and `cfq-sqlalchemy`.',
      'Give `pip install` the paths of the wheels, `cfq-core` among them.',
      "Run `uv pip install --python .venv` -e '.[sqlmodel,test]' cfq-core.",
      "Run `pip install` 'boto3>=1,<2' cfq-core.",
      'Run `pip install` "pytest; python_version >= \'3.9\'" cfq-core.',
      'Run `pip install -r requirements-cfq.txt`; then run `pip install cfq-core`.',
    ]) {
      for (const command of [sentence, inPlainWords(sentence)]) {
        expect([command, installsByName(command)]).toEqual([command, true]);
      }
    }
    // The words end at the end of the sentence, at a semicolon and at the border of a table cell,
    // so a name after one is no argument of the installer. The sentence that gives pip the paths of
    // the wheels names `cfq-core` after a semicolon as a wheel that is among them, and a cell of a
    // table that follows the cell of the installer is another cell. A quote mark inside a word (the
    // apostrophe of `core's`) holds no stop, and neither does the one that closes a quoted word.
    for (const sentence of [
      'Run `pip install`. The name cfq-core is yours to claim.',
      'Give `pip install` the paths of the wheels; `cfq-core` among them.',
      '| `pip install` | `cfq-core` wheel |',
      '| `uv pip install --python .venv` | `cfq-core` wheel |',
      "Run `pip install` the core's wheel; then read cfq-cdk's notes.",
      "| `pip install` the user's wheel | cfq-core's page |",
      'Run "pip install x"; then "cfq-core" is shown.',
    ]) {
      for (const command of [sentence, inPlainWords(sentence)]) {
        expect([command, installsByName(command)]).toEqual([command, false]);
      }
    }
  });

  test('the scan reads the READMEs of the directories named fixtures and testdata, which are documentation and hold no planted install', () => {
    // No tracked markdown file plants an install by name: the two under a directory named fixtures
    // or testdata are the README of the golden file of the adapters and the README of the scrub
    // check, so the scan reads each of them like any other page.
    const pages = trackedMarkdown();
    for (const readme of ['adapters/testdata/README.md', 'test/fixtures/scrub/README.md']) {
      expect(pages).toContain(readme);
      expect([readme, namedInstalls(read(readme), pythonDistributions())]).toEqual([readme, []]);
    }
  });

  test('PyPI is found in any case wherever its letters stand, as a word, in a compound and between marks of emphasis, and so is a name that holds them (planted control)', () => {
    // The pages that name no registry hold no PyPI in any case. `pypi`, `PYPI`, an address of the
    // host, a possessive and a compound that starts with it name it, and so do the forms that a
    // word boundary reads past: the word between marks of emphasis (`_PyPI_`, `__PyPI__`), after
    // another word (`TestPyPI`) and after a hyphen (`non-PyPI`). The `not.toContain('PyPI')` checks
    // that pypiNamesIn replaced refused each of them. A name that holds the letters inside (the
    // action, the job, a package such as `pypiserver`) is found too: the pages that these checks
    // read hold none, so none is cut out, and a page that has to name one changes this check and
    // says why the name is no mention of the index.
    for (const [text, found] of [
      ['the files of pypi.org', ['pypi']],
      ['https://test.pypi.org/simple/', ['pypi']],
      ['This project publishes nothing to PyPI, so', ['PyPI']],
      ['PYPI', ['PYPI']],
      ['Pypi and pypi', ['Pypi', 'pypi']],
      ["PyPI's names", ['PyPI']],
      ['a PyPI-hosted wheel', ['PyPI']],
      ['nothing is published to _PyPI_', ['PyPI']],
      ['__PyPI__', ['PyPI']],
      ['TestPyPI', ['PyPI']],
      ['a non-PyPI index', ['PyPI']],
      ['uses: pypa/gh-action-pypi-publish@release/v1', ['pypi']],
      ['the publish-pypi job', ['pypi']],
      ['gh-action-PyPI-publish', ['PyPI']],
      ['a pypiserver, a my_pypi and a mypypi', ['pypi', 'pypi', 'pypi']],
      ['This project publishes nothing to a registry.', []],
      ['The tools of pypa and pip.', []],
    ] as [string, string[]][]) {
      expect([text, pypiNamesIn(text)]).toEqual([text, found]);
    }
  });

  test('the reviewer approves once, for the one job that waits on the release environment, no job waits on another environment, and no secret is stored', () => {
    // Every job that names an environment, by either spelling. GitHub creates an environment that a job names when none exists, with
    // no reviewer and no deployment policy, so a second job on an environment (of any name) would be a step that nobody approves.
    expect(jobsWaitingOnAnEnvironment(workflow.jobs)).toEqual([['github-release', 'release']]);
    // The reader sees both spellings, and the list does not stop at the name `release` (planted control): a job on `pypi` written
    // as an object is found, where a filter on the string `release` finds nothing.
    const planted: ReleaseWorkflow['jobs'] = {
      a: { environment: 'release' },
      b: { environment: { name: 'pypi' } },
      c: {},
    };
    expect(jobsWaitingOnAnEnvironment(planted)).toEqual([
      ['a', 'release'],
      ['b', 'pypi'],
    ]);
    expect(
      Object.entries(planted)
        .filter(([, job]) => job.environment === 'release')
        .map(([id]) => id),
    ).toEqual(['a']);
    expect(section).toContain('`release` environment');
    expect(section).toContain('approves once');
    expect(section).toContain('No secret is stored');
  });

  test('it says what a re-run of github-release does, and what stops a draft or a published Release', () => {
    expect(missingPhrases(section, RERUN_CLAIMS)).toEqual([]);
    expect(section).not.toContain('In each stopped case');
  });

  test('each item of the list says what its job does, in the phrases that carry the claims, and the item of github-release has the subsection that describes its checks', () => {
    const items = namedItemsOf(sectionOf(release, 'Release workflow'));
    expect(items.map(({ number, name }) => [number, name])).toEqual(
      Object.keys(JOB_CLAIMS).map((name, index) => [index + 1, name]),
    );
    // The description of what github-release checks is a subsection of its own, which the item points at and the comments of the
    // workflow name, so its claims are read in the item and in that subsection together.
    expect(githubChecks).not.toBe('');
    const textOf = (name: string, text: string): string =>
      name === 'github-release' ? `${text} ${githubChecks}` : text;
    expect(
      items.map(({ name, text }) => [name, missingPhrases(textOf(name, text), JOB_CLAIMS[name])]),
    ).toEqual(items.map(({ name }) => [name, []]));
    // The three subsections stand after the list in this order: the checks, what the owner does when the job stops, and the
    // settings that the workflow relies on.
    expect(
      headingsOf(sectionOf(release, 'Release workflow'))
        .filter(({ level }) => level === 3)
        .map(({ title }) => title),
    ).toEqual([
      GITHUB_CHECKS_HEADING,
      'When github-release stops',
      'Settings outside the repository',
    ]);
    expect(standsAfter(release, `### ${GITHUB_CHECKS_HEADING}`, '4. `stage-release`')).toBe(true);
  });

  test('the order of two texts of the page is held only when both are there, so a renumbered item fails the check and does not pass it (planted control)', () => {
    const earlier = '4. `stage-release`';
    const renumbered = '5. `stage-release`';
    const later = `### ${GITHUB_CHECKS_HEADING}`;
    for (const [what, text, expected] of [
      ['the later text stands after the earlier one', [earlier, later].join('\n'), true],
      ['the later text stands before the earlier one', [later, earlier].join('\n'), false],
      ['the earlier text is renumbered', [renumbered, later].join('\n'), false],
      ['the later text is not there', earlier, false],
      ['neither text is there', 'no item and no heading', false],
    ] as [string, string, boolean][]) {
      expect([what, standsAfter(text, later, earlier)]).toEqual([what, expected]);
    }
  });

  test('the step of github-release that compares the downloaded SHA256SUMS is the one right after the download, and RELEASE.md says so and not that it is the first step (planted control)', () => {
    // The fact is read from the workflow: the one step that takes the sha256 that stage-release
    // handed on is the step after the download. The first step of the job is the read of the
    // release environment, so a compare that is called the first step is not.
    expect(compareFollowsDownload(workflow.jobs['github-release'])).toBe(true);
    expect(missingPhrases(githubChecks, [COMPARE_AFTER_DOWNLOAD])).toEqual([]);
    expect(githubChecks).not.toContain('its first step compares');
    // Planted control: the reader finds the compare right after the download, whatever stands
    // before the download, and not when the compare is first, comes later, is missing, or the job
    // downloads nothing.
    const download: ReleaseStep = { name: 'download', uses: 'actions/download-artifact@v8' };
    const compare = {
      name: 'compare',
      env: { SUMS_SHA256: '${{ needs.stage-release.outputs.sums_sha256 }}' },
    };
    const other: ReleaseStep = { name: 'other', run: 'true' };
    expect(compareFollowsDownload({ steps: [other, download, compare] })).toBe(true);
    expect(compareFollowsDownload({ steps: [compare, download] })).toBe(false);
    expect(compareFollowsDownload({ steps: [download, other, compare] })).toBe(false);
    expect(compareFollowsDownload({ steps: [other, download] })).toBe(false);
    expect(compareFollowsDownload({ steps: [compare, other] })).toBe(false);
    // Two steps that take the digest are no one compare, although the first of them stands right
    // after the download.
    const again = { ...compare, name: 'compare again' };
    expect(compareFollowsDownload({ steps: [download, compare, again] })).toBe(false);
  });

  test('the sentences of an earlier form of the page stay gone', () => {
    for (const gone of [
      'can change a staged jsii file unnoticed',
      'a job that waits for nothing, so a constraints file',
      'A dispatch pairs the adapter of the tag with the file of the head',
      'never published and locked',
      'runs the workflow again, which uploads the files that the draft lacks',
      'and the next run uploads that file',
      'Change the version in the sentences that state the version of the packages',
      'that says the package is at it',
      'such as a patch of an older line',
      'GitHub does not make it the Latest release',
      'it takes its changelog heading in version order',
      'This item is the one description of what the job checks',
      'a release needs a passing `ci-gate` run on the commit of its tag',
      'A dispatch that GitHub refuses does not fail the job',
      'fails nothing',
      'passes with a warning',
      'the job ends with a warning',
    ]) {
      expect([gone, flat(release).includes(gone)]).toEqual([gone, false]);
    }
    expect(read('CHANGELOG.md')).not.toContain('not published and locked.');
  });

  test('the reader of the retry loop takes the count and the pause from the loop and from nothing else (planted control)', () => {
    const loop = (list: string, last: number, pause: number): string =>
      `immutable=""\nfor attempt in ${list}; do\n  read_release\n  if [ "\${attempt}" -lt ${last} ]; then sleep ${pause}; fi\ndone\n`;
    expect(immutableReadOf(loop('1 2 3 4 5', 5, 5))).toEqual({ attempts: 5, pause: 5 });
    expect(immutableReadOf(loop('1 2 3', 3, 2))).toEqual({ attempts: 3, pause: 2 });
    // A loop that stops at another count than the list it runs over holds, and a script with no loop, are not read.
    expect(immutableReadOf(loop('1 2 3 4 5', 4, 5))).toBeUndefined();
    expect(immutableReadOf('echo nothing')).toBeUndefined();
  });

  test('the facts that the page states about the jobs are the ones of release.yml', () => {
    const jobs = workflow.jobs;
    const items = namedItemsOf(sectionOf(release, 'Release workflow'));
    const itemText = (name: string): string => {
      const text = items.find((item) => item.name === name)?.text ?? '';
      return name === 'github-release' ? `${text} ${githubChecks}` : text;
    };
    const workflowText = read('.github/workflows/release.yml');
    const constraints = 'tools/adapter-build-constraints.txt';
    const github = jobs['github-release'];
    const downloadAt = (github.steps ?? []).findIndex((step) =>
      (step.uses ?? '').startsWith('actions/download-artifact'),
    );
    const retries = immutableReadOf(runsOf(github));
    const edit = publishEditOf(runsOf(github));
    const verifyRuns = runsOf(jobs['verify-tag']);
    const ci = parse(read('.github/workflows/ci.yml')) as { jobs: Record<string, unknown> };
    const v1Requirement = buildRequirements(V1_ADAPTER_PYPROJECT_TEXT)[0].text;
    const v1Version = adapterIdentityOf(V1_ADAPTER_PYPROJECT_TEXT).version;
    const tokenNames = [...workflowText.matchAll(/^\s*(\w+): \$\{\{ github\.token \}\}$/gm)].map(
      (match) => match[1],
    );
    // One row for each claim of the page that the workflow has a fact for: what the claim is, whether release.yml has the fact, and
    // whether the page states it as the workflow has it. Every number and name that the page states is read from the workflow here.
    const rows: [string, boolean, boolean][] = [
      [
        'a push of a tag v* and a dispatch that takes the tag start the workflow',
        JSON.stringify([
          Object.keys(workflow.on),
          workflow.on.push.tags,
          Object.keys(workflow.on.workflow_dispatch.inputs),
        ]) === JSON.stringify([['push', 'workflow_dispatch'], ['v*'], ['tag']]),
        says(section, 'when a tag `v*` is pushed', 'by manual dispatch with the tag as an input'),
      ],
      [
        'build-release runs yarn release:build in the jsii superchain image',
        (imageOf(jobs['build-release']) ?? '').startsWith('public.ecr.aws/jsii/superchain:') &&
          runsOf(jobs['build-release']).split('\n').includes('yarn release:build'),
        says(itemText('build-release'), '`yarn release:build`', 'jsii superchain image'),
      ],
      [
        'no other job runs in a container, so the adapter build and the staging share none with the jsii build',
        Object.entries(jobs)
          .filter(([, job]) => imageOf(job) !== undefined)
          .map(([id]) => id)
          .join() === 'build-release',
        says(itemText('build-adapter'), 'no container'),
      ],
      [
        'build-adapter builds with uv against the hashed requirements of a constraints file that the repository holds',
        ['uv build', '--require-hashes', `--build-constraints ${constraints}`].every((part) =>
          runsOf(jobs['build-adapter']).includes(part),
        ) && existsSync(join(repoRoot, constraints)),
        says(itemText('build-adapter'), `\`${constraints}\``, 'with uv'),
      ],
      [
        'the adapter-build job that the page and the changelog name is in ci.yml and in .gitlab-ci.yml',
        'adapter-build' in ci.jobs && /^adapter-build:/m.test(read('.gitlab-ci.yml')),
        says(
          itemText('build-adapter'),
          'in the `adapter-build` job of `ci.yml` and `.gitlab-ci.yml`',
        ) &&
          says(
            changelogEntry('adapterBuild'),
            `pinned to file hashes in \`${constraints}\``,
            'builds the adapter with the command that the release uses',
          ),
      ],
      [
        'both builds hand their digests on as the output digests, and stage-release the sha256 of SHA256SUMS as sums_sha256',
        ['build-release', 'build-adapter'].every(
          (id) => Object.keys(jobs[id].outputs ?? {}).join() === 'digests',
        ) && Object.keys(jobs['stage-release'].outputs ?? {}).join() === 'sums_sha256',
        ['build-release', 'build-adapter', 'stage-release'].every((id) =>
          says(itemText(id), 'as the output of the job'),
        ),
      ],
      [
        'github-release reads the release environment as its first step, before it downloads anything, as verify-tag does',
        (github.steps?.[0]?.run ?? '').includes('environments/release') &&
          downloadAt > 0 &&
          verifyRuns.includes('environments/release'),
        says(section, 'reads it again as its first step, before it downloads anything'),
      ],
      [
        'the Release is read back as often, and for as long, as the page says',
        retries !== undefined,
        retries !== undefined &&
          says(
            section,
            `up to ${wordFor(retries.attempts)} times, about ${wordFor((retries.attempts - 1) * retries.pause)} seconds in all`,
          ),
      ],
      [
        'the one publishing edit sets the tag, the title and the notes of the Release, and writes the notes from the SHA256SUMS of the run',
        edit?.setsTagTitleNotes === true && edit.notesFromSums && edit.oneEdit,
        says(
          itemText('github-release'),
          "The edit sets the tag, the title and the notes, which it writes from the run's own `SHA256SUMS`, on every run that publishes a draft",
          'so notes that an earlier run or a person left on the draft do not reach the published Release',
        ),
      ],
      [
        'the tag is read as the last call before the edit, and the job stops with the draft unpublished when it names another commit than the one that was built',
        edit?.tagReadLast === true,
        says(
          itemText('github-release'),
          'as the last call before the edit, the job reads the tag once more and stops, with the draft left unpublished, if the tag names another commit than the one that was built',
        ),
      ],
      [
        'verify-tag takes a commit only when it is part of the history of the default branch, so the workflow releases no older line',
        /git merge-base --is-ancestor "\$\{sha\}" "origin\/\$\{DEFAULT_BRANCH\}"/.test(verifyRuns),
        says(
          sectionOf(release, 'After a release is published'),
          'The workflow releases the line that the default branch carries, and no older one',
          '`verify-tag` takes only a commit from the history of the default branch',
        ),
      ],
      [
        'verify-tag asks for a ci-gate check run of ci.yml from a push to the default branch, and exempts the commit that v1.0.0 is pinned to',
        [
          'check_name=ci-gate',
          'actions/workflows/ci.yml',
          'wf.event === "push"',
          'wf.head_branch === process.env.DEFAULT_BRANCH',
          V1_COMMIT,
        ].every((part) => verifyRuns.includes(part)),
        says(
          itemText('verify-tag'),
          'a push of `ci.yml` to the default branch',
          'the one `v1.0.0` is pinned to',
        ),
      ],
      [
        'the adapter that v1.0.0 is built from asks for the backend and is at the version that the page names',
        gitBlobId(V1_ADAPTER_PYPROJECT_TEXT) === V1_ADAPTER_PYPROJECT_BLOB,
        says(
          itemText('build-adapter'),
          `its adapter asks for \`${v1Requirement}\` and is at version \`${v1Version}\``,
        ),
      ],
      [
        'the version of the adapter is compared with the tag as text, which is why the page names the PEP 440 spelling as the one that stops it',
        /"\$\{adapter\}" != "\$\{TAG#v\}"/.test(runsOf(jobs['build-adapter'])),
        says(
          itemText('build-adapter'),
          `\`${PRE_RELEASE}\` for \`v${PRE_RELEASE}\``,
          `the PEP 440 spelling \`${pythonVersion(PRE_RELEASE)}\` stops it`,
        ),
      ],
      [
        'no secret is stored: the jobs use their own token, which is only ever the value of GH_TOKEN',
        !READS_SECRETS.test(JSON.stringify(workflow)) &&
          tokenNames.length > 0 &&
          tokenNames.length === workflowText.split('github.token').length - 1 &&
          tokenNames.every((name) => name === 'GH_TOKEN'),
        says(section, 'No secret is stored for the workflow: the jobs use their own token'),
      ],
    ];
    expect(rows).toEqual(rows.map(([what]) => [what, true, true]));
    // The reader of the publishing edit finds each of the four facts and each way of losing one (planted control): a field that is
    // gone from the edit, an edit that passes none of the fields on, notes that are not written from SHA256SUMS, a second edit, a
    // call between the read of the tag and the edit, a call in a guard of its own after the comparison, a comparison that does not
    // end the job, and no read of the tag at all. It lets an earlier read of the tag and a call inside the branch that stops the
    // job through, an `if` inside that branch included (over lines or on one): neither is on the way to the edit.
    const SUMS_LINE = "  sed 's/^/    /' SHA256SUMS";
    const PUBLISH_LINE =
      'publish=(-F draft=false -f tag_name="${TAG}" -f name="${TAG}" -F body=@"${notes}" "${kind[@]}")';
    const READ_LINE = 'now="$(gh api "repos/${GH_REPO}/commits/refs/tags/${TAG}" --jq .sha)"';
    const EDIT_LINE = 'gh api --method PATCH "repos/${GH_REPO}/releases/${id}" "${publish[@]}"';
    const plantedScript = [
      'notes="${RUNNER_TEMP}/release-notes.md"',
      '{',
      '  printf \'Release %s.\\n\\n\' "${TAG}"',
      SUMS_LINE,
      '} > "${notes}"',
      PUBLISH_LINE,
      READ_LINE,
      'if [ "${now}" != "${SHA}" ]; then',
      '  echo "The tag moved." >&2',
      '  echo "The owner deletes the draft release." >&2',
      '  exit 1',
      'fi',
      EDIT_LINE,
    ];
    const replaced = (line: string, by: string[]): string[] =>
      plantedScript.flatMap((each) => (each === line ? by : [each]));
    const fields = (field: string): string[] =>
      replaced(PUBLISH_LINE, [PUBLISH_LINE.replace(field, '')]);
    const intact: PublishEdit = {
      setsTagTitleNotes: true,
      notesFromSums: true,
      oneEdit: true,
      tagReadLast: true,
    };
    for (const [what, lines, lost] of [
      ['an intact script', plantedScript, {}],
      ['an earlier read of the tag, which is no later call', [READ_LINE, ...plantedScript], {}],
      [
        'a call inside the branch that stops the job',
        replaced('  exit 1', [
          '  gh api "repos/${GH_REPO}/issues/1/comments" -f body=moved',
          '  exit 1',
        ]),
        {},
      ],
      [
        'the notes written from SHA256SUMS into another file',
        replaced('} > "${notes}"', ['} > "${RUNNER_TEMP}/other.md"']),
        { notesFromSums: false },
      ],
      ['no notes in the edit', fields(' -F body=@"${notes}"'), { setsTagTitleNotes: false }],
      ['no tag in the edit', fields(' -f tag_name="${TAG}"'), { setsTagTitleNotes: false }],
      ['no title in the edit', fields(' -f name="${TAG}"'), { setsTagTitleNotes: false }],
      ['no draft flag in the edit', fields('-F draft=false '), { setsTagTitleNotes: false }],
      [
        'an edit that passes the fields on to nothing',
        replaced(EDIT_LINE, ['gh api --method PATCH "repos/${GH_REPO}/releases/${id}"']),
        { setsTagTitleNotes: false },
      ],
      [
        'notes that are not written from SHA256SUMS',
        plantedScript.filter((line) => line !== SUMS_LINE),
        { notesFromSums: false },
      ],
      ['a second edit', [...plantedScript, EDIT_LINE], { oneEdit: false }],
      [
        'a call between the read of the tag and the edit',
        replaced(EDIT_LINE, ['gh api "repos/${GH_REPO}/releases/${id}" > last.json', EDIT_LINE]),
        { tagReadLast: false },
      ],
      [
        'a call after the comparison, in a guard of its own',
        replaced(EDIT_LINE, [
          'if [ -n "${extra}" ]; then',
          '  gh api "repos/${GH_REPO}/releases/${id}" > last.json',
          '  exit 1',
          'fi',
          EDIT_LINE,
        ]),
        { tagReadLast: false },
      ],
      [
        'a second branch of the comparison, written as an elif, with a call in it',
        replaced('fi', [
          'elif ! gh api "repos/${GH_REPO}/releases/${id}" > last.json; then',
          '  exit 1',
          'fi',
        ]),
        { tagReadLast: false },
      ],
      [
        'a second branch of the comparison, written as an else, which the exit 1 before the fi does not end',
        replaced('  exit 1', ['else', '  exit 1']),
        { tagReadLast: false },
      ],
      [
        'an if inside the branch that stops the job',
        replaced('  exit 1', [
          '  if [ -n "${url}" ]; then',
          '    echo "${url}" >&2',
          '  fi',
          '  exit 1',
        ]),
        {},
      ],
      [
        'an if with an else inside the branch that stops the job, which is no branch of the comparison',
        replaced('  exit 1', [
          '  if [ -n "${url}" ]; then',
          '    echo "${url}" >&2',
          '  else',
          '    echo "no link" >&2',
          '  fi',
          '  exit 1',
        ]),
        {},
      ],
      [
        'an if with an elif inside the branch that stops the job, which is no branch of the comparison',
        replaced('  exit 1', [
          '  if [ -n "${url}" ]; then',
          '    echo "${url}" >&2',
          '  elif [ -n "${link}" ]; then',
          '    echo "${link}" >&2',
          '  fi',
          '  exit 1',
        ]),
        {},
      ],
      [
        'an if on one line inside the branch that stops the job',
        replaced('  exit 1', ['  if [ -n "${url}" ]; then echo "${url}" >&2; fi', '  exit 1']),
        {},
      ],
      [
        'a comparison that does not end the job',
        plantedScript.filter((line) => line !== '  exit 1'),
        { tagReadLast: false },
      ],
      [
        'no read of the tag',
        plantedScript.filter((line) => line !== READ_LINE),
        { tagReadLast: false },
      ],
    ] as [string, string[], Partial<PublishEdit>][]) {
      expect([what, publishEditOf(lines.join('\n'))]).toEqual([what, { ...intact, ...lost }]);
    }
    expect(publishEditOf(plantedScript.filter((line) => line !== EDIT_LINE).join('\n'))).toBe(
      undefined,
    );
    // The same for the words of a read of a secret (planted control): every spelling that GitHub accepts is found, the token of the
    // job is none, and a word that only begins with the name is none.
    for (const text of [
      'TOKEN: ${{ secrets.TOKEN }}',
      "TOKEN: ${{ secrets['TOKEN'] }}",
      'ALL: ${{ toJSON(secrets) }}',
      '{"secrets":"inherit"}',
      'TOKEN: ${{ SECRETS.TOKEN }}',
    ]) {
      expect([text, READS_SECRETS.test(text)]).toEqual([text, true]);
    }
    for (const text of ['GH_TOKEN: ${{ github.token }}', 'No secret is stored', 'secretsmanager']) {
      expect([text, READS_SECRETS.test(text)]).toEqual([text, false]);
    }
  });

  test('the reader of the publishing edit finds the edit in each spelling of the method that gh takes and in gh release edit, and counts each of them (planted control)', () => {
    // The script is the one of github-release, with its edit written another way, so that every
    // other fact of the reader stays what it is there.
    const script = runsOf(workflow.jobs['github-release']);
    const edit = 'gh api --method PATCH "repos/${GH_REPO}/releases/${id}" "${publish[@]}"';
    expect(script).toContain(edit);
    expect(script.split('--method PATCH')).toHaveLength(2);
    const found = publishEditOf(script);
    expect(found).toEqual(jobPublishes);
    // The method in every spelling that gh accepts: the long flag and the short one, with a space,
    // an equals sign or nothing between the flag and its value, the short flag after another one,
    // the value in quotes, and the method in any case.
    for (const spelling of [
      '-X PATCH',
      '-XPATCH',
      '-X=PATCH',
      '-iX PATCH',
      '--method=PATCH',
      '--method patch',
      '--method "PATCH"',
      "--method='Patch'",
    ]) {
      expect([spelling, publishEditOf(script.replace('--method PATCH', spelling))]).toEqual([
        spelling,
        found,
      ]);
    }
    // The edit command of the gh CLI is an edit as well. It passes none of the fields on, so that
    // fact is lost and no other.
    const command = 'gh release edit "${TAG}" --draft=false';
    expect(publishEditOf(script.replace(edit, command))).toEqual({
      ...found,
      setsTagTitleNotes: false,
    });
    // A second edit is counted whichever way it is written, and the one that comes first is the one
    // that the facts are read from.
    for (const second of [
      'gh api -X PATCH "repos/${GH_REPO}/releases/${id}" -F draft=false',
      'gh api --method=patch "repos/${GH_REPO}/releases/${id}" -F draft=false',
      'gh release edit "${TAG}" --draft=false',
    ]) {
      expect([second, publishEditOf(`${script}\n${second}`)]).toEqual([
        second,
        { ...found, oneEdit: false },
      ]);
    }
    // A call that names another method is no edit: the script has no edit left, whichever spelling
    // gives the method.
    for (const other of ['--method POST', '-X POST', '-XGET', '--method=DELETE']) {
      expect([other, publishEditOf(script.replace('--method PATCH', other))]).toEqual([
        other,
        undefined,
      ]);
    }
  });

  test('the reader of the publishing edit finds an edit that stands in an array of arguments, one with quoted flags and one with a method that the shell computes, and counts the edits of one line one by one (planted control)', () => {
    // The script is the one of github-release, so that every other fact of the reader stays what it
    // is there. A second edit goes after the real one, which stays the first edit of the script.
    const script = runsOf(workflow.jobs['github-release']);
    const edit = 'gh api --method PATCH "repos/${GH_REPO}/releases/${id}" "${publish[@]}"';
    expect(script).toContain(edit);
    const found = publishEditOf(script);
    expect(found).toEqual(jobPublishes);
    // The script builds the arguments of its other calls in arrays, so a second edit can stand in
    // one too, with its flag right after the parenthesis: `args=(--method PATCH)`. The call that
    // passes the array on holds no flag of its own. The shell takes the quotes out of a flag before
    // gh sees it, so a quoted flag is the flag. A method that the shell computes may be PATCH, so
    // it counts as an edit, and the row that wants one edit fails and does not pass.
    const passed = 'gh api "repos/${GH_REPO}/releases/${id}" "${args[@]}"';
    for (const second of [
      `args=(--method PATCH)\n${passed}`,
      `args=(-X PATCH -F draft=false)\n${passed}`,
      'gh api "--method" "PATCH" "repos/${GH_REPO}/releases/${id}" -F draft=false',
      'gh api "--method=PATCH" "repos/${GH_REPO}/releases/${id}" -F draft=false',
      'gh api "-X" PATCH "repos/${GH_REPO}/releases/${id}" -F draft=false',
      "gh api '-XPATCH' repos/${GH_REPO}/releases/${id} -F draft=false",
      'gh api -X "$m" "repos/${GH_REPO}/releases/${id}" -F draft=false',
      'gh api --method ${M} "repos/${GH_REPO}/releases/${id}" -F draft=false',
      'gh api --method "$(printf PATCH)" "repos/${GH_REPO}/releases/${id}"',
    ]) {
      expect([second, publishEditOf(`${script}\n${second}`)]).toEqual([
        second,
        { ...found, oneEdit: false },
      ]);
    }
    // The method word ends at a space, at the end of the line (the empty string below) or at a
    // character that the shell reads on its own, so the last word of an array stands before its
    // parenthesis.
    const call = 'gh api "repos/${GH_REPO}/releases/${id}" -F draft=false -X PATCH';
    for (const end of ['', ')', ';', '&', '|', '<', '>']) {
      expect([end, publishEditOf(`${script}\n${call}${end}`)]).toEqual([
        end,
        { ...found, oneEdit: false },
      ]);
    }
    // A line that holds two edits holds two: the edits are counted by their matches, and not by the
    // lines that hold one.
    for (const other of [
      'gh release edit "${TAG}" --draft=false',
      'gh api -X PATCH "repos/${GH_REPO}/releases/${id}" -F draft=false',
    ]) {
      expect([other, publishEditOf(script.replace(edit, `${edit} && ${other}`))]).toEqual([
        other,
        { ...found, oneEdit: false },
      ]);
    }
    // A word that only holds the letters of a flag or of the method, another method, and a short
    // flag of another command that ends in x (`grep -Fx "${name}"`) are no edit: the script keeps
    // the one it has.
    for (const none of [
      'gh api --methodical PATCH "repos/${GH_REPO}/releases/${id}"',
      'gh api --method PATCHED "repos/${GH_REPO}/releases/${id}"',
      'echo pre-X PATCH',
      'gh api --method POST "repos/${GH_REPO}/releases" -F draft=true',
      'grep -Fx "${name}" names.txt',
    ]) {
      expect([none, publishEditOf(`${script}\n${none}`)]).toEqual([none, found]);
    }
  });

  test('the reader of the publishing edit counts a second edit written with an expansion after a literal head, a backslash, a backtick substitution or a line continuation, as gh release edit after flags, or with curl (planted control)', () => {
    // The script is the one of github-release, so that every other fact of the reader stays what it
    // is there. A second edit goes after the real one, which stays the first edit of the script.
    const script = runsOf(workflow.jobs['github-release']);
    const found = publishEditOf(script);
    expect(found).toEqual(jobPublishes);
    // The shell takes a backslash out of a word and joins a line that ends in one to the next. An
    // expansion after or inside a literal head may be empty, and then the word is PATCH. A call in
    // backticks is a call, and gh release takes its flags before the subcommand.
    for (const second of [
      'gh api -X "PATCH${suffix}" "repos/${GH_REPO}/releases/${id}" -F draft=false',
      'gh api --method "P${x}ATCH" "repos/${GH_REPO}/releases/${id}" -F draft=false',
      'gh api --method PATCH"$x" "repos/${GH_REPO}/releases/${id}" -F draft=false',
      'gh api -X \\PATCH "repos/${GH_REPO}/releases/${id}" -F draft=false',
      'gh api --method PA\\TCH "repos/${GH_REPO}/releases/${id}" -F draft=false',
      'r=`gh api "repos/${GH_REPO}/releases/${id}" -F draft=false -X PATCH`',
      'gh api "repos/${GH_REPO}/releases/${id}" -X PATCH\\\n  -F draft=false',
      'gh api --method \\\nPATCH "repos/${GH_REPO}/releases/${id}" -F draft=false',
      'gh release -R "${GH_REPO}" edit "${TAG}" --draft=false',
      'gh release --repo "${GH_REPO}" edit "${TAG}" --draft=false',
      'gh release --repo=owner/name edit "${TAG}" --draft=false',
      'curl --request PATCH "https://api.github.com/repos/${GH_REPO}/releases/${id}"',
    ]) {
      expect([second, publishEditOf(`${script}\n${second}`)]).toEqual([
        second,
        { ...found, oneEdit: false },
      ]);
    }
    // These are edits too: the flag on the line after a continuation, a flag in an array that
    // stands over several lines or is added with `+=`, `gh release edit` in an array, a call
    // inside `$(...)`, a cluster of short flags that ends in X, and a method that a command
    // substitution gives to the flag in the same word.
    for (const second of [
      'gh api \\\n  --method PATCH "repos/${GH_REPO}/releases/${id}"',
      'args=(\n  --method PATCH\n)\ngh api "repos/${GH_REPO}/releases/${id}" "${args[@]}"',
      'args+=(--method PATCH)\ngh api "repos/${GH_REPO}/releases/${id}" "${args[@]}"',
      'cmd=(gh release edit "${TAG}" --draft=false)\n"${cmd[@]}"',
      'id="$(gh api "repos/${GH_REPO}/releases/${id}" -X PATCH)"',
      'curl -sX PATCH "https://api.github.com/repos/${GH_REPO}/releases/${id}"',
      'gh api -X"$(printf PATCH)" repos/owner/name/releases/1',
      'gh api --method="$(printf PATCH)" repos/owner/name/releases/1',
      'gh api --method=`printf PATCH` repos/owner/name/releases/1',
    ]) {
      expect([second, publishEditOf(`${script}\n${second}`)]).toEqual([
        second,
        { ...found, oneEdit: false },
      ]);
    }
    // A flag of gh release before a subcommand that is not edit, a tag that is named edit and a
    // request method that is not PATCH are no edit.
    for (const none of [
      'gh release -R "${GH_REPO}" view "${TAG}"',
      'gh release --repo "${GH_REPO}" list',
      'gh release view edit',
      'gh api --request GET "repos/${GH_REPO}/releases/${id}"',
    ]) {
      expect([none, publishEditOf(`${script}\n${none}`)]).toEqual([none, found]);
    }
  });

  test('the reader of the publishing edit takes the capital -X of another command for no method, so a call of ssh, rsync, tar or ls with an expansion after the flag counts for no edit (planted control)', () => {
    // The script is the one of github-release, so that every other fact of the reader stays what it
    // is there. The flag -X of these commands is no method, whatever follows it. Each line goes
    // after the script, where it would be a second edit, and before it, where it would be the
    // first edit and the facts would be read from it.
    const script = runsOf(workflow.jobs['github-release']);
    const found = publishEditOf(script);
    expect(found).toEqual(jobPublishes);
    for (const other of [
      'rsync -aX "${src}/" "${dst}/"',
      'ssh -X "${host}"',
      'tar -X "${excludes}" -czf "${archive}" "${dir}"',
      'ls -X "${dir}"',
    ]) {
      expect([other, publishEditOf(`${script}\n${other}`)]).toEqual([other, found]);
      expect([other, publishEditOf(`${other}\n${script}`)]).toEqual([other, found]);
    }
    // gh and curl take -X for the method, so a value with an expansion is still an edit there.
    for (const call of [
      'gh api -X "${method}" "repos/${GH_REPO}/releases/${id}"',
      'curl -X "${method}" "https://api.github.com/repos/${GH_REPO}/releases/${id}"',
    ]) {
      expect([call, publishEditOf(`${script}\n${call}`)]).toEqual([
        call,
        { ...found, oneEdit: false },
      ]);
    }
  });

  test('the reader of the publishing edit does not read a comment line or a blank line, so neither moves a fact and a comment that names an edit counts for no edit (planted control)', () => {
    // A `run: |` block keeps its comment lines and its blank lines in the script. A comment that
    // names the edit command of the gh CLI, or the method of the call that the script makes, a
    // comment that ends in a backslash (it joins no line to the next), and a blank line stand at
    // each place from before the read of the tag up to the edit, whatever the indentation of the
    // comment. None of them changes a fact that the script has without it.
    const script = runsOf(workflow.jobs['github-release']);
    const edit = 'gh api --method PATCH "repos/${GH_REPO}/releases/${id}" "${publish[@]}"';
    const lines = script.split('\n');
    const at = lines.findIndex((line) => line.includes(edit));
    expect(at).toBeGreaterThan(8);
    const found = publishEditOf(script);
    expect(found).toEqual(jobPublishes);
    for (const skipped of [
      '# The edit command of the gh CLI, gh release edit, finds a release by its tag only.',
      '  # The release is published with --method PATCH by its id.',
      '# gh api -X PATCH does the same.',
      '# A comment that ends in a backslash \\',
      '',
    ]) {
      for (let back = 0; back <= 8; back += 1) {
        const planted = [...lines.slice(0, at - back), skipped, ...lines.slice(at - back)];
        expect([skipped, back, publishEditOf(planted.join('\n'))]).toEqual([skipped, back, found]);
      }
    }
    // A blank line between the line that writes SHA256SUMS into the notes and the brace that closes
    // the group that writes them leaves the notes written from SHA256SUMS.
    const sums = lines.findIndex((line) => line.trim() === "sed 's/^/    /' SHA256SUMS");
    expect(sums).toBeGreaterThan(0);
    const gap = [...lines.slice(0, sums + 1), '', ...lines.slice(sums + 1)];
    expect(publishEditOf(gap.join('\n'))).toEqual(found);
    // A line that holds code before its `#` is no comment line, so the edit on it counts.
    const trailing = 'gh release edit "${TAG}" --draft=false # publish it';
    expect(publishEditOf(`${script}\n${trailing}`)).toEqual({ ...found, oneEdit: false });
  });

  test('the reader of the publishing edit reads the text that eval and a shell given -c run as a script, so an edit written in it counts (planted control)', () => {
    // The script is the one of github-release, so that every other fact of the reader stays what it
    // is there. What eval is given, and the word that a shell takes after -c, is a script of its
    // own, and an edit in it is an edit of the command that runs it.
    const script = runsOf(workflow.jobs['github-release']);
    const edit = 'gh api --method PATCH "repos/${GH_REPO}/releases/${id}" "${publish[@]}"';
    expect(script).toContain(edit);
    const found = publishEditOf(script);
    expect(found).toEqual(jobPublishes);
    // A second edit written in such a text goes after the real one, which stays the first edit.
    for (const second of [
      'bash -c \'gh api -X PATCH "repos/${GH_REPO}/releases/${id}" -F draft=false\'',
      'eval "gh release edit ${TAG} --draft=false"',
      'sh -ec \'gh api --method PATCH "repos/${GH_REPO}/releases/${id}"\'',
      'sudo bash -lc \'gh release edit "${TAG}" --draft=false\'',
    ]) {
      expect([second, publishEditOf(`${script}\n${second}`)]).toEqual([
        second,
        { ...found, oneEdit: false },
      ]);
    }
    // The real edit written in such a text, or after eval with no quotes, is still the one edit,
    // and the facts are read from its line.
    for (const wrapped of [`bash -c '${edit}'`, `eval ${edit}`]) {
      expect([wrapped, publishEditOf(script.replace(edit, () => wrapped))]).toEqual([
        wrapped,
        found,
      ]);
    }
  });

  test('the reader of the publishing edit counts a method flag in a command with no gh or curl word, and the capital -X only where no program that takes it for something else is named (planted control)', () => {
    // The script is the one of github-release, so that every other fact of the reader stays what it
    // is there. A function that wraps gh and a variable that holds it leave no gh word in the call,
    // and a wrapper that is not known may take -X for the method. A second edit goes after the real
    // one, which stays the first edit of the script.
    const script = runsOf(workflow.jobs['github-release']);
    const found = publishEditOf(script);
    expect(found).toEqual(jobPublishes);
    for (const second of [
      [
        'api() { gh api "$@"; }',
        'api --method "${method}" "repos/${GH_REPO}/releases/${id}" -F draft=false',
      ].join('\n'),
      '"${GH}" api -X "${method}" "repos/${GH_REPO}/releases/${id}"',
      'ghapi -X PATCH "repos/${GH_REPO}/releases/${id}"',
      'ghapi --request PATCH "repos/${GH_REPO}/releases/${id}"',
      'ssh "${host}" gh api -X PATCH "repos/${GH_REPO}/releases/${id}"',
    ]) {
      expect([second, publishEditOf(`${script}\n${second}`)]).toEqual([
        second,
        { ...found, oneEdit: false },
      ]);
    }
    // The capital -X of ssh, rsync, tar and ls is no method, whatever stands in front of the
    // program, as long as no gh or curl word stands in the command.
    for (const other of [
      'sudo tar -X "${excludes}" -czf "${archive}" "${dir}"',
      'xargs ls -X "${dir}"',
      'rsync -aX "${src}/" "${dst}/" && ssh -X "${host}"',
    ]) {
      expect([other, publishEditOf(`${script}\n${other}`)]).toEqual([other, found]);
    }
  });

  test('the reader of the publishing edit skips the body of a here-document, so an apostrophe in it hides no command, reads the body as a script when a shell is given it, and throws on a quote that never closes (planted control)', () => {
    // The script is the one of github-release, so that every other fact of the reader stays what it
    // is there. A here-document runs from the line after its << up to the line that is its
    // delimiter. Its body is text that a command is given: it holds no command of the script and no
    // quote of it, whatever it names.
    const script = runsOf(workflow.jobs['github-release']);
    const found = publishEditOf(script);
    expect(found).toEqual(jobPublishes);
    const second = 'gh api --method PATCH "repos/${GH_REPO}/releases/${id}" -F draft=false';
    // An apostrophe in a body opens no quote, so the edit after the body counts.
    const note = [
      'cat > "${RUNNER_TEMP}/note.md" <<EOF',
      "The draft's assets are attached.",
      'EOF',
    ].join('\n');
    expect(publishEditOf(`${script}\n${note}\n${second}`)).toEqual({ ...found, oneEdit: false });
    // A body that names an edit holds none, with the delimiter bare, quoted or after <<-.
    for (const open of ['cat <<EOF', "cat <<'EOF'", 'cat <<-EOF']) {
      const body = [open, second, 'EOF'].join('\n');
      expect([open, publishEditOf(`${script}\n${body}`)]).toEqual([open, found]);
    }
    // A shell that is given a body runs it, so an edit in it counts.
    const fed = ['bash <<EOF', second, 'EOF'].join('\n');
    expect(publishEditOf(`${script}\n${fed}`)).toEqual({ ...found, oneEdit: false });
    // A `<<` with no delimiter line after it is no here-document, so its lines are commands.
    const unended = ['cat <<EOF', second].join('\n');
    expect(publishEditOf(`${script}\n${unended}`)).toEqual({ ...found, oneEdit: false });
    // A quote that never closes is no reason to read to the end of the script.
    for (const open of ['echo "never closes', "echo 'never closes"]) {
      expect(() => publishEditOf(`${script}\n${open}`)).toThrow('never closes');
    }
  });

  test('the reader of the publishing edit does not join the next line to a comment that ends in a backslash, so a trailing comment hides no edit (planted control)', () => {
    // The script is the one of github-release, so that every other fact of the reader stays what it
    // is there. A comment ends at the end of its line, so a backslash at the end of it joins no
    // line, after code as well as on a line of its own, and the edit on the next line counts.
    const script = runsOf(workflow.jobs['github-release']);
    const found = publishEditOf(script);
    expect(found).toEqual(jobPublishes);
    const second = 'gh api --method PATCH "repos/${GH_REPO}/releases/${id}" -F draft=false';
    for (const comment of [
      'echo "publishing ${TAG}" # see RELEASE.md \\',
      'echo "a # b" # c \\',
      '# a comment line \\',
    ]) {
      expect([comment, publishEditOf(`${script}\n${comment}\n${second}`)]).toEqual([
        comment,
        { ...found, oneEdit: false },
      ]);
    }
  });

  test('what github-release checks is described once, in RELEASE.md, and the changelog and the workflow point there', () => {
    // The same rules were once told again in the header of the workflow, in the comment of the job, in the comments of its steps,
    // in this page and in the changelog, and the copies drifted: the header promised that a draft stays unpublished where the
    // edit has no condition on the files. A phrase of the description stands in this page and in no other.
    const changelog = flat(read('CHANGELOG.md'));
    const comments = (text: string): string =>
      flat(
        text
          .split('\n')
          .filter((line) => /^\s*#/.test(line))
          .map((line) => line.replace(/^\s*#\s?/, ''))
          .join('\n'),
      );
    const workflowText = read('.github/workflows/release.yml');
    const details = [
      'one download for each asset that GitHub reports no sha256 for',
      'as the last call before the edit',
      'compares every attached file with the staged one',
      'a re-run that finds every file attached already included',
    ];
    for (const detail of details) {
      expect([detail, section.includes(detail)]).toEqual([detail, true]);
      expect([detail, changelog.includes(detail)]).toEqual([detail, false]);
      expect([detail, comments(workflowText).includes(detail)]).toEqual([detail, false]);
    }
    // The page says it is the description, and the description has a heading of its own, so a pointer names the heading and not a
    // position in a list that a new job would shift. The checks that run before an upload stand under it, with the rest.
    expect(section).toContain('the one description of what the job checks');
    expect(
      githubChecks.startsWith(
        `${GITHUB_CHECKS_HEADING} This subsection is the one description of what the job checks`,
      ),
    ).toBe(true);
    for (const check of [
      'never overwrites an asset, replaces one or deletes one',
      'A draft that holds only some of the staged files',
      'A draft that holds a file this build did not stage stops the job too',
      'The last read of the draft comes just before the publishing edit',
    ]) {
      expect([check, githubChecks.includes(check)]).toEqual([check, true]);
    }
    // The header of the workflow and the comment of the job name that heading, the header names the window as well, and the changelog
    // links the page. The comment of the job says what the code beside it needs and not a second copy of the checks.
    const header = comments(workflowText.slice(0, workflowText.indexOf('\nname: Release')));
    const jobComment = comments(
      workflowText.slice(0, workflowText.indexOf('\n  github-release:')).split('\n\n').pop() ?? '',
    );
    for (const text of [header, jobComment]) {
      expect(text).toContain(`RELEASE.md, "${GITHUB_CHECKS_HEADING}"`);
    }
    for (const copied of [
      'takes one of three paths',
      'upload the files that are missing',
      'Any other state stops the job',
      'a draft that holds a file other than the staged one',
    ]) {
      expect([copied, jobComment.includes(copied)]).toEqual([copied, false]);
    }
    // What a swapped file comes to is one phrase in the header, from the swap to the verdict. A header that says where a swap is
    // caught and what is published and locked in two clauses holds both halves of the old pair of fragments and promises the
    // opposite of the page (planted control), as a RELEASE.md that does the same does of its own sentence.
    expect(missingPhrases(header, [SWAP_SENTENCES.header])).toEqual([]);
    expect(header).not.toContain('stays unpublished');
    for (const [what, phrase, planted] of [
      [
        'the header',
        SWAP_SENTENCES.header,
        'a file that is swapped between the last read of the draft and the edit that publishes it fails the read-back, and only a Release whose files are the staged ones is published and locked',
      ],
      [
        'RELEASE.md',
        SWAP_SENTENCES.release,
        'The publishing edit has no condition on the files. A swap between that last read and the edit fails the read-back, and only a Release whose files are the staged ones is published and locked',
      ],
    ] as const) {
      expect([what, missingPhrases(planted, [phrase])]).toEqual([what, [phrase]]);
    }
    // The entry of the changelog on the release workflow points at the page and puts the approval where the workflow does: the one
    // job that waits on the environment is the one that makes the draft, so the owner approves first and the draft comes after (see
    // the test of the environments below). It is read as its own entry, which no older entry can stand in for.
    const workflowEntry = changelogEntry('workflow');
    expect(workflowEntry).toContain('[RELEASE.md](RELEASE.md) describes each job and check');
    expect(workflowEntry).toContain(
      'once the owner approves in the `release` environment it makes a draft Release, attaches them and `SHA256SUMS` to it, and publishes it',
    );
    // It says what the check of that environment needs: a required reviewer, and administrators who cannot bypass its rules.
    expect(workflowEntry).toContain(
      'it stops unless the `release` environment has a required reviewer and its setting "Allow administrators to bypass configured protection rules" is off',
    );
    expect(changelog).not.toContain('to a draft Release, and publishes it once the owner approves');
  });

  test('the sentence on what the comments of release.yml and the changelog point to names the subsection for the comments and the file for the changelog, as each does (planted control)', () => {
    const changelog = read('CHANGELOG.md');
    // The comments of the workflow point at the subsection by its heading. The changelog points at
    // the file: its entry links the page, no pointer of the changelog names a heading of the page,
    // and no link of it goes to an anchor of the page.
    expect(releasePointersIn(read('.github/workflows/release.yml')).headings).toContain(
      GITHUB_CHECKS_HEADING,
    );
    expect(releasePointersIn(changelog).headings).not.toContain(GITHUB_CHECKS_HEADING);
    expect(changelog).not.toContain('RELEASE.md#');
    expect(changelogEntry('workflow')).toContain(
      '[RELEASE.md](RELEASE.md) describes each job and check',
    );
    // So the one sentence that says where the description is pointed at from says the subsection
    // for the one and the file for the other.
    const pointedAt = [
      'the comments in `release.yml` point to this subsection',
      'the changelog points to this file',
    ];
    expect(inOneSentence(githubChecks, pointedAt)).toBe(true);
    expect(githubChecks).not.toContain('the changelog point here');
    // Planted control: the sentence as it stood says one pointer for both, and a changelog that
    // names the subsection is found.
    const stood = 'the comments in `release.yml` and the changelog point here.';
    expect(inOneSentence(stood, pointedAt)).toBe(false);
    // Both pointers in the text, each in a sentence of its own, are no one sentence that says each.
    const apart =
      'Here the comments in `release.yml` point to this subsection. ' +
      'Elsewhere, the changelog points to this file.';
    expect(missingPhrases(apart, pointedAt)).toEqual([]);
    expect(inOneSentence(apart, pointedAt)).toBe(false);
    const naming = `${changelog}\nSee RELEASE.md, "${GITHUB_CHECKS_HEADING}".`;
    expect(releasePointersIn(naming).headings).toContain(GITHUB_CHECKS_HEADING);
  });

  test('a pointer to RELEASE.md in the workflows, the scripts and the pages names a heading that the page has, and none names an item of a list by its number (planted control)', () => {
    const titles = headingsOf(release)
      .filter(({ level }) => level === 2 || level === 3)
      .map(({ title }) => title);
    const files = [
      '.github/workflows/release.yml',
      '.github/workflows/ci.yml',
      '.gitlab-ci.yml',
      'scripts/release-check.sh',
      'CHANGELOG.md',
      'README.md',
      'docs/install.md',
    ];
    const pointers = files.map((file) => ({ file, ...releasePointersIn(read(file)) }));
    expect(
      pointers.flatMap(({ file, numbered }) => numbered.map((pointer) => `${file}: ${pointer}`)),
    ).toEqual([]);
    expect(
      pointers.flatMap(({ file, headings }) =>
        headings
          .filter((heading) => !titles.includes(heading))
          .map((heading) => `${file}: "${heading}"`),
      ),
    ).toEqual([]);
    // The reader finds the pointers that the files hold, so that a clean result is no reader that finds nothing: the workflow names
    // the subsection of the checks, and the release check names the section about the history.
    expect(
      pointers.find(({ file }) => file === '.github/workflows/release.yml')?.headings,
    ).toContain(GITHUB_CHECKS_HEADING);
    expect(pointers.find(({ file }) => file === 'scripts/release-check.sh')?.headings).toEqual([
      'Publishing the history',
    ]);
    expect(titles).toEqual(expect.arrayContaining(['Release workflow', GITHUB_CHECKS_HEADING]));
    // Planted control: a pointer by heading, by two headings, by a heading that a comment wraps, by number in two forms, one that
    // names nothing, and a link to the page.
    expect(releasePointersIn('# RELEASE.md, "What github-release checks", is the one')).toEqual({
      headings: ['What github-release checks'],
      numbered: [],
    });
    expect(
      releasePointersIn('#   RELEASE.md ("Release workflow", "What github-release checks")'),
    ).toEqual({
      headings: ['Release workflow', 'What github-release checks'],
      numbered: [],
    });
    expect(releasePointersIn('#   (RELEASE.md, "Publishing the\n#   history")').headings).toEqual([
      'Publishing the history',
    ]);
    expect(releasePointersIn('#   RELEASE.md ("Release\n#   workflow", item 5) is')).toEqual({
      headings: ['Release workflow'],
      numbered: ['RELEASE.md ("Release workflow", item 5'],
    });
    expect(releasePointersIn('# changes (RELEASE.md, item 5).').numbered).toEqual([
      'RELEASE.md, item 5',
    ]);
    expect(
      releasePointersIn('RELEASE.md says what a re-run does, see [RELEASE.md](RELEASE.md)'),
    ).toEqual({
      headings: [],
      numbered: [],
    });
  });

  test('it says a Release that is not immutable fails every re-run, what the owner does then, and the pages that route rests on', () => {
    expect(missingPhrases(section, NOT_IMMUTABLE_CLAIMS)).toEqual([]);
    expect(section).not.toContain('the assets of a published Release cannot be changed');
    expect(section).not.toContain('so the failure means that someone switched it off since');
    // The owner's steps stand in this order: the flag is read again, the setting is checked, and the delete comes last.
    const steps = [
      'Read the flag again',
      'Make sure that "Enable release immutability" is on.',
      'Delete the Release of the tag but not the tag',
    ].map((step): [string, number] => [step, section.indexOf(step)]);
    expect(steps.map(([step, at]) => [step, at >= 0])).toEqual(steps.map(([step]) => [step, true]));
    expect(steps.map(([, at]) => at)).toEqual(steps.map(([, at]) => at).sort((a, b) => a - b));
    // The route cites the pages it rests on, each read when the route was written.
    for (const page of [
      'https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/establish-provenance-and-integrity/prevent-release-changes',
      'https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs',
      'https://cli.github.com/manual/gh_release_delete',
    ]) {
      expect([page, release.includes(page)]).toEqual([page, true]);
    }
  });

  test('the bullet on release immutability gives both causes of a read-back that finds the Release not reported as immutable and sends the owner to the subsection that says what to do, whose first step is a second read of the flag (planted control)', () => {
    const workflowSection = sectionOf(release, 'Release workflow');
    const bullet = itemOf(
      subsectionOf(workflowSection, 'Settings outside the repository'),
      'Release immutability is on',
    );
    const causes = [
      'A read-back that finds the Release not reported as immutable means that someone has switched the setting off since',
      'or that GitHub had not yet reported the flag when the job gave up',
    ];
    const pointer = '"When github-release stops" says what the owner does then';
    const problems = (text: string): string[] => [
      ...missingPhrases(text, [...causes, pointer]).map((phrase) => `lacks: ${phrase}`),
      ...(text.includes('the bullet above') ? ['points at the bullet above'] : []),
      ...(text.includes('a failed read-back means') ? ['covers every failed read-back'] : []),
    ];
    // The bullet gives both causes to the read-back that finds the Release not reported as
    // immutable, and not to every read-back that fails: "What github-release checks" has the
    // read-back fail as well unless the files are the staged ones and the tag still names the
    // commit that was built, and for those the repair is a new version. The bullet sends the owner
    // to the subsection by its heading. The bullet above it is the one on the release
    // environment, which says nothing of a Release that GitHub does not report as immutable.
    expect(problems(bullet)).toEqual([]);
    // The heading is one of the page, and what stands under it is what the bullet promises: the
    // owner's steps for such a Release, which start with a second read of the flag and come to the
    // delete last.
    expect(headingsOf(release).map(({ title }) => title)).toContain('When github-release stops');
    const route = itemOf(
      subsectionOf(workflowSection, 'When github-release stops'),
      'A Release that GitHub does not report as immutable',
    );
    expect(route).toContain('1. Read the flag again');
    expect(route.indexOf('Read the flag again')).toBeLessThan(route.indexOf('Delete the Release'));
    // Planted control: the bullet as it stood gave one cause and pointed at the bullet above, and
    // the checks name each. A bullet that gives both causes to every failed read-back is found
    // too.
    const stood =
      '- Release immutability is on: `github-release` fails when GitHub does not report a ' +
      'Release as immutable, so a Release that is not immutable means that someone has ' +
      'switched the setting off since; the bullet above says what the owner does then.';
    expect(problems(stood)).toEqual([
      'lacks: A read-back that finds the Release not reported as immutable means that someone has switched the setting off since',
      'lacks: or that GitHub had not yet reported the flag when the job gave up',
      'lacks: "When github-release stops" says what the owner does then',
      'points at the bullet above',
    ]);
    const broad =
      '- Release immutability is on: `github-release` reads the published Release back and fails ' +
      'when GitHub does not report it as immutable, so a failed read-back means that someone has ' +
      'switched the setting off since, or that GitHub had not yet reported the flag when the job ' +
      'gave up; "When github-release stops" says what the owner does then.';
    expect(problems(broad)).toEqual([
      'lacks: A read-back that finds the Release not reported as immutable means that someone has switched the setting off since',
      'covers every failed read-back',
    ]);
  });

  test('it lists the release environment, release immutability and the tag ruleset as settings that are in place, and apart from them the four settings that the owner makes once', () => {
    expect(missingPhrases(section, SETTINGS_CLAIMS)).toEqual([]);
    // The three that are in place are in present tense, and no sentence says that the approval is all that a person does. The four
    // that the owner makes once are named as the owner's, so a reader does not take them for settings that are in place.
    for (const gone of [
      'sets up three things',
      'switched on before the first Release is published',
      'the one step that is left to a person',
      'of the two settings below',
    ]) {
      expect([gone, section.toLowerCase().includes(gone.toLowerCase())]).toEqual([gone, false]);
    }
  });

  test('the facts that the page states about the settings and the failure route are the ones of the workflow and the packages', () => {
    const github = workflow.jobs['github-release'];
    const tag = workflow.on.push.tags[0];
    const rows: [string, boolean, boolean][] = [
      [
        'the tag ruleset and the policies of the environment name the one tag pattern that starts the workflow',
        workflow.on.push.tags.length === 1,
        says(
          section,
          `deployment policies for the default branch and the tags \`${tag}\``,
          `covers the tags \`${tag}\``,
        ),
      ],
      [
        'github-release fails unless GitHub reports the Release as immutable',
        /\[ "\$\{immutable\}" != true \]/.test(runsOf(github)),
        says(
          section,
          '`github-release` reads the published Release back and fails when GitHub does not report it as immutable',
        ),
      ],
      [
        'the owner reads the flag that the job reads, in the repository that the packages name',
        /field "\$\{RUNNER_TEMP\}\/release\.json" immutable/.test(runsOf(github)),
        says(section, `\`gh api repos/${repositorySlug()}/releases/tags/<tag> --jq .immutable\``),
      ],
      [
        'both jobs that read the environment stop unless administrators cannot bypass it, and name the setting that the page tells the owner to turn off',
        [workflow.jobs['verify-tag'], github].every(
          (job) =>
            runsOf(job).includes('can_admins_bypass') && runsOf(job).includes(ADMIN_BYPASS_SETTING),
        ),
        says(section, `"${ADMIN_BYPASS_SETTING}" is off`),
      ],
    ];
    expect(rows).toEqual(rows.map(([what]) => [what, true, true]));
  });

  test('the owner works through the private-term checks before approving each release, not before a first approval', () => {
    // Each release has its own approval, so the checks that CI cannot run are needed before every one of them.
    expect(section).toContain('works through that list before approving each release');
    expect(section).not.toContain('before the first approval');
  });

  test('the version step of "Before any publish" names where the version is set, what stops a release when the files differ, and what moves with it', () => {
    expect(missingPhrases(sectionOf(release, 'Before any publish'), BEFORE_CLAIMS)).toEqual([]);
  });

  test('RELEASE.md says what is done after a release is published: the changelog heading and the install page move together, and a pre-release moves neither', () => {
    const after = sectionOf(release, 'After a release is published');
    expect(after).not.toBe('');
    expect(release.indexOf('## Before any publish')).toBeLessThan(
      release.indexOf('## After a release is published'),
    );
    expect(missingPhrases(after, AFTER_CLAIMS)).toEqual([]);
  });

  test('the reader of the files that a text names takes tokens with an extension, once each, and leaves out what the repository does not hold (planted control)', () => {
    const text =
      'See `docs/install.md`, `README.md` and `docs/install.md` again, `ci.yml`, `.gitlab-ci.yml`, `scripts/scrub.local.txt`, `yarn release:build` and `v*`.';
    expect(repositoryFilesNamedIn(text)).toEqual([
      'docs/install.md',
      'README.md',
      '.github/workflows/ci.yml',
      '.gitlab-ci.yml',
    ]);
    expect(repositoryFilesNamedIn('no file is named here')).toEqual([]);
  });

  test('the facts that the checklists state are the ones of the repository: the files and sections they name are there, and the version is set where they say', () => {
    const before = sectionOf(release, 'Before any publish');
    const after = sectionOf(release, 'After a release is published');
    const install = read('docs/install.md');
    const named = [
      'Release workflow',
      'Before any publish',
      'After a release is published',
    ].flatMap((heading) => repositoryFilesNamedIn(sectionOf(release, heading)));
    const absent = named.filter((file) => !existsSync(join(repoRoot, file)));
    expect(absent).toEqual([]);
    const rows: [string, boolean, boolean][] = [
      [
        'the version of the packages is set in .projenrc.ts, and the build-adapter job reads the version of the adapter from the pyproject.toml that the page names',
        projenrcSetsVersion(read('.projenrc.ts'), manifestOf('core').version) &&
          runsOf(workflow.jobs['build-adapter']).includes(ADAPTER_PYPROJECT),
        says(
          before,
          'The version is set in `.projenrc.ts`',
          `the \`[project]\` table of \`${ADAPTER_PYPROJECT}\``,
        ),
      ],
      [
        'the install page has the sections that the checklists name',
        [
          'Package identifiers',
          'Build the packages',
          'Use the packages from a checkout',
          'Install from a GitHub Release',
        ].every((heading) => sectionOf(install, heading) !== ''),
        says(
          before,
          '"Build the packages"',
          '"Use the packages from a checkout"',
          '"Package identifiers"',
        ) && says(after, '"Install from a GitHub Release"'),
      ],
      [
        'the three sections name files at all, so that the check of their names read something',
        named.length > 0,
        says(sectionOf(release, 'Release workflow'), '.github/workflows/release.yml'),
      ],
    ];
    expect(rows).toEqual(rows.map(([what]) => [what, true, true]));
  });

  test('the reader of the version that .projenrc.ts sets takes the constant and no other place that holds the number (planted control)', () => {
    const constant = (version: string): string => `const VERSION = '${version}';`;
    const peers = "const peers = ['@cfq/core@^1.0.0'];";
    const lines = (...texts: string[]): string => texts.join('\n');
    for (const [what, source, expected] of [
      ['the constant holds the version', constant('1.0.0'), true],
      ['the constant stands among other lines', lines('// a', constant('1.0.0'), peers), true],
      ['the constant holds another version', constant('1.1.0'), false],
      ['a range of a peer dependency holds the number', lines(constant('1.1.0'), peers), false],
      ['a comment holds the number', lines('// raised from 1.0.0', constant('1.1.0')), false],
      ['a comment holds the line of the constant', `// ${constant('1.0.0')}`, false],
      ['two lines declare the constant', lines(constant('1.0.0'), constant('1.0.0')), false],
      ['no line holds the number', "const GO_MODULE = 'github.com/awslabs/x';", false],
    ] as [string, string, boolean][]) {
      expect([what, projenrcSetsVersion(source, '1.0.0')]).toEqual([what, expected]);
    }
  });
});

describe('docs/install.md installs from a GitHub Release', () => {
  const install = read('docs/install.md');
  const section = flat(sectionOf(install, 'Install from a GitHub Release'));
  const python = flat(subsectionOf(sectionOf(install, 'Install from a GitHub Release'), 'Python'));
  const pythonFences = fencesOf(
    subsectionOf(sectionOf(install, 'Install from a GitHub Release'), 'Python'),
  );
  /** The blocks of the Python subsection that run pip, whatever language their fence names: one command each. */
  const pipCommands = pythonFences.filter((fence) => PIP_INSTALL.test(fence));
  /** The block of the Python subsection that reads SHA256SUMS and writes the requirements file. */
  const requirementsBlock = pythonFences.find((fence) => fence.includes('SHA256SUMS')) ?? '';

  test('there is no registry section: the Release section stands first and precedes the build-from-checkout route', () => {
    expect(install).not.toContain('## Install from PyPI');
    // No instruction installs a package by name. The one place that writes a requirement of that form is the sentence that tells a
    // reader to delete such a line from earlier instructions, and the claims of the Python warning hold that sentence (below).
    expect(install.split(`${pythonDistributions()[0]}==`)).toHaveLength(2);
    expect(section).not.toBe('');
    expect(install.indexOf('## Install from a GitHub Release')).toBeLessThan(
      install.indexOf('## Build the packages'),
    );
  });

  test('the section covers each language', () => {
    expect(section).toContain('npm install');
    expect(section).toContain('pip install');
    expect(section).toContain('mvn install:install-file');
    expect(section).toContain('software.amazon.constructsforquicksight');
    expect(section).toContain('nuget.config');
    expect(section).toContain(`<PackageReference Include="${dotnetPackageIds()[0]}"`);
    expect(section).toContain(
      'go mod edit -replace github.com/awslabs/constructs-for-quicksight-go/cfqcore=',
    );
  });

  test('the .NET route reads the downloaded packages through a nuget.config that clears the sources of the machine and maps Cfq.* to the downloaded directory alone, as the checkout route does (planted control)', () => {
    const dotnet = subsectionOf(sectionOf(install, 'Install from a GitHub Release'), '.NET');
    expect(dotnet).not.toBe('');
    // The directory is no source added beside nuget.org: that command makes every name a lookup in both. The packages are no
    // `dotnet add package` either: NuGet's documentation says that command sends the package names to every configured source,
    // whatever the mapping says, so the page names it once, to tell the reader not to use it, and no block runs it.
    const commands = fencesOf(dotnet).join('\n');
    expect(commands).not.toContain('dotnet nuget add source');
    expect(commands).not.toContain('dotnet add package');
    expect(commands).not.toContain('dotnet package add');
    // Older tooling ignores a mapping, and a package that is already in the global packages folder is used without a look-up.
    expect(missingPhrases(dotnet, INSTALL_CLAIMS['dotnet-notes'])).toEqual([]);
    const config = fencesOf(dotnet).find((fence) => fence.includes('<configuration>')) ?? '';
    expect(nugetConfigProblems(config)).toEqual([]);
    const checkout = fencesOf(
      subsectionOf(sectionOf(install, 'Use the packages from a checkout'), '.NET'),
    ).find((fence) => fence.includes('<configuration>'));
    expect(nugetConfigProblems(checkout ?? '')).toEqual([]);
    // Both packages are referenced at the version of the release, in the project file.
    for (const id of dotnetPackageIds()) {
      expect(commands).toContain(
        `<PackageReference Include="${id}" Version="${releasedVersion()}" />`,
      );
    }
    // Planted: each way to leave a name of the directory to nuget.org is named, and a good config raises nothing.
    expect(nugetConfigProblems(config.replace('<clear />', ''))).toEqual([
      expect.stringContaining('does not start with <clear />'),
    ]);
    expect(
      nugetConfigProblems(
        config.replace(
          '<package pattern="*" />',
          '<package pattern="*" />\n<package pattern="Cfq.*" />',
        ),
      ),
    ).toEqual([expect.stringContaining('the source nuget.org is a URL and maps *, Cfq.*')]);
    expect(
      nugetConfigProblems(
        config.replace(/<packageSource key="cfq-release">[\s\S]*?<\/packageSource>/, ''),
      ),
    ).toEqual([expect.stringContaining('the source cfq-release has no mapping')]);
    expect(
      nugetConfigProblems(
        config.replace(/<packageSourceMapping>[\s\S]*<\/packageSourceMapping>/, ''),
      ),
    ).toContain('there is no packageSourceMapping');
    expect(
      nugetConfigProblems(config.replace('<package pattern="Cfq.*" />', '<package pattern="*" />')),
    ).toEqual([expect.stringContaining('the directory cfq-release maps * and not Cfq.*')]);
    // Each `<add>` of the sources block is read by its attributes, whatever their order, quotes and company, so a source that the first
    // reader skipped is checked: the config with nuget.org spelled each way is clean, and the same config with `Cfq.*` mapped to it is named.
    const nugetOrg = '<add key="nuget.org" value="https://api.nuget.org/v3/index.json" />';
    const withCfqMapped = (text: string): string =>
      text.replace(
        '<package pattern="*" />',
        '<package pattern="*" />\n<package pattern="Cfq.*" />',
      );
    for (const source of [
      '<add value="https://api.nuget.org/v3/index.json" key="nuget.org" />',
      "<add key='nuget.org' value='https://api.nuget.org/v3/index.json' />",
      '<add key="nuget.org" value="https://api.nuget.org/v3/index.json" protocolVersion="3" />',
    ]) {
      const spelled = config.replace(nugetOrg, source);
      expect(spelled).not.toBe(config);
      expect([source, nugetConfigProblems(spelled)]).toEqual([source, []]);
      expect([source, nugetConfigProblems(withCfqMapped(spelled))]).toEqual([
        source,
        ['the source nuget.org is a URL and maps *, Cfq.*'],
      ]);
    }
    // An `<add>` that stands outside the sources block is a setting and no source, and a comment holds no element: a source that is
    // commented out is not read, and a `<clear />` that is commented out clears nothing.
    const setting =
      '<config>\n    <add key="globalPackagesFolder" value="/tmp/cfq-packages" />\n  </config>\n  ';
    expect(
      nugetConfigProblems(config.replace('<packageSources>', `${setting}<packageSources>`)),
    ).toEqual([]);
    expect(
      nugetConfigProblems(
        config.replace(
          '</packageSources>',
          '<!-- <add key="old" value="/tmp/old" /> -->\n</packageSources>',
        ),
      ),
    ).toEqual([]);
    expect(nugetConfigProblems(config.replace('<clear />', '<!-- <clear /> -->'))).toEqual([
      expect.stringContaining('does not start with <clear />'),
    ]);
    // A source that cannot be read is named and never skipped: one with no value, no key, no quotes and an empty key.
    for (const broken of [
      '<add key="broken" />',
      '<add value="/tmp/broken" />',
      '<add key=broken value=/tmp/broken />',
      '<add key="" value="/tmp/broken" />',
    ]) {
      expect(
        nugetConfigProblems(config.replace('</packageSources>', `${broken}\n</packageSources>`)),
      ).toEqual([`the source ${broken} cannot be read: it has no key or no value in quotes`]);
    }
    // A key that the mapping names and no source has is named. A mapping element that closes itself holds no pattern and does not
    // take the element after it with it, a key that the mapping names twice has the patterns of both blocks read, and a package
    // element with no pattern is named.
    expect(
      nugetConfigProblems(
        config.replace(
          '</packageSourceMapping>',
          '<packageSource key="ghost">\n<package pattern="Cfq.*" />\n</packageSource>\n</packageSourceMapping>',
        ),
      ),
    ).toEqual(['the mapping of ghost names no source']);
    expect(
      nugetConfigProblems(
        config.replace(
          '<packageSource key="nuget.org">',
          '<packageSource key="ghost" />\n<packageSource key="nuget.org">',
        ),
      ),
    ).toEqual(['the mapping of ghost names no source']);
    expect(
      nugetConfigProblems(
        config.replace(
          '</packageSourceMapping>',
          '<packageSource key="nuget.org">\n<package pattern="Cfq.*" />\n</packageSource>\n</packageSourceMapping>',
        ),
      ),
    ).toEqual(['the source nuget.org is a URL and maps *, Cfq.*']);
    expect(nugetConfigProblems(config.replace('<package pattern="*" />', '<package />'))).toEqual([
      'the mapping of nuget.org has a package element with no pattern: <package />',
    ]);
    expect(
      nugetConfigProblems(
        config.replace(
          '</packageSourceMapping>',
          '<packageSource>\n<package pattern="Cfq.*" />\n</packageSource>\n</packageSourceMapping>',
        ),
      ),
    ).toEqual(['a packageSource of the mapping has no key in quotes: <packageSource>']);
    // A second block of either kind is a problem of its own, and it is read as the first one is: a source that a second
    // `packageSources` block adds and no mapping covers is named beside it, and so is a mapping that a second
    // `packageSourceMapping` block adds that sends `Cfq.*` to nuget.org, where a reader that stopped at the first block of each kind
    // found nothing. A second block with nothing in it is a problem as well, and it is named for the `<clear />` it lacks.
    const secondSources =
      '<packageSources>\n<clear />\n<add key="extra" value="https://extra.example/v3/index.json" />\n</packageSources>';
    expect(
      nugetConfigProblems(
        config.replace('</packageSources>', `</packageSources>\n${secondSources}`),
      ),
    ).toEqual([
      'the config has 2 packageSources blocks and must have one',
      'the source extra has no mapping',
    ]);
    const secondMapping =
      '<packageSourceMapping>\n<packageSource key="nuget.org">\n<package pattern="Cfq.*" />\n</packageSource>\n</packageSourceMapping>';
    expect(
      nugetConfigProblems(
        config.replace('</packageSourceMapping>', `</packageSourceMapping>\n${secondMapping}`),
      ),
    ).toEqual([
      'the config has 2 packageSourceMapping blocks and must have one',
      'the source nuget.org is a URL and maps *, Cfq.*',
    ]);
    expect(
      nugetConfigProblems(
        config.replace(
          '</packageSources>',
          '</packageSources>\n<packageSources>\n</packageSources>',
        ),
      ),
    ).toEqual([
      'the config has 2 packageSources blocks and must have one',
      'packageSources does not start with <clear />, so a source of the machine stays enabled',
    ]);
  });

  test('PyPI is named in docs/install.md by the warning paragraph of the Python subsection alone, and the spans that ban the word stay clear of it', () => {
    // The warning is the first paragraph of the subsection, and it stands beside the commands it protects. No other paragraph of
    // the subsection and no other part of the page names PyPI. The bans of this file (the opening paragraph of install.md below,
    // the two READMEs and the workflow section of RELEASE.md above) read other spans, so the one place that names PyPI is this one.
    const pythonText = subsectionOf(sectionOf(install, 'Install from a GitHub Release'), 'Python');
    const warning = pythonText.split('\n\n')[1];
    expect(warning).toContain('This project publishes nothing to PyPI');
    expect(pypiNamesIn(pythonText.replace(warning, ''))).toEqual([]);
    expect(pypiNamesIn(install.replace(pythonText, ''))).toEqual([]);
  });

  test('the Python install warns that the project publishes nothing to PyPI, so a name looked up there is not the project, and says the requirements file lists the core wheel beside the others', () => {
    // cfq-cdk and cfq-sqlalchemy depend on cfq-core by name. With no registry release, an install that leaves that name to pip
    // fetches whatever another party registered under it, so the page says why the core wheel is listed with the others, and that
    // the line of the core wheel stays whichever lines the reader deletes.
    expect(
      missingPhrases(python, [...INSTALL_CLAIMS['python-warning'], `the names ${namesOfThree()}`]),
    ).toEqual([]);
    expect(python).not.toContain('in the same command');
    // One command installs the file, and it names nothing else: no wheel, no URL, no name. It runs only on a file that has something
    // in it, because pip takes an empty file for a list of nothing and exits 0, and it says why it does not run otherwise, on stderr,
    // and ends the script with a status that is not 0: an `if` and not a list of `&&`, whose failing test a `set -e` does not read.
    // The environment is made inside that branch, which is the one place where the block has a file to install: a run that stops for
    // want of the file leaves the `.venv` that is there as it was, and the block never deletes the `.venv` that is the active one.
    expect(pipCommands).toEqual([
      [
        `if test -s ${REQUIREMENTS_FILE}; then`,
        '  if test "${VIRTUAL_ENV:-}" -ef .venv; then',
        `    echo "${ACTIVE_ENVIRONMENT_STOP}" >&2`,
        '    false',
        '  else',
        '    python3 -m venv --clear .venv',
        `    .venv/bin/pip install -r ${REQUIREMENTS_FILE}`,
        '  fi',
        'else',
        `  echo "${REQUIREMENTS_FILE} is missing or empty" >&2`,
        '  false',
        'fi',
        '',
      ].join('\n'),
    ]);
    expect(pythonFences).toHaveLength(2);
  });

  test('the block that installs the requirements file runs pip on the file of the version with lines in it and on no other: a file that is empty, missing or of another version stops it before pip runs and before it deletes the .venv that is there, a .venv that is the active environment stops it too, and a script under set -e stops with it (planted control)', () => {
    const block = pipCommands[0];
    const version = pythonVersion(releasedVersion());
    const file = requirementsFileOf(version);
    const lines = 'cfq-core @ https://example.test/cfq_core-1.0.0-py3-none-any.whl#sha256=ab\n';
    const installed = `install -r ${file}\n`;
    const full = runInstallBlock(block, { [file]: lines }, version);
    expect([full.status, full.written]).toEqual([0, installed]);
    // The environment is made new: python3 ran with --clear, which emptied the `.venv` that was there, so its marker is gone.
    expect([full.readBack['python3-calls.txt'], full.readBack['.venv/marker']]).toEqual([
      '-m venv --clear .venv\n',
      undefined,
    ]);
    // A script under `set -e` that goes on after the block goes on after a block that installed.
    const through = runInstallBlock(block, { [file]: lines }, version, 'echo after\n');
    expect([through.status, through.stdout, through.written]).toEqual([0, 'after\n', installed]);
    // The file that an earlier run of the page left empty, the file that no run wrote, and the file of an earlier version, which a
    // run that failed leaves in place: pip does not run, python3 does not run either, so the `.venv` that is there keeps its marker,
    // the block says on stderr which file is missing or empty and ends with a status that is not 0, and the script under `set -e`
    // ends with it, so that `after` is never printed.
    for (const [what, files] of [
      ['an empty file', { [file]: '' }],
      ['no file', {}],
      ['the file of an earlier version', { [requirementsFileOf('0.9.0')]: lines }],
    ] as const) {
      const stopped = runInstallBlock(block, files, version);
      expect([what, stopped.status === 0, stopped.written]).toEqual([what, false, undefined]);
      expect([what, stopped.stderr]).toEqual([what, `${file} is missing or empty\n`]);
      expect([
        what,
        stopped.readBack['python3-calls.txt'],
        stopped.readBack['.venv/marker'],
      ]).toEqual([what, undefined, 'kept\n']);
      const scripted = runInstallBlock(block, files, version, 'echo after\n');
      expect([what, scripted.status === 0, scripted.stdout, scripted.written]).toEqual([
        what,
        false,
        '',
        undefined,
      ]);
      expect([what, scripted.readBack['.venv/marker']]).toEqual([what, 'kept\n']);
    }
    // The `.venv` that is the active environment stops the block that has a file to install, under each spelling of that directory
    // (the path, the path with a slash, a link to it): the `python3` of a shell with an environment active is the one of that
    // environment, and `--clear` deletes it. The block says so on stderr, runs neither python3 nor pip, and leaves the environment
    // as it was. Another environment that is active does not stop it.
    for (const active of ['this', 'this, with a slash', 'this, through a link'] as const) {
      const refused = runInstallBlock(block, { [file]: lines }, version, undefined, active);
      expect([active, refused.status === 0, refused.stderr, refused.written]).toEqual([
        active,
        false,
        `${ACTIVE_ENVIRONMENT_STOP}\n`,
        undefined,
      ]);
      expect([
        active,
        refused.readBack['python3-calls.txt'],
        refused.readBack['.venv/marker'],
      ]).toEqual([active, undefined, 'kept\n']);
      const scripted = runInstallBlock(block, { [file]: lines }, version, 'echo after\n', active);
      expect([active, scripted.status === 0, scripted.stdout]).toEqual([active, false, '']);
    }
    const elsewhere = runInstallBlock(block, { [file]: lines }, version, undefined, 'another');
    expect([elsewhere.status, elsewhere.written, elsewhere.readBack['.venv/marker']]).toEqual([
      0,
      installed,
      undefined,
    ]);
    // The controls, each of which is a way to install what it should not: the block without the test runs pip on the empty file, and
    // the guard that was a list of `&&` says nothing and lets a script under `set -e` go on after it, with no file and a status of 0.
    const bare = [
      'python3 -m venv --clear .venv',
      `.venv/bin/pip install -r ${REQUIREMENTS_FILE}`,
      '',
    ];
    const without = runInstallBlock(bare.join('\n'), { [file]: '' }, version);
    expect([without.status, without.written]).toEqual([0, installed]);
    const guarded = [
      'python3 -m venv --clear .venv',
      `test -s ${REQUIREMENTS_FILE} && .venv/bin/pip install -r ${REQUIREMENTS_FILE}`,
      '',
    ];
    const lost = runInstallBlock(guarded.join('\n'), {}, version, 'echo after\n');
    expect([lost.status, lost.stdout, lost.stderr, lost.written]).toEqual([
      0,
      'after\n',
      '',
      undefined,
    ]);
    // The block that made the environment before it looked for the file deleted the `.venv` that was there on every stop above, and
    // installed nothing. The block that has a file and no test for the active environment deletes that environment and goes on.
    const wiping = [
      'python3 -m venv --clear .venv',
      `if test -s ${REQUIREMENTS_FILE}; then`,
      `  .venv/bin/pip install -r ${REQUIREMENTS_FILE}`,
      'else',
      `  echo "${REQUIREMENTS_FILE} is missing or empty" >&2`,
      '  false',
      'fi',
      '',
    ];
    const wiped = runInstallBlock(wiping.join('\n'), {}, version);
    expect([wiped.status === 0, wiped.written, wiped.readBack['.venv/marker']]).toEqual([
      false,
      undefined,
      undefined,
    ]);
    const unguarded = [
      `if test -s ${REQUIREMENTS_FILE}; then`,
      '  python3 -m venv --clear .venv',
      `  .venv/bin/pip install -r ${REQUIREMENTS_FILE}`,
      'else',
      `  echo "${REQUIREMENTS_FILE} is missing or empty" >&2`,
      '  false',
      'fi',
      '',
    ];
    const deleted = runInstallBlock(
      unguarded.join('\n'),
      { [file]: lines },
      version,
      undefined,
      'this',
    );
    expect([deleted.status, deleted.written, deleted.readBack['.venv/marker']]).toEqual([
      0,
      installed,
      undefined,
    ]);
  });

  test('the Python install sets the tag and the version once, reads the digest of each wheel from SHA256SUMS by its file name, and lists the wheels in one requirements file, core first, each at its tag-pinned URL under the file name the package builds', () => {
    const released = releasedVersion();
    const [core, cdk, adapter] = pythonDistributions();
    const wheels: [string, string][] = [
      [core, 'core_sha'],
      [cdk, 'cdk_sha'],
      [adapter, 'sqlalchemy_sha'],
    ];
    const fileOf = (distribution: string): string =>
      `${wheelName(distribution)}-\${version}-py3-none-any.whl`;
    // The whole block, line by line. The tag is v<version> of the newest release and `version` is its PEP 440 spelling, which a plain
    // X.Y.Z shares; the two are set once and every URL and file name below them is made of them.
    expect(requirementsBlock).toBe(
      [
        `tag=v${released}`,
        `version=${pythonVersion(released)}`,
        `release=${RELEASES_DOWNLOAD}/\${tag}`,
        'curl -fsSLO "${release}/SHA256SUMS"',
        `wheel_sha() { awk -v file="$1" '$2 == file { print $1 }' SHA256SUMS; }`,
        ...wheels.map(
          ([distribution, variable]) => `${variable}="$(wheel_sha "${fileOf(distribution)}")"`,
        ),
        `cat > ${REQUIREMENTS_FILE}.new <<EOF && mv ${REQUIREMENTS_FILE}.new ${REQUIREMENTS_FILE}`,
        ...wheels.map(
          ([distribution, variable]) =>
            `${distribution} @ \${release}/${fileOf(distribution)}#sha256=\${${variable}:?}`,
        ),
        'EOF',
        '',
      ].join('\n'),
    );
    // The page does not take the pairs of a variable and a file on trust from the expectation above: it is read back, by what it
    // says, and finds no digest read from one file and used for another.
    expect(pinProblems(requirementsBlock)).toEqual([]);
    expect(requirementsBlock.split('\n').filter((line) => line.includes(' @ '))).toHaveLength(3);
    // No wheel is named anywhere but in that block, and the install block holds no URL, name or wheel: it takes the file.
    const others = pythonFences.filter((fence) => fence !== requirementsBlock);
    expect(others.some((fence) => /\.whl|https?:/.test(fence))).toBe(false);
  });

  test('the reader of the pins finds a digest of another file, a variable with no stop, a digest written out, a URL with no fragment and a name that is not its file (planted control)', () => {
    const block = requirementsBlock;
    expect(pinProblems(block)).toEqual([]);
    const unpinned = /not a requirement pinned by a variable/;
    const planted: { from: string; to: string; problem: RegExp }[] = [
      // The digest of the cdk wheel on the line of the core wheel.
      {
        from: '#sha256=${core_sha:?}',
        to: '#sha256=${cdk_sha:?}',
        problem: /cfq-core is pinned with cdk_sha, which is read from cfq_cdk-/,
      },
      // A variable with no :? stop: an empty digest would be a fragment with nothing in it.
      { from: '#sha256=${cdk_sha:?}', to: '#sha256=${cdk_sha}', problem: unpinned },
      // A digest written out.
      {
        from: '#sha256=${sqlalchemy_sha:?}',
        to: `#sha256=${'0'.repeat(64)}`,
        problem: unpinned,
      },
      // A URL with no fragment.
      { from: 'py3-none-any.whl#sha256=${cdk_sha:?}', to: 'py3-none-any.whl', problem: unpinned },
      // A variable read from the file of another wheel.
      {
        from: 'cdk_sha="$(wheel_sha "cfq_cdk-',
        to: 'cdk_sha="$(wheel_sha "cfq_core-',
        problem: /cfq-cdk is pinned with cdk_sha, which is read from cfq_core-/,
      },
      // A name that is not the one of its file.
      {
        from: 'cfq-cdk @ ${release}/cfq_cdk-',
        to: 'cfq-cdk @ ${release}/cfq_core-',
        problem: /cfq-cdk lists the file cfq_core-/,
      },
      // A line that is a name alone, and one that is a name and a version: each is a lookup by name, the risk the page warns of.
      {
        from: 'cfq-core @ ${release}/cfq_core-${version}-py3-none-any.whl#sha256=${core_sha:?}',
        to: 'cfq-core',
        problem: /not a requirement pinned by a variable with the :\? stop: cfq-core$/,
      },
      {
        from: 'cfq-sqlalchemy @ ${release}/cfq_sqlalchemy-${version}-py3-none-any.whl#sha256=${sqlalchemy_sha:?}',
        to: 'cfq-sqlalchemy==1.0.0',
        problem: /not a requirement pinned by a variable with the :\? stop: cfq-sqlalchemy==1.0.0$/,
      },
      // A fourth line after the three, a bare name that pip would look up on an index.
      {
        from: 'cfq-cdk @ ${release}/cfq_cdk-${version}-py3-none-any.whl#sha256=${cdk_sha:?}',
        to: 'cfq-cdk @ ${release}/cfq_cdk-${version}-py3-none-any.whl#sha256=${cdk_sha:?}\ncfq-cdk>=1',
        problem: /not a requirement pinned by a variable with the :\? stop: cfq-cdk>=1$/,
      },
    ];
    for (const { from, to, problem } of planted) {
      expect(block).toContain(from);
      expect([from, pinProblems(block.replace(from, to)).join('\n')]).toEqual([
        from,
        expect.stringMatching(problem),
      ]);
    }
    // A block with no here-document has no line to read, which is a problem and not a clean read; so is one that is never closed,
    // and one that holds nothing.
    expect(pinProblems('core_sha="$(wheel_sha "cfq_core-${version}-py3-none-any.whl")"\n')).toEqual(
      ['the block has no here-document, so there is no line to read'],
    );
    expect(pinProblems(block.replace(/\nEOF\n$/, '\n'))).toEqual([
      'the here-document is not closed by a line of EOF',
    ]);
    expect(pinProblems('cat > file <<EOF\nEOF\n')).toEqual([
      'the here-document holds no requirement',
    ]);
  });

  test('the reader of the pins refuses a here-document whose delimiter is quoted, since the shell then expands no variable in its lines (planted control)', () => {
    // With a quoted delimiter (any part of it quoted, or a backslash before it) the lines reach the
    // file as they stand, so `${release}` is no address and `${core_sha:?}` stops nothing: the file
    // would hold no pin at all, whatever the lines say.
    const block = requirementsBlock;
    expect(block).toContain('<<EOF');
    expect(pinProblems(block)).toEqual([]);
    for (const delimiter of ["'EOF'", '"EOF"', '\\EOF', "E'O'F"]) {
      expect([delimiter, pinProblems(block.replace('<<EOF', `<<${delimiter}`))]).toEqual([
        delimiter,
        ['the here-document has a quoted delimiter, so the shell expands no variable in its lines'],
      ]);
    }
  });

  test('the reader of the pins takes a here-string for no here-document, and still reads the here-document beside it (planted control)', () => {
    // `<<<` hands one word to a command. It opens no document that a later line could close, so its
    // `<<` is no opening, with the word after a space or not, and a quoted word is no quoted
    // delimiter. The workflow has here-strings of its own (`<<< "${attached}"`).
    const block = requirementsBlock;
    expect(block).toContain('<<EOF');
    expect(pinProblems(block)).toEqual([]);
    const noDocument = ['the block has no here-document, so there is no line to read'];
    const quoted = [
      'the here-document has a quoted delimiter, so the shell expands no variable in its lines',
    ];
    const quotedBlock = block.replace('<<EOF', "<<'EOF'");
    for (const herestring of [
      'read -r a b <<< "${sums}"',
      'read -r a b <<<"${sums}"',
      'cat <<<"$x"',
      "cat <<<'$x'",
    ]) {
      // On a line of its own it is no opening, so a block with no other line that opens a document
      // has no here-document, and above the real block it changes nothing.
      expect([herestring, pinProblems(`${herestring}\n`)]).toEqual([herestring, noDocument]);
      expect([herestring, pinProblems(`${herestring}\n${block}`)]).toEqual([herestring, []]);
      // The opening beside it is the one that is read: here, a quoted delimiter.
      expect([herestring, pinProblems(`${herestring}\n${quotedBlock}`)]).toEqual([
        herestring,
        quoted,
      ]);
    }
    // On the line of the opening itself, with the here-string first.
    expect(pinProblems(block.replace('<<EOF', '<<<"$x" <<EOF'))).toEqual([]);
    expect(pinProblems(block.replace('<<EOF', `<<<"$x" <<'EOF'`))).toEqual(quoted);
  });

  test('the block that writes the requirements file, run in bash against a stand-in curl, pins each wheel with the digest of its own file, and a wheel with no line in SHA256SUMS leaves the file that was there as it was', () => {
    const released = releasedVersion();
    const distributions = pythonDistributions();
    const digestOf = (name: string): string => createHash('sha256').update(name).digest('hex');
    // Every asset of a release that these names could be mistaken for has a line in SHA256SUMS, each with a digest of its own: the
    // tarballs, the sdists and the wheels. A pin to the line of another file shows, and so does a lookup by a prefix of the name.
    const sumsOf = (version: string, leaveOut: string[] = []): string =>
      [
        `cfq-core-${version}.tgz`,
        `cfq-cdk-${version}.tgz`,
        ...distributions.flatMap((distribution) => [
          wheelFile(distribution, version),
          sdistFile(distribution, version),
        ]),
      ]
        .filter((name) => !leaveOut.includes(name))
        .map((name) => `${digestOf(name)}  ${name}\n`)
        .join('');
    // What the file holds for a release: a line for each wheel, core first, under the tag, with the digest of its own file.
    const requirementsOf = (version: string): string =>
      distributions
        .map((distribution) => {
          const file = wheelFile(distribution, version);
          return `${distribution} @ ${RELEASES_DOWNLOAD}/v${version}/${file}#sha256=${digestOf(file)}\n`;
        })
        .join('');
    const sums = sumsOf(released);
    const current = pythonVersion(released);
    const currentFile = requirementsFileOf(current);

    // The run replaces the stale file of the version, and the file that the block writes first is gone with the move: nothing is
    // left beside it.
    const stable = runRequirementsBlock(requirementsBlock, sums, current);
    expect([stable.status, stable.stderr]).toEqual([0, '']);
    expect(stable.curlArguments).toBe(`-fsSLO ${assetBase()}/SHA256SUMS`);
    expect(stable.written).toBe(requirementsOf(released));
    expect(stable.files).toEqual(['SHA256SUMS', 'curl-arguments.txt', currentFile, 'sums.txt']);

    // A wheel with no line in SHA256SUMS: the command that writes the file fails and names the variable, and the move that follows
    // does not run, so the file that was there stays as it was, with the digests the reader kept it for. The file that the block
    // writes first is truncated by its redirection before the expansion fails, and it is all that the failed run leaves: empty.
    const cdkWheel = wheelFile(distributions[1], released);
    const missing = runRequirementsBlock(requirementsBlock, sumsOf(released, [cdkWheel]), current);
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toContain('cdk_sha');
    expect(missing.written).toBe('stale line\n');
    expect(missing.files).toEqual([
      'SHA256SUMS',
      'curl-arguments.txt',
      currentFile,
      `${currentFile}.new`,
      'sums.txt',
    ]);

    // A pre-release, spelled as the page says: the tag as the tag spells it, and the version as the names of the Python files spell
    // it. The page keeps one release in its commands, so the run sets the two lines of the block to the pre-release.
    const pre = PRE_RELEASE;
    const asPre = (spelled: string): string =>
      requirementsBlock
        .replace(`tag=v${released}`, `tag=v${pre}`)
        .replace(`version=${current}`, `version=${spelled}`);
    const right = runRequirementsBlock(asPre(pythonVersion(pre)), sumsOf(pre), pythonVersion(pre));
    expect([right.status, right.stderr]).toEqual([0, '']);
    expect(right.written).toBe(requirementsOf(pre));
    expect(right.written).toContain(`/v${pre}/cfq_core-1.1.0rc1-py3-none-any.whl#sha256=`);

    // The version spelled as the tag spells it finds no line for any wheel, and the file that was there stays as it was.
    const wrong = runRequirementsBlock(asPre(pre), sumsOf(pre), pre);
    expect(wrong.status).not.toBe(0);
    expect(wrong.stderr).toContain('core_sha');
    expect(wrong.written).toBe('stale line\n');
  });

  test('the Python install from a checkout names the local core wheel in the same command as every wheel it installs, and leaves no name to a lookup through find-links', () => {
    const checkout = subsectionOf(sectionOf(install, 'Use the packages from a checkout'), 'Python');
    expect(checkout).not.toBe('');
    // cfq-cdk and cfq-sqlalchemy depend on cfq-core by name: a separate command with --find-links leaves that name to whatever
    // an index answers beside the directory, so the core wheel goes into the command of the wheel that needs it. The page says that, and
    // that the adapter (named as its pyproject.toml names it) is no part of the output of yarn pacmak, so a checkout has no wheel for
    // it until the page builds one, into a new directory; the editable install is for working on the adapter, and the warning of the
    // Release section applies here as well.
    expect(
      missingPhrases(checkout, [
        ...INSTALL_CLAIMS['checkout-python'],
        `The ORM adapter \`${adapterIdentity().name}\` is not part of \`yarn pacmak\``,
      ]),
    ).toEqual([]);
    expect(checkout).not.toContain('--find-links');
    const core = '/path/to/constructs-for-quicksight/packages/core/dist/python/cfq_core-*.whl';
    const cdk = '/path/to/constructs-for-quicksight/packages/cdk/dist/python/cfq_cdk-*.whl';
    const adapter = '"${adapter_dist}"/cfq_sqlalchemy-*.whl';
    const installs = fencesOf(checkout).filter((fence) => PIP_INSTALL.test(fence));
    // The core wheel alone, the core and cdk wheels together, and the core and adapter wheels together, cfq-core first.
    expect(installs).toHaveLength(3);
    for (const command of installs) expect(command).toContain(core);
    for (const wheel of [cdk, adapter]) {
      const together = installs.find((command) => command.includes(wheel));
      expect(together).toBeDefined();
      expect(together?.indexOf(core)).toBeLessThan(together?.indexOf(wheel) ?? -1);
    }
    // The command that builds the adapter wheel first is the one of the release workflow (test/github-actions.test.ts holds the two
    // to one text), and the wheel it writes is the one the install names.
    const adapterCommand = installs.find((command) => command.includes(adapter)) ?? '';
    expect(adapterCommand.indexOf('uv build')).toBeGreaterThanOrEqual(0);
    expect(adapterCommand.indexOf('uv build')).toBeLessThan(adapterCommand.indexOf(adapter));
    // The build goes to a directory that mktemp makes for it, empty, so the pattern that installs the adapter wheel finds the one
    // wheel of this build and not the wheels that earlier builds left in a directory that lasts (a second wheel makes the install
    // refuse). github-actions.test.ts runs the block against a stand-in uv and a directory that already holds an old wheel.
    expect(adapterCommand.startsWith('adapter_dist="$(mktemp -d)"\nuv build')).toBe(true);
    expect(adapterCommand).toContain('--out-dir "${adapter_dist}"');
    expect(adapterCommand).not.toContain('cfq-sqlalchemy/dist');
    // The warning that explains why is the one of the Release section, which is the one place that names PyPI.
    expect(pypiNamesIn(checkout)).toEqual([]);
  });

  test('the section says the tag in the URL is the version pin, only an immutable Release cannot change and how to confirm that, and the files are checked against SHA256SUMS', () => {
    // The tag is the pin and only a Release that GitHub reports as immutable cannot change. The sentence of the first version said
    // that every published Release is locked, which holds only for the Releases that were published after the setting was on.
    // GitHub's documentation names the label that the Release page shows for an immutable Release.
    expect(missingPhrases(section, INSTALL_CLAIMS['immutable-tag'])).toEqual([]);
    expect(section).not.toContain("a published Release's assets cannot change");
    expect(section).toContain(
      `gh api repos/${repositorySlug()}/releases/tags/v${releasedVersion()} --jq .immutable`,
    );
    // The version in the commands is the newest release's, and the page says that it stands for the version the reader downloaded.
    expect(section).toContain(`\`${releasedVersion()}\` stands for the version you downloaded`);
    expect(section).toContain('`SHA256SUMS`');
    expect(section).toContain('sha256sum -c --ignore-missing SHA256SUMS');
    expect(python).toContain('sha256sum -c --ignore-missing SHA256SUMS');
  });

  test('the page reads the immutable flag with gh and, without the GitHub CLI, with node on the public API, whatever way the API lays the answer out, and only a printed true confirms it', () => {
    const released = releasedVersion();
    const endpoint = `repos/${repositorySlug()}/releases/tags/v${released}`;
    const releaseSection = sectionOf(install, 'Install from a GitHub Release');
    const gh = `gh api ${endpoint} --jq .immutable`;
    const node = `node -e 'fetch(process.argv[1]).then((response) => { if (!response.ok) throw new Error("GitHub answered " + response.status); return response.json(); }).then((release) => console.log(release.immutable))' https://api.github.com/${endpoint}`;
    // The two commands read one endpoint, and they are the only commands of the page that read the flag.
    expect(
      fencesOf(releaseSection).filter((fence) => /gh api|api\.github\.com/.test(fence)),
    ).toEqual([`${gh}\n`, `${node}\n`]);
    // What each answer means: only a printed true confirms, and an error or no output confirms nothing. The first version said that
    // any answer but true means that the Release can be changed, and an error says nothing of the Release.
    expect(missingPhrases(section, INSTALL_CLAIMS['immutable-flag'])).toEqual([]);
    expect(section).not.toContain('Any other answer means the Release can still be changed');
    expect(
      missingPhrases(changelogEntry('distribution'), [
        '(`gh api ... --jq .immutable`',
        ...INSTALL_CLAIMS['changelog-immutable'],
      ]),
    ).toEqual([]);

    // The command is run as the page writes it, with Node loading a stand-in for fetch that answers with the text of a release. The
    // answer is read as JSON, so the layout of the text does not matter: GitHub pretty-prints with two spaces to a level today, and
    // a compact answer, four spaces, tabs and a leading newline are the same release. The key of the release is the one at the first
    // level: a key of that name inside an asset is deeper, and is no answer.
    const object = (top: Record<string, boolean>, asset: Record<string, boolean>): unknown => ({
      url: `https://api.github.com/${endpoint}`,
      author: { login: 'octocat', type: 'User' },
      tag_name: `v${released}`,
      draft: false,
      ...top,
      prerelease: false,
      assets: [{ name: 'SHA256SUMS', uploader: { login: 'octocat' }, ...asset }],
    });
    const run = (response: string | undefined, status?: number): BlockRun =>
      runFetchCommand(node, response, status);
    const layouts: [string, (value: unknown) => string][] = [
      ['compact', (value) => JSON.stringify(value)],
      ['two spaces', (value) => JSON.stringify(value, null, 2)],
      ['four spaces', (value) => JSON.stringify(value, null, 4)],
      ['tabs', (value) => JSON.stringify(value, null, '\t')],
      ['a leading newline', (value) => `\n${JSON.stringify(value, null, 2)}\n`],
    ];
    for (const [layout, write] of layouts) {
      const locked = run(write(object({ immutable: true }, {})));
      expect([layout, locked.status, locked.stdout]).toEqual([layout, 0, 'true\n']);
      expect(locked.written).toBe(`https://api.github.com/${endpoint}`);
      const open = run(write(object({ immutable: false }, { immutable: true })));
      expect([layout, open.status, open.stdout]).toEqual([layout, 0, 'false\n']);
    }
    // No key at the first level, whatever an asset says: `undefined` is printed, which confirms nothing. The answer of a refused call
    // has no key either, but it is not a success, so the command does not read it: it stops with an error that names the status
    // and prints nothing (a rate limit, a Release that does not exist, a server error). The same body with the status of a success
    // is what the command printed `undefined` for before it read the status.
    for (const response of [
      JSON.stringify(object({}, { immutable: true })),
      JSON.stringify({ tag_name: `v${released}`, assets: [{ immutable: true }] }),
      '{"message":"API rate limit exceeded"}',
    ]) {
      const nothing = run(response);
      expect([nothing.status, nothing.stdout]).toEqual([0, 'undefined\n']);
    }
    for (const [what, status, body] of [
      ['a rate limit', 403, '{"message":"API rate limit exceeded"}'],
      ['a Release that does not exist', 404, '{"message":"Not Found"}'],
      ['a server error', 500, '{"message":"Server Error"}'],
    ] as const) {
      const stopped = run(body, status);
      expect([what, stopped.status === 0, stopped.stdout]).toEqual([what, false, '']);
      expect([what, stopped.stderr]).toEqual([
        what,
        expect.stringContaining(`GitHub answered ${status}`),
      ]);
    }
    // An answer that is no JSON, and a call that fails, print nothing and end with a status that is not 0.
    for (const response of ['<html>Bad gateway</html>', '', undefined]) {
      const refused = run(response);
      expect([response, refused.status === 0, refused.stdout]).toEqual([response, false, '']);
    }
  });

  test('every version in a command of the Release section is the newest release, so an update of the page that stopped half way fails here', () => {
    const released = releasedVersion();
    const fences = fencesOf(sectionOf(install, 'Install from a GitHub Release'));
    // The two commands that read the immutable flag, the TypeScript command, the two Python blocks (the one that writes the
    // requirements file and the one that installs it), the Maven command, the nuget.config and the project references of .NET, and
    // the Go commands are nine fenced blocks, and none of them may be left out of the read: a block that is dropped or added changes
    // the count, and a count that is only a minimum would not.
    expect(fences).toHaveLength(9);
    const versions = new Set(fences.flatMap((fence) => fence.match(/\d+\.\d+\.\d+/g) ?? []));
    expect([...versions]).toEqual([released]);
  });

  test('the output table and the commands of the checkout route name the version of the packages, so the commit that raises it fails here until the page follows (planted control)', () => {
    // The checkout half describes the artifacts that the tree builds, so it follows the version of the packages and not the newest
    // release: the commit that raises the version changes it, while the Release half waits for the Release.
    const version = manifestOf('core').version;
    expect(manifestOf('cdk').version).toBe(version);
    const halves = ['Build the packages', 'Use the packages from a checkout'];
    for (const heading of halves) {
      const text = sectionOf(install, heading);
      expect(text).not.toBe('');
      // The section names the version at least once, and every version it names is the version of the packages in the form its
      // tool spells it: a tarball and a Java directory the tag's way, a wheel the PEP 440 way.
      expect([heading, versionsIn(text).length > 0]).toEqual([heading, true]);
      expect([heading, staleVersionsIn(text, version)]).toEqual([heading, []]);
      // Every version that the section holds stands in one of those forms, so that the stale check
      // above sees it when the version is raised, and sees one that an earlier commit left: a jar,
      // a sentence or a tag that names a version is a place that would stay behind unnamed. The
      // section holds no other number of the shape of a version (a tool, a range of a dependency).
      expect([heading, unreadVersionsIn(text)]).toEqual([heading, []]);
    }
    // Every language of the table, and each command that carries a version, is read: a tarball, a wheel, a Java directory, a NuGet
    // package, the Maven dependencies and the NuGet references.
    const built = sectionOf(install, 'Build the packages');
    for (const name of [
      `js/core@${version}.jsii.tgz`,
      `python/cfq_core-${pythonVersion(version)}-py3-none-any.whl`,
      `java/software/amazon/constructsforquicksight/cfq-core/${version}/`,
      `dotnet/Cfq.Core.${version}.nupkg`,
    ]) {
      expect([name, built.includes(name)]).toEqual([name, true]);
    }
    const checkout = sectionOf(install, 'Use the packages from a checkout');
    expect(checkout).toContain(`packages/core/dist/js/core@${version}.jsii.tgz`);
    expect(checkout).toContain(`packages/cdk/dist/js/cdk@${version}.jsii.tgz`);
    expect(checkout.split(`<version>${version}</version>`)).toHaveLength(3);
    expect(checkout).toContain(`<PackageReference Include="Cfq.Core" Version="${version}" />`);
    expect(checkout).toContain(`<PackageReference Include="Cfq.Cdk" Version="${version}" />`);
    // The reader finds the version in every spelling of the page, and a range of a dependency is no version of a package (planted
    // control: a page left at 0.9.0 is reported, and a page at the version is not).
    const left = [built, checkout].join('\n').split(version).join('0.9.0');
    expect(staleVersionsIn(left, version)).toContain('0.9.0');
    expect(staleVersionsIn(left, version).every((each) => each === '0.9.0')).toBe(true);
    expect(staleVersionsIn([built, checkout].join('\n'), version)).toEqual([]);
    // Each of the seven forms of an artifact name that the pages use holds a stale version, and each is found, in the order that the
    // forms stand in.
    expect(
      versionsIn(
        'core@0.9.0.jsii.tgz cfq_core-0.9.0-py3-none-any.whl cfq_core-0.9.0.tar.gz Cfq.Core.0.9.0.nupkg cfq-core/0.9.0/ ' +
          '<artifactId>cfq-core</artifactId>\n    <version>0.9.0</version> <PackageReference Include="Cfq.Cdk" Version="0.9.0" />',
      ),
    ).toEqual(Array.from({ length: 7 }, () => '0.9.0'));
    // The versions come in the order that they stand in the text, whichever form each is in, so that a failure names the first one first.
    expect(versionsIn('cfq-core/0.8.0/ core@0.9.0.jsii.tgz Cfq.Core.0.7.0.nupkg')).toEqual([
      '0.8.0',
      '0.9.0',
      '0.7.0',
    ]);
    // A number that is no version of a package of the project is not read, so that a line about it is no stale version: a range, a
    // lower bound and a pin of a dependency, the version of a tool, a number that is part of another, the reference to another
    // NuGet package, the dependency on another Maven artifact and a file name that merely begins like a wheel.
    expect(
      versionsIn(
        'needs `^10.0.0`, >=8.0.11 and ==1.2.3, Node 22.13.0, 2.10.0.1, ' +
          '<PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.11.1" /> ' +
          '<artifactId>junit</artifactId><version>5.10.0</version> cfq_core-notes-0.9.0.txt',
      ),
    ).toEqual([]);
    expect(versionsIn('core@1.1.0-rc.1.jsii.tgz cfq_core-1.1.0rc1-py3-none-any.whl')).toEqual([
      '1.1.0-rc.1',
      '1.1.0rc1',
    ]);
    expect(
      staleVersionsIn('core@1.1.0-rc.1.jsii.tgz cfq_core-1.1.0rc1-py3-none-any.whl', '1.1.0-rc.1'),
    ).toEqual([]);
    expect(staleVersionsIn('core@1.0.0.jsii.tgz', '1.1.0-rc.1')).toEqual(['1.0.0']);
    // The places that hold the version in a form that is not read are found, one entry for each, with the line that holds it: the
    // jar of a Maven command, a sentence and a tag. The forms that are read are not, and neither is a number that is part of a
    // longer one (planted control).
    expect(
      unreadVersionsIn(
        [
          'mvn install:install-file -Dfile=cfq-core-1.0.0.jar',
          'Version 1.0.0 is current.',
          'Tag v1.0.0.',
          'core@1.0.0.jsii.tgz cfq_core-1.0.0-py3-none-any.whl',
        ].join('\n'),
      ),
    ).toEqual([
      'mvn install:install-file -Dfile=cfq-core-1.0.0.jar',
      'Version 1.0.0 is current.',
      'Tag v1.0.0.',
    ]);
    expect(unreadVersionsIn('2.1.0.0 1.0.0.1')).toEqual([]);
    expect(
      unreadVersionsIn(
        'cfq_core-1.1.0rc1-py3-none-any.whl core@1.1.0-rc.1.jsii.tgz\nrelease 1.1.0rc1 and 1.1.0-rc.1',
      ),
    ).toEqual(['release 1.1.0rc1 and 1.1.0-rc.1', 'release 1.1.0rc1 and 1.1.0-rc.1']);
  });

  test('the reader of the stale versions takes the spelling of each form of an artifact name from its tool, and finds the other spelling (planted control)', () => {
    const tag = PRE_RELEASE;
    const python = pythonVersion(PRE_RELEASE);
    // Each form of an artifact name that the pages use, with the place of the version in it, and
    // the spelling that its tool gives a pre-release: the wheel and the sdist of a Python package
    // the PEP 440 one, every other form the tag's.
    const forms: [string, string, string][] = [
      ['the tarball of the TypeScript package', 'core@{v}.jsii.tgz', tag],
      ['the wheel of a Python package', 'cfq_core-{v}-py3-none-any.whl', python],
      ['the sdist of a Python package', 'cfq_cdk-{v}.tar.gz', python],
      ['the NuGet package', 'Cfq.Core.{v}.nupkg', tag],
      ['the directory of the Java artifact', 'cfq-core/{v}/', tag],
      ['the Maven dependency', '<artifactId>cfq-core</artifactId>\n<version>{v}</version>', tag],
      ['the NuGet reference', '<PackageReference Include="Cfq.Cdk" Version="{v}" />', tag],
    ];
    for (const [what, name, own] of forms) {
      const other = own === tag ? python : tag;
      expect([what, staleVersionsIn(name.replace('{v}', own), tag)]).toEqual([what, []]);
      expect([what, staleVersionsIn(name.replace('{v}', other), tag)]).toEqual([what, [other]]);
      // The version of another release is stale in its own spelling too.
      expect([what, staleVersionsIn(name.replace('{v}', '0.9.0'), tag)]).toEqual([what, ['0.9.0']]);
    }
    // A plain version is spelled the same in every form, so it is the one version of the page.
    for (const [what, name] of forms) {
      expect([what, staleVersionsIn(name.replace('{v}', '1.0.0'), '1.0.0')]).toEqual([what, []]);
    }
  });

  test('the reader of the numbers that no form reads finds every version there, the old ones too (planted control)', () => {
    // A version that the page named before the commit that raised the version stands in a place
    // that the commit left behind, as the version of the packages does: the jar of a Maven command,
    // a sentence and a tag. RELEASE.md says that the test fails on a commit where one of the
    // sections names another version than the packages.
    const old = [
      'mvn install:install-file -Dfile=cfq-core-0.9.0.jar',
      'Version 0.9.0 was current.',
      'Tag v0.9.0.',
    ];
    const named = 'core@0.9.0.jsii.tgz cfq_core-0.9.0-py3-none-any.whl';
    expect(unreadVersionsIn([...old, named].join('\n'))).toEqual(old);
    // The pre-release of the version, a version of another release, a lower bound and a range are
    // numbers of their own that no form reads, one entry for each. A number that is part of a
    // longer one is none (2.1.0.0 and 1.0.0.1).
    const others = '2.1.0.0 11.0.0 1.0.0.1 1.0.0-rc.1 >=8.0.11 ^10.0.0';
    expect(unreadVersionsIn(others)).toEqual([others, others, others, others]);
    expect(unreadVersionsIn('11.0.0')).toEqual(['11.0.0']);
  });

  test('the sentences that state the newest release name it, so the commit that records a release fails here until each one follows (planted control)', () => {
    const released = releasedVersion();
    // These describe a Release, so they follow the changelog and not the packages: the commit that raises the version leaves them at
    // the previous release, and the commit that records the release moves them.
    const statements: StatementRow[] = [
      [
        'CHANGELOG.md',
        'the Versioning paragraph',
        /Every published package is at version (\d+\.\d+\.\d+) and/,
      ],
      [
        'CHANGELOG.md',
        'the intro of Unreleased',
        /Changes since (\d+\.\d+\.\d+) are recorded here\./,
        'Unreleased',
      ],
      ['README.md', 'the status line', /Status: version (\d+\.\d+\.\d+), stability/],
    ];
    for (const row of statements) {
      const [file, what] = row;
      expect([file, what, statedBy(row, read(file))]).toEqual([file, what, [released]]);
    }
    // The intro of Unreleased is read in the section of that name. The release commit renames the heading `## Unreleased` to the
    // release and starts a new Unreleased section above it, and the intro that stood under the old heading stays under the renamed
    // one, so a read of the whole file finds two intros after the release, and the section finds the one that follows it (planted
    // control).
    const afterRelease =
      '## Unreleased\n\nChanges since 1.1.0 are recorded here.\n\n## 1.1.0: later\n\nChanges since 1.0.0 are recorded here.\n';
    expect(statedIn(statements[1][2], afterRelease)).toEqual(['1.1.0', '1.0.0']);
    expect(statedBy(statements[1], afterRelease)).toEqual(['1.1.0']);
    // The reader finds a sentence that wraps across lines, a stale version in it, and the absence of the sentence (planted control).
    expect(
      statedIn(
        statements[0][2],
        'Every published package is at\nversion 0.9.0 and the two libraries',
      ),
    ).toEqual(['0.9.0']);
    expect(statedIn(statements[2][2], 'Status: version 0.9.0, stability `stable`.')).toEqual([
      '0.9.0',
    ]);
    expect(statedIn(statements[2][2], 'A page with no status line')).toEqual([]);
  });

  test('the sentences that say which version the packages are at name the version of the packages, so the commit that raises it fails here until each one follows and a tagged tree states what it builds (planted control)', () => {
    const version = manifestOf('core').version;
    expect(manifestOf('cdk').version).toBe(version);
    // These describe the packages of the tree and not a Release, and jsii packs the README of packages/core into the npm tarball, the
    // Python wheel (as its long description) and the NuGet package (as its readme file), so the sentence in it is part of the
    // artifacts of the tag: the commit that raises the version moves them, and the Release half of the pages waits for the Release.
    const statements: StatementRow[] = [
      [
        'docs/install.md',
        'Package identifiers',
        new RegExp(`Both are at version (${TAG_VERSION}) with stability`),
      ],
      [
        'packages/core/README.md',
        'the sentence about the package',
        new RegExp(`The package is at version (${TAG_VERSION}) and marked`),
      ],
      [
        'docs/limitations.md',
        'the sentence about the package',
        new RegExp(`The package is at version (${TAG_VERSION}) and marked`),
      ],
    ];
    for (const row of statements) {
      const [file, what] = row;
      expect([file, what, statedBy(row, read(file))]).toEqual([file, what, [version]]);
    }
    // The reader finds a sentence that wraps across lines, a stale version in it, a pre-release version in full, and the absence of
    // the sentence (planted control).
    expect(
      statedIn(statements[0][2], 'Both are at\nversion 0.9.0 with stability `stable`.'),
    ).toEqual(['0.9.0']);
    expect(
      statedIn(statements[1][2], 'The package is at version 0.9.0 and marked `stable`.'),
    ).toEqual(['0.9.0']);
    expect(
      statedIn(statements[2][2], 'The package is at version 1.1.0-rc.1 and marked `stable`.'),
    ).toEqual(['1.1.0-rc.1']);
    expect(statedIn(statements[2][2], 'A page with no sentence about the package')).toEqual([]);
  });

  test('the release the page follows is the highest plain version among the headings of the changelog, wherever it stands, and the heading of a pre-release or of the unreleased changes is none (planted control)', () => {
    const changelog = (...headings: string[]): string =>
      `# Changelog\n\n${headings.map((heading) => `## ${heading}\n\ntext\n`).join('\n')}`;
    expect(releasedVersionOf(changelog('Unreleased', '1.1.0: later', '1.0.0: first'))).toBe(
      '1.1.0',
    );
    // A heading that stands out of order, whatever it records, does not change the release that the page follows: the highest
    // version wins wherever it stands, at the top of the file or below the others. The parts are compared as numbers.
    expect(
      releasedVersionOf(changelog('Unreleased', '1.0.1: patch', '1.1.0: later', '1.0.0: first')),
    ).toBe('1.1.0');
    expect(releasedVersionOf(changelog('1.1.0: later', '1.0.1: patch', '1.0.0: first'))).toBe(
      '1.1.0',
    );
    expect(releasedVersionOf(changelog('1.9.0: nine', '1.10.0: ten', '1.2.0: two'))).toBe('1.10.0');
    expect(releasedVersionOf(changelog('1.99.99: last', '2.0.0: next', '1.0.0: first'))).toBe(
      '2.0.0',
    );
    expect(isHigher([1, 10, 0], [1, 9, 0])).toBe(true);
    expect(isHigher([1, 0, 0], [1, 0, 0])).toBe(false);
    expect(isHigher([1, 0, 9], [1, 1, 0])).toBe(false);
    // A pre-release heading above it, and the other headings of the file, are no release.
    expect(
      releasedVersionOf(
        changelog(
          'Versioning',
          'Unreleased',
          '1.2.0-rc.1: candidate',
          '1.1.0: later',
          '1.0.0: first',
        ),
      ),
    ).toBe('1.1.0');
    // A line inside a fenced block is no heading, so an example of one is not the release that the page follows; a heading with
    // indentation or two spaces after the hashes is skipped, which is why headingProblems names it.
    expect(releasedVersionOf('## 1.0.0: first\n\n```md\n## 9.9.9: example\n```\n')).toBe('1.0.0');
    expect(releasedVersionOf('## 1.0.0: first\n\n ## 1.2.0: indented\n\n##  1.3.0: wide\n')).toBe(
      '1.0.0',
    );
    // No heading of a release at all is an error, not a guess.
    expect(() => releasedVersionOf(changelog('Unreleased', '1.2.0-rc.1: candidate'))).toThrow(
      'the changelog has no heading of a released version',
    );
  });

  test('every heading of the changelog that starts with a version records a release in the form "## X.Y.Z: title", so a mistyped heading is not skipped without a word (planted control)', () => {
    expect(headingProblems(read('CHANGELOG.md'))).toEqual([]);
    // The form that the reader knows, a pre-release in it, and the headings that name no version raise nothing.
    expect(
      headingProblems(
        [
          '## Versioning',
          '## Unreleased',
          '## [Unreleased]',
          '## 1.1.0: later',
          '## 1.1.0: later with a closing run ##',
          '## 1.2.0-rc.1: candidate',
          '### 1.1 notes',
          '    ## 1.1.0: later, indented four spaces: a code block and no heading',
          '```md',
          '## 1.1: a heading that stands in a fenced block',
          '```',
        ].join('\n'),
      ),
    ).toEqual([]);
    expect(headingProblems('## 1.0.0: first\r\n\r\n## 1.1.0: later\r\n')).toEqual([]);
    // Each mistyped form is named with its text, and the right heading beside it is not.
    for (const heading of [
      '1.1: later',
      '1.1.0 later',
      '1.1.0 - later',
      '1.1.0:later',
      '1.1.0:',
      'v1.1.0: later',
      '1.1.0-pre.1: later',
      '2026 plans',
    ]) {
      expect(headingProblems(`## 1.0.0: first\n\n## ${heading}\n`)).toEqual([
        `the heading "## ${heading}" is not of the form "## X.Y.Z: <title>"`,
      ]);
    }
    // A heading that a markdown reader finds is read whatever its spelling, and the reader of the release skips it: indentation of
    // one to three spaces, two spaces or a tab after the hashes, a capital V, and the form with brackets and a date. The line is
    // named as it is written.
    for (const line of [
      ' ## 1.1.0: later',
      '   ## 1.1.0: later',
      '##  1.1.0: later',
      '##\t1.1.0: later',
      '## V1.1.0: later',
      '## [1.1.0] - 2026-01-01',
      '## [1.1.0]',
      '## [v1.1.0]: later',
    ]) {
      expect([line, headingProblems(`## 1.0.0: first\n\n${line}\n`)]).toEqual([
        line,
        [`the heading "${line}" is not of the form "## X.Y.Z: <title>"`],
      ]);
    }
  });

  test('the release that the changelog records is not above the version of the packages, and is below it while the packages are at a pre-release of it (planted control)', () => {
    expect(ceilingProblems(releasedVersion(), manifestOf('core').version)).toEqual([]);
    // At the version, below it, and below the base of a pre-release raise nothing; the parts are compared as numbers.
    for (const [released, version] of [
      ['1.0.0', '1.0.0'],
      ['1.0.0', '1.1.0'],
      ['1.9.0', '1.10.0'],
      ['1.0.0', '1.1.0-rc.1'],
      ['1.1.0', '1.2.0-beta.3'],
    ]) {
      expect([released, version, ceilingProblems(released, version)]).toEqual([
        released,
        version,
        [],
      ]);
    }
    // A release above the version of the packages is named: a mistyped 11.0.0, and 1.10.0 over 1.9.0, which a string compare misses.
    for (const [released, version] of [
      ['1.1.0', '1.0.0'],
      ['11.0.0', '1.0.0'],
      ['1.10.0', '1.9.0'],
      ['1.0.1', '1.0.0-rc.1'],
    ]) {
      expect(ceilingProblems(released, version)).toEqual([
        `the changelog records the release ${released}, which is above the version of the packages, ${version}`,
      ]);
    }
    // While the packages are at a pre-release of X.Y.Z, X.Y.Z is not released yet.
    expect(ceilingProblems('1.1.0', '1.1.0-rc.1')).toEqual([
      'the changelog records the release 1.1.0, but the packages are at 1.1.0-rc.1, a pre-release of that version, which is not released yet',
    ]);
  });

  test('the Python install says the digest in a fragment is no pin of its own and has the reader keep the requirements file it wrote', () => {
    expect(missingPhrases(python, INSTALL_CLAIMS['python-digest'])).toEqual([]);
    // The file is the one the first block writes: the old example of a requirements file, with a placeholder for the digest, is gone.
    expect(python).not.toContain('<digest>');
    expect(python).not.toContain('```text');
    expect(python).not.toContain('record the lines in a requirements file of your own');
    // The changelog says what the page does for Python, and what stops it, in its entry on the distribution.
    const entry = changelogEntry('distribution');
    expect(missingPhrases(entry, INSTALL_CLAIMS['changelog-requirements'])).toEqual([]);
    expect(flat(read('CHANGELOG.md'))).not.toContain(
      'Every Python command names the core wheel as well',
    );
  });

  test('the Python install makes its environment new with --clear, in the block and for the local wheels, because pip keeps a package of the same version that an environment holds (planted control)', () => {
    expect(missingPhrases(python, INSTALL_CLAIMS['python-environment'])).toEqual([]);
    // The commands that make an environment are the one of the install block and the one that the sentence on the local wheels names,
    // and both clear it. An environment that exists keeps a cfq package of the same version that an earlier install put there: for the
    // requirements file pip downloads the wheel, checks its digest and installs nothing, and a local wheel is skipped.
    const commands = venvCommandsIn(
      subsectionOf(sectionOf(install, 'Install from a GitHub Release'), 'Python'),
    );
    expect(commands).toEqual(['python3 -m venv --clear .venv', 'python3 -m venv --clear .venv']);
    expect(venvProblems(commands)).toEqual([]);
    // The control: a command with no --clear is a problem, whatever else it holds, and the option is read as a whole word that may
    // stand anywhere among the options and the directory.
    const refused = [expect.stringContaining('does not clear an environment that exists')];
    expect(venvProblems(['python3 -m venv .venv'])).toEqual(refused);
    expect(venvProblems(['python3 -m venv --without-pip .venv'])).toEqual(refused);
    expect(venvProblems(['python3 -m venv --clearly .venv'])).toEqual(refused);
    expect(
      venvProblems([
        'python3 -m venv .venv --clear',
        'python3 -m venv --clear --upgrade-deps .venv',
      ]),
    ).toEqual([]);
    // The commands are found in a fence and in a code span, wrapped or not, and not in a sentence that is no command.
    expect(venvCommandsIn('```bash\npython3 -m venv .venv\n```\n')).toEqual([
      'python3 -m venv .venv',
    ]);
    expect(venvCommandsIn('Make it with `python3 -m venv\n--clear .venv` first.')).toEqual([
      'python3 -m venv --clear .venv',
    ]);
    expect(venvCommandsIn('A python3 virtual environment, made with venv.')).toEqual([]);
  });

  test('the Python install says that the wheels and the sdists of a pre-release carry the PEP 440 spelling of the version and the files of the other languages the tag, and that the adapter wheel carries the version of the Release, not a version of its own', () => {
    // The examples of the page are the spellings that the release makes, not ones written by hand. The sdists of the three Python
    // packages are spelled like their wheels (RELEASE.md says so of all three), so a page that said "the wheel names" alone would
    // leave a reader to look for the sdist of a pre-release under the spelling of the tag.
    expect(wheelFile('cfq-core', '1.1.0-rc.1')).toBe('cfq_core-1.1.0rc1-py3-none-any.whl');
    expect(sdistFile('cfq-core', '1.1.0-rc.1')).toBe('cfq_core-1.1.0rc1.tar.gz');
    const pre = PRE_RELEASE;
    const [core] = pythonDistributions();
    expect(
      missingPhrases(python, [
        ...INSTALL_CLAIMS['python-spelling'],
        `For a pre-release tag such as \`v${pre}\` that is \`${pythonVersion(pre)}\``,
        `as in \`${wheelFile(core, pre)}\` and \`${sdistFile(core, pre)}\``,
      ]),
    ).toEqual([]);
    expect(python).not.toContain('while the other assets carry the spelling of the tag');
    // The adapter is released at the version of the tag: the workflow stops unless its pyproject.toml says so.
    expect(python).not.toContain("adapter's own version");
    expect(
      missingPhrases(changelogEntry('distribution'), [
        ...INSTALL_CLAIMS['changelog-spelling'],
        `(\`${pythonVersion(pre)}\` for \`v${pre}\`)`,
      ]),
    ).toEqual([]);
  });

  test('release asset names carry no "@", which GitHub renames on upload', () => {
    const urls = section.match(/<release>\/\S+/g) ?? [];
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) expect(url).not.toContain('@');
    expect(section).toContain(`<release>/cfq-core-${releasedVersion()}.tgz`);
    expect(section).toContain(`<release>/cfq-cdk-${releasedVersion()}.tgz`);
    const distribution = flat(sectionOf(read('RELEASE.md'), 'Distribution: GitHub Releases'));
    expect(distribution).toContain('cfq-core-<version>.tgz');
    expect(distribution).toContain('cfq-cdk-<version>.tgz');
    expect(distribution).toContain('names they are attached with');
  });

  test('the opening paragraph names the GitHub Release and the tag as the pin, and says no registry is published to', () => {
    const opening = flat(install.slice(0, install.indexOf('## Requirements')));
    expect(opening).toContain('GitHub Release');
    expect(opening).toContain('publishes to no package registry');
    expect(opening).toContain('pinned by the release tag');
    expect(pypiNamesIn(opening)).toEqual([]);
    expect(opening).not.toContain('until publishing is decided');
    expect(opening).not.toContain(
      'Nothing from this repository is published to a package registry',
    );
  });
});

describe('docs/install.md says what the packages require', () => {
  const install = read('docs/install.md');
  const manifests = packageManifests();
  const core = manifestOf('core');
  const cdk = manifestOf('cdk');
  const cli = manifestOf('cli');
  /** The two dependencies that the Requirements table gives a range for. */
  const dependencies = ['constructs', 'aws-cdk-lib'];
  /**
   * Each of them with the packages whose peer dependencies its row names: every package under
   * packages/ that declares it.
   */
  const peers: readonly PeerRow[] = peerRowsOf(dependencies, manifests);
  /** The page with the range that its table gives a dependency changed to `range`, a change that the page must show. */
  const withRange = (dependency: string, range: string): string => {
    const planted = install.replace(
      `\`${requirementRanges(install, dependency)[0]}\``,
      `\`${range}\``,
    );
    expect(planted).not.toBe(install);
    return planted;
  };

  test('the Requirements table gives the range of constructs and of aws-cdk-lib that the packages declare as their peer dependency (planted control)', () => {
    // The real page against the real manifests: a commit that raises a floor in the packages moves the table with it.
    expect(requirementProblems(install, peers)).toEqual([]);
    // Planted: the page keeps a floor that the packages have raised, in either row; the problems name each package that declares another.
    expect(requirementProblems(withRange('aws-cdk-lib', '^2.156.0'), peers)).toEqual([
      expect.stringContaining(`aws-cdk-lib is ^2.156.0 on the page and `),
    ]);
    expect(requirementProblems(withRange('constructs', '^10.0.0'), peers)).toEqual([
      expect.stringContaining(`in ${cdk.name}`),
      expect.stringContaining(`in ${cli.name}`),
      expect.stringContaining(`in ${core.name}`),
    ]);
    // Planted: @cfq/cli, which a list of rows written by hand for core and cdk leaves out, declares
    // another range than the page gives, and the problem names it.
    const moved = {
      ...cli,
      peerDependencies: { ...cli.peerDependencies, constructs: '^10.0.0' },
    };
    const withMoved = manifests.map((manifest) => (manifest.name === cli.name ? moved : manifest));
    expect(requirementProblems(install, peerRowsOf(dependencies, withMoved))).toEqual([
      expect.stringContaining(`^10.0.0 in ${cli.name}`),
    ]);
    // Planted: a table with no row for a dependency.
    expect(requirementProblems(install.replace('| `aws-cdk-lib`', '| `aws-cdk`'), peers)).toEqual([
      'the Requirements table has 0 rows for aws-cdk-lib, and needs 1',
    ]);
  });

  /**
   * A Requirements section with one row for each dependency and version cell of `rows`, for the
   * planted controls.
   */
  const rowsOf = (rows: readonly [dependency: string, cell: string][]): string => {
    const lines = rows.map(([dependency, cell]) => `| \`${dependency}\` | ${cell} |\n`);
    return `## Requirements\n\n| What | Version |\n| --- | --- |\n${lines.join('')}`;
  };

  /** A Requirements section that holds one row, for the planted controls. */
  const rowOf = (dependency: string, cell: string): string => rowsOf([[dependency, cell]]);

  /**
   * The packages as a cell lists them in code spans: the packages of a checkout that declare
   * `constructs`, the two that a Release has it for, and the one that declares `aws-cdk-lib`.
   */
  const constructsInCheckout = `\`${core.name}\`, \`${cdk.name}\` and \`${cli.name}\``;
  const constructsInRelease = `\`${core.name}\` and \`${cdk.name}\``;
  const cdkAlone = `\`${cdk.name}\``;

  /**
   * The version cell of a floor row as the page writes it, for the planted controls: the range of
   * a checkout and the packages that it is for, then the range of a Release, that Release and the
   * packages that it is for.
   */
  const cellOf = (
    checkout: readonly [range: string, packages: string],
    release: readonly [range: string, version: string, packages: string],
  ): string =>
    `\`${checkout[0]}\` in a checkout, a peer dependency of ${checkout[1]}, and ` +
    `\`${release[0]}\` in the Release \`v${release[1]}\`, a peer dependency of ${release[2]}`;

  test('the Requirements table names every package that declares constructs or aws-cdk-lib as a peer dependency in the row of that dependency, and no other (planted control)', () => {
    // The real page against every package.json under packages/. The declarers that the manifests
    // give are the pinned ones, in the order of the manifests, so a list that the reader found
    // empty, or short of a package, is no page that names every package.
    for (const [dependency, names] of Object.entries(PINNED_DECLARERS)) {
      expect([dependency, peerDeclarers(dependency, manifests)]).toEqual([dependency, names]);
    }
    for (const [dependency] of peers) {
      const problems = peerPackageProblems(install, dependency, manifests);
      expect([dependency, problems]).toEqual([dependency, []]);
    }
    // Planted control: a row that leaves @cfq/cli out of the packages of a checkout, a row that
    // names a package that declares nothing, a row that names @cfq/cli for the Release alone,
    // which makes it no package of the checkout, a row whose floors name no packages, a package
    // that starts to declare the dependency, and a table with no row for it.
    const rowFor = (checkoutPackages: string, releasePackages: string): string =>
      rowOf(
        'constructs',
        cellOf(['^10.5.0', checkoutPackages], ['^10.0.0', '1.0.0', releasePackages]),
      );
    const leavesCliOut = rowFor(constructsInRelease, constructsInRelease);
    expect(peerPackageProblems(leavesCliOut, 'constructs', manifests)).toEqual([
      '@cfq/cli declares constructs and its row does not name it',
    ]);
    const stray = `\`${core.name}\`, \`${cdk.name}\`, \`${cli.name}\` and \`@cfq/mcp\``;
    expect(
      peerPackageProblems(rowFor(stray, constructsInRelease), 'constructs', manifests),
    ).toEqual(['the row of constructs names @cfq/mcp, which does not declare it']);
    const cliForTheRelease = rowFor(constructsInRelease, constructsInCheckout);
    expect(peerPackageProblems(cliForTheRelease, 'constructs', manifests)).toEqual([
      '@cfq/cli declares constructs and its row does not name it',
    ]);
    const noPackages = rowOf(
      'constructs',
      '`^10.5.0` in a checkout and `^10.0.0` in the Release `v1.0.0`, a peer dependency of `@cfq/core`',
    );
    expect(peerPackageProblems(noPackages, 'constructs', manifests)).toEqual([
      'the row of constructs gives no floor of a checkout and of a Release',
    ]);
    const extra = { ...cdk, name: '@cfq/extra', peerDependencies: { constructs: '^10.5.0' } };
    expect(peerPackageProblems(install, 'constructs', [...manifests, extra])).toEqual([
      '@cfq/extra declares constructs and its row does not name it',
    ]);
    const noRow = install.replace('| `constructs`', '| `constructs-lib`');
    expect(peerPackageProblems(noRow, 'constructs', manifests)).toEqual([
      'the Requirements table has 0 rows for constructs, and needs 1',
    ]);
  });

  test('the Requirements table gives the floor of each peer dependency for the Release that the install commands name, and it is the one the changelog states for that release (planted control)', () => {
    // The real page against the real changelog.
    expect(floorProblems(install, read('CHANGELOG.md'), dependencies)).toEqual([]);
    // Planted control: the reader finds the five parts of a row, and none in a row that gives one
    // floor and names no Release, nor in a row whose floors name no packages.
    const oneFloor = rowOf('aws-cdk-lib', '`^2.278.0`, a peer dependency of `@cfq/cdk`');
    expect(releaseFloorOf(oneFloor, 'aws-cdk-lib')).toBeUndefined();
    const noPackages = rowOf(
      'aws-cdk-lib',
      '`^2.278.0` in a checkout and `^2.156.0` in the Release `v1.0.0`, a peer dependency of `@cfq/cdk`',
    );
    expect(releaseFloorOf(noPackages, 'aws-cdk-lib')).toBeUndefined();
    const cell = cellOf(['^2.278.0', cdkAlone], ['^2.156.0', '1.0.0', cdkAlone]);
    expect(releaseFloorOf(rowOf('aws-cdk-lib', cell), 'aws-cdk-lib')).toEqual({
      checkout: '^2.278.0',
      checkoutPackages: [cdk.name],
      release: '^2.156.0',
      version: '1.0.0',
      releasePackages: [cdk.name],
    });
  });

  test('the floors of the Requirements table pass against a changelog as the release commit leaves it when the page is changed as "After a release is published" says, and fail when it is left as it was (planted control)', () => {
    // The changelog that the commit of the release 1.1.0 leaves: `## Unreleased` is renamed to the
    // heading of the release, so the section of 1.1.0 holds the two lines that state the floors,
    // and a new Unreleased, which states them again, stands above it.
    const changelog = [
      '## Unreleased',
      '',
      'Changes since 1.1.0 are recorded here.',
      '',
      '### @cfq/cdk',
      '',
      '- Peer dependency on `aws-cdk-lib` `^2.278.0`.',
      '- Peer dependency on `constructs` `^10.5.0`.',
      '',
      '## 1.1.0: later',
      '',
      '### @cfq/cdk',
      '',
      '- BREAKING: the `aws-cdk-lib` peer range moves from `^2.156.0` to `^2.278.0`.',
      '- BREAKING: the `constructs` peer range moves from `^10.0.0` to `^10.5.0`.',
      '- Peer dependency on `aws-cdk-lib` `^2.278.0`.',
      '- Peer dependency on `constructs` `^10.5.0`.',
      '',
      '## 1.0.0: first',
      '',
      '### @cfq/cdk',
      '',
      '- Peer dependency on `aws-cdk-lib` `^2.156.0`.',
      '- Peer dependency on `constructs` `^10.0.0`.',
      '',
    ].join('\n');
    // The row of each dependency with the floor of its Release `version`, the range of a
    // checkout being what the page has today.
    const constructsFloor = (floor: string, version: string): string =>
      cellOf(['^10.5.0', constructsInCheckout], [floor, version, constructsInRelease]);
    const cdkFloor = (floor: string, version: string): string =>
      cellOf(['^2.278.0', cdkAlone], [floor, version, cdkAlone]);
    // The table as the step of the list changes it: the Release that each floor cell names is the
    // new one, and so is the floor of that Release, which the section of 1.1.0 states.
    const changed = rowsOf([
      ['constructs', constructsFloor('^10.5.0', '1.1.0')],
      ['aws-cdk-lib', cdkFloor('^2.278.0', '1.1.0')],
    ]);
    expect(floorProblems(changed, changelog, dependencies)).toEqual([]);
    // The table left as it was before the release names the old Release and its old floor in each
    // row, and the problems name the rows.
    const stood = rowsOf([
      ['constructs', constructsFloor('^10.0.0', '1.0.0')],
      ['aws-cdk-lib', cdkFloor('^2.156.0', '1.0.0')],
    ]);
    expect(floorProblems(stood, changelog, dependencies)).toEqual([
      'the row of constructs names the Release v1.0.0, and the newest is v1.1.0',
      'the row of constructs gives ^10.0.0 for the Release, and the changelog states ^10.5.0',
      'the row of aws-cdk-lib names the Release v1.0.0, and the newest is v1.1.0',
      'the row of aws-cdk-lib gives ^2.156.0 for the Release, and the changelog states ^2.278.0',
    ]);
    // The new Release with the old floors is no change of the floors.
    const halfway = rowsOf([
      ['constructs', constructsFloor('^10.0.0', '1.1.0')],
      ['aws-cdk-lib', cdkFloor('^2.156.0', '1.1.0')],
    ]);
    expect(floorProblems(halfway, changelog, dependencies)).toEqual([
      'the row of constructs gives ^10.0.0 for the Release, and the changelog states ^10.5.0',
      'the row of aws-cdk-lib gives ^2.156.0 for the Release, and the changelog states ^2.278.0',
    ]);
  });

  test('the floor that the changelog states for a release is the one in the line of its own section, and a section that lacks the line stops the reader (planted control)', () => {
    // Each section holds both lines, wherever under its heading they stand: in a package section
    // of their own, and wrapped over two lines.
    const stated = [
      '## Unreleased',
      '',
      '### @cfq/cdk',
      '',
      '- Peer dependency on `aws-cdk-lib` `^2.300.0`.',
      '- Peer dependency on `constructs` `^10.9.0`.',
      '',
      '## 1.1.0: later',
      '',
      '### @cfq/core',
      '',
      '- Peer dependency on',
      '  `constructs` `^10.5.0`.',
      '',
      '### @cfq/cdk',
      '',
      '- Peer dependency on `aws-cdk-lib` `^2.278.0`.',
      '',
      '## 1.0.0: first',
      '',
      '- Peer dependency on `aws-cdk-lib` `^2.156.0`.',
      '- Peer dependency on `constructs` `^10.0.0`.',
      '',
    ].join('\n');
    expect(statedFloorOf(stated, '1.1.0', 'aws-cdk-lib')).toBe('^2.278.0');
    expect(statedFloorOf(stated, '1.1.0', 'constructs')).toBe('^10.5.0');
    expect(statedFloorOf(stated, '1.0.0', 'aws-cdk-lib')).toBe('^2.156.0');
    expect(statedFloorOf(stated, '1.0.0', 'constructs')).toBe('^10.0.0');
    // A section that lacks a line stops the reader, and the message names the release and the
    // dependency and says what to write. The release below it states the floor and so does
    // Unreleased, and neither is read: a release that moves no range still states its floors.
    const lacking = [
      '## Unreleased',
      '',
      '- Peer dependency on `aws-cdk-lib` `^2.400.0`.',
      '- Peer dependency on `constructs` `^10.9.0`.',
      '',
      '## 1.2.0: patch',
      '',
      '- Peer dependency on `constructs` `^10.5.0`.',
      '',
      '## 1.1.0: later',
      '',
      '- Peer dependency on `aws-cdk-lib` `^2.278.0`.',
      '- Peer dependency on `constructs` `^10.5.0`.',
      '',
    ].join('\n');
    expect(statedFloorOf(lacking, '1.2.0', 'constructs')).toBe('^10.5.0');
    expect(() => statedFloorOf(lacking, '1.2.0', 'aws-cdk-lib')).toThrow(
      'the section of 1.2.0 states no floor of aws-cdk-lib; state it there as ' +
        '"Peer dependency on `aws-cdk-lib` `<range>`"',
    );
    // A release with no section at all is refused in the same words, and so is a dependency that
    // no section states.
    expect(() => statedFloorOf(lacking, '1.3.0', 'constructs')).toThrow(
      'the section of 1.3.0 states no floor of constructs',
    );
    expect(() => statedFloorOf(lacking, '1.1.0', 'ts-node')).toThrow(
      'the section of 1.1.0 states no floor of ts-node',
    );
    // A sentence that moves a range is no line of the form, however it is worded: sections that
    // hold only such sentences stop the reader, although the release below has the lines.
    const moves = [
      '## 1.1.0: later',
      '',
      '- BREAKING: the `constructs` peer range moves from `^10.0.0` to `^10.5.0`.',
      '- BREAKING: the peer ranges of `@cfq/cdk` move from `^2.156.0` and `^10.0.0` to `^2.278.0`',
      '  and `^10.5.0`.',
      '',
      '## 1.0.0: first',
      '',
      '- Peer dependency on `aws-cdk-lib` `^2.156.0`.',
      '- Peer dependency on `constructs` `^10.0.0`.',
      '',
    ].join('\n');
    expect(() => statedFloorOf(moves, '1.1.0', 'constructs')).toThrow(
      'the section of 1.1.0 states no floor of constructs',
    );
    expect(() => statedFloorOf(moves, '1.1.0', 'aws-cdk-lib')).toThrow(
      'the section of 1.1.0 states no floor of aws-cdk-lib',
    );
  });

  test('the changelog states, in its section of Unreleased, the floors that the packages declare, so that the section renamed to a release gives each of them (planted control)', () => {
    // `## Unreleased` renamed to a release in memory, as the commit that records a release renames
    // it: the section of that release must then hold the line of each floor, and the range of
    // each package that declares the dependency.
    const changelog = read('CHANGELOG.md');
    const renamed = changelog.replace('## Unreleased\n', '## 99.0.0: next\n');
    expect(renamed).not.toBe(changelog);
    expect(releasedVersionOf(renamed)).toBe('99.0.0');
    expect(declaredFloorProblems(renamed, '99.0.0', peers)).toEqual([]);
    // Planted control: a package whose range has moved and whose line has not, which the problem
    // names, and a section with no line at all, which stops the reader.
    const stated = statedFloorOf(renamed, '99.0.0', 'constructs');
    const moved = {
      ...core,
      peerDependencies: { ...core.peerDependencies, constructs: '>=0.0.1' },
    };
    const withMoved = manifests.map((manifest) => (manifest.name === core.name ? moved : manifest));
    expect(declaredFloorProblems(renamed, '99.0.0', peerRowsOf(dependencies, withMoved))).toEqual([
      `constructs is >=0.0.1 in ${core.name}, and the changelog states ${stated}`,
    ]);
    expect(() =>
      declaredFloorProblems('## 99.0.0: next\n\n- A change.\n', '99.0.0', peers),
    ).toThrow('the section of 99.0.0 states no floor of constructs');
  });

  test('the Requirements table names for the floor of the Release only packages that the install commands of the Release install, and at least one (planted control)', () => {
    // The real page.
    for (const dependency of dependencies) {
      expect([dependency, releasePackageProblems(install, dependency)]).toEqual([dependency, []]);
    }
    // Planted control: a page that holds the tarballs of a Release and one row, with the packages
    // that the row names for the Release as its parameter.
    const tarballs =
      '## Install from a GitHub Release\n\n<release>/cfq-core-1.0.0.tgz\n<release>/cfq-cdk-1.0.0.tgz\n';
    const withRow = (releasePackages: string): string => {
      const cell = cellOf(['^10.5.0', constructsInCheckout], ['^10.0.0', '1.0.0', releasePackages]);
      return `${rowOf('constructs', cell)}\n${tarballs}`;
    };
    expect(releasePackageProblems(withRow(constructsInRelease), 'constructs')).toEqual([]);
    // @cfq/cli, which a checkout builds and the Release has no tarball of, is no package of it.
    expect(releasePackageProblems(withRow(constructsInCheckout), 'constructs')).toEqual([
      `the row of constructs names ${cli.name} for the Release, which has no tarball of it`,
    ]);
    // A row with no package for the Release, and a page that names no tarball, so that each
    // package of the row is one the commands do not install.
    expect(releasePackageProblems(withRow('nothing'), 'constructs')).toEqual([
      'the row of constructs names no package for the floor of the Release',
    ]);
    const bare = withRow(constructsInRelease).replace(
      tarballs,
      '## Install from a GitHub Release\n\nno asset is named here\n',
    );
    expect(releasePackageProblems(bare, 'constructs')).toEqual([
      `the row of constructs names ${core.name} for the Release, which has no tarball of it`,
      `the row of constructs names ${cdk.name} for the Release, which has no tarball of it`,
    ]);
  });

  test('the rows of the Requirements table hold a package only when its manifest declares the dependency, whatever name the manifest keeps (planted control)', () => {
    // A manifest that keeps the name of @cfq/cdk, which declares both dependencies, and declares
    // neither itself: the `{ ...cdk, ... }` of a planted manifest with its peer dependencies
    // replaced.
    const undeclared = { ...cdk, peerDependencies: { [core.name]: '^1.0.0' } };
    const rows = peerRowsOf(dependencies, [...manifests, undeclared]);
    for (const [, packages] of rows) {
      expect(packages).not.toContain(undeclared);
    }
    expect(rows).toEqual(peers);
    // The ranges are then held to the packages that declare them, and the manifest raises no
    // problem.
    expect(requirementProblems(install, rows)).toEqual([]);
  });

  test('the floors check reads every row, and a row that cannot be read is reported by its row without hiding the problems of the others (planted control)', () => {
    // The changelog of the release 1.1.0 states the floor of constructs and none of aws-cdk-lib.
    const changelog = [
      '## Unreleased',
      '',
      '## 1.1.0: later',
      '',
      '- Peer dependency on `constructs` `^10.5.0`.',
      '',
    ].join('\n');
    const noFloor = '`^10.5.0`, a peer dependency of `@cfq/core`';
    const constructsAt = (floor: string): string =>
      cellOf(['^10.5.0', constructsInCheckout], [floor, '1.1.0', constructsInRelease]);
    const cdkCell = cellOf(['^2.278.0', cdkAlone], ['^2.278.0', '1.1.0', cdkAlone]);
    const unstated =
      'the row of aws-cdk-lib cannot be checked against the changelog: the section of 1.1.0 ' +
      'states no floor of aws-cdk-lib; state it there as ' +
      '"Peer dependency on `aws-cdk-lib` `<range>`"';
    // A row with no floor, and a row for a dependency that the changelog does not state: both are
    // reported, each by its row.
    const unread = rowsOf([
      ['constructs', noFloor],
      ['aws-cdk-lib', cdkCell],
    ]);
    expect(floorProblems(unread, changelog, dependencies)).toEqual([
      'the row of constructs gives no floor of a checkout and of a Release',
      unstated,
    ]);
    // A row with no floor is reported as one, for a dependency that the changelog does not state
    // as for any other.
    const bare = rowsOf([
      ['constructs', constructsAt('^10.5.0')],
      ['aws-cdk-lib', noFloor],
    ]);
    expect(floorProblems(bare, changelog, dependencies)).toEqual([
      'the row of aws-cdk-lib gives no floor of a checkout and of a Release',
    ]);
    // The problem found for a row stays when a later row cannot be read.
    const wrong = rowsOf([
      ['constructs', constructsAt('^10.0.0')],
      ['aws-cdk-lib', cdkCell],
    ]);
    expect(floorProblems(wrong, changelog, dependencies)).toEqual([
      'the row of constructs gives ^10.0.0 for the Release, and the changelog states ^10.5.0',
      unstated,
    ]);
    // A changelog that records no release cannot be read for any row, and each row says so.
    const unreleased = [
      '## Unreleased',
      '',
      '- Peer dependency on `constructs` `^10.5.0`.',
      '',
    ].join('\n');
    const noRelease = (dependency: string): string =>
      `the row of ${dependency} cannot be checked against the changelog: ` +
      'the changelog has no heading of a released version ("## <version>: <title>")';
    expect(floorProblems(wrong, unreleased, dependencies)).toEqual([
      noRelease('constructs'),
      noRelease('aws-cdk-lib'),
    ]);
  });

  test('the rows that the ranges are held to name the packages that declare each dependency, so that a package that stops declaring one and a package that starts to are each reported (planted control)', () => {
    // The real rows are the pinned ones.
    expect(requirementProblems(install, peers)).toEqual([]);
    // Planted: @cfq/cli drops its peer dependency on constructs, and the pinned declarers name it.
    const dropped = {
      ...cli,
      peerDependencies: Object.fromEntries(
        Object.entries(cli.peerDependencies ?? {}).filter(([name]) => name !== 'constructs'),
      ),
    };
    const without = manifests.map((manifest) => (manifest.name === cli.name ? dropped : manifest));
    expect(requirementProblems(install, peerRowsOf(dependencies, without))).toEqual([
      `${cli.name} is pinned as a declarer of constructs and does not declare it`,
    ]);
    // Planted: a package that starts to declare one, with the range that the page gives.
    const started = { ...cdk, name: '@cfq/extra', peerDependencies: { constructs: '^10.5.0' } };
    const withStarted = [...manifests, started];
    expect(requirementProblems(install, peerRowsOf(dependencies, withStarted))).toEqual([
      '@cfq/extra declares constructs and is not pinned as a declarer of it',
    ]);
  });
});

describe('the READMEs point at the Release assets and at no registry', () => {
  test('the root README names the GitHub Release and its tag, and no registry upload', () => {
    const readme = flat(read('README.md'));
    expect(readme).toContain('GitHub Release');
    expect(readme).toContain('you pin that tag to install from it');
    expect(pypiNamesIn(readme)).toEqual([]);
    expect(readme).not.toContain('Nothing is published to a package registry');
    expect(readme).not.toContain('Until the packages are published');
  });

  test('the core README says to install from a Release, pinned by its tag', () => {
    const core = flat(read('packages/core/README.md'));
    expect(core).toContain('install from a GitHub Release, pinned by its tag');
    expect(pypiNamesIn(core)).toEqual([]);
  });
});

describe('the Python file names of a release', () => {
  test('a plain version is written the same in a tag and in a file name, and a pre-release in the PEP 440 form', () => {
    expect(pythonVersion('1.0.0')).toBe('1.0.0');
    expect(pythonVersion('10.20.30')).toBe('10.20.30');
    expect(pythonVersion('1.1.0-rc.1')).toBe('1.1.0rc1');
    expect(pythonVersion('1.1.0-beta.12')).toBe('1.1.0b12');
    expect(pythonVersion('2.0.0-alpha.3')).toBe('2.0.0a3');
    expect(wheelFile('cfq-sqlalchemy', '1.1.0-rc.1')).toBe(
      'cfq_sqlalchemy-1.1.0rc1-py3-none-any.whl',
    );
    // The sdist of a distribution is spelled like its wheel, the version included, and has no tags after it.
    expect(sdistFile('cfq-core', '1.0.0')).toBe('cfq_core-1.0.0.tar.gz');
    expect(sdistFile('cfq-sqlalchemy', '1.1.0-rc.1')).toBe('cfq_sqlalchemy-1.1.0rc1.tar.gz');
  });

  test('a suffix this test does not know how to spell is refused, not passed through', () => {
    for (const version of [
      '1.1.0-pre.1',
      '1.1.0-rc',
      '1.1.0-rc.1.2',
      '1.1',
      'v1.1.0',
      '1.1.0+build',
    ]) {
      expect(() => pythonVersion(version)).toThrow('cannot spell as a PEP 440 file name');
      expect(() => sdistFile('cfq-core', version)).toThrow('cannot spell as a PEP 440 file name');
    }
  });
});

describe('the repository and the numbers that the addresses and phrases of the release tests are built from', () => {
  test('the repository that the packages name gives the owner and the name of the addresses that the pages use, in every form of the URL that git accepts, and nothing else (planted control)', () => {
    expect(repositorySlug()).toBe('awslabs/constructs-for-quicksight');
    expect(RELEASES_DOWNLOAD).toBe(
      'https://github.com/awslabs/constructs-for-quicksight/releases/download',
    );
    // A URL with a scheme gives the path, with or without the `.git`: `https`, `git+https`, `ssh` and `git` forms.
    for (const url of [
      'https://github.com/owner/name.git',
      'https://github.com/owner/name',
      'git+https://github.com/owner/name.git',
      'ssh://git@github.com/owner/name.git',
      'git://github.com/owner/name.git',
    ]) {
      expect([url, repositorySlugOf(url)]).toEqual([url, 'owner/name']);
    }
    // An scp-style address is no URL (`new URL` throws "Invalid URL" on it), `github:owner/name` has no host, another host is no
    // github.com address, and a path that is not `owner/name` builds no address: each is an error that names the field.
    for (const [url, message] of [
      ['git@github.com:owner/name.git', 'is no URL'],
      ['github:owner/name', 'is not the URL of a repository on github.com'],
      ['https://example.test/owner/name.git', 'is not the URL of a repository on github.com'],
      ['https://github.com/owner', 'is not the URL of a repository on github.com'],
      ['https://github.com/owner/name/extra', 'is not the URL of a repository on github.com'],
    ]) {
      expect(() => repositorySlugOf(url)).toThrow(`The repository url "${url}" ${message}`);
    }
  });

  test('a number that the table of words lacks stops at the table and names it, and is never read as a phrase that RELEASE.md lacks (planted control)', () => {
    expect(wordFor(5)).toBe('five');
    expect(wordFor(20)).toBe('twenty');
    expect(() => wordFor(7)).toThrow('NUMBER_WORDS has no word for 7');
  });
});
