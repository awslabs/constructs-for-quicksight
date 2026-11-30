// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ParseError } from '../../src/errors'; // TypeScript-only: not on the package root
import {
  BinaryOp,
  Call,
  Expressions,
  Field,
  FieldList,
  Keyword,
  Lit,
  Param,
  Raw,
  UnaryOp,
  UnaryOperator,
  UnknownCall,
} from '../../src/expr';
import type { Expr } from '../../src/expr';

// The expression grammar corpus is plain JSON, so other consumers of the parser read the same cases. Each case is a text and
// the tree, or the first diagnostic, the parser must make of it; the file's own "about" member says how both are written.

/** The first diagnostic of a refused text, as the corpus records it. */
interface CorpusError {
  readonly message: string;
  readonly position: number;
}

/** One case: `tree` for an accepted text, `error` for a refused one. */
interface CorpusCase {
  readonly id: string;
  readonly text: string;
  readonly accept: boolean;
  readonly tree?: string;
  readonly error?: CorpusError;
}

interface Corpus {
  readonly corpus: string;
  readonly version: number;
  readonly about: string;
  readonly escapes: string;
  readonly cases: CorpusCase[];
}

const SOURCE = readFileSync(join(__dirname, 'grammar-corpus.json'), 'utf8');
const corpus = JSON.parse(SOURCE) as Corpus;

/** The marker that stands for one code point: <U+ and four to six upper-case hex digits, then >. */
const MARKER = /<U\+([0-9A-F]{4,6})>/g;

/** A corpus string with every marker read as the code point it names. */
function decode(text: string): string {
  return text.replace(MARKER, (_marker, hex: string) => String.fromCodePoint(parseInt(hex, 16)));
}

/** A string for a mismatch report: every code point outside printable ASCII written as its marker. */
function encode(text: string): string {
  return [...text]
    .map((ch) => {
      const code = ch.codePointAt(0)!;
      if (code >= 0x20 && code <= 0x7e) return ch;
      return `<U+${code.toString(16).toUpperCase().padStart(4, '0')}>`;
    })
    .join('');
}

/** The S-expression of a tree. A node kind with no spelling here is refused, so a new kind is spelled on purpose. */
function sexp(e: Expr): string {
  if (e instanceof Field || e instanceof Param || e instanceof Lit) return e.render();
  if (e instanceof Keyword) return e.word;
  if (e instanceof BinaryOp) return `(${e.op} ${sexp(e.left)} ${sexp(e.right)})`;
  if (e instanceof UnaryOp) {
    return `(${e.op === UnaryOperator.NOT ? 'NOT' : 'NEG'} ${sexp(e.x)})`;
  }
  if (e instanceof Call) return `(call ${[e.spec.name, ...e.args.map(sexp)].join(' ')})`;
  throw new Error(`the corpus has no spelling for the node kind ${e.nodeKind}`);
}

/** What a call throws, or undefined when it returns. */
const thrownBy = (run: () => unknown): unknown => {
  try {
    run();
  } catch (e) {
    return e;
  }
  return undefined;
};

const shown = (d: CorpusError): string =>
  encode(JSON.stringify({ message: d.message, position: d.position }));

/** How the parse of a case differs from what the case records, or undefined when the two agree. */
function mismatch(c: CorpusCase): string | undefined {
  const text = decode(c.text);
  const result = Expressions.parseWithDiagnostics(text);
  if (c.tree !== undefined) {
    const want = decode(c.tree);
    if (result.expr === undefined || result.errors.length > 0) {
      return `${c.id}: wanted ${encode(want)}, got ${encode(JSON.stringify(result.errors))}`;
    }
    let got: string;
    try {
      got = sexp(result.expr);
    } catch (e) {
      return `${c.id}: wanted ${encode(want)}, but ${(e as Error).message}`;
    }
    return got === want ? undefined : `${c.id}: wanted ${encode(want)}, got ${encode(got)}`;
  }
  if (c.error === undefined) return `${c.id}: records neither a tree nor an error`;
  const want: CorpusError = { message: decode(c.error.message), position: c.error.position };
  if (result.expr !== undefined) {
    return `${c.id}: wanted ${shown(want)}, got a tree that renders ${encode(result.expr.render())}`;
  }
  const first = result.errors[0];
  if (
    first === undefined ||
    Object.keys(first).length !== 2 ||
    first.message !== want.message ||
    first.position !== want.position
  ) {
    return `${c.id}: wanted ${shown(want)}, got ${first === undefined ? 'no diagnostic' : shown(first)}`;
  }
  const thrown = thrownBy(() => Expressions.parse(text));
  if (!ParseError.isParseError(thrown)) return `${c.id}: parse did not throw a ParseError`;
  const { message, position } = thrown as ParseError;
  if (message !== want.message || position !== want.position) {
    return `${c.id}: wanted parse to throw ${shown(want)}, it threw ${shown({ message, position })}`;
  }
  return undefined;
}

