# Validated runs

End-to-end runs of this repository against a sandbox QuickSight account. Every figure below was
measured on the run it is listed under; nothing is estimated. The account is a sandbox account and
is not named. Every resource a run created was deleted and read back absent.

Each table lists the command as the documentation gives it. The measurement program's cell sends the
committed request bodies under [measurements/requests](measurements/requests) and has no single
command. A table heads each tip, and every row of a table carries the tip named in the line above it.

Run environment: Linux host (Amazon Linux 2023), Node v22.22.3, yarn 1.22.22, aws-cdk CLI 2.1148.0
on the two runs of 2026-11-06 and 2.1147.0 on the earlier runs, against CDK bootstrap version 30,
aws-cdk-lib 2.156.0, constructs 10.0.0, jsii 5.9.56, region us-east-1.

## Run on fcd4dc91 (2026-11-06)

Tip `fcd4dc9156894d9c50ca41145a937358c1a35843`, run on 2026-11-06. The seven cells, including a
setup cell and a re-send cell that the table does not list, took 10 min 46 s of wall clock. Every
answer the service gave on this run equals the answer it gave on the run of
`9816680b7db1b7548d35c2d3868ee71f6030d025`, which is listed below.

| date       | region    | tip                                      | cell                | command as documented                                                         | result        | wall time    |
| ---------- | --------- | ---------------------------------------- | ------------------- | ----------------------------------------------------------------------------- | ------------- | ------------ |
| 2026-11-06 | us-east-1 | fcd4dc9156894d9c50ca41145a937358c1a35843 | build               | `yarn install --frozen-lockfile`, `yarn build`                                | pass          | 54 s         |
| 2026-11-06 | us-east-1 | fcd4dc9156894d9c50ca41145a937358c1a35843 | integration arm     | `packages/cli/tests/integration/apply.test.ts` with `CFQ_INTEGRATION_ACCOUNT` | pass          | 23.4 s       |
| 2026-11-06 | us-east-1 | fcd4dc9156894d9c50ca41145a937358c1a35843 | quickstart          | `cfq synth`, `validate`, `plan`, `apply` as in quickstart.md                  | pass          | 14 s (apply) |
| 2026-11-06 | us-east-1 | fcd4dc9156894d9c50ca41145a937358c1a35843 | CDK route           | `cdk synth`, `cdk deploy`, `cdk destroy` on the committed fixture             | pass          | 71 s         |
| 2026-11-06 | us-east-1 | fcd4dc9156894d9c50ca41145a937358c1a35843 | measurement program | the committed request bodies                                                  | pass as a run | 7 min 05 s   |

### Build on fcd4dc91

`yarn install --frozen-lockfile` took 26 s and `yarn build` 27 s. jsii reported 0 errors and 0
warnings for both libraries. `cfq --help` and `cfq synth --help` both exited 0.

### Integration arm on fcd4dc91

`packages/cli/tests/integration/apply.test.ts`: 3 tests passed in 23.4 s. The test printed
`OBSERVED update-dashboard version 2 status CREATION_SUCCESSFUL in us-east-1 on 2026-11-06`. The
tag read-back and the three prefix lists after the test were empty.

### Quickstart on fcd4dc91

[quickstart.md](quickstart.md) was run as written, with the account, the user name and one
analysis edited for the sandbox, and with the `--plan-sha256` pin that its Apply step documents.

- `cfq plan` listed 4 create steps: data source, data set, analysis, dashboard.
- `cfq apply` took 14 s. Every step succeeded and dashboard version 1 ended in `CREATION_SUCCESSFUL`.
- A second `plan` and `apply` ran 7 update steps in 10 s, including
  `update-dashboard-published-version`. Dashboard version 2 ended in `CREATION_SUCCESSFUL`.
- `cfq plan --emit-inputs cfq.out/inputs` wrote 7 step files, a README.md and a .gitignore.
- The four resources were deleted with `aws quicksight delete-*`; each describe then returned
  `ResourceNotFoundException`.

### CDK route on fcd4dc91

