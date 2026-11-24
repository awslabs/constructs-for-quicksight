# MEAS-11: the sheet control grid

## Question

Does the service reject a `SheetControlLayout` element whose ColumnIndex plus ColumnSpan passes 12 columns (a), a ColumnSpan of 7 while 6 is accepted (b, with the control b1 at ColumnIndex 6 and ColumnSpan 6, which ends exactly at column 12), and does it report the limit in the error text (c, a ColumnSpan of 13)? The rule is `CFQ-LAYOUT-003`, `packages/core/src/rules/layout/CFQ-LAYOUT-003.ts`.

## Request

The operation is `create-dashboard`. The bodies are kept at `requests/MEAS-11.request.json`, one object per letter, sent with the `letter` key removed and `123456789012` replaced by the sandbox account id. Each body is a dashboard with one sheet, one parameter control `ctl-1` and one `SheetControlLayout` element for it:

a. ColumnIndex 7, ColumnSpan 6.
b. ColumnIndex 0, ColumnSpan 7.
b1. ColumnIndex 6, ColumnSpan 6.
c. ColumnIndex 0, ColumnSpan 13.

The dashboard reads the prerequisite data set `sandbox`.

## Response

a. REJECTED, HTTP 400, RequestId `8fad0a75-b469-4b97-9a83-800754b8cdfa`, InvalidParameterValueException: "The sum of element xLocation 7, element width 6 is outside of the canvas width: 12".
b. REJECTED, HTTP 400, RequestId `f873a742-6008-4fde-8308-f4d2a1fd9122`: "Invalid element column index or column span, column index is no more than 11 and column span is no more than 6."
b1. ACCEPTED, HTTP 202, RequestId `8d6fa142-46ca-46c6-9a9c-91c2d6572608`. Version 1 reached CREATION_SUCCESSFUL with no errors.
c. REJECTED, HTTP 400, RequestId `2a702f40-0211-4db4-ba75-48da1e4ea3c3`: the same message as (b).

Every dashboard that was created was deleted after the describe.

## Date and region

2026-11-03, us-east-1 (the run of 20:51Z to 20:55Z).

## Conclusion

a. REJECTED: an element must end inside the 12-column canvas.
b. REJECTED, and b1 ACCEPTED: a ColumnSpan of 7 is refused while 6 is accepted, and an element that ends exactly at column 12 is accepted.
c. REJECTED, with the limit named in the text: "column index is no more than 11 and column span is no more than 6".

`CFQ-LAYOUT-003` already refuses a ColumnIndex above 11, a ColumnSpan above 6 and a sum above 12, and accepts the b1 element, so no rule changed. The test that pins the span of 13 and the b1 element is in `packages/core/test/rules/CFQ-LAYOUT-003.test.ts`.
