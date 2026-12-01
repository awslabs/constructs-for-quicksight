// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  AggregationClass,
  ArgKind,
  BinaryOp,
  BinaryOperator,
  Call,
  Expr,
  Expressions,
  Field,
  FieldList,
  Fn,
  FunctionCatalog,
  Keyword,
  Level,
  Lit,
  LitList,
  LitType,
  Param,
  Raw,
  SortDirection,
  SortKey,
  UnaryOp,
  UnaryOperator,
  UnknownCall,
} from '../../src/expr';
import type { FunctionSpec } from '../../src/expr';
import { ExpressionError, UnknownFunctionError } from '../../src/errors'; // TypeScript-only: not on the package root
import { QsType } from '../../src/types';

/** A struct with its readonly members made writable, to edit a copy the catalog handed out. */
type Editable<T> = { -readonly [K in keyof T]: T[K] };

describe('Field', () => {
  it('renders braced, whatever the name holds', () => {
    expect(new Field('Sales').render()).toBe('{Sales}');
    expect(new Field('Order Date').render()).toBe('{Order Date}');
    expect(new Field("Brand's Line").render()).toBe("{Brand's Line}");
    expect(new Field('Gross, net').render()).toBe('{Gross, net}');
  });
  it('refuses an empty name when it is built, with an ExpressionError, the class a caller catches', () => {
    // How a name is written inside braces, its escapes and an opening brace included, is pinned with the other lexical forms
    // in lexical.test.ts; what the constructor refuses, and with which class, is pinned here.
    expect(() => new Field('')).toThrow(ExpressionError);
    expect(() => new Field('')).toThrow(new ExpressionError('A field name may not be empty'));
  });
});

describe('Param', () => {
  it('renders dollar-braced', () => {
    expect(new Param('SelectedYear').render()).toBe('${SelectedYear}');
  });
  it('refuses an empty name when it is built, with an ExpressionError, the class a caller catches', () => {
    expect(() => new Param('')).toThrow(ExpressionError);
    expect(() => new Param('')).toThrow(new ExpressionError('A parameter name may not be empty'));
  });
});

describe('Lit', () => {
  it('quotes a string with single quotes and escapes a single quote with a backslash', () => {
    expect(Lit.strValue('N/A').render()).toBe("'N/A'");
    expect(Lit.strValue("Seller's").render()).toBe("'Seller\\'s'");
    expect(Lit.strValue('{not a column}').render()).toBe("'{not a column}'");
  });
  it('refuses a control character and DEL when it is built, with an ExpressionError: no escape is documented for them', () => {
    // How a value is written inside quotes, a backslash written doubled included, is pinned with the other lexical forms in
    // lexical.test.ts.
    for (const value of ['a\nb', 'a\x7fb']) {
      expect(() => Lit.strValue(value)).toThrow(ExpressionError);
      expect(() => Lit.strValue(value)).toThrow(/no escape is documented/);
    }
  });
  it('renders numbers in shortest form and refuses non-finite values', () => {
    // The refusal of the exponent JavaScript writes with a plus sign (1e21) is pinned beside the number forms in lexical.test.ts.
    expect(Lit.numValue(0).render()).toBe('0');
    expect(Lit.numValue(-1).render()).toBe('-1');
    expect(Lit.numValue(1.5).render()).toBe('1.5');
    expect(Lit.numValue(1000000).render()).toBe('1000000');
    expect(Lit.numValue(100).litType).toBe(LitType.INTEGER);
    expect(Lit.numValue(0.1).litType).toBe(LitType.DECIMAL);
    expect(() => Lit.numValue(NaN)).toThrow(/finite/);
    expect(() => Lit.numValue(Infinity)).toThrow(/finite/);
  });
  it('builds a magnitude below 1e-6, negative too, as the literal the parser reads back from its text: the same text, type and value', () => {
    // JavaScript writes such a number with an exponent that has a minus sign. The text numValue writes for 1e-7 is pinned with
    // the other number forms in lexical.test.ts; this row pins that the parser reads each built text back as the same literal,
    // the negative one folded into a single number.
    const negative = Lit.numValue(-1.5e-7);
    expect([negative.litType, negative.render()]).toEqual([LitType.DECIMAL, '-1.5e-7']);
    for (const value of [1e-7, -1.5e-7]) {
      const built = Lit.numValue(value);
      const read = Expressions.parse(built.render());
      expect(read).toBeInstanceOf(Lit);
      expect([read.render(), (read as Lit).litType, (read as Lit).value]).toEqual([
        built.render(),
        built.litType,
        value,
      ]);
    }
  });
  it('refuses every Unicode control character, the line and paragraph separators and a lone surrogate', () => {
    for (const code of [0x85, 0x9f, 0x2028, 0x2029, 0xd800, 0xdfff]) {
      expect(() => Lit.strValue(`a${String.fromCharCode(code)}b`)).toThrow(
        /no escape is documented/,
      );
    }
    // A well-formed surrogate pair is one character and is written.
    expect(Lit.strValue(String.fromCharCode(0xd83d, 0xde00)).render()).toBe(
      `'${String.fromCharCode(0xd83d, 0xde00)}'`,
    );
  });
  it('refuses an integral value beyond the safe integers, so INTEGER never names a value that cannot be one', () => {
    expect(() => Lit.numValue(1e20)).toThrow(/may not exceed 9007199254740991/);
    expect(() => Lit.numValue(9007199254740993)).toThrow(/may not exceed 9007199254740991/);
    expect(Lit.numValue(Number.MAX_SAFE_INTEGER).litType).toBe(LitType.INTEGER);
    expect(Lit.numValue(-Number.MAX_SAFE_INTEGER).render()).toBe('-9007199254740991');
  });
  it('renders booleans lowercase and null as NULL', () => {
    expect(Lit.boolValue(true).render()).toBe('true');
    expect(Lit.boolValue(false).render()).toBe('false');
    expect(Lit.nullValue().render()).toBe('NULL');
  });
  it('renders a literal list in square brackets', () => {
    expect(new LitList([Lit.strValue('a'), Lit.strValue('b')]).render()).toBe("['a', 'b']");
    expect(() => new LitList([])).toThrow(/at least one/);
  });
});