The committed fixture holds one `AWS::QuickSight::DataSource`. `cdk synth` took 4 s. `cdk deploy`
reached `CREATE_COMPLETE` (deployment time 25.65 s, total 35.56 s) and `cdk destroy` reached
`DELETE_COMPLETE` in 24 s. The stack and the data source read back absent.

### Measurement program on fcd4dc91

The committed request bodies were sent with the AWS SDK for JavaScript v3: 100 sends, 34 accepted,
65 rejected and 1 not measured. Not measured: MEAS-7 (a) for DataPrep v3 answered HTTP 500 twice.
Every one of the 100 sends has a counterpart on the run of `9816680b7db1b7548d35c2d3868ee71f6030d025`,
and every one matched in outcome, error name, HTTP status and normalized service message. The
MEAS-17 request and its committed control were both accepted. The ingestion of MEAS-8 (c) completed
in 299 s, against 490 s on the previous run; the answers were the same. The 15 re-sends of the
retry cell matched the previous run row for row. MEAS-16 could not be measured because the twelve
committed bodies are refused before its question is reached. The MEAS-16 row stays open. See
[measurements/MEAS-INDEX.md](measurements/MEAS-INDEX.md).

## Run on 9816680b (2026-11-06)

Tip `9816680b7db1b7548d35c2d3868ee71f6030d025`, run on 2026-11-06. The seven cells, including a
setup cell and a re-send cell that the table does not list, took 14 min 27 s of wall clock. Every
answer the service gave on this run equals the answer it gave on the run of
`2ae84358d27fff155088ef7c870a2c9bf429fca2`, which is listed below.

| date       | region    | tip                                      | cell                | command as documented                                                         | result        | wall time    |
| ---------- | --------- | ---------------------------------------- | ------------------- | ----------------------------------------------------------------------------- | ------------- | ------------ |
| 2026-11-06 | us-east-1 | 9816680b7db1b7548d35c2d3868ee71f6030d025 | build               | `yarn install --frozen-lockfile`, `yarn build`                                | pass          | 53 s         |
| 2026-11-06 | us-east-1 | 9816680b7db1b7548d35c2d3868ee71f6030d025 | integration arm     | `packages/cli/tests/integration/apply.test.ts` with `CFQ_INTEGRATION_ACCOUNT` | pass          | 76.4 s       |
| 2026-11-06 | us-east-1 | 9816680b7db1b7548d35c2d3868ee71f6030d025 | quickstart          | `cfq synth`, `validate`, `plan`, `apply` as in quickstart.md                  | pass          | 11 s (apply) |
| 2026-11-06 | us-east-1 | 9816680b7db1b7548d35c2d3868ee71f6030d025 | CDK route           | `cdk synth`, `cdk deploy`, `cdk destroy` on the committed fixture             | pass          | 70 s         |
| 2026-11-06 | us-east-1 | 9816680b7db1b7548d35c2d3868ee71f6030d025 | measurement program | the committed request bodies                                                  | pass as a run | 10 min 19 s  |

### Build on 9816680b

`yarn install --frozen-lockfile` took 25 s and `yarn build` 27 s. jsii reported 0 errors and 0
warnings for both libraries. `cfq synth --help` lists `--timeout <seconds>`.

### Integration arm on 9816680b

`packages/cli/tests/integration/apply.test.ts`: 3 tests passed in 76.4 s. The create and update
case took 29,549 ms, the idempotent third pass 43,715 ms and the offline synth case 1,168 ms. The
idempotent pass took longer than on the previous run (12,032 ms) with the same three outcomes; the
measurement program was running in the same account at the time, and the difference was not
separated further. The test printed `OBSERVED update-dashboard version 2 status
CREATION_SUCCESSFUL in us-east-1 on 2026-11-06`. The tag read-back and the three prefix lists after
the test were empty.

### Quickstart on 9816680b

[quickstart.md](quickstart.md) was run as written, with the account, the user name and one
analysis edited for the sandbox, and with the `--plan-sha256` pin that its Apply step documents.

