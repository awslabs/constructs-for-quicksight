// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// A reader for the commands of a shell script, for the tests that hold a step of a workflow to the programs that it may start. It
// finds the word that starts each command the way a shell does, and not the words of a message or of an argument that look like a
// program. It reads the bash of the workflow steps: quotes, comments, `;`, `&`, `|`, parentheses and braces, `$(...)`, backticks,
// `<(...)`, assignments and redirects, the keywords of `if`, `while` and `for`, function definitions, `[[ ... ]]` tests, the
// wrappers that start another program (`xargs`, `env`, `sudo`, `timeout`, `find -exec`) and the commands that run text as a script
// (`sh -c`, `bash -c`, `dash -c`, `eval`). A wrapper is read by its own grammar: the options that take a value, the words that stand
// before the program and the options whose value is a command line are known for each, so that the program it starts is the word
// after them and a command line is read as a script of its own (`env -S` is the exception: env splits its value into words that
// stand among its own arguments, and the reader does the same). A line that a shell parses again after the expansions of the
// script (the text of `sh -c`, the command of `flock -c` and `su -c`, a command line of `parallel` that stands in one word, the
// words of `eval`) that holds an expansion has a head that is known only when the script runs, and the reader says so: an
// expansion can spell a command that no word shows (`sh -c "a $B"` runs `a; curl x` when `$B` holds `; curl x`). `env -S` and
// `xargs` do not parse their line again: in the line that they hand on, a head whose own word holds an expansion is known only
// when the script runs, and a head that is spelled out is read as it stands, whatever the words after it hold. A construct
// that the reader does not read, a program that starts another by a grammar that it does not know (`source`, `.`, `trap` and the
// programs of UNFOLLOWED_WRAPPERS), a shell that reads its script from standard input, and a script that ends inside a quote or a
// parenthesis, are reported as unreadable, so that a caller that finds no program in them does not take that for a clean script.
// A shell that runs a file (`sh file`) is a command like any other: its file is no program, and what the file starts is not in this
// script. A shell takes its options from words that start with a dash or with `+` (`bash +c 'a'` runs `a`). No option name starts
// with either, so such a word is no value of `-o` or `-O`: it ends the wait for the value and is read as an option word. The file
// name that the `-R` of ksh takes can start with a dash, so `ksh -R -c 'a'` reads more than ksh runs. sh, bash and dash take
// the value of `-o` and `-O` from the next word, whatever follows the letter in its own word, and read the letters after it as
// options (`bash -oc pipefail 'a'`). zsh and ksh read the value as getopt does: it is the rest of the word when letters follow the
// letter, else the next word, so `zsh -opipefail -c 'a'` runs `a`. In zsh only `-o` takes a value, and in ksh `-o` and `-R` do; `-O`
// is a plain letter in both. The long option `--emulate` of zsh takes the next word (`zsh --emulate sh -c 'a'` runs `a`). A caller
// that can name the programs a script may start compares the heads with that list, which fails on every head that the reader gets
// wrong; a list of programs that may not start passes on all of them.

/**
 * How a word came to start a program: it is the first word of a command (`command`), the first word that a wrapper such as `xargs`
 * or `find -exec` starts (`started`, as `node` in `timeout 5 node`), or a later word of a wrapper's command (`argument`), which may
 * be the program that follows an option that the reader does not know the value of (`strace --trace execve node` gives `execve`
 * as the program and `node` as an argument) and may as well be a file name.
 */
export type HeadKind = 'command' | 'started' | 'argument';

/** A word that starts a program, or may. */
export interface CommandHead {
  /** The word as the script spells it, quotes included. */
  readonly raw: string;
  /** The word with its quotes taken off and each expansion in it written as `$`. */
  readonly text: string;
  /** True when the word holds an expansion, so that the program it names is known only when the script runs. */
  readonly dynamic: boolean;
  readonly kind: HeadKind;
}

/** What the reader found in a script. */
export interface ScriptCommands {
  readonly heads: readonly CommandHead[];
  /** What the reader could not follow, one text each. Empty when it read the script to its end. */
  readonly unreadable: readonly string[];
}

/** Words after which a command starts. The dash words after `time` are its options, and `time -p node` starts node and not `-p`. */
const KEYWORDS_BEFORE_COMMAND = new Set([
  'if',
  'then',
  'elif',
  'else',
  'while',
  'until',
  'do',
  '!',
  '{',
  'time',
]);

/** Words that end a compound command and start nothing. */
const KEYWORDS_AFTER_COMMAND = new Set(['fi', 'done', '}']);

/** Constructs that the reader does not follow, which it says so for. */
const UNREAD_KEYWORDS = new Set(['case', 'function', 'coproc']);

/**
 * How a program that starts another program reads its words, so that the reader finds the program it starts and not the value of
 * one of its options: `timeout 5 node` and `sudo -u me node` start node. An option that a wrapper does not list is read as one with
 * no value. The options are read the way getopt reads them: a cluster of letters such as `-nu` ends at the first letter that takes
 * a value, and the rest of the word is that value when there is any, else the next word is. A shell is read its own way (see
 * `shell`): sh, bash and dash take the value of such a letter from the next word and read the letters that follow it in the word
 * as options, zsh and ksh read the value as getopt does, and for all of them a word that starts with a dash or a plus sign is no
 * value.
 */
