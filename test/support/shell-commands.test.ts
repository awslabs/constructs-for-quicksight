// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { scriptCommands, UNFOLLOWED_WRAPPERS } from './shell-commands';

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

/** The programs of a script that are known only when it runs, by their text: the heads that no caller takes for arguments. */
const dynamicIn = (script: string): string[] => {
  const { heads } = scriptCommands(script);
  return heads.filter((head) => head.kind !== 'argument' && head.dynamic).map((head) => head.text);
};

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
        'every dash word after the time keyword is read as an option, and a group after it is read (a deliberate over-report: bash takes one -p)',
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
      ['env skips its assignments', 'env A=1 a', ['env', 'started:a']],
      // A deliberate over-report: GNU env reads no option after its first assignment, so `-i` is the program there, and the reader
      // reads an option among the assignments and finds the program after it.
      [
        'env skips an option that stands among its assignments (a deliberate over-report)',
        'env A=1 -i a',
        ['env', 'started:a'],
      ],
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
      // The example of an `argument` head in the comment of HeadKind: an option that the reader does not know takes no value here.
      [
        'an option with a value that the reader does not know: the value is read as the program, and the program as an argument',
        'strace --trace execve node',
        ['strace', 'started:execve', 'argument:node'],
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
      ['flock -c after its lock', "flock x -c 'a b'", ['flock', 'a']],
      ['flock -c after a lock that is a path', "flock /l -c 'a b'", ['flock', 'a']],
      ['su -c', "su -c 'a b' me", ['su', 'a', 'argument:me']],
      ['su -c after a lone dash and a user', "su - u -c 'a b'", ['su', 'a']],
      ['a program word with blanks', "parallel -j 4 'a {}'", ['parallel', 'a']],
      // A deliberate over-report: sudo runs no shell, so it looks for a program with that whole name, and the reader reads a word with
      // blanks as a command line wherever a wrapper takes it.
      [
        'a program word with blanks after sudo, read as a command line (a deliberate over-report)',
        "sudo 'a b; c'",
        ['sudo', 'a', 'c'],
      ],
      // The substitution is read where the word is read, so its command comes before the command line that holds it.
      ['a command line with a substitution', 'xargs "a $(b)"', ['xargs', 'b', 'a']],
    ];
    // The whole table is compared at once, so that a failure shows every row that differs and not only the first.
    expect(rows.map(([what, script]) => [what, headsOf(script), unreadableIn(script)])).toEqual(
      rows.map(([what, , heads]) => [what, heads, []]),
    );
  });

  test('env splits the value of -S into words that stand among its own arguments, so that the program is the first word after its options (planted control)', () => {
    const rows: [string, string, string[]][] = [
      [
        'the value and a word after it',
        "env -S 'a b' c",
        ['env', 'started:a', 'argument:b', 'argument:c'],
      ],
      ['a value in the word of the option', "env -S'a b'", ['env', 'started:a', 'argument:b']],
      ['the long option with an =', "env --split-string='a b'", ['env', 'started:a', 'argument:b']],
      [
        'the long option cut short, with its value as the next word',
        "env --split 'a b'",
        ['env', 'started:a', 'argument:b'],
      ],
      // These start the program that stands after the value, which a script of its own would never see.
      [
        'an assignment alone, then the program',
        "env -S 'A=1' curl x",
        ['env', 'started:curl', 'argument:x'],
      ],
      [
        'an option and an assignment, then the program',
        "env -S '-i A=1' curl x",
        ['env', 'started:curl', 'argument:x'],
      ],
      [
        'an option with a value, then the program in the value',
        "env -S '-u X curl' a",
        ['env', 'started:curl', 'argument:a'],
      ],
      [
        'the program in the value, and a word after it',
        "env -S 'curl a' b",
        ['env', 'started:curl', 'argument:a', 'argument:b'],
      ],
      [
        'quotes in the value keep a word whole',
        `env -S "a 'b c' d"`,
        ['env', 'started:a', 'argument:b c', 'argument:d'],
      ],
    ];
    // The whole table is compared at once, so that a failure shows every row that differs and not only the first.
    expect(rows.map(([what, script]) => [what, headsOf(script), unreadableIn(script)])).toEqual(
      rows.map(([what, , heads]) => [what, heads, []]),
    );
  });

  test('a command line, a -c text and an eval that hold an expansion have a head that is known only when the script runs (planted control)', () => {
    const rows: [string, string, string[]][] = [
      ['env -S', 'env -S "$CMD"', ['$']],
      ['env --split-string=', 'env --split-string="$CMD"', ['$']],
      ['flock -c', 'flock /tmp/l -c "$CMD"', ['$']],
      ['su -c', 'su -c "$CMD" me', ['$']],
      ['a program word with blanks after xargs', 'xargs "$A $B"', ['$']],
      ['a program word with blanks after timeout', 'timeout 5 "$A $B"', ['$']],
      ['sh -c', 'sh -c "$CMD"', ['$']],
      ['bash -ce, with the text in the next word', 'bash -ce "$CMD"', ['$']],
      // A deliberate over-report: the letters that the expansion spells are known only when the script runs, so the reader reads the
      // rest of the word as the text, which a shell does not.
      [
        'bash -c with an expansion in the word of the option, read as its text',
        'bash -c"$CMD"',
        ['$'],
      ],
      ['eval', 'eval "$CMD" x', ['$']],
      // The controls: a command line whose program is spelled out is known, whatever its arguments hold.
      ['an expansion in an argument of the line', 'xargs "a $B"', []],
      ['an expansion in the words of an env -S value after the program', 'env -S "a $B"', []],
      ['an expansion in the arguments of eval', 'eval a "$B"', []],
      ['a line with no expansion', "env -S 'a b'; bash -c 'c d'", []],
    ];
    // The whole table is compared at once, so that a failure shows every row that differs and not only the first.
    expect(rows.map(([what, script]) => [what, dynamicIn(script)])).toEqual(
      rows.map(([what, , dynamic]) => [what, dynamic]),
    );
  });

  test('an option whose value is optional takes none from the next word, so that a program that stands there is found (planted control)', () => {
    const rows: [string, string, string[]][] = [
      ['xargs --max-lines', 'xargs --max-lines curl', ['xargs', 'started:curl']],
      [
        'xargs --max-lines= with its value',
        'xargs --max-lines=2 curl x',
        ['xargs', 'started:curl', 'argument:x'],
      ],
      ['xargs -l with no value', 'xargs -l curl', ['xargs', 'started:curl']],
      ['xargs -l with its value in the word', 'xargs -l2 curl', ['xargs', 'started:curl']],
      ['xargs -L, whose value is required', 'xargs -L 2 curl', ['xargs', 'started:curl']],
      [
        'xargs --max-args, whose value is required',
        'xargs --max-args 2 curl',
        ['xargs', 'started:curl'],
      ],
      ['parallel -l with no value', 'parallel -l curl', ['parallel', 'started:curl']],
      ['parallel -l with its value in the word', 'parallel -l5 curl', ['parallel', 'started:curl']],
      ['parallel --max-lines', 'parallel --max-lines curl', ['parallel', 'started:curl']],
      ['parallel -L, whose value is required', 'parallel -L 2 curl', ['parallel', 'started:curl']],
      ['parallel -n, whose value is required', 'parallel -n 2 curl', ['parallel', 'started:curl']],
      [
        'xargs -i{} and xargs -I {} start the same program',
        'xargs -i{} a; xargs -I {} b',
        ['xargs', 'started:a', 'xargs', 'started:b'],
      ],
    ];
    // The whole table is compared at once, so that a failure shows every row that differs and not only the first.
    expect(rows.map(([what, script]) => [what, headsOf(script), unreadableIn(script)])).toEqual(
      rows.map(([what, , heads]) => [what, heads, []]),
    );
  });

  test('a shell reads the text of -c as a script, and the file that it runs starts no program; eval reads its words as a script (planted control)', () => {
    const rows: [string, string, string[]][] = [
      ['sh -c', "sh -c 'a b'", ['sh', 'a']],
      ['dash, zsh and ksh', 'dash -c a; zsh -c b; ksh -c c', ['dash', 'a', 'zsh', 'b', 'ksh', 'c']],
      [
        'a cluster that ends in c, and the parameters after the text',
        "bash -ec 'a; b' c d",
        ['bash', 'a', 'b'],
      ],
      // `-c` takes no value of its own: bash and dash read the letters after it as options and take the text from the first plain
      // word after the options.
      ['letters after c in its word', "bash -ce 'a; b'", ['bash', 'a', 'b']],
      ['two letters after c', "sh -cex 'a'", ['sh', 'a']],
      ['letters after c, then the parameters after the text', "sh -cx 'a' b c", ['sh', 'a']],
      ['c, an option word, then the text', "bash -c -e 'a b'", ['bash', 'a']],
      ['c, an option with a value, then the text', "bash -c -o pipefail 'a'", ['bash', 'a']],
      ['c before an option with a value in its word', "bash -co pipefail 'a'", ['bash', 'a']],
      ['c, two dashes, then the text', "bash -c -- 'a'", ['bash', 'a']],
      ['c with no text starts nothing', 'bash -c', ['bash']],
      ['a c that stands after the script file is a parameter', 'bash file -c a', ['bash']],
      ['an option with a value, then -c', "bash -o pipefail -c 'a'", ['bash', 'a']],
      ['long options with no value', "bash --noprofile --norc -c 'a'", ['bash', 'a']],
      ['a long option with a value', "bash --rcfile f -c 'a'", ['bash', 'a']],
      ['a shell behind a wrapper', "sudo -u me bash -c 'a'", ['sudo', 'started:bash', 'a']],
      ['a shell that find starts', "find . -exec sh -c 'a {}' _ {} +", ['find', 'started:sh', 'a']],
      ['a script file and its parameters', 'sh file x', ['sh']],
      ['a script file by its path', 'bash ./a.sh b', ['bash']],
      ['a script file named by a variable', 'sh "${HOME}/uv-install.sh"', ['sh']],
      ['the options before a script file', 'bash -e -x file', ['bash']],
      ['eval with one word', "eval 'a b'", ['eval', 'a']],
      ['eval with several words', 'eval a b', ['eval', 'a']],
      ['eval after two dashes', 'eval -- a', ['eval', 'a']],
      ['eval ends where its command ends', 'eval a; b', ['eval', 'a', 'b']],
      ['eval in a substitution', 'x=$(eval a)', ['eval', 'a']],
      ['eval of a substitution', 'eval "$(a)"', ['eval', 'a', '$']],
    ];
    // The whole table is compared at once, so that a failure shows every row that differs and not only the first.
    expect(rows.map(([what, script]) => [what, headsOf(script), unreadableIn(script)])).toEqual(
      rows.map(([what, , heads]) => [what, heads, []]),
    );
  });

  test('every program that starts another by a grammar that the reader does not follow is reported, and a word that only holds its name is none (planted control)', () => {
    const names = [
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
    ];
    // The list of the reader is the list of this table, so that a program that leaves the list fails here.
    expect([...UNFOLLOWED_WRAPPERS].sort()).toEqual([...names].sort());
    expect(names.map((name) => [name, unreadableIn(`${name} x`)])).toEqual(
      names.map((name) => [name, [`${name}, which this reader does not follow`]]),
    );
    expect(names.map((name) => [name, unreadableIn(`sudo ${name} x`)])).toEqual(
      names.map((name) => [name, [`${name}, which this reader does not follow`]]),
    );
    expect(unreadableIn(`echo ${names.join(' ')}`)).toEqual([]);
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
