// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as path from 'node:path';
import * as vendored from '../src/reserved-words';

// jsii's package.json `exports` does not list lib/reserved-words, so `require('jsii/lib/reserved-words')`
// is refused (ERR_PACKAGE_PATH_NOT_EXPORTED). package.json is exported; the file is read by absolute path.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const jsii = require(
  path.join(path.dirname(require.resolve('jsii/package.json')), 'lib', 'reserved-words.js'),
) as Record<string, Iterable<string>>;

const NAMES = ['CSHARP_RESERVED', 'JAVA_RESERVED', 'PYTHON_RESERVED', 'GO_RESERVED'] as const;

describe('vendored reserved words', () => {
  it.each(NAMES)('%s equals the installed jsii list', (name) => {
    expect(jsii[name]).toBeDefined();
    expect([...(vendored as Record<string, ReadonlySet<string>>)[name]!].sort()).toEqual(
      [...jsii[name]!].sort(),
    );
  });
});
