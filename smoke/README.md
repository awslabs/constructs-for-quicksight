# Smoke programs

`@cfq/smoke` is a private yarn workspace. It holds one small program per language that builds the
same dashboard through that language's generated package: `typescript/`, `python/`, `java/`,
`dotnet/` and `go/`. The dashboard has two sheets, a KPI, a table, a parameter and a calculated
field. Each program also parses an expression back, matches a formula file name and provokes one
known error, so the jsii bindings are exercised for more than construction. Each writes its result
to `out/<lang>/definition.json`.

`compare.ts` is the judge. It compares every output with the committed golden
`expected/definition.json` after sorting object keys, and reports the JSON pointer of the first
difference. `null` and an absent member differ, and `1` and `"1"` differ. It also scans the text of
an output for `\uXXXX` escapes of non-ASCII characters, because a parsed compare reads an escape and
the raw character as one value and only the bytes tell a writer that escapes from one that does
not. With `--expect-five` it also demands exactly five outputs, so a missing language fails the
compare instead of passing it. A mistyped flag or an empty file list is refused by name.

The golden is produced by the TypeScript program, never written by hand. After a deliberate change
to the dashboard, change all five programs and rewrite the golden with `seed-golden`.

All five programs share one output discipline. Each removes its stale outputs first, then runs the
error probe before it writes anything, and only then writes `definition.json` and the error file. A
run that fails therefore leaves no output behind, so `compare:all` can never pass on files left over
from an earlier run. A static test (`tests/output-discipline.test.ts`) checks that order in every
program.

## Commands

Run these from the repository root after `yarn build`. The Python, Java, .NET and Go programs need
the generated packages from `yarn pacmak` and their own toolchains.

```sh
yarn workspace @cfq/smoke run test
yarn workspace @cfq/smoke run smoke:typescript
yarn workspace @cfq/smoke run compare -- out/typescript/definition.json
yarn workspace @cfq/smoke run smoke:python
yarn workspace @cfq/smoke run smoke:java
yarn workspace @cfq/smoke run smoke:dotnet
yarn workspace @cfq/smoke run smoke:go
yarn workspace @cfq/smoke run compare:all
yarn workspace @cfq/smoke run seed-golden
```

`smoke:all` runs the five programs and then `compare:all`.

## In CI

The pipeline has one job per language (`smoke-typescript`, `smoke-python`, `smoke-java`,
`smoke-dotnet` and `smoke-go`), each of which writes its output as an artifact, and a
`smoke-compare` job that runs `compare:all` over the five. [RELEASE.md](../RELEASE.md) lists the
five jobs and `smoke-compare` being green on the release commit as the first check before any
publish.
