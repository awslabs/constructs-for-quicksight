// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ExpressionError } from '../errors';

/**
 * The references and string literals of a QuickSight expression, found in one left-to-right pass.
 * A brace, comma, parenthesis, quote or word inside a column name or a string literal is text, not
 * code. TOKEN takes whichever token starts first, as a lexer does, so a quote inside {Brand's Line}
 * is part of the name and a brace inside '{' is text.
 *
 * A reference is {name}, ${name}, $name or $aws:name. A braced name runs to the first closing brace
 * that is not escaped, and any character may stand in it, an opening brace included: a backslash
 * before a closing brace is that brace and a backslash before a backslash is one backslash; any
 * other backslash is part of the name. So "{a + {b}" is the one reference named "a + {b", and "{a\}"
 * is an unclosed "{" because the escape takes the closing brace. A bare $name is a dollar sign, a
 * letter or underscore, and word characters; $aws:name adds the prefix "aws:" (lower case).
 *
 * String literals are single- or double-quoted. Inside one, a backslash before a backslash is one
 * backslash and a backslash before the literal's own quote is that quote; any other backslash is an
 * ordinary character. A quote directly after a backslash opens no literal: the renderer never
 * writes one there, and every quote inside a literal that never closes is such a quote, so no
 * stretch of text is scanned twice and the pass stays linear in the text's length. The choices
 * inside a name and inside a literal exclude one another character by character, so a stretch that
 * does not close is read once.
 *
 * An opening brace may stand inside a name, so a match of TOKEN that starts at a "{" with no closing
 * brace after it scans to the end of the text, and so does one at every later "{". tokenMatches
 * therefore runs no pattern: it reads the same tokens with one left-to-right scan that finds each
 * closing brace and each closing quote by looking forward only from the last one it found, so its
 * work is linear in the text's length whatever the text holds.
 * Read the tokens of a text through tokenMatches, never through TOKEN directly.
 */
export const TOKEN =
  /(\$?\{(?:\\[}\\]|[^}\\]|\\(?![}\\]))+\}|\$(?:aws:)?[A-Za-z_]\w*)|((?<!\\)'(?:\\['\\]|[^'\\]|\\(?!['\\]))*'|(?<!\\)"(?:\\["\\]|[^"\\]|\\(?!["\\]))*")/g;

/**
 * The index of the last closing brace of `text` that no backslash escapes, or -1. A brace is escaped when an odd number of
 * backslashes stands directly before it (they pair off from the left, and the last one is left over to escape the brace), so
 * the answer depends on the text alone and not on where a reference opens.
 */
function lastClosingBrace(text: string): number {
  for (let i = text.length - 1; i >= 0; i--) {
    if (text.charCodeAt(i) !== 125) continue; // }
    let run = 0;
    while (i - 1 - run >= 0 && text.charCodeAt(i - 1 - run) === 92) run++; // \
    if (run % 2 === 0) return i;
    i -= run; // an escaped brace: skip the backslashes before it, none of them is a brace
  }
  return -1;
}

/**
 * `text` with each "{" that follows its last unescaped closing brace replaced by U+0001, which opens nothing: no reference can
 * start there, because a reference ends at a closing brace that no backslash escapes. The copy has the length of the text, so
 * every index in one is the index in the other.
 */
