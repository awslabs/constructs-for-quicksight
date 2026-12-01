// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';
import { complianceViolations } from '../src/compliance';
import { Model } from '../src/generate-model';
import {
  enumMemberName,
  memberName,
  MemberNameTable,
  RENAME_SUFFIX,
  RESERVED_WORDS,
  TypeNameTable,
} from '../src/naming';
import { QUICKSIGHT_TYPES } from '../src/types';

const MEMBER_CASES: [string, string][] = [
  ['VisualId', 'visualId'],
  ['Type', 'typeProp'],
  ['Range', 'rangeProp'],
  ['KPIVisual', 'kpiVisual'],
  ['KPIOptions', 'kpiOptions'],
  ['VPCConnectionId', 'vpcConnectionId'],
  ['VPCId', 'vpcId'],
  ['OAuthScope', 'oAuthScope'],
  ['QBusinessInsightsStatus', 'qBusinessInsightsStatus'],
  ['XAxisLocation', 'xAxisLocation'],
  ['S3Source', 's3Source'],
  ['URLOperation', 'urlOperation'],
  ['IAMParameters', 'iamParameters'],
  ['From', 'fromProp'],
  ['FromValue', 'fromValue'],
  ['Base', 'baseProp'],
  ['Namespace', 'namespaceProp'],
  ['Operator', 'operatorProp'],
  // A run of 2+ capitals that is followed by the next word, or that ends the name, folds to
  // Capitalized form, as the `case` package jsii compares against does.
  ['DataQAEnabledOption', 'dataQaEnabledOption'],
  ['ExportToCSVOption', 'exportToCsvOption'],
  ['DBInstanceClass', 'dbInstanceClass'],
  ['AwsAccountId', 'awsAccountId'],
  ['ExportToCSV', 'exportToCsv'],
  ['BucketARN', 'bucketArn'],
  ['SourceURI', 'sourceUri'],
  ['S3URI', 's3Uri'],
  // A two-letter trailing run folds too (CDK spells vpcId).
  ['UserID', 'userId'],
  // A run followed by a digit folds too: left alone it reads as three capitals to the compliance check.
  // (A two-capital run before a digit folds the same way, `DbIP4Address` -> `dbIp4Address`; whether
  // jsii spells that one the same is an open question, and no committed schema has one.)
  ['ExportToCSV2Option', 'exportToCsv2Option'],
  ['SourceARN2', 'sourceArn2'],
];

describe('memberName', () => {
  it.each(MEMBER_CASES)('%s -> %s', (cfn, camel) => {
    expect(memberName(cfn)).toBe(camel);
  });

  it('yields a name the compliance check accepts for every case above', () => {
    const members = MEMBER_CASES.map(([cfn]) => ({
      cfnName: cfn,
      name: memberName(cfn),
      type: { kind: 'string' } as const,
      required: false,
    }));
    const model: Model = {
      structs: [
        { name: 'Cases', origin: 'definition', members, variant: false, constraintVariants: {} },
      ],
      enums: [],
      memberNames: [],
      variants: [],
      resources: [],
    };
    expect(complianceViolations(model)).toEqual([]);
  });

  it('never yields a name that is a reserved word, and the suffix is applied once', () => {
    // Only the lowercase-first words: memberName's output always starts lowercase, so the capitalized
    // Python words (True, False, None) can never be produced and are pinned present separately below.
    for (const word of [...RESERVED_WORDS].filter((w) => /^[a-z]/.test(w))) {
      const cfn = word[0]!.toUpperCase() + word.slice(1);
      const out = memberName(cfn);
      expect(RESERVED_WORDS.has(out)).toBe(false);
      expect(out).toBe(`${word}${RENAME_SUFFIX}`);
    }
  });

  it('RESERVED_WORDS is the plain union: the capitalized Python words are members', () => {
    for (const word of ['True', 'False', 'None']) expect(RESERVED_WORDS.has(word)).toBe(true);
  });

  it('refuses a name that is not PascalCase ASCII', () => {
    expect(() => memberName('bad-name')).toThrow('member name "bad-name" is not PascalCase');
    expect(() => memberName('lower')).toThrow('member name "lower" is not PascalCase');
  });
});

describe('enumMemberName', () => {
  it.each([
    ['FULL_REFRESH', 'FULL_REFRESH'],
    ['MINUTE15', 'MINUTE15'],
    ['Auto', 'AUTO'],
    ['en-US', 'EN_US'],
    ['3D', 'V_3D'],
  ])('%s -> %s', (value, member) => {
    expect(enumMemberName(value)).toBe(member);
  });

  it.each(['', '-', '+', '___'])('refuses %j, which has no letter or digit', (value) => {
    expect(() => enumMemberName(value)).toThrow(`enum value "${value}" has no letter or digit`);
  });
});

