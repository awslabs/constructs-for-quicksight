# Test the documentation's examples

A page of these docs shows commands to run, output to expect and TypeScript to copy. Three checks keep those examples true:

1. The static checks read every page and fail on a malformed marker, a fence with no language, a `cfq` command line the CLI would
   refuse, and an XML block that does not parse. On a command line the check is stricter than the CLI on extra arguments and more
   lenient on the values of options (see Commands and options).
2. The runner runs each page's shell blocks, in order, in an offline session with the built `cfq` on its `PATH`, and compares the
   blocks that show output with what the commands printed.
3. The TypeScript arm compiles each TypeScript block against the built packages.

The workflow [docs-examples.yml](../.github/workflows/docs-examples.yml) runs all three on every pull request and every push to
`main`. The code is in [docs-site/](../docs-site/): the parser and the static checks are in
[docs_checks.py](../docs-site/docs_checks.py), the runner is in [docs_runner.py](../docs-site/tests/docs_runner.py), and the
TypeScript arm is [ts_examples.py](../docs-site/ts_examples.py).

The pages checked are every Markdown file under `docs/` and the root `README.md`. The runner runs every page except the root
`README.md`, whose install block cannot carry a marker; the commands of that README are the ones the quickstart runs.

## How blocks are classified

A block is classified by the language on its opening fence.

