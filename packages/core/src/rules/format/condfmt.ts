// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/* eslint-disable @typescript-eslint/no-explicit-any -- jsii map of any */
import { pointer } from '../pointer';
import { findKey, keyCount } from '../walk';

export interface CondFmtVisual {
  kind: string;
  body: any;
  path: string;
  sheetName: string;
  expressions: Array<{ expression: string; path: string }>;
}

/** Every visual with a ConditionalFormatting member, with its expressions and their pointers. */
export function visualsWithConditionalFormatting(definition: any): CondFmtVisual[] {
  const out: CondFmtVisual[] = [];
  ((definition.Sheets ?? []) as any[]).forEach((sheet, s) => {
    ((sheet.Visuals ?? []) as any[]).forEach((wrapper, v) => {
      const first = Object.entries(wrapper ?? {})[0];
      if (!first) return;
      const [kind, body] = first;
      if (!body || typeof body !== 'object' || !('ConditionalFormatting' in body)) return;
      const base = pointer('Sheets', s, 'Visuals', v, kind);
      const expressions = findKey(body.ConditionalFormatting, 'Expression')
        .filter((e) => typeof e.value === 'string')
        .map((e) => ({
          expression: e.value as string,
          path: base + pointer('ConditionalFormatting') + e.path,
        }));
      out.push({
        kind,
        body,
        path: base,
        sheetName: sheet.Name ?? sheet.SheetId ?? '?',
        expressions,
      });
    });
  });
  return out;
}

/**
 * A finding message when the walk read less than the definition holds: fewer visuals than
 * ConditionalFormatting keys, or fewer expressions inside the visuals it did read than Expression keys
 * (letter case ignored, so a spelling `findKey` cannot match still counts as present).
 */
export function unreadCondFmt(definition: any, visuals: CondFmtVisual[]): string | undefined {
  const present = keyCount(definition, 'ConditionalFormatting');
  if (visuals.length < present) {
    return `examined ${visuals.length} of ${present} visuals with conditional formatting; the rest are in a shape this rule does not read`;
  }
  const expected = visuals.reduce(
    (sum, v) => sum + keyCount(v.body.ConditionalFormatting, 'Expression'),
    0,
  );
  const read = visuals.reduce((sum, v) => sum + v.expressions.length, 0);
  return read < expected
    ? `read ${read} of ${expected} conditional-format expressions; the rest are in a shape this rule does not read`
    : undefined;
}

export const datasetIdentifiers = (node: unknown): Set<string> =>
  new Set(
    findKey(node, 'DataSetIdentifier')
      .map((e) => e.value)
      .filter((v): v is string => typeof v === 'string'),
  );