interface Wrapper {
  /** The letters of the short options that take a value. */
  readonly value?: string;
  /**
   * The letters of the short options whose value is a command line that the wrapper runs. A shell parses it after the expansions
   * of the script, as it does for `flock -c` and `su -c`, unless `splits` is set.
   */
  readonly command?: string;
  /**
   * The letters of the short options of a shell that make the first plain word after its options the command line that it runs. The
   * letter takes no value of its own, as `-c` does not in bash and dash: `bash -ce 'a; b'` is the options c and e, and then the text.
   */
  readonly runs?: string;
  /**
   * The letters of the short options of a shell that make it read its script from standard input, as `-s` does: the words after the
   * options are then the parameters of that script, and none of them is a file. The reader does not read standard input, and says so.
   */
  readonly input?: string;
  /** The letters of the short options that take a value only when it is in the same word, as `xargs -i{}`. */
  readonly attached?: string;
  /** The long options that take a value: after an `=`, or else the next word. A name may be cut short while it is unique. */
  readonly longValue?: readonly string[];
  /** The long options whose value is a command line, read as the letters of `command` are. */
  readonly longCommand?: readonly string[];
  /** The words that stand before the program and are none: the duration of `timeout`, the lock of `flock`, the root of `chroot`. */
  readonly leading?: number;
  /**
   * True when the value of a command option is split into words that stand among the wrapper's own arguments, as `env -S` does: the
   * words are read as if they stood where the option stands, so that the program is the first one after env's own options.
   */
  readonly splits?: true;
  /**
   * True when a word with blanks that stands where the program does is a command line that the wrapper hands to a shell, as
   * `parallel 'node {}'` does, and the shell parses it after the expansions of the script. The other wrappers start a program by
   * its name: the reader takes such a word as a line only to find the program that it may mean (`sudo 'a b'` looks for a program
   * of that whole name).
   */
  readonly shellLine?: true;
  /**
   * Set for a shell, and says how the letters of `value` take their value: `'next-word'` for sh, bash and dash, `'getopt'` for
   * zsh and ksh. The first plain word of a shell is a script file, which starts no program here, the words after the file and
   * after the operand of `-c` are the parameters of that script, and the operand of `-c` is a command line that the shell runs. A
   * word that starts with `+` is an option word as well, as bash reads it (`bash +c 'a'` runs `a`). No option name starts with a
   * dash or a plus sign, so such a word is no value of a letter of `value`: it ends the wait of every such letter before it and
   * is read as an option word, in every shell. The file name that the `-R` of ksh takes can start with a dash, and the reader
   * reads more than ksh runs there. With `'next-word'` the letters of `value` take the next word as their value, whatever follows
   * them in their own word, and the letters after them are options: `bash -oc pipefail 'a'` gives `o` the word `pipefail` and
   * runs `a`, and a word that holds two such letters takes two words. With `'getopt'` the value is the rest of the word when
   * letters follow the letter, and those letters are no options, else it is the next word: `zsh -opipefail -c 'a'` gives `o` the
   * value `pipefail` from its own word, so no word after it is a value, and the command line is `a`. The letters of `value` are
   * the ones that the manual page of the shell lists.
   */
  readonly shell?: 'next-word' | 'getopt';
}

/**
 * sh, bash and dash. `-o` and `-O` take a value, `-c` makes the first plain word after the options the command line that it runs,
 * and `-s` makes the shell read its script from standard input.
 */
const SHELL: Wrapper = {
  value: 'oO',
  runs: 'c',
  input: 's',
  longValue: ['init-file', 'rcfile'],
  shell: 'next-word',
};

/**
 * zsh and ksh, which read the letters that take a value the way getopt does and have letters of their own, as their manual pages
 * list them: `-o` takes a value in both, and `-R` in ksh (its synopsis has `-R file` and `-o option`). `-O` is a plain letter in
 * both: ksh has no such option, and in zsh it is the option CORRECT_ALL, as `-R` is its option LONG_LIST_JOBS. The rest is SHELL's,
 * the long options included: `--init-file` and `--rcfile` are bash's and neither manual lists them. zsh adds one of its own, the
 * long option `--emulate`, whose emulation mode stands in a separate word (zsh(1): "followed (in a separate word) by an emulation
 * mode").
 */
const ZSH: Wrapper = {
  ...SHELL,
  value: 'o',
  longValue: [...(SHELL.longValue ?? []), 'emulate'],
  shell: 'getopt',
};
const KSH: Wrapper = { ...SHELL, value: 'oR', shell: 'getopt' };