- `cfq synth` took 1 s and wrote 4 resources. `cfq validate` reported 0 findings and 0 errors.
- `cfq plan` listed 4 create steps: data source, data set, analysis, dashboard.
- `cfq apply` took 11 s. Every step succeeded and dashboard version 1 ended in `CREATION_SUCCESSFUL`.
- A second `plan` and `apply` ran 7 update steps in 11 s, including
  `update-dashboard-published-version`. Dashboard version 2 ended in `CREATION_SUCCESSFUL` and
  `PublishedVersionNumber` was 2.
- `cfq plan --emit-inputs cfq.out/inputs` wrote 7 step files, a README.md and a .gitignore.
  The flag is documented in the [CLI README](../packages/cli/README.md), not in quickstart.md.
- The four resources were deleted with `aws quicksight delete-*`; each describe then returned
  `ResourceNotFoundException`.

### CDK route on 9816680b

The committed fixture holds one `AWS::QuickSight::DataSource`. `cdk synth` took 4 s. `cdk deploy`
reached `CREATE_COMPLETE` (deployment time 25.65 s, total 35.43 s) and `cdk destroy` reached
`DELETE_COMPLETE` in 24 s. The stack and the data source read back absent.

### Measurement program on 9816680b

The 17 request files, 103 committed bodies in all, were sent with the AWS SDK for JavaScript v3: 100
sends, 34 accepted, 65 rejected and 1 not measured. Not measured: MEAS-7 (a) for DataPrep v3
answered HTTP 500 twice. Every one of the 100 sends has a counterpart on the run of `2ae84358`, and
every one matched in outcome, error name, HTTP status and normalized service message. MEAS-15 (a),
(b) and (c) were all rejected with `CONTEXTUAL_INVALID_ARGUMENT_TYPE`. The MEAS-17 request and its
committed control were both accepted. The ingestion of MEAS-8 (c) completed in 490 s, against 176 s
on the previous run; the answers were the same. MEAS-16 could not be measured because the twelve
committed bodies are refused before its question is reached; a re-send with the control member
names corrected was refused for every filter kind in both validation modes. The MEAS-16 row stays
open. See [measurements/MEAS-INDEX.md](measurements/MEAS-INDEX.md).

## Run on 2ae84358 (2026-11-05)

Tip `2ae84358d27fff155088ef7c870a2c9bf429fca2`, run on 2026-11-05. The seven cells, including a
setup cell and a re-send cell that the table does not list, took 7 min 55 s of wall clock. Every
answer the service gave on this run equals the answer it gave on the run of
`b970b73c775da7636b5d54c1729008adb40017b2`, which is listed below. One request body is new at this
tip, the committed MEAS-17 control, and it was accepted.

| date       | region    | tip                                      | cell                | command as documented                                                         | result        | wall time    |
| ---------- | --------- | ---------------------------------------- | ------------------- | ----------------------------------------------------------------------------- | ------------- | ------------ |
| 2026-11-05 | us-east-1 | 2ae84358d27fff155088ef7c870a2c9bf429fca2 | build               | `yarn install --frozen-lockfile`, `yarn build`                                | pass          | 53 s         |
| 2026-11-05 | us-east-1 | 2ae84358d27fff155088ef7c870a2c9bf429fca2 | integration arm     | `packages/cli/tests/integration/apply.test.ts` with `CFQ_INTEGRATION_ACCOUNT` | pass          | 57.4 s       |
| 2026-11-05 | us-east-1 | 2ae84358d27fff155088ef7c870a2c9bf429fca2 | quickstart          | `cfq synth`, `validate`, `plan`, `apply` as in quickstart.md                  | pass          | 11 s (apply) |
| 2026-11-05 | us-east-1 | 2ae84358d27fff155088ef7c870a2c9bf429fca2 | CDK route           | `cdk synth`, `cdk deploy`, `cdk destroy` on the committed fixture             | pass          | 72 s         |
| 2026-11-05 | us-east-1 | 2ae84358d27fff155088ef7c870a2c9bf429fca2 | measurement program | the committed request bodies                                                  | pass as a run | 5 min 0 s    |

### Build on 2ae84358

`yarn install --frozen-lockfile` took 26 s and `yarn build` 25 s. jsii reported 0 errors and 0
warnings for both libraries. `cfq synth --help` lists `--timeout <seconds>`.

### Integration arm on 2ae84358

