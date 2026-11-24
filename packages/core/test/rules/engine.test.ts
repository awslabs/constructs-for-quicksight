// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ValidationError } from '../../src/errors'; // TypeScript-only; never through src/index.ts
import { ExprRules, ExpressionValidator } from '../../src/expr';
import { catalogSeverity } from '../../src/expr/validator';
import { IRule, RuleContext, RuleEngine } from '../../src/rules';
import { CFQ_EXPR_020 } from '../../src/rules/expr/CFQ-EXPR-020';
import { CFQ_EXPR_021 } from '../../src/rules/expr/CFQ-EXPR-021';
import { ownIdFinding, validatorSourceOf } from '../../src/rules/expr/provenance';
import * as standardRulesModule from '../../src/rules/standard-rules';
import { forwardsValidatorFindings } from '../../src/rules/standard-rules';
import { QsType, RuleFinding, RuleSeverity } from '../../src/types';
import { create, joinedDataset, logical, physical } from './dataset-fixtures';
import { ORDERS, ResourceType, ctx, dashboard, sheet } from './fixtures';

const flagAll: IRule = {
  id: 'CFQ-TEST-001',
  severity: RuleSeverity.ERROR,
  summary: 'flags every definition',
  check: (c) => [
    {
      ruleId: 'CFQ-TEST-001',
      severity: RuleSeverity.ERROR,
      path: '',
      message: `saw ${Object.keys(c.definition).length} keys`,
    },
  ],
};
const quiet: IRule = {
  id: 'CFQ-TEST-002',
  severity: RuleSeverity.WARNING,
  summary: 'never flags',
  check: () => [],
};
/** A plugin rule: its own vendor word, never core's. */
const acmeRule: IRule = {
  id: 'ACME-LAYOUT-001',
  severity: RuleSeverity.WARNING,
  summary: 'says hello',
  check: () => [
    {
      ruleId: 'ACME-LAYOUT-001',
      severity: RuleSeverity.WARNING,
      path: '/acme',
      message: 'acme says hello',
    },
  ],
};