/** Programs that start another program with their arguments, read by the grammar of each. */
const WRAPPERS = new Map<string, Wrapper>([
  ['sh', SHELL],
  ['bash', SHELL],
  ['dash', SHELL],
  ['zsh', ZSH],
  ['ksh', KSH],
  [
    'sudo',
    {
      value: 'CDTUghpRrtu',
      longValue: [
        'chdir',
        'chroot',
        'close-from',
        'command-timeout',
        'group',
        'host',
        'other-user',
        'prompt',
        'role',
        'type',
        'user',
      ],
    },
  ],
  ['doas', { value: 'Cu' }],
  ['exec', { value: 'a' }],
  ['command', {}],
  ['builtin', {}],
  [
    'env',
    {
      value: 'aCu',
      command: 'S',
      longValue: ['argv0', 'chdir', 'unset'],
      longCommand: ['split-string'],
      splits: true,
    },
  ],
  ['nohup', {}],
  ['nice', { value: 'n', longValue: ['adjustment'] }],
  ['ionice', { value: 'Pcnpu', longValue: ['class', 'classdata', 'pgid', 'pid', 'uid'] }],
  ['timeout', { value: 'ks', longValue: ['kill-after', 'signal'], leading: 1 }],
  // GNU xargs gives `--max-lines`, `--replace` and `--eof` an optional value, which stands after an `=` and never in the next word,
  // so `xargs --max-lines curl` starts curl. They are none of the listed long options for that reason.
  [
    'xargs',
    {
      value: 'EILPadns',
      attached: 'eil',
      longValue: [
        'arg-file',
        'delimiter',
        'max-args',
        'max-chars',
        'max-procs',
        'process-slot-var',
      ],
    },
  ],
  // The manual of GNU parallel declares `-l[recsize]`, `--max-lines [recsize]`, `-i [replace-str]` and `-e[eof-str]` with an optional
  // value. The reader takes none of them to swallow the next word, so a program that stands there is found, and never missed.
  // parallel runs its command in a shell (`$PARALLEL_SHELL`, else the shell that started it, else `$SHELL`, else `/bin/sh`). The
  // reader takes a command that stands in one word as that shell's line (`parallel 'node {}'`), and reads the words of a command of
  // several words as a program and its arguments, so an expansion in one of those is no head. `-q` protects the command from the
  // shell, and the reader does not read it, so it reports an expansion in the line after `-q` as well.
  [
    'parallel',
    {
      value: 'CEILNPSadjns',
      attached: 'eil',
      shellLine: true,
      longValue: [
        'arg-file',
        'colsep',
        'delimiter',
        'joblog',
        'jobs',
        'max-args',
        'max-chars',
        'max-procs',
        'results',
        'sshlogin',
        'tagstring',
      ],
    },
  ],
  ['setsid', {}],
  ['stdbuf', { value: 'eio', longValue: ['error', 'input', 'output'] }],
  [
    'flock',
    {
      value: 'Ew',
      command: 'c',
      longValue: ['conflict-exit-code', 'timeout'],
      longCommand: ['command'],
      leading: 1,
    },
  ],
  // The program, started by its path or by a wrapper. The bare word `time` at the start of a command is the keyword.
  ['time', { value: 'fo', longValue: ['format', 'output'] }],
  ['strace', { value: 'EIOPSUXabeopsu', longValue: ['attach', 'env', 'output', 'user'] }],
  ['taskset', { leading: 1 }],
  ['chroot', { longValue: ['groups', 'userspec'], leading: 1 }],
  [
    'su',
    {
      value: 'Ggsw',
      command: 'c',
      longValue: ['group', 'shell', 'supp-group', 'whitelist-environment'],
      longCommand: ['command', 'session-command'],
      leading: 1,
    },
  ],
]);

/**
 * Programs that start another program, or run text or a file as a script, by a grammar that the reader does not follow, which it
 * says so for: a command word of such a program may be the one that is started, or the value of one of its options.
 */
export const UNFOLLOWED_WRAPPERS: ReadonlySet<string> = new Set([
  '.',
  'at',
  'busybox',
  'capsh',
  'chrt',
  'eatmydata',
  'fakeroot',
  'faketime',
  'ltrace',
  'nsenter',
  'numactl',
  'pkexec',
  'prlimit',
  'runuser',
  'script',
  'setpriv',
  'source',
  'ssh',
  'systemd-run',
  'trap',
  'unbuffer',
  'unshare',
  'watch',
]);

/** What the reader says of a construct or a program that it does not follow. */
const unfollowed = (what: string): string => `${what}, which this reader does not follow`;

/** The options of `find` that run a command. */
const FIND_RUNS = new Set(['-exec', '-execdir', '-ok', '-okdir']);

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/;
const ASSIGNMENT_BEFORE_VALUE = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=$/;
const REDIRECT = /^(?:\d*|&)[<>]/;
// A redirect whose target is the next word. `>&-` and `2<&-` close a descriptor and are whole; only `<<-` ends in a dash.
const REDIRECT_WITHOUT_TARGET = /^(?:\d*|&)(?:[<>&|]+|<<-)$/;
const HERE_DOCUMENT = /^\d*<<(?!<)/;
const FUNCTION_PARENTHESES = /^\(\s*\)/;

/** A word as the reader takes it off the script. */
interface Word {
  readonly raw: string;
  readonly text: string;
  readonly dynamic: boolean;
}

/** Text that a quote or an expansion adds to a word. */
interface Piece {
  readonly text: string;
  readonly dynamic: boolean;
}

/** An expansion, which a word holds as `$`. */
const EXPANSION: Piece = { text: '$', dynamic: true };

/** The name of the program a word starts: the last part of its path. */
const programOf = (word: Word): string => word.text.split('/').pop() ?? word.text;

/** What the next word is, when the word before it is an option that takes it as its value. */
type Value = 'word' | 'value' | 'command';

