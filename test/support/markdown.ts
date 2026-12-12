// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Readers of the markdown documents that the release tests hold to the workflow: RELEASE.md, docs/install.md and the changelog.
// They cut a document into the part a claim is made in, so that a test reads the section it is about and nothing else. A line is
// read the way markdown reads it: a heading is a line of its own that starts with `#` signs, and a fenced block is a run of lines
// from a fence to the one that closes it, so a line inside a fence is code and never a heading.

/** A heading of a document, outside the fenced blocks. */
interface Heading {
  /** The number of `#` signs: 2 for `## Title`. */
  readonly level: number;
  /** The text of the heading, without the `#` signs, the white space around it and a closing run of `#` signs. */
  readonly title: string;
  /** Where the line of the heading starts in the text. */
  readonly lineStart: number;
  /** Where its text starts in the text. */
  readonly titleStart: number;
}

/** A fence: three or more backticks or tildes at the start of a line, after any indentation (a block in a list item is indented), and what follows. */
const FENCE = /^[ \t]*(`{3,}|~{3,})(.*)$/;

/** A line that is a heading: up to three spaces, one to six `#` signs, white space, and the text. */
const HEADING = /^( {0,3}(#{1,6})[ \t]+)(.*)$/;

/**
 * The headings of a text, the bodies of its fenced blocks and the lines that stand outside them, found in one pass over its lines.
 * A fenced block leaves one blank line in the prose, so that the text before it and the text after it are two paragraphs.
 */
function scan(text: string): { headings: Heading[]; fences: string[]; prose: string[] } {
  const headings: Heading[] = [];
  const fences: string[] = [];
  const prose: string[] = [];
  let open: { mark: string; body: string[] } | undefined;
  let lineStart = 0;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    const fence = FENCE.exec(line);
    if (open !== undefined) {
      // A fence closes the block when it is of the same kind, at least as long as the opening one, and has no info line.
      if (
        fence !== null &&
        fence[1][0] === open.mark[0] &&
        fence[1].length >= open.mark.length &&
        fence[2].trim() === ''
      ) {
        fences.push(open.body.map((bodyLine) => `${bodyLine}\n`).join(''));
        open = undefined;
      } else {
        open.body.push(line);
      }
    } else if (fence !== null && !(fence[1][0] === '`' && fence[2].includes('`'))) {
      open = { mark: fence[1], body: [] };
      prose.push('');
    } else {
      prose.push(line);
      const heading = HEADING.exec(line);
      if (heading !== null) {
        headings.push({
          level: heading[2].length,
          title: heading[3].replace(/[ \t]+#+[ \t]*$/, '').trimEnd(),
          lineStart,
          titleStart: lineStart + heading[1].length,
        });
      }
    }
    lineStart += raw.length + 1;
  }
  // A block that no fence closes runs to the end of the text. The empty piece after the last line feed is no line.
  if (open !== undefined) {
    if (text.endsWith('\n')) open.body.pop();
    fences.push(open.body.map((bodyLine) => `${bodyLine}\n`).join(''));
  }
  return { headings, fences, prose };
}

/**
 * The part of a text that starts at the heading of a level whose whole line is `heading`: from the text of the heading to the end of
 * the line before the next heading of its level or a higher one, the last part to the end of the text. The empty string when no
 * heading has that text, and the text of the heading alone when nothing stands under it. It throws when more than one heading of that
 * level has that text, so that a second heading with the same title is never passed over for the first.
 */
function partOf(text: string, level: number, heading: string): string {
  const { headings } = scan(text);
  const matches = (candidate: Heading): boolean =>
    candidate.level === level && candidate.title === heading;
  const at = headings.findIndex(matches);
  if (at === -1) return '';
  const count = headings.filter(matches).length;
  if (count > 1) {
    throw new Error(
      `${count} headings of level ${level} have the title "${heading}", and at most one may`,
    );
  }
  const next = headings.slice(at + 1).find((candidate) => candidate.level <= level);
  return text.slice(headings[at].titleStart, next === undefined ? text.length : next.lineStart - 1);
}

/** One heading as `headingsOf` gives it. */
export interface HeadingLine {
  /** The number of `#` signs: 2 for `## Title`. */
  readonly level: number;
  /** The text of the heading, without the `#` signs, the white space around it and a closing run of `#` signs. */
  readonly title: string;
  /** The whole line of the heading as written, with its indentation and white space, and without a carriage return. */
  readonly line: string;
}

/**
 * Every heading of a text that a markdown reader takes for one, in order, outside the fenced blocks: up to three spaces of
 * indentation, one to six `#` signs, then a space or a tab (or several) and the text, so that `  ## 1.1.0`, `##  1.1.0` and
 * `##<tab>1.1.0` are all level-two headings, and `    ## 1.1.0` (four spaces, a code block) and `##1.1.0` (no white space) are none.
 */
export const headingsOf = (text: string): HeadingLine[] =>
  scan(text).headings.map(({ level, title, lineStart }) => {
    const end = text.indexOf('\n', lineStart);
    return {
      level,
      title,
      line: text.slice(lineStart, end === -1 ? text.length : end).replace(/\r$/, ''),
    };
  });

/**
 * The text of the `## ` section whose heading line is exactly `## <heading>`, up to the line before the next heading of the second
 * level or the first. A heading that starts with the same words is another section, a line inside a fenced block is no heading, and
 * a heading on the first line of the text counts. The empty string when there is none, and an error when two headings of the second
 * level have that title, since either could be the section that is meant.
 */
export const sectionOf = (doc: string, heading: string): string => partOf(doc, 2, heading);

/**
 * The text of the `### ` subsection of `section` whose heading line is exactly `### <heading>`, up to the line before the next
 * heading of the third level or a higher one, or the empty string. An error when two headings of the third level of `section` have
 * that title.
 */
export const subsectionOf = (section: string, heading: string): string =>
  partOf(section, 3, heading);

/** The text with every run of white space made one space, so that a sentence that a document wraps over lines is one string. */
export const flat = (text: string): string => text.replace(/\s+/g, ' ');

/**
 * The body of every fenced block of a text, whatever its fence says after the backticks or tildes (`sh`, `ts-node`, `c++`,
 * `sh title="x"`): a command is as much one in a `sh` block as in a `bash` one. Each line of a body ends with a line feed, a carriage
 * return before it is dropped, and a block that no fence closes runs to the end of the text.
 */
export const fencesOf = (text: string): string[] => scan(text).fences;

/**
 * The lines of a text that stand outside its fenced blocks, joined with line feeds: the fence lines and the body of each block are
 * left out, and a block leaves one blank line where it stood, so that the paragraph before it and the one after it stay two. A
 * carriage return before a line feed is no part of a line.
 */
export const proseOf = (text: string): string => scan(text).prose.join('\n');

/** One item of a numbered list whose items start with a backticked name, as in "1. `verify-tag` resolves the tag". */
export interface NamedItem {
  readonly number: number;
  readonly name: string;
  /** The item, white space made one space: its first line and every line after it, up to the next item or the first line that starts in column 0. */
  readonly text: string;
}

/** The items of the numbered lists in a text that start with a backticked name, in order. A paragraph that starts in column 0 ends the item before it. */
export const namedItemsOf = (text: string): NamedItem[] => {
  const items: { number: number; name: string; lines: string[] }[] = [];
  let open = false;
  for (const line of text.split('\n')) {
    const head = /^(\d+)\. `([a-z-]+)`/.exec(line);
    if (head !== null) {
      items.push({ number: Number(head[1]), name: head[2], lines: [line] });
      open = true;
    } else if (open && (line === '' || /^\s/.test(line))) {
      items[items.length - 1].lines.push(line);
    } else {
      open = false;
    }
  }
  return items.map(({ number, name, lines }) => ({
    number,
    name,
    text: flat(lines.join('\n')).trim(),
  }));
};

/** The phrases that a text does not hold, in the order they are given. White space is one space in the text and in each phrase, so a wrapped line is no difference. */
export const missingPhrases = (text: string, phrases: readonly string[]): string[] => {
  const held = flat(text);
  return phrases.filter((phrase) => !held.includes(flat(phrase)));
};

/**
 * The list item of a text that starts with `opening`, its white space made one space: the line `- <opening>` in column 0 and every
 * line after it, up to the next item of the list or the next heading. A paragraph in column 0 after a blank line ends the item too,
 * and an indented line, a sub-item and a second paragraph of the item belong to it. A line inside a fenced block starts no item. It
 * throws unless exactly one item starts with the opening, so that what an entry of a changelog says is read from that entry, and a
 * sentence of another entry, an older one included, cannot stand for it.
 */
export const itemOf = (text: string, opening: string): string => {
  const lines = proseOf(text).split('\n');
  const starts = lines.flatMap((line, index) => (line.startsWith(`- ${opening}`) ? [index] : []));
  if (starts.length !== 1) {
    throw new Error(`${starts.length} list items start with "${opening}", and exactly one must`);
  }
  const item = [lines[starts[0]]];
  let blank = false;
  for (const line of lines.slice(starts[0] + 1)) {
    if (/^(?:[-*+] |#{1,6}[ \t])/.test(line)) break;
    if (blank && /^\S/.test(line)) break;
    blank = line.trim() === '';
    item.push(line);
  }
  return flat(item.join('\n')).trim();
};

/**
 * The space that ends a sentence: the one after a full stop, a question mark or an exclamation mark and after any closing brackets
 * and quotes that follow it (`." `, `.) `, the curly closing quotes), which stay with the sentence they close. A closer is close
 * punctuation, a final quote or a straight quote, which closes as well as opens. The stop of `e.g.` and `i.e.`, in either case, ends
 * no sentence, and nor does one that a closer follows (`"e.g." `).
 */
const SENTENCE_END = /(?<=[.!?][\p{Pe}\p{Pf}"']*)(?<!\b(?:e\.g|i\.e)\.[\p{Pe}\p{Pf}"']*) /iu;

/**
 * The sentences of a text, white space made one space: it is cut at the space that ends a sentence (SENTENCE_END), so that a stop
 * inside a name (`ci.yml`, `1.0.0`) ends nothing and nor does the stop of `e.g.` or `i.e.`, while a stop that closing quotes or
 * brackets follow ends one, and the closers stay with it.
 */
export const sentencesOf = (text: string): string[] => {
  const held = flat(text).trim();
  return held === '' ? [] : held.split(SENTENCE_END);
};

/** True when one sentence of the text holds every one of the phrases, so that a claim whose parts must stand together is not met by parts that stand in two sentences. */
export const inOneSentence = (text: string, phrases: readonly string[]): boolean =>
  sentencesOf(text).some((sentence) => missingPhrases(sentence, phrases).length === 0);