function readableCopy(text: string): string {
  if (!text.includes('{')) return text;
  const last = lastClosingBrace(text);
  return text.slice(0, last + 1) + text.slice(last + 1).replace(/\{/g, '\u0001');
}

/** One reference or string literal of a text: where it starts, what it spells in the caller's text, and which of the two it is. */
export interface TokenMatch {
  readonly index: number;
  readonly text: string;
  readonly reference: boolean;
}

/** Whether an odd number of backslashes stands directly before index `i` of `text`, so the last of them escapes the character there. */
function escapedAt(text: string, i: number): boolean {
  let run = 0;
  while (i - 1 - run >= 0 && text.charCodeAt(i - 1 - run) === 92) run++; // \
  return run % 2 === 1;
}

/**
 * A reader of the index of the first `ch` of `text` at or after `from` that no backslash escapes, or -1. It must be asked for
 * indexes that never decrease: it keeps its last answer, which still holds for every later index up to that answer, and searches
 * on only past it, so each `ch` of the text is judged once and all the questions put to one reader cost time linear in the
 * length of the text.
 */
function firstUnescaped(text: string, ch: string): (from: number) => number {
  let answer = -2; // nothing searched yet
  return (from) => {
    if (answer === -1 || answer >= from) return answer;
    let at = text.indexOf(ch, from);
    while (at !== -1 && escapedAt(text, at)) at = text.indexOf(ch, at + 1);
    answer = at;
    return at;
  };
}

/** Whether the UTF-16 code unit `c` is a letter or an underscore, the characters that may start the name of a $name. */
const isNameStart = (c: number): boolean =>
  (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;

/** Whether `c` is a word character as TOKEN's \w reads one, which has no u flag: a letter, a digit or an underscore. */
const isWordCharacter = (c: number): boolean => isNameStart(c) || (c >= 48 && c <= 57);

/**
 * The end of the `$name` or `$aws:name` whose dollar sign is at `i`, or -1. The prefix "aws:" is taken only when a letter or an
 * underscore follows it; otherwise the name starts right after the dollar sign, so `$aws:1` is the token `$aws`.
 */
function bareReferenceEnd(text: string, i: number): number {
  const start =
    text.startsWith('aws:', i + 1) && isNameStart(text.charCodeAt(i + 5)) ? i + 5 : i + 1;
  if (!isNameStart(text.charCodeAt(start))) return -1;
  let end = start + 1;
  while (end < text.length && isWordCharacter(text.charCodeAt(end))) end++;
  return end;
}

/**
 * Every reference and string literal of `text`, in order: the matches TOKEN would make, read by one linear left-to-right scan
 * that runs no pattern. The match text is the caller's own, so a brace inside a literal reads as the brace it is.
 */
export function tokenMatches(text: string): TokenMatch[] {
  const out: TokenMatch[] = [];
  // Each reader is asked about indexes that never decrease: the brace reader from i + 1 at a "{" and from i + 2 at a "${" (the
  // "{" after that "$" asks from i + 2 again), and each quote reader from i + 1.
  const closingBrace = firstUnescaped(text, '}');
  const closingSingle = firstUnescaped(text, "'");
  const closingDouble = firstUnescaped(text, '"');
  let i = 0;
  while (i < text.length) {
    const c = text.charCodeAt(i);
    let end = -1;
    let reference = false;
    if (c === 123 || (c === 36 && text.charCodeAt(i + 1) === 123)) {
      // { or ${: a braced reference, when a closing brace follows at least one character of name
      const open = c === 123 ? i : i + 1;
      const close = closingBrace(open + 1);
      if (close > open + 1) {
        end = close + 1;
        reference = true;
      }
    }
    if (end === -1 && c === 36) {
      // $: a $name or a $aws:name
      end = bareReferenceEnd(text, i);
      reference = end !== -1;
    }
    if (end === -1 && (c === 39 || c === 34) && (i === 0 || text.charCodeAt(i - 1) !== 92)) {
      // ' or " with no backslash directly before it: a literal, when a quote of its own kind closes it
      const close = (c === 39 ? closingSingle : closingDouble)(i + 1);
      if (close !== -1) end = close + 1;
    }
    if (end === -1) {
      i += 1;
      continue;
    }
    out.push({ index: i, text: text.slice(i, end), reference });
    i = end;
  }
  return out;
}

/** The text between a reference's braces with its escapes read: `\}` is a closing brace and `\\` is one backslash. */
export function unescapeName(text: string): string {
  return text.replace(/\\([}\\])/g, '$1');
}

/**
 * A name as it is written between braces: each closing brace becomes `\}`, and a backslash is doubled when a backslash or a closing
 * brace follows it or it ends the name, the only places a single one would be read as an escape. Every other backslash is written
 * as it is. A name with no closing brace, no doubled backslash and no backslash at its end is written as it was before escapes
 * existed; a name that ends in a backslash or holds a doubled one is written differently (`Path\` as `{Path\\}`). Module-internal.
 */
export function escapeName(name: string): string {
  return name.replace(/\\(?=[\\}]|$)|\}/g, (m) => (m === '}' ? '\\}' : '\\\\'));
}