describe('the expression grammar corpus', () => {
  it('parses every case as the corpus records it', () => {
    const mismatches = corpus.cases.map(mismatch).filter((m): m is string => m !== undefined);
    expect(mismatches).toEqual([]);
  });
});

describe('the corpus file', () => {
  it('names the corpus, its version and its escape, and holds at least 80 cases', () => {
    expect([corpus.corpus, corpus.version]).toEqual(['expression-grammar', 1]);
    expect(corpus.escapes).toBe('<U+XXXX> in text, tree and message stands for that code point');
    expect(typeof corpus.about).toBe('string');
    expect(corpus.cases.length).toBeGreaterThanOrEqual(80);
  });

  it('gives every case a unique id: a prefix, a hyphen and three digits', () => {
    const ids = corpus.cases.map((c) => c.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    expect(ids.filter((id) => !/^[a-z]+-\d{3}$/.test(id))).toEqual([]);
  });

  it('gives every case exactly one of a tree (accepted) or an error (refused)', () => {
    const misshapen = corpus.cases.filter((c) => {
      const keys = Object.keys(c).sort().join(' ');
      if (typeof c.text !== 'string') return true;
      if (c.accept === true) return keys !== 'accept id text tree' || typeof c.tree !== 'string';
      if (c.accept !== false || keys !== 'accept error id text' || c.error === undefined) {
        return true;
      }
      return (
        Object.keys(c.error).sort().join(' ') !== 'message position' ||
        typeof c.error.message !== 'string' ||
        !Number.isInteger(c.error.position)
      );
    });
    expect(misshapen.map((c) => c.id)).toEqual([]);
  });

  it('writes no character outside printable ASCII, and every marker in a case well formed', () => {
    expect(SOURCE).toMatch(/^[ -~\n]*$/);
    const strings = corpus.cases.flatMap((c) => [c.text, c.tree ?? '', c.error?.message ?? '']);
    const malformed = strings.filter(
      (s) => (s.match(/<U\+/g) ?? []).length !== (s.match(MARKER) ?? []).length,
    );
    expect(malformed).toEqual([]);
  });

  it('decodes a marker to its code point, in and outside the Basic Multilingual Plane', () => {
    const nbsp = String.fromCodePoint(0xa0);
    const smile = String.fromCodePoint(0x1f600);
    expect(decode('a<U+00A0>b<U+1F600>')).toBe(`a${nbsp}b${smile}`);
    expect(encode(`a${nbsp}b${smile}`)).toBe('a<U+00A0>b<U+1F600>');
  });
});

describe('the corpus check can fail', () => {
  const accepted: CorpusCase = {
    id: 'planted-tree',
    text: '{a} + {b}',
    accept: true,
    tree: '(+ {a} {b})',
  };
  const refused: CorpusCase = {
    id: 'planted-position',
    text: '{a} = {b} = {c}',
    accept: false,
    error: { message: "Unexpected '=' at position 10", position: 10 },
  };

  it('reports a planted wrong tree', () => {
    expect(mismatch(accepted)).toBeUndefined();
    expect(mismatch({ ...accepted, tree: '(- {a} {b})' })).toBe(
      'planted-tree: wanted (- {a} {b}), got (+ {a} {b})',
    );
  });

  it('reports a planted wrong position', () => {
    expect(mismatch(refused)).toBeUndefined();
    expect(
      mismatch({ ...refused, error: { message: "Unexpected '=' at position 10", position: 11 } }),
    ).toBe(
      'planted-position: wanted {"message":"Unexpected \'=\' at position 10","position":11}, ' +
        'got {"message":"Unexpected \'=\' at position 10","position":10}',
    );
  });

  it('reports a planted wrong message, a refused text recorded as accepted and the reverse', () => {
    const wrongMessage = { message: "Unexpected '=' at position 11", position: 10 };
    expect(mismatch({ ...refused, error: wrongMessage })).toMatch(/^planted-position: wanted /);
    expect(mismatch({ ...refused, accept: true, error: undefined, tree: '(= {a} {b})' })).toMatch(
      /^planted-position: wanted \(= \{a\} \{b\}\), got \[/,
    );
    expect(mismatch({ ...accepted, accept: false, tree: undefined, error: wrongMessage })).toMatch(
      /^planted-tree: wanted .*, got a tree that renders \(\{a\} \+ \{b\}\)$/,
    );
  });

  it('refuses a node kind the corpus has no spelling for', () => {
    expect(mismatch({ id: 'planted-kind', text: '[{a}]', accept: true, tree: '[{a}]' })).toBe(
      'planted-kind: wanted [{a}], but the corpus has no spelling for the node kind fieldlist',
    );
    expect(() => sexp(new FieldList([]))).toThrow('no spelling for the node kind fieldlist');
    expect(() => sexp(new UnknownCall('frob', []))).toThrow('the node kind unknowncall');
    expect(() => sexp(new Raw('{a}'))).toThrow('the node kind raw');
  });
});