describe('BinaryOp and UnaryOp', () => {
  const a = new Field('a');
  const b = new Field('b');
  const c = new Field('c');
  it('wraps every arithmetic operation in its own parentheses', () => {
    expect(new BinaryOp(BinaryOperator.ADD, a, b).render()).toBe('({a} + {b})');
    expect(
      new BinaryOp(BinaryOperator.DIV, new BinaryOp(BinaryOperator.SUB, a, b), c).render(),
    ).toBe('(({a} - {b}) / {c})');
    expect(new BinaryOp(BinaryOperator.MUL, a, Lit.numValue(2)).render()).toBe('({a} * 2)');
  });
  it('renders a comparison with no parentheses of its own', () => {
    expect(new BinaryOp(BinaryOperator.EQ, a, Lit.strValue('x')).render()).toBe("{a} = 'x'");
    expect(new BinaryOp(BinaryOperator.NE, a, Lit.numValue(0)).render()).toBe('{a} <> 0');
    expect(new BinaryOp(BinaryOperator.GE, a, b).render()).toBe('{a} >= {b}');
  });
  it('renders AND bare, OR parenthesized and NOT doubly closed', () => {
    const p = new BinaryOp(BinaryOperator.GT, a, Lit.numValue(0));
    const q = new BinaryOp(BinaryOperator.GT, b, Lit.numValue(0));
    expect(new BinaryOp(BinaryOperator.AND, p, q).render()).toBe('{a} > 0 AND {b} > 0');
    expect(new BinaryOp(BinaryOperator.OR, p, q).render()).toBe('({a} > 0 OR {b} > 0)');
    expect(new UnaryOp(UnaryOperator.NOT, p).render()).toBe('(NOT ({a} > 0))');
    expect(new UnaryOp(UnaryOperator.NEG, a).render()).toBe('-{a}');
  });
  it('wraps a child that binds less tightly than its parent, so the text reads as the tree is built', () => {
    const p = new BinaryOp(BinaryOperator.GT, a, Lit.numValue(0));
    const q = new BinaryOp(BinaryOperator.GT, b, Lit.numValue(0));
    const eq = (l: Field, r: Field) => new BinaryOp(BinaryOperator.EQ, l, r);
    expect(
      new BinaryOp(
        BinaryOperator.EQ,
        new BinaryOp(BinaryOperator.AND, p, q),
        Lit.boolValue(false),
      ).render(),
    ).toBe('({a} > 0 AND {b} > 0) = false');
    expect(new UnaryOp(UnaryOperator.NEG, eq(a, b)).render()).toBe('-({a} = {b})');
    expect(new BinaryOp(BinaryOperator.ADD, p, b).render()).toBe('(({a} > 0) + {b})');
    expect(new BinaryOp(BinaryOperator.EQ, eq(a, b), c).render()).toBe('(({a} = {b}) = {c})');
    expect(new UnaryOp(UnaryOperator.NEG, new UnaryOp(UnaryOperator.NEG, a)).render()).toBe(
      '-(-{a})',
    );
    // A child that binds at least as tightly, and OR, which closes itself, stay as they were.
    expect(
      new BinaryOp(BinaryOperator.OR, new BinaryOp(BinaryOperator.AND, p, q), p).render(),
    ).toBe('({a} > 0 AND {b} > 0 OR {a} > 0)');
    expect(
      new BinaryOp(BinaryOperator.AND, new BinaryOp(BinaryOperator.AND, p, q), p).render(),
    ).toBe('{a} > 0 AND {b} > 0 AND {a} > 0');
  });
  it('refuses an operator or a sort direction outside its enum, naming the value', () => {
    expect(() => new BinaryOp('and' as BinaryOperator, a, b)).toThrow(ExpressionError);
    expect(() => new BinaryOp('and' as BinaryOperator, a, b)).toThrow(
      new ExpressionError("'and' is not a binary operator"),
    );
    // % and ^ are the members MOD and POW of the service grammar's operators; a symbol outside the enum is still refused.
    expect(() => new BinaryOp('&&' as BinaryOperator, a, b)).toThrow(
      /'&&' is not a binary operator/,
    );
    expect(new BinaryOp(BinaryOperator.MOD, a, b).op).toBe('%');
    expect(new BinaryOp(BinaryOperator.POW, a, b).op).toBe('^');
    expect(() => new BinaryOp(undefined as unknown as BinaryOperator, a, b)).toThrow(
      /'undefined' is not a binary operator/,
    );
    expect(() => new UnaryOp('!' as UnaryOperator, a)).toThrow(ExpressionError);
    expect(() => new UnaryOp('!' as UnaryOperator, a)).toThrow(/'!' is not a unary operator/);
    expect(() => new SortKey(a, 'UP' as SortDirection)).toThrow(ExpressionError);
    expect(() => new SortKey(a, 'UP' as SortDirection)).toThrow(/'UP' is not a sort direction/);
    expect(() => new SortKey(a, undefined as unknown as SortDirection)).toThrow(
      /'undefined' is not a sort direction/,
    );
  });
  it('refuses to render an operator that was swapped in after construction', () => {
    const op = new BinaryOp(BinaryOperator.OR, a, b);
    (op as { op: unknown }).op = 'and';
    expect(() => op.render()).toThrow(/'and' is not a binary operator/);
  });
});

