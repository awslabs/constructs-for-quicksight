// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const PYTHON_KEYWORDS = new Set([
  'False',
  'None',
  'True',
  'and',
  'as',
  'assert',
  'async',
  'await',
  'break',
  'class',
  'continue',
  'def',
  'del',
  'elif',
  'else',
  'except',
  'finally',
  'for',
  'from',
  'global',
  'if',
  'import',
  'in',
  'is',
  'lambda',
  'nonlocal',
  'not',
  'or',
  'pass',
  'raise',
  'return',
  'try',
  'while',
  'with',
  'yield',
]);
const JAVA_KEYWORDS = new Set([
  'abstract',
  'assert',
  'boolean',
  'break',
  'byte',
  'case',
  'catch',
  'char',
  'class',
  'const',
  'continue',
  'default',
  'do',
  'double',
  'else',
  'enum',
  'extends',
  'final',
  'finally',
  'float',
  'for',
  'goto',
  'if',
  'implements',
  'import',
  'instanceof',
  'int',
  'interface',
  'long',
  'native',
  'new',
  'package',
  'private',
  'protected',
  'public',
  'return',
  'short',
  'static',
  'strictfp',
  'super',
  'switch',
  'synchronized',
  'this',
  'throw',
  'throws',
  'transient',
  'try',
  'void',
  'volatile',
  'while',
  'true',
  'false',
  'null',
]);
const GO_KEYWORDS = new Set([
  'break',
  'case',
  'chan',
  'const',
  'continue',
  'default',
  'defer',
  'else',
  'fallthrough',
  'for',
  'func',
  'go',
  'goto',
  'if',
  'import',
  'interface',
  'map',
  'package',
  'range',
  'return',
  'select',
  'struct',
  'switch',
  'type',
  'var',
]);
// jsii refuses these member names in any case (JSII5016, an error); builders finish with to<Result>() instead.
const JSII_FORBIDDEN_MEMBERS = new Set(['build', 'equals', 'hashcode']);

interface JsiiMember {
  readonly name: string;
  readonly static?: boolean;
  readonly protected?: boolean;
  readonly optional?: boolean;
  /** jsii writes the declaring base type's fqn here on a member that overrides one. */
  readonly overrides?: string;
}
interface JsiiType {
  readonly kind: 'class' | 'interface' | 'enum';
  readonly name: string;
  readonly namespace?: string;
  readonly base?: string;
  readonly properties?: JsiiMember[];
  readonly methods?: JsiiMember[];
  readonly members?: JsiiMember[];
  readonly initializer?: { readonly parameters?: JsiiMember[] };
}
export interface JsiiAssembly {
  readonly name: string;
  readonly types: { [fqn: string]: JsiiType };
  readonly submodules?: { [fqn: string]: unknown };
}

/** jsii's Python member spelling: camelCase to snake_case, acronym runs kept together (dataSetArn -> data_set_arn, kpiVisual -> kpi_visual). */
function snake(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();
}
const pascal = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1);

export function auditAssembly(assembly: JsiiAssembly): string[] {
  const out: string[] = [];
  // Go identifiers live in one namespace per jsii submodule (pacmak emits a Go subpackage per submodule), so the
  // collision map is keyed by namespace: a root `Fn_Sum` and a `generated.Fn_Sum` do not collide. The `|` between
  // namespace and identifier cannot occur in either.
  const goNames = new Map<string, string>(); // `${namespace}|${identifier}` -> where it came from
  const claimGo = (ns: string, id: string, origin: string): void => {
    const key = `${ns}|${id}`;
    const prior = goNames.get(key);
    if (prior !== undefined && prior !== origin) {
      out.push(
        `go: identifier ${id} in package ${ns || '(root)'} is produced by both ${prior} and ${origin}`,
      );
    }
    goNames.set(key, origin);
  };
  for (const [fqn, type] of Object.entries(assembly.types)) {
    const ns = type.namespace ?? '';
    claimGo(ns, type.name, `type ${fqn}`);
    if (type.kind === 'class') claimGo(ns, `New${type.name}`, `constructor of ${fqn}`);
    for (const m of [...(type.properties ?? []), ...(type.methods ?? [])]) {
      if (PYTHON_KEYWORDS.has(snake(m.name)) || PYTHON_KEYWORDS.has(m.name)) {
        out.push(`python: ${fqn}.${m.name} is a Python keyword (${snake(m.name)})`);
      }
      if (JAVA_KEYWORDS.has(m.name)) out.push(`java: ${fqn}.${m.name} is a Java reserved word`);
      if (GO_KEYWORDS.has(m.name)) {
        out.push(`go: ${fqn}.${m.name} is a Go keyword (reaches generated unexported helpers)`);
      }
      if (pascal(m.name) === type.name) {
        out.push(`dotnet: ${fqn}.${m.name} has the name of its enclosing type (CS0542)`);
      }
      if (JSII_FORBIDDEN_MEMBERS.has(m.name.toLowerCase())) {
        out.push(
          `jsii: ${fqn}.${m.name} is a forbidden member name (build/equals/hashCode, JSII5016); builders finish with to<Result>()`,
        );
      }
    }
    // pacmak's Go: a static method is Type_Method() and a static property (Version.PACKAGE_VERSION, FormulaFile.PATTERN)
    // is Type_PROPERTY(), both package-level.
    for (const m of type.methods ?? []) {
      if (m.static) claimGo(ns, `${type.name}_${pascal(m.name)}`, `static ${fqn}.${m.name}`);
    }
    for (const m of type.properties ?? []) {
      if (m.static) claimGo(ns, `${type.name}_${m.name}`, `static property ${fqn}.${m.name}`);
    }
    if (type.kind === 'enum') {
      const seen = new Map<string, string>();
      for (const m of type.members ?? []) {
        const key = m.name.toUpperCase();
        const prior = seen.get(key);
        if (prior !== undefined) {
          out.push(`dotnet: enum ${fqn} members ${prior} and ${m.name} differ only by case`);
        }
        seen.set(key, m.name);
        claimGo(ns, `${type.name}_${m.name}`, `enum member ${fqn}.${m.name}`);
      }
    }
  }
  return out.sort();
}

