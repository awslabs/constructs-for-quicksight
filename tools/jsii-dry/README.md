# @cfq/dry

A jsii dry compile fixture for the `@cfq/core` public API. `src/index.ts` declares classes, interfaces, enums
and structs with bodies that throw, and small stubs of the generated model types they refer to. Most of its
declarations follow core's hand-written public types by name, but it is not a mirror of core and differs in
detail: it declares an `ImportMode` enum and a `QsVisualProps` struct that core does not have, and its
`DataSetProps.importMode` is a required `ImportMode` where core's is an optional string. It does not declare
every public type of `@cfq/core`: the types it leaves out are compiled by
`packages/core`'s own jsii build, as are the generated model and `@cfq/cdk`. `src/errors.ts` holds the
TypeScript-only error classes, which jsii must never see, so the index does not export them. The stub is
compiled with the same jsii and TypeScript pins as `packages/core`. Nothing here is an implementation. The stub is a hand-kept compile shim, not generated output, and the tracked logs are summaries of the last dry run.

## What it checks

jsii refuses what some target language cannot express, such as a public class that extends `Error`, a member
named `build`, or a member named with a reserved word. The CI job `jsii-dry` runs the compile with warnings
as errors on every pipeline and fails if `git status --porcelain` is not empty under `tools/jsii-dry` after
the compile, which means a changed tracked file or a new untracked one. A declaration in the stub that a
target language cannot express therefore fails without waiting for a full core build. The check covers only
the types the stub lists: when you want the dry compile to cover another public type of `@cfq/core`, add its
declaration to `src/index.ts`, and when a listed declaration changes in a way jsii can see, update it.

`jsii-run1.log` is the output of a compile that fails. It is kept as an example of what jsii reports for a
public class that extends `Error`, members named `build` and reserved-word members. `jsii-run2.log` and
`jsii-run3.log` are clean compiles (0 errors, 0 warnings); `jsii-run3.log` also prints the target and lib the
run used.

The compile reads `tsconfig.jsii.json`, named by `jsii.tsconfig` in `package.json`, whose compiler options
mirror `packages/core/tsconfig.json` (ES2022 target and lib, `node16` module, the same strict set), so the dry
compile sees the language level `core` is held to. The one difference is `types`, which is empty here because
the stub installs neither the jest nor the node type packages.

## Run it

From the repository root (the stub is not a workspace, so the command names this directory):
`yarn --cwd tools/jsii-dry install --frozen-lockfile && yarn --cwd tools/jsii-dry jsii --fail-on-warnings`.
