// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { connect, callTool } from './helpers/connect';
import { salesSchema } from './helpers/fixtures';
import {
  MAX_INFER_WALL_MS,
  ExpressionTooLargeError,
  MAX_EXPRESSION_BYTES,
  assertExpressionWithinLimit,
  MAX_DEFINITION_BYTES,
  MAX_RENDERED_HTML_BYTES,
  MAX_TEX_BYTES,
  MAX_INLINE_SOURCE_BYTES,
  RENDER_TIMEOUT_MS,
  renderTimeoutFinding,
  TexTooLargeError,
  byteLength,
  assertTexWithinLimit,
  assertWithinLimit,
  renderedHtmlFinding,
  InputTooLargeError,
} from '../src/limits';

describe('limits', () => {
  test('MAX_DEFINITION_BYTES is 5 MiB', () => {
    expect(MAX_DEFINITION_BYTES).toBe(5 * 1024 * 1024);
  });

  test('byteLength counts UTF-8 bytes of the JSON serialization, not characters', () => {
    // "é" is one character and two UTF-8 bytes; JSON.stringify keeps it as is.
    expect(byteLength({ a: 'é' })).toBe(Buffer.byteLength(JSON.stringify({ a: 'é' }), 'utf8'));
    expect(byteLength({ a: 'é' })).toBeGreaterThan(JSON.stringify({ a: 'é' }).length);
  });

  test('accepts exactly the limit', () => {
    // {"s":"<n x's>"} is n + 8 bytes.
    const value = { s: 'x'.repeat(MAX_DEFINITION_BYTES - 8) };
    expect(byteLength(value)).toBe(MAX_DEFINITION_BYTES);
    expect(() => assertWithinLimit(value, 'definition')).not.toThrow();
  });

  test('refuses one byte over with a named, typed error', () => {
    const value = { s: 'x'.repeat(MAX_DEFINITION_BYTES - 7) };
    expect(byteLength(value)).toBe(MAX_DEFINITION_BYTES + 1);
    let caught: unknown;
    try {
      assertWithinLimit(value, 'definition');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(InputTooLargeError);
    const err = caught as InputTooLargeError;
    expect(err.name).toBe('InputTooLargeError');
    expect(err.label).toBe('definition');
    expect(err.bytes).toBe(MAX_DEFINITION_BYTES + 1);
    expect(err.limit).toBe(MAX_DEFINITION_BYTES);
    expect(err.message).toBe('definition is 5242881 bytes of JSON; the limit is 5242880 bytes');
  });
});

describe('expression limits', () => {
  test('MAX_EXPRESSION_BYTES is 250,000, the parser length cap', () => {
    expect(MAX_EXPRESSION_BYTES).toBe(250000);
  });

  test('text of exactly the limit is accepted, counted in UTF-8 bytes', () => {
    expect(() => assertExpressionWithinLimit('x'.repeat(MAX_EXPRESSION_BYTES), 'e')).not.toThrow();
    expect(() =>
      assertExpressionWithinLimit('é'.repeat(MAX_EXPRESSION_BYTES / 2), 'e'),
    ).not.toThrow();
  });

  test('text one byte over is refused with a named error carrying the label and both sizes', () => {
    let caught: unknown;
    try {
      assertExpressionWithinLimit('x'.repeat(MAX_EXPRESSION_BYTES + 1), 'expressions[3]');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ExpressionTooLargeError);
    const err = caught as ExpressionTooLargeError;
    expect(err.name).toBe('ExpressionTooLargeError');
    expect(err.label).toBe('expressions[3]');
    expect(err.bytes).toBe(MAX_EXPRESSION_BYTES + 1);
    expect(err.limit).toBe(MAX_EXPRESSION_BYTES);
    expect(err.message).toBe('expressions[3] is 250001 bytes; the limit is 250000 bytes');
    expect(() =>
      assertExpressionWithinLimit('é'.repeat(MAX_EXPRESSION_BYTES / 2 + 1), 'e'),
    ).toThrow(ExpressionTooLargeError);
  });
});

describe('formula limits', () => {
  test('the TeX limit is 64 KiB and the rendered page limit is 1 MiB', () => {
    expect(MAX_TEX_BYTES).toBe(64 * 1024);
    expect(MAX_RENDERED_HTML_BYTES).toBe(1024 * 1024);
    expect(RENDER_TIMEOUT_MS).toBe(2000);
    expect(MAX_INLINE_SOURCE_BYTES).toBe(65536);
  });

  test('the timeout finding names the bound', () => {
    expect(renderTimeoutFinding(2000)).toBe(
      'rendering did not finish within 2000 ms; shorten the formula or remove macro definitions',
    );
  });

  test('TeX of exactly the limit is accepted, counted in UTF-8 bytes', () => {
    expect(() => assertTexWithinLimit('x'.repeat(MAX_TEX_BYTES))).not.toThrow();
    // Two bytes per character: half the limit in characters is the limit in bytes.
    expect(() => assertTexWithinLimit('é'.repeat(MAX_TEX_BYTES / 2))).not.toThrow();
  });

  test('TeX one byte over the limit is refused with a named error carrying both sizes', () => {
    let caught: unknown;
    try {
      assertTexWithinLimit('x'.repeat(MAX_TEX_BYTES + 1));
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(TexTooLargeError);
    const err = caught as TexTooLargeError;
    expect(err.name).toBe('TexTooLargeError');
    expect(err.bytes).toBe(MAX_TEX_BYTES + 1);
    expect(err.limit).toBe(MAX_TEX_BYTES);
    expect(err.message).toBe(
      `tex is ${MAX_TEX_BYTES + 1} bytes; the limit is ${MAX_TEX_BYTES} bytes`,
    );
    expect(() => assertTexWithinLimit('é'.repeat(MAX_TEX_BYTES / 2 + 1))).toThrow(TexTooLargeError);
  });

  test('a rendered page of exactly the limit has no finding; one byte over names both sizes', () => {
    expect(renderedHtmlFinding(MAX_RENDERED_HTML_BYTES)).toBeUndefined();
    expect(renderedHtmlFinding(0)).toBeUndefined();
    const message = renderedHtmlFinding(MAX_RENDERED_HTML_BYTES + 1);
    expect(message).toBe(
      `the rendered output is ${MAX_RENDERED_HTML_BYTES + 1} bytes, over the ${MAX_RENDERED_HTML_BYTES}-byte limit; shorten the formula`,
    );
  });
});

describe('infer_types wall budget', () => {
  let h: Awaited<ReturnType<typeof connect>>;
  beforeEach(async () => {
    h = await connect();
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await h.close();
  });

  test('an infer_types call over the wall budget stops with a named refusal', async () => {
    expect(MAX_INFER_WALL_MS).toBe(10000);
    // Each clock read advances 4000 ms: the start read is 0, the checks at the top of the loop read 4000, 8000
    // and 12000, so the third expression is the first one over the 10000 ms budget.
    let now = -4000;
    jest.spyOn(Date, 'now').mockImplementation(() => {
      now += 4000;
      return now;
    });
    const r = await callTool(h.client, 'infer_types', {
      expressions: ['sum({sales})', '{region}', 'count({order_date})'],
      schema: salesSchema,
    });
    expect(r.isError).toBe(true);
    const sc = r.structuredContent as { error: { name: string; message: string }; types?: unknown };
    expect(sc.types).toBeUndefined();
    expect(sc.error.name).toBe('ToolBudgetExceededError');
    expect(sc.error.message).toContain('stopped after 2 of 3 expressions');
    expect(sc.error.message).toContain('10000 ms');
  });
});