`packages/cli/tests/integration/apply.test.ts`: 3 tests passed in 57.4 s. The create and update
case took 42,184 ms, the idempotent third pass 12,032 ms and the offline synth case 1,176 ms. The
create and update case took longer than on the previous run (15,605 ms) with the same three
outcomes; the measurement program was running in the same account at the time, and the difference
was not separated further. The test printed `OBSERVED update-dashboard version 2 status
CREATION_SUCCESSFUL in us-east-1 on 2026-11-05`. The tag read-back and the three prefix lists after
the test were empty.

### Quickstart on 2ae84358

[quickstart.md](quickstart.md) was run as written, with the account, the user name and one
analysis edited for the sandbox.

- `cfq synth` took 1 s and wrote 4 resources. `cfq validate` reported 0 findings and 0 errors.
- `cfq plan` listed 4 create steps: data source, data set, analysis, dashboard.
- `cfq apply` took 11 s. Every step succeeded and dashboard version 1 ended in `CREATION_SUCCESSFUL`.
- A second `plan` and `apply` ran 7 update steps in 15 s, including
  `update-dashboard-published-version`. Dashboard version 2 ended in `CREATION_SUCCESSFUL` and
  `PublishedVersionNumber` was 2.
- `cfq plan --emit-inputs cfq.out/inputs` wrote 7 step files, a README.md and a .gitignore.
  The flag is documented in the [CLI README](../packages/cli/README.md), not in quickstart.md.
- The four resources were deleted with `aws quicksight delete-*`; each describe then returned
  `ResourceNotFoundException`.

### CDK route on 2ae84358

The committed fixture holds one `AWS::QuickSight::DataSource`. `cdk synth` took 5 s. `cdk deploy`
reached `CREATE_COMPLETE` (deployment time 25.7 s, total 35.73 s) and `cdk destroy` reached
`DELETE_COMPLETE` in 25 s. The stack and the data source read back absent.

### Measurement program on 2ae84358

The 17 request files, 103 committed bodies in all, were sent with the AWS SDK for JavaScript v3: 100
sends, 34 accepted, 65 rejected and 1 not measured. Not measured: MEAS-7 (a) for DataPrep v3
answered HTTP 500 twice. Of the 100 sends, 99 have a counterpart on the run of `b970b73c`, and
every one of them matched in outcome, error name, HTTP status and normalized service message. The
100th is the committed MEAS-17 control, whose recipe differs from the first only in having distinct
aliases; it was accepted too. MEAS-15 (a), (b) and (c) were all rejected with
`CONTEXTUAL_INVALID_ARGUMENT_TYPE`. MEAS-16 could not be measured because the twelve committed
bodies are refused before its question is reached; a re-send with the control member names
corrected was refused for every filter kind in both validation modes. The MEAS-16 row stays open.
See [measurements/MEAS-INDEX.md](measurements/MEAS-INDEX.md).

## Run on b970b73c (2026-11-05)

Tip `b970b73c775da7636b5d54c1729008adb40017b2`, run on 2026-11-05. The seven cells, including a
setup cell and a re-send cell that the table does not list, took 8 min 9 s of wall clock. Every
answer the service gave on this run equals the answer it gave on the run of
`4b5bb12f8c34a3225802ace77d2f16fa8537bce6`, which is listed below.

| date       | region    | tip                                      | cell                | command as documented                                                         | result        | wall time    |
| ---------- | --------- | ---------------------------------------- | ------------------- | ----------------------------------------------------------------------------- | ------------- | ------------ |
| 2026-11-05 | us-east-1 | b970b73c775da7636b5d54c1729008adb40017b2 | build               | `yarn install --frozen-lockfile`, `yarn build`                                | pass          | 54 s         |
| 2026-11-05 | us-east-1 | b970b73c775da7636b5d54c1729008adb40017b2 | integration arm     | `packages/cli/tests/integration/apply.test.ts` with `CFQ_INTEGRATION_ACCOUNT` | pass          | 32.3 s       |
| 2026-11-05 | us-east-1 | b970b73c775da7636b5d54c1729008adb40017b2 | quickstart          | `cfq synth`, `validate`, `plan`, `apply` as in quickstart.md                  | pass          | 10 s (apply) |
| 2026-11-05 | us-east-1 | b970b73c775da7636b5d54c1729008adb40017b2 | CDK route           | `cdk synth`, `cdk deploy`, `cdk destroy` on the committed fixture             | pass          | 72 s         |
| 2026-11-05 | us-east-1 | b970b73c775da7636b5d54c1729008adb40017b2 | measurement program | the committed request bodies                                                  | pass as a run | 5 min 1 s    |

