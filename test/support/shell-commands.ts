// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// A reader for the commands of a shell script, for the tests that hold a step of a workflow to the programs that it may start. It
// finds the word that starts each command the way a shell does, and not the words of a message or of an argument that look like a
// program. It reads the bash of the workflow steps: quotes, comments, `;`, `&`, `|`, parentheses and braces, `$(...)`, backticks,
// `<(...)`, assignments and redirects, the keywords of `if`, `while` and `for`, function definitions, `[[ ... ]]` tests and the
// wrappers that start another program (`xargs`, `env`, `sudo`, `timeout`, `find -exec`). A wrapper is read by its own grammar: the
// options that take a value, the words that stand before the program and the options whose value is a command line are known for
// each, so that the program it starts is the word after them and a command line is read as a script of its own. A construct that
// the reader does not read, a program that starts another by a grammar that it does not know, and a script that ends inside a
// quote or a parenthesis, are reported as unreadable, so that a caller that finds no program in them does not take that for a
// clean script. A caller that can name the programs a script may start compares the heads with that list, which fails on every
// head that the reader gets wrong; a list of programs that may not start passes on all of them.

/**
 * How a word came to start a program: it is the first word of a command (`command`), the first word that a wrapper such as `xargs`
 * or `find -exec` starts (`started`), or a later word of a wrapper's command (`argument`), which may be the program that follows
 * the value of an option (`timeout 5 node`) and may as well be a file name.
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
 * a value, and the rest of the word is that value when there is any, else the next word is.
 */
interface Wrapper {
  /** The letters of the short options that take a value. */
  readonly value?: string;
  /** The letters of the short options whose value is a command line that the wrapper runs. */
  readonly command?: string;
  /** The letters of the short options that take a value only when it is in the same word, as `xargs -i{}`. */
  readonly attached?: string;
  /** The long options that take a value: after an `=`, or else the next word. A name may be cut short while it is unique. */
  readonly longValue?: readonly string[];
  /** The long options whose value is a command line. */
  readonly longCommand?: readonly string[];
  /** The words that stand before the program and are none: the duration of `timeout`, the lock of `flock`, the root of `chroot`. */
  readonly leading?: number;
}

/** Programs that start another program with their arguments, read by the grammar of each. */
const WRAPPERS = new Map<string, Wrapper>([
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
    },
  ],
  ['nohup', {}],
  ['nice', { value: 'n', longValue: ['adjustment'] }],
  ['ionice', { value: 'Pcnpu', longValue: ['class', 'classdata', 'pgid', 'pid', 'uid'] }],
  ['timeout', { value: 'ks', longValue: ['kill-after', 'signal'], leading: 1 }],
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
        'max-lines',
        'max-procs',
        'process-slot-var',
      ],
    },
  ],
  [
    'parallel',
    {
      value: 'CEILNPSadjlns',
      longValue: [
        'arg-file',
        'colsep',
        'delimiter',
        'joblog',
        'jobs',
        'max-args',
        'max-chars',
        'max-lines',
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
 * Programs that start another program by a grammar that the reader does not follow, which it says so for: a command word of such a
 * program may be the one that is started, or the value of one of its options.
 */
const UNFOLLOWED_WRAPPERS = new Set([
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
  'ssh',
  'systemd-run',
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
  /** True until `--` or the program: a word that starts with a dash is an option of the wrapper. */
  options: boolean;
  next: Value;
  /** True once the program is found, or a command line that the wrapper runs: the words after it are its arguments. */
  started: boolean;
}

/** The start of the words of a wrapper, or of the words after `find -exec`, which has no options before the program. */
const reading = (wrapper: Wrapper | undefined): Reading => ({
  wrapper,
  leading: wrapper?.leading ?? 0,
  options: true,
  next: 'word',
  started: false,
});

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

  /** Reads text that is run as a script of its own, a command line that a wrapper runs among them, and takes its commands as found. */
  function commandLine(text: string): void {
    const inner = scriptCommands(text);
    heads.push(...inner.heads);
    unreadable.push(...inner.unreadable);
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
    let mode: 'head' | 'plain' | 'wrapped' | 'skip' = 'head';
    let findRuns = false;
    let wrapped = reading(undefined);
    let lastHead = -1;
    let targetNext = false;
    let afterTime = false;

    const endCommand = (): void => {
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

    /** Takes the command line that a wrapper runs, and counts everything after it as its arguments. */
    const runLine = (text: string): void => {
      commandLine(text);
      wrapped.started = true;
    };

    /** Reads one option of the wrapper: a long option or a cluster of letters, as getopt does. */
    const readOption = (option: string): void => {
      const wrapper = wrapped.wrapper;
      if (option.startsWith('--')) {
        const equals = option.indexOf('=');
        const kind = longOption(wrapper, equals < 0 ? option.slice(2) : option.slice(2, equals));
        if (equals < 0) wrapped.next = kind;
        else if (kind === 'command') runLine(option.slice(equals + 1));
        return;
      }
      for (let index = 1; index < option.length; index += 1) {
        const letter = option.charAt(index);
        const rest = option.slice(index + 1);
        if (wrapper?.attached?.includes(letter) === true) return;
        let kind: Value = 'word';
        if (wrapper?.command?.includes(letter) === true) kind = 'command';
        else if (wrapper?.value?.includes(letter) === true) kind = 'value';
        if (kind === 'word') continue;
        if (rest === '') wrapped.next = kind;
        else if (kind === 'command') runLine(rest);
        return;
      }
    };

    /** Reads a word of a wrapper's command: an option, the value of one, a word before the program, the program, or an argument. */
    const wrappedWord = (word: Word): void => {
      if (wrapped.next !== 'word') {
        const isLine = wrapped.next === 'command';
        wrapped.next = 'word';
        if (isLine) runLine(word.text);
        return;
      }
      if (wrapped.started) {
        if (!word.text.startsWith('-') && !ASSIGNMENT.test(word.text)) push(word, 'argument');
        return;
      }
      if (wrapped.options && word.text.startsWith('-')) {
        if (word.text === '--') wrapped.options = false;
        else readOption(word.text);
        return;
      }
      if (ASSIGNMENT.test(word.text)) return;
      if (wrapped.leading > 0) {
        wrapped.leading -= 1;
        return;
      }
      if (/\s/.test(word.text)) {
        // A word with blanks is no program name: the wrapper runs it as a command line, as `parallel 'node {}'` does.
        runLine(word.text);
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

    for (;;) {
      skipBlank();
      if (at >= length) break;
      const ch = script.charAt(at);
      if (ch === closer) {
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
        // `find -exec` starts a program again, whatever came before.
        if (findRuns && FIND_RUNS.has(word.raw)) wrapped = reading(undefined);
        else wrappedWord(word);
        continue;
      }
      if (findRuns && FIND_RUNS.has(word.raw)) {
        mode = 'wrapped';
        wrapped = reading(undefined);
      }
    }
    if (closer !== '') unreadable.push('an open $( or (');
  }

  commands('');
  return { heads, unreadable };
}
