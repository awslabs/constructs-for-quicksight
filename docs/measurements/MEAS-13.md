# MEAS-13: a window call over an aggregate at the pre levels

## Question

Does the service accept a window call whose measure is an aggregate, and one whose measure is a partitioned aggregate, at the `PRE_AGG` level and at the `PRE_FILTER` level? The nesting check in `packages/core/src/expr/type-inference.ts` and the `CFQ-EXPR-005` finding of `packages/core/src/expr/validator.ts` refused these four texts until this record answered it.

## Request

The operation is `create-data-set`. The body is kept at `requests/MEAS-13.request.json`: a custom SQL table holding `Units`, `Region` and `Brand`, and one calculated column per expression below, with nothing else in the request varied. The account id is written as `123456789012`.

The four expressions the check refused:

1. `sumOver(sum({Units}), [{Region}], PRE_AGG)`: a window over an aggregate at `PRE_AGG`.
2. `sumOver(sum({Units}), [{Region}], PRE_FILTER)`: a window over an aggregate at `PRE_FILTER`.
3. `sumOver(sum({Units}, [{Brand}]), [{Region}], PRE_AGG)`: a window over a partitioned aggregate at `PRE_AGG`.
4. `sumOver(sum({Units}, [{Brand}]), [{Region}], PRE_FILTER)`: a window over a partitioned aggregate at `PRE_FILTER`.

The two controls the check allowed, at the default level:

5. `sumOver(sum({Units}), [{Region}])`
6. `sumOver(sum({Units}, [{Brand}]), [{Region}])`

The body with all six was refused as a whole, so each expression was sent again alone, with the other five calculated columns removed, so each answer belongs to one expression.

## Response

The whole body: REJECTED, HTTP 400, RequestId `725e57cf-db71-4cc3-8c80-9f8c976ad4ec`, InvalidParameterValueException, naming all six calculated columns as invalid.

Each expression alone is REJECTED with HTTP 400 and InvalidParameterValueException unless marked. Each message begins "Unable to process your request while preparing the table view from your schema, calculated columns [<column>] are invalid."

1. REJECTED, RequestId `35247a97-6db5-42af-9993-b0e1deaece0d`. ErrorType: AGGREGATIONS_NOT_ALLOWED_IN_PRE_AGG_CALCULATION.
2. REJECTED, RequestId `51dc8d0c-42dc-4419-9a2f-9c6bd58b4b62`. ErrorType: AGGREGATIONS_NOT_ALLOWED_IN_PRE_AGG_CALCULATION.
3. REJECTED, RequestId `9f0132c3-d838-45ea-bcc4-28c53deea473`. ErrorType: CONTEXTUAL_INVALID_ARGUMENT_COUNT.
4. REJECTED, RequestId `4935b366-2dc6-46cd-a8d4-f834e73eaaff`. ErrorType: CONTEXTUAL_INVALID_ARGUMENT_COUNT.
5. ACCEPTED, HTTP 201, RequestId `884f6f46-a23b-4c22-92d5-202cf4eaba7c`. OutputColumns: `Units` DECIMAL, `Region` STRING, `Brand` STRING, `window_over_aggregate_default_level` DECIMAL.
6. REJECTED, RequestId `a3a75a56-0799-40e5-97ec-1e31739a3125`. ErrorType: CONTEXTUAL_INVALID_ARGUMENT_COUNT.

Every data set that was created was deleted after the describe.

## Date and region

2026-11-03, us-east-1 (the run of 20:51Z to 20:55Z).

## Conclusion

A `REJECTED` entry keeps the refusal, and this record becomes its citation.

1. REJECTED: a window over an aggregate at `PRE_AGG` stays refused (`CFQ-EXPR-005`).
2. REJECTED: the same at `PRE_FILTER` stays refused.
3. REJECTED: a window over a partitioned aggregate at `PRE_AGG` stays refused. The error is a different one than the pre-level rule's: CONTEXTUAL_INVALID_ARGUMENT_COUNT, which the record reads as the argument count of the inner `sum` with a partition list inside a window call. That cause is inferred from the error name; the message does not state it.
4. REJECTED: the same at `PRE_FILTER` stays refused, for the same cause.
5. ACCEPTED: a window over a plain aggregate at the default level is allowed, as the nesting check allowed it.
6. REJECTED: a window over a partitioned aggregate at the default level is refused too. The nesting check allowed this control; it now refuses a partitioned aggregate inside a window call at every level, in the type check and in the validator (`CFQ-EXPR-005`), and only the pre-level clause remains for a plain aggregate. `CFQ-EXPR-007` has no pre-level aggregate clause and keeps judging the default-level measure on its own.

NOT MEASURED: a window call other than `sumOver` over an aggregate or a partitioned aggregate (the record sent `sumOver` only). The nesting check judges the whole window family alike, so `avgOver` and its siblings follow the `sumOver` answer on no measurement of their own. In the whole-body run the service named all six calculated columns as invalid, control 5 included, which accepted on its own: a whole-body rejection does not say which element fails.

The tests that pin this are in `packages/core/test/expr/measured-window-over-aggregate.test.ts`: "refuses %s with CFQ-EXPR-005 alone in the validator", "refuses %s in the type check, citing the nested table calculation" and "accepts %s", and the nesting rows of `packages/core/test/expr/type-inference.test.ts` and `packages/core/test/expr/validator.test.ts`.
