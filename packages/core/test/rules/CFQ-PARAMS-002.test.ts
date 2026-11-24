// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_PARAMS_002 } from '../../src/rules/params/CFQ-PARAMS-002';
import { ResourceType, ctx, dashboard, typedParameter } from './fixtures';

describe('CFQ-PARAMS-002 declaration shape', () => {
  test('must-flag: a declaration with no typed member', () => {
    expect(CFQ_PARAMS_002.check(ctx(dashboard({ parameters: [{}] })))).toEqual([
      expect.objectContaining({
        path: '/ParameterDeclarations/0',
        message:
          'parameter declaration has none of StringParameterDeclaration, DateTimeParameterDeclaration, DecimalParameterDeclaration, IntegerParameterDeclaration',
      }),
    ]);
  });

  test('must-flag: a declaration with two typed members', () => {
    const decl = { ...typedParameter('String', 'P'), ...typedParameter('Integer', 'P') };
    expect(CFQ_PARAMS_002.check(ctx(dashboard({ parameters: [decl] })))[0].message).toBe(
      'parameter declaration has 2 typed members (StringParameterDeclaration, IntegerParameterDeclaration); exactly one is allowed',
    );
  });

  test('must-flag: a name with a space, and a duplicate name', () => {
    const f = CFQ_PARAMS_002.check(
      ctx(
        dashboard({
          parameters: [
            typedParameter('String', 'Bad Name'),
            typedParameter('String', 'P'),
            typedParameter('Integer', 'P'),
          ],
        }),
      ),
    );
    expect(f.map((x) => x.message)).toEqual([
      "parameter name 'Bad Name' does not match ^[a-zA-Z0-9]+$",
      "parameter 'P' is also declared at /ParameterDeclarations/1/StringParameterDeclaration/Name",
    ]);
    expect(f[1].path).toBe('/ParameterDeclarations/2/IntegerParameterDeclaration/Name');
  });

  test('must-flag: the same declaration on an Analysis', () => {
    expect(
      CFQ_PARAMS_002.check(
        ctx(dashboard({ parameters: [{}] }), { resourceType: ResourceType.ANALYSIS }),
      ).map((x) => x.path),
    ).toEqual(['/ParameterDeclarations/0']);
  });

  test('must-not-flag: a DataSet body, which declares no ParameterDeclarations', () => {
    // the body would be flagged on a Dashboard; only the resource type keeps it quiet
    const body = { Name: 'Orders', ParameterDeclarations: [{}] };
    expect(CFQ_PARAMS_002.check(ctx(body, { resourceType: ResourceType.DATA_SET }))).toEqual([]);
    expect(CFQ_PARAMS_002.check(ctx(body))).toHaveLength(1);
  });

  test('a parameter name over 200 characters is quoted cut', () => {
    const f = CFQ_PARAMS_002.check(
      ctx(dashboard({ parameters: [typedParameter('String', 'a b'.repeat(100))] })),
    );
    expect(f).toHaveLength(1);
    expect(f[0].message).toContain('...');
    expect(f[0].message).not.toContain('a b'.repeat(70));
  });

  test('must-not-flag: four well-formed declarations', () => {
    expect(
      CFQ_PARAMS_002.check(
        ctx(
          dashboard({
            parameters: [
              typedParameter('String', 'A'),
              typedParameter('Integer', 'B'),
              typedParameter('Decimal', 'C'),
              { DateTimeParameterDeclaration: { Name: 'D', TimeGranularity: 'DAY' } },
            ],
          }),
        ),
      ),
    ).toEqual([]);
  });
});
