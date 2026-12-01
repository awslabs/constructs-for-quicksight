// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ExpressionValidator, Expressions } from '../../src/expr';
import { RuleEngine } from '../../src/rules';
import { CFQ_EXPR_020 } from '../../src/rules/expr/CFQ-EXPR-020';
import { isOwnedElsewhere } from '../../src/rules/expr/parameters';
import { QsType, RuleSeverity } from '../../src/types';
import { ORDERS, ResourceType, ctx, dashboard, typedParameter } from './fixtures';

const run = (
  expression: string,
  extra: Array<{ name: string; dataset: string; expression: string }> = [],
  parameters: unknown[] = [],
) =>
  CFQ_EXPR_020.check(
    ctx(
      dashboard({
        parameters,
        calculatedFields: [...extra, { name: 'F', dataset: 'Orders', expression }],
      }),
      { datasetSchemas: { Orders: ORDERS } },
    ),
  );

describe('CFQ-EXPR-020 dashboard calculated fields validate', () => {
  test('must-flag: a syntax error (unbalanced parenthesis)', () => {
    const f = run('sum({Amount}');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ path: '/CalculatedFields/0/Expression' });
    expect(f[0].message.startsWith("calculated field 'F': ")).toBe(true);
  });

  test('must-flag: an And in a mixed case is no operator and a sort direction not in upper case is no sort direction; each finding names the case', () => {
    // AND, OR and NOT are read all in upper case or all in lower case, and ASC and DESC in upper case only. A bare word in any
    // other spelling is refused where it stands, and the finding names the spellings that count and the braced form of a column.
    const mixed = 'ifelse({Amount} > 0 And {Amount} < 9, 1, 0)';
    expect(run(mixed).map((f) => f.message)).toEqual([
      `calculated field 'F': Unexpected 'And' at position ${mixed.indexOf('And')}: 'And' is a keyword only as 'AND' or 'and'; a column named And is written {And}`,
    ]);
    expect(run('ifelse({Amount} > 0 and {Amount} < 9, 1, 0)')).toEqual([]);
    expect(run('ifelse({Amount} > 0 AND {Amount} < 9, 1, 0)')).toEqual([]);
    const lower = 'rank([{Amount} desc])';
    expect(run(lower).map((f) => f.message)).toEqual([
      `calculated field 'F': Unexpected 'desc' at position ${lower.indexOf('desc')}: 'desc' is a keyword only as 'DESC', after an item of a list in square brackets; a column named desc is written {desc}`,
    ]);
  });

  test('must-flag: a bare True or And is refused where the dataset holds a column of that name, and the braced form is the column', () => {
    // The service may read the bare word as the keyword, and a text it accepts must not silently mean something else here, so the
    // word is refused whatever the dataset holds and the finding names the fix: a column named True is written {True}.
    const columns = [
      { name: 'Flag', qsType: QsType.BOOLEAN },
      { name: 'True', qsType: QsType.BOOLEAN },
      { name: 'And', qsType: QsType.BOOLEAN },
    ];
    const runOn = (expression: string) =>
      CFQ_EXPR_020.check(
        ctx(dashboard({ calculatedFields: [{ name: 'F', dataset: 'Orders', expression }] }), {
          datasetSchemas: { Orders: columns },
        }),
      ).map((f) => f.message);
    const note = (word: string): string =>
      `'${word}' is a keyword only as '${word.toUpperCase()}' or '${word.toLowerCase()}'; a column named ${word} is written {${word}}`;
    expect(runOn('{Flag} = True')).toEqual([
      `calculated field 'F': Unexpected 'True' at position 9: ${note('True')}`,
    ]);
    for (const word of ['And', 'True']) {
      expect(runOn(word)).toEqual([
        `calculated field 'F': Unexpected '${word}' at position 0: ${note(word)}`,
      ]);
      expect(runOn(`{${word}}`)).toEqual([]);
    }
    expect(runOn('{Flag} = {True}')).toEqual([]);
    expect(runOn('{Flag} = true')).toEqual([]);
  });

  test('must-flag: a period word in lower case is the keyword, so used as a value it is refused, and the finding says where a column is written', () => {
    expect(run('sum(month)').map((f) => f.message)).toEqual([
      "calculated field 'F': A keyword is not a value expression (a column is written in braces: {SALES})",
    ]);
  });

  test('must-flag: an unknown function', () =>
    expect(run('summ({Amount})')[0].message).toMatch(/calculated field 'F': .*summ/));

  test('must-flag: a wrong argument type (dateDiff over a DECIMAL)', () =>
    expect(run('dateDiff({Amount}, {Order Date})')).toHaveLength(1));

  test('must-not-flag: a valid aggregate; a reference to a sibling field; a declared parameter', () => {
    expect(run('sum({Amount})')).toEqual([]);
    expect(
      run('{Total} * 2', [{ name: 'Total', dataset: 'Orders', expression: 'sum({Amount})' }]),
    ).toEqual([]);
    expect(run('${Factor} * sum({Amount})', [], [typedParameter('Decimal', 'Factor')])).toEqual([]);
  });

  test('must-flag: a sibling field is typed, so a date function over a numeric sibling is flagged', () => {
    const f = run('dateDiff({Total}, {Order Date})', [
      { name: 'Total', dataset: 'Orders', expression: 'sum({Amount})' },
    ]);
    expect(f).toHaveLength(1);
    expect(f[0].path).toBe('/CalculatedFields/1/Expression');
  });

  test('must-flag: a declared parameter is typed, so a date function over a decimal one is flagged', () =>
    expect(
      run('dateDiff(${Factor}, {Order Date})', [], [typedParameter('Decimal', 'Factor')]),
    ).toHaveLength(1));

  test("must-not-flag: an unknown column is DATASET-003's finding, not repeated here", () =>
    expect(run('sum({Nope})')).toEqual([]));

  test("must-not-flag: an undeclared parameter is PARAMS-001's finding, not repeated here", () =>
    expect(run('${Missing} * sum({Amount})')).toEqual([]));

  test('must-not-flag: a dataset whose schema is unknown has no sibling scope, so a sibling is not typed against no columns', () => {
    const fields = [
      { name: 'S0', dataset: 'Orders', expression: 'sum({Amount})' },
      { name: 'F', dataset: 'Orders', expression: '{S0} + 1' },
    ];
    expect(CFQ_EXPR_020.check(ctx(dashboard({ calculatedFields: fields })))).toEqual([]);
    // the control: the same fields over a known schema type the sibling and pass
    expect(
      CFQ_EXPR_020.check(
        ctx(dashboard({ calculatedFields: fields }), { datasetSchemas: { Orders: ORDERS } }),
      ),
    ).toEqual([]);
  });

  test('paths: the finding sits on the field that failed, not the first field', () => {
    const f = run('summ({Amount})', [
      { name: 'Ok', dataset: 'Orders', expression: 'sum({Amount})' },
    ]);
    expect(f[0].path).toBe('/CalculatedFields/1/Expression');
  });

  describe('a malformed definition is skipped, never thrown on', () => {
    const withFields = (calculatedFields: unknown) =>
      ctx(
        { ...dashboard({ parameters: [] }), CalculatedFields: calculatedFields },
        { datasetSchemas: { Orders: ORDERS } },
      );
    const valid = (expression: string) => ({
      Name: 'F',
      DataSetIdentifier: 'Orders',
      Expression: expression,
    });

    test('CalculatedFields that is not a list', () => {
      expect(CFQ_EXPR_020.check(withFields({}))).toEqual([]);
      expect(CFQ_EXPR_020.check(withFields('x'))).toEqual([]);
    });

    test('entries that are not objects, and siblings whose Expression is not a string', () => {
      const f = CFQ_EXPR_020.check(
        withFields([
          null,
          7,
          ['x'],
          { Name: 'Num', DataSetIdentifier: 'Orders', Expression: 42 },
          { Name: 'Obj', DataSetIdentifier: 'Orders', Expression: { a: 1 } },
          { Name: 'NoExpr', DataSetIdentifier: 'Orders' },
          valid('summ({Amount})'),
        ]),
      );
      expect(f.map((x) => x.path)).toEqual(['/CalculatedFields/6/Expression']);
    });

    test('a dataset or a field named like an Object.prototype member', () => {
      const f = CFQ_EXPR_020.check(
        withFields([
          { Name: '__proto__', DataSetIdentifier: 'Orders', Expression: 'sum({Amount})' },
          { Name: 'toString', DataSetIdentifier: 'constructor', Expression: 'sum({Amount})' },
          valid('{__proto__} * 2'),
        ]),
      );
      expect(f).toEqual([]);
    });
  });

  test('each expression is parsed once, however many siblings a dataset has', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({
      name: `S${i}`,
      dataset: 'Orders',
      expression: 'sum({Amount})',
    }));
    const spy = jest.spyOn(Expressions, 'parse');
    try {
      expect(run('{S0} + {S1}', many)).toEqual([]);
      expect(spy).toHaveBeenCalledTimes(31);
    } finally {
      spy.mockRestore();
    }
  });

  describe('the severity of the validator finding is kept', () => {
    test('a WARNING from the validator stays a WARNING', () => {
      const spy = jest.spyOn(ExpressionValidator.prototype, 'validate').mockReturnValue([
        {
          ruleId: 'CFQ-EXPR-009',
          severity: RuleSeverity.WARNING,
          path: '',
          message: 'Raw expression text is not verified against the function catalog',
        },
      ]);
      try {
        expect(run('sum({Amount})')).toEqual([
          expect.objectContaining({
            ruleId: 'CFQ-EXPR-020',
            severity: RuleSeverity.WARNING,
            message:
              "calculated field 'F': Raw expression text is not verified against the function catalog",
          }),
        ]);
      } finally {
        spy.mockRestore();
      }
    });

    test('a text that causes findings yields only ERROR findings', () => {
      // the one WARNING the validator makes (CFQ-EXPR-009) is for a Raw node, which the parser never makes from text
      const f = run('dateDiff({Amount}, {Order Date}) + summ({Amount})');
      expect(f.length).toBeGreaterThan(0);
      expect(f.every((x) => x.severity === RuleSeverity.ERROR)).toBe(true);
    });
  });

  describe('with the other rules registered, each defect has one owner', () => {
    const standard = (expression: string) =>
      RuleEngine.standard().run(
        ctx(
          dashboard({
            calculatedFields: [{ name: 'F', dataset: 'Orders', expression }],
          }),
          { datasetSchemas: { Orders: ORDERS } },
        ),
      );

    test('an unknown column is reported once, by a DATASET rule', () => {
      const f = standard('sum({Nope})').filter((x) => x.message.includes('Nope'));
      expect(f).toHaveLength(1);
      expect(f[0].ruleId).toMatch(/^CFQ-DATASET-/);
    });

    test('an undeclared parameter is reported once, by CFQ-PARAMS-001', () => {
      const f = standard('${Missing} * sum({Amount})').filter((x) => x.message.includes('Missing'));
      expect(f).toHaveLength(1);
      expect(f[0].ruleId).toBe('CFQ-PARAMS-001');
    });
  });

  describe('isOwnedElsewhere gives an undeclared parameter to PARAMS-001 on exactly a Dashboard or an Analysis', () => {
    const undeclared = {
      ruleId: 'CFQ-EXPR-002',
      severity: RuleSeverity.ERROR,
      path: '',
      message: 'm',
    };
    const cases: Array<[ResourceType, boolean]> = [
      [ResourceType.DASHBOARD, true],
      [ResourceType.ANALYSIS, true],
      [ResourceType.DATA_SET, false],
      [ResourceType.THEME, false],
      [ResourceType.TOPIC, false],
    ];
    test.each(cases)('%s: %s', (resourceType, owned) => {
      expect(isOwnedElsewhere(undeclared, resourceType)).toBe(owned);
    });
  });
});

