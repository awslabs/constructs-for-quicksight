# MEAS-6: a shared column name across a join, and the names an ON clause reads

## Question

(a to d) What does the service do with a column name present on both operands of a join, with no rename and no OutputColumnNameOverride, in both DataPrep forms? (e1, e2) In a `JoinStep` whose right operand overrides the output name of its join key (`lookup_key` -> `lk`), does the OnClause name the source column or the output name? (e3) Does an override on the shared column clear the clash? The rules are `packages/core/src/dataprep/v2/rules/join.ts`, `packages/core/src/dataprep/v3/rules/join.ts` and `packages/core/src/dataprep/v2/logical-table-map.ts`.

## Request

The operation is `create-data-set`. The bodies are kept at `requests/MEAS-6.request.json`, one object per letter and form, sent with the `letter` and `form` keys removed and `123456789012` replaced by the sandbox account id. Letters a to d join the custom SQL table `main` (columns `s`, `i`, `d`, `t`) to a table `other` (columns `k`, `i`, `v`), so `i` is on both sides, on `{s} = {k}`, with the join types INNER (a), LEFT (b), RIGHT (c) and OUTER (d), each in the `v2` (`JoinInstruction`) and `v3` (`JoinStep`) form. Letters e1 to e3 are `v3` only:

e1. the right operand is `lookup` with an override `lookup_key` -> `lk`, and the OnClause is `{s} = {lookup_key}` (the source name).
e2. the same override with the OnClause `{s} = {lk}` (the output name).
e3. an override `i` -> `other_i` on the shared column, with the OnClause `{s} = {k}`.

## Response

a to d, v2. REJECTED, HTTP 400, InvalidParameterValueException: "Unable to process your request while preparing the table view from your schema. ErrorType: ALIAS_NAME_CONFLICT". RequestIds: a `51c5ba3a-fecc-416c-88f1-202240c7a8bb`, b `a2f052e2-05d3-4829-a3a8-e70c4893832d`, c `108322d7-e693-431a-8e22-f27eddb638c4`, d `ebb5af09-93a2-439f-ad5e-5d740b8fc37e`.
a to d, v3. REJECTED, HTTP 400, InvalidDataSetParameterValueException: "More than one column has column name i". RequestIds: a `4f2be867-1f14-4dd2-9c8d-eb3d3cf02343`, b `fe6ee7c5-8c3b-4261-83b9-98b5a5d4ef1d`, c `f82c6ab5-0884-46d7-a3ce-fc3bf68a351c`, d `bb799ac9-b447-42ab-beae-e8507361f497`.
e1. ACCEPTED, HTTP 201, RequestId `df44a7c5-ed1a-4a76-a9c1-2ca7e500fcce`. OutputColumns include `lk` STRING and `lookup_value` INTEGER: the override's output name appears and the source name does not.
e2. REJECTED, HTTP 400, RequestId `bc904e15-db8d-4621-855c-38dfbd504461`, InvalidDataSetParameterValueException: "Column name lk is not found".
e3. ACCEPTED, HTTP 201, RequestId `4cbdf3e0-4293-4583-9006-bb9f8ad05b22`. OutputColumns: `s`, `i`, `d`, `t`, `k`, `other_i`, `v`.

Every data set that was created was deleted after the describe.

## Date and region

2026-11-03, us-east-1 (the run of 20:51Z to 20:55Z).

## Conclusion

a to d, v2. REJECTED with ALIAS_NAME_CONFLICT. The simulator never emits this shape: its v2 lowering renames a right column that repeats a left name to `<name>__join_<i>` before the join, so the rule already matched.
a to d, v3. REJECTED with "More than one column has column name i". The v3 join rule already refused it with CFQ-DATAPREP-003; its message now quotes the service's text.
e1. ACCEPTED, and e2 REJECTED: the OnClause names the source column of an operand; the override renames the column in the output only. The v3 join rule refused every ON column that an override touched (CFQ-DATAPREP-022). It now reads an ON column from the operand before its overrides, accepts `{lookup_key}`, and refuses an ON column that only an override's output introduces, with CFQ-DATAPREP-022 naming the source column.
e3. ACCEPTED: an override on the shared column clears the clash. The rule already matched.

The tests that pin this are in `packages/core/test/dataprep/measured-v3.test.ts`: "an ON column that is the source name of an overridden right column is accepted and the output shows the override", "an ON column that is the output name of an override is refused with CFQ-DATAPREP-022 and names the source name" and "an override on the shared column clears the clash and an unrenamed shared column is refused".
