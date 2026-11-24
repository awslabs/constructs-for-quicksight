// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';

// docs/quickstart.md ends with a CDK snippet. fixtures/quickstart-stack/stack.ts is that snippet with the package name
// replaced by the source path (this package cannot import itself by name), so the page is type-checked and run here.
const PAGE = path.join(__dirname, '..', '..', '..', 'docs', 'quickstart.md');
const FIXTURE = path.join(__dirname, 'fixtures', 'quickstart-stack', 'stack.ts');

function stackSnippets(): string[] {
  const page = fs.readFileSync(PAGE, 'utf8');
  return [...page.matchAll(/```typescript\n([\s\S]*?)\n```/g)]
    .map((m) => m[1])
    .filter((block) => block.includes('new QuickSightStack('));
}

describe('docs/quickstart.md CDK snippet', () => {
  it('is the fixture stack, byte for byte, apart from the import path of @cfq/cdk', () => {
    const blocks = stackSnippets();
    expect(blocks).toHaveLength(1);
    const asFixture = blocks[0].replace("from '@cfq/cdk'", "from '../../../src'") + '\n';
    expect(asFixture).toBe(fs.readFileSync(FIXTURE, 'utf8'));
  });

  it('builds a stack from the app without throwing', () => {
    expect(() => {
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require('./fixtures/quickstart-stack/stack');
      });
    }).not.toThrow();
  });
});
