// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { scriptCommands } from './shell-commands';

// The reader of test/support/shell-commands.ts finds the words that start a program in a shell script, for the tests that hold a
// step of a workflow to what it may run. These tests run it on planted scripts: each row names a shape, the script, and what the
// reader must find in it, and every row of the first two tables must also be read to its end.

/** The heads of a script, as the word for the first word of a command and `kind:word` for a word that a wrapper starts. */
const headsOf = (script: string): string[] =>
  scriptCommands(script).heads.map((head) =>
    head.kind === 'command' ? head.text : `${head.kind}:${head.text}`,
  );

/** What the reader could not follow in a script. */
const unreadableIn = (script: string): string[] => [...scriptCommands(script).unreadable];

describe('the reader of the commands of a shell script', () => {
  test('a command starts after a newline, a separator, a keyword, a group and a substitution, and its arguments start nothing', () => {
    const rows: [string, string, string[]][] = [
      [
        'a list and a pipeline',
        'echo hi | sort && cp a b; mkdir d',
        ['echo', 'sort', 'cp', 'mkdir'],
      ],
      ['lines', 'a\nb\n\nc', ['a', 'b', 'c']],
      ['a continued line', 'a \\\n  b\nc', ['a', 'c']],
      ['a background command', 'a & b', ['a', 'b']],
      [
        'the keywords of if, while and until',
        'if ! a; then b; elif c; then d; else e; fi; while f; do g; done; until h; do i; done',
        ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'],
      ],
      ['a subshell and a group', '(a; b) && { c; d; }', ['a', 'b', 'c', 'd']],
      ['a for loop reads its list as words', 'for f in a "$(b)" c; do d "$f"; done', ['b', 'd']],
      [
        'a function definition runs nothing, and its body starts a command',
        'f() { a; }; f',
        ['a', 'f'],
      ],
      ['a function definition with spaces', 'f ( ) { a; }', ['a']],
      [
        'a bracket test and a double bracket test',
        '[ -f x ] && [[ "$(a)" == b && c || ( d ) ]] && e',
        ['[', '[[', 'a', 'e'],
      ],
    ];
    // The whole table is compared at once, so that a failure shows every row that differs and not only the first.
    expect(rows.map(([what, script]) => [what, headsOf(script), unreadableIn(script)])).toEqual(
      rows.map(([what, , heads]) => [what, heads, []]),
    );
  });

  test('quotes, comments and escapes hide words, and a substitution in a word or a quote starts commands (planted control)', () => {
    const rows: [string, string, string[]][] = [
      ['quotes and a comment hide words', 'echo "node go" \'gh curl\' # uv\nls', ['echo', 'ls']],
      ['a hash in a word is no comment', 'echo a#b; ls', ['echo', 'ls']],
      [
        'a single quote and an escape hide a substitution',
        'echo \'$(node)\' "\\$(node)"',
        ['echo'],
      ],
      [
        'substitutions start commands',
        'x="$(a | b)"; y=`c`; d <(e) "$(f)"',
        ['a', 'b', 'c', 'd', 'e', 'f'],
      ],
      ['an arithmetic expansion starts nothing', 'a=$((1 + 2)) b', ['b']],
      ['a parameter expansion starts nothing', 'a=${b:-c} d "${e##*/}" ${#f}', ['d']],
      ['a substitution in a parameter expansion starts a command', 'a="${b:-$(c)}" d', ['c', 'd']],
      [
        'assignments and redirects come before the command',
        'A=1 B="x y" > out 2>&1 cmd arg',
        ['cmd'],
      ],
      ['a redirect fused to a word', 'cmd>out; cmd2 2>&1 >>log', ['cmd', 'cmd2']],
      ['assignments alone', 'A=$(a) B=b', ['a']],
      ['an array', 'a=(x "$(b)") c+=(y) d', ['b', 'd']],
      ['a here-string and a redirect', 'a <<< "$(b)" > c', ['a', 'b']],
    ];
    // The whole table is compared at once, so that a failure shows every row that differs and not only the first.
    expect(rows.map(([what, script]) => [what, headsOf(script), unreadableIn(script)])).toEqual(
      rows.map(([what, , heads]) => [what, heads, []]),
    );
  });

  test('a wrapper starts the program after its options, and find starts the one after -exec (planted control)', () => {
    const rows: [string, string, string[]][] = [
      ['xargs', 'xargs -0 a -- b', ['xargs', 'started:a', 'argument:b']],
      ['env skips its assignments', 'env A=1 -i a', ['env', 'started:a']],
      ['a wrapper of a wrapper', 'sudo env a', ['sudo', 'started:env', 'started:a']],
      ['find -exec', 'find . -exec a {} +', ['find', 'started:a', 'argument:{}', 'argument:+']],
      ['find with no -exec starts nothing', 'find . -name a -print', ['find']],
    ];
    // The whole table is compared at once, so that a failure shows every row that differs and not only the first.
    expect(rows.map(([what, script]) => [what, headsOf(script), unreadableIn(script)])).toEqual(
      rows.map(([what, , heads]) => [what, heads, []]),
    );
  });

  test('a head carries the word as spelled, its text without quotes, whether it holds an expansion, and how it was found', () => {
    const { heads } = scriptCommands('"${HOME}/.local/bin/uv" pip; n"o"de x; \\node');
    expect(heads.map(({ raw, text, dynamic, kind }) => [raw, text, dynamic, kind])).toEqual([
      ['"${HOME}/.local/bin/uv"', '$/.local/bin/uv', true, 'command'],
      ['n"o"de', 'node', false, 'command'],
      ['\\node', 'node', false, 'command'],
    ]);
  });

  test('what the reader does not follow is reported, so that a script with no program found in it is not taken for a clean one (planted control)', () => {
    const rows: [string, string, string][] = [
      ['a here-document', 'cat <<EOF\nx\nEOF', 'a here-document'],
      ['a case', 'case x in y) z;; esac', 'case, which this reader does not follow'],
      ['the function keyword', 'function f { a; }', 'function, which this reader does not follow'],
      ['an open double quote', 'echo "open', 'an open double quote'],
      ['an open single quote', "echo 'open", 'an open single quote'],
      ['an open substitution', 'echo $(a', 'an open $( or ('],
      ['an open backtick', 'echo `a', 'an open backtick'],
      ['an open parameter expansion', 'echo ${a', 'an open ${'],
      ['an open subshell', '(a', 'an open $( or ('],
      ['a stray parenthesis', 'a )', 'an unbalanced )'],
      ['a parenthesis after an argument', 'a ( b )', 'an unexpected ('],
      [
        'an arithmetic expansion with a command in it',
        'echo $((1 + $(a)))',
        'an arithmetic expansion with a command in it',
      ],
      ['an open arithmetic expansion', 'echo $((1', 'an open $(('],
      ['a double bracket test with no end', '[[ a', 'a [[ with no ]]'],
    ];
    expect(rows.map(([what, script]) => [what, unreadableIn(script)])).toEqual(
      rows.map(([what, , message]) => [what, expect.arrayContaining([message])]),
    );
    // The control: a script of the same kinds of words, closed, is read to its end.
    expect(scriptCommands('echo "closed" $(a) `b` ${c} $((1)) \'d\'; (e)').unreadable).toEqual([]);
  });
});
