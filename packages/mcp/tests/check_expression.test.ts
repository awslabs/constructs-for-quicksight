// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QsType, RuleSeverity, Expressions, TypeInference, ExpressionValidator } from '@cfq/core';
import { ParseError } from '@cfq/core/errors';
import { connect, callTool } from './helpers/connect';
import { salesSchema } from './helpers/fixtures';
import { MAX_DEFINITION_BYTES } from '../src/limits';

describe('check_expression', () => {
  let h: Awaited<ReturnType<typeof connect>>;
  beforeEach(async () => {
    h = await connect();
  });
  afterEach(async () => {
    await h.close();
  });

  test('sum({sales}) against the schema returns the inferred qsType and the validator findings', async () => {
    const expr = Expressions.parse('sum({sales})');
    const expectedType = new TypeInference().infer(expr, salesSchema, []);
    const expectedFindings = new ExpressionValidator().validate(expr, {
      schema: salesSchema,
      parameters: [],
      aggregationAllowed: true,
    });
    const r = await callTool(h.client, 'check_expression', {
      expression: 'sum({sales})',
      schema: salesSchema,
    });
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent).toEqual({ qsType: expectedType, findings: expectedFindings });
    expect(Object.values(QsType)).toContain((r.structuredContent as { qsType: string }).qsType);
  });

  test('calculatedFields reach both the validator (ExpressionContext.calculatedFields) and TypeInference.infer; analysisContext is passed through', async () => {
    // {margin} is a sibling calculated field, not a column: it type-checks only because infer receives calculatedFields.
    const siblings = { margin: Expressions.parse('{sales} * 0.2') };
    const expr = Expressions.parse('sum({margin})');
    const ctx = {
      schema: salesSchema,
      parameters: [],
      aggregationAllowed: true,
      calculatedFields: siblings,
      analysisContext: true,
    };
    const expectedFindings = new ExpressionValidator().validate(expr, ctx);
    const expectedType = new TypeInference().infer(expr, salesSchema, [], siblings);
    const r = await callTool(h.client, 'check_expression', {
      expression: 'sum({margin})',
      schema: salesSchema,
      calculatedFields: { margin: '{sales} * 0.2' },
      analysisContext: true,
    });
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent).toEqual({ qsType: expectedType, findings: expectedFindings });
    expect(expectedType).toBe('DECIMAL');
  });

  test('a sibling calculated field that does not parse fails the call with SiblingParseError naming the field', async () => {
    const r = await callTool(h.client, 'check_expression', {
      expression: 'sum({sales})',
      schema: salesSchema,
      calculatedFields: { margin: '{sales} *' },
    });
    expect(r.isError).toBe(true);
    const sc = r.structuredContent as {
      error: { name: string; message: string };
      findings?: unknown;
    };
    expect(sc.findings).toBeUndefined();
    expect(sc.error.name).toBe('SiblingParseError');
    expect(sc.error.message).toMatch(/^calculatedFields\.margin: ParseError: .* \(position \d+\)$/);
  });

  test('a parameter reference with no parameters supplied is an error result, not a crash', async () => {
    const r = await callTool(h.client, 'check_expression', {
      expression: '{sales} * ${factor}',
      schema: salesSchema,
    });
    expect(r.isError).toBe(true);
    const sc = r.structuredContent as { findings?: unknown[]; error?: { name: string } };
    // Either the validator reports the unknown parameter as a finding, or TypeInference throws ExpressionTypeError; both are structured.
    expect(sc.findings !== undefined || sc.error !== undefined).toBe(true);
  });

  test('a parameter reference with parameters supplied type-checks', async () => {
    const r = await callTool(h.client, 'check_expression', {
      expression: '{sales} * ${factor}',
      schema: salesSchema,
      parameters: [{ name: 'factor', qsType: 'DECIMAL' }],
    });
    expect((r.structuredContent as { qsType: string }).qsType).toBe('DECIMAL');
  });

  test('malformed input: the retired key `params` is refused by the SDK (the input spells `parameters`)', async () => {
    const r = await callTool(h.client, 'check_expression', {
      expression: '{sales}',
      schema: salesSchema,
      params: [],
    });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/Input validation error/);
  });

  test('a syntax error is an isError result carrying one ERROR finding with the ParseError position', async () => {
    let position = -1;
    try {
      Expressions.parse('sum({sales}');
    } catch (e) {
      if (ParseError.isParseError(e)) position = (e as ParseError).position;
    }
    expect(position).toBeGreaterThanOrEqual(0);
    const r = await callTool(h.client, 'check_expression', {
      expression: 'sum({sales}',
      schema: salesSchema,
    });
    expect(r.isError).toBe(true);
    const sc = r.structuredContent as {
      findings: Array<{ ruleId: string; severity: string; path: string; message: string }>;
      error?: unknown;
    };
    expect(sc.error).toBeUndefined();
    expect(sc.findings).toHaveLength(1);
    expect(sc.findings[0].ruleId).toBe('CFQ-EXPR-000');
    expect(sc.findings[0].severity).toBe(RuleSeverity.ERROR);
    expect(sc.findings[0].path).toBe(`expression[${position}]`);
    expect(sc.findings[0].message).toContain(`position ${position}`);
  });

  test('a catalog function called with an argument count no arity admits reports the arity text', async () => {
    // The parser yields an UnknownCall whose arityError names the function and the counts, and TypeInference.infer
    // throws that text as the ExpressionTypeError message (the rule id stays CFQ-EXPR-010). This tool adds no text
    // of its own, so the result carries core's message unchanged. The validator reports the same text as its
    // CFQ-EXPR-010 finding, which the assertions below read from core, so the two routes to the user cannot say
    // different things. The expected message is read from core and not spelled here; `abs` is a one-argument
    // catalog function, and if the catalog admits three arguments for it, swap in another one-argument function.
    const text = 'abs({sales}, {sales}, {sales})';
    let expected = '';
    try {
      new TypeInference().infer(Expressions.parse(text), salesSchema, []);
    } catch (e) {
      expected = (e as Error).message;
    }
    expect(expected).toContain('abs');
    expect(expected).toContain('3');
    const findings = new ExpressionValidator().validate(Expressions.parse(text), {
      schema: salesSchema,
      parameters: [],
      aggregationAllowed: true,
    });
    const arity = findings.filter((f) => f.ruleId === 'CFQ-EXPR-010');
    expect(arity).toHaveLength(1);
    expect(arity[0].message).toBe(expected);
    const r = await callTool(h.client, 'check_expression', {
      expression: text,
      schema: salesSchema,
    });
    // The validator's finding stays in the list and the inference throw adds one more finding with the same text;
    // the throw no longer replaces the list with a bare error.
    expect(r.isError).toBe(true);
    const sc = r.structuredContent as {
      error?: unknown;
      qsType?: unknown;
      findings: { ruleId: string; severity: string; message: string }[];
    };
    expect(sc.error).toBeUndefined();
    expect(sc.qsType).toBeUndefined();
    expect(sc.findings.map((f) => f.ruleId)).toEqual(['CFQ-EXPR-010', 'CFQ-EXPR-014']);
    expect(sc.findings.map((f) => f.message)).toEqual([expected, expected]);
    expect(sc.findings.every((f) => f.severity === RuleSeverity.ERROR)).toBe(true);
  });

  test('an expression with a validator finding and an inference throw returns both', async () => {
    // {missing} is not a column: the validator reports CFQ-EXPR-001 and skips its own type pass, and
    // TypeInference.infer throws for the same reference. Both reach the caller.
    const r = await callTool(h.client, 'check_expression', {
      expression: '{missing} + {sales}',
      schema: salesSchema,
    });
    expect(r.isError).toBe(true);
    const sc = r.structuredContent as {
      error?: unknown;
      findings: { ruleId: string; message: string }[];
    };
    expect(sc.error).toBeUndefined();
    const ids = sc.findings.map((f) => f.ruleId);
    expect(ids).toContain('CFQ-EXPR-001');
    expect(ids).toContain('CFQ-EXPR-014');
    expect(sc.findings.find((f) => f.ruleId === 'CFQ-EXPR-014')!.message).toMatch(/missing/);
  });

  test('a type error found only by the validator type pass is reported once', async () => {
    const r = await callTool(h.client, 'check_expression', {
      expression: '{region} + 1',
      schema: salesSchema,
    });
    expect(r.isError).toBe(true);
    const sc = r.structuredContent as { findings: { ruleId: string }[] };
    expect(sc.findings.filter((f) => f.ruleId === 'CFQ-EXPR-014')).toHaveLength(1);
  });

  test('toString of a STRING column is clean and infers STRING', async () => {
    const r = await callTool(h.client, 'check_expression', {
      expression: 'toString({region})',
      schema: salesSchema,
    });
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent).toEqual({ qsType: 'STRING', findings: [] });
  });

  test('malformed input: schema entry with an unknown qsType is refused by the SDK', async () => {
    const r = await callTool(h.client, 'check_expression', {
      expression: 'sum({sales})',
      schema: [{ name: 'sales', qsType: 'NUMBER' }],
    });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/Input validation error/);
  });

  test('a large sibling named by many aggregate calls is checked in bounded time', async () => {
    const big = 'coalesce(' + '{a},'.repeat(5000) + '{a})';
    const calculatedFields: { [name: string]: string } = {
      c: '{c0}+{c1}+{c2}+{c3}',
      c0: big,
      c1: big,
      c2: big,
      c3: big,
    };
    const run = async (refs: number) => {
      const expression = Array.from({ length: refs }, () => 'sum({c})').join(' + ');
      const started = performance.now();
      const r = await callTool(h.client, 'check_expression', {
        expression,
        schema: [{ name: 'a', qsType: 'INTEGER' }],
        calculatedFields,
      });
      const elapsed = performance.now() - started;
      expect(r.isError).toBeUndefined();
      expect(r.structuredContent).toEqual({ qsType: 'INTEGER', findings: [] });
      return elapsed;
    };
    // Compare against a one-reference run on the same machine instead of a wall-clock limit, so host load cancels out.
    // Work that grows with the product of siblings and references would make the 300-reference run far slower.
    const single = await run(1);
    const many = await run(300);
    expect(many).toBeLessThan(single * 10 + 2000);
  });

  test('a chain of 5,000 sibling references is one CFQ-EXPR-014 finding, not a RangeError', async () => {
    const calculatedFields: { [name: string]: string } = {};
    for (let i = 0; i < 5000; i++) calculatedFields[`c${i}`] = `{c${i + 1}}`;
    calculatedFields.c5000 = '{x}';
    const r = await callTool(h.client, 'check_expression', {
      expression: '{c0}',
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

    test('calculatedFields over 5 MiB are refused by the argument gate, naming the tool', async () => {
      const r = await callTool(h.client, 'check_expression', {
        expression: '{a}',
        schema: [{ name: 'a', qsType: 'INTEGER' }],
        calculatedFields: { pad: 'x'.repeat(MAX_DEFINITION_BYTES) },
      });
      expect(r.isError).toBe(true);
      const { error } = r.structuredContent as Failure;
      expect(error.name).toBe('InputTooLargeError');
      expect(error.message).toMatch(
        /^check_expression arguments is \d+ bytes of JSON; the limit is 5242880 bytes$/,
      );
      expect(r.content[0].text).toBe(error.message);
    });

    test('the refusal runs before any sibling is parsed: an unparsable 5 MiB pad is InputTooLargeError', async () => {
      const r = await callTool(h.client, 'check_expression', {
        expression: '{a}',
        schema: [{ name: 'a', qsType: 'INTEGER' }],
        calculatedFields: { pad: '{'.repeat(MAX_DEFINITION_BYTES) },
      });
      expect(r.isError).toBe(true);
      expect((r.structuredContent as Failure).error.name).toBe('InputTooLargeError');
    });

    test('one sibling text over 250,000 bytes is ExpressionTooLargeError naming the field', async () => {
      const r = await callTool(h.client, 'check_expression', {
        expression: '{a}',
        schema: [{ name: 'a', qsType: 'INTEGER' }],
        calculatedFields: { big: '{a}+'.repeat(70000) + '{a}' },
      });
      expect(r.isError).toBe(true);
      const { error } = r.structuredContent as Failure;
      expect(error.name).toBe('ExpressionTooLargeError');
      expect(error.message).toMatch(
        /^calculatedFields\["big"\] is \d+ bytes; the limit is 250000 bytes$/,
      );
    });

    test('an expression text over 250,000 bytes is ExpressionTooLargeError naming the expression', async () => {
      const r = await callTool(h.client, 'check_expression', {
        expression: '1'.repeat(250001),
        schema: [{ name: 'a', qsType: 'INTEGER' }],
      });
      expect(r.isError).toBe(true);
      const { error } = r.structuredContent as Failure;
      expect(error.name).toBe('ExpressionTooLargeError');
      expect(error.message).toBe('expression is 250001 bytes; the limit is 250000 bytes');
    });

    test('control: an expression of exactly 250,000 bytes is not refused by the cap', async () => {
      const r = await callTool(h.client, 'check_expression', {
        expression: '1'.repeat(250000),
        schema: [{ name: 'a', qsType: 'INTEGER' }],
      });
      const sc = r.structuredContent as Partial<Failure>;
      expect(sc.error?.name).not.toBe('ExpressionTooLargeError');
      expect(sc.error?.name).not.toBe('InputTooLargeError');
    });
  });
});
