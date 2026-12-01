// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as ts from 'typescript';

/** The doc comment above the enum or interface `name` in a generated file, or undefined when the file declares none. */
export function declarationDoc(text: string, name: string): string | undefined {
  const file = ts.createSourceFile('generated.ts', text, ts.ScriptTarget.ES2022, true);
  for (const node of file.statements) {
    const named =
      (ts.isEnumDeclaration(node) || ts.isInterfaceDeclaration(node)) && node.name.text === name;
    if (!named) continue;
    const ranges = ts.getLeadingCommentRanges(text, node.getFullStart()) ?? [];
    return ranges.map((r) => text.slice(r.pos, r.end)).join('\n');
  }
  return undefined;
}

/** interface name -> [camelCase member, its type, required] in the order a generated model.ts writes them. */
export function interfaceMembers(text: string): Map<string, [string, string, boolean][]> {
  const file = ts.createSourceFile('model.ts', text, ts.ScriptTarget.ES2022, true);
  const out = new Map<string, [string, string, boolean][]>();
  for (const node of file.statements) {
    if (!ts.isInterfaceDeclaration(node)) continue;
    out.set(
      node.name.text,
      node.members
        .filter(ts.isPropertySignature)
        .map((m): [string, string, boolean] => [
          m.name.getText(file),
          m.type?.getText(file) ?? '',
          m.questionToken === undefined,
        ]),
    );
  }
  return out;
}
