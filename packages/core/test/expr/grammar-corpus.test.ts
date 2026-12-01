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
import { thrownBy } from './thrown-by';

// The expression grammar corpus is plain JSON, so other consumers of the parser read the same cases. Each case is a text and
// the tree, or the first diagnostic, the parser must make of it; the file's own "about" member says how both are written.

/** The first diagnostic of a refused text, as the corpus records it. */
interface CorpusError {
  readonly message: string;
  readonly position: number;
}

/**
 * One case: `tree` for an accepted text, `error` for a refused one. A refused text draws one diagnostic unless `diagnostics`
 * records how many it draws, a whole number of at least 2.
 */
interface CorpusCase {
  readonly id: string;
  readonly text: string;
  readonly accept: boolean;
  readonly tree?: string;
  readonly error?: CorpusError;
  readonly diagnostics?: number;
}

interface Corpus {
  readonly corpus: string;
  readonly version: number;
  /** What the file holds and how a case is written, one sentence to a member. */
  readonly about: string[];
  readonly escapes: string;
  /** The ids of removed cases, which no case may take again; left out when no case was removed. */
  readonly retired?: string[];
  readonly cases: CorpusCase[];
}

const SOURCE = readFileSync(join(__dirname, 'grammar-corpus.json'), 'utf8');
const corpus = JSON.parse(SOURCE) as Corpus;

/** The marker that stands for one code point: <U+ and four to six upper-case hex digits, then >. */
const MARKER = /<U\+([0-9A-F]{4,6})>/g;
/** The last code point Unicode has: a marker past it names nothing. */
const LAST_CODE_POINT = 0x10ffff;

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

/** The markers of `text` past the last code point. */
function markersPastTheLastCodePoint(text: string): string[] {
  return [...text.matchAll(MARKER)]
    .filter((m) => parseInt(m[1], 16) > LAST_CODE_POINT)
    .map((m) => m[0]);
}

/**
 * The JSON escapes of raw text other than those of a backslash and a double quote: an odd run of backslashes before any other
 * character, so the last backslash starts an escape. An escaped backslash before a letter is a backslash and the letter. The
 * corpus needs those two escapes alone, so what the file shows is what JSON reads, in every member: this also bans what the
 * printable-ASCII check of the case strings cannot see, an escape that spells a printable character (the < of a marker, a
 * slash) and an escape outside the cases.
 */
function jsonEscapes(raw: string): string[] {
  return [...raw.matchAll(/(?<![\\])(?:[\\]{2})*[\\][^\\"]/g)].map((m) => m[0]);
}

/**
 * The strings of a case as JSON reads them, before any marker is read, that hold a character outside printable ASCII. A marker
 * writes every such character, so a JSON escape that slips a control character into a text, a tree or a message is caught
 * here, however the escape is spelled.
 */
function unprintable(c: CorpusCase): string[] {
  return [c.text, c.tree, c.error?.message].filter(
    (s): s is string => typeof s === 'string' && !/^[ -~]*$/.test(s),
  );
}

/**
 * The strings of a case as JSON reads them that decode and then encode to another string: a marker for a printable ASCII
 * character, a marker padded with zeros past four digits, two markers for the halves of a surrogate pair (encode writes one
 * marker for the code point), or a raw character outside printable ASCII. Each decodes to the same text as the spelling encode
 * gives it, so the parse check cannot tell the two apart, and a search for the marker encode writes would pass it by.
 */
function misspelled(c: CorpusCase): string[] {
  return [c.text, c.tree, c.error?.message].filter(
    (s): s is string => typeof s === 'string' && encode(decode(s)) !== s,
  );
}

/**
 * The S-expression of a tree. A node kind or a unary operator with no spelling here is refused, so a new one is spelled on
 * purpose and never passes as another.
 */
function sexp(e: Expr): string {
  if (e instanceof Field || e instanceof Param || e instanceof Lit) return e.render();
  if (e instanceof Keyword) return e.word;
  if (e instanceof BinaryOp) return `(${e.op} ${sexp(e.left)} ${sexp(e.right)})`;
  if (e instanceof UnaryOp) {
    if (e.op === UnaryOperator.NEG) return `(NEG ${sexp(e.x)})`;
    if (e.op === UnaryOperator.NOT) return `(NOT ${sexp(e.x)})`;
    throw new Error(`the corpus has no spelling for the unary operator ${String(e.op)}`);
  }
  if (e instanceof Call) return `(call ${[e.spec.name, ...e.args.map(sexp)].join(' ')})`;
  throw new Error(`the corpus has no spelling for the node kind ${e.nodeKind}`);
}

/** The message of what a call threw, for a mismatch report. */
const said = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const shown = (d: CorpusError): string =>
  encode(JSON.stringify({ message: d.message, position: d.position }));

/**
 * How the parse of a case differs from what the case records, or undefined when the two agree. Both entry points are read:
 * parseWithDiagnostics, and parse, which the README shows users and which must build the same tree or throw the first
 * diagnostic as a ParseError.
 */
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
      return `${c.id}: wanted ${encode(want)}, but ${said(e)}`;
    }
    if (got !== want) return `${c.id}: wanted ${encode(want)}, got ${encode(got)}`;
    // Two tries, so a tree that parse builds and the corpus cannot spell never reads as a parse that threw.
    let parsed: Expr;
    try {
      parsed = Expressions.parse(text);
    } catch (e) {
      return `${c.id}: wanted parse to build ${encode(want)}, it threw ${encode(said(e))}`;
    }
    let built: string;
    try {
      built = sexp(parsed);
    } catch (e) {
      return `${c.id}: wanted parse to build ${encode(want)}, but ${said(e)}`;
    }
    return built === want
      ? undefined
      : `${c.id}: wanted parse to build ${encode(want)}, it built ${encode(built)}`;
  }
  if (c.error === undefined) return `${c.id}: records neither a tree nor an error`;
  const want: CorpusError = { message: decode(c.error.message), position: c.error.position };
  if (result.expr !== undefined) {
    return `${c.id}: wanted ${shown(want)}, got a tree that renders ${encode(result.expr.render())}`;
  }
  const first = result.errors[0];
  if (first === undefined) return `${c.id}: wanted ${shown(want)}, got no diagnostic`;
  // The whole diagnostic is printed, so a field the corpus does not record never reads as "wanted X, got X".
  if (
    Object.keys(first).length !== 2 ||
    first.message !== want.message ||
    first.position !== want.position
  ) {
    return `${c.id}: wanted ${shown(want)}, got ${encode(JSON.stringify(first))}`;
  }
  // A diagnostic that comes or goes after the first changes what the text is refused for, so the count is part of the case.
  const count = c.diagnostics ?? 1;
  if (result.errors.length !== count) {
    const wanted = count === 1 ? '1 diagnostic' : `${count} diagnostics`;
    return `${c.id}: wanted ${wanted}, got ${result.errors.length}: ${encode(JSON.stringify(result.errors))}`;
  }
  const thrown = thrownBy(() => Expressions.parse(text));
  if (thrown === undefined) {
    return `${c.id}: wanted parse to throw ${shown(first)}, it returned a tree`;
  }
  if (!ParseError.isParseError(thrown)) {
    return `${c.id}: wanted parse to throw a ParseError, it threw ${encode(said(thrown))}`;
  }
  const { message, position } = thrown as ParseError;
  if (message !== first.message || position !== first.position) {
    return `${c.id}: wanted parse to throw ${shown(first)}, it threw ${shown({ message, position })}`;
  }
  return undefined;
}