### Build on b970b73c

`yarn install --frozen-lockfile` took 25 s and `yarn build` 27 s. jsii reported 0 errors and 0
warnings for both libraries. `cfq synth --help` lists `--timeout <seconds>`.

### Integration arm on b970b73c

`packages/cli/tests/integration/apply.test.ts`: 3 tests passed in 32.3 s. The create and update
case took 15,605 ms, the idempotent third pass 13,334 ms and the offline synth case 1,182 ms. The
test printed `OBSERVED update-dashboard version 2 status CREATION_SUCCESSFUL in us-east-1 on
2026-11-05`. The tag read-back and the three prefix lists after the test were empty.

### Quickstart on b970b73c

[quickstart.md](quickstart.md) was run as written, with the account, the user name and one
analysis edited for the sandbox.

- `cfq synth` took 2 s and wrote 4 resources. `cfq validate` reported 0 findings and 0 errors.
- `cfq plan` listed 4 create steps: data source, data set, analysis, dashboard.
- `cfq apply` took 10 s. Every step succeeded and dashboard version 1 ended in `CREATION_SUCCESSFUL`.
- A second `plan` and `apply` ran 7 update steps in 16 s, including
  `update-dashboard-published-version`. Dashboard version 2 ended in `CREATION_SUCCESSFUL` and
  `PublishedVersionNumber` was 2.
- `cfq plan --emit-inputs cfq.out/inputs` wrote 7 step files, a README.md and a .gitignore.
  The flag is documented in the [CLI README](../packages/cli/README.md), not in quickstart.md.
- The four resources were deleted with `aws quicksight delete-*`; each describe then returned
  `ResourceNotFoundException`.

### CDK route on b970b73c

The committed fixture holds one `AWS::QuickSight::DataSource`. `cdk synth` took 5 s. `cdk deploy`
reached `CREATE_COMPLETE` (deployment time 25.69 s, total 35.51 s) and `cdk destroy` reached
`DELETE_COMPLETE` in 25 s. The stack and the data source read back absent.

### Measurement program on b970b73c

The 17 request files were sent with the AWS SDK for JavaScript v3: 99 sends, 33 accepted, 65
rejected and 1 not measured. Not measured: MEAS-7 (a) for DataPrep v3 answered HTTP 500 twice. Every
outcome, error name, HTTP status and normalized service message matched the run of `4b5bb12f`.
MEAS-15 (a), (b) and (c) were all rejected with `CONTEXTUAL_INVALID_ARGUMENT_TYPE`.
MEAS-17 was accepted. MEAS-16 could not be measured because the committed body is refused before
its question is reached; a re-send with the control member names corrected was refused for every
filter kind in both validation modes. The MEAS-16 row stays open. See
[measurements/MEAS-INDEX.md](measurements/MEAS-INDEX.md).

## Run on 4b5bb12f (2026-11-05)

Tip `4b5bb12f8c34a3225802ace77d2f16fa8537bce6`, run on 2026-11-05. The seven cells, including a
setup cell and a re-send cell that the table does not list, took 13 min 39 s of wall clock. Every
answer the service gave on this run equals the answer it gave on the run of
`75d87e70defc2b413fa9c68a6dc818447088b3b7`.

