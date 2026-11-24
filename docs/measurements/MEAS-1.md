# MEAS-1: the order of the DataTransforms of one LogicalTable

## Question

In a LogicalTableMap, are DataTransforms applied in array order, so that a `RenameColumnOperation` followed by a `ProjectOperation` that names the new name is accepted and the reverse order is rejected? The simulator's order rule is in `packages/core/src/dataprep/simulator.ts`, the projection rule in `packages/core/src/dataprep/v2/rules/project.ts`.

## Request

The operation is `create-data-set`. The bodies are kept at `requests/MEAS-1.request.json`, one object per letter, sent with the `letter` key removed and `123456789012` replaced by the sandbox account id. Each body is a custom SQL table `main` with the columns `s` (STRING), `i` (INTEGER), `d` (DECIMAL) and `t` (DATETIME) and one logical table with two DataTransforms:

a. `RenameColumnOperation` `i` -> `Units`, then `ProjectOperation` `["s", "Units"]`.
b. `ProjectOperation` `["s", "Units"]`, then `RenameColumnOperation` `i` -> `Units`.

## Response

a. ACCEPTED, HTTP 201, RequestId `88b34dab-124b-4a55-9e8b-e540f6d0200a`. `describe-data-set` OutputColumns: `s` STRING, `Units` INTEGER (the projection drops `d` and `t`).
b. ACCEPTED, HTTP 201, RequestId `5be43656-a43f-4301-b763-c2a8e335b79d`. `describe-data-set` OutputColumns: `s` STRING, `Units` INTEGER.

Both data sets were deleted after the describe.

## Date and region

2026-11-03, us-east-1 (the run of 20:51Z to 20:55Z).

## Conclusion

a. ACCEPTED: a rename followed by a projection of the new name is accepted, as the simulator already encoded.
b. ACCEPTED: the reverse order is accepted too, with the same OutputColumns as (a). A projection may name the column that a later rename of the same transform list introduces, and that column stays in the output under its new name. The simulator's rule refused (b); it now accepts a projected name that a later `RenameColumnOperation` of the same list introduces, and refuses a projected name that no later rename introduces.

NOT MEASURED: both bodies projected a column the projection drops (`i`) and renamed it directly in the next operation. The rule is wider than that shape in three ways, none of them sent to the service: a projection that keeps a column and names the new name of that same column's later rename (`["s", "Units"]` then `s` -> `Units`) is accepted; the introducing rename need not be the next operation; and a rename chain after the projection (`i` -> `A`, then `A` -> `B`, with `B` projected) or any other operation on the dropped column between the projection and its rename is refused with CFQ-DATAPREP-001, because the simulator models one direct rename of a dropped column.

The tests that pin this are in `packages/core/test/dataprep/measured-v2.test.ts`: "a projection that names a new name, followed by the rename that introduces it, is accepted with the same schema" and "a projected name that no rename of the list introduces is still refused".
