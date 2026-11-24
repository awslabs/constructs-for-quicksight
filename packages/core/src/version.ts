// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Build metadata of the @cfq/core package.
 *
 * `PACKAGE_VERSION` is read from `package.json` when the module loads, so it equals the package's
 * version in every state, including a release build that bumps `package.json` for the length of the
 * build. jsii stores only the member's type in the assembly; the language bindings read a static
 * constant through the jsii kernel at runtime, so the computed value reaches every language target.
 * `../package.json` resolves to the package root from both `src/` and `lib/`. The member is not named
 * `VERSION`: a member named like its class makes jsii rename the class `_Version` in C# (JSII5019).
 */
export class Version {
  /** The version of @cfq/core; read from the `version` field of its package.json at load time. */
  public static readonly PACKAGE_VERSION: string =
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require('../package.json') as { version: string }).version;

  private constructor() {}
}
