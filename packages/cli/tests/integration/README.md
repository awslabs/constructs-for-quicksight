# cli integration arm

Runs `cfq synth` -> `cfq plan` -> `cfq apply` twice (create, then update and publish) against a real
QuickSight account, then deletes what it made.

Preconditions:

- `CFQ_INTEGRATION_ACCOUNT=<12 digits>` and credentials for that account in the AWS SDK default
  chain (`AWS_PROFILE` or environment variables). The account must have a QuickSight subscription
  (Enterprise edition for the API) and the caller must be allowed `quicksight:Create*`, `Describe*`,
  `Update*`, `UpdateDashboardPublishedVersion`, `Delete*` on `dashboard/cfq-it-*`,
  `dataset/cfq-it-*`, `datasource/cfq-it-*`.
- `CFQ_INTEGRATION_REGION` (default `us-east-1`). The app writes the `aws` partition into the data
  set's data source ARN, so the account must be in that partition.
- No other process using the `cfq-it-` id prefix in that account and region.

What it creates: one Athena data source (`cfq-it-<run>-src`, workgroup `primary`), one
direct-query data set over it with a one-column `CustomSql` (`SELECT 1 AS one`), one dashboard with
a KPI over that column. Everything is tagged `cfq-integration=true` and deleted in `afterAll`.

Without `CFQ_INTEGRATION_ACCOUNT` the real-account cases are skipped and the file prints
`SKIP integration arm: CFQ_INTEGRATION_ACCOUNT is not set`. One case still runs with no account and no
network: it synthesizes the arm's app and checks the three manifest entries and the dashboard's
dataset binding, so the app cannot drift from `@cfq/core` between real runs.

Cleanup if a run dies before `afterAll`: list by tag with
`aws resourcegroupstaggingapi get-resources --tag-filters Key=cfq-integration,Values=true` and
delete each id with the matching `aws quicksight delete-*`. Nothing in `cfq` itself deletes.

Final statuses: the create step must end in `CREATION_SUCCESSFUL`. The public API reference lists
both `CREATION_SUCCESSFUL` and `UPDATE_SUCCESSFUL` for a version and does not say which one an
`UpdateDashboard` version reaches, so the update step accepts either.

Observed: an `UpdateDashboard` version ends in `CREATION_SUCCESSFUL`. Versions 2 and 3 of the test's
dashboard did on 2026-11-04 in us-east-1, and the same status was seen on 2026-11-03, on two earlier tips.
[docs/validated-runs.md](../../../../docs/validated-runs.md) records the runs.