describe('the expression grammar corpus', () => {
  it('parses every case as the corpus records it', () => {
    const mismatches = corpus.cases.map(mismatch).filter((m): m is string => m !== undefined);
    expect(mismatches).toEqual([]);
  });
});

/** The topics a case id starts with, one per part of the grammar the corpus pins. */
const TOPICS = [
  'ladder',
  'number',
  'string',
  'comment',
  'name',
  'param',
  'mix',
  'assoc',
  'keyword',
  'position',
];

/** What a refusal names, as the text holds it, and the position its message gives. */
interface Named {
  readonly named: string;
  readonly at: number;
}

/** The character or reference a refusal names and the position its message gives, or undefined for a message of another shape. */
function namedBy(message: string): Named | undefined {
  const quoted = /^Unexpected character '(.+)' at position (\d+)$/u.exec(message);
  if (quoted) return { named: quoted[1], at: Number(quoted[2]) };
  // A character outside printable ASCII that is no separator and no control or format character is shown and named; the two
  // must name the same character.
  const shownAndNamed =
    /^Unexpected character '(.+)' \(U\+([0-9A-F]{4,6})\) at position (\d+)$/u.exec(message);
  if (shownAndNamed) {
    const named = String.fromCodePoint(parseInt(shownAndNamed[2], 16));
    return shownAndNamed[1] === named ? { named, at: Number(shownAndNamed[3]) } : undefined;
  }
  const coded = /^Unexpected character U\+([0-9A-F]{4,6}) at position (\d+)/.exec(message);
  if (coded) return { named: String.fromCodePoint(parseInt(coded[1], 16)), at: Number(coded[2]) };
  const reference = /^Unexpected field reference (\{.*\}) at position (\d+)$/.exec(message);
  return reference ? { named: reference[1], at: Number(reference[2]) } : undefined;
}

/** Whether a refused case's position is no place in its text: below 0, past its end, or between the two halves of a surrogate pair. */
function outOfPlace(c: CorpusCase): boolean {
  const text = decode(c.text);
  const position = c.error!.position;
  if (position < 0 || position > text.length) return true;
  const high = text.charCodeAt(position - 1);
  const low = text.charCodeAt(position);
  return high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff;
}

/**
 * Whether a refused case's message gives a position, its last "at position N" (a quoted name may hold those words too), that is
 * not the position the case records.
 */
function messagePositionDiffers(c: CorpusCase): boolean {
  const given = [...decode(c.error!.message).matchAll(/at position (\d+)/g)].pop();
  return given !== undefined && Number(given[1]) !== c.error!.position;
}

