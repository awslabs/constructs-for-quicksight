// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { pointer } from '../pointer';

export interface GridElement {
  ElementId?: string;
  ElementType?: string;
  ColumnIndex?: number;
  ColumnSpan?: number;
  RowIndex?: number;
  RowSpan?: number;
}

/** The object behind `x`, or undefined when `x` is not a plain object. */
export function asRecord(x: unknown): { [key: string]: unknown } | undefined {
  return x !== null && typeof x === 'object' && !Array.isArray(x)
    ? (x as { [key: string]: unknown })
    : undefined;
}

/** The items of `x`, or an empty list when `x` is not an array. */
export function asArray(x: unknown): unknown[] {
  return Array.isArray(x) ? x : [];
}

const text = (x: unknown) => (typeof x === 'string' ? x : undefined);
const num = (x: unknown) => (typeof x === 'number' ? x : undefined);

/** One grid element with each member kept only when it has the type the schema gives it; SCHEMA-001 reports the rest. */
function readElement(raw: Record<string, unknown>): GridElement {
  return {
    ElementId: text(raw.ElementId),
    ElementType: text(raw.ElementType),
    ColumnIndex: num(raw.ColumnIndex),
    ColumnSpan: num(raw.ColumnSpan),
    RowIndex: num(raw.RowIndex),
    RowSpan: num(raw.RowSpan),
  };
}

function readElements(
  grid: { [key: string]: unknown },
  base: string,
): Array<{ el: GridElement; path: string }> {
  const out: Array<{ el: GridElement; path: string }> = [];
  asArray(grid.Elements).forEach((raw, i) => {
    const record = asRecord(raw);
    if (record) out.push({ el: readElement(record), path: base + pointer(i) });
  });
  return out;
}

/** The kind of a sheet's first layout ('GridLayout', 'FreeFormLayout', 'SectionBasedLayout'), or undefined when it has none. */
export function layoutKind(sheet: unknown): string | undefined {
  const config = asRecord(asRecord(asArray(asRecord(sheet)?.Layouts)[0])?.Configuration);
  return config ? Object.keys(config)[0] : undefined;
}

/** The GridLayout elements of a sheet's first layout with their pointers, or undefined when the layout is not a grid. */
export function gridElements(
  sheet: unknown,
  sheetPath: string,
): Array<{ el: GridElement; path: string }> | undefined {
  const config = asRecord(asRecord(asArray(asRecord(sheet)?.Layouts)[0])?.Configuration);
  const grid = asRecord(config?.GridLayout);
  if (!grid) return undefined;
  return readElements(
    grid,
    sheetPath + pointer('Layouts', 0, 'Configuration', 'GridLayout', 'Elements'),
  );
}

/** The elements of every sheet-control grid on a sheet with their pointers. */
export function controlGridElements(
  sheet: unknown,
  sheetPath: string,
): Array<{ el: GridElement; path: string }> {
  const out: Array<{ el: GridElement; path: string }> = [];
  asArray(asRecord(sheet)?.SheetControlLayouts).forEach((layout, s) => {
    const grid = asRecord(asRecord(asRecord(layout)?.Configuration)?.GridLayout);
    if (!grid) return;
    const base =
      sheetPath + pointer('SheetControlLayouts', s, 'Configuration', 'GridLayout', 'Elements');
    out.push(...readElements(grid, base));
  });
  return out;
}

export function sheets(definition: {
  [key: string]: unknown;
}): Array<{ sheet: unknown; path: string }> {
  return asArray(definition.Sheets).map((sheet, i) => ({ sheet, path: pointer('Sheets', i) }));
}

export function sheetLabel(sheet: unknown): string {
  const record = asRecord(sheet);
  return text(record?.SheetId) ?? text(record?.Name) ?? '?';
}