describe('Call, FieldList, SortKey, Keyword, Raw', () => {
  it('renders a call with comma-space separated arguments', () => {
    const call = new Call(FunctionCatalog.spec('sumOver'), [
      new Call(FunctionCatalog.spec('sum'), [new Field('Sales')]),
      new FieldList([new Field('City'), new Field('State')]),
    ]);
    expect(call.render()).toBe('sumOver(sum({Sales}), [{City}, {State}])');
  });
  it('renders a sort key, a keyword and an empty field list', () => {
    expect(new SortKey(new Field('Order Date'), SortDirection.ASC).render()).toBe(
      '{Order Date} ASC',
    );
    expect(new Keyword(Level.PRE_AGG).render()).toBe('PRE_AGG');
    expect(new FieldList([]).render()).toBe('[]');
  });
  it('checks arity at construction: too few or too many arguments is an ExpressionError naming the function, in the one spelling CFQ-EXPR-010 reuses', () => {
    expect(() => new Call(FunctionCatalog.spec('isNull'), [])).toThrow(
      /^Function 'isNull' expects exactly 1 argument\(s\) but got 0$/,
    );
    expect(() => new Call(FunctionCatalog.spec('dateDiff'), [new Field('a')])).toThrow(
      /^Function 'dateDiff' expects 2-3 argument\(s\) but got 1$/,
    );
    expect(() => new Call(FunctionCatalog.spec('now'), [new Field('a')])).toThrow(
      /^Function 'now' expects exactly 0 argument\(s\) but got 1$/,
    );
    expect(() => new Call(FunctionCatalog.spec('concat'), [])).toThrow(
      /^Function 'concat' expects at least 2 argument\(s\) but got 0$/,
    );
    expect(() => new Call(FunctionCatalog.spec('coalesce'), [new Field('a')])).toThrow(
      /^Function 'coalesce' expects at least 2 argument\(s\) but got 1$/,
    );
    const [a, b, c] = [new Field('a'), new Field('b'), new Field('c')];
    expect(() => new Call(FunctionCatalog.spec('concat'), [a, b])).not.toThrow();
    expect(() => new Call(FunctionCatalog.spec('concat'), [a, b, c, a, b])).not.toThrow();
    expect(
      () => new Call(FunctionCatalog.spec('distinctCountOver'), [a, new FieldList([b])]),
    ).toThrow(/^Function 'distinctCountOver' expects exactly 3 argument\(s\) but got 2$/);
    expect(
      () => new Call(FunctionCatalog.spec('ifelse'), [new Field('a'), new Field('b')]),
    ).toThrow(/^Function 'ifelse' expects an odd number of arguments, at least 3, but got 2$/);
    expect(
      () =>
        new Call(FunctionCatalog.spec('switch'), [new Field('a'), new Field('b'), new Field('c')]),
    ).toThrow(/^Function 'switch' expects an even number of arguments, at least 4, but got 3$/);
  });
  it('counts ifelse arguments as repeated (condition, value) pairs and one trailing value: 3, 5, 7 are built, 2 and 4 are refused', () => {
    const fields = (n: number) => Array.from({ length: n }, (_, i) => new Field(`f${i}`));
    const branches = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        condition: new Field(`c${i}`),
        value: new Field(`v${i}`),
      }));
    for (const [pairs, argCount] of [
      [1, 3],
      [2, 5],
      [3, 7],
    ]) {
      const call = Fn.ifelse(branches(pairs), new Field('other'));
      expect(call.args).toHaveLength(argCount);
      expect(() => new Call(FunctionCatalog.spec('ifelse'), fields(argCount))).not.toThrow();
    }
    for (const argCount of [2, 4]) {
      expect(() => new Call(FunctionCatalog.spec('ifelse'), fields(argCount))).toThrow(
        new RegExp(
          `^Function 'ifelse' expects an odd number of arguments, at least 3, but got ${argCount}$`,
        ),
      );
    }
  });
  it('counts switch arguments as the tested value, repeated (match, value) pairs and one trailing value: 4, 6, 8 are built, 3, 5, 7 are refused', () => {
    const fields = (n: number) => Array.from({ length: n }, (_, i) => new Field(`f${i}`));
    const cases = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        match: new Field(`m${i}`),
        value: new Field(`v${i}`),
      }));
    for (const [pairs, argCount] of [
      [1, 4],
      [2, 6],
      [3, 8],
    ]) {
      const call = Fn.switchCase(new Field('x'), cases(pairs), new Field('other'));
      expect(call.args).toHaveLength(argCount);
      expect(() => new Call(FunctionCatalog.spec('switch'), fields(argCount))).not.toThrow();
    }
    for (const argCount of [3, 5, 7]) {
      expect(() => new Call(FunctionCatalog.spec('switch'), fields(argCount))).toThrow(
        new RegExp(
          `^Function 'switch' expects an even number of arguments, at least 4, but got ${argCount}$`,
        ),
      );
    }
  });
  it('looks functions up case-insensitively through the FunctionCatalog statics and refuses an unknown one', () => {
    expect(FunctionCatalog.spec('SUMOVER').name).toBe('sumOver');
    expect(() => FunctionCatalog.spec('frobnicate')).toThrow(UnknownFunctionError);
    expect(() => FunctionCatalog.spec('frobnicate')).toThrow(
      /Function 'frobnicate' is not supported/,
    );
    expect(() => FunctionCatalog.spec('frobnicate', '$.args[1]')).toThrow(
      expect.objectContaining({ path: '$.args[1]' }),
    );
    expect(Object.keys(FunctionCatalog.FUNCTIONS)).toHaveLength(128);
    // The seven required members, then the three optional ones only where the catalog has them; the JSON key
    // `type` is read as `argType`; `shape` and `aliasOf` never reach the struct.
    expect(Object.keys(FunctionCatalog.FUNCTIONS['sumOver']).sort()).toEqual([
      'aggregationClass',
      'args',
      'category',
      'dialects',
      'doc',
      'levelDefault',
      'levels',
      'name',
      'returns',
      'verified',
    ]);
    expect(FunctionCatalog.FUNCTIONS['sumOver'].aggregationClass).toBe(AggregationClass.LAC_W);
    expect(FunctionCatalog.FUNCTIONS['sumOver'].levels).toEqual([
      Level.PRE_FILTER,
      Level.PRE_AGG,
      Level.POST_AGG_FILTER,
    ]);
    expect(FunctionCatalog.FUNCTIONS['sumOver'].levelDefault).toBe(Level.POST_AGG_FILTER);
    expect(Object.keys(FunctionCatalog.FUNCTIONS['concat']).sort()).toEqual([
      'aggregationClass',
      'args',
      'category',
      'dialects',
      'doc',
      'name',
      'returns',
      'verified',
    ]);
    // A function with levels and no default carries no levelDefault member.
    expect(Object.keys(FunctionCatalog.FUNCTIONS['distinctCountOver'])).not.toContain(
      'levelDefault',
    );
    expect(Object.keys(FunctionCatalog.FUNCTIONS['ifelse'])).not.toContain('shape');
    expect(Object.keys(FunctionCatalog.FUNCTIONS['percentile'])).not.toContain('aliasOf');
    expect(FunctionCatalog.FUNCTIONS['sumOver'].args[2]).toEqual({
      name: 'level',
      kind: 'literal',
      argType: 'LEVEL',
      optional: true,
    });
    expect(FunctionCatalog.FUNCTIONS['sumOver'].dialects).toEqual(['direct', 'spice']);
  });
  it('answers no Object.prototype member as a catalog entry and keeps 128 distinct lower-case names', () => {
    for (const name of ['constructor', '__proto__', 'valueOf', 'hasOwnProperty']) {
      expect(FunctionCatalog.has(name)).toBe(false);
      expect(() => FunctionCatalog.spec(name)).toThrow(UnknownFunctionError);
      expect(() => FunctionCatalog._entry(name)).toThrow(UnknownFunctionError);
      expect(Object.hasOwn(FunctionCatalog.FUNCTIONS, name)).toBe(false);
    }
    // A catalog name that is also an Object.prototype member.
    expect(FunctionCatalog.has('toString')).toBe(true);
    expect(FunctionCatalog.spec('TOSTRING').name).toBe('toString');
    expect(Object.hasOwn(FunctionCatalog.FUNCTIONS, 'toString')).toBe(true);
    expect(new Set(Object.keys(FunctionCatalog.FUNCTIONS).map((k) => k.toLowerCase())).size).toBe(
      128,
    );
  });
  it('answers has() for an exact catalog name only, never for an Object.prototype member', () => {
    expect(FunctionCatalog.has('sum')).toBe(true);
    expect(FunctionCatalog.has('sumOver')).toBe(true);
    expect(FunctionCatalog.has('valueOf')).toBe(false);
    expect(FunctionCatalog.has('constructor')).toBe(false);
    expect(FunctionCatalog.has('__proto__')).toBe(false);
    expect(FunctionCatalog.has('hasOwnProperty')).toBe(false);
    expect(FunctionCatalog.has('isPrototypeOf')).toBe(false);
    expect(FunctionCatalog.has('toLocaleString')).toBe(false);
    // Exact, where spec() ignores case; and nothing else is a name.
    expect(FunctionCatalog.has('SUM')).toBe(false);
    expect(FunctionCatalog.has('')).toBe(false);
    expect(FunctionCatalog.has('frobnicate')).toBe(false);
    expect(FunctionCatalog.spec('SUM').name).toBe('sum');
    // has() agrees with the enumeration: every listed name is a name.
    for (const name of Object.keys(FunctionCatalog.FUNCTIONS)) {
      expect([name, FunctionCatalog.has(name)]).toEqual([name, true]);
    }
    for (const name of ['valueOf', 'constructor', '__proto__']) {
      expect(() => FunctionCatalog.spec(name)).toThrow(UnknownFunctionError);
      expect(() => FunctionCatalog.spec(name)).toThrow(
        new RegExp(`Function '${name}' is not supported`),
      );
    }
  });
  it('returns unfrozen entries, lists and argument objects, in an ordinary unfrozen object', () => {
    const sumOver = FunctionCatalog.spec('sumOver');
    expect(Object.isFrozen(sumOver)).toBe(false);
    expect(
      [sumOver.args, sumOver.args[0], sumOver.dialects, sumOver.levels].some((x) =>
        Object.isFrozen(x),
      ),
    ).toBe(false);
    const all = FunctionCatalog.FUNCTIONS;
    expect(Object.getPrototypeOf(all)).toBe(Object.prototype);
    expect(Object.isFrozen(all)).toBe(false);
    expect(Object.isFrozen(all['sumOver'])).toBe(false);
  });
  it('returns a new copy from spec() on every call, equal to the last and to the FUNCTIONS entry', () => {
    expect(FunctionCatalog.spec('sum')).not.toBe(FunctionCatalog.spec('sum'));
    expect(FunctionCatalog.spec('sum')).not.toBe(FunctionCatalog.FUNCTIONS['sum']);
    expect(FunctionCatalog.spec('sum')).toEqual(FunctionCatalog.spec('SUM'));
    expect(FunctionCatalog.spec('sum')).toEqual(FunctionCatalog.FUNCTIONS['sum']);
  });
  it('hands internal readers the same frozen entry on every read, while spec stays a copy', () => {
    const x = new Field('x');
    const y = new Field('y');
    const call = Fn.sum(x);
    expect(call._entry).toBe(call._entry);
    expect(Fn.sum(x)._entry).toBe(Fn.sum(y)._entry);
    expect(Fn.sum(x)._entry).toBe(FunctionCatalog._entry('sum'));
    expect(Object.isFrozen(call._entry)).toBe(true);
    expect(Object.isFrozen(call._entry.args)).toBe(true);
    // A call built from a caller's edited copy still holds the catalog's own entry.
    const edited = { ...FunctionCatalog.spec('sum') };
    expect(new Call(edited, [x])._entry).toBe(call._entry);
    // The copying getter stays for consumers outside the kernel boundary.
    expect(call.spec).toEqual(call._entry);
    expect(call.spec).not.toBe(call._entry);
    expect(call.spec).not.toBe(call.spec);
    expect(Object.isFrozen(call.spec)).toBe(false);
  });
  it('keeps the catalog entry out of the enumerable shape of a Call', () => {
    const call = Fn.sum(new Field('x'));
    expect(Object.keys(call)).toEqual(['nodeKind', 'args']);
    expect(Object.keys({ ...call })).toEqual(['nodeKind', 'args']);
    expect(JSON.stringify(call)).not.toContain('"entry"');
    expect(JSON.stringify(call)).not.toContain('"_entry"');
    expect(JSON.stringify(call)).not.toContain('"spec"');
    // Still read through the accessors, and still held: only its enumerability is gone.
    expect(call.render()).toBe('sum({x})');
    expect(call.spec.name).toBe('sum');
    expect(call._entry.name).toBe('sum');
  });
  it('keeps the catalog unchanged when a consumer edits what it was handed', () => {
    const untouched = FunctionCatalog.spec('sum');
    const copy = FunctionCatalog.spec('sum') as Editable<FunctionSpec>;
    copy.name = 'changed';
    copy.doc = 'changed';
    copy.dialects.push('changed');
    copy.args.length = 0;
    expect(FunctionCatalog.spec('sum')).toEqual(untouched);
    // The FUNCTIONS view is editable too; the edit is undone at the end so later rows read the whole view.
    const view = FunctionCatalog.FUNCTIONS as { [name: string]: Editable<FunctionSpec> };
    // The view is one shared object: its key order is recorded here and put back whole, so later rows read the same order.
    const order = Object.keys(view);
    const held = order.map((name) => view[name]);
    const sum = view['sum'];
    const kept = {
      name: sum.name,
      doc: sum.doc,
      args: [...sum.args],
      dialects: [...sum.dialects],
    };
    try {
      sum.name = 'changed';
      sum.doc = 'changed';
      sum.dialects.push('changed');
      sum.args.length = 0;
      delete view['abs'];
      expect(FunctionCatalog.spec('sum')).toEqual(untouched);
      expect(FunctionCatalog.spec('abs').name).toBe('abs');
      expect(Fn.sum(new Field('x')).render()).toBe('sum({x})');
      expect(Fn.sum(new Field('x')).spec).toEqual(untouched);
    } finally {
      sum.name = kept.name;
      sum.doc = kept.doc;
      sum.dialects.length = 0;
      sum.dialects.push(...kept.dialects);
      sum.args.push(...kept.args);
      for (const name of order) delete view[name];
      order.forEach((name, i) => {
        view[name] = held[i];
      });
    }
    expect(order).toHaveLength(128);
    expect(Object.keys(FunctionCatalog.FUNCTIONS)).toEqual(order);
    expect(FunctionCatalog.FUNCTIONS['sum']).toEqual(untouched);
  });
  it('types every catalog argument with a member of ArgKind, and the first argument of firstValue and lastValue is measure_or_dimension', () => {
    const kinds: string[] = Object.values(ArgKind);
    expect(kinds).toContain('measure_or_dimension');
    for (const spec of Object.values(FunctionCatalog.FUNCTIONS)) {
      for (const arg of spec.args) {
        expect([spec.name, arg.name, kinds.includes(arg.kind)]).toEqual([
          spec.name,
          arg.name,
          true,
        ]);
      }
    }
    for (const name of ['firstValue', 'lastValue']) {
      expect(FunctionCatalog.FUNCTIONS[name].args[0].kind).toBe(ArgKind.MEASURE_OR_DIMENSION);
    }
  });
  it("keeps its own frozen copy of every list, so a later change to the caller's array changes nothing", () => {
    const parts = [new Field('a')];
    const call = new Call(FunctionCatalog.spec('abs'), parts);
    parts.push(new Field('b'));
    expect(call.render()).toBe('abs({a})');
    expect(() => call.args.push(new Field('c'))).toThrow(TypeError);
    const items = [Lit.strValue('x')];
    const list = new LitList(items);
    items.length = 0;
    expect(list.render()).toBe("['x']");
    expect(Object.isFrozen(new FieldList([new Field('a')]).children())).toBe(true);
  });
  it('builds a call only to a catalog function, whatever spec it is handed', () => {
    const sum = FunctionCatalog.spec('sum');
    expect(() => new Call({ ...sum, name: 'frobnicate' }, [new Field('a')])).toThrow(
      /^Function 'frobnicate' is not supported$/,
    );
    expect(new Call({ ...sum }, [new Field('a')]).spec).toEqual(sum);
  });
  it('hands out a new, unfrozen copy of the catalog entry on every read of the spec of a built call', () => {
    const call = Fn.sum(new Field('x'));
    expect(call.spec.name).toBe('sum');
    expect(call.spec).not.toBe(call.spec);
    expect(call.spec).toEqual(FunctionCatalog.spec('sum'));
    expect([call.spec, call.spec.args, call.spec.dialects].some((x) => Object.isFrozen(x))).toBe(
      false,
    );
    const copy = call.spec as Editable<FunctionSpec>;
    copy.name = 'changed';
    copy.args.length = 0;
    expect(call.spec.name).toBe('sum');
    expect(call.spec.args).toHaveLength(2);
    expect(call.render()).toBe('sum({x})');
    expect(FunctionCatalog.spec('sum').args).toHaveLength(2);
  });
  it('throws a TypeScript-only error with the class name in `name` and the detail alone in `message`', () => {
    let thrown: unknown;
    try {
      FunctionCatalog.spec('frobnicate');
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(UnknownFunctionError);
    expect((thrown as Error).name).toBe('UnknownFunctionError');
    expect((thrown as Error).message).toBe("Function 'frobnicate' is not supported");
    // Node's toString adds the one prefix; the message carries none.
    expect(String(thrown)).toBe("UnknownFunctionError: Function 'frobnicate' is not supported");
  });
  it('says plainly that type inference is not installed until the type checker installs its hook', () => {
    // The nodes module alone, loaded in a fresh module registry: the barrel above has loaded the type checker, which installs it.
    jest.isolateModules(() => {
      const alone =
        jest.requireActual<typeof import('../../src/expr/nodes')>('../../src/expr/nodes');
      // A message, not an error object: this registry holds its own copy of the error class.
      expect(() => new alone.Field('a').inferType([], [])).toThrow(
        'type inference is not installed',
      );
    });
  });
  it('types a node through the hook once the barrel has loaded the type checker', () => {
    expect(new Field('a').inferType([{ name: 'a', qsType: QsType.INTEGER }], [])).toBe(
      QsType.INTEGER,
    );
  });
  it('renders Raw byte for byte', () => {
    expect(new Raw('  anything (goes) here ').render()).toBe('  anything (goes) here ');
  });
});

