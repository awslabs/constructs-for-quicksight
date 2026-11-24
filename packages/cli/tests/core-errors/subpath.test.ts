// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { RuleSeverity } from '@cfq/core';
import * as core from '@cfq/core';
import { fileStem, shortenFileName, writePrivate } from '@cfq/core/assembly';
import { CfqError, ValidationError } from '@cfq/core/errors';

describe('@cfq/core/assembly under the cli tsconfig', () => {
  it('resolves the assembly entry, the three helpers are functions, and the barrel does not export them', () => {
    expect(typeof fileStem).toBe('function');
    expect(typeof shortenFileName).toBe('function');
    expect(typeof writePrivate).toBe('function');
    expect((core as unknown as Record<string, unknown>).writePrivate).toBeUndefined();
    expect(shortenFileName(fileStem('App/Sales'))).toBe('App%2FSales'); // the bytes are pinned in tests/paths.test.ts; this pins the resolution
    // the helpers are outside the jsii assembly: the root index does not export them (the jsii root surface is unchanged)
    expect((core as unknown as Record<string, unknown>).fileStem).toBeUndefined();
    expect((core as unknown as Record<string, unknown>).shortenFileName).toBeUndefined();
  });
});

describe('@cfq/core/errors under the cli tsconfig', () => {
  it('resolves the subpath, the class sets name only, and the barrel does not export it', () => {
    // ValidationError takes the findings; the message is the detail alone, with no `<ClassName>: ` prefix
    const e = new ValidationError([
      {
        ruleId: 'CFQ-LAYOUT-001',
        severity: RuleSeverity.ERROR,
        path: 'Sheets[0]',
        message: 'overlap',
      },
    ]);
    expect(e).toBeInstanceOf(Error);
    expect(e).toBeInstanceOf(CfqError); // core's base, imported from @cfq/core/errors: the cli's exit-code base is CliExitError and is not this class
    expect(e.name).toBe('ValidationError');
    expect(e.message).not.toMatch(/^ValidationError: /);
    expect(e.message).toContain('CFQ-LAYOUT-001');
    expect(ValidationError.isValidationError(e)).toBe(true);
    // the classes are outside the jsii assembly: the root index does not export them
    expect((core as unknown as Record<string, unknown>).ValidationError).toBeUndefined();
  });
});
