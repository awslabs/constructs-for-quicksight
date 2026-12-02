// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** The options of the `init` generator, as schema.json declares them. tests/package.test.ts compares the two. */
export interface InitGeneratorSchema {
  /** The Nx project whose package.json receives the dependencies. */
  project: string;
  /** Also add @cfq/cdk. Defaults to true. */
  withCdk?: boolean;
  /** The release to pin, for example 1.0.0. Defaults to the version of this plugin. Not with checkout. */
  version?: string;
  /** The absolute path of a checkout whose built tarballs the dependencies point at, in place of a release. */
  checkout?: string;
}