/** The name a reference token spells: the text between its braces with the escapes read, or the text after the dollar sign of `$name` and `$aws:name`. */
export function referenceName(token: string): string {
  if (token.startsWith('${')) return unescapeName(token.slice(2, -1));
  if (token.startsWith('{')) return unescapeName(token.slice(1, -1));
  return token.slice(1);
}

/**
 * What to tell a reader whose read of the parameter `name` is reported undeclared, when no declaration could ever satisfy it:
 * a parameter declaration holds letters and digits only (CFQ-PARAMS-002), so none can hold a name with a colon, which every
 * `aws:` name has. Undefined for any other name, whose message offers the declaration. Module-internal.
 */
export function awsNameNote(name: string): string | undefined {
  return name.startsWith('aws:') ? 'an aws: name; no parameter declaration can hold it' : undefined;
}

/**
 * What to tell a reader whose read of the column or parameter `name` is reported unknown when the name holds an opening brace. A
 * reference runs to the first closing brace that no backslash escapes and an opening brace may stand inside it, so a closing
 * brace left out of `{Sales + {Cost}` joins two references into the one name `Sales + {Cost`, and the report would otherwise
 * name a column that nothing wrote. Undefined for a name without an opening brace. Module-internal.
 */
export function openBraceNote(name: string): string | undefined {
  return name.includes('{') ? "the name holds '{'; a '}' may be missing before it" : undefined;
}

const BRACED_PARAMETER = /\$\{(?:\\[}\\]|[^}\\]|\\(?![}\\]))+\}/g;

/**
 * The names, with their escapes read, of the `${name}` references of a text that is not an expression (a title, a URL, an
 * action's text), in order. There a reference is the braced parameter form and nothing else: a bare `$word` is ordinary text,
 * and so are a brace, a quote and a `//`. A `${name}` is read wherever it stands, one that follows an opening brace included
 * (`{"region": ${p}}`, `div { width: ${w}px }`). The name ends at the first closing brace that no backslash escapes and may
 * hold an opening brace, as in an expression. The text is read through readableCopy, so the pass is linear. Module-internal.
 */
export function textParameterNames(text: string): string[] {
  const out: string[] = [];
  for (const m of readableCopy(text).matchAll(BRACED_PARAMETER)) {
    out.push(referenceName(text.slice(m.index, m.index + m[0].length)));
  }
  return out;
}

const ROLLING_DATE_CALL = /^[ \t\r\n]*(?:MIN|MAX)[ \t\r\n]*\(([\s\S]*)\)[ \t\r\n]*$/i;

/** `text` without the spaces, tabs, carriage returns and line feeds at its two ends: the only characters the parser reads as white space. */
function trimBlank(text: string): string {
  const blank = ' \t\r\n';
  let start = 0;
  let end = text.length;
  while (start < end && blank.includes(text.charAt(start))) start += 1;
  while (end > start && blank.includes(text.charAt(end - 1))) end -= 1;
  return text.slice(start, end);
}

/**
 * The column a rolling date reads: the name, with its escapes read, of the one `{reference}` that is the whole argument of a
 * `MIN(...)` or `MAX(...)` expression, or undefined for any other text. As in the parser, a space, tab, carriage return or line
 * feed and a comment may stand around the call's parts, no other character counts as white space, and a block comment that is
 * never closed refuses the text; inside the braces white space is part of the name. The argument is read with TOKEN, so a name
 * that holds an escaped closing brace or a doubled backslash is read the way the parser reads it. Module-internal.
 */
export function rollingDateColumn(expression: string): string | undefined {
  if (unterminatedComment(expression) >= 0) return undefined;
  const argument = trimBlank(ROLLING_DATE_CALL.exec(blankComments(expression))?.[1] ?? '');
  if (!argument.startsWith('{')) return undefined;
  const found = tokenMatches(argument);
  return found.length === 1 && found[0]?.text === argument ? referenceName(argument) : undefined;
}

