// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'node:crypto';

/**
 * The commit that the tag v1.0.0 is pinned to: the one that `verify-tag` of release.yml names. It predates the release workflow
 * and the constraints file of the adapter build, so v1.0.0 is released by a dispatch, which takes the constraints file from the head
 * of the default branch. Nothing builds the adapter of this commit before that dispatch, and no run of CI has. What is known of it
 * is its pyproject.toml, held below to its blob id. test/github-actions.test.ts reads the build requirement of that file against
 * tools/adapter-build-constraints.txt, the file that the dispatch uses, and test/release-channel.test.ts holds what RELEASE.md says
 * of that requirement and of the version of that adapter to it.
 *
 * Delete this module and the tests that import it once the v1.0.0 Release is published and GitHub reports it as immutable: the
 * special case of the tag v1.0.0 in verify-tag goes with it.
 */
export const V1_COMMIT = 'c62551e59cf01ad86a26b9e347be79dc71a41133';

/**
 * The id that git gives the pyproject.toml of the adapter at V1_COMMIT: `git rev-parse <commit>:adapters/python/cfq-sqlalchemy/pyproject.toml`.
 * The text below is held to it by its own blob id, so a clone with no history checks it too.
 */
export const V1_ADAPTER_PYPROJECT_BLOB = '78c3239c339665a35e1512f4bf392aae2d55a939';

/** The text of the pyproject.toml of the Python adapter at V1_COMMIT, byte for byte. */
export const V1_ADAPTER_PYPROJECT_TEXT = `[build-system]
requires = ["hatchling>=1.25"]
build-backend = "hatchling.build"

[project]
name = "cfq-sqlalchemy"
version = "1.0.0"
description = "SQLAlchemy and SQLModel metadata to constructs-for-quicksight TableSchema"
readme = "README.md"
license = "Apache-2.0"
requires-python = ">=3.10"
dependencies = [
  "cfq-core",
  "sqlalchemy>=2.0,<3",
]

[project.optional-dependencies]
sqlmodel = ["sqlmodel>=0.0.22"]
test = ["pytest>=8"]

[tool.hatch.build.targets.wheel]
packages = ["src/cfq_sqlalchemy"]

[tool.pytest.ini_options]
testpaths = ["tests"]
`;

/** The id that git gives a blob that holds this text: the sha1 of `blob <size in bytes>`, a NUL byte and the bytes. */
export function gitBlobId(text: string): string {
  const bytes = Buffer.from(text, 'utf8');
  return createHash('sha1')
    .update(Buffer.concat([Buffer.from(`blob ${bytes.length}`), Buffer.from([0]), bytes]))
    .digest('hex');
}