/**
 * What a refusal whose message gives no position refuses, as the text holds it at the position: a brace that pairs with none, the
 * opener of a block comment that never closes, and the quote that opens the first of two string literals that touch.
 */
const REFUSED_WITHOUT_A_POSITION: ReadonlyMap<string, readonly string[]> = new Map([
  ['Unbalanced braces', ['{', '}']],
  ['Unterminated comment: a /* has no closing */; close the comment, or remove the /*', ['/*']],
  [
    'String literal next to another string literal: a missing operator or comma, or an unescaped quote',
    ["'", '"'],
  ],
]);

/**
 * Whether a position case is recorded anywhere but at what its message names, read from the data alone: its text must hold the
 * named character or reference at the recorded position, a UTF-16 index the message gives too, or, for a message that gives no
 * position, what the message refuses. A copy of it earlier in the text, inside a string literal or a name, does not move the
 * place. A position that is no whole number from 0, which startsWith would read as 0 or as its whole part, and a case of any
 * other shape count as misplaced, so none passes unread.
 */
function misplaced(c: CorpusCase): boolean {
  if (c.error === undefined || !Number.isInteger(c.error.position) || c.error.position < 0) {
    return true;
  }
  const text = decode(c.text);
  const message = decode(c.error.message);
  const { position } = c.error;
  const found = namedBy(message);
  if (found !== undefined) return !text.startsWith(found.named, position) || found.at !== position;
  const refused = REFUSED_WITHOUT_A_POSITION.get(message);
  return refused === undefined || !refused.some((s) => text.startsWith(s, position));
}

/** The topic and the number of an id of a known topic, a hyphen and three digits from 001, or undefined for any other string. */
function idParts(id: string): [string, number] | undefined {
  const m = /^([a-z]+)-(\d{3})$/.exec(id);
  if (m === null || !TOPICS.includes(m[1]) || Number(m[2]) === 0) return undefined;
  return [m[1], Number(m[2])];
}

/**
 * The ids that break the corpus's numbering: not a known topic, a hyphen and three digits from 001, not above the last id of the
 * same topic before it, or retired. Gaps are allowed, so removing a case renumbers no other: readers outside this repository cite
 * cases by id. A removed case's id goes into the retired list, and an id equal to a retired one is refused wherever it stands:
 * rising numbers alone would admit it between two cases, or at the end of its topic when the removed case was the topic's last.
 */
function misnumbered(ids: string[], retired: readonly string[] = []): string[] {
  const last = new Map<string, number>();
  return ids.filter((id) => {
    const parts = idParts(id);
    if (parts === undefined || retired.includes(id)) return true;
    const [topic, n] = parts;
    const before = last.get(topic);
    if (before !== undefined && n <= before) return true;
    last.set(topic, n);
    return false;
  });
}

/**
 * The entries of a retired member that break its shape, or the member itself when it is no list: each entry is an id of a known
 * topic, a hyphen and three digits from 001, written once. A file with no removed case leaves the member out, as a refusal of one
 * diagnostic leaves out its count, so an empty list is refused too and every such file reads alike.
 */
function misretired(retired: unknown): unknown[] {
  if (retired === undefined) return [];
  if (!Array.isArray(retired) || retired.length === 0) return [retired];
  const listed: unknown[] = retired;
  return listed.filter(
    (id, i) => typeof id !== 'string' || idParts(id) === undefined || listed.indexOf(id) !== i,
  );
}

/**
 * Whether a case breaks the shape the corpus writes. An accepted case holds accept, id, text and tree. A refused case holds
 * accept, error, id and text, and diagnostics as well when it draws more than one diagnostic, as a whole number of at least 2;
 * a count of 1 is written by leaving the member out, so every refusal of one diagnostic reads alike.
 */
function misshapen(c: CorpusCase): boolean {
  const keys = Object.keys(c).sort().join(' ');
  if (typeof c.text !== 'string') return true;
  if (c.accept === true) return keys !== 'accept id text tree' || typeof c.tree !== 'string';
  if (c.accept !== false || c.error === undefined) return true;
  if (keys === 'accept diagnostics error id text') {
    if (!Number.isInteger(c.diagnostics) || (c.diagnostics ?? 0) < 2) return true;
  } else if (keys !== 'accept error id text') {
    return true;
  }
  return (
    Object.keys(c.error).sort().join(' ') !== 'message position' ||
    typeof c.error.message !== 'string' ||
    !Number.isInteger(c.error.position)
  );
}

