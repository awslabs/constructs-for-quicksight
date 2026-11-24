# MEAS-8: AggregateStep and AppendStep

## Question

(a) Is an `AggregateStep` with `GroupByColumnNames: []` accepted? (b) What OutputColumns type does each aggregation function give over an INTEGER and over a DECIMAL input, and what does a `ListAggregation` give? (c) What is the row count after appending a one-row aggregate to the main rows? (d) Is an `AppendStep` whose AppendedColumns list a column that one source lacks accepted? The rules are `packages/core/src/dataprep/v3/rules/aggregate.ts`, `packages/core/src/dataprep/v3/rules/append.ts` and `packages/core/src/dataprep/v3/steps/append.ts`.

## Request

The operation is `create-data-set`, and for (c) `describe-ingestion`. The bodies are kept at `requests/MEAS-8.request.json`, one object per letter, sent with the `letter` key removed and `123456789012` replaced by the sandbox account id. Each body is a `DataPrepConfiguration` over the custom SQL table `main` (columns `s`, `i`, `d`, `t`):

a. an `AggregateStep` with `GroupByColumnNames: []` and one aggregation, `SUM` of `i` as `sum_i`.
b. an `AggregateStep` grouped by `s` with COUNT, DISTINCT_COUNT, SUM, AVERAGE, MAX and MIN over `i` and over `d`, and a `ListAggregation` of `s`.
c. a `ProjectStep` of `i` and `d`, an `AggregateStep` with `GroupByColumnNames: []` that sums `i` and `d`, and an `AppendStep` of the two with `AppendedColumns` `i` and `d`; the dataset was imported (SPICE) and the ingestion read.
d. a `ProjectStep` of `i` and `d`, and an `AppendStep` of the import step and the projection whose `AppendedColumns` list `s`, `i`, `d` and `t`, so two columns are missing from the second source.

## Response

a. ACCEPTED, HTTP 201, RequestId `ba4b8ba9-1663-46df-9cf5-cbb715090fe1`. OutputColumns: `sum_i` INTEGER only.
b. ACCEPTED, HTTP 201, RequestId `24dd4c07-b2c2-44d0-af76-5bcd3bf31d38`. OutputColumns: `count_i` INTEGER, `count_d` INTEGER, `distinct_count_i` INTEGER, `distinct_count_d` INTEGER, `sum_i` INTEGER, `sum_d` DECIMAL (FIXED), `average_i` DECIMAL (FLOAT), `average_d` DECIMAL (FIXED), `max_i` INTEGER, `max_d` DECIMAL (FIXED), `min_i` INTEGER, `min_d` DECIMAL (FIXED), `list_s` STRING, and the group-by column `s` STRING.
c. ACCEPTED, HTTP 201, RequestId `270cef85-9e87-4c33-b739-343dba10dcd6`. `describe-ingestion` for ingestion `2325d34a-ffee-453a-81b7-4033746ae159`: COMPLETED in 146 seconds, RowInfo `RowsIngested` 2, `RowsDropped` 0, `TotalRowsInDataset` 2, ErrorInfo empty. OutputColumns: `i` INTEGER, `d` DECIMAL (FIXED).
d. ACCEPTED, HTTP 201, RequestId `74ec8d07-5d58-4f94-bd92-478a23ea6d96`. OutputColumns: `s`, `i`, `d`, `t`.

Every data set was deleted after the describe. SPICE data sets that were accepted started their own ingestion over the workgroup `primary`; no `CreateIngestion` call was made.

## Date and region

2026-11-03, us-east-1 (the run of 20:51Z to 20:55Z).

## Conclusion

a. ACCEPTED: an empty group-by list is accepted and the step outputs the aggregate columns only. The rule already matched.
b. ACCEPTED, with the types above. The result-type table was empty and refused every aggregation (CFQ-DATAPREP-017); it now holds COUNT and DISTINCT_COUNT (INTEGER over an INTEGER or a DECIMAL input), SUM, MAX and MIN (the input's type), AVERAGE (DECIMAL) and LIST over a STRING input (STRING). MEDIAN, VARIANCE, STANDARD_DEVIATION, PERCENTILE and an input type this record did not send stay refused, and the DECIMAL sub type the service reports (FIXED or FLOAT) is not tracked by the schema.
c. ACCEPTED, with two rows: the main query yields one row and the aggregate one row, so appending a one-row aggregate is a union that adds one row, not a broadcast of the aggregate over the main rows. The simulator models schemas and not rows, so no rule changed.
d. ACCEPTED: a column listed in AppendedColumns that one source lacks is accepted and kept. The rule already matched. The body listed every column of the main source, so a source column left out of AppendedColumns is NOT MEASURED; the rule keeps refusing it.

The tests that pin this are in `packages/core/test/dataprep/measured-v3.test.ts`: the rows of "the aggregate result types", "an AggregateStep with an empty group-by list is accepted and outputs the aggregate columns only", "a listed column that only one source holds is kept (the service accepted it)" and "a source column that AppendedColumns does not list is still refused (the request of the record never omitted one, so it is not measured)".
