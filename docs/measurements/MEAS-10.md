# MEAS-10: name conflicts and empty filters

## Question

(a) What does the service do with a calculated column named like an existing column? (b) With a `RenameColumnOperation` to an existing name? (c) With two columns whose names differ only by letter case? (d) With a `FiltersStep` that has zero `FilterOperations` (d1), and with a `FilterOperation` that has no condition member (d2)? The rules are `packages/core/src/dataprep/schema-state.ts`, `packages/core/src/dataprep/v2/rules/rename.ts`, `packages/core/src/dataprep/v2/rules/create-columns.ts` and `packages/core/src/dataprep/v3/rules/filters.ts`.

## Request

The operation is `create-data-set`. The bodies are kept at `requests/MEAS-10.request.json`, one object per letter and form, sent with the `letter` and `form` keys removed and `123456789012` replaced by the sandbox account id. Each body is the custom SQL table `main` (columns `s`, `i`, `d`, `t`) with one change, in the `v2` form (`LogicalTableMap`) and the `v3` form (`DataPrepConfiguration`) unless noted:

a. a `CreateColumnsOperation` or `CreateColumnsStep` that makes a column `s` from `{i} * 2`.
b. a rename of `i` to `s`.
c. a rename of `i` to `S`.
d1. a `FiltersStep` with `FilterOperations: []` (v3 only).
d2. a `FiltersStep` with `FilterOperations: [{}]`, an operation with no condition member (v3 only).

Letters d1 and d2 need the client-side parameter validation of the AWS SDK off, so the empty list reaches the service.

## Response

a, v2. REJECTED, HTTP 400, RequestId `cbee31af-05ca-494d-bd22-d59ab71822bf`, InvalidParameterValueException: "Unable to process your request while preparing the table view from your schema, columnName s is invalid, calculated columns [s] are invalid. ErrorType: COLUMN_NAME_CONFLICT".
a, v3. REJECTED, RequestId `3877211b-6f5b-4eb5-9076-c0b54efdcd71`, InvalidDataSetParameterValueException: "Duplicate column name s".
b, v2. REJECTED, RequestId `d1229e9a-1180-4b51-8b9b-d05e32b3a1fb`: "...columnName i is invalid. ErrorType: COLUMN_NAME_CONFLICT".
b, v3. REJECTED, RequestId `27efc1e6-04f7-4760-9798-c218545ecd02`: "More than one column has column name s".
c, v2. ACCEPTED, HTTP 201, RequestId `a57e23c9-6fa3-41ee-9394-553f04523b7c`. OutputColumns: `s` STRING and `S` INTEGER.
c, v3. ACCEPTED, HTTP 201, RequestId `075df1ab-ffb3-4378-91c5-feabcd66aaf9`. OutputColumns: `s` STRING and `S` INTEGER.
d1. REJECTED, HTTP 400, RequestId `92bd5817-89c4-472c-ab11-c162d853beaf`, ValidationException (the service's own validation, so the request reached it): "1 validation error detected: Value '[]' at 'dataPrepConfiguration.transformStepMap.step-2-filter.member.filtersStep.filterOperations' failed to satisfy constraint: Member must have length greater than or equal to 1".
d2. REJECTED, HTTP 400, RequestId `c27f217d-f289-48da-ab76-c851bcf1021f`, ValidationException, again on the `FilterOperation` value.

Every data set that was created was deleted after the describe.

## Date and region

2026-11-03, us-east-1 (the run of 20:51Z to 20:55Z).

## Conclusion

a. REJECTED in both forms, as the simulator refused it. The rule already matched.
b. REJECTED in both forms. The rule already matched.
c. ACCEPTED in both forms: two columns whose names differ only by letter case coexist. The simulator refused a case variant on add and on rename (CFQ-DATAPREP-003); it now compares names byte for byte, and the identical name is still refused.
c, create. NOT MEASURED: the bodies renamed a column to a case variant of another; none created a calculated column or an imported column whose name differs from an existing one only by letter case. The byte-for-byte comparison applies to those additions as well, on this one measurement.
d1, d2. REJECTED: a `FiltersStep` with no operation and an operation with no condition member are refused by the service's own validation. The rule already matched (CFQ-DATAPREP-019); its messages now cite this record.

The tests that pin this are in `packages/core/test/dataprep/measured-v2.test.ts`: "a rename to a case variant of another column is accepted, both columns stay" and "control: the identical name is still refused", and in `packages/core/test/dataprep/measured-v3.test.ts`: "a rename to a case variant of another column is accepted", "a FiltersStep with no FilterOperation is refused with CFQ-DATAPREP-019, citing the record" and "a FilterOperation with no condition member is refused with CFQ-DATAPREP-019, citing the record".