| date       | region    | tip                                      | cell                | command as documented                                                         | result        | wall time    |
| ---------- | --------- | ---------------------------------------- | ------------------- | ----------------------------------------------------------------------------- | ------------- | ------------ |
| 2026-11-05 | us-east-1 | 4b5bb12f8c34a3225802ace77d2f16fa8537bce6 | build               | `yarn install --frozen-lockfile`, `yarn build`                                | pass          | 53 s         |
| 2026-11-05 | us-east-1 | 4b5bb12f8c34a3225802ace77d2f16fa8537bce6 | integration arm     | `packages/cli/tests/integration/apply.test.ts` with `CFQ_INTEGRATION_ACCOUNT` | pass          | 32.0 s       |
| 2026-11-05 | us-east-1 | 4b5bb12f8c34a3225802ace77d2f16fa8537bce6 | quickstart          | `cfq synth`, `validate`, `plan`, `apply` as in quickstart.md                  | pass          | 14 s (apply) |
| 2026-11-05 | us-east-1 | 4b5bb12f8c34a3225802ace77d2f16fa8537bce6 | CDK route           | `cdk synth`, `cdk deploy`, `cdk destroy` on the committed fixture             | pass          | 72 s         |
| 2026-11-05 | us-east-1 | 4b5bb12f8c34a3225802ace77d2f16fa8537bce6 | measurement program | the committed request bodies                                                  | pass as a run | 7 min 37 s   |

### Build on 4b5bb12f

`yarn install --frozen-lockfile` took 25 s and `yarn build` 27 s. jsii reported 0 errors and 0
warnings for both libraries. `cfq synth --help` lists `--timeout <seconds>`. The Go module name is
`github.com/awslabs/constructs-for-quicksight-go`.

### Integration arm on 4b5bb12f

`packages/cli/tests/integration/apply.test.ts`: 3 tests passed in 31.954 s. The create and update
case took 20,445 ms, the idempotent third pass 8,217 ms and the offline synth case 1,143 ms. The
test printed `OBSERVED update-dashboard version 2 status CREATION_SUCCESSFUL in us-east-1 on
2026-11-05`. The tag read-back and the three prefix lists after the test were empty.

### Quickstart on 4b5bb12f

[quickstart.md](quickstart.md) was run as written, with the account, the user name and one
analysis edited for the sandbox.

- `cfq synth` took 1 s and wrote 4 resources. `cfq validate` reported 0 findings and 0 errors.
- `cfq plan` listed 4 create steps: data source, data set, analysis, dashboard.
- `cfq apply` took 14 s. Every step succeeded and dashboard version 1 ended in `CREATION_SUCCESSFUL`.
- A second `plan` and `apply` ran 7 update steps in 11 s, including
  `update-dashboard-published-version`. Dashboard version 2 ended in `CREATION_SUCCESSFUL` and
  `PublishedVersionNumber` was 2.
- `cfq plan --emit-inputs cfq.out/inputs` wrote 7 step files, a README.md and a .gitignore.
  The flag is documented in the [CLI README](../packages/cli/README.md), not in quickstart.md.
- The four resources were deleted with `aws quicksight delete-*`; each describe then returned
  `ResourceNotFoundException`.

### CDK route on 4b5bb12f

The committed fixture holds one `AWS::QuickSight::DataSource`. `cdk synth` took 5 s. `cdk deploy`
reached `CREATE_COMPLETE` (deployment time 25.65 s, total 35.6 s) and `cdk destroy` reached
`DELETE_COMPLETE` in 25 s. The stack and the data source read back absent.

### Measurement program on 4b5bb12f

The 17 request files were sent with the AWS SDK for JavaScript v3: 99 sends, 33 accepted, 65
rejected and 1 not measured. Not measured: MEAS-7 (a) for DataPrep v3 answered HTTP 500 twice. Every
outcome, error name, HTTP status and normalized service message matched the run of the previous
tip. MEAS-15 (a), (b) and (c) were all rejected with `CONTEXTUAL_INVALID_ARGUMENT_TYPE`. MEAS-17 was
accepted. MEAS-16 could not be measured because the committed body is refused before its question
is reached; a re-send with the control member names corrected was refused for every filter kind in
both validation modes, so a re-cut body also needs a definition on which the service admits a
default filter control. The records of MEAS-15, MEAS-16 and MEAS-17 hold these answers; see
[measurements/MEAS-INDEX.md](measurements/MEAS-INDEX.md). The MEAS-16 row stays open.

## Run on 75d87e70 (2026-11-04)