/** Where the reader stands in the words of a wrapper and of the program it starts. */
interface Reading {
  readonly wrapper: Wrapper | undefined;
  /** The words that still stand before the program and are none. */
  leading: number;
  /** True until `--` or the program: a word that starts with a dash (or with a plus sign, for a shell) is an option of the wrapper. */
  options: boolean;
  next: Value;
  /**
   * The number of words that still stand as the values of the letters of a shell that take one, which its option words asked for
   * before them. sh, bash and dash take the value of such a letter from the next word, so a word that holds two of them asks for
   * two; zsh and ksh ask only when no letters follow the letter in its word. An option word that stands in the place of a value ends
   * the wait for all of them.
   */
  values: number;
  /** True once the program is found, or a command line that the wrapper runs: the words after it are its arguments. */
  started: boolean;
  /** True once an option of a shell has made its first plain word the command line that it runs, and not a script file. */
  runsLine: boolean;
  /** True once an option of a shell (`-s`) has made it read its script from standard input. */
  standardInput: boolean;
}

/** The start of the words of a wrapper, or of the words after `find -exec`, which has no options before the program. */
const reading = (wrapper: Wrapper | undefined): Reading => ({
  wrapper,
  leading: wrapper?.leading ?? 0,
  options: true,
  next: 'word',
  values: 0,
  started: false,
  runsLine: false,
  standardInput: false,
});

/** True when a word is an option word of the wrapper: it starts with a dash, or with a plus sign for a shell (`+e`). */
function isOptionWord(wrapper: Wrapper | undefined, text: string): boolean {
  return text.startsWith('-') || (wrapper?.shell !== undefined && text.startsWith('+'));
}

/** What a long option of a wrapper takes: a value, a command line, or nothing for a name that the wrapper does not list. */
function longOption(wrapper: Wrapper | undefined, name: string): Value {
  const listed: [string, Value][] = [
    ...(wrapper?.longValue ?? []).map((listedName): [string, Value] => [listedName, 'value']),
    ...(wrapper?.longCommand ?? []).map((listedName): [string, Value] => [listedName, 'command']),
  ];
  const exact = listed.find(([listedName]) => listedName === name);
  if (exact !== undefined) return exact[1];
  // A long option may be cut short, as long as what is left names one option of the wrapper.
  const cut = listed.filter(([listedName]) => name !== '' && listedName.startsWith(name));
  return cut.length === 1 ? cut[0][1] : 'word';
}

/**
 * The words of the value of `env -S`, split the way env splits them: at blanks, with single quotes that keep what stands in them
 * as it is, double quotes and a backslash outside quotes that each take the next character as it is. An expansion of the script
 * stands in the value as a `$`.
 */
function splitWords(text: string): string[] {
  const words: string[] = [];
  let word = '';
  let inWord = false;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text.charAt(index);
    if (ch === "'") {
      const close = text.indexOf("'", index + 1);
      const end = close < 0 ? text.length : close;
      word += text.slice(index + 1, end);
      index = end;
      inWord = true;
    } else if (ch === '"') {
      index += 1;
      while (index < text.length && text.charAt(index) !== '"') {
        if (text.charAt(index) === '\\') index += 1;
        word += text.charAt(index);
        index += 1;
      }
      inWord = true;
    } else if (ch === '\\') {
      index += 1;
      word += text.charAt(index);
      inWord = true;
    } else if (/\s/.test(ch)) {
      if (inWord) words.push(word);
      word = '';
      inWord = false;
    } else {
      word += ch;
      inWord = true;
    }
  }
  if (inWord) words.push(word);
  return words;
}

/**
 * The commands of a shell script. A comment, a quoted string and an argument start nothing; a substitution inside a quote or an
 * argument does, and is read. The reader never executes anything and never reads a file.
 */
