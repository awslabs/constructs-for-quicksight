# MEAS-17: two DataPrep v3 steps with one alias

## Question

Does the service reject a DataPrep v3 recipe in which two steps carry the same alias? The builder refuses two steps that share an `Alias` through `assertDistinctAliases` in `packages/core/src/dataprep/v3/aliases.ts`, the builder's stated rule of a distinct `Alias` per step, run on every added step and on the whole list by the `DataPrepV3` constructor. This record measures whether the service shares that rule.

## Request

The operation is `create-data-set` with `ImportMode` `SPICE`. The body is kept at `requests/MEAS-17.request.json`: a custom SQL table holding `s` (STRING) and `i` (INTEGER), a `DataPrepConfiguration` with an `ImportTableStep` and a `CreateColumnsStep` that both carry `Alias: "same"`, and one destination table. The account id is written as `123456789012`.

### Cases

The request file holds two objects.

- Letter `a` is the body under test: both steps carry `Alias: "same"`, and the data set id is `meas-17-duplicate-alias`.
- Letter `a1` is the control. It differs from `a` in exactly one respect, the aliases (`first` on the import step, `second` on the create step), so a rejection of `a` can be pinned on the repeated alias and not on the rest of the recipe. Its data set id is `meas-17-distinct-alias`; the table, columns, expression and destination are the same as `a`'s.

The digit after the letter is the README's convention for a control. This record's Response is the response to `a`, the case the question asks about. The control `a1` was committed with the request but no response to it is recorded here, so the Conclusion rests on `a` alone: `a` was accepted, which already answers the question without needing the control to be accepted.

## Response

ACCEPTED, HTTP 201, RequestId `27bf53d7-a163-4520-a675-e80ed9c9ad09`. The response carried the data set ARN and one ingestion id that the SPICE import started on its own. The ingestion was not waited for.

`describe-data-set` then listed these `OutputColumns`:

| Name     | Id       | Type    |
| -------- | -------- | ------- |
| s        | s        | STRING  |
| i        | i        | INTEGER |
| double_i | double-i | INTEGER |

## Date and region

2026-11-04, us-east-1 (the send of 13:42Z). The request was sent with `@aws-sdk/client-quicksight` 3.1157.0 to a sandbox account, and the data set was deleted afterward.

## Conclusion

ACCEPTED: the service does not reject two steps that carry the same alias, and the output columns are the ones the recipe's last step defines. The refusal of a repeated alias in `packages/core/src/dataprep/v3/aliases.ts` therefore rests on no service rule. Whether it stays as a repository rule or is lifted is open and is not part of this record.
