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
