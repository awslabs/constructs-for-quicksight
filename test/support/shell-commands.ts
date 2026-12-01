// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// A reader for the commands of a shell script, for the tests that hold a step of a workflow to the programs that it may start. It
// finds the word that starts each command the way a shell does, and not the words of a message or of an argument that look like a
// program. It reads the bash of the workflow steps: quotes, comments, `;`, `&`, `|`, parentheses and braces, `$(...)`, backticks,
// `<(...)`, assignments and redirects, the keywords of `if`, `while` and `for`, function definitions, `[[ ... ]]` tests and the
// wrappers that start another program (`xargs`, `env`, `sudo`, `find -exec`). A construct that it does not read, and a script that
// ends inside a quote or a parenthesis, are reported as unreadable, so that a caller that finds no program in them does not take
// that for a clean script.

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

/** Words after which a command starts. */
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

/** Programs that start another program with their arguments. */
const WRAPPERS = new Set([
  'sudo',
  'doas',
  'exec',
  'command',
  'builtin',
  'env',
  'nohup',
  'nice',
  'ionice',
  'timeout',
  'xargs',
  'parallel',
  'setsid',
  'stdbuf',
  'flock',
]);

/** The options of `find` that run a command. */
const FIND_RUNS = new Set(['-exec', '-execdir', '-ok', '-okdir']);

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/;
const ASSIGNMENT_BEFORE_VALUE = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=$/;
const REDIRECT = /^(?:\d*|&)[<>]/;
const REDIRECT_WITHOUT_TARGET = /^(?:\d*|&)[<>&|-]+$/;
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
    const inner = scriptCommands(body);
    heads.push(...inner.heads);
    unreadable.push(...inner.unreadable);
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

  /** Moves past `$(( ... ))` that starts at `at`. A command inside it is not read, and is reported. */
  function skipArithmetic(): void {
    const start = at;
    at += 3;
    let depth = 2;
    while (at < length && depth > 0) {
      const ch = script.charAt(at);
      if (ch === '(') depth += 1;
      else if (ch === ')') depth -= 1;
      at += 1;
    }
    if (depth > 0) unreadable.push('an open $((');
    else if (/\$\(|`/.test(script.slice(start + 3, at))) {
      unreadable.push('an arithmetic expansion with a command in it');
    }
  }

  /** Reads the expansion that starts at the `$` at `at`, and returns what the word holds of it. */
  function expansion(): Piece {
    const next = script.charAt(at + 1);
    if (next === '(') {
      if (script.charAt(at + 2) === '(') {
        skipArithmetic();
      } else {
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
      at += 1;
      return { text: singleQuoted(true), dynamic: false };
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
    let started = false;
    let lastHead = -1;
    let targetNext = false;

    const endCommand = (): void => {
      mode = 'head';
      findRuns = false;
      started = false;
      lastHead = -1;
      targetNext = false;
    };
    const push = (word: Word, kind: HeadKind): void => {
      heads.push({ raw: word.raw, text: word.text, dynamic: word.dynamic, kind });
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
        if (ASSIGNMENT.test(word.raw)) continue;
        if (KEYWORDS_BEFORE_COMMAND.has(word.raw) || KEYWORDS_AFTER_COMMAND.has(word.raw)) continue;
        if (word.raw === 'for' || word.raw === 'select') {
          mode = 'skip';
          continue;
        }
        if (UNREAD_KEYWORDS.has(word.raw)) {
          unreadable.push(`${word.raw}, which this reader does not follow`);
          mode = 'plain';
          continue;
        }
        push(word, 'command');
        lastHead = heads.length - 1;
        if (word.raw === '[[') {
          readTest();
          mode = 'plain';
        } else if (WRAPPERS.has(programOf(word))) {
          mode = 'wrapped';
          started = false;
        } else {
          mode = 'plain';
          findRuns = programOf(word) === 'find';
        }
        continue;
      }
      lastHead = -1;
      if (mode === 'wrapped') {
        if (findRuns && FIND_RUNS.has(word.raw)) started = false;
        if (word.raw.startsWith('-') || ASSIGNMENT.test(word.raw)) continue;
        push(word, started ? 'argument' : 'started');
        if (!started) started = !WRAPPERS.has(programOf(word));
        continue;
      }
      if (findRuns && FIND_RUNS.has(word.raw)) {
        mode = 'wrapped';
        started = false;
      }
    }
    if (closer !== '') unreadable.push('an open $( or (');
  }

  commands('');
  return { heads, unreadable };
}