describe('CFQ-EXPR-020 names the calculated field once', () => {
  const siblings = [
    { name: 'S1', dataset: 'Orders', expression: 'dateDiff({Amount}, {Order Date})' },
  ];

  test('a field whose own expression fails typing reports "calculated field <name>: <message>" once', () => {
    const f = run('dateDiff({Amount}, {Order Date})');
    expect(f).toHaveLength(1);
    expect(f[0].message.startsWith("calculated field 'F': ")).toBe(true);
    expect(f[0].message.match(/calculated field 'F'/g)).toHaveLength(1);
  });

  test('a field that fails through a sibling carries its own prefix once and names the sibling', () => {
    const f = run('{S1} + 1', siblings).filter((x) => x.path === '/CalculatedFields/1/Expression');
    expect(f.length).toBeGreaterThan(0);
    for (const x of f) {
      expect(x.message.startsWith("calculated field 'F': ")).toBe(true);
      expect(x.message.match(/calculated field 'F'/g)).toHaveLength(1);
      expect(x.message).toContain("calculated field 'S1' does not type");
    }
  });
});

describe('CFQ-EXPR-020 counts a field under validation from its own first level', () => {
  const nested = (n: number, inner: string): string =>
    `${'abs('.repeat(n)}${inner}${')'.repeat(n)}`;
  const chainOf = (levels: number) => ({
    root: nested(levels, '{a}'),
    extra: [
      { name: 'a', dataset: 'Orders', expression: nested(levels, '{b}') },
      { name: 'b', dataset: 'Orders', expression: nested(levels, '{Amount}') },
    ],
  });

  test('must-flag: a field whose own body and siblings pass the walk cap is refused, as a field naming it would be', () => {
    const { root, extra } = chainOf(200);
    const alone = run(root, extra);
    expect(alone).toHaveLength(1);
    expect(alone[0].ruleId).toBe('CFQ-EXPR-020');
    expect(alone[0].message).toContain(
      'Expressions nest deeper than 512 levels through calculated field F',
    );
  });

  test('must-not-flag: the same chain at levels that fit', () => {
    const { root, extra } = chainOf(100);
    expect(run(root, extra)).toEqual([]);
  });
});