describe('a Raw whose text ends inside a line comment', () => {
  // In QuickSight's expression grammar a line comment runs from // to the end of its line. A Raw that is the whole expression
  // is written as it is; inside a parent, a Raw whose text ends inside a line comment is written with one line feed after it,
  // so what the parent writes after it starts on the next line, outside the comment.
  const note = (): Raw => new Raw('{a} // note');

  it.each(['{a} // note', '{a} /* x */ // y', "{a} = '//' // note", '{a} //'])(
    'renders %j byte for byte when it is the whole expression',
    (text) => {
      expect(new Raw(text).render()).toBe(text);
    },
  );

  it('renders a whole expression of 4,096 characters that ends inside a line comment in 4,096 characters', () => {
    const text = `{a} //${'x'.repeat(4090)}`;
    expect(new Raw(text).render()).toHaveLength(4096);
    expect(new Raw(text).render()).toBe(text);
    // as an operand the same Raw still takes the line feed, so the closing parenthesis is code
    expect(new UnaryOp(UnaryOperator.NEG, new Raw(text)).render()).toBe(`-(${text}\n)`);
  });

  it.each(['{a}', '{a} /* c */', '{a} /* // */', "'//'", '{a//b}', '{a} // note\n', '// a\n{a}'])(
    'renders %j unchanged, alone and as an operand: the text does not end inside a line comment',
    (text) => {
      expect(new Raw(text).render()).toBe(text);
      expect(new BinaryOp(BinaryOperator.ADD, new Raw(text), Lit.numValue(1)).render()).toBe(
        `((${text}) + 1)`,
      );
    },
  );

  it.each<[string, (x: Expr) => Expr, string]>([
    [
      'the left operand of +',
      (x) => new BinaryOp(BinaryOperator.ADD, x, Lit.numValue(1)),
      '(({a} // note\n) + 1)',
    ],
    [
      'the right operand of +',
      (x) => new BinaryOp(BinaryOperator.ADD, Lit.numValue(1), x),
      '(1 + ({a} // note\n))',
    ],
    [
      'the left operand of >',
      (x) => new BinaryOp(BinaryOperator.GT, x, Lit.numValue(1)),
      '({a} // note\n) > 1',
    ],
    [
      'the right operand of >',
      (x) => new BinaryOp(BinaryOperator.GT, Lit.numValue(1), x),
      '1 > ({a} // note\n)',
    ],
    ['the operand of NOT', (x) => new UnaryOp(UnaryOperator.NOT, x), '(NOT ({a} // note\n))'],
    ['the operand of a minus sign', (x) => new UnaryOp(UnaryOperator.NEG, x), '-({a} // note\n)'],
    [
      'the first argument of a call',
      (x) => Fn.coalesce(x, new Field('b')),
      'coalesce({a} // note\n, {b})',
    ],
    [
      'the last argument of a call',
      (x) => Fn.coalesce(new Field('b'), x),
      'coalesce({b}, {a} // note\n)',
    ],
    [
      'an argument of a call the catalog lacks',
      (x) => new UnknownCall('frobnicate', [x, new Field('b')]),
      'frobnicate({a} // note\n, {b})',
    ],
    ['the first item of a list', (x) => new FieldList([x, new Field('b')]), '[{a} // note\n, {b}]'],
    ['the last item of a list', (x) => new FieldList([new Field('b'), x]), '[{b}, {a} // note\n]'],
    [
      'the expression of a sort key',
      (x) => new FieldList([new SortKey(x, SortDirection.DESC)]),
      '[{a} // note\n DESC]',
    ],
  ])(
    'as %s, renders the line feed and parses back to the same tree',
    (_where, parent, rendered) => {
      const text = parent(note()).render();
      expect(text).toBe(rendered);
      // The parent's closing parenthesis, operator, next argument or sort direction is code again: the text reads as
      // the parent built over the tree the Raw's text parses to.
      expect(Expressions.parse(text).render()).toBe(parent(Expressions.parse('{a}')).render());
    },
  );

  // A line comment ends before the next line feed or carriage return, so after a lone carriage return the Raw's text no longer
  // ends inside the comment and gets no line feed; the line and paragraph separators are comment text, so a Raw that ends in one
  // still gets it. These readings are not confirmed against the service: they are this library's choice.
  const lineSeparator = String.fromCodePoint(0x2028);
  const paragraphSeparator = String.fromCodePoint(0x2029);
  it.each<[string, string, string]>([
    ['a carriage return', '\r', '(({a} // note\r) + 1)'],
    ['the line separator', lineSeparator, `(({a} // note${lineSeparator}\n) + 1)`],
    ['the paragraph separator', paragraphSeparator, `(({a} // note${paragraphSeparator}\n) + 1)`],
  ])(
    'as the left operand of +, a Raw whose line comment is followed by %s renders the line feed only where the comment is still open',
    (_what, after, rendered) => {
      const text = new BinaryOp(
        BinaryOperator.ADD,
        new Raw('{a} // note' + after),
        Lit.numValue(1),
      ).render();
      expect(text).toBe(rendered);
      expect(Expressions.parse(text).render()).toBe('({a} + 1)');
    },
  );
});

