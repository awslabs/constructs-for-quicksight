// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Readers of the markdown documents that the release tests hold to the workflow: RELEASE.md, docs/install.md and the changelog.
// They cut a document into the part a claim is made in, so that a test reads the section it is about and nothing else.

/** The text of the `## ` section that starts with `heading`, up to the next `## ` heading. The empty string when there is none. */
export const sectionOf = (doc: string, heading: string): string => {
  const start = doc.indexOf(`\n## ${heading}`);
  if (start === -1) return '';
  const rest = doc.slice(start + 4);
  const next = rest.indexOf('\n## ');
  return next === -1 ? rest : rest.slice(0, next);
};

/** The text of the `### ` subsection of `section` that starts with `heading`, up to the next `### ` heading, or the empty string. */
export const subsectionOf = (section: string, heading: string): string => {
  const start = section.indexOf(`\n### ${heading}\n`);
  if (start === -1) return '';
  const rest = section.slice(start + 5);
  const next = rest.indexOf('\n### ');
  return next === -1 ? rest : rest.slice(0, next);
};

/** The text with every run of white space made one space, so that a sentence that a document wraps over lines is one string. */
export const flat = (text: string): string => text.replace(/\s+/g, ' ');

/** The body of every fenced block of a text, whatever language the fence names: a command is as much one in a `sh` block as in a `bash` one. */
export const fencesOf = (text: string): string[] =>
  [...text.matchAll(/```[\w-]*\n([\s\S]*?)```/g)].map((match) => match[1]);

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
