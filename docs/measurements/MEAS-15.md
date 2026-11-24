# MEAS-15: NOT over a numeric, a string and a datetime operand

## Question

Does the service accept `NOT` over a numeric operand as a truth value, and refuse it over a string operand and over a datetime operand? The expression type check in `packages/core/src/expr/type-inference.ts` refuses `NOT` over a numeric operand as it does over a STRING or DATETIME operand, which the validator reports as `CFQ-EXPR-014` and the DataPrep simulator as `CFQ-DATAPREP-006`. Before this measurement it typed the numeric case as BOOLEAN, and the numeric case is the part this record settles.

## Request

The operation is `create-data-set`. The bodies are kept at `requests/MEAS-15.request.json`, one object per letter: a custom SQL table holding `Units` (INTEGER), `Brand` (STRING) and `OrderDate` (DATETIME), and one calculated column, with nothing else in the request varied. The account id is written as `123456789012`.

a. `NOT {Units}`: `NOT` over a numeric operand.
b. `NOT {Brand}`: `NOT` over a string operand.
c. `NOT {OrderDate}`: `NOT` over a datetime operand.

## Response

One entry per letter, each `ACCEPTED` or `REJECTED` with the RequestId and the service's message verbatim.

a. REJECTED, `InvalidParameterValueException`, HTTP 400, RequestId `62d2edeb-06ac-47ea-91c7-6de2aa34534a`: "Unable to process your request while preparing the table view from your schema, calculated columns [not_numeric] are invalid. ErrorType: CONTEXTUAL_INVALID_ARGUMENT_TYPE"
b. REJECTED, `InvalidParameterValueException`, HTTP 400, RequestId `0016969a-a8a6-4593-a4bd-c39170cf9662`: "Unable to process your request while preparing the table view from your schema, calculated columns [not_string] are invalid. ErrorType: CONTEXTUAL_INVALID_ARGUMENT_TYPE"
c. REJECTED, `InvalidParameterValueException`, HTTP 400, RequestId `66ba62c3-1408-43db-bda6-c4a96599eef5`: "Unable to process your request while preparing the table view from your schema, calculated columns [not_datetime] are invalid. ErrorType: CONTEXTUAL_INVALID_ARGUMENT_TYPE"

## Date and region

2026-11-04, us-east-1 (the sends of 13:42Z). The requests were sent with `@aws-sdk/client-quicksight` 3.1157.0 to a sandbox account. Each refused create made no data set.

## Conclusion

a. REJECTED: the service refuses `NOT` over a numeric operand with `CONTEXTUAL_INVALID_ARGUMENT_TYPE`.
b. REJECTED: the same refusal for a string operand.
c. REJECTED: the same refusal for a datetime operand.

The simulator now matches (a). As of this change, the inference in `packages/core/src/expr/type-inference.ts` refuses `NOT` over a numeric operand, with a refusal of the same shape as (b) and (c), and the type-inference test that pinned `NOT {X}` as BOOLEAN moved to the refusal list in the same commit.