describe('explain and latex (the two renderings the formula widget reads)', () => {
  it('are undefined on a leaf and present on a call', () => {
    expect(new Field('Sales').explain()).toBeUndefined();
    expect(Lit.numValue(1).latex()).toBeUndefined();
    const call = new Call(FunctionCatalog.spec('sum'), [new Field('Sales')]);
    expect(call.explain()).toBe(
      'sum: aggregate function, returns INHERIT (https://docs.aws.amazon.com/quicksight/latest/user/sum-function.html)',
    );
    expect(call.latex()).toBe('\\operatorname{sum}\\left(\\text{\\{Sales\\}}\\right)');
  });
  it('writes arithmetic in LaTeX and leaves comparisons and logic undefined', () => {
    const sum = new Call(FunctionCatalog.spec('sum'), [new Field('Sales')]);
    expect(new BinaryOp(BinaryOperator.DIV, sum, Lit.numValue(2)).latex()).toBe(
      '\\frac{\\operatorname{sum}\\left(\\text{\\{Sales\\}}\\right)}{\\text{2}}',
    );
    expect(new BinaryOp(BinaryOperator.MUL, new Field('a'), new Field('b')).latex()).toBe(
      '\\text{\\{a\\}} \\times \\text{\\{b\\}}',
    );
    expect(new BinaryOp(BinaryOperator.SUB, new Field('a'), Lit.numValue(1)).latex()).toBe(
      '\\left(\\text{\\{a\\}} - \\text{1}\\right)',
    );
    expect(
      new BinaryOp(BinaryOperator.EQ, new Field('a'), Lit.numValue(1)).latex(),
    ).toBeUndefined();
    expect(new UnaryOp(UnaryOperator.NOT, new Field('a')).explain()).toBeUndefined();
  });
});

