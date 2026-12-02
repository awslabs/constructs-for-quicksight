// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** The options of the `init` generator, as schema.json declares them. tests/package.test.ts compares the two. */
export interface InitGeneratorSchema {
  /** The Nx project whose package.json receives the dependencies. */
  project: string;
  /** Also add @cfq/cdk. Defaults to true. */
  withCdk?: boolean;
  /** The release to pin, for example 1.0.0. Required unless checkout is given, and not allowed with it. */
  version?: string;
  /** The absolute path of the checkout whose built tarballs the dependencies point at, in place of a release. */
  checkout?: string;
}