/**
 * The general rule: nothing in core or cdk is exported as a module-level function or const. jsii carries
 * only classes, interfaces and enums, so a runtime export of lib/index.js that is not a root class or enum of the
 * assembly, and not a submodule, reaches TypeScript and no other language. Interfaces have no runtime export, so the
 * runtime key set must be a subset of {root classes, root enums, submodule short names}.
 */
export function moduleLevelExports(assembly: JsiiAssembly, runtimeExports: string[]): string[] {
  const allowed = new Set<string>();
  for (const type of Object.values(assembly.types)) {
    if ((type.kind === 'class' || type.kind === 'enum') && !type.namespace) allowed.add(type.name);
  }
  for (const fqn of Object.keys(assembly.submodules ?? {}))
    allowed.add(fqn.slice(assembly.name.length + 1));
  return runtimeExports.filter((k) => k !== '__esModule' && !allowed.has(k)).sort();
}

// The seventeen error classes in src/errors.ts, reached through @cfq/core/errors. Sixteen are TypeScript-only and never in
// the assembly (jsii refuses a public class extending Error); DataPrepStepError declares no base, so it is on the root. ExpressionError is the base of
// UnknownFunctionError, ParseError and ExpressionTypeError. A class added or dropped changes this list, the exact-equality assertion below, and nothing else
// in this file (DataSetPropsError is the construction-time props refusal).
const ERROR_CLASSES = [
  'CfqError',
  'ParseError',
  'ExpressionTypeError',
  'UnknownFunctionError',
  'DataPrepStepError',
  'ValidationError',
  'DependencyCycleError',
  'DuplicateDatasetIdentifierError',
  'InvalidDatasetIdentifierError',
  'DataSetPropsError',
  'InAppDataSetArnError',
  'CaseFoldCollisionError',
  'DuplicateVisualIdError',
  'UnplacedVisualError',
  'VisualPlacementError',
  'DuplicateSheetError',
  'ExpressionError',
];

// The protected members the public API DECLARES, `<fqn>.<member>`, sorted. A bare protected helper
// added beyond this list is `_`-prefixed and `@internal` instead (jsii strips it from the
// assembly), never listed here.
// QuickSightResource: arnKind, idFieldName, requestBody, cfnProperties, ruleSchema, referencedResources, assertSameApp,
// boundDatasetIdentifiers; DefinitionResource: datasetSchemasForRules; QsVisual: requireWellColumn.
const EXPECTED_PROTECTED_MEMBERS = [
  '@cfq/core.DefinitionResource.datasetSchemasForRules',
  '@cfq/core.QsVisual.requireWellColumn',
  '@cfq/core.QuickSightResource.arnKind',
  '@cfq/core.QuickSightResource.assertSameApp',
  '@cfq/core.QuickSightResource.boundDatasetIdentifiers',
  '@cfq/core.QuickSightResource.cfnProperties',
  '@cfq/core.QuickSightResource.idFieldName',
  '@cfq/core.QuickSightResource.referencedResources',
  '@cfq/core.QuickSightResource.requestBody',
  '@cfq/core.QuickSightResource.ruleSchema',
];

