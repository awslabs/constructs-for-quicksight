// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

package io.cfq.jpa;

import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * The canonical column order every adapter uses: primary key columns first, in key order, then every
 * other column sorted by name, ordinal, by UTF-16 code unit, ascending. The comparator is
 * String.compareTo, named here rather than left to a default: it compares UTF-16 code units (the same
 * order .NET's StringComparer.Ordinal and JavaScript's < produce), and it never folds case or consults
 * a locale (a Collator would). It is not code-point order: a supplementary-plane character (a
 * surrogate pair, D800 to DFFF) sorts before a BMP character above E000, which is why the golden
 * carries an emoji column and a ligature column. The JPA metamodel hands attributes back as a Set, so
 * without this rule the wire JSON would differ between runs and between languages. A key name that is not
 * among the names is ignored and a repeated key name is kept once, the contract adapters/README.md states.
 */
final class ColumnOrder {
  private ColumnOrder() {}

  static List<String> canonical(Collection<String> names, List<String> primaryKey) {
    Set<String> present = new HashSet<>(names);
    LinkedHashSet<String> out = new LinkedHashSet<>();
    for (String k : primaryKey) {
      if (present.contains(k)) { // a key name not among names is ignored; a repeated one is kept once
        out.add(k);
      }
    }
    List<String> rest = new ArrayList<>();
    for (String n : names) {
      if (!out.contains(n)) {
        rest.add(n);
      }
    }
    rest.sort(String::compareTo); // ordinal, by UTF-16 code unit; never a Collator, never codePoints()
    out.addAll(rest);
    return new ArrayList<>(out);
  }
}
