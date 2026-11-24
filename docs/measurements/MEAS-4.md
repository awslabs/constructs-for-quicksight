# MEAS-4: members beside a DataPrepConfiguration

## Question

Beside a `DataPrepConfiguration`, is each of these accepted or rejected: `LogicalTableMap`, `DatasetParameters`, `ColumnGroups`, `DataSetUsageConfiguration`, `PerformanceConfiguration`, `RowLevelPermissionDataSet`, `RowLevelPermissionTagConfiguration`, `FieldFolders`, a `ParentDataSet` InputColumn without an Id, six steps reading one source step, a chain with an unread non-destination step, and `UseAs` `RLS_RULES`? The rules are `packages/core/src/dataprep/v3/rules/dataset-fields.ts`, `packages/core/src/dataprep/v3/rules/import.ts` and `packages/core/src/dataprep/v3/builder.ts`.

## Request

The operation is `create-data-set`. The bodies are kept at `requests/MEAS-4.request.json`, one object per letter, sent with the `letter` key removed and `123456789012` replaced by the sandbox account id. Each body is a `DataPrepConfiguration` over a custom SQL table `main` with the columns `s`, `i`, `d` and `t`, with one more member or one change of shape:

a. `LogicalTableMap`. b. `DatasetParameters`. c. `ColumnGroups`. d. `DataSetUsageConfiguration`. e. `PerformanceConfiguration`. f1. `RowLevelPermissionDataSet`. f2. `RowLevelPermissionTagConfiguration`. g. `FieldFolders`.
h. a `ParentDataSet` source whose InputColumns carry no Id; h1 is the control that gives each InputColumn an Id.
i. six steps reading one source step, with five appends; i1 is the control with five steps and four appends.
j. a chain with a step that no step reads and that is not the destination.
k. `UseAs` `RLS_RULES`; k1 is the control whose columns are `UserName` and `s`.

The `ParentDataSet` of h and h1 is a prerequisite data set named `parent`, created in the sandbox account.

## Response

Every REJECTED below is HTTP 400, InvalidDataSetParameterValueException.

a. REJECTED, RequestId `71d9b700-f0d8-48c6-ac7d-70f3d9c91f11`: "LogicalTableMap is not supported in new data preparation experience, use TransformStepMap instead".
b. REJECTED, RequestId `6a1d84b5-fefa-48a1-9c3b-ab7b35cc9774`: "DatasetParameters is not supported in new data preparation experience".
c. REJECTED, RequestId `1ae1f7ee-5609-4d87-9d28-15b9730ce87a`: "ColumnGroups is not supported in new data preparation experience".
d. ACCEPTED, HTTP 201, RequestId `75dc900f-8c2f-4124-a67c-4425566adb2b`. OutputColumns: `s`, `i`, `d`, `t`.
e. REJECTED, RequestId `e0fe4868-315a-4ef3-a560-29c1468ba83c`: "PerformanceConfiguration is not supported in new data preparation experience".
f1. REJECTED, RequestId `9063abf8-203b-4b21-ba0b-6557917caf52`: "Top level RLS attributes are not supported in new data preparation experience, use SemanticModelConfiguration instead".
f2. REJECTED, RequestId `e0958168-ef90-439a-bad5-3bebe69d2971`: the same message as f1.
g. ACCEPTED, HTTP 201, RequestId `f3398faa-7403-4817-a4d9-da6ee87aa373`.
h. REJECTED, RequestId `e5e761bc-4d5f-4b99-8d66-df4c152c54c2`: "Id in ParentDataSet#InputColumn is required for composite dataset expansion".
h1. First run, REJECTED, RequestId `77992f07-7cf9-4e55-902e-345493ed0ffb`: "ParentDataSet#InputColumn id order_id is not found in the parent dataset list of output columns" (the first `parent` data set exposed the output column Ids `main.order_id` and `main.amount`, so an InputColumn Id of `order_id` matched none). Rerun against a `parent` data set built as a DataPrepConfiguration whose output column Ids are `order_id` and `amount`: ACCEPTED, HTTP 201, RequestId `ae4992db-61c4-4a70-93a9-e8d295434851`.
i. REJECTED, RequestId `1d0922ac-a0f3-4cf5-b279-cec8783d2afc`: "Too many divergence of step step-1-import".
i1. ACCEPTED, HTTP 201, RequestId `aae2937d-c8d6-4bf3-9578-4db2e0ede4f3`.
j. REJECTED, RequestId `c25e6fe9-f3fa-494f-ba6c-2eea8f963d6e`: "Node ids [step-2-rename] are not reachable from the destination table".
k. REJECTED, RequestId `54f6670b-d488-43a1-86ed-356e44d617e0`: "UseAs is not supported in new data preparation experience".
k1. REJECTED, RequestId `34148644-60d5-4350-b028-1e0c2a096140`: the same message as k. The control does not separate the columns from the member: `UseAs` itself is refused beside a DataPrepConfiguration.

Every data set was deleted after the describe.

## Date and region

2026-11-03, us-east-1 (the run of 20:51Z to 20:55Z; the h1 rerun at 20:58Z).

## Conclusion

a, b, c, e, f1, f2, k, k1. REJECTED: the service refuses `LogicalTableMap`, `DatasetParameters`, `ColumnGroups`, `PerformanceConfiguration`, `RowLevelPermissionDataSet`, `RowLevelPermissionTagConfiguration` and `UseAs` by name beside a DataPrepConfiguration. The legacy-field rule keeps these seven.
d, g. ACCEPTED: `DataSetUsageConfiguration` and `FieldFolders` are accepted beside a DataPrepConfiguration. The legacy-field list carried both and refused them; it now lists the other seven only, and the DataSet construct writes both members.
h. REJECTED, and h1 ACCEPTED once the Ids match the parent's output column Ids: a parent InputColumn needs an Id. The rule already matched.
i, i1. REJECTED at six steps reading one source and ACCEPTED at five: the divergence limit is five readers of one step. The rule already matched.
j. REJECTED: a chain has exactly one terminal step. The rule already matched.

The tests that pin this are in `packages/core/test/dataprep/measured-v3.test.ts`: "lists the seven the service refuses by name and leaves out DataSetUsageConfiguration and FieldFolders" and "flags each of the seven and passes the two the service accepts", and in `packages/core/test/constructs/data-set.test.ts`: "consumes a v3 chain and surfaces, through DataPrepChecks.dataSetFieldsForV3 over the serialized create body, one CFQ-DATAPREP-023 finding per member the new experience rejects".
