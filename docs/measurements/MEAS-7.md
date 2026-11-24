# MEAS-7: an aggregate call in a calculated column of a data prep

## Question

Does a `CreateColumnsOperation` (LogicalTableMap form) and a `CreateColumnsStep` (DataPrepConfiguration form) accept an expression that calls `sum({i})`, and does a plain expression `{i} * 2` pin a rejection on the aggregate? The rules are `packages/core/src/dataprep/v2/rules/create-columns.ts` and `packages/core/src/dataprep/v3/rules/create-columns.ts`.

## Request

The operation is `create-data-set`. The bodies are kept at `requests/MEAS-7.request.json`, one object per letter and form, sent with the `letter` and `form` keys removed and `123456789012` replaced by the sandbox account id. Each body is the custom SQL table `main` (columns `s`, `i`, `d`, `t`) with one calculated column:

a. `total_units = sum({i})`, in the `v2` and the `v3` form.
b. `double_i = {i} * 2`, in the `v2` and the `v3` form (the control).

## Response

a, v2. ACCEPTED, HTTP 201, RequestId `54e38d42-0f88-473d-8760-972cac6797cd`. OutputColumns include `total_units` INTEGER.
a, v3. NOT MEASURED. The service answered HTTP 500, InternalFailure, "UnknownError", twice, with RequestIds `7df7aeb7-9dbb-45cd-9fcd-bee1ffc2bbeb` and `1d5571fe-8a17-45a7-b69e-8b44ccb68572` (the second a retry about 15 minutes later). A 500 is neither an acceptance nor a rejection of the body.
b, v2. ACCEPTED, HTTP 201, RequestId `a52916a7-778d-4e7a-a84a-3a69c7a2e429`. OutputColumns include `double_i` INTEGER.
b, v3. ACCEPTED, HTTP 201, RequestId `05b8a2b7-fdb3-4732-8ffd-3b5860a8070f`. OutputColumns include `double_i` INTEGER.

Every data set that was created was deleted after the describe.

## Date and region

2026-11-03, us-east-1 (the run of 20:51Z to 20:55Z; the retry of (a) in the v3 form at 20:58Z).

## Conclusion

a, v2. ACCEPTED: the LogicalTableMap form accepted the aggregate `sum({i})` in a calculated column. One accepted function does not show that the whole category of aggregate and table-calculation functions is accepted, so the row-level refusal (CFQ-DATAPREP-009) stays in both forms. In the v2 form the rule is therefore wider than the measurement: it refuses `sum({i})`, which the service accepted, and every other call of the category, which was not sent; the v2 message says so. NOT MEASURED: any aggregate or table-calculation call other than `sum`.
a, v3. NOT MEASURED: two HTTP 500 answers, reproducible with this body. A reproducible 500 on one body is a defect of the service, not an answer about the body.
b. ACCEPTED in both forms: the plain expression passes. It is the control for (a): a rejection of (a) could have been pinned on the aggregate. The v2 answer to (a) was an acceptance and the v3 answer a 500, so the control pins nothing here.

The test that pins the kept refusal is in `packages/core/test/dataprep/measured-v3.test.ts`: "sum({i}) is refused with CFQ-DATAPREP-009".