/**
 * A reference, a string literal or the opening of a comment (a slash and a star, or two slashes), whichever starts first: a
 * comment marker inside a reference or a literal is part of it, and a quote inside a comment opens no literal.
 */
const TOKEN_OR_COMMENT_OPENING = new RegExp(`${TOKEN.source}|/\\*|//`, 'g');

/** One comment of a text: where it starts, where it ends (exclusive) and whether it is a line comment. */
interface CommentSpan {
  readonly start: number;
  readonly end: number;
  readonly line: boolean;
}

/** The comments of a text, in order, and the index of a block comment that is never closed, or -1; that comment is the last span. */
interface CommentScan {
  readonly spans: CommentSpan[];
  readonly open: number;
}

/**
 * Every comment of `text`, in order, from one left-to-right scan in which whichever opening comes first owns the text up to its
 * end, so a line-comment marker inside a block comment and a block-comment opener inside a line comment are part of it. A block
 * comment ends at the first closer after its opening and does not nest. When there is no closer, no later opening has one
 * either, so the scan stops there: that block comment runs to the end of the text, which is how the parser reads it, and its
 * opener is reported in `open`. A line comment ends before the next line feed or carriage return, or at the end of the text.
 * The scan reads the text through readableCopy, so it is linear in the text's length.
 */
function scanComments(text: string): CommentScan {
  const copy = readableCopy(text);
  const scan = new RegExp(TOKEN_OR_COMMENT_OPENING.source, 'g');
  const lineEnd = /[\r\n]/g;
  const spans: CommentSpan[] = [];
  for (let m = scan.exec(copy); m !== null; m = scan.exec(copy)) {
    const opening = m[0];
    let end: number;
    if (opening === '//') {
      lineEnd.lastIndex = m.index + 2;
      end = lineEnd.exec(copy)?.index ?? copy.length;
    } else if (opening === '/*') {
      const close = copy.indexOf('*/', m.index + 2);
      if (close === -1) {
        // never closed: the comment runs to the end of the text, which is how the parser reads it (and refuses it)
        spans.push({ start: m.index, end: copy.length, line: false });
        return { spans, open: m.index };
      }
      end = close + 2;
    } else {
      continue; // a reference or a literal: kept as it is
    }
    spans.push({ start: m.index, end, line: opening === '//' });
    scan.lastIndex = end;
  }
  return { spans, open: -1 };
}

/**
 * Each comment becomes spaces of its own length, so every position still indexes the caller's text; the line feed or carriage
 * return that ends a line comment stays. Applying it twice changes nothing. A block comment that is never closed runs to the end
 * of the text and is blanked with it: the parser refuses such a text with the one diagnostic of unterminatedComment before it
 * reads any of it, and no reader takes a word of it for code. The parser reads its text through it, and so does every other
 * reader of an expression's text (the masking pass, the reference readers, the rule-side readers), so a brace, a quote or a
 * call name inside a comment is never taken for code. Module-internal, reached by path.
 */
export function blankComments(text: string): string {
  const { spans } = scanComments(text);
  if (spans.length === 0) return text;
  let out = '';
  let copied = 0;
  for (const span of spans) {
    out += text.slice(copied, span.start) + ' '.repeat(span.end - span.start);
    copied = span.end;
  }
  return out + text.slice(copied);
}

/** The index of the `/*` opener of a block comment that is never closed, or -1 when every block comment of `text` closes. Module-internal. */
export function unterminatedComment(text: string): number {
  return scanComments(text).open;
}

/**
 * Whether `text` ends inside a line comment: its last comment is a `//` that runs to the end of the text, so anything written
 * after the text on the same line would be read as part of the comment. Module-internal.
 */
export function endsInLineComment(text: string): boolean {
  const { spans } = scanComments(text);
  const last = spans[spans.length - 1];
  return last !== undefined && last.line && last.end === text.length;
}

