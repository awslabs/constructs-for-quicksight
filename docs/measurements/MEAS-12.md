# MEAS-12: an empty PhysicalTableMap beside a parent-only DataPrepConfiguration

## Question

Does `CreateDataSet` accept `PhysicalTableMap: {}`, an empty map, beside a `DataPrepConfiguration` whose `SourceTableMap` holds only DataSet sources (a parent-only data set)? The construct is `packages/core/src/constructs/data-set.ts`.

## Request

The operation is `create-data-set`. The body is kept at `requests/MEAS-12.request.json`, sent with `123456789012` replaced by the sandbox account id: `PhysicalTableMap: {}`, a `DataPrepConfiguration` with one `ParentDataSet` source whose InputColumns carry the Ids `order-id` and `amount`, and one import step. The parent is the prerequisite data set `parent`.

## Response

First run. REJECTED, HTTP 400, RequestId `c72366d8-37e4-49ad-b386-6977c47d478b`, InvalidDataSetParameterValueException: "ParentDataSet#InputColumn id order-id is not found in the parent dataset list of output columns". The first `parent` of the run exposed the output column Ids `main.order_id` and `main.amount`, so the answer is about the parent and not about the empty map.
Rerun against a `parent` built as a DataPrepConfiguration data set whose output column Ids are `order-id` and `amount`. ACCEPTED, HTTP 201, RequestId `c9c2f3e7-f317-4f32-b114-b7911411adbd`. OutputColumns: `order_id` INTEGER (Id `order-id`) and `amount` DECIMAL (Id `amount`).

The data sets that were created were deleted after the describe.

## Date and region

2026-11-03, us-east-1 (the run of 20:51Z to 20:55Z; the rerun at 20:59Z).

## Conclusion

ACCEPTED: an empty `PhysicalTableMap` beside a parent-only `SourceTableMap` is accepted once the parent's output column Ids match the InputColumn Ids. The first run's rejection separates the two causes: the Ids decide the lookup, the empty map does not. The construct already writes `PhysicalTableMap: {}` for a parent-only data set, so no rule changed; its comment now cites this record.