Tip `75d87e70defc2b413fa9c68a6dc818447088b3b7`, run on 2026-11-04. The cells, including a setup
cell and a re-send cell that the table does not list, took 19 min 9 s of wall clock.

| date       | region    | tip                                      | cell                | command as documented                                                         | result        | wall time    |
| ---------- | --------- | ---------------------------------------- | ------------------- | ----------------------------------------------------------------------------- | ------------- | ------------ |
| 2026-11-04 | us-east-1 | 75d87e70defc2b413fa9c68a6dc818447088b3b7 | build               | `yarn install --frozen-lockfile`, `yarn build`                                | pass          | 57 s         |
| 2026-11-04 | us-east-1 | 75d87e70defc2b413fa9c68a6dc818447088b3b7 | integration arm     | `packages/cli/tests/integration/apply.test.ts` with `CFQ_INTEGRATION_ACCOUNT` | pass          | 28.3 s       |
| 2026-11-04 | us-east-1 | 75d87e70defc2b413fa9c68a6dc818447088b3b7 | quickstart          | `cfq synth`, `validate`, `plan`, `apply` as in quickstart.md                  | pass          | 11 s (apply) |
| 2026-11-04 | us-east-1 | 75d87e70defc2b413fa9c68a6dc818447088b3b7 | CDK route           | `cdk synth`, `cdk deploy`, `cdk destroy` on the committed fixture             | pass          | 72 s         |
| 2026-11-04 | us-east-1 | 75d87e70defc2b413fa9c68a6dc818447088b3b7 | measurement program | the committed request bodies                                                  | pass as a run | 9 min 21 s   |

### Build on 75d87e70

`yarn install --frozen-lockfile` took 26 s and `yarn build` 30 s. jsii reported 0 errors and 0
warnings for both libraries. `cfq synth --help` lists `--timeout <seconds>`.

### Integration arm on 75d87e70

`packages/cli/tests/integration/apply.test.ts`: 3 tests passed in 28.3 s. The create and update
case took 16,718 ms, the idempotent third pass 8,471 ms and the offline synth case 1,266 ms. The
test printed `OBSERVED update-dashboard version 2 status CREATION_SUCCESSFUL in us-east-1 on
2026-11-04`. Versions 1, 2 and 3 all ended in `CREATION_SUCCESSFUL`, and versions 2 then 3 were
published. The same status was seen on 2026-11-03, on two earlier tips.

### Quickstart on 75d87e70

[quickstart.md](quickstart.md) was run as written, with the account, the user name and one
analysis edited for the sandbox.

- `cfq synth` took 1 s and wrote 4 resources. `cfq validate` reported 0 findings and 0 errors.
- `cfq plan` listed 4 create steps: data source, data set, analysis, dashboard.
- `cfq apply` took 11 s. Every step succeeded and dashboard version 1 ended in `CREATION_SUCCESSFUL`.
- A second `plan` and `apply` ran 7 update steps in 12 s, including
  `update-dashboard-published-version`. Dashboard version 2 ended in `CREATION_SUCCESSFUL` and
  `PublishedVersionNumber` was 2.
- `cfq plan --emit-inputs cfq.out/inputs` wrote 7 step files, a README.md and a .gitignore. The flag
  is documented in the [CLI README](../packages/cli/README.md), not in quickstart.md.
- The four resources were deleted with `aws quicksight delete-*`; each describe then returned
  `ResourceNotFoundException`.

### CDK route on 75d87e70

The committed fixture holds one `AWS::QuickSight::DataSource`. `cdk synth` took 5 s. `cdk deploy`
reached `CREATE_COMPLETE` (deployment time 25.68 s, total 35.49 s) and `cdk destroy` reached
`DELETE_COMPLETE` in 25 s. The stack and the data source read back absent.

### Measurement program on 75d87e70

The 17 request files in [measurements/requests](measurements/requests) were sent with the AWS SDK
for JavaScript v3: 99 sends, 33 accepted, 65 rejected and 1 not measured. Not measured: MEAS-7 (a)
for DataPrep v3 answered HTTP 500 twice. MEAS-1 to MEAS-14 answered the same on this run as on the
run of `ad7d4fe2`; the service messages matched after ids were normalized. MEAS-15 (a), (b)
and (c) were all rejected with `CONTEXTUAL_INVALID_ARGUMENT_TYPE`. MEAS-17 was accepted. MEAS-16
could not be measured because the committed body is refused before its question is reached. The
records of MEAS-15, MEAS-16 and MEAS-17 hold these answers; see
[measurements/MEAS-INDEX.md](measurements/MEAS-INDEX.md).