/**
 * Every protected method or property the assembly carries for a class, as `<fqn>.<member>`, sorted (a constructor is not
 * a member here). jsii lists a protected member on every class that declares or overrides it, and marks an override with
 * `overrides`; a member counts once, at the class that declares it, so the list is the declared members and not
 * every subclass's override of them.
 */
export function protectedMembers(assembly: JsiiAssembly): string[] {
  const out: string[] = [];
  for (const [fqn, type] of Object.entries(assembly.types)) {
    if (type.kind !== 'class') continue;
    for (const m of [...(type.properties ?? []), ...(type.methods ?? [])]) {
      if (m.protected === true && m.overrides === undefined) out.push(`${fqn}.${m.name}`);
    }
  }
  return out.sort();
}

/** Compiles one jsii package when its assembly is absent; core's `test` task runs without a compile. */
function compileWhenAbsent(dir: string): void {
  if (!existsSync(join(dir, '.jsii')))
    execFileSync('yarn', ['compile'], { cwd: dir, stdio: 'inherit' });
}

describe('protectedMembers on the planted fixture', () => {
  const planted: JsiiAssembly = {
    name: '@cfq/core',
    types: {
      '@cfq/core.Base': {
        kind: 'class',
        name: 'Base',
        methods: [{ name: 'arnKind', protected: true }, { name: 'toDefinition' }],
      },
      '@cfq/core.Other': {
        kind: 'class',
        name: 'Other',
        methods: [{ name: 'helper', protected: true }],
      },
      '@cfq/core.Child': {
        kind: 'class',
        name: 'Child',
        base: '@cfq/core.Base',
        methods: [{ name: 'arnKind', protected: true, overrides: '@cfq/core.Base' }],
      },
    },
  };
  it('lists exactly the protected declarations, class by class, none of the public members and none of the overrides', () => {
    expect(protectedMembers(planted)).toEqual(['@cfq/core.Base.arnKind', '@cfq/core.Other.helper']);
  });
  it('shows an undeclared bare protected helper as a difference from the declared list', () => {
    expect(protectedMembers(planted)).not.toEqual(EXPECTED_PROTECTED_MEMBERS);
  });
});

describe('auditAssembly on the planted fixture', () => {
  const planted = JSON.parse(
    readFileSync(join(__dirname, 'fixtures', 'jsii-naming', 'colliding.jsii.json'), 'utf8'),
  ) as JsiiAssembly;
  const violations = auditAssembly(planted);
  it('flags the Python keyword member', () => {
    expect(violations).toContain('python: @cfq/core.FromFilter.from is a Python keyword (from)');
  });
  it('flags the Java reserved word member', () => {
    expect(violations).toContain('java: @cfq/core.FromFilter.default is a Java reserved word');
  });
  it('flags the property named like its type', () => {
    expect(violations).toContain(
      'dotnet: @cfq/core.FromFilter.fromFilter has the name of its enclosing type (CS0542)',
    );
  });
  it('flags enum members that differ only by case', () => {
    expect(violations).toContain(
      'dotnet: enum @cfq/core.WeekStart members SUNDAY and Sunday differ only by case',
    );
  });
  it('flags the Go identifier collision between a static method and a type in the same package', () => {
    expect(
      violations.some((v) =>
        v.startsWith('go: identifier Fn_Sum in package (root) is produced by both'),
      ),
    ).toBe(true);
  });
  it('does not flag the same Go identifier in another submodule (another Go package)', () => {
    expect(violations.some((v) => v.includes('in package generated'))).toBe(false);
  });
  it('flags the jsii-forbidden member name build (JSII5016)', () => {
    expect(violations).toContain(
      'jsii: @cfq/core.Fn.build is a forbidden member name (build/equals/hashCode, JSII5016); builders finish with to<Result>()',
    );
  });
  it('finds exactly these six classes and nothing else', () => {
    expect(violations).toHaveLength(7); // 'default' is also a Go keyword, so FromFilter.default is reported twice
  });
});

describe('moduleLevelExports on the planted fixture', () => {
  const planted: JsiiAssembly = {
    name: '@cfq/core',
    types: {
      '@cfq/core.Fn': { kind: 'class', name: 'Fn' },
      '@cfq/core.WeekStart': { kind: 'enum', name: 'WeekStart' },
      '@cfq/core.IRule': { kind: 'interface', name: 'IRule' },
    },
    submodules: { '@cfq/core.generated': {} },
  };
  it('admits root classes, enums and the submodule', () => {
    expect(moduleLevelExports(planted, ['Fn', 'WeekStart', 'generated', '__esModule'])).toEqual([]);
  });
  it('names a runtime export the assembly has no class or enum for (a module-level function or const)', () => {
    expect(moduleLevelExports(planted, ['Fn', 'legacyParse', 'LEGACY_IDS'])).toEqual([
      'LEGACY_IDS',
      'legacyParse',
    ]);
  });
});