describe('the corpus file', () => {
  it('names the corpus, its version and its escape, and holds at least 363 cases', () => {
    expect([corpus.corpus, corpus.version]).toEqual(['expression-grammar', 1]);
    expect(corpus.escapes).toBe(
      '<U+ followed by four to six upper-case hexadecimal digits and > in text, tree and message stands for that code point, which is at most 10FFFF',
    );
    expect(corpus.cases.length).toBeGreaterThanOrEqual(363);
  });

  it('says what it holds one sentence to a member, so a change to one sentence changes one member', () => {
    expect(Array.isArray(corpus.about)).toBe(true);
    expect(corpus.about.length).toBeGreaterThan(0);
    // Each member is one sentence: it ends with a period and holds no period followed by a space and a capital letter.
    const notOneSentence = corpus.about.filter(
      (s) => typeof s !== 'string' || !/^\S.*\.$/.test(s) || /\. [A-Z]/.test(s),
    );
    expect(notOneSentence).toEqual([]);
  });

  it('records each text in one case only, so a text has one reading here', () => {
    const texts = corpus.cases.map((c) => decode(c.text));
    expect(corpus.cases.filter((_c, i) => texts.indexOf(texts[i]) !== i).map((c) => c.id)).toEqual(
      [],
    );
  });

  it('gives every case a unique id of a topic, a hyphen and three digits, rising within its topic, with a gap where a case was removed and no retired id', () => {
    const ids = corpus.cases.map((c) => c.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    expect(misnumbered(ids, corpus.retired)).toEqual([]);
    const topics = new Set(ids.map((id) => id.slice(0, id.indexOf('-'))));
    expect([...topics].sort()).toEqual([...TOPICS].sort());
  });

  it('allows a gap in a topic, and refuses a repeat, a step back, 000, an unknown topic and an id of another shape', () => {
    expect(misnumbered(['ladder-001', 'ladder-004', 'name-002', 'ladder-010'])).toEqual([]);
    expect(misnumbered(['ladder-001', 'ladder-001'])).toEqual(['ladder-001']);
    expect(misnumbered(['ladder-003', 'ladder-002', 'ladder-004'])).toEqual(['ladder-002']);
    expect(misnumbered(['ladder-000', 'list-001', 'ladder-1', 'Ladder-002'])).toEqual([
      'ladder-000',
      'list-001',
      'ladder-1',
      'Ladder-002',
    ]);
  });

  it('refuses a case that takes a retired id wherever it stands, where rising numbers alone would admit it', () => {
    // Put back between its neighbors, or at the end of a topic whose last case it was, the id rises: the record is what refuses it.
    const between = ['keyword-018', 'keyword-019', 'keyword-020'];
    const atTheEnd = ['keyword-018', 'keyword-019'];
    expect([misnumbered(between), misnumbered(atTheEnd)]).toEqual([[], []]);
    expect([misnumbered(between, ['keyword-019']), misnumbered(atTheEnd, ['keyword-019'])]).toEqual(
      [['keyword-019'], ['keyword-019']],
    );
    // A retired id holds its slot in its own topic only, and the ids beside it keep theirs.
    expect(misnumbered(['keyword-018', 'keyword-020', 'name-019'], ['keyword-019'])).toEqual([]);
  });

  it('lists the ids of removed cases, when it lists any, as ids of a topic, a hyphen and three digits, each written once', () => {
    expect(misretired(corpus.retired)).toEqual([]);
  });

  it('refuses a retired member that is no list, an empty list, an entry that is no id and an entry written twice', () => {
    expect([misretired(undefined), misretired(['keyword-019', 'name-001'])]).toEqual([[], []]);
    expect(misretired('keyword-019')).toEqual(['keyword-019']);
    expect(misretired({ id: 'keyword-019' })).toEqual([{ id: 'keyword-019' }]);
    // A file with no removed case leaves the member out.
    expect(misretired([])).toEqual([[]]);
    const notIds = [19, 'keyword-19', 'list-001', 'keyword-000', 'Keyword-019'];
    expect(misretired(notIds)).toEqual(notIds);
    expect(misretired(['keyword-019', 'name-001', 'keyword-019'])).toEqual(['keyword-019']);
  });

  it('records every position at a place in its text: from 0 to its length, never inside a surrogate pair', () => {
    // The exact index of each case is held by "parses every case", which compares it with the parser's own. This row holds
    // the data of every refused case, with no parser.
    const refused = corpus.cases.filter((c) => c.error !== undefined);
    expect(refused.filter(outOfPlace).map((c) => c.id)).toEqual([]);
    // Not vacuous: in some case a character outside the Basic Multilingual Plane stands before the position, so the
    // code unit index and the code point index differ there, and "parses every case" tells them apart.
    const astral = (s: string): boolean => [...s].some((ch) => ch.codePointAt(0)! > 0xffff);
    const pointsBefore = (c: CorpusCase): number =>
      [...decode(c.text).slice(0, c.error!.position)].length;
    expect(refused.some((c) => astral(decode(c.text)) && pointsBefore(c) < c.error!.position)).toBe(
      true,
    );
  });

  it('refuses a planted position below 0, past the end or inside a surrogate pair, and admits one at the end', () => {
    const at = (text: string, position: number): CorpusCase => ({
      id: 'planted-place',
      text,
      accept: false,
      error: { message: 'planted', position },
    });
    expect([at('{a} %', -1), at('{a} %', 6), at('{<U+1F600>} # 1', 2)].map(outOfPlace)).toEqual([
      true,
      true,
      true,
    ]);
    // 5 is the end of '{a} %', where "Unexpected end of expression" stands; 3 follows the pair.
    expect([at('{a} %', 5), at('{a} %', 0), at('{<U+1F600>} # 1', 3)].map(outOfPlace)).toEqual([
      false,
      false,
      false,
    ]);
  });

  it('records each refusal whose message gives a position at that same position', () => {
    const refused = corpus.cases.filter((c) => c.error !== undefined);
    expect(refused.filter(messagePositionDiffers).map((c) => c.id)).toEqual([]);
    // Not vacuous: most refusals give their position in the message.
    const giving = refused.filter((c) => /at position \d+/.test(c.error!.message));
    expect(giving.length).toBeGreaterThan(90);
  });

  it('reads the last position a message gives, and refuses a planted one that differs from the case', () => {
    const refusal = (message: string, position: number): CorpusCase => ({
      id: 'planted-given',
      text: '{a}',
      accept: false,
      error: { message, position },
    });
    expect(messagePositionDiffers(refusal("Unexpected '=' at position 10", 11))).toBe(true);
    expect(messagePositionDiffers(refusal("Unexpected '=' at position 10", 10))).toBe(false);
    // A name may hold the words: the position is the last one the message gives.
    const quotedName = 'Unexpected field reference {at position 3} at position 9';
    expect(messagePositionDiffers(refusal(quotedName, 9))).toBe(false);
    expect(messagePositionDiffers(refusal(quotedName, 3))).toBe(true);
    expect(messagePositionDiffers(refusal('Unbalanced braces', 4))).toBe(false);
  });

  it('finds what the message of each position case names at the recorded position, which is the position the message gives when it gives one', () => {
    const cases = corpus.cases.filter((c) => c.id.startsWith('position-'));
    expect(cases.filter(misplaced).map((c) => c.id)).toEqual([]);
    // Not vacuous: both kinds of message are read, one that gives its position and one that gives none.
    const givesNone = (c: CorpusCase): boolean =>
      namedBy(decode(c.error?.message ?? '')) === undefined;
    expect([cases.some((c) => !givesNone(c)), cases.some(givesNone)]).toEqual([true, true]);
  });

  it('places a refusal whose message gives no position at what it refuses, and refuses a planted case recorded elsewhere or of a shape it does not read', () => {
    const at = (text: string, message: string, position: number): CorpusCase => ({
      id: 'planted-subject',
      text,
      accept: false,
      error: { message, position },
    });
    const [braces, comment, literals] = [...REFUSED_WITHOUT_A_POSITION.keys()];
    const texts = ["'<U+1F600>' + {a", "'<U+1F600>' /* x", "{<U+1F600>} + 'a''b'"];
    // The UTF-16 index of the brace, the comment opener and the first quote, and then the code point index, one less.
    expect(
      [at(texts[0], braces, 7), at(texts[1], comment, 5), at(texts[2], literals, 7)].map(misplaced),
    ).toEqual([false, false, false]);
    expect(
      [at(texts[0], braces, 6), at(texts[1], comment, 4), at(texts[2], literals, 6)].map(misplaced),
    ).toEqual([true, true, true]);
    // A message of a shape the check does not read, and a position case that records no error, are never in place.
    expect(misplaced(at(texts[0], 'Unbalanced brace', 7))).toBe(true);
    expect(misplaced({ id: 'planted-subject', text: '{a}', accept: true, tree: '{a}' })).toBe(true);
  });

  it('places a refusal at the recorded position when a copy of what its message names stands earlier in a string literal, and refuses a planted position that holds no copy or is no whole number from 0', () => {
    const at = (text: string, message: string, position: number): CorpusCase => ({
      id: 'planted-copy',
      text,
      accept: false,
      error: { message, position },
    });
    const tilde = (position: number): string => `Unexpected character '~' at position ${position}`;
    const [braces, comment, literals] = [...REFUSED_WITHOUT_A_POSITION.keys()];
    // In each text a string literal the parser reads past holds a copy of what the message names, before the place it refuses.
    const inPlace = [
      at("'~' ~ 1", tilde(4), 4),
      at("'{' + {a", braces, 6),
      at("'/*' /* x", comment, 5),
      at("'x' + 'a''b'", literals, 6),
    ];
    expect(inPlace.map(misplaced)).toEqual([false, false, false, false]);
    // One place on, each text holds no copy.
    const onePlaceOn = [
      at("'~' ~ 1", tilde(5), 5),
      at("'{' + {a", braces, 7),
      at("'/*' /* x", comment, 6),
      at("'x' + 'a''b'", literals, 7),
    ];
    expect(onePlaceOn.map(misplaced)).toEqual([true, true, true, true]);
    // A position below 0, a fraction and NaN are no place, though startsWith reads them as 0 or as 6, where a brace stands.
    const noPlace = [
      at('{a', braces, -1),
      at("'{' + {a", braces, 6.5),
      at('{a', braces, Number.NaN),
    ];
    expect(noPlace.map(misplaced)).toEqual([true, true, true]);
  });

  it('reads the three shapes of a refused character and a refused reference with their positions, and no message whose shown character and code point disagree', () => {
    const e = String.fromCodePoint(0xe9);
    const nbsp = String.fromCodePoint(0xa0);
    expect(namedBy("Unexpected character '#' at position 4")).toEqual({ named: '#', at: 4 });
    expect(namedBy('Unexpected character U+00A0 at position 3')).toEqual({ named: nbsp, at: 3 });
    expect(namedBy(`Unexpected character '${e}' (U+00E9) at position 4`)).toEqual({
      named: e,
      at: 4,
    });
    expect(namedBy(`Unexpected character '${e}' (U+00EA) at position 4`)).toBeUndefined();
    // The separator hint after the position, a position of two digits, and a reference.
    const hinted =
      'Unexpected character U+00A0 at position 12: only a space, tab, carriage return or line feed separates tokens';
    expect(namedBy(hinted)).toEqual({ named: nbsp, at: 12 });
    expect(namedBy('Unexpected field reference {b} at position 9')).toEqual({
      named: '{b}',
      at: 9,
    });
  });

  it('gives every case exactly one of a tree (accepted) or an error (refused), and a diagnostics count to a refused case alone', () => {
    expect(corpus.cases.filter(misshapen).map((c) => c.id)).toEqual([]);
  });

  it('writes no character outside printable ASCII, and every marker in a case well formed', () => {
    expect(SOURCE).toMatch(/^[ -~\n]*$/);
    const strings = corpus.cases.flatMap((c) => [c.text, c.tree ?? '', c.error?.message ?? '']);
    const malformed = strings.filter(
      (s) => (s.match(/<U\+/g) ?? []).length !== (s.match(MARKER) ?? []).length,
    );
    expect(malformed).toEqual([]);
  });

  it('writes every text, tree and message in printable ASCII before its markers are read', () => {
    expect(corpus.cases.filter((c) => unprintable(c).length > 0).map((c) => c.id)).toEqual([]);
  });

  it('writes every text, tree and message as encode writes what it decodes to, so a character has one spelling in the file', () => {
    expect(corpus.cases.filter((c) => misspelled(c).length > 0).map((c) => c.id)).toEqual([]);
    // Not vacuous: the cases hold markers of four digits and of five, so a code point inside the Basic Multilingual Plane and
    // one outside it are both written back.
    const strings = corpus.cases.flatMap((c) => [c.text, c.tree ?? '', c.error?.message ?? '']);
    const digits = strings.flatMap((s) => [...s.matchAll(MARKER)].map((m) => m[1].length));
    expect([digits.includes(4), digits.includes(5)]).toEqual([true, true]);
  });

  it('catches a planted respelling that decodes to the same text, which the parse and printable-ASCII checks accept: five digits where encode writes four, a marker for a printable ASCII character, two markers for the halves of a surrogate pair', () => {
    const refusal = (text: string, position: number): CorpusCase => ({
      id: 'planted-spelling',
      text,
      accept: false,
      error: { message: `Unexpected character '#' at position ${position}`, position },
    });
    const acceptance = (text: string, tree: string): CorpusCase => ({
      id: 'planted-spelling',
      text,
      accept: true,
      tree,
    });
    // The cases position-002, comment-001 and position-001 as the file writes them, and each respelled.
    const written = [
      refusal('{<U+00E9>} # 1', 4),
      acceptance('{a} // note', '{a}'),
      refusal('{<U+1F600>} # 1', 5),
    ];
    const respelled = [
      refusal('{<U+000E9>} # 1', 4),
      acceptance('{<U+0061>} // note', '{a}'),
      refusal('{<U+D83D><U+DE00>} # 1', 5),
    ];
    expect(respelled.map((c) => decode(c.text))).toEqual(written.map((c) => decode(c.text)));
    expect(respelled.map(mismatch)).toEqual([undefined, undefined, undefined]);
    expect(respelled.map(unprintable)).toEqual([[], [], []]);
    expect(respelled.map(misspelled)).toEqual(respelled.map((c) => [c.text]));
    expect(written.map(misspelled)).toEqual([[], [], []]);
    // A tree and a message are read as a text is: here the a of a tree and the # of a message are written as markers.
    const tree = acceptance('{a} // note', '{<U+0061>}');
    const hash = "Unexpected character '<U+0023>' at position 4";
    const message: CorpusCase = { ...written[0], error: { message: hash, position: 4 } };
    expect([tree, message].map(mismatch)).toEqual([undefined, undefined]);
    expect([tree, message].map(misspelled)).toEqual([['{<U+0061>}'], [hash]]);
  });

  it('writes every marker for a code point, at most 10FFFF, and no JSON escape but those of a backslash and a double quote', () => {
    expect(markersPastTheLastCodePoint(SOURCE)).toEqual([]);
    expect(jsonEscapes(SOURCE)).toEqual([]);
  });

  it('catches a planted marker past 10FFFF and a planted backslash-u escape', () => {
    expect(markersPastTheLastCodePoint('<U+10FFFF> <U+110000> <U+0041>')).toEqual(['<U+110000>']);
    const backslash = String.fromCharCode(0x5c);
    expect(jsonEscapes(`"a${backslash}u00e9"`)).toEqual([`${backslash}u`]);
    expect(jsonEscapes(`"a${backslash.repeat(3)}u00e9"`)).toEqual([`${backslash.repeat(3)}u`]);
    // An escaped backslash before a u is a backslash and a u, not an escape.
    expect(jsonEscapes(`"C:${backslash}${backslash}users"`)).toEqual([]);
  });

  it.each(['b', 'f', 'n', 'r', 't', 'u', '/'])(
    'catches an odd run of backslashes before %s, and leaves an even run, which is backslashes and then the character',
    (character) => {
      const backslash = String.fromCharCode(0x5c);
      for (const run of [1, 3, 5]) {
        const escape = backslash.repeat(run) + character;
        expect(jsonEscapes(`"a${escape}c"`)).toEqual([escape]);
      }
      for (const run of [2, 4]) {
        expect(jsonEscapes(`"a${backslash.repeat(run)}${character}c"`)).toEqual([]);
      }
    },
  );

  it('leaves the escapes of a backslash and a double quote, the two the corpus writes', () => {
    const backslash = String.fromCharCode(0x5c);
    expect(
      jsonEscapes(`"a${backslash}"b${backslash}${backslash}c${backslash.repeat(3)}"d"`),
    ).toEqual([]);
  });

  it('catches a planted case whose text and tree lost the same backslash, which the parse check alone accepts', () => {
    const backslash = String.fromCharCode(0x5c);
    // The case name-007 with one backslash where JSON needs two, in its text and in its tree: JSON reads a backspace in
    // both, so the parse still agrees with the tree, and the two checks of the file are what tell.
    const raw = `{"id": "planted-escape", "text": "{a${backslash}b}", "accept": true, "tree": "{a${backslash}b}"}`;
    const planted = JSON.parse(raw) as CorpusCase;
    expect(planted.text).toBe(`{a${String.fromCodePoint(0x8)}}`);
    expect(mismatch(planted)).toBeUndefined();
    expect(unprintable(planted)).toEqual([planted.text, planted.tree]);
    expect(jsonEscapes(raw)).toEqual([`${backslash}b`, `${backslash}b`]);
    // Written as the corpus writes it, with the backslash doubled, the case is a backslash and a b, and both checks are silent.
    const doubled = raw.split(`${backslash}b`).join(`${backslash}${backslash}b`);
    expect(unprintable(JSON.parse(doubled) as CorpusCase)).toEqual([]);
    expect(jsonEscapes(doubled)).toEqual([]);
  });

  it('catches a planted backslash-u escape that spells a printable character, which the printable-ASCII check cannot see', () => {
    const backslash = String.fromCharCode(0x5c);
    // The escape spells the < of a marker, so JSON reads the marker of a tab: the case string is printable ASCII.
    const raw = `{"id": "planted-spelled", "text": "{a}${backslash}u003CU+0009>+ {b}", "accept": true, "tree": "(+ {a} {b})"}`;
    const planted = JSON.parse(raw) as CorpusCase;
    expect(planted.text).toBe('{a}<U+0009>+ {b}');
    expect(unprintable(planted)).toEqual([]);
    expect(jsonEscapes(raw)).toEqual([`${backslash}u`]);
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
  const firstOfRefused = '{"message":"Unexpected \'=\' at position 10","position":10}';

  afterEach(() => {
    jest.restoreAllMocks();
  });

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
        `got ${firstOfRefused}`,
    );
  });

  it('reports a planted wrong position for a text outside the Basic Multilingual Plane', () => {
    // The '#' has code point index 4 and UTF-16 index 5: a corpus that recorded the code point index is caught.
    const astral: CorpusCase = {
      id: 'planted-astral',
      text: '{<U+1F600>} # 1',
      accept: false,
      error: { message: "Unexpected character '#' at position 5", position: 5 },
    };
    expect(mismatch(astral)).toBeUndefined();
    expect(
      mismatch({
        ...astral,
        error: { message: "Unexpected character '#' at position 4", position: 4 },
      }),
    ).toBe(
      'planted-astral: wanted {"message":"Unexpected character \'#\' at position 4","position":4}, ' +
        'got {"message":"Unexpected character \'#\' at position 5","position":5}',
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

  it('reports a case that records neither a tree nor an error', () => {
    expect(mismatch({ id: 'planted-empty', text: '{a}', accept: true })).toBe(
      'planted-empty: records neither a tree nor an error',
    );
  });

  it('reports a refused text that draws more or fewer diagnostics than its case records', () => {
    // An unclosed parenthesis and an unclosed brace are two diagnostics, the parenthesis first.
    const both: CorpusCase = {
      id: 'planted-count',
      text: '({a',
      accept: false,
      error: { message: 'Unbalanced parentheses', position: 0 },
    };
    const drawn =
      '[{"message":"Unbalanced parentheses","position":0},{"message":"Unbalanced braces","position":1}]';
    expect(mismatch(both)).toBe(`planted-count: wanted 1 diagnostic, got 2: ${drawn}`);
    expect(mismatch({ ...both, diagnostics: 2 })).toBeUndefined();
    expect(mismatch({ ...both, diagnostics: 3 })).toBe(
      `planted-count: wanted 3 diagnostics, got 2: ${drawn}`,
    );
    // A refusal that no longer draws a diagnostic its case records is caught the same way.
    expect(mismatch({ ...refused, diagnostics: 2 })).toBe(
      `planted-position: wanted 2 diagnostics, got 1: [${firstOfRefused}]`,
    );
  });

  it('refuses a diagnostics count on an accepted case, and any count that is not a whole number of at least 2', () => {
    expect([
      misshapen(accepted),
      misshapen(refused),
      misshapen({ ...refused, diagnostics: 2 }),
    ]).toEqual([false, false, false]);
    expect(misshapen({ ...accepted, diagnostics: 2 })).toBe(true);
    // A count of 1 is written by leaving the member out.
    for (const count of [1, 0, -2, 2.5, Number.NaN]) {
      expect(misshapen({ ...refused, diagnostics: count })).toBe(true);
    }
    expect(misshapen({ ...refused, diagnostics: '2' as unknown as number })).toBe(true);
  });

  it('prints the whole diagnostic when it holds a field the corpus does not record', () => {
    const planted = { message: "Unexpected '=' at position 10", position: 10, extra: 'planted' };
    jest.spyOn(Expressions, 'parseWithDiagnostics').mockReturnValue({ errors: [planted] });
    expect(mismatch(refused)).toBe(
      `planted-position: wanted ${firstOfRefused}, ` +
        'got {"message":"Unexpected \'=\' at position 10","position":10,"extra":"planted"}',
    );
  });

  it('reports a refused text that yields no diagnostic at all', () => {
    jest.spyOn(Expressions, 'parseWithDiagnostics').mockReturnValue({ errors: [] });
    expect(mismatch(refused)).toBe(`planted-position: wanted ${firstOfRefused}, got no diagnostic`);
  });

  it('reports a parse that throws for an accepted text, or builds another tree', () => {
    const parse = jest.spyOn(Expressions, 'parse');
    parse.mockImplementation(() => {
      throw new ParseError('planted refusal', 3);
    });
    expect(mismatch(accepted)).toBe(
      'planted-tree: wanted parse to build (+ {a} {b}), it threw planted refusal',
    );
    parse.mockReturnValue(new Field('z'));
    expect(mismatch(accepted)).toBe(
      'planted-tree: wanted parse to build (+ {a} {b}), it built {z}',
    );
  });

  it('reports a tree that parse builds and the corpus cannot spell as a spelling gap, not as a parse that threw', () => {
    jest.spyOn(Expressions, 'parse').mockReturnValue(new Raw('{a} + {b}'));
    expect(mismatch(accepted)).toBe(
      'planted-tree: wanted parse to build (+ {a} {b}), but the corpus has no spelling for the node kind raw',
    );
  });

  it('reports a parse that returns for a refused text, throws another class, or throws another diagnostic', () => {
    const parse = jest.spyOn(Expressions, 'parse');
    parse.mockReturnValue(new Field('z'));
    expect(mismatch(refused)).toBe(
      `planted-position: wanted parse to throw ${firstOfRefused}, it returned a tree`,
    );
    parse.mockImplementation(() => {
      throw new Error('planted failure');
    });
    expect(mismatch(refused)).toBe(
      'planted-position: wanted parse to throw a ParseError, it threw planted failure',
    );
    parse.mockImplementation(() => {
      throw new ParseError("Unexpected '=' at position 10", 11);
    });
    expect(mismatch(refused)).toBe(
      `planted-position: wanted parse to throw ${firstOfRefused}, ` +
        'it threw {"message":"Unexpected \'=\' at position 10","position":11}',
    );
  });

  it('restores both entry points after a planted test, so the corpus is read by the real parser', () => {
    expect(mismatch(accepted)).toBeUndefined();
    expect(mismatch(refused)).toBeUndefined();
  });

  it('refuses a node kind the corpus has no spelling for', () => {
    expect(mismatch({ id: 'planted-kind', text: '[{a}]', accept: true, tree: '[{a}]' })).toBe(
      'planted-kind: wanted [{a}], but the corpus has no spelling for the node kind fieldlist',
    );
    expect(() => sexp(new FieldList([]))).toThrow('no spelling for the node kind fieldlist');
    expect(() => sexp(new UnknownCall('frob', []))).toThrow('the node kind unknowncall');
    expect(() => sexp(new Raw('{a}'))).toThrow('the node kind raw');
  });

  it('spells a negation and a NOT, and refuses a unary operator it has no spelling for', () => {
    expect(sexp(new UnaryOp(UnaryOperator.NEG, new Field('a')))).toBe('(NEG {a})');
    expect(sexp(new UnaryOp(UnaryOperator.NOT, new Field('a')))).toBe('(NOT {a})');
    // Built past the constructor, which refuses an operator outside the enum, so the writer meets one.
    const plus = Object.assign(Object.create(UnaryOp.prototype) as UnaryOp, {
      op: '+' as string as UnaryOperator,
      x: new Field('a'),
    });
    expect(plus).toBeInstanceOf(UnaryOp);
    expect(() => sexp(plus)).toThrow('the corpus has no spelling for the unary operator +');
  });
});
