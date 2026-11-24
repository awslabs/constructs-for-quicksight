// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { Expressions, TypeInference } from '@cfq/core';
// The module-internal batch scope is outside the package index; the compiled module is reached by path.
import * as typeInferenceModule from '../../core/lib/expr/type-inference';
import { connect, callTool } from './helpers/connect';
import { salesSchema } from './helpers/fixtures';
import { MAX_DEFINITION_BYTES } from '../src/limits';

describe('infer_types', () => {
  let h: Awaited<ReturnType<typeof connect>>;
  beforeEach(async () => {
    h = await connect();
  });
  afterEach(async () => {
    await h.close();
  });

  test('returns one type per expression, in order', async () => {
    const exprs = ['sum({sales})', '{region}', 'count({order_date})'];
    const ti = new TypeInference();
    const expected = exprs.map((e) => ti.infer(Expressions.parse(e), salesSchema, []));
    const r = await callTool(h.client, 'infer_types', { expressions: exprs, schema: salesSchema });
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent).toEqual({ types: expected });
    expect(expected[1]).toBe('STRING');
  });

  test('calculatedFields reach TypeInference.infer, so an expression that references a sibling type-checks', async () => {
    // {margin} is not a column; it resolves through the calculatedFields argument of infer.
    const exprs = ['sum({sales})', '{region}', '{margin} * 2'];
    const siblings = { margin: Expressions.parse('{sales} * 0.2') };
    const ti = new TypeInference();
    const expected = exprs.map((e) => ti.infer(Expressions.parse(e), salesSchema, [], siblings));
    const r = await callTool(h.client, 'infer_types', {
      expressions: exprs,
      schema: salesSchema,
      calculatedFields: { margin: '{sales} * 0.2' },
      analysisContext: true,
    });
    expect(r.structuredContent).toEqual({ types: expected });
    expect(expected[2]).toBe('DECIMAL');
  });

  test('fails the whole call on one bad expression, naming its index; no partial types', async () => {
    const r = await callTool(h.client, 'infer_types', {
      expressions: ['sum({sales})', 'sum({sales}', '{region}'],
      schema: salesSchema,
    });
    expect(r.isError).toBe(true);
    const sc = r.structuredContent as { error: { name: string; message: string }; types?: unknown };
    expect(sc.types).toBeUndefined();
    expect(sc.error.name).toBe('ExpressionIndexError');
    expect(sc.error.message).toMatch(/^expressions\[1\]: ParseError: /);
  });

  test('a type error fails the whole call with the findings, each path naming the expression index', async () => {
    const r = await callTool(h.client, 'infer_types', {
      expressions: ['sum({sales})', '{missing} + {sales}'],
      schema: salesSchema,
    });
    expect(r.isError).toBe(true);
    const sc = r.structuredContent as {
      error?: unknown;
      types?: unknown;
      findings: { ruleId: string; path: string }[];
    };
    expect(sc.types).toBeUndefined();
    expect(sc.error).toBeUndefined();
    const ids = sc.findings.map((f) => f.ruleId);
    expect(ids).toContain('CFQ-EXPR-001');
    expect(ids).toContain('CFQ-EXPR-014');
    expect(sc.findings.every((f) => f.path.startsWith('expressions[1]'))).toBe(true);
  });

  test('a sibling calculated field that does not parse fails the whole call with SiblingParseError', async () => {
    const r = await callTool(h.client, 'infer_types', {
      expressions: ['sum({sales})'],
      schema: salesSchema,
      calculatedFields: { margin: '{sales} *' },
    });
    expect(r.isError).toBe(true);
    const sc = r.structuredContent as { error: { name: string }; types?: unknown };
    expect(sc.types).toBeUndefined();
    expect(sc.error.name).toBe('SiblingParseError');
  });

  test('malformed input: an empty expressions array is refused', async () => {
    const r = await callTool(h.client, 'infer_types', { expressions: [], schema: salesSchema });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/Input validation error/);
  });

  test('one sibling scope serves every expression of a call', async () => {
    const calculatedFields: { [name: string]: string } = {};
    for (let i = 0; i < 20; i++) calculatedFields[`s${i}`] = `{sales} * ${i + 1}`;
    const expressions = Array.from({ length: 50 }, (_, i) => `{s${i % 20}} + {s${(i + 1) % 20}}`);
    const spy = jest.spyOn(typeInferenceModule, 'createSiblingScope');
    try {
      const r = await callTool(h.client, 'infer_types', {
        expressions,
        schema: salesSchema,
        calculatedFields,
      });
      expect(r.isError).toBeUndefined();
      expect((r.structuredContent as { types: unknown[] }).types).toHaveLength(50);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  test('a call under the budget answers every expression', async () => {
    const expressions = [
      'sum({sales})',
      '{region}',
      'count({order_date})',
      '{sales} * 2',
      'max({sales})',
    ];
    const ti = new TypeInference();
    const expected = expressions.map((e) => ti.infer(Expressions.parse(e), salesSchema, []));
    const r = await callTool(h.client, 'infer_types', { expressions, schema: salesSchema });
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent).toEqual({ types: expected });
    const single = await callTool(h.client, 'check_expression', {
      expression: 'sum({sales})',
      schema: salesSchema,
    });
    expect(single.isError).toBeUndefined();
  });

  test('a chain of 5,000 sibling references is one CFQ-EXPR-014 finding, not a RangeError', async () => {
    const calculatedFields: { [name: string]: string } = {};
    for (let i = 0; i < 5000; i++) calculatedFields[`c${i}`] = `{c${i + 1}}`;
    calculatedFields.c5000 = '{x}';
    const r = await callTool(h.client, 'infer_types', {
      expressions: ['{c0}'],
      schema: [{ name: 'x', qsType: 'INTEGER' }],
      calculatedFields,
    });
    expect(r.isError).toBe(true);
    const sc = r.structuredContent as { findings?: { ruleId: string; message: string }[] } & {
      error?: unknown;
    };
    expect(sc.error).toBeUndefined();
    expect(sc.findings).toHaveLength(1);
    expect(sc.findings![0].ruleId).toBe('CFQ-EXPR-014');
    expect(sc.findings![0].message).toBe(
      'Calculated fields nest deeper than 256 levels: c0 -> ... -> c256',
    );
  });

  describe('input caps', () => {
    type Failure = { error: { name: string; message: string } };

    test('expressions over 5 MiB are refused with InputTooLargeError, not ExpressionIndexError', async () => {
      const r = await callTool(h.client, 'infer_types', {
        expressions: ['x'.repeat(MAX_DEFINITION_BYTES)],
        schema: salesSchema,
      });
      expect(r.isError).toBe(true);
      const { error } = r.structuredContent as Failure;
      expect(error.name).toBe('InputTooLargeError');
      expect(error.message).toMatch(
        /^infer_types arguments is \d+ bytes of JSON; the limit is 5242880 bytes$/,
      );
    });

    test('1,001 expressions are refused by input validation; 1,000 pass', async () => {
      const refused = await callTool(h.client, 'infer_types', {
        expressions: Array.from({ length: 1001 }, () => '1'),
        schema: salesSchema,
      });
      expect(refused.isError).toBe(true);
      expect(refused.content[0].text).toMatch(/Input validation error/);
      const accepted = await callTool(h.client, 'infer_types', {
        expressions: Array.from({ length: 1000 }, () => '1'),
        schema: salesSchema,
      });
      expect(accepted.isError).toBeUndefined();
      expect((accepted.structuredContent as { types: unknown[] }).types).toHaveLength(1000);
    });

    test('an expression of 250,001 bytes among three is ExpressionTooLargeError naming its index', async () => {
      const r = await callTool(h.client, 'infer_types', {
        expressions: ['1', '1'.repeat(250001), '2'],
        schema: salesSchema,
      });
      expect(r.isError).toBe(true);
      const { error } = r.structuredContent as Failure;
      expect(error.name).toBe('ExpressionTooLargeError');
      expect(error.message).toBe('expressions[1] is 250001 bytes; the limit is 250000 bytes');
    });

    test('a sibling text over 250,000 bytes is ExpressionTooLargeError naming the field', async () => {
      const r = await callTool(h.client, 'infer_types', {
        expressions: ['{sales}'],
        schema: salesSchema,
        calculatedFields: { big: '{sales}+'.repeat(35000) + '{sales}' },
      });
      expect(r.isError).toBe(true);
      const { error } = r.structuredContent as Failure;
      expect(error.name).toBe('ExpressionTooLargeError');
      expect(error.message).toMatch(
        /^calculatedFields\["big"\] is \d+ bytes; the limit is 250000 bytes$/,
      );
    });
  });
});