export const REFERENCE_PLACEHOLDER = '#';
export const LITERAL_PLACEHOLDER = '@';
/** The character a string literal masks to in the text the dataprep tokenizer reads; the same character as LITERAL_PLACEHOLDER, exported by path for tests. */
export const PUBLIC_LITERAL_MASK = LITERAL_PLACEHOLDER;

/**
 * `text` with the stretch of each token replaced by what `replacement` returns for it; every other character is copied as it is.
 * The text is not changed, so every index the matches carry is an index of it.
 */
function replaceTokens(text: string, replacement: (token: TokenMatch) => string): string {
  let out = '';
  let copied = 0;
  for (const token of tokenMatches(text)) {
    out += text.slice(copied, token.index) + replacement(token);
    copied = token.index + token.text.length;
  }
  return out + text.slice(copied);
}

/** Every comment blanked, then every reference and literal replaced by its placeholder: for checks that read syntax. Module-internal. */
export function maskReferencesAndLiterals(expression: string): string {
  return replaceTokens(blankComments(expression), (t) =>
    t.reference ? REFERENCE_PLACEHOLDER : LITERAL_PLACEHOLDER,
  );
}

/** The characters the parser takes for white space between tokens: a space, a tab, a carriage return and a line feed. */
const PARSER_WHITE_SPACE = /[ \t\r\n]+/g;

/**
 * `text` with the white space that stands between its tokens removed. White space inside a string literal or a reference is part
 * of it and stays, so `'D D'` is not `'DD'`. A comment is not read: its white space goes like any other between tokens, and a quote
 * in it can pair with a later quote. A caller that cannot accept a comment hands this function its text with the comments blanked
 * and refuses a text that held one, as RollingDate.check does. Module-internal.
 */
export function withoutWhiteSpaceBetweenTokens(text: string): string {
  let out = '';
  let copied = 0;
  for (const token of tokenMatches(text)) {
    out += text.slice(copied, token.index).replace(PARSER_WHITE_SPACE, '') + token.text;
    copied = token.index + token.text.length;
  }
  return out + text.slice(copied).replace(PARSER_WHITE_SPACE, '');
}

/** The names of the references that are parameters (`${name}`, `$name`, `$aws:name`) or, when `parameters` is false, of the {name} references; none inside a comment. */
function references(expression: string, parameters: boolean): string[] {
  const out: string[] = [];
  for (const t of tokenMatches(blankComments(expression))) {
    if (t.reference && t.text.startsWith('$') === parameters) out.push(referenceName(t.text));
  }
  return out;
}

/**
 * The four tokenizer helpers the package exports, as statics so they reach every jsii target. Each reads the text as the parser
 * does: a comment (a slash and a star up to the next star and slash, or to the end of the text when none follows, or two slashes up
 * to the end of the line) is not code, so a reference, a quote or a call inside one is never read.
 */
export class ExpressionTokens {
  /** Every comment blanked to spaces of its own length, every literal replaced, every reference kept: for checks that read references. */
  public static maskStringLiterals(text: string): string {
    return replaceTokens(blankComments(text), (t) => (t.reference ? t.text : LITERAL_PLACEHOLDER));
  }

  /** The {name} references in order, with repeats, each name with its escapes read; none inside a literal or a comment, none of a ${parameter}. */
  public static columnReferences(text: string): string[] {
    return references(text, false);
  }

  /** The ${name}, $name and $aws:name parameter references in order, with repeats, each name with its escapes read (`aws:name` keeps its prefix); none inside a literal or a comment. */
  public static parameterReferences(text: string): string[] {
    return references(text, true);
  }

  /**
   * Each {name} whose name is a key of renames becomes {renames[name]}, once, in one pass, the new name written with its escapes;
   * literals, comments, parameters and every reference that is not renamed stay as written, and a reference inside a comment is
   * not renamed. Throws before rewriting anything when a new name is empty, which no reference can carry.
   */
  public static renameReferences(text: string, renames: { [from: string]: string }): string {
    for (const [from, to] of Object.entries(renames)) {
      if (to.length === 0) {
        throw new ExpressionError(
          `Cannot rename {${escapeName(from)}}: a field name may not be empty`,
        );
      }
    }
    // Read the text with its comments blanked and splice into the caller's text: the two have one length, so every index of a
    // match in the one is its index in the other, and a comment is copied as written.
    let out = '';
    let copied = 0;
    for (const t of tokenMatches(blankComments(text))) {
      if (!t.reference || !t.text.startsWith('{')) continue;
      const name = referenceName(t.text);
      const to = Object.prototype.hasOwnProperty.call(renames, name) ? renames[name] : undefined;
      if (to === undefined) continue;
      out += `${text.slice(copied, t.index)}{${escapeName(to)}}`;
      copied = t.index + t.text.length;
    }
    return out + text.slice(copied);
  }

