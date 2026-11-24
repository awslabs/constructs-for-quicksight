// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ok, failFindings, failError, guarded } from '../src/result';
import { RuleSeverity } from '@cfq/core';
import type { RuleFinding } from '@cfq/core';

const finding: RuleFinding = {
  ruleId: 'CFQ-LAYOUT-001',
  severity: RuleSeverity.ERROR,
  path: '$.Sheets[0]',
  message: 'example',
};

describe('result helpers', () => {
  test('ok wraps structuredContent and mirrors it as JSON text', () => {
    const r = ok({ types: ['DECIMAL'] });
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent).toEqual({ types: ['DECIMAL'] });
    expect(r.content).toEqual([
      { type: 'text', text: JSON.stringify({ types: ['DECIMAL'] }, null, 2) },
    ]);
  });

  test('failFindings is an error result carrying the findings', () => {
    const r = failFindings([finding]);
    expect(r.isError).toBe(true);
    expect(r.structuredContent).toEqual({ findings: [finding] });
    expect(r.content[0].text).toContain('CFQ-LAYOUT-001');
  });

  test('failError keeps the error name in structuredContent and makes the message alone the text', () => {
    const e = new Error('The dashboard does not exist');
    e.name = 'ResourceNotFoundException';
    const r = failError(e);
    expect(r.isError).toBe(true);
    expect(r.structuredContent).toEqual({
      error: { name: 'ResourceNotFoundException', message: 'The dashboard does not exist' },
    });
    // The isError rule: content[0].text === message, no class-name prefix, no wrapper.
    // The name travels in structuredContent.error.name only.
    expect(r.content).toEqual([{ type: 'text', text: 'The dashboard does not exist' }]);
    expect(r.content[0].text).toBe(e.message);
  });

  test('maps a thrown string to UnknownError', () => {
    const r = failError('boom');
    expect(r.structuredContent).toEqual({ error: { name: 'UnknownError', message: 'boom' } });
    expect(r.content[0].text).toBe('boom');
    expect(failError(undefined).structuredContent).toEqual({
      error: { name: 'UnknownError', message: 'undefined' },
    });
  });

  test('guarded converts a throw into failError and passes results through', async () => {
    const throwing = guarded(async () => {
      throw new TypeError('bad');
    });
    const r = await throwing({});
    expect(r.isError).toBe(true);
    expect(r.structuredContent).toEqual({ error: { name: 'TypeError', message: 'bad' } });
    const passing = guarded(async () => ok({ a: 1 }));
    expect((await passing({})).structuredContent).toEqual({ a: 1 });
  });
});