describe('a Raw in an operator position is always grouped', () => {
  // The checkers read a Raw as the tree its text parses to, so the text that ships must group it the same way.
  const sum = (): Raw => new Raw('{a} + {b}');
  it('is wrapped by an arithmetic parent, on either side', () => {
    expect(new BinaryOp(BinaryOperator.MUL, sum(), Lit.numValue(2)).render()).toBe(
      '(({a} + {b}) * 2)',
    );
    expect(new BinaryOp(BinaryOperator.MUL, Lit.numValue(2), sum()).render()).toBe(
      '(2 * ({a} + {b}))',
    );
    expect(new BinaryOp(BinaryOperator.SUB, sum(), sum()).render()).toBe(
      '(({a} + {b}) - ({a} + {b}))',
    );
  });
  it('is wrapped by a comparison, AND and OR parent', () => {
    expect(new BinaryOp(BinaryOperator.GT, sum(), Lit.numValue(2)).render()).toBe(
      '({a} + {b}) > 2',
    );
    expect(new BinaryOp(BinaryOperator.AND, new Raw('{a} OR {b}'), new Raw('{c}')).render()).toBe(
      '({a} OR {b}) AND ({c})',
    );
    expect(new BinaryOp(BinaryOperator.OR, new Raw('{a} AND {b}'), new Raw('{c}')).render()).toBe(
      '(({a} AND {b}) OR ({c}))',
    );
  });
  it('is wrapped by a negation, and a NOT keeps closing its operand', () => {
    expect(new UnaryOp(UnaryOperator.NEG, sum()).render()).toBe('-({a} + {b})');
    expect(new UnaryOp(UnaryOperator.NOT, sum()).render()).toBe('(NOT ({a} + {b}))');
  });
  it.each(['{a}', '1', "'x'", 'f({a})'])(
    'is wrapped when its text is a single primary, %s: the grouping is always written',
    (text) => {
      expect(new BinaryOp(BinaryOperator.ADD, new Raw(text), Lit.numValue(1)).render()).toBe(
        `((${text}) + 1)`,
      );
      expect(new UnaryOp(UnaryOperator.NEG, new Raw(text)).render()).toBe(`-(${text})`);
    },
  );
  it('leaves a Raw that is a call argument or the whole expression byte for byte', () => {
    expect(new Raw('{a} + {b}').render()).toBe('{a} + {b}');
  });
});

