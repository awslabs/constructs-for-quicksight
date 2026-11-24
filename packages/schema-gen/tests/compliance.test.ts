// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { buildModel, EnumType, Member, Model, Struct } from '../src/generate-model';
import { checkCompliance, complianceViolations } from '../src/compliance';
import { loadFixture } from './fixtures/load-fixture';

const clean = (): Model => buildModel(loadFixture());

function withStruct(m: Model, s: Struct): Model {
  return { ...m, structs: [...m.structs, s] };
}
function withEnum(m: Model, e: EnumType): Model {
  return { ...m, enums: [...m.enums, e] };
}
const str = { kind: 'string' } as const;
const member = (name: string): Member => ({ cfnName: name, name, type: str, required: false });
const struct = (name: string, members: Member[] = [member('ok')]): Struct => ({
  name,
  origin: 'definition',
  members,
  variant: false,
  constraintVariants: {},
});

describe('complianceViolations', () => {
  it('is empty for the fixture model', () => {
    expect(complianceViolations(clean())).toEqual([]);
    expect(() => checkCompliance(clean())).not.toThrow();
  });

  it.each<[string, (m: Model) => Model, string]>([
    [
      'constructor member',
      (m) => withStruct(m, struct('Bad', [member('constructor')])),
      'jsii: Bad.constructor: member named constructor',
    ],
    [
      'java getter',
      (m) => withStruct(m, struct('Bad', [member('getThing')])),
      'jsii: Bad.getThing: member looks like a Java getter',
    ],
    [
      'I-prefixed struct',
      (m) => withStruct(m, struct('IAMThing')),
      'jsii: IAMThing: type name starts with I followed by a capital, read as a behavioral interface',
    ],
    [
      'I-prefixed enum',
      (m) => withEnum(m, { name: 'IOMode', members: [{ name: 'A', value: 'A' }] }),
      'jsii: IOMode: type name starts with I followed by a capital, read as a behavioral interface',
    ],
    [
      'non-camel member',
      (m) => withStruct(m, struct('Bad', [member('kPIVisual')])),
      'jsii: Bad.kPIVisual: member is not strict camelCase',
    ],
    [
      'capital-start member',
      (m) => withStruct(m, struct('Bad', [member('Visual')])),
      'jsii: Bad.Visual: member is not strict camelCase',
    ],
    [
      'bad enum member',
      (m) => withEnum(m, { name: 'E', members: [{ name: 'low', value: 'low' }] }),
      'jsii: E.low: enum member is not UPPER_SNAKE',
    ],
    [
      'non-pascal type',
      (m) => withStruct(m, struct('bad_type')),
      'jsii: bad_type: type name is not PascalCase',
    ],
    [
      'struct and enum share a name',
      (m) => withEnum(m, { name: 'Label', members: [{ name: 'A', value: 'A' }] }),
      'jsii: Label: both a struct and an enum',
    ],
    [
      'dangling struct ref',
      (m) =>
        withStruct(
          m,
          struct('Bad', [
            { cfnName: 'X', name: 'x', type: { kind: 'struct', name: 'Ghost' }, required: false },
          ]),
        ),
      'jsii: Bad.x: refers to unknown type Ghost',
    ],
    [
      'dangling enum ref in an array',
      (m) =>
        withStruct(
          m,
          struct('Bad', [
            {
              cfnName: 'X',
              name: 'x',
              type: { kind: 'array', items: { kind: 'enum', name: 'Ghost' } },
              required: false,
            },
          ]),
        ),
      'jsii: Bad.x: refers to unknown type Ghost',
    ],
    [
      'unknown type kind',
      (m) =>
        withStruct(
          m,
          struct('Bad', [
            { cfnName: 'X', name: 'x', type: { kind: 'union' } as never, required: false },
          ]),
        ),
      'jsii: Bad.x: unsupported type kind union',
    ],
    [
      'build member',
      (m) => withStruct(m, struct('Bad', [member('build')])),
      'jsii: Bad.build: member named build, equals or hashCode',
    ],
    [
      'hashCode member',
      (m) => withStruct(m, struct('Bad', [member('hashCode')])),
      'jsii: Bad.hashCode: member named build, equals or hashCode',
    ],
    [
      'reserved word',
      (m) => withStruct(m, struct('Bad', [member('type')])),
      'jsii: Bad.type: member is a jsii reserved word',
    ],
  ])('flags %s', (_title, mutate, expected) => {
    const violations = complianceViolations(mutate(clean()));
    expect(violations).toContain(expected);
    expect(() => checkCompliance(mutate(clean()))).toThrow(expected);
  });

  it('reports a name that is in both the struct and the enum set once', () => {
    const m = withEnum(clean(), { name: 'Label', members: [{ name: 'A', value: 'A' }] });
    const violations = complianceViolations(m);
    const both = violations.filter((v) => v === 'jsii: Label: both a struct and an enum');
    expect(both).toHaveLength(1);
  });

  it('flags a duplicate enum member (built directly: the Builder refuses the clash first)', () => {
    const m = withEnum(clean(), {
      name: 'Dup',
      members: [
        { name: 'A', value: 'a' },
        { name: 'A', value: 'b' },
      ],
    });
    expect(complianceViolations(m)).toEqual(['jsii: Dup.A: duplicate enum member']);
  });

  it('allows a set-prefixed member and reports every violation at once', () => {
    const m = withStruct(
      withStruct(clean(), struct('Ok', [member('setParametersOperation')])),
      struct('Bad', [member('constructor'), member('getX')]),
    );
    const violations = complianceViolations(m);
    expect(violations.filter((v) => v.startsWith('jsii: Ok'))).toEqual([]);
    expect(violations).toHaveLength(2);
    expect(() => checkCompliance(m)).toThrow(/constructor[\s\S]*getX/);
  });
});
