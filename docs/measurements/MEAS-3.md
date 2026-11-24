# MEAS-3: the lexical closure of one CreateColumnsOperation

## Question

In a LogicalTableMap, may a calculated column read one created earlier in the same `CreateColumnsOperation`, one created later in it, and a column that a later `RenameColumnOperation` renames, and under which name does that read resolve? The rule is `packages/core/src/dataprep/v2/rules/create-columns.ts`.

## Request

The operation is `create-data-set`. The bodies are kept at `requests/MEAS-3.request.json`, one object per letter, sent with the `letter` key removed and `123456789012` replaced by the sandbox account id. Each body is a custom SQL table `main` with the columns `s`, `i`, `d` and `t` and one logical table:

a. one `CreateColumnsOperation` with `double_i = {i} * 2` and then `quad_i = {double_i} * 2`.
b. one `CreateColumnsOperation` with `quad_i = {double_i} * 2` and then `double_i = {i} * 2`.
c1. `CreateColumnsOperation` `double_i = {i} * 2`, then `RenameColumnOperation` `i` -> `Units`.
c2. `CreateColumnsOperation` `double_units = {Units} * 2`, then `RenameColumnOperation` `i` -> `Units`.

## Response

a. ACCEPTED, HTTP 201, RequestId `4361b31c-a351-4c34-884a-e7667cad1cb9`. OutputColumns: `s`, `i`, `d`, `t`, `double_i` INTEGER, `quad_i` INTEGER.
b. ACCEPTED, HTTP 201, RequestId `228b6f60-963e-44ea-9b07-4efb23d00e5c`. OutputColumns: `s`, `i`, `d`, `t`, `quad_i` INTEGER, `double_i` INTEGER.
c1. ACCEPTED, HTTP 201, RequestId `f8b4dee9-5556-4037-8234-4f43ef27b418`. OutputColumns: `s`, `Units` INTEGER, `d`, `t`, `double_i` INTEGER.
c2. REJECTED, HTTP 400, RequestId `f9f7ae1a-f3df-48f9-970b-0c5621cc5ab1`, InvalidParameterValueException: "Unable to process your request while preparing the table view from your schema, calculated columns [double_units] are invalid. ErrorType: CONTEXTUAL_UNKNOWN_SYMBOL".

Every data set was deleted after the describe.

## Date and region

2026-11-03, us-east-1 (the run of 20:51Z to 20:55Z).

## Conclusion

a. ACCEPTED: a column reads one created earlier in the same operation.
b. ACCEPTED: a column also reads one created later in the same operation, and the output keeps the declared order (`quad_i` before `double_i`). The rule refused (b); the LogicalTableMap form now types the columns of one operation in dependency order, adds them in the declared order. The DataPrepConfiguration form was not measured and keeps reading earlier columns only.
b, cycle. NOT MEASURED: no body sent two columns that read each other, or a column that reads itself. The rule refuses both with CFQ-DATAPREP-001 because a cycle cannot be typed; that refusal has no measurement behind it. A name repeated within one operation was not sent either; the rule refuses it with CFQ-DATAPREP-003 on the strength of (a) in MEAS-10, which measured a column named like an existing one.
c1. ACCEPTED: an expression resolves the name a column has when the operation runs, before a later rename.
c2. REJECTED: an expression does not resolve the name that a later rename introduces. The rule already matched.

The tests that pin this are in `packages/core/test/dataprep/measured-v2.test.ts`: "a column that reads one created later in the same operation is accepted, in the declared order", "two columns that read each other are refused" and "an expression resolves the name before a later rename (c1 accepted), not the name the rename introduces (c2 refused)".
