// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Ordinal comparison by UTF-16 code unit, ascending: the `<` operator's native order, which is also
 * the order of Java's `String.compareTo` and .NET's `StringComparer.Ordinal`. Not `localeCompare`,
 * which folds case and accents, and not a code-point compare, which puts a supplementary-plane
 * character after a BMP character above the surrogate range where code units put it before. Named
 * here so the comparator is a decision, not a default.
 */
function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The canonical column order: primary key columns first, in key order, then every other column
 * sorted by name, ordinal, by UTF-16 code unit, ascending (`Zeta` before `alpha`; no locale, no
 * case folding). A key name that is not among `names` is ignored; a repeated key name is kept once.
 */
export function canonicalOrder(names: readonly string[], primaryKey: readonly string[]): string[] {
  const present = new Set(names);
  const keyed = new Set<string>();
  const key: string[] = [];
  for (const k of primaryKey) {
    if (present.has(k) && !keyed.has(k)) {
      keyed.add(k);
      key.push(k);
    }
  }
  const rest = names.filter((n) => !keyed.has(n)).sort(compareCodeUnits);
  return [...key, ...rest];
}