## Runs on the two earliest tips

On 2026-11-03 the same cells ran twice, on two tips that are ancestors of the tips above. The
quickstart failed at `create-data-set` on both, because the data set body carried an `InputColumn`
`Id` that the service refuses for a data set without a `DataPrepConfiguration`. That defect is fixed
at the later tips, and the quickstart passed there. The measurement program ran on the first of the
two tips only.

### Tip ad7d4fe2

Tip `ad7d4fe2d3c2a60eec150d21f233278afe761a6d`, run on 2026-11-03.

| date       | region    | tip                                      | cell                | command as documented                                                         | result                  | wall time                        |
| ---------- | --------- | ---------------------------------------- | ------------------- | ----------------------------------------------------------------------------- | ----------------------- | -------------------------------- |
| 2026-11-03 | us-east-1 | ad7d4fe2d3c2a60eec150d21f233278afe761a6d | build               | `yarn install --frozen-lockfile`, `yarn build`                                | pass                    | 25 s install, 26 s build         |
| 2026-11-03 | us-east-1 | ad7d4fe2d3c2a60eec150d21f233278afe761a6d | integration arm     | `packages/cli/tests/integration/apply.test.ts` with `CFQ_INTEGRATION_ACCOUNT` | pass                    | 28.2 s                           |
| 2026-11-03 | us-east-1 | ad7d4fe2d3c2a60eec150d21f233278afe761a6d | quickstart          | `cfq synth`, `validate`, `plan`, `apply` as in quickstart.md                  | fail at create-data-set | not recorded                     |
| 2026-11-03 | us-east-1 | ad7d4fe2d3c2a60eec150d21f233278afe761a6d | CDK route           | `cdk synth`, `cdk deploy`, `cdk destroy` on the committed fixture             | pass                    | 37 s deploy, 25 s destroy        |
| 2026-11-03 | us-east-1 | ad7d4fe2d3c2a60eec150d21f233278afe761a6d | measurement program | the committed request bodies                                                  | pass as a run           | 83 sends, wall time not recorded |

### Tip 39367d4f

Tip `39367d4f76810178746235bdb3fc3c63a0d15dc8`, run on 2026-11-03.

| date       | region    | tip                                      | cell                | command as documented                                                         | result                  | wall time                 |
| ---------- | --------- | ---------------------------------------- | ------------------- | ----------------------------------------------------------------------------- | ----------------------- | ------------------------- |
| 2026-11-03 | us-east-1 | 39367d4f76810178746235bdb3fc3c63a0d15dc8 | build               | `yarn install --frozen-lockfile`, `yarn build`                                | pass                    | 34 s install, 38 s build  |
| 2026-11-03 | us-east-1 | 39367d4f76810178746235bdb3fc3c63a0d15dc8 | integration arm     | `packages/cli/tests/integration/apply.test.ts` with `CFQ_INTEGRATION_ACCOUNT` | pass                    | 34.6 s                    |
| 2026-11-03 | us-east-1 | 39367d4f76810178746235bdb3fc3c63a0d15dc8 | quickstart          | `cfq synth`, `validate`, `plan`, `apply` as in quickstart.md                  | fail at create-data-set | not recorded              |
| 2026-11-03 | us-east-1 | 39367d4f76810178746235bdb3fc3c63a0d15dc8 | CDK route           | `cdk synth`, `cdk deploy`, `cdk destroy` on the committed fixture             | pass                    | 38 s deploy, 28 s destroy |
| 2026-11-03 | us-east-1 | 39367d4f76810178746235bdb3fc3c63a0d15dc8 | measurement program | the committed request bodies                                                  | not run                 |                           |

The slower build and integration arm on the second tip came from other builds running on the same
host at the time; no step's outcome, step count or service answer differed between the two tips.
