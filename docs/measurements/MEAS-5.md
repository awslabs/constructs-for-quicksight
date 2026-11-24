# MEAS-5: a join key with two types

## Question

Does a join accept an ON clause whose operands have different types (STRING = INTEGER), in both DataPrep forms, and what does OutputColumns show if it does? The join rules are `packages/core/src/dataprep/v2/rules/join.ts` and `packages/core/src/dataprep/v3/rules/join.ts`.

## Request

The operation is `create-data-set`. The bodies are kept at `requests/MEAS-5.request.json`, one object per form, sent with the `form` key removed and `123456789012` replaced by the sandbox account id. Each body joins the custom SQL table `main` (columns `s`, `i`, `d`, `t`) to a second custom SQL table `other` (columns `kn` INTEGER and `v` INTEGER) on `{s} = {kn}`: the `v2` body is a `JoinInstruction` in a `LogicalTableMap`, the `v3` body is a `JoinStep` in a `DataPrepConfiguration`.

## Response

v2. ACCEPTED, HTTP 201, RequestId `4cdb5072-35ce-40c8-b010-9c7282ea332a`. OutputColumns: `s` STRING, `i` INTEGER, `d` DECIMAL, `t` DATETIME, `kn` INTEGER, `v` INTEGER.
v3. REJECTED, HTTP 400, RequestId `2e6adf4f-3d2a-44e7-952b-8acc1d750175`, InvalidDataSetParameterValueException: "Left join key {columnId: s, columnName: s} and right join key {columnId: kn, columnName: kn} have mismatched data types for join step step-3-join".

Both data sets that were created were deleted after the describe.

## Date and region

2026-11-03, us-east-1 (the run of 20:51Z to 20:55Z).

## Conclusion

v2. ACCEPTED: the LogicalTableMap form takes a STRING left key against an INTEGER right key and keeps both types in the output. The v2 join rule refused it with CFQ-DATAPREP-013; it now accepts that one pair.
v2, other pairs. NOT MEASURED: an INTEGER left key against a STRING right key, and every other pair of two types, were not sent. The rule keeps refusing them with CFQ-DATAPREP-013, in the simulator and in CFQ-DATASET-006.
v3. REJECTED: the DataPrepConfiguration form refuses mismatched key types. The v3 join rule already matched, and CFQ-DATAPREP-013 now belongs to the v3 form alone.

The tests that pin this are in `packages/core/test/dataprep/measured-v2.test.ts`: "a STRING key against an INTEGER key is accepted and the output keeps both types", and in `packages/core/test/dataprep/measured-v3.test.ts`: "a STRING key against an INTEGER key is refused with CFQ-DATAPREP-013 naming both types".