describe('the list argument of in and notIn', () => {
  it('admits a literal list, a parameter, a field and a call', () => {
    const brand = new Field('Brand');
    expect(Fn.inList(brand, new LitList([Lit.strValue('a')])).render()).toBe("in({Brand}, ['a'])");
    expect(Fn.inList(brand, new Param('Regions')).render()).toBe('in({Brand}, ${Regions})');
    expect(Fn.inList(brand, new Field('Region')).render()).toBe('in({Brand}, {Region})');
    expect(Fn.notIn(brand, new Field('Region')).render()).toBe('notIn({Brand}, {Region})');
    expect(Fn.inList(brand, Fn.coalesce(new Field('Region'), new Field('Area'))).render()).toBe(
      'in({Brand}, coalesce({Region}, {Area}))',
    );
  });

  it('refuses anything else at construction with the function and argument named', () => {
    const brand = new Field('Brand');
    expect(() => Fn.inList(brand, Lit.numValue(1))).toThrow(ExpressionError);
    expect(() => Fn.inList(brand, Lit.numValue(1))).toThrow(
      "Function 'in' takes list as a list literal, a parameter, a field or a call",
    );
    expect(() => Fn.notIn(brand, Lit.strValue('a'))).toThrow(
      "Function 'notIn' takes list as a list literal, a parameter, a field or a call",
    );
    expect(() => Fn.inList(brand, new Raw('[1, 2]'))).toThrow(ExpressionError);
  });
});