export function scriptCommands(script: string): ScriptCommands {
  const heads: CommandHead[] = [];
  const unreadable: string[] = [];
  const length = script.length;
  let at = 0;

  /** Moves past spaces, tabs and a backslash before a newline. */
  function skipBlank(): void {
    for (;;) {
      const ch = script.charAt(at);
      if (ch === ' ' || ch === '\t' || ch === '\r') at += 1;
      else if (ch === '\\' && script.charAt(at + 1) === '\n') at += 2;
      else return;
    }
  }

  /** Reads a single-quoted string that starts at `at`: the text up to the next quote. */
  function singleQuoted(ansi: boolean): string {
    at += 1;
    const start = at;
    while (at < length && script.charAt(at) !== "'")
      at += ansi && script.charAt(at) === '\\' ? 2 : 1;
    if (at >= length) {
      unreadable.push('an open single quote');
      return script.slice(start);
    }
    at += 1;
    return script.slice(start, at - 1);
  }

  /**
   * Reads the backtick substitution that starts at `at`. A shell finds its end first, at the next backtick that no backslash
   * escapes, wherever that falls (a quote does not hide it), and reads the text between as a script of its own, with `\`` `\$`
   * and `\\` taken as the characters they escape. So does this reader.
   */
  function backticked(): void {
    at += 1;
    let body = '';
    while (at < length && script.charAt(at) !== '`') {
      const ch = script.charAt(at);
      const next = script.charAt(at + 1);
      if (ch === '\\' && next !== '' && '`$\\'.includes(next)) {
        body += next;
        at += 2;
      } else {
        body += ch;
        at += 1;
      }
    }
    if (at >= length) unreadable.push('an open backtick');
    else at += 1;
    commandLine(body);
  }

  /**
   * Reads text that is run as a script of its own, a command line that a wrapper runs among them, and takes its commands as found.
   * `dynamic` is true when the text comes from a word with an expansion in it: the expansion stands in the text as a `$`, and a
   * command word that holds a `$` is known only when the script runs. `shellLine` is true when a shell parses the text again after
   * the expansions of the script, as it does the text of `sh -c` and the words of `eval`: an expansion can then spell a command that
   * no word shows (`sh -c "a $B"` runs `a; curl x` when `$B` holds `; curl x`). So when `dynamic` is true and the script of the text
   * has no head that is known only when it runs, the text yields one, as a command line does whose head is known only then. A head
   * that stands among the arguments of a wrapper is no program, and does not count.
   */
  function commandLine(text: string, dynamic = false, shellLine = false): void {
    const before = heads.length;
    const inner = scriptCommands(text);
    heads.push(
      ...inner.heads.map((head) =>
        dynamic && head.text.includes('$') ? { ...head, dynamic: true } : head,
      ),
    );
    unreadable.push(...inner.unreadable);
    if (shellLine && dynamic) {
      const found = heads.slice(before).some((head) => head.kind !== 'argument' && head.dynamic);
      if (!found) heads.push({ raw: '$', text: '$', dynamic: true, kind: 'command' });
    }
  }

  /**
   * True when the `{` at `from` opens a brace expansion: a `}` closes it in the same word and a comma or `..` stands between, as in
   * `{node,-e,1}` and `{1..3}`. A shell makes several words of such a word before it runs anything, so what it starts is known only
   * when the script runs. `{}` and `{a}` stay as they are.
   */
  function opensBraceExpansion(from: number): boolean {
    let depth = 0;
    let listed = false;
    for (let index = from; index < length; index += 1) {
      const ch = script.charAt(index);
      if (ch === '\\') {
        index += 1;
      } else if (ch === "'" || ch === '"' || ch === '`') {
        const close = closingQuote(index);
        if (close < 0) return false;
        index = close;
      } else if (ch === '$' && script.charAt(index + 1) === '(') {
        const close = closingParenthesis(index + 1);
        if (close < 0) return false;
        index = close;
      } else if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0) return listed;
      } else if (depth === 1 && (ch === ',' || (ch === '.' && script.charAt(index + 1) === '.'))) {
        listed = true;
      } else if (' \t\n\r;|&<>()'.includes(ch)) {
        return false;
      }
    }
    return false;
  }

  /** The index of the quote that closes the one at `from`, or -1. A backslash escapes in double quotes only. */
  function closingQuote(from: number): number {
    const quote = script.charAt(from);
    for (let index = from + 1; index < length; index += 1) {
      const ch = script.charAt(index);
      if (ch === quote) return index;
      if (ch === '\\' && quote === '"') index += 1;
    }
    return -1;
  }

  /** The index of the parenthesis that closes the one at `from`, or -1. Quotes are not read. */
  function closingParenthesis(from: number): number {
    let depth = 0;
    for (let index = from; index < length; index += 1) {
      const ch = script.charAt(index);
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) return index;
      }
    }
    return -1;
  }

  /** Moves past `${ ... }` that starts at `at`, reading the substitutions inside it. */
  function skipParameterExpansion(): void {
    at += 2;
    let depth = 1;
    while (at < length && depth > 0) {
      const ch = script.charAt(at);
      const next = script.charAt(at + 1);
      if (ch === '\\') at += 2;
      else if (ch === "'") singleQuoted(false);
      else if (ch === '"') doubleQuoted();
      else if (ch === '`') backticked();
      else if (ch === '$' && next === '(') {
        expansion();
      } else if (ch === '$' && next === '{') {
        depth += 1;
        at += 2;
      } else {
        if (ch === '}') depth -= 1;
        at += 1;
      }
    }
    if (depth > 0) unreadable.push('an open ${');
  }

  /**
   * Moves past `$(( ... ))` that starts at `at` and returns true. A command inside it is not read, and is reported. A shell reads
   * `$((cmd) )`, whose first closing parenthesis has no other one beside it, as the substitution `$( (cmd) )`: that is no
   * arithmetic expansion, and nothing moves.
   */
  function skipArithmetic(): boolean {
    const start = at;
    let index = at + 3;
    let depth = 2;
    while (index < length && depth > 0) {
      const ch = script.charAt(index);
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 1 && script.charAt(index + 1) !== ')') return false;
      }
      index += 1;
    }
    at = index;
    if (depth > 0) unreadable.push('an open $((');
    else if (/\$\(|`/.test(script.slice(start + 3, at))) {
      unreadable.push('an arithmetic expansion with a command in it');
    }
    return true;
  }

  /** Reads the expansion that starts at the `$` at `at`, and returns what the word holds of it. */
  function expansion(): Piece {
    const next = script.charAt(at + 1);
    if (next === '(') {
      if (script.charAt(at + 2) !== '(' || !skipArithmetic()) {
        at += 2;
        commands(')');
      }
      return EXPANSION;
    }
    if (next === '{') {
      skipParameterExpansion();
      return EXPANSION;
    }
    if (next === "'") {
      // `$'...'` turns a backslash escape into the character it names, so `$'\x6eode'` is node: the word is known only when it runs.
      at += 1;
      const text = singleQuoted(true);
      return { text, dynamic: text.includes('\\') };
    }
    if (/[A-Za-z_]/.test(next)) {
      at += 1;
      while (/[A-Za-z0-9_]/.test(script.charAt(at))) at += 1;
      return EXPANSION;
    }
    if (next !== '' && /[0-9@*#?$!-]/.test(next)) {
      at += 2;
      return EXPANSION;
    }
    at += 1;
    return { text: '$', dynamic: false };
  }

  /** Reads the double-quoted string that starts at `at`. */
  function doubleQuoted(): Piece {
    at += 1;
    let text = '';
    let dynamic = false;
    while (at < length) {
      const ch = script.charAt(at);
      if (ch === '"') {
        at += 1;
        return { text, dynamic };
      }
      if (ch === '\\') {
        const next = script.charAt(at + 1);
        if (next !== '\n') text += next !== '' && '$`"\\'.includes(next) ? next : ch + next;
        at += 2;
      } else if (ch === '$') {
        const piece = expansion();
        text += piece.text;
        dynamic = dynamic || piece.dynamic;
      } else if (ch === '`') {
        backticked();
        text += '$';
        dynamic = true;
      } else {
        text += ch;
        at += 1;
      }
    }
    unreadable.push('an open double quote');
    return { text, dynamic };
  }

  /** Reads the list of words of an array assignment, `(` at `at` to the `)` that closes it. */
  function arrayLiteral(): void {
    at += 1;
    for (;;) {
      skipBlank();
      const ch = script.charAt(at);
      if (ch === '\n') {
        at += 1;
      } else if (ch === ')') {
        at += 1;
        return;
      } else if (at >= length) {
        unreadable.push('an open (');
        return;
      } else if (readWord(false).raw === '') {
        unreadable.push('an unexpected character in an array');
        at += 1;
      }
    }
  }

  /** Reads one word that starts at `at`. In a `[[ ... ]]` test the operators `&`, `|`, `<`, `>`, `(` and `)` are part of a word. */
  function readWord(inTest: boolean): Word {
    const start = at;
    let text = '';
    let dynamic = false;
    while (at < length) {
      const ch = script.charAt(at);
      const next = script.charAt(at + 1);
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === ';') break;
      if (ch === '\\') {
        if (next === '\n') {
          at += 2;
          continue;
        }
        text += next;
        at += 2;
        continue;
      }
      if (ch === "'") {
        text += singleQuoted(false);
        continue;
      }
      if (ch === '"') {
        const piece = doubleQuoted();
        text += piece.text;
        dynamic = dynamic || piece.dynamic;
        continue;
      }
      if (ch === '$' && next === '"') {
        at += 1;
        continue;
      }
      if (ch === '$') {
        const piece = expansion();
        text += piece.text;
        dynamic = dynamic || piece.dynamic;
        continue;
      }
      if (ch === '`') {
        backticked();
        text += '$';
        dynamic = true;
        continue;
      }
      if (!inTest) {
        if (ch === ')') break;
        if (ch === '(') {
          if (!ASSIGNMENT_BEFORE_VALUE.test(text)) break;
          arrayLiteral();
          text += '()';
          continue;
        }
        if ((ch === '<' || ch === '>') && next === '(') {
          at += 2;
          commands(')');
          text += '$';
          dynamic = true;
          continue;
        }
        if (ch === '|' && !text.endsWith('>')) break;
        if (ch === '&' && !/[<>]$/.test(text) && !(text === '' && next === '>')) break;
        if ((ch === '<' || ch === '>') && !/^(?:\d*|&)[<>]*$/.test(text)) break;
      } else if (ch === ')' && text === ']]') {
        break;
      }
      if (ch === '{' && !inTest && opensBraceExpansion(at)) dynamic = true;
      text += ch;
      at += 1;
    }
    return { raw: script.slice(start, at), text, dynamic };
  }

  /** Reads the words of a `[[ ... ]]` test, up to the `]]`. None of them starts a program. */
  function readTest(): void {
    for (;;) {
      while (/[ \t\r\n]/.test(script.charAt(at)) || script.startsWith('\\\n', at)) {
        at += script.charAt(at) === '\\' ? 2 : 1;
      }
      if (at >= length || script.charAt(at) === ';') {
        unreadable.push('a [[ with no ]]');
        return;
      }
      if (readWord(true).raw === ']]') return;
    }
  }

  /** Reads the commands up to `closer`, which is `)` for a substitution or a subshell and empty for the script, or to its end. */
  function commands(closer: string): void {
    let mode: 'head' | 'plain' | 'wrapped' | 'skip' | 'eval' = 'head';
    let findRuns = false;
    let wrapped = reading(undefined);
    let lastHead = -1;
    let targetNext = false;
    let afterTime = false;
    let evalWords: Word[] = [];

    /**
     * `eval` joins its words with spaces and runs the result as a script of its own, which a shell parses after the expansions of
     * its words (see `commandLine`: `eval a "$B"` runs `a; curl x` when `$B` holds `; curl x`).
     */
    const flushEval = (): void => {
      if (evalWords.length === 0) return;
      const dynamic = evalWords.some((word) => word.dynamic);
      commandLine(evalWords.map((word) => word.text).join(' '), dynamic, true);
      evalWords = [];
    };

    /**
     * A shell that is given no `-c` text and no script file reads its script from standard input, and so does one that is given `-s`.
     * With a `-c` text as well, dash reads standard input after the text and bash does not, so `-s` is reported whatever else the
     * shell is given. The reader does not read standard input, and reports it as unreadable, as it does a here-document.
     */
    const flushShell = (): void => {
      if (mode !== 'wrapped' || wrapped.wrapper?.shell === undefined) return;
      if (wrapped.standardInput || (!wrapped.runsLine && !wrapped.started)) {
        unreadable.push('a shell that reads its script from standard input');
      }
    };

    /** The end of a command: `eval` runs its words, and a shell that has read no script of its own reads standard input. */
    const finishCommand = (): void => {
      flushEval();
      flushShell();
    };
    const endCommand = (): void => {
      finishCommand();
      mode = 'head';
      findRuns = false;
      wrapped = reading(undefined);
      lastHead = -1;
      targetNext = false;
      afterTime = false;
    };
    const push = (word: Word, kind: HeadKind): void => {
      heads.push({ raw: word.raw, text: word.text, dynamic: word.dynamic, kind });
    };

    /**
     * Takes the command line that a wrapper runs, and counts everything after it as its arguments. `dynamic` is true when the word
     * that holds the line has an expansion in it, and `shellLine` is true when a shell parses the line after the expansions of the
     * script (see `commandLine`).
     */
    const runLine = (text: string, dynamic: boolean, shellLine: boolean): void => {
      commandLine(text, dynamic, shellLine);
      wrapped.started = true;
    };

    /** Reads one option of the wrapper: a long option or a cluster of letters, as getopt does. */
    const readOption = (option: string, dynamic: boolean): void => {
      const wrapper = wrapped.wrapper;
      if (option.startsWith('--')) {
        const equals = option.indexOf('=');
        const kind = longOption(wrapper, equals < 0 ? option.slice(2) : option.slice(2, equals));
        if (equals < 0) wrapped.next = kind;
        else if (kind === 'command') commandValue(option.slice(equals + 1), dynamic);
        return;
      }
      for (let index = 1; index < option.length; index += 1) {
        const letter = option.charAt(index);
        const rest = option.slice(index + 1);
        if (wrapper?.attached?.includes(letter) === true) return;
        if (wrapper?.input?.includes(letter) === true) {
          wrapped.standardInput = true;
          continue;
        }
        if (wrapper?.runs?.includes(letter) === true) {
          // The letter takes no value: the text is the first plain word after the options, and the letters after it in the word are
          // options too (`bash -ce 'a; b'`). When an expansion stands in the word the letters are known only when the script runs,
          // so the rest of the word is read as a text as well, which reads more than a shell does, and the letters after the c are
          // read as options: `bash -${X}ce 'a'` finds `e`, and then `a` as the command line.
          wrapped.runsLine = true;
          if (dynamic && rest !== '') commandLine(rest, dynamic);
          continue;
        }
        let kind: Value = 'word';
        if (wrapper?.command?.includes(letter) === true) kind = 'command';
        else if (wrapper?.value?.includes(letter) === true) kind = 'value';
        if (kind === 'word') continue;
        if (wrapper?.shell === 'getopt') {
          // zsh and ksh take the value from the rest of the word when letters follow the letter, and the letters in it are no options
          // (`zsh -onoclobber -c 'a'`). With none after it the value is the next word, unless an option word ends the wait (see
          // wrappedWord).
          if (rest === '') wrapped.values += 1;
          return;
        }
        if (wrapper?.shell === 'next-word') {
          // sh, bash and dash take the value of `-o` and `-O` from the next word, whatever follows the letter in its own word, and
          // the letters after it are options: `bash -eo pipefail -c 'a'` and `bash -oc pipefail 'a'`. A word with two of them takes
          // two words, unless an option word ends the wait first (see wrappedWord).
          wrapped.values += 1;
          continue;
        }
        if (rest === '') wrapped.next = kind;
        else if (kind === 'command') commandValue(rest, dynamic);
        return;
      }
    };

    /** Reads a word of a wrapper's command: an option, the value of one, a word before the program, the program, or an argument. */
    const wrappedWord = (word: Word): void => {
      if (wrapped.next !== 'word') {
        const isLine = wrapped.next === 'command';
        wrapped.next = 'word';
        if (isLine) commandValue(word.text, word.dynamic);
        return;
      }
      if (wrapped.values > 0) {
        // The value of a letter of a shell that an option word before this word asked for, unless this word is an option word: no
        // option name starts with a dash or a plus sign. bash, dash and zsh fail on `-o -c`, and ksh reads `-c` as an option. The
        // value of the `-R` of ksh is a file name, which can start with a dash, so `ksh -R -c 'a'` reads more than ksh runs. The
        // wait of every letter that asked ends at an option word, which is then read as one. A letter of zsh or ksh that has its
        // value in its own word asked for nothing (see readOption).
        if (!isOptionWord(wrapped.wrapper, word.text)) {
          wrapped.values -= 1;
          return;
        }
        wrapped.values = 0;
      }
      if (wrapped.started) {
        // The words after the file, or after the `-c` text, of a shell are the parameters of that script, and start nothing.
        if (wrapped.wrapper?.shell !== undefined) return;
        if (!word.text.startsWith('-') && !ASSIGNMENT.test(word.text)) push(word, 'argument');
        return;
      }
      if (wrapped.options && isOptionWord(wrapped.wrapper, word.text)) {
        if (word.text === '--') wrapped.options = false;
        else readOption(word.text, word.dynamic);
        return;
      }
      if (wrapped.wrapper?.shell !== undefined) {
        // The first plain word of a shell is the command line that it runs when an option made it so (`-c`), else the file that it
        // runs, or the first parameter of the script that it reads from standard input (`-s`). A file starts no program here, and
        // what it starts is not in this script.
        if (wrapped.runsLine) runLine(word.text, word.dynamic, true);
        else wrapped.started = true;
        return;
      }
      if (ASSIGNMENT.test(word.text)) return;
      if (wrapped.leading > 0) {
        wrapped.leading -= 1;
        return;
      }
      if (/\s/.test(word.text)) {
        // A word with blanks is no program name: the wrapper runs it as a command line, as `parallel 'node {}'` does.
        runLine(word.text, word.dynamic, wrapped.wrapper?.shellLine === true);
        return;
      }
      push(word, 'started');
      const program = programOf(word);
      const wrapper = WRAPPERS.get(program);
      if (wrapper !== undefined) {
        wrapped = reading(wrapper);
      } else {
        wrapped.started = true;
        if (UNFOLLOWED_WRAPPERS.has(program)) unreadable.push(unfollowed(program));
      }
    };

    /**
     * Takes the value of an option that is a command line. `env` splits it into words that stand among its own arguments, as if they
     * stood where the option stands, so that `env -S 'A=1' curl` starts curl; every other wrapper (`flock -c`, `su -c`) hands it to
     * a shell, which parses it as a script of its own after the expansions of the script that holds it.
     */
    function commandValue(text: string, dynamic: boolean): void {
      if (wrapped.wrapper?.splits !== true) {
        runLine(text, dynamic, true);
        return;
      }
      for (const piece of splitWords(text)) {
        wrappedWord({ raw: piece, text: piece, dynamic: dynamic && piece.includes('$') });
      }
    }

    for (;;) {
      skipBlank();
      if (at >= length) break;
      const ch = script.charAt(at);
      if (ch === closer) {
        finishCommand();
        at += 1;
        return;
      }
      if (ch === '\n') {
        at += 1;
        endCommand();
        continue;
      }
      if (ch === '#') {
        while (at < length && script.charAt(at) !== '\n') at += 1;
        continue;
      }
      if (ch === ';' || ch === '|' || (ch === '&' && script.charAt(at + 1) !== '>')) {
        at += 1;
        if (';&|'.includes(script.charAt(at)) && script.charAt(at) !== '') at += 1;
        endCommand();
        continue;
      }
      if (ch === ')') {
        unreadable.push('an unbalanced )');
        at += 1;
        continue;
      }
      if (ch === '(') {
        const parentheses = FUNCTION_PARENTHESES.exec(script.slice(at));
        if (mode === 'head') {
          at += 1;
          commands(')');
          mode = 'plain';
          lastHead = -1;
        } else if (
          (mode === 'plain' || mode === 'wrapped') &&
          lastHead >= 0 &&
          lastHead === heads.length - 1 &&
          parentheses
        ) {
          // `name () { ...; }` defines a function and runs nothing: the body starts a command.
          heads.pop();
          at += parentheses[0].length;
          mode = 'head';
          lastHead = -1;
        } else {
          unreadable.push('an unexpected (');
          at += 1;
        }
        continue;
      }
      const before = at;
      const word = readWord(false);
      if (at === before) at += 1;
      if (targetNext) {
        targetNext = false;
        continue;
      }
      if (REDIRECT.test(word.raw)) {
        if (HERE_DOCUMENT.test(word.raw)) unreadable.push('a here-document');
        targetNext = REDIRECT_WITHOUT_TARGET.test(word.raw);
        continue;
      }
      if (mode === 'skip') continue;
      if (mode === 'eval') {
        // `eval -- a` is `eval a`.
        if (!(word.raw === '--' && evalWords.length === 0)) evalWords.push(word);
        continue;
      }
      if (mode === 'head') {
        if (afterTime && word.raw.startsWith('-')) continue;
        afterTime = false;
        if (ASSIGNMENT.test(word.raw)) continue;
        if (KEYWORDS_BEFORE_COMMAND.has(word.raw) || KEYWORDS_AFTER_COMMAND.has(word.raw)) {
          afterTime = word.raw === 'time';
          continue;
        }
        if (word.raw === 'for' || word.raw === 'select') {
          mode = 'skip';
          continue;
        }
        if (UNREAD_KEYWORDS.has(word.raw)) {
          unreadable.push(unfollowed(word.raw));
          mode = 'plain';
          continue;
        }
        push(word, 'command');
        lastHead = heads.length - 1;
        const program = programOf(word);
        const wrapper = WRAPPERS.get(program);
        if (word.raw === '[[') {
          readTest();
          mode = 'plain';
        } else if (program === 'eval') {
          mode = 'eval';
        } else if (wrapper !== undefined) {
          mode = 'wrapped';
          wrapped = reading(wrapper);
        } else {
          mode = 'plain';
          findRuns = program === 'find';
          if (UNFOLLOWED_WRAPPERS.has(program)) unreadable.push(unfollowed(program));
        }
        continue;
      }
      lastHead = -1;
      if (mode === 'wrapped') {
        // `find -exec` starts a program again, whatever came before. A shell that stood before it is done, and says what it read.
        if (findRuns && FIND_RUNS.has(word.raw)) {
          flushShell();
          wrapped = reading(undefined);
        } else wrappedWord(word);
        continue;
      }
      if (findRuns && FIND_RUNS.has(word.raw)) {
        mode = 'wrapped';
        wrapped = reading(undefined);
      }
    }
    finishCommand();
    if (closer !== '') unreadable.push('an open $( or (');
  }

  commands('');
  return { heads, unreadable };
}
