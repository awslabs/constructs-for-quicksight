// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..');

const CFQCORE = 'github.com/awslabs/constructs-for-quicksight-go/cfqcore';

interface GoModule {
  /** The go.mod, relative to the repository root. */
  readonly file: string;
  /** Where its committed replace has to point: the pacmak output, relative to the go.mod. */
  readonly target: string;
}

/** Every Go module in the repository; each one requires cfqcore. */
const MODULES: readonly GoModule[] = [
  { file: 'adapters/go/cfq-ent/go.mod', target: '../../../packages/core/dist/go/cfqcore' },
  { file: 'adapters/go/cfq-gorm/go.mod', target: '../../../packages/core/dist/go/cfqcore' },
  { file: 'adapters/go/cfqwire/go.mod', target: '../../../packages/core/dist/go/cfqcore' },
  { file: 'smoke/go/go.mod', target: '../../packages/core/dist/go/cfqcore' },
];

/**
 * cfqcore is the Go package that jsii-pacmak generates from @cfq/core. It is not published, so
 * each of these modules requires it at v0.0.0 and resolves it only through a `replace` that points
 * at the pacmak output under packages/core/dist/go. That line has to stay committed, and it has to
 * stay relative. The documented flow (yarn build, yarn pacmak, then `go test ./...` in an adapter)
 * has nothing else to find cfqcore with, and the adapter READMEs say that go.mod already carries
 * the line. CI cannot catch its loss: the CI adapter job runs `go mod edit -replace` with an
 * absolute path before it vets and tests, so a go.mod without the line passes there and fails on
 * every other checkout. An absolute path committed here would fail the same way, because it names
 * one machine's tree.
 */
describe('Go modules resolve cfqcore through a committed relative replace', () => {
  test.each(MODULES)('$file carries the relative cfqcore replace', ({ file, target }) => {
    const text = readFileSync(join(root, file), 'utf8');
    const lines = text.split('\n').map((line) => line.trimEnd());
    const prefix = `replace ${CFQCORE} => `;
    const replaces = lines.filter((line) => line.startsWith(prefix));
    const targets = replaces.map((line) => line.slice(prefix.length));
    // The path CI injects is absolute; a committed replace never names one.
    expect(targets.filter((path) => !path.startsWith('../'))).toEqual([]);
    expect(replaces).toEqual([`${prefix}${target}`]);
  });
});