describe('FunctionCatalog.spec folds a name with ASCII case only', () => {
  it('finds a function by any ASCII spelling', () => {
    expect(FunctionCatalog.spec('RANK').name).toBe('rank');
    expect(FunctionCatalog.spec('Rank').name).toBe('rank');
  });

  it('does not fold the Kelvin sign into k', () => {
    // String.prototype.toLowerCase maps U+212A to an ASCII k, so the look-alike name resolved to rank.
    const kelvin = String.fromCodePoint(0x212a);
    expect(() => FunctionCatalog.spec(`ran${kelvin}`)).toThrow(UnknownFunctionError);
    expect(() => FunctionCatalog.spec(`RAN${kelvin}`)).toThrow(UnknownFunctionError);
  });

  it('does not fold a Turkish dotted capital I or a dotless i into i', () => {
    expect(() => FunctionCatalog.spec(`${String.fromCodePoint(0x130)}sNull`)).toThrow(
      UnknownFunctionError,
    );
    expect(() => FunctionCatalog.spec(`${String.fromCodePoint(0x131)}sNull`)).toThrow(
      UnknownFunctionError,
    );
    expect(FunctionCatalog.spec('ISNULL').name).toBe('isNull');
  });
});

describe('the height of a built tree is bounded at construction', () => {
  /** A left-deep chain of sums: a leaf is one level, each sum adds one. */
  const chain = (levels: number): Expr => {
    let e: Expr = new Field('a');
    for (let i = 1; i < levels; i++) e = new BinaryOp(BinaryOperator.ADD, e, new Field('a'));
    return e;
  };

  it('a built tree past the height bound is refused by name, never a stack overflow', () => {
    const tall = chain(1000);
    expect(() => new BinaryOp(BinaryOperator.ADD, tall, new Field('a'))).toThrow(ExpressionError);
    expect(() => new UnaryOp(UnaryOperator.NOT, tall)).toThrow(/taller than 1,000 levels/);
    expect(() => Fn.abs(tall)).toThrow(/taller than 1,000 levels/);
    expect(() => chain(1001)).toThrow(/taller than 1,000 levels/);
  });

  it('a built tree at the bound still renders', () => {
    const tree = chain(1000);
    expect(tree.render()).toContain('({a} + {a})');
    expect(String(tree)).toBe(tree.render());
  });

  it('the parser keeps its positional tall-tree refusal', () => {
    const unit = '{a} + ';
    const message = 'Expression tree is taller than 1,000 levels';
    expect(Expressions.parseWithDiagnostics(unit.repeat(999) + '{a}').errors).toEqual([]);
    expect(Expressions.parseWithDiagnostics(unit.repeat(1000) + '{a}').errors).toEqual([
      { message, position: unit.length * 999 + 4 },
    ]);
    // A call around a chain at the bound is refused at the call, by position, never as an unknown call.
    const wrapped = `abs(${unit.repeat(999)}{a})`;
    const errors = Expressions.parseWithDiagnostics(wrapped).errors;
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toBe(message);
  });
});