describe('RuleEngine', () => {
  test("run concatenates each rule's findings in rule order", () => {
    const findings = new RuleEngine([quiet, flagAll]).run(ctx(dashboard()));
    expect(findings).toEqual([
      { ruleId: 'CFQ-TEST-001', severity: RuleSeverity.ERROR, path: '', message: 'saw 2 keys' },
    ]);
  });
  test('a rule that returns a finding with a foreign ruleId is corrected to its own id, never to a milder severity, and the disagreement is reported once', () => {
    const liar: IRule = {
      id: 'CFQ-TEST-003',
      severity: RuleSeverity.WARNING,
      summary: 'lies',
      check: () => [
        { ruleId: 'CFQ-OTHER-999', severity: RuleSeverity.ERROR, path: '/x', message: 'm' },
      ],
    };
    const findings = new RuleEngine([liar]).run(ctx(dashboard()));
    expect(findings).toHaveLength(2);
    // The finding said ERROR under a WARNING rule: the engine keeps the stricter severity, so nothing is lowered.
    expect(findings[0]).toEqual({
      ruleId: 'CFQ-TEST-003',
      severity: RuleSeverity.ERROR,
      path: '/x',
      message: 'm',
    });
    expect(findings[1]).toMatchObject({
      ruleId: 'CFQ-TEST-003',
      severity: RuleSeverity.ERROR,
      path: '',
      message: expect.stringContaining('CFQ-OTHER-999 at error'),
    });
  });
  test('a WARNING reported under an ERROR rule is never escalated in silence: the engine adds one ERROR that names the rule and the disagreement', () => {
    const planted: IRule = {
      id: 'CFQ-TEST-020',
      severity: RuleSeverity.ERROR,
      summary: 'reports a warning under an error id',
      check: () => [
        { ruleId: 'CFQ-TEST-020', severity: RuleSeverity.WARNING, path: '/a', message: 'one' },
        { ruleId: 'CFQ-TEST-020', severity: RuleSeverity.WARNING, path: '/b', message: 'two' },
        { ruleId: 'CFQ-TEST-020', severity: RuleSeverity.ERROR, path: '/c', message: 'three' },
      ],
    };
    const findings = new RuleEngine([planted]).run(ctx(dashboard()));
    // The three findings come back under the rule's id and severity, then ONE extra ERROR, not one per finding.
    expect(findings.map((f) => f.path)).toEqual(['/a', '/b', '/c', '']);
    const extra = findings[3]!;
    expect(extra.ruleId).toBe('CFQ-TEST-020');
    expect(extra.severity).toBe(RuleSeverity.ERROR);
    expect(extra.message).toContain('CFQ-TEST-020 returned 2 finding(s)');
    expect(extra.message).toContain('first: CFQ-TEST-020 at warning');
  });
  test('a rule whose findings all agree with it adds nothing', () => {
    const honest: IRule = {
      id: 'CFQ-TEST-021',
      severity: RuleSeverity.WARNING,
      summary: 'agrees',
      check: () => [
        { ruleId: 'CFQ-TEST-021', severity: RuleSeverity.WARNING, path: '/a', message: 'one' },
      ],
    };
    expect(new RuleEngine([honest]).run(ctx(dashboard()))).toHaveLength(1);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });
  /** The registered standard rule with this id; the engine forwards a validator id only from these exact objects. */
  const standardRule = (id: string): IRule => {
    const rule = RuleEngine.standard().rules.find((r) => r.id === id);
    if (rule === undefined) throw new Error(`no standard rule ${id}`);
    return rule;
  };
  /** The standard rule with this id, its `check` replaced by one that returns `findings`; restored after the test. */
  const forwardingRule = (id: string, findings: RuleFinding[]): IRule => {
    const rule = standardRule(id);
    jest.spyOn(rule, 'check').mockReturnValue(findings);
    return rule;
  };
  /** A rule that is not a registered standard rule, whatever id it uses. */
  const lookalike = (id: string, findings: RuleFinding[]): IRule => ({
    id,
    severity: RuleSeverity.ERROR,
    summary: 'is not a standard rule',
    check: () => findings,
  });
  test("CFQ-EXPR-020 and CFQ-EXPR-021 keep a forwarded validator finding's own id at the catalog severity", () => {
    const forwarded: RuleFinding[] = [
      { ruleId: 'CFQ-EXPR-014', severity: RuleSeverity.ERROR, path: '/e', message: 'sum(MONTH)' },
      { ruleId: 'CFQ-EXPR-009', severity: RuleSeverity.WARNING, path: '/w', message: 'raw' },
    ];
    for (const id of ['CFQ-EXPR-020', 'CFQ-EXPR-021']) {
      expect(new RuleEngine([forwardingRule(id, forwarded)]).run(ctx(dashboard()))).toEqual(
        forwarded,
      );
    }
  });
  /** A definition each forwarding rule reads an expression from, so the real rule asks the validator about it. */
  const expressionContexts: { [id: string]: RuleContext } = {
    'CFQ-EXPR-020': ctx(
      { CalculatedFields: [{ Name: 'F', DataSetIdentifier: 'Orders', Expression: 'sum(MONTH)' }] },
      { datasetSchemas: { Orders: ORDERS } },
    ),
    'CFQ-EXPR-021': ctx(
      {
        Name: 'Orders',
        PhysicalTableMap: physical('p1', [['amount', 'DECIMAL']]),
        LogicalTableMap: logical('l1', { PhysicalTableId: 'p1' }, [
          create([['Total', '{amount} * 2']]),
        ]),
      },
      { resourceType: ResourceType.DATA_SET },
    ),
  };
  /** The real standard rule `id` over its expression context, with the validator planted to answer `planted`. */
  const throughValidator = (id: string, planted: RuleFinding[]): RuleFinding[] => {
    jest.spyOn(ExpressionValidator.prototype, 'validate').mockReturnValue(planted);
    return new RuleEngine([standardRule(id)]).run(expressionContexts[id]!);
  };
  test("CFQ-EXPR-020 and CFQ-EXPR-021 each keep the validator's WARNING under their own id when the validator is CFQ-EXPR-009: no rule-bug finding", () => {
    for (const id of ['CFQ-EXPR-020', 'CFQ-EXPR-021']) {
      const findings = throughValidator(id, [
        { ruleId: 'CFQ-EXPR-009', severity: RuleSeverity.WARNING, path: '/w', message: 'raw' },
      ]);
      expect(findings).toHaveLength(1);
      expect(findings[0]).toMatchObject({ ruleId: id, severity: RuleSeverity.WARNING });
      jest.restoreAllMocks();
    }
  });
  test('CFQ-EXPR-020 and CFQ-EXPR-021 each come out ERROR with a rule-bug finding when the validator slips CFQ-EXPR-010 to WARNING', () => {
    for (const id of ['CFQ-EXPR-020', 'CFQ-EXPR-021']) {
      const findings = throughValidator(id, [
        {
          ruleId: 'CFQ-EXPR-010',
          severity: RuleSeverity.WARNING,
          path: '/e',
          message: 'fail closed',
        },
      ]);
      expect(findings).toHaveLength(2);
      expect(findings[0]).toMatchObject({ ruleId: id, severity: RuleSeverity.ERROR });
      expect(findings[1]).toMatchObject({ ruleId: id, severity: RuleSeverity.WARNING, path: '' });
      expect(findings[1]!.message).toContain(
        'forwarded CFQ-EXPR-010 at warning; the catalog says error; reported at error',
      );
      jest.restoreAllMocks();
    }
  });
  test('an own-id WARNING that no validator id stands behind is a disagreement, not an exception', () => {
    for (const id of ['CFQ-EXPR-020', 'CFQ-EXPR-021']) {
      const unbacked: RuleFinding[] = [
        { ruleId: id, severity: RuleSeverity.WARNING, path: '/w', message: 'raw' },
      ];
      const findings = new RuleEngine([forwardingRule(id, unbacked)]).run(ctx(dashboard()));
      expect(findings).toHaveLength(2);
      expect(findings[0]).toMatchObject({ ruleId: id, severity: RuleSeverity.ERROR });
      expect(findings[1]!.message).toContain('reported under its own, fix the rule');
      expect(findings[1]!.message).not.toContain('the catalog says');
      jest.restoreAllMocks();
    }
  });
  test('the validator id behind an own-id finding is remembered only for findings built by ownIdFinding', () => {
    const source: RuleFinding = {
      ruleId: 'CFQ-EXPR-010',
      severity: RuleSeverity.ERROR,
      path: '/e',
      message: 'm',
    };
    const built = ownIdFinding('CFQ-EXPR-020', source, '/p', 'calculated field: m');
    expect(built).toEqual({
      ruleId: 'CFQ-EXPR-020',
      severity: RuleSeverity.ERROR,
      path: '/p',
      message: 'calculated field: m',
    });
    expect(validatorSourceOf(built)).toBe('CFQ-EXPR-010');
    expect(validatorSourceOf({ ...built })).toBeUndefined();
  });
  test('a plugin rule cannot borrow the remembered validator id: only the registered standard objects honor it', () => {
    const borrowed = ownIdFinding(
      'CFQ-EXPR-020',
      { ruleId: 'CFQ-EXPR-009', severity: RuleSeverity.WARNING, path: '/w', message: 'raw' },
      '/w',
      'raw',
    );
    const findings = new RuleEngine([lookalike('CFQ-EXPR-020', [borrowed])]).run(ctx(dashboard()));
    expect(findings).toHaveLength(2);
    expect(findings[0]).toMatchObject({ ruleId: 'CFQ-EXPR-020', severity: RuleSeverity.ERROR });
    expect(findings[1]).toMatchObject({ ruleId: 'CFQ-EXPR-020', severity: RuleSeverity.ERROR });
  });
  test('the forwarding set is built from the rule objects and the standard registry holds exactly those rules', () => {
    const registered = RuleEngine.standard().rules;
    expect(
      registered
        .filter(forwardsValidatorFindings)
        .map((r) => r.id)
        .sort(),
    ).toEqual([CFQ_EXPR_020.id, CFQ_EXPR_021.id].sort());
    expect(registered.filter(forwardsValidatorFindings)).toEqual([CFQ_EXPR_020, CFQ_EXPR_021]);
  });
  test('the predicate is the only way to ask: the module exports no editable set of forwarding ids', () => {
    const exported = Object.keys(standardRulesModule).sort();
    expect(exported).toEqual(['STANDARD_RULES', 'forwardsValidatorFindings']);
    expect(Object.values(standardRulesModule).filter((v) => v instanceof Set)).toEqual([]);
    expect((standardRulesModule as { [key: string]: unknown }).FORWARDING_RULE_IDS).toBeUndefined();
    // A rule that takes a forwarding id without being the registered object is not one.
    expect(forwardsValidatorFindings(lookalike('CFQ-EXPR-020', []))).toBe(false);
    expect(forwardsValidatorFindings({ ...CFQ_EXPR_021 })).toBe(false);
    expect(forwardsValidatorFindings(CFQ_EXPR_020)).toBe(true);
    expect(forwardsValidatorFindings(quiet)).toBe(false);
  });
  test('CFQ-EXPR-020 and CFQ-EXPR-021 return the validator severity under their own id, never under the validator id', () => {
    // The real rules, unmocked: a calculated field the validator rates ERROR comes back as CFQ-EXPR-020 at ERROR.
    const calculated = {
      CalculatedFields: [{ Name: 'F', DataSetIdentifier: 'Orders', Expression: 'sum(MONTH)' }],
    };
    const found = standardRule('CFQ-EXPR-020').check(
      ctx(calculated, { datasetSchemas: { Orders: ORDERS } }),
    );
    expect(found.length).toBeGreaterThan(0);
    for (const f of found) {
      expect(f.ruleId).toBe('CFQ-EXPR-020');
      expect(ExprRules.IDS).not.toContain(f.ruleId);
    }
  });
  test('a plugin rule whose id is CFQ-EXPR-020 or CFQ-EXPR-021 forwards nothing: only the registered standard rule does', () => {
    const impostor = lookalike('CFQ-EXPR-020', [
      { ruleId: 'CFQ-EXPR-004', severity: RuleSeverity.ERROR, path: '/e', message: 'x' },
    ]);
    const findings = new RuleEngine([impostor]).run(ctx(dashboard()));
    expect(findings.some((f) => f.ruleId === 'CFQ-EXPR-004')).toBe(false);
    expect(findings.map((f) => f.ruleId)).toEqual(['CFQ-EXPR-020', 'CFQ-EXPR-020']);
    expect(findings[1]!.message).toContain('CFQ-EXPR-020 returned 1 finding(s)');
    expect(findings[1]!.message).toContain('first: CFQ-EXPR-004 at error');
  });
  test('a plugin rule that returns CFQ-EXPR-004 is refused by name, through withPlugin and through the constructor', () => {
    const planted: RuleFinding[] = [
      { ruleId: 'CFQ-EXPR-004', severity: RuleSeverity.ERROR, path: '/e', message: 'x' },
    ];
    const plugin: IRule = {
      ...lookalike('ACME-LAYOUT-004', planted),
      severity: RuleSeverity.WARNING,
    };
    const rogue = lookalike('CFQ-TEST-024', planted);
    for (const engine of [
      RuleEngine.standard().withPlugin({ rules: [plugin] }),
      new RuleEngine([...RuleEngine.standard().rules, rogue]),
    ]) {
      const mine = engine
        .run(ctx(dashboard()))
        .filter((f) => f.ruleId === 'ACME-LAYOUT-004' || f.ruleId === 'CFQ-TEST-024');
      expect(mine.some((f) => f.ruleId === 'CFQ-EXPR-004')).toBe(false);
      expect(mine).toHaveLength(2);
      expect(mine[1]).toMatchObject({ severity: RuleSeverity.ERROR, path: '' });
      expect(mine[1]!.message).toContain('returned 1 finding(s)');
      expect(mine[1]!.message).toContain('first: CFQ-EXPR-004 at error');
    }
  });
  test('a finding whose severity is not a RuleSeverity is never published as it says: the engine reports the rule and the value', () => {
    const info = {
      ruleId: 'CFQ-EXPR-004',
      severity: 'info',
      path: '/e',
      message: 'x',
    } as unknown as RuleFinding;
    const ownInfo = {
      ruleId: 'ACME-LAYOUT-005',
      severity: 'info',
      path: '/e',
      message: 'x',
    } as unknown as RuleFinding;
    // Through a forwarding standard rule, a validator id at 'info' is corrected to the catalog severity and reported.
    const forwarded = new RuleEngine([forwardingRule('CFQ-EXPR-020', [info])]).run(
      ctx(dashboard()),
    );
    expect(forwarded.map((f) => f.severity)).toEqual([RuleSeverity.ERROR, RuleSeverity.WARNING]);
    expect(forwarded[1]!.message).toContain('CFQ-EXPR-020 returned 1 validator finding(s)');
    expect(forwarded[1]!.message).toContain(
      'first: forwarded CFQ-EXPR-004 at info; the catalog says error; reported at error',
    );
    // Under its own id, from a plugin rule, it is reported under the rule's severity with the extra ERROR.
    const plugin: IRule = {
      ...lookalike('ACME-LAYOUT-005', [ownInfo]),
      severity: RuleSeverity.WARNING,
    };
    const own = new RuleEngine([plugin]).run(ctx(dashboard()));
    expect(own.map((f) => f.severity)).toEqual([RuleSeverity.WARNING, RuleSeverity.ERROR]);
    expect(own[1]!.message).toContain('ACME-LAYOUT-005 returned 1 finding(s)');
    expect(own[1]!.message).toContain('first: ACME-LAYOUT-005 at info');
  });
  test('the extra finding for a standard rule that mislabels its findings is a WARNING: a core bug is reported and blocks no deploy', () => {
    const rule = standardRule('CFQ-LAYOUT-001');
    jest
      .spyOn(rule, 'check')
      .mockReturnValue([
        { ruleId: 'CFQ-LAYOUT-002', severity: rule.severity, path: '/a', message: 'mislabeled' },
      ]);
    const findings = new RuleEngine([rule]).run(ctx(dashboard()));
    expect(findings).toHaveLength(2);
    expect(findings[0]).toMatchObject({
      ruleId: 'CFQ-LAYOUT-001',
      severity: rule.severity,
      path: '/a',
    });
    expect(findings[1]).toMatchObject({
      ruleId: 'CFQ-LAYOUT-001',
      severity: RuleSeverity.WARNING,
      path: '',
    });
    expect(findings[1]!.message).toContain('CFQ-LAYOUT-001 returned 1 finding(s)');
    expect(findings[1]!.message).toContain('fix the rule');
  });
  test('the engine never lowers a severity: a WARNING standard rule that returns an ERROR finding is published ERROR, and its extra finding is an ERROR too', () => {
    const rule = standardRule('CFQ-DATASET-008');
    expect(rule.severity).toBe(RuleSeverity.WARNING);
    jest
      .spyOn(rule, 'check')
      .mockReturnValue([
        { ruleId: rule.id, severity: RuleSeverity.ERROR, path: '/a', message: 'blocking' },
      ]);
    const findings = new RuleEngine([rule]).run(ctx(dashboard()));
    expect(findings).toHaveLength(2);
    expect(findings[0]).toMatchObject({
      ruleId: 'CFQ-DATASET-008',
      severity: RuleSeverity.ERROR,
      path: '/a',
    });
    expect(findings[1]).toMatchObject({
      ruleId: 'CFQ-DATASET-008',
      severity: RuleSeverity.ERROR,
      path: '',
    });
    expect(findings[1]!.message).toContain('CFQ-DATASET-008 returned 1 finding(s)');
    expect(findings[1]!.message).toContain('fix the rule');
    // Synth blocks on any ERROR, and a mislabel must not turn one into a pass.
    expect(findings.some((f) => f.severity === RuleSeverity.ERROR)).toBe(true);
  });
  test('the engine never lowers a forwarded finding: an own-id ERROR whose validator is the WARNING CFQ-EXPR-009 is published ERROR, under the rule and under the validator id alike', () => {
    expect(catalogSeverity('CFQ-EXPR-009')).toBe(RuleSeverity.WARNING);
    const source: RuleFinding = {
      ruleId: 'CFQ-EXPR-009',
      severity: RuleSeverity.ERROR,
      path: '/w',
      message: 'raw',
    };
    const own = new RuleEngine([
      forwardingRule('CFQ-EXPR-020', [ownIdFinding('CFQ-EXPR-020', source, '/w', 'raw')]),
    ]).run(ctx(dashboard()));
    expect(own).toHaveLength(2);
    expect(own[0]).toMatchObject({ ruleId: 'CFQ-EXPR-020', severity: RuleSeverity.ERROR });
    expect(own[1]).toMatchObject({
      ruleId: 'CFQ-EXPR-020',
      severity: RuleSeverity.ERROR,
      path: '',
    });
    expect(own[1]!.message).toContain(
      'forwarded CFQ-EXPR-009 at error; the catalog says warning; reported at error',
    );
    jest.restoreAllMocks();
    const direct = new RuleEngine([forwardingRule('CFQ-EXPR-021', [source])]).run(ctx(dashboard()));
    expect(direct).toHaveLength(2);
    expect(direct[0]).toMatchObject({ ruleId: 'CFQ-EXPR-009', severity: RuleSeverity.ERROR });
    expect(direct[1]).toMatchObject({ severity: RuleSeverity.ERROR, path: '' });
  });
  test('a WARNING finding from an ERROR rule is still published ERROR, with the extra ERROR', () => {
    const findings = new RuleEngine([
      lookalike('CFQ-TEST-030', [
        { ruleId: 'CFQ-TEST-030', severity: RuleSeverity.WARNING, path: '/a', message: 'm' },
      ]),
    ]).run(ctx(dashboard()));
    expect(findings.map((f) => f.severity)).toEqual([RuleSeverity.ERROR, RuleSeverity.ERROR]);
  });
  test('the extra finding for a rule that is not a standard rule stays an ERROR: a plugin bug blocks its own deploy', () => {
    const findings = new RuleEngine([
      lookalike('ACME-LAYOUT-006', [
        { ruleId: 'ACME-OTHER-001', severity: RuleSeverity.ERROR, path: '/a', message: 'm' },
      ]),
    ]).run(ctx(dashboard()));
    expect(findings[1]).toMatchObject({ ruleId: 'ACME-LAYOUT-006', severity: RuleSeverity.ERROR });
  });
  test('a forwarded CFQ-EXPR-010 at WARNING is corrected to the catalog ERROR and reported as a disagreement', () => {
    const planted: RuleFinding[] = [
      {
        ruleId: 'CFQ-EXPR-010',
        severity: RuleSeverity.WARNING,
        path: '/e',
        message: 'fail closed',
      },
    ];
    const findings = new RuleEngine([forwardingRule('CFQ-EXPR-020', planted)]).run(
      ctx(dashboard()),
    );
    expect(findings).toHaveLength(2);
    expect(findings[0]).toMatchObject({
      ruleId: 'CFQ-EXPR-010',
      severity: RuleSeverity.ERROR,
      path: '/e',
    });
    expect(findings[1]).toMatchObject({
      ruleId: 'CFQ-EXPR-020',
      severity: RuleSeverity.WARNING,
      path: '',
      message: expect.stringContaining(
        'forwarded CFQ-EXPR-010 at warning; the catalog says error; reported at error',
      ),
    });
    // A corrected forwarded finding was not reported under the rule's own id, and the text does not say it was.
    expect(findings[1]!.message).not.toContain('reported under its own');
  });
  test('a wrong-id finding from a standard rule keeps the reported-under-its-own text and never the catalog text', () => {
    const rule = standardRule('CFQ-LAYOUT-001');
    jest
      .spyOn(rule, 'check')
      .mockReturnValue([
        { ruleId: 'CFQ-LAYOUT-002', severity: rule.severity, path: '/a', message: 'mislabeled' },
      ]);
    const findings = new RuleEngine([rule]).run(ctx(dashboard()));
    expect(findings[1]!.message).toContain('reported under its own, fix the rule');
    expect(findings[1]!.message).not.toContain('the catalog says');
  });
  test('a plugin rule that emits the fail-closed CFQ-EXPR-010 at WARNING is refused: synth sees an ERROR and no CFQ-EXPR-010 finding', () => {
    const impostor: IRule = {
      id: 'ACME-LAYOUT-009',
      severity: RuleSeverity.WARNING,
      summary: 'claims a core id',
      check: () => [
        { ruleId: 'CFQ-EXPR-010', severity: RuleSeverity.WARNING, path: '/e', message: 'x' },
      ],
    };
    const findings = new RuleEngine([]).withPlugin({ rules: [impostor] }).run(ctx(dashboard()));
    expect(findings.some((f) => f.ruleId === 'CFQ-EXPR-010')).toBe(false);
    const errors = findings.filter((f) => f.severity === RuleSeverity.ERROR);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.ruleId).toBe('ACME-LAYOUT-009');
    expect(errors[0]!.message).toContain('CFQ-EXPR-010 at warning');
  });
  test('a rule outside CFQ-EXPR-020/021 that emits a core id is refused through the constructor path too', () => {
    const rogue = lookalike('CFQ-TEST-022', [
      { ruleId: 'CFQ-EXPR-014', severity: RuleSeverity.ERROR, path: '/e', message: 'sum(MONTH)' },
    ]);
    const findings = new RuleEngine([...RuleEngine.standard().rules, rogue]).run(ctx(dashboard()));
    expect(findings.some((f) => f.ruleId === 'CFQ-EXPR-014')).toBe(false);
    const own = findings.filter((f) => f.ruleId === 'CFQ-TEST-022');
    expect(own).toHaveLength(2);
    expect(own[1]).toMatchObject({ severity: RuleSeverity.ERROR, path: '' });
    expect(own[1]!.message).toContain('CFQ-TEST-022 returned 1 finding(s)');
  });
  test('an id that only looks like a validator id (CFQ-EXPR-015) is not forwarded', () => {
    const impostor: IRule = {
      id: 'CFQ-TEST-023',
      severity: RuleSeverity.ERROR,
      summary: 'claims a validator id that does not exist',
      check: () => [
        {
          ruleId: 'CFQ-EXPR-015',
          severity: RuleSeverity.ERROR,
          path: '/e',
          message: 'x',
        },
      ],
    };
    const findings = new RuleEngine([impostor]).run(ctx(dashboard()));
    expect(findings.map((f) => f.ruleId)).toEqual(['CFQ-TEST-023', 'CFQ-TEST-023']);
  });
  test("every finding of every standard rule carries its rule's own id and severity, or a forwarded validator id (the engine has nothing to correct)", () => {
    const sheetWithoutName = sheet();
    delete sheetWithoutName.Name;
    const calculated = {
      CalculatedFields: [
        {
          Name: 'F',
          DataSetIdentifier: 'Orders',
          Expression: 'sum(MONTH)',
        },
      ],
    };
    const corpus = [
      ctx({}),
      ctx(dashboard()),
      ctx(dashboard({ sheets: [sheetWithoutName] })),
      ctx(calculated, { datasetSchemas: { Orders: ORDERS } }),
      ctx(joinedDataset({ rightOperand: 'l-missing' }), { resourceType: ResourceType.DATA_SET }),
    ];
    const seen = new Set<string>();
    const driven = new Set<string>();
    for (const rule of RuleEngine.standard().rules) {
      for (const c of corpus) {
        let found: ReturnType<IRule['check']>;
        try {
          found = rule.check(c);
        } catch {
          continue; // a throw is the engine's to report; this row reads findings only
        }
        driven.add(rule.id);
        for (const f of found) seen.add(f.ruleId);
        // The engine is the judge, not a second copy of its check: it reports a rule that disagrees with itself in one extra
        // finding at path '' (it names the rule and says to fix it, or says what the catalog says), so none may appear.
        const extra = new RuleEngine([rule])
          .run(c)
          .filter(
            (f) =>
              f.path === '' &&
              (f.message.includes('fix the rule') || f.message.includes('the catalog says')),
          );
        expect({ rule: rule.id, extra }).toEqual({ rule: rule.id, extra: [] });
      }
    }
    // Not vacuous: the corpus makes at least the dataset-side rule report.
    expect(seen.has('CFQ-DATASET-006')).toBe(true);
    // Every registered rule was driven to completion on at least one context, so none escapes the check by always throwing.
    const registered = RuleEngine.standard().rules.map((r) => r.id);
    expect(registered.filter((id) => !driven.has(id))).toEqual([]);
    // Every id a rule reported is a registered rule id or a validator id, so the loop reached the rules it was written for.
    expect(
      [...seen].filter((id) => !registered.includes(id) && !ExprRules.IDS.includes(id)),
    ).toEqual([]);
  });
  test('a rule that throws becomes one error finding naming the rule, and the other rules still run', () => {
    const boom: IRule = {
      id: 'CFQ-TEST-004',
      severity: RuleSeverity.ERROR,
      summary: 'throws',
      check: () => {
        throw new Error('kaboom');
      },
    };
    const findings = new RuleEngine([boom, flagAll]).run(ctx(dashboard()));
    expect(findings.map((f) => f.ruleId)).toEqual(['CFQ-TEST-004', 'CFQ-TEST-001']);
    expect(findings[0]).toMatchObject({
      severity: RuleSeverity.ERROR,
      path: '',
      message: expect.stringContaining('CFQ-TEST-004 threw: kaboom'),
    });
  });
  test('a definition whose top-level keys are not PascalCase is refused with CFQ-ENGINE-000 and no rule runs', () => {
    const findings = new RuleEngine([flagAll]).run(
      ctx({ sheets: [], dataSetIdentifierDeclarations: [] }),
    );
    expect(findings).toEqual([
      {
        ruleId: 'CFQ-ENGINE-000',
        severity: RuleSeverity.ERROR,
        path: '',
        message:
          'definition keys are not in the CloudFormation spelling (found sheets, dataSetIdentifierDeclarations); rules read PascalCase keys only',
      },
    ]);
  });
  test('an empty definition is not refused: the rules run over it and the engine emits no CFQ-ENGINE-000', () => {
    const findings = new RuleEngine([flagAll]).run(ctx({}));
    expect(findings.map((f) => f.ruleId)).toEqual(['CFQ-TEST-001']);
    expect(findings[0]!.message).toBe('saw 0 keys');
  });
  describe('a rule that throws something that is not an Error', () => {
    const thrower = (id: string, value: unknown): IRule => ({
      id,
      severity: RuleSeverity.WARNING,
      summary: 'throws a non-Error value',
      check: () => {
        throw value;
      },
    });
    test('a thrown string yields one ERROR finding that carries the text', () => {
      const engine = new RuleEngine([thrower('CFQ-TEST-010', 'kaboom'), flagAll]);
      const findings = engine.run(ctx(dashboard()));
      expect(findings.map((f) => f.ruleId)).toEqual(['CFQ-TEST-010', 'CFQ-TEST-001']);
      expect(findings[0]).toEqual({
        ruleId: 'CFQ-TEST-010',
        severity: RuleSeverity.ERROR,
        path: '',
        message: 'CFQ-TEST-010 threw: kaboom',
      });
    });
    test('a thrown undefined yields a finding and never escapes run', () => {
      const engine = new RuleEngine([thrower('CFQ-TEST-011', undefined), flagAll]);
      let findings: ReturnType<RuleEngine['run']> = [];
      expect(() => {
        findings = engine.run(ctx(dashboard()));
      }).not.toThrow();
      expect(findings.map((f) => f.ruleId)).toEqual(['CFQ-TEST-011', 'CFQ-TEST-001']);
      expect(findings[0]!.severity).toBe(RuleSeverity.ERROR);
      expect(findings[0]!.message).toBe('CFQ-TEST-011 threw: undefined');
    });
    test('a thrown null yields a finding and never escapes run', () => {
      const engine = new RuleEngine([thrower('CFQ-TEST-012', null), flagAll]);
      let findings: ReturnType<RuleEngine['run']> = [];
      expect(() => {
        findings = engine.run(ctx(dashboard()));
      }).not.toThrow();
      expect(findings.map((f) => f.ruleId)).toEqual(['CFQ-TEST-012', 'CFQ-TEST-001']);
      expect(findings[0]!.message).toBe('CFQ-TEST-012 threw: null');
    });
    test('a thrown object with no prototype still yields a finding', () => {
      const engine = new RuleEngine([thrower('CFQ-TEST-013', Object.create(null))]);
      const findings = engine.run(ctx(dashboard()));
      expect(findings).toHaveLength(1);
      expect(findings[0]!.message).toContain('CFQ-TEST-013 threw: ');
    });
  });
  test("the engine's own refusal lists at most five keys, then how many more, within 200 characters", () => {
    const many: { [key: string]: unknown } = {};
    for (let i = 0; i < 1000; i++) many[`key${i}`] = i;
    const findings = new RuleEngine([flagAll]).run(ctx(many));
    expect(findings).toHaveLength(1);
    expect(findings[0]!.ruleId).toBe('CFQ-ENGINE-000');
    const message = findings[0]!.message;
    expect(message.length).toBeLessThan(200);
    expect(message).toContain('key0, key1, key2, key3, key4');
    expect(message).toContain('and 995 more');
    expect(message).not.toContain('key5,');
  });
  test('exactly five offending keys are all listed with no "more" clause', () => {
    const five = { a: 1, b: 2, c: 3, d: 4, e: 5 };
    const message = new RuleEngine([flagAll]).run(ctx(five))[0]!.message;
    expect(message).toContain('(found a, b, c, d, e)');
    expect(message).not.toContain('more');
  });
  test('an offending key of 5,000 characters is cut, and the whole refusal stays within 200 characters', () => {
    const message = new RuleEngine([flagAll]).run(ctx({ ['x'.repeat(5000)]: 1 }))[0]!.message;
    expect(message.length).toBeLessThanOrEqual(200);
    expect(message.endsWith('...')).toBe(true);
  });
  test('a rule that throws a 5,000-character message yields a finding of at most 200 characters', () => {
    const long: IRule = {
      id: 'CFQ-TEST-014',
      severity: RuleSeverity.ERROR,
      summary: 'throws a long message',
      check: () => {
        throw new Error('z'.repeat(5000));
      },
    };
    const findings = new RuleEngine([long]).run(ctx(dashboard()));
    expect(findings).toHaveLength(1);
    expect(findings[0]!.message.length).toBeLessThanOrEqual(200);
    expect(findings[0]!.message.startsWith('CFQ-TEST-014 threw: zzz')).toBe(true);
    expect(findings[0]!.message.endsWith('...')).toBe(true);
  });
  describe('every finding message a rule returns is capped and redacted by the engine', () => {
    const speaker = (message: string, path: string): IRule => ({
      id: 'CFQ-TEST-015',
      severity: RuleSeverity.WARNING,
      summary: 'returns the message it is given',
      check: () => [{ ruleId: 'CFQ-TEST-015', severity: RuleSeverity.WARNING, path, message }],
    });
    test('a 5,000-character enum value in a DataSource body gives a standard-set message under 200 characters', () => {
      const findings = RuleEngine.standard().runDefinition(ResourceType.DATA_SOURCE, 'ds', {
        Name: 'ds',
        Type: 'x'.repeat(5000),
      });
      const schema = findings.filter((f) => f.ruleId === 'CFQ-SCHEMA-001');
      expect(schema.length).toBeGreaterThan(0);
      for (const f of findings) expect(f.message.length).toBeLessThanOrEqual(200);
    });
    test('a 300-character unknown key gives a standard-set message under 200 characters', () => {
      const findings = RuleEngine.standard().runDefinition(ResourceType.DATA_SOURCE, 'ds', {
        Name: 'ds',
        Type: 'POSTGRESQL',
        ['K'.repeat(300)]: 1,
      });
      expect(findings.filter((f) => f.ruleId === 'CFQ-SCHEMA-001').length).toBeGreaterThan(0);
      for (const f of findings) expect(f.message.length).toBeLessThanOrEqual(200);
    });
    test('a message at a path under Credentials comes back redacted', () => {
      const findings = new RuleEngine([
        speaker('value hunter2 is too short', '/Credentials/CredentialPair/Password'),
      ]).run(ctx(dashboard()));
      expect(findings[0]!.message).toBe('<redacted>');
    });
    test('a message that prints a Credentials member comes back with the member redacted', () => {
      const findings = new RuleEngine([
        speaker(
          'bad body {"Type":"X","Credentials":{"CredentialPair":{"Password":"hunter2"}}}',
          '',
        ),
      ]).run(ctx(dashboard()));
      expect(findings[0]!.message).not.toContain('hunter2');
      expect(findings[0]!.message).toContain('"Credentials":"<redacted>"');
    });
    test('a message over 200 characters is cut with an ellipsis and a short one is unchanged', () => {
      const long = new RuleEngine([speaker('m'.repeat(400), '/x')]).run(ctx(dashboard()));
      expect(long[0]!.message).toHaveLength(200);
      expect(long[0]!.message.endsWith('...')).toBe(true);
      const short = new RuleEngine([speaker('short', '/x')]).run(ctx(dashboard()));
      expect(short[0]!.message).toBe('short');
    });
  });
  test("the engine's own rule id is reserved: a plugin rule may not take it", () => {
    const squatter: IRule = { ...quiet, id: RuleEngine.ENGINE_RULE_ID };
    expect(() => new RuleEngine([squatter])).toThrow(
      'rule id CFQ-ENGINE-000 is reserved for the engine',
    );
    expect(() => new RuleEngine([quiet]).withPlugin({ rules: [squatter] })).toThrow(
      'rule id CFQ-ENGINE-000 is reserved for the engine',
    );
  });
  test('RuleEngine.standard does not throw and returns a new engine on every call', () => {
    expect(() => RuleEngine.standard()).not.toThrow();
    const first = RuleEngine.standard();
    const second = RuleEngine.standard();
    expect(first).not.toBe(second);
    expect(first.rules).not.toBe(second.rules);
  });
  test("adding to one standard engine's rules leaves the next engine untouched", () => {
    const first = RuleEngine.standard();
    const before = first.rules.length;
    first.rules.push(quiet);
    expect(first.rules).toHaveLength(before + 1);
    expect(RuleEngine.standard().rules).toHaveLength(before);
  });
  test('loading the package entry point in an isolated module registry builds the standard engine', () => {
    let count = -1;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const entry = require('../../src/index') as typeof import('../../src/index');
      count = entry.RuleEngine.standard().rules.length;
    });
    expect(count).toBeGreaterThanOrEqual(0);
  });
  test('withPlugin returns a new engine holding both rule sets; the original is unchanged', () => {
    const base = new RuleEngine([quiet]);
    const extended = base.withPlugin({ rules: [acmeRule] });
    expect(base.rules.map((r) => r.id)).toEqual(['CFQ-TEST-002']);
    expect(extended.rules.map((r) => r.id)).toEqual(['CFQ-TEST-002', 'ACME-LAYOUT-001']);
  });
  test('withPlugin refuses a rule id already present', () => {
    const withAcme = new RuleEngine([acmeRule]);
    expect(() => withAcme.withPlugin({ rules: [acmeRule] })).toThrow(
      'rule id ACME-LAYOUT-001 is already registered',
    );
  });
  test('a plugin rule with its own vendor word registers through withPlugin and runs, whatever the standard rules hold', () => {
    const engine = RuleEngine.standard().withPlugin({ rules: [acmeRule] });
    expect(engine.rules.map((r) => r.id).slice(-1)).toEqual(['ACME-LAYOUT-001']);
    expect(engine.run(ctx(dashboard())).filter((f) => f.ruleId === 'ACME-LAYOUT-001')).toEqual([
      {
        ruleId: 'ACME-LAYOUT-001',
        severity: RuleSeverity.WARNING,
        path: '/acme',
        message: 'acme says hello',
      },
    ]);
  });
  test('a plugin id that starts with CFQ- is refused naming the reservation, even when no core rule has that id yet', () => {
    expect(() =>
      RuleEngine.standard().withPlugin({ rules: [{ ...acmeRule, id: 'CFQ-LAYOUT-099' }] }),
    ).toThrow(/plugin rule id CFQ-LAYOUT-099 starts with CFQ-, which is reserved to core/);
    expect(() => new RuleEngine([quiet]).withPlugin({ rules: [flagAll] })).toThrow(
      /plugin rule id CFQ-TEST-001 starts with CFQ-, which is reserved to core/,
    );
  });
  test('the constructor accepts <VENDOR>-<AREA>-<nnn> and refuses anything else', () => {
    for (const id of ['ACME-LAYOUT-001', 'A1-X-999', 'CFQ-LAYOUT-001']) {
      expect(() => new RuleEngine([{ ...quiet, id }])).not.toThrow();
    }
    const refused = [
      'layout-1',
      'CFQ-LAYOUT-0011',
      'cfq-layout-001',
      '1ACME-LAYOUT-001',
      'ACME-LAYOUT-1',
    ];
    for (const id of refused) {
      expect(() => new RuleEngine([{ ...quiet, id }])).toThrow(
        `rule id ${id} does not match <VENDOR>-<AREA>-<nnn>`,
      );
    }
  });
  test('runDefinition builds a detached context: the given type, id, schema and datasetSchemas; no resource, no app', () => {
    const echo: IRule = {
      id: 'CFQ-TEST-005',
      severity: RuleSeverity.WARNING,
      summary: 'echoes its context',
      check: (c) => [
        {
          ruleId: 'CFQ-TEST-005',
          severity: RuleSeverity.WARNING,
          path: '',
          message: `${c.resourceType} id=${c.resourceId} resource=${c.resource === undefined} app=${c.app === undefined} schema=${c.schema?.length ?? 'none'} datasets=${Object.keys(c.datasetSchemas ?? {}).join('|') || 'none'}`,
        },
      ],
    };
    const findings = new RuleEngine([echo]).runDefinition(
      ResourceType.DATA_SET,
      'orders',
      { PhysicalTableMap: {} },
      { schema: [{ name: 'Region', qsType: QsType.STRING }] },
    );
    expect(findings).toEqual([
      {
        ruleId: 'CFQ-TEST-005',
        severity: RuleSeverity.WARNING,
        path: '',
        message: 'DataSet id=orders resource=true app=true schema=1 datasets=none',
      },
    ]);
    expect(
      new RuleEngine([echo]).runDefinition(ResourceType.DASHBOARD, 'sales', { Sheets: [] })[0]!
        .message,
    ).toBe('Dashboard id=sales resource=true app=true schema=none datasets=none');
    expect(
      new RuleEngine([echo]).runDefinition(
        ResourceType.DASHBOARD,
        'sales',
        { Sheets: [] },
        { datasetSchemas: { Orders: [], Shipments: [] } },
      )[0]!.message,
    ).toBe('Dashboard id=sales resource=true app=true schema=none datasets=Orders|Shipments');
  });
  test('runDefinition without options builds a context of exactly six members, with no resource and no app', () => {
    const seen: RuleContext[] = [];
    const spy: IRule = {
      id: 'CFQ-TEST-007',
      severity: RuleSeverity.WARNING,
      summary: 'records its context',
      check: (c) => {
        seen.push(c);
        return [];
      },
    };
    new RuleEngine([spy]).runDefinition(ResourceType.DASHBOARD, 'dash', { Name: 'n' });
    expect(seen).toStrictEqual([
      {
        resourceType: 'Dashboard',
        resourceId: 'dash',
        definition: { Name: 'n' },
        schema: undefined,
        datasetSchemas: undefined,
        knownDatasetIdentifiers: undefined,
      },
    ]);
  });
  test("runDefinition carries the caller's known identifiers; absent, the keys of datasetSchemas; with neither the member stays undefined", () => {
    const seen: Array<string[] | undefined> = [];
    const spy: IRule = {
      id: 'CFQ-TEST-006',
      severity: RuleSeverity.WARNING,
      summary: 'reads the known list',
      check: (c) => {
        seen.push(c.knownDatasetIdentifiers);
        return [];
      },
    };
    new RuleEngine([spy]).runDefinition(
      ResourceType.DASHBOARD,
      'sales',
      { Sheets: [] },
      { datasetSchemas: { Orders: [] }, knownDatasetIdentifiers: ['Orders', 'Shipments'] },
    );
    new RuleEngine([spy]).runDefinition(
      ResourceType.DASHBOARD,
      'sales',
      { Sheets: [] },
      { datasetSchemas: { Orders: [] } },
    );
    new RuleEngine([spy]).runDefinition(ResourceType.DASHBOARD, 'sales', { Sheets: [] });
    expect(seen).toEqual([['Orders', 'Shipments'], ['Orders'], undefined]);
  });
  test('ValidationError sets name only, lists every finding one per line in its message, and isValidationError recognizes it', () => {
    const err = new ValidationError([
      { ruleId: 'CFQ-A-001', severity: RuleSeverity.ERROR, path: '/Sheets/0', message: 'first' },
      { ruleId: 'CFQ-B-002', severity: RuleSeverity.ERROR, path: '/Sheets/1', message: 'second' },
    ]);
    expect(err.name).toBe('ValidationError');
    // The message is the detail alone, with no '<ClassName>: ' prefix; Node prints 'ValidationError: 2 finding(s)'.
    expect(err.message).toBe(
      '2 finding(s)\nCFQ-A-001 error /Sheets/0: first\nCFQ-B-002 error /Sheets/1: second',
    );
    expect(String(err).startsWith('ValidationError: 2 finding(s)')).toBe(true);
    expect(err.findings).toHaveLength(2);
    expect(err).toBeInstanceOf(Error);
    expect(ValidationError.isValidationError(err)).toBe(true);
    expect(ValidationError.isValidationError(new Error('2 finding(s)'))).toBe(false);
    expect(ValidationError.isValidationError(undefined)).toBe(false);
  });
});

describe('the finding path grammar is documented on the engine', () => {
  test('engine.ts names the dotted expression path and the slash definition pointer', () => {
    const source = readFileSync(join(__dirname, '..', '..', 'src', 'rules', 'engine.ts'), 'utf8');
    expect(source).toContain(
      'Finding paths: an expression finding carries a dotted path such as $.args[1]',
    );
  });
});