// Both jsii packages. The cdk arm reads the sibling package in this monorepo.
const PACKAGES: Array<{ name: string; dir: string; minTypes: number }> = [
  { name: '@cfq/core', dir: join(__dirname, '..'), minTypes: 100 },
  { name: '@cfq/cdk', dir: join(__dirname, '..', '..', 'cdk'), minTypes: 5 },
];

describe.each(PACKAGES)('the committed assembly of $name', ({ name, dir, minTypes }) => {
  const assemblyPath = join(dir, '.jsii');
  beforeAll(() => compileWhenAbsent(dir), 300_000);
  const load = (): JsiiAssembly => JSON.parse(readFileSync(assemblyPath, 'utf8')) as JsiiAssembly;
  it('has no target-language naming violation', () => {
    const assembly = load();
    expect(assembly.name).toBe(name);
    expect(Object.keys(assembly.types).length).toBeGreaterThan(minTypes); // the denominator: an empty assembly must not pass
    expect(auditAssembly(assembly)).toEqual([]);
  });
  it('exports no module-level function or const (every runtime export is a class, an enum or a submodule)', () => {
    const runtime = Object.keys(jest.requireActual<object>(join(dir, 'lib')));
    expect(runtime.length).toBeGreaterThan(0); // the denominator: an empty lib must not pass
    expect(moduleLevelExports(load(), runtime)).toEqual([]);
  });
  it('carries no error class but DataPrepStepError (the others are TypeScript-only, in src/errors.ts)', () => {
    const assembly = load();
    for (const cls of ERROR_CLASSES) {
      const type = assembly.types[`${name}.${cls}`];
      if (cls === 'DataPrepStepError' && name === '@cfq/core') {
        expect(type?.kind).toBe('class');
      } else {
        expect(type).toBeUndefined();
      }
    }
  });
  it('exports Version with the one static PACKAGE_VERSION (not VERSION, which C# renames the class for)', () => {
    const version = load().types[`${name}.Version`];
    expect(version?.kind).toBe('class');
    expect(version?.properties?.map((p) => [p.name, p.static === true])).toEqual([
      ['PACKAGE_VERSION', true],
    ]);
  });
  it('compiles under jsii with no warning (the compile is held to zero warnings)', () => {
    // jsii prints `warning JSII<nnnn>: ...` for a reserved word (5018), a static VERSION (5019), an unpinned constructs
    // devDependency (6) or a missing README (3), exits 0 anyway, and the warning ships unless something reads it. This does.
    const r = spawnSync('yarn', ['--silent', 'compile'], {
      cwd: dir,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    expect(r.status).toBe(0);
    expect(`${r.stdout}\n${r.stderr}`).not.toMatch(/warning JSII\d+/);
    expect(existsSync(assemblyPath)).toBe(true); // the denominator: the compile that printed nothing did write the assembly
  }, 300_000);
});

describe('the committed core assembly, required shapes', () => {
  const coreDir = join(__dirname, '..');
  let assembly: JsiiAssembly;
  beforeAll(() => {
    compileWhenAbsent(coreDir);
    assembly = JSON.parse(readFileSync(join(coreDir, '.jsii'), 'utf8')) as JsiiAssembly;
  }, 300_000);
  it('exports the generated model as the submodule `generated`, with hand-written classes at the root', () => {
    expect(Object.keys(assembly.submodules ?? {})).toContain('@cfq/core.generated');
    expect(assembly.types['@cfq/core.generated.DashboardVersionDefinition']?.namespace).toBe(
      'generated',
    );
    expect(assembly.types['@cfq/core.Dashboard']?.kind).toBe('class');
    expect(
      assembly.types['@cfq/core.Expressions']?.methods?.some((m) => m.name === 'parse' && m.static),
    ).toBe(true);
    expect(
      assembly.types['@cfq/core.FormulaFile']?.properties?.some(
        (p) => p.name === 'PATTERN' && p.static,
      ),
    ).toBe(true);
    // Dashboard's ONE public static is DEFAULT_PUBLISH_OPTIONS. The analysis defaults
    // (DEFAULT_ANALYSIS_DEFAULTS, DEFAULT_ANALYSIS_DEFAULTS_JSON, DEFAULT_OPTIONS) are module-level
    // consts of dashboard.ts, never exported, so the generated model of the four targets carries no
    // struct-valued static that was never declared. Exact equality, so a static creeping back
    // onto the class fails here.
    const dashboardStatics = (assembly.types['@cfq/core.Dashboard']?.properties ?? [])
      .filter((p) => p.static)
      .map((p) => p.name);
    expect(dashboardStatics).toEqual(['DEFAULT_PUBLISH_OPTIONS']);
    // The two protected members of QuickSightResource jsii carries are assertSameApp() and
    // referencedResources(); a protected member is in the assembly (jsii emits it for subclassing
    // in every target). referencedResources() is a NORMAL protected override and dependencies() is
    // built from it; there is no private per-class edge list (jsii omits private members, so the
    // assembly carries exactly these two and the signature is unchanged). DataSet.schemaForRules()
    // is PUBLIC and jsii-visible (an optional return, UNDEFINED for a schema the columns cannot be
    // read from, never an empty array); a protected or missing schemaForRules means a wrong
    // declaration in DataSet, or a stale .jsii.
    const resource = assembly.types['@cfq/core.QuickSightResource'];
    expect(resource?.methods?.some((m) => m.name === 'assertSameApp' && m.protected === true)).toBe(
      true,
    );
    expect(
      resource?.methods?.some((m) => m.name === 'referencedResources' && m.protected === true),
    ).toBe(true);
    expect(resource?.methods?.some((m) => m.name === 'ownReferences')).toBe(false);
    const dataSet = assembly.types['@cfq/core.DataSet'];
    expect(
      dataSet?.methods?.some((m) => m.name === 'schemaForRules' && !m.protected && !m.static),
    ).toBe(true);
    // The brand test is a PUBLIC jsii-visible static, so a consumer in any target asks the same
    // question the base asks (the smoke programs call it in all five).
    expect(
      resource?.methods?.some(
        (m) => m.name === 'isQuickSightResource' && m.static === true && m.protected !== true,
      ),
    ).toBe(true);
    // EVERY protected member of an exported class is declared in the list above or is `_`-prefixed
    // and `@internal` (jsii strips the latter), so the assembly's protected surface is exactly the
    // declared list, one entry per declaring class, and the dry-run declarations in tools/jsii-dry
    // and the real assembly agree on it. The base's RuleContext hook is named
    // ruleSchema(), so schemaForRules() is never protected (the check above reads it public).
    expect(protectedMembers(assembly)).toEqual(EXPECTED_PROTECTED_MEMBERS);
    // RuleContext (a struct) carries `knownDatasetIdentifiers` as an OPTIONAL member, the list
    // CFQ-DATASET-004 judges against, so a consumer in any target can set it on a context it builds.
    expect(
      assembly.types['@cfq/core.RuleContext']?.properties?.some(
        (p) => p.name === 'knownDatasetIdentifiers' && p.optional === true,
      ),
    ).toBe(true);
    // UnknownCall's constructor ends in the optional `arityError` parameter and the class keeps the
    // optional `arityError` member, so a jsii consumer and the parser in another module set it
    // without a cast.
    const unknownCall = assembly.types['@cfq/core.UnknownCall'];
    expect(unknownCall?.initializer?.parameters?.map((p) => [p.name, p.optional === true])).toEqual(
      [
        ['name', false],
        ['args', false],
        ['arityError', true],
      ],
    );
    expect(
      unknownCall?.properties?.some((p) => p.name === 'arityError' && p.optional === true),
    ).toBe(true);
  });
  it('keeps the seventeen error classes in lib/errors.js, sixteen of them outside the assembly, each setting name only', () => {
    const errors = jest.requireActual<{ [key: string]: unknown }>(join(coreDir, 'lib', 'errors'));
    expect(Object.keys(errors).sort()).toEqual([...ERROR_CLASSES].sort());
    const { FunctionCatalog } = jest.requireActual<{
      FunctionCatalog: { spec(name: string): unknown };
    }>(join(coreDir, 'lib'));
    const UnknownFunctionError = errors.UnknownFunctionError as {
      isUnknownFunctionError(e: unknown): boolean;
    };
    let caught: unknown;
    try {
      FunctionCatalog.spec('nosuchfunction');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(UnknownFunctionError.isUnknownFunctionError(caught)).toBe(true);
    // name is the class name, message is the detail alone, no `<ClassName>: ` prefix
    expect((caught as Error).name).toBe('UnknownFunctionError');
    expect((caught as Error).message).toBe("Function 'nosuchfunction' is not supported");
  });
});