| Fence language                                                    | What the checks do                                                                                                                                                    |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bash`, `sh`, `shell`, `console`, `shell-session`, `bash-session` | The runner runs the block with bash (`sh` for an `sh` block), unless it is marked `illustrative`. The `cfq` lines are checked against the CLI whether or not it runs. |
| `zsh`, `fish`, `powershell`, `pwsh`, `ps1`, `cmd`, `bat`          | Never run, because the runner executes bash on Linux. The block must be marked `illustrative`. The `cfq` lines are still checked.                                     |
| `typescript`, `ts`                                                | Compiled by the TypeScript arm, unless the block is marked `illustrative`.                                                                                            |
| `xml`                                                             | Must parse as XML, a block that `save-as` writes included. A fragment of sibling elements is accepted. A block marked `illustrative` is left out.                     |
| `text`                                                            | Not run. Directly after a block the runner runs and marked `output`, it is compared with that block's output; its `cfq` lines are not checked. Other `cfq` lines are. |
| Any other language, such as `gitignore`                           | Not run and not parsed. Lines that start with `cfq` are checked as commands.                                                                                          |
| None                                                              | An error, in a blockquote too. Name a language; `text` is for output and diagrams.                                                                                    |

A shell block with no marker runs, so a block that cannot run in a session needs a marker that says why.

## Markers

A marker is an HTML comment above a block's opening fence, either on the line directly above it or with one blank line between
the two. Prettier, which formats the docs, puts one blank line between a comment and a fence that follows it, so a marker that sat
directly above its fence would be moved away from it. A second blank line, or any text between the marker and the fence, is an
error, so a marker cannot drift onto another block when the text around it changes.

```text
<!-- doctest: <mode> [key=value | key="quoted value"]... -->
```

| Mode           | On                           | What it does                                                                                           |
| -------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------ |
| `run`          | shell blocks                 | Runs the block, with the keys below. An unmarked shell block runs the same way with no keys.           |
| `illustrative` | shell, TypeScript, XML       | Shows the block and leaves it out of the run, the compile or the parse. Needs `reason="..."`.          |
| `output`       | blocks of any other language | Marks the block as the output of the shell block directly above it, which must be one the runner runs. |
| none           | any block                    | With only `save-as=<path>`: the runner writes the block to that path in the page's project.            |

A reason says what stops the block, in words a reader can verify, such as `reason="calls AWS and needs credentials"` or
`reason="needs Maven"`. A placeholder (`todo`, `tbd`, `not runnable`) and a sentence of words that only say "this is an example"
are refused.

The keys of `run`:

| Key           | Value                            | Meaning                                                                                                                                                                              |
| ------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `expect-exit` | `0` to `255`, `nonzero` or `any` | The exit code the block must end with. The default is `0`. `nonzero` does not accept 126 or 127: those mean a command was not found. `any` needs an `output` sample after the block. |
| `timeout`     | seconds, `1` to `900`            | How long the block may run. The default is 300 seconds, a bound no run has measured yet.                                                                                             |
| `env`         | `env="A=1,B=2"`                  | Variables set for this block only.                                                                                                                                                   |
| `fixture`     | a directory name                 | The fixture this block runs in, a copy of `docs-site/tests/fixtures/<name>`; `project`, an empty directory, when none is named. See Sessions.                                        |
| `fresh`       | a bare word                      | Starts a new session: no files, directory or variables from the blocks above. Written alone: a value on it, as in `fresh=no`, is an error.                                           |
| `save-as`     | a relative path                  | Also writes the block to that path before it runs.                                                                                                                                   |

## Sessions

A page is one session unless a block starts another. Its blocks run in document order in one copy of a fixture project, and each
block is its own bash process. The files, the working directory and the variables a block leaves behind are there for the next
one. Blocks run under `set -a`, `set -e` and, where the shell has it, `pipefail`: a plain `FOO=bar` is exported, and the first
failing command ends a block, one in the middle of a pipeline included.

A new session starts at a block marked `fresh` and at a block whose fixture is not its session's. A block's fixture is the one its
`fixture=` names, or `project` when it names none, so a block with no `fixture=` that follows a block on another fixture starts a
new session in `project`. A page that stays in one fixture repeats `fixture=<name>` on every block of it.

The session is narrowed, not sandboxed:

- `HOME`, the XDG directories and `TMPDIR` are inside the session. `PATH` holds the session's own `bin` directory, the directory
  of the node that runs the tests, and the system's directories, never the rest of the invoking user's `PATH`.
- `cfq` on that `PATH` is a small script that runs the CLI built in the checkout (`packages/cli/lib/bin/cfq.js`), and says so
  when the checkout has not been built. The project directory has a `node_modules` link to the checkout's, so `cfq synth` finds
  `ts-node`, `typescript` and the built `@cfq/core`.
- Every proxy variable points at a local port that refuses connections, `npm`, `uv` and `pip` are told they are offline, and the
  AWS SDK reads no configuration file, no credential file and no instance metadata, so a block that reaches for AWS stops at
  credential resolution.

A program that opens a socket itself, ignoring the proxy variables, still reaches the network, and every block runs with the
invoking user's access to the rest of the filesystem. The runner is for pages whose commands are trusted, which is how CI runs it.
It is POSIX only.

## Saving a block as a file

`save-as=<path>` makes the runner write the block to `<path>` in the session's project before later blocks run. The quickstart
saves its app as `app.ts`, and `cfq synth app.ts` then runs it.

```text
<!-- doctest: save-as=app.ts -->
```

The path must stay inside the project: no absolute path, no `..`, no link on the way, and no directory at the end. A block marked
`illustrative` is not saved.

## Output samples

A `text` block marked `output` directly after a block the runner runs is a sample of that block's output. The runner fails the page
when a line of the sample is missing from the output. Both are normalized first:

- ANSI escapes are removed and box-drawing characters become spaces.
- Durations (`46ms`, `1.23s`), clock times and timestamps become one placeholder.
- The session's project directory reads as `.`, so a path under it reads as a relative path, and its `HOME` reads as `~`.
  In a sample, `/path/to` stands for the project directory: `3 resource(s) in /path/to/cfq.out` is compared as
  `3 resource(s) in cfq.out`.
- Runs of whitespace become one space, and blank lines are dropped.

Every line of the sample must then appear in the output, in order, as a whole word or words. A line of three dots matches any run
of lines, and three dots inside a line match any text there. The output may hold lines the sample does not show.

A sample directly after a block the runner does not run is an error, since nothing printed it. `expect-exit=any` passes whatever the
block exits with, so it is accepted only when a sample follows to check what the block did.

## Commands and options

Every `cfq` command line in a page is parsed against the command tree that [packages/cli/src/cli.ts](../packages/cli/src/cli.ts)
and the files of `packages/cli/src/commands` declare. The check reads that tree from the TypeScript sources (the `commander` chain
of each command), so it needs no build, and it stops with an error on a chain it does not understand, so a restructured CLI cannot
quietly shrink what is checked. It finds the line in a shell block, a console block, a code block in a quote or an indented block,
an inline code span, and the `cfq` lines of every block of another language, except a TypeScript or XML block, which holds code, and
an output sample, whose lines show what a command printed. It looks through `env`, `sudo`, `timeout`, `bash -c`, `$(...)`, `alias`,
`node <path>/cfq.js`, `npx`, `yarn` and `pnpm`.

It reports an unknown subcommand or option (with the closest known name), a missing argument, a missing required option, an option
without its value, and an extra argument. The CLI refuses the first four, and the check reads them as commander does: a word that
starts with a dash is an option, a negative number such as `-2` included, unless it follows `--`, and the program's own options,
`-V` and `-h` with their long forms, are read anywhere on the line, after a subcommand too. The check differs from the CLI in two
ways, both on purpose. It is stricter on an extra argument: commander 12, the version the CLI is built with, passes one by, and an
extra argument in an example is a mistake in the page, so the check reports it, after `--` and for `cfq help` as well. It is more
lenient on a value: an option takes the next word whatever it is, so `cfq synth app.ts --timeout 0`, which the CLI refuses for its
value, passes the check. A placeholder such as `<dir>` stands for any value. A line whose word after `cfq` ends in a colon, such
as the `cfq apply:` line in the quickstart, is a message the CLI prints, not a command, and is skipped.

A bare option in prose, such as `--assembly`, must be an option of some `cfq` command, or too unlike one to be a misspelling of it.
The docs name other programs' options bare, and the prose cannot say which program a name belongs to, so only a name that is close
to a `cfq` option and is not one is reported. Put the program in the span (`aws ... --cli-input-json`) to name another program's
option.

## TypeScript examples

A reader copies a TypeScript block into a project that has `@cfq/core` and `@cfq/cdk` installed. The arm does the same: it writes
each block that is not marked `illustrative` to its own file in a scratch project that links the checkout's `node_modules`, and
type-checks them together with the checkout's `tsc`, against the built `packages/core` and `packages/cdk`, with the settings of
[tsconfig.base.json](../tsconfig.base.json) (strict, `node16` modules) and six overrides, which `COMPILER_OVERRIDES` in
[ts_examples.py](../docs-site/ts_examples.py) lists: `noUnusedLocals` is off, since a block is an example; `moduleDetection` is
`force`, so every block is its own module and two blocks that both declare `const app` do not clash; `noEmit` is on, so the compile
writes nothing; and `declaration`, `sourceMap` and `noEmitOnError`, which the base turns on, are off. A diagnostic is reported as
the page and line of the block.

The arm compiles; it does not run the code. The quickstart's `cfq synth app.ts` runs the same app through `ts-node`. A block that
imports a file another block saves cannot be compiled alone, so it is marked `illustrative` with that as its reason.

## Run the checks locally

The static checks need only Python 3.9 or later:

<!-- doctest: illustrative reason="runs from the repository root, not from a session's project" -->

```sh
python3 docs-site/verify_docs.py
```

`--docs-root <dir>` checks another checkout's docs, and `--check <name>` runs one check. Exit status 0 means nothing was found, 1
means a finding, and 2 means the checks could not run.

The runner and the TypeScript arm need the packages built and `pytest` with `pytest-xdist` installed. The Python tools are pinned by
hash in [tools/docs-test-requirements.txt](../tools/docs-test-requirements.txt):

<!-- doctest: illustrative reason="runs from the repository root, installs from the network and builds the packages" -->

```sh
yarn install --frozen-lockfile
yarn build
uv venv .venv
uv pip install --python .venv --require-hashes --no-deps -r tools/docs-test-requirements.txt
.venv/bin/pytest docs-site/tests --run-integration -n 4
.venv/bin/python docs-site/ts_examples.py
```

Without `--run-integration`, pytest skips the tests that start a process and runs the tests of the static checks. `--docs-root <dir>`
runs another checkout's pages against this checkout's CLI. `ts_examples.py --list` names the blocks it would compile and stops.

## What a failure means

| Check        | Reported as                           | What to change                                                                                                      |
| ------------ | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `markers`    | `page.md:12: [markers] ...`           | The marker or the fence it governs: a missing language, an unknown key, a reason that says nothing, a stray sample. |
| `cli`        | `page.md:30: [cli] ...`               | The command line, or the CLI. The message names the command and the option or argument that does not exist.         |
| `xml`        | `page.md:48: [xml] ...`               | The XML in the block, at the line the parser stopped on.                                                            |
| `typescript` | `page.md:61: [typescript] TS2322 ...` | The TypeScript, or the package it calls. The code is the compiler's.                                                |
| the runner   | `page.md:12: bash block failed ...`   | The page: it names the line, the command, the exit code it got and expected, and the end of the output.             |

A block that fails after an earlier failure on its page may follow from it, since later blocks run in the state the earlier ones left.

## Limits

- The default timeout of 300 seconds was chosen before any run measured the slowest block (`cfq synth` compiles TypeScript through
  `ts-node`). Give a slow block `timeout=`, and move the default once CI has a measurement.
- A block that needs AWS cannot run: the quickstart's `cfq plan` and `cfq apply` are marked `illustrative`. Their command lines
  are still checked, and the CLI's own tests cover what they do.
- The XML check reads well-formedness only. It does not know a Maven or NuGet schema.
- A fence inside a blockquote takes no marker, so the checks read its language, whether it closes, its XML and its `cfq` lines and
  nothing more: the runner does not run it and the TypeScript arm does not compile it. It ends at its closing line or where its
  quote ends.
- The command check reads the shape of a line, not the values of its options: `cfq synth app.ts --timeout 0` passes it, and the
  CLI's own check of the value refuses it.
- The check of a bare option can miss a misspelling that is not close to any `cfq` option, by design.
- Other pages' links, anchors and navigation have their own owners: `test/docs-links.test.ts` checks every relative link and anchor
  of every tracked page, and the site build checks the navigation.