  private constructor() {}
}

const EMPTY_REFERENCE = /\$?\{\}/g;

/** A closing brace that an odd number of backslashes precedes: the last of them escapes the brace, so it does not end a reference. */
const ESCAPED_CLOSING_BRACE = /(?<!\\)(?:\\\\)*\\\}/;

/** What a refused text with an escaped closing brace should say: the escape took the brace, and a name that ends in a backslash writes it doubled. */
export const ESCAPED_BRACE_HINT =
  'a backslash before } escapes it; write {a\\\\} for a name ending in a backslash';

export interface StrayBraces {
  readonly empty: string[];
  /** 'escaped': an opening brace is left open by a later closing brace that a backslash escapes, as in `{Path\}`. */
  readonly leftover: 'unbalanced' | 'misplaced' | 'escaped' | undefined;
}

/**
 * What the braces left in a masked expression are: empty references, braces that do not pair, braces that pair by count but enclose
 * no reference (}{), or an opening brace that a later escaped closing brace leaves open (`{a\}`). The last reason is told apart
 * because the writer of `{Path\}` meant the name `Path\` and needs to hear that the backslash took the brace.
 */
export function strayBraces(masked: string): StrayBraces {
  const empty = [...new Set([...masked.matchAll(EMPTY_REFERENCE)].map((m) => m[0]))];
  const rest = masked.replace(EMPTY_REFERENCE, REFERENCE_PLACEHOLDER);
  const opens = (rest.match(/\{/g) ?? []).length;
  const closes = (rest.match(/\}/g) ?? []).length;
  const leftover = opens !== closes ? 'unbalanced' : opens > 0 ? 'misplaced' : undefined;
  if (leftover === undefined) return { empty, leftover };
  // Every opening brace left in `rest` stands after the last unescaped closing brace, so a closing brace after the first of them
  // that a backslash escapes is the one that kept a reference from closing.
  const open = rest.indexOf('{');
  if (open >= 0 && ESCAPED_CLOSING_BRACE.test(rest.slice(open)))
    return { empty, leftover: 'escaped' };
  return { empty, leftover };
}

export function emptyReferenceMessage(token: string): string {
  return token.startsWith('$')
    ? `Empty parameter reference '${token}' names no parameter`
    : `Empty reference '${token}' names no column or calculated field`;
}

/**
 * The UTF-16 index in the expression of the first `text` outside every token and every comment, or -1. A comment is read as the
 * parser reads it, as white space: a quote inside one opens no literal that could swallow what follows, and a `text` inside one is
 * not found. Every index is an index of the caller's text, since blankComments keeps every length.
 */
export function codeIndex(expression: string, text: string): number {
  const code = blankComments(expression);
  let start = 0;
  for (const t of tokenMatches(code)) {
    const found = code.slice(0, t.index).indexOf(text, start);
    if (found !== -1) return found;
    start = t.index + t.text.length;
  }
  return code.indexOf(text, start);
}

/**
 * A quote no literal took, or a literal holding a brace: either is a sign an unescaped quote shifted the pairing. Comments are
 * blanked first, as the parser reads them, so a quote or a brace inside one is not a sign of anything.
 */
export function quoteMayHaveShifted(expression: string): boolean {
  const code = blankComments(expression);
  const masked = maskReferencesAndLiterals(code);
  if (masked.includes("'") || masked.includes('"')) return true;
  return tokenMatches(code).some(
    (t) => !t.reference && (t.text.includes('{') || t.text.includes('}')),
  );
}
