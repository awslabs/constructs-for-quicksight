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
        'the options of the time keyword are no command, and a group after it is read',
        'time -p a b; time -p -p c; time ( d; e ) && time { f; }',
        ['a', 'c', 'd', 'e', 'f'],
      ],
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
      [
        'two parentheses together close an arithmetic expansion, and a subshell in a substitution is no arithmetic',
        'echo $((a) ) $(( (1 + 2) * 3 ))',
        ['echo', 'a'],
      ],
      ['a parameter expansion starts nothing', 'a=${b:-c} d "${e##*/}" ${#f}', ['d']],
      ['a substitution in a parameter expansion starts a command', 'a="${b:-$(c)}" d', ['c', 'd']],
      [
        'assignments and redirects come before the command',
        'A=1 B="x y" > out 2>&1 cmd arg',
        ['cmd'],
      ],
      ['a redirect fused to a word', 'cmd>out; cmd2 2>&1 >>log', ['cmd', 'cmd2']],
      [
        'a redirect that closes a descriptor is whole and takes no word',
        '2>&- a; >&- b c; d <&- e',
        ['a', 'b', 'd'],
      ],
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
      ['env after two dashes', 'env -- a b', ['env', 'started:a', 'argument:b']],
      [
        'find -exec starts a wrapper, which starts a program',
        'find . -exec timeout 5 a {} +',
        ['find', 'started:timeout', 'started:a', 'argument:{}', 'argument:+'],
      ],
    ];
    // The whole table is compared at once, so that a failure shows every row that differs and not only the first.
    expect(rows.map(([what, script]) => [what, headsOf(script), unreadableIn(script)])).toEqual(
      rows.map(([what, , heads]) => [what, heads, []]),
    );
  });

  test('a wrapper skips the values of its options and the words that stand before the program, so that the program is the one it starts (planted control)', () => {
    const rows: [string, string, string[]][] = [
      ['timeout skips its duration', 'timeout 5 ./a', ['timeout', 'started:./a']],
      [
        'timeout skips the values of its options and then its duration',
        'timeout -k 2 -s KILL 5 a b',
        ['timeout', 'started:a', 'argument:b'],
      ],
      ['sudo skips the value of -u', 'sudo -u me "$t" b', ['sudo', 'started:$', 'argument:b']],
      ['a value in the same word as its letter', 'sudo -ume a', ['sudo', 'started:a']],
      ['a cluster that ends in an option with a value', 'sudo -nu me a', ['sudo', 'started:a']],
      ['a long option with its value as the next word', 'sudo --user me a', ['sudo', 'started:a']],
      ['a long option with its value after an =', 'sudo --user=me a', ['sudo', 'started:a']],
      ['a long option cut short', 'sudo --us me a', ['sudo', 'started:a']],
      ['an option in quotes', 'sudo "-u" me a', ['sudo', 'started:a']],
      [
        'env skips its options with values and its assignments',
        'env -u X -C /tmp A=1 a b',
        ['env', 'started:a', 'argument:b'],
      ],
      [
        'xargs skips its options with values',
        'xargs -n 1 -P 4 -I {} a {}',
        ['xargs', 'started:a', 'argument:{}'],
      ],
      [
        'xargs -i takes its value in the same word only, whatever its letters are',
        'xargs -in a b',
        ['xargs', 'started:a', 'argument:b'],
      ],
      [
        'nice and ionice',
        'nice -n 5 a; ionice -c 2 -n 7 b',
        ['nice', 'started:a', 'ionice', 'started:b'],
      ],
      ['stdbuf with a value in the word', 'stdbuf -oL a', ['stdbuf', 'started:a']],
      [
        'flock skips its option values and its lock',
        'flock -w 5 x a b',
        ['flock', 'started:a', 'argument:b'],
      ],
      [
        'strace skips the value of -o',
        'strace -f -o out a b',
        ['strace', 'started:a', 'argument:b'],
      ],
      [
        'the time program skips the values of its options',
        '/usr/bin/time -f %e -o out a b',
        ['/usr/bin/time', 'started:a', 'argument:b'],
      ],
      ['a quoted time is the program and no keyword', '"time" -f %e a', ['time', 'started:a']],
      ['taskset skips its mask', 'taskset -c 0,1 a b', ['taskset', 'started:a', 'argument:b']],
      ['chroot skips its new root', 'chroot /r a b', ['chroot', 'started:a', 'argument:b']],
      [
        'a wrapper of a wrapper reads each one by its own grammar',
        'sudo -u me env -u X A=1 timeout 5 a',
        ['sudo', 'started:env', 'started:timeout', 'started:a'],
      ],
    ];
    // The whole table is compared at once, so that a failure shows every row that differs and not only the first.
    expect(rows.map(([what, script]) => [what, headsOf(script), unreadableIn(script)])).toEqual(
      rows.map(([what, , heads]) => [what, heads, []]),
    );
  });

  test('a command line that a wrapper runs is read as a script of its own (planted control)', () => {
    const rows: [string, string, string[]][] = [
      ['env -S and its value', "env -S 'a b' c", ['env', 'a', 'argument:c']],
      ['env -S with its value in the word', "env -S'a b'", ['env', 'a']],
      ['env --split-string=', "env --split-string='a b'", ['env', 'a']],
      ['env --split with its value as the next word', "env --split 'a b'", ['env', 'a']],
      ['flock -c after its lock', "flock x -c 'a b'", ['flock', 'a']],
      ['su -c', "su -c 'a b' me", ['su', 'a', 'argument:me']],
      ['a program word with blanks', "parallel -j 4 'a {}'", ['parallel', 'a']],
      ['a program word with blanks after sudo', "sudo 'a b; c'", ['sudo', 'a', 'c']],
      // The substitution is read where the word is read, so its command comes before the command line that holds it.
      ['a command line with a substitution', 'xargs "a $(b)"', ['xargs', 'b', 'a']],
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

  test('a word that a shell expands into other words, or decodes, is known only when the script runs (planted control)', () => {
    const script =
      "{node,-e,1} a; $'\\x6eode' b; $'node' c; {} d; {a} e; x{y,z} f; {1..3} g; { h; }; ${i}{j,k} l";
    const rows = scriptCommands(script).heads.map(({ raw, dynamic }) => [raw, dynamic]);
    expect(rows).toEqual([
      ['{node,-e,1}', true],
      ["$'\\x6eode'", true],
      ["$'node'", false],
      ['{}', false],
      ['{a}', false],
      ['x{y,z}', true],
      ['{1..3}', true],
      ['h', false],
      ['${i}{j,k}', true],
    ]);
    expect(unreadableIn(script)).toEqual([]);
  });

  test('a here-document marker that ends in a dash takes the next word as its delimiter', () => {
    expect(headsOf('cat <<- EOF')).toEqual(['cat']);
    expect(unreadableIn('cat <<- EOF')).toEqual(['a here-document']);
  });

  test('what the reader does not follow is reported, so that a script with no program found in it is not taken for a clean one (planted control)', () => {
    const rows: [string, string, string][] = [
      ['a here-document', 'cat <<EOF\nx\nEOF', 'a here-document'],
      [
        'a program that starts another one by its own grammar',
        'watch -n 5 a',
        'watch, which this reader does not follow',
      ],
      [
        'the same behind a wrapper',
        'sudo nsenter -t 1 a',
        'nsenter, which this reader does not follow',
      ],
      ['a remote command', 'ssh host a', 'ssh, which this reader does not follow'],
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
