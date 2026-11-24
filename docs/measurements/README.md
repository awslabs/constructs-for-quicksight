# Measurement records

A measurement record is the evidence behind a rule the public API reference does not state: a
DataPrep rule, a layout rule, a construct rule or an expression rule. Each `MEAS-<n>.md` answers
one question by sending a request to the QuickSight API in a sandbox account and reading the
response and, where the question is about the resulting schema, the `describe-data-set`
`OutputColumns`.

Why records and not comments: the simulator refuses anything with no public text behind it. A
record is the one artifact that lets a refusal be lifted, and it is reviewable: the exact request,
the exact response, the date. When the service changes, re-running the request shows the drift.

## Record format

File `MEAS-<n>.md`, sections in this order:

1. `## Question`: one sentence; the rule id(s) that depend on it, with repo-relative paths (for
   example `packages/core/src/dataprep/v2/rules/cast.ts`).
2. `## Request`: the operation (`create-data-set`, `update-data-set`, `describe-data-set`,
   `describe-ingestion` or `create-dashboard`) and the JSON body, verbatim, with the account id
   written as `123456789012`, every ARN's account id the same, and ids as sent. The body is also
   kept at `requests/MEAS-<n>.request.json` (see "Request files").
3. `## Response`: the JSON response verbatim with the same redactions; for an error, the full error
   body (`Message`, `RequestId`); for a schema question, the `OutputColumns` array from
   `describe-data-set`; for a question about rows (a row count after ingestion, or a format the
   service only checks while loading data), the `RowInfo` and `ErrorInfo` of `describe-ingestion`
   for the ingestion that followed the create, read after it reaches `COMPLETED` or `FAILED`. A
   `create-data-set` that returns 201 says the definition was accepted, not that the data loaded;
   a record never marks such a question ACCEPTED from the create response alone.
4. `## Date and region`: the UTC date and the region, copied from a `date -u` read and the
   `--region` used.
5. `## Conclusion`: the rule as the simulator now encodes it, one sentence per sub-question, each
   marked ACCEPTED or REJECTED with the response line that shows it. A sub-question the request
   did not reach is marked NOT MEASURED, with the reason.

## Request files

`requests/MEAS-<n>.request.json` holds the exact bodies, in one of three shapes:

- A question with no letters and one form keeps one JSON object.
- A lettered question keeps a top-level array, one object per letter, each carrying a `letter`
  key. A letter is a lowercase letter, optionally followed by digits (`b1`, `c2`: sub-questions of
  one lettered item that need their own request, such as one value of a list or a control case) or
  by a hyphenated word (`a-string`).
- A letter asked in both DataPrep forms has two objects, each also carrying a `form` key (`v2` for
  `LogicalTableMap`, `v3` for `DataPrepConfiguration`). A question with no letters that is asked
  in both forms is an array of two objects carrying `form` and no `letter`.

Whoever sends a body strips the `letter` and `form` keys first; the service does not know them. A
letter and form pair appears once per file.

A letter whose result depends on a second variable gets a control letter that differs from it in
exactly one respect (the same body with the one change that is supposed to be accepted), so a
rejection can be pinned on the variable under test. The control is named for its letter with a
digit (`h` and `h1`).

## Rules for running a request

- Sandbox account only; never a production data set. Every data set, dashboard and ingestion
  created is deleted in the same run, and the deletions are noted at the end of the record.
  A dashboard left behind makes the next run of the same id fail with `ResourceExistsException`
  instead of measuring anything.
- Prerequisites, created once before the first request and not removed by the cleanup above: a
  data source `datasource/sandbox` (every body names it) and a data set `dataset/sandbox` (the
  dashboard bodies name it). Both live in the sandbox account and use the placeholder account id
  in the bodies.
- A client-side `ParamValidationError` has no `RequestId`: the service was never asked. Record the
  sub-question as NOT MEASURED, never as REJECTED. For the probes that send an empty list or an
  empty object where the model gives a minimum length or a required member (an empty
  `FilterOperations`, an empty `GroupByColumnNames`), run with `parameter_validation = false` in
  the sandbox profile of the AWS config so the request reaches the service.
- Nothing in a record names an internal host, component, ticket or account; the scrub check runs on
  this directory.
- One question per record. A request that answers two sub-questions is split into two records or
  the sub-questions are lettered inside one record with one request each.
- A record whose measurement is filled in (its `## Date and region` holds a date) is never edited.
  A placeholder that reads `UNMEASURED` there is edited when the measurement is run. A
  re-measurement is a new record named `MEAS-<n>.r2.md` (then `.r3`), never a letter suffix, and
  the index gets a row `MEAS-<n>.r2` beside the original row. The newest record is the one with the
  highest `r` number; the request body stays the one at `requests/MEAS-<n>.request.json`.

## Citing a question

A rule, a comment or a doc that leans on a question names its status in the index's own words, so
a reader can tell what the service has been asked from what is hoped:

- `measured (MEAS-<n>)` for a `recorded` row, and for a cell a `partial` row did measure;
- `requested (MEAS-<n>)` for an `open` row whose request body is written but not yet sent;
- `docs reading (MEAS-<n>)` for a rule that rests on the public documentation while the request
  waits, or for a cell a `partial` row did not reach.

A sub-question letter belongs inside the parentheses (`measured (MEAS-10d)`), and a
re-measurement row is cited by its own id (`measured (MEAS-3.r2)`). Three other forms may carry an
id without a status word: a conditional clause (`until MEAS-<n> records ...`), a quoted string
constant that names the row, and a path to a record file.

Wording that states a result for an open row (a "confirmed by" or "measured" claim, or a verb of
record after the id) overstates it. A test in `packages/core`
(`test/rules/measurement-records.test.ts`) fails on those phrases, on a status word the index row
does not allow, and on any `MEAS-<n>` in `packages/core/src` or `docs/rules.md` that is cited in
none of the forms above.

## Index

`MEAS-INDEX.md` lists every question with its status (`open` until the record exists, then
`recorded`, or `partial` when the Conclusion holds a `NOT MEASURED` line for a cell the bodies did
not reach) and the rule files that cite it, as repo-relative paths. Ids are allocated in
`MEAS-INDEX.md` in order; a change that needs a new question appends the next free id there and its
request body under `requests/` in one commit. A test in `packages/core` fails when:

- an index line that starts with `| MEAS-` does not parse as a row;
- an id cited in `packages/core/src` (any directory under it) is missing from the index;
- a `recorded` or `partial` row has no file or a file missing a section, an open row's file does
  not read `UNMEASURED`, or a row has no request body;
- a record's answer line in the Response names no service RequestId, a sub-question lettered in the
  index has no Conclusion line that leads with its letter and states a verdict, a `partial` row has
  no `NOT MEASURED` line in its Conclusion, or a `recorded` row has one;
- a request body under `requests/` has no index row, is not valid JSON, or breaks the shape rules
  above;
- a file under this directory holds a twelve-digit number that is not one of the documentation
  placeholder account ids listed in `scripts/scrub-check.sh`.
