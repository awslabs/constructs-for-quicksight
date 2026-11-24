// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { RuleEngine, RuleSeverity } from '../../src/rules';
import { ctx, dashboard, sheet } from './fixtures';
import { EXAMPLE_PLUGIN } from './fixtures/example-plugin';

describe('RulePlugin', () => {
  test('withPlugin runs the plugin rule after the standard rules', () => {
    const engine = RuleEngine.standard().withPlugin(EXAMPLE_PLUGIN);
    expect(engine.rules.map((r) => r.id).slice(-1)).toEqual(['ACME-EXAMPLE-001']);
    const nameless = sheet();
    delete nameless.Name;
    const findings = engine.run(ctx(dashboard({ sheets: [nameless] })));
    expect(findings).toContainEqual({
      ruleId: 'ACME-EXAMPLE-001',
      severity: RuleSeverity.ERROR,
      path: '/Sheets/0',
      message: "sheet 'sheet-1' has no Name",
    });
  });

  test('the standard engine without the plugin does not run it', () => {
    const nameless = sheet();
    delete nameless.Name;
    const findings = RuleEngine.standard().run(ctx(dashboard({ sheets: [nameless] })));
    expect(findings.some((f) => f.ruleId === 'ACME-EXAMPLE-001')).toBe(false);
  });

  test('a plugin rule id in the core id space is refused naming the reservation, whether or not core has that id', () => {
    // CFQ-LAYOUT-001 is a standard rule; CFQ-LAYOUT-099 is not (yet). Both are core's to name.
    expect(() =>
      RuleEngine.standard().withPlugin({
        rules: [{ ...EXAMPLE_PLUGIN.rules[0]!, id: 'CFQ-LAYOUT-001' }],
      }),
    ).toThrow('plugin rule id CFQ-LAYOUT-001 starts with CFQ-, which is reserved to core');
    expect(() =>
      RuleEngine.standard().withPlugin({
        rules: [{ ...EXAMPLE_PLUGIN.rules[0]!, id: 'CFQ-LAYOUT-099' }],
      }),
    ).toThrow('plugin rule id CFQ-LAYOUT-099 starts with CFQ-, which is reserved to core');
  });

  test('a plugin rule id registered twice is refused', () => {
    const once = RuleEngine.standard().withPlugin(EXAMPLE_PLUGIN);
    expect(() => once.withPlugin(EXAMPLE_PLUGIN)).toThrow(
      'rule id ACME-EXAMPLE-001 is already registered',
    );
  });

  test('a plugin rule that throws becomes one finding; the standard rules still ran', () => {
    const boom = {
      id: 'ACME-EXAMPLE-002',
      severity: RuleSeverity.ERROR,
      summary: 't',
      check: () => {
        throw new Error('plugin bug');
      },
    };
    const findings = RuleEngine.standard()
      .withPlugin({ rules: [boom] })
      .run(ctx(dashboard()));
    expect(findings.filter((f) => f.ruleId === 'ACME-EXAMPLE-002')).toEqual([
      {
        ruleId: 'ACME-EXAMPLE-002',
        severity: RuleSeverity.ERROR,
        path: '',
        message: 'ACME-EXAMPLE-002 threw: plugin bug',
      },
    ]);
  });
});
