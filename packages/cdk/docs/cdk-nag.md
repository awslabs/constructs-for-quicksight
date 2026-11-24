# cdk-nag and @cfq/cdk

`AwsSolutionsChecks` over the fixture stacks (`test/fixtures/full-stack.ts`) passes with the suppressions below.

Written by `StaticAssets` itself (the service forces them; a consumer cannot act on them):

| rule              | resource                                   | reason                                                                                                                    |
| ----------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| AwsSolutions-S1   | the log bucket `StaticAssets` creates      | the logging destination is not itself logged; omitted when you pass `logBucket`                                           |
| AwsSolutions-CFR4 | the distribution, default certificate only | CloudFront pins the default certificate to TLSv1; pass `certificate` and `domainNames` and the suppression is not written |

Left to the consumer (policy choices; the test suppresses them on the fixture, and the reason for each is in `test/nag.test.ts`). CFR1 and CFR2 are warning-level rules, so the test checks warnings as well as errors, and a suppression that matches nothing fails it:

| rule              | resource     | how to satisfy instead                                                                                      |
| ----------------- | ------------ | ----------------------------------------------------------------------------------------------------------- |
| AwsSolutions-CFR1 | distribution | pass `geoRestriction` (for example `GeoRestriction.allowlist('US')`) if every dashboard reader is inside it |
| AwsSolutions-CFR2 | distribution | pass `webAclId`                                                                                             |

The `aws-cdk-lib` singleton function `/<stack>/Custom::CDKBucketDeployment8693BB64968944B69AAFB0CC9EB8756C` serves every `BucketDeployment` in the stack, yours included, so one suppression on it covers the grants of all of them. Do not suppress IAM4 or IAM5 on it as a whole. Scope each suppression with `appliesTo` to the findings you expect, and use `applyToChildren: true` so they reach its role and policy:

- AwsSolutions-L1: no `appliesTo`. It is the runtime `aws-cdk-lib` chooses for its handler.
- AwsSolutions-IAM4: `appliesTo: ['Policy::arn:<AWS::Partition>:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole']`. It is the managed policy `aws-cdk-lib` attaches to the handler.
- AwsSolutions-IAM5: `appliesTo` of `Action::s3:GetObject*`, `Action::s3:GetBucket*`, `Action::s3:List*`, `Action::s3:DeleteObject*`, `Action::s3:Abort*`, the destination bucket's own object wildcard, the CDK asset bucket's object wildcard and `Resource::*`. The first five are the action wildcards, the next two are the `bucket/*` resources on the two buckets the handler reads and writes, and `Resource::*` is there only for the `cloudfront:CreateInvalidation` and `cloudfront:GetInvalidation` grants a distribution adds. Name all of them in the reason. Do not use a regex that matches any `.../*` resource: it hides a wildcard grant on every other bucket or table.
  - The destination bucket's entry depends on where the bucket comes from. For the bucket `StaticAssets` creates, or any bucket created in the stack, it is `Resource::<LogicalId.Arn>/*`, the logical id of `assets.bucket`'s ARN token. An imported bucket (`Bucket.fromBucketName`) has no logical id; cdk-nag prints its ARN, so the entry is `Resource::arn:<AWS::Partition>:s3:::<bucket name>/*` with the bucket's literal name. A bucket imported by a plain ARN string (`Bucket.fromBucketArn`) is printed as that string, so the entry is `Resource::<the ARN>/*` with the ARN as you wrote it (`arn:aws:s3:::name`, not the `<AWS::Partition>` form). A bucket whose name is itself a token (a `CfnParameter`, a value imported from another stack) has no entry that can be written ahead of time: take the entry from the finding cdk-nag reports. `test/nag.test.ts` builds the entry for the first three cases (`destinationEntry`) and refuses the token-name case by name.
  - The asset bucket's entry is a regex pinned to the stack's own account and region, so the bootstrap bucket of another account or region is still reported: `{ regex: '/^Resource::arn:<AWS::Partition>:s3:::cdk-[a-z0-9]+-assets-<account>-<region>\\/\\*$/' }`, where `<account>` and `<region>` are the stack's literal values (or `<AWS::AccountId>` and `<AWS::Region>` in an environment-agnostic stack, which is how cdk-nag prints the pseudo parameters). The qualifier stays `[a-z0-9]+` because it is your bootstrap's. `assetBucketEntry` in the test builds it.

What is reported and what is not, with this scoped form:

- Reported: an action wildcard that is not one of the five (`kms:*`, `Action::sqs:*`), and a wildcard resource that is neither of the two buckets (`s3:GetObject*` on another bucket's `bucket/*`).
- Not reported by cdk-nag: any other action on `*`, such as `sqs:SendMessage` on `*`. cdk-nag raises `Resource::*` once per resource whatever the action, and the entry above is needed for the invalidation grants, so it hides every action on `*`. A suppression cannot be scoped to an action.
- The check to keep for that gap is a read of the synthesized template, scoped to the singleton's role: list the actions of every statement on `*` that reaches that role and fail on any that is not `cloudfront:CreateInvalidation` or `cloudfront:GetInvalidation`. A statement reaches the role through an `AWS::IAM::Policy` or an `AWS::IAM::ManagedPolicy` whose `Roles` hold the role's `Ref`, through an `AWS::IAM::RolePolicy` whose `RoleName` is the role's `Ref`, through an `AWS::IAM::ManagedPolicy` that the role's own `ManagedPolicyArns` name by `Ref` (what `role.addManagedPolicy` writes, and the policy then has no `Roles`), or through the inline `Policies` of the `AWS::IAM::Role` itself; all five count. Grants on any other construct's role (X-Ray tracing, log retention) are not read, so a legitimate `*` grant elsewhere in your stack does not fail the check. `test/nag.test.ts` does this (`unexpectedActionsOnWildcardResource`) and a planted `sqs:SendMessage` on `*`, by any of the five routes, makes it fail; copy it into your own stack's test.

If your own deployments need a finding that is not in the list, add that one name to your `appliesTo` and give the reason.