describe('TypeNameTable', () => {
  it('accepts the same name from the same origin (shared definitions) and refuses a different origin', () => {
    const t = new TypeNameTable();
    t.claim('KPIVisual', 'definition');
    t.claim('KPIVisual', 'definition');
    t.claim('RefreshOnDay', 'definition');
    expect(() =>
      t.claim('RefreshOnDay', 'hoisted RefreshScheduleMap/ScheduleFrequency/RefreshOnDay'),
    ).toThrow(
      'type name collision: "RefreshOnDay" is both definition and hoisted RefreshScheduleMap/ScheduleFrequency/RefreshOnDay',
    );
    expect(() => t.claim('KPIVisual', 'resource Dashboard')).toThrow('type name collision');
  });
});

describe('MemberNameTable', () => {
  it('maps camel to cfn and returns sorted entries', () => {
    const t = new MemberNameTable();
    expect(t.add('KPIVisual')).toBe('kpiVisual');
    expect(t.add('From')).toBe('fromProp');
    expect(t.add('KPIVisual')).toBe('kpiVisual');
    expect(t.entries()).toEqual([
      ['fromProp', 'From'],
      ['kpiVisual', 'KPIVisual'],
    ]);
  });

  it('refuses two cfn names that camelCase to the same member', () => {
    const t = new MemberNameTable();
    t.add('VPCId');
    expect(() => t.add('VpcId')).toThrow(
      'camelCase collision: "VpcId" and "VPCId" both become "vpcId"',
    );
  });

  it('keeps From and FromValue apart in ONE table (fromProp and fromValue)', () => {
    const t = new MemberNameTable();
    expect(t.add('From')).toBe('fromProp');
    expect(t.add('FromValue')).toBe('fromValue');
    expect(t.entries()).toEqual([
      ['fromProp', 'From'],
      ['fromValue', 'FromValue'],
    ]);
  });
});

describe('committed schemas and the flat member-name table', () => {
  const schemasDir = path.join(__dirname, '..', 'schemas');
  const SCHEMA_FILES = fs
    .readdirSync(schemasDir)
    .filter((f) => f.endsWith('.json'))
    .sort();

  /** Every key of every `properties` object anywhere in a parsed schema. */
  function memberKeys(node: unknown, out = new Set<string>()): Set<string> {
    if (Array.isArray(node)) {
      for (const n of node) memberKeys(n, out);
    } else if (node !== null && typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        if (k === 'properties' && v !== null && typeof v === 'object') {
          for (const name of Object.keys(v)) out.add(name);
        }
        memberKeys(v, out);
      }
    }
    return out;
  }

  /**
   * Every name the Builder puts through its ONE MemberNameTable: the member keys (the resource's
   * top-level `properties` included). Definition names are not members. A definition `oneOf` that
   * the loader maps (shape A or shape B) becomes an object whose members are keys of the definition's
   * own `properties` or of its branches' `properties`, and `memberKeys` reads `properties` inside
   * `oneOf` branches too, so those members are in the set. The real-Builder test in
   * generate-model.test.ts is the one proof of the whole table.
   */
  function tableNames(doc: unknown, out = new Set<string>()): Set<string> {
    return memberKeys(doc, out);
  }

  /** Every name through `memberName` into one fresh table, in a fixed order so a message is stable. */
  function fillTable(names: Iterable<string>): MemberNameTable {
    const table = new MemberNameTable();
    for (const name of [...names].sort()) table.add(name);
    return table;
  }

  it('finds one schema file per resource type and no other', () => {
    expect(SCHEMA_FILES).toEqual(QUICKSIGHT_TYPES.map((t) => t.file).sort());
  });

  it('one table accepts every member key of all the schemas', () => {
    const names = new Set<string>();
    for (const f of SCHEMA_FILES) {
      tableNames(JSON.parse(fs.readFileSync(path.join(schemasDir, f), 'utf8')), names);
    }
    // A dead corpus would pass the next line vacuously: the table must be well populated.
    expect(names.has('VisualId')).toBe(true);
    expect(() => fillTable(names)).not.toThrow();
    expect(fillTable(names).entries().length).toBeGreaterThan(500);
  });

  it('the proof flags a planted collision under the rename suffix (control)', () => {
    const planted = {
      definitions: { X: { properties: { From: {}, [`From${RENAME_SUFFIX}`]: {} } } },
    };
    expect(() => fillTable(tableNames(planted))).toThrow(
      `camelCase collision: "From${RENAME_SUFFIX}" and "From" both become "from${RENAME_SUFFIX}"`,
    );
  });

  it('the proof flags an acronym-shaped suffix collision (control): IS is reserved, ISProp is not', () => {
    const planted = { definitions: { X: { properties: { IS: {}, [`IS${RENAME_SUFFIX}`]: {} } } } };
    expect(() => fillTable(tableNames(planted))).toThrow(
      `camelCase collision: "IS${RENAME_SUFFIX}" and "IS" both become "is${RENAME_SUFFIX}"`,
    );
  });
});
