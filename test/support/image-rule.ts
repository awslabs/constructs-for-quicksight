// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The ONE image rule of the CI tests: test/gitlab-ci.test.ts reads it over .gitlab-ci.yml and test/github-actions.test.ts over
 * the workflows, so a registry admitted, or an exception added, here reaches both. The rule is a digest-pinned reference on
 * public.ecr.aws (a Docker Hub image through public.ecr.aws/docker/library/<name>@sha256:...; a tag beside the digest is
 * admitted as documentation, the Go image keeps `1.26`; a non-official image such as the Chrome image sits under its
 * publisher's alias, `public.ecr.aws/<alias>/<name>@sha256:...`, and is read under the same rule), or the ONE named
 * exception, the .NET SDK image on MCR, which has no ECR Public mirror. A tag alone is never a pin; no other registry is
 * admitted.
 *
 * This file is a helper, not a test: the root jest config collects only *.test.ts.
 */

export const digestPinned =
  /^public\.ecr\.aws\/[a-z0-9/_.-]+(:[A-Za-z0-9._-]+)?@sha256:[0-9a-f]{64}$/;
export const mcrDotnetSdk =
  /^mcr\.microsoft\.com\/dotnet\/sdk(:[A-Za-z0-9._-]+)?@sha256:[0-9a-f]{64}$/;

/** What is wrong with `reference` under the rule, or `undefined` when the rule admits it. */
export function imageReferenceProblem(reference: string): string | undefined {
  if (digestPinned.test(reference) || mcrDotnetSdk.test(reference)) return undefined;
  return `image ${reference} is not a digest-pinned public.ecr.aws reference or the mcr.microsoft.com/dotnet/sdk exception`;
}
