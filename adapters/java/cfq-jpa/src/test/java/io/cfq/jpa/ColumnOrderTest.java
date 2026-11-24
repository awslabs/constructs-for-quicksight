// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

package io.cfq.jpa;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;

class ColumnOrderTest {
  @Test
  void primaryKeyFirstThenSortedRemainder() {
    List<String> order =
        ColumnOrder.canonical(
            Set.of("weight_kg", "sku", "id", "in_stock", "status"), List.of("id"));
    assertEquals(List.of("id", "in_stock", "sku", "status", "weight_kg"), order);
  }

  @Test
  void compositeKeyKeepsKeyOrder() {
    List<String> order =
        ColumnOrder.canonical(Set.of("b", "a", "tenant_id", "item_id"), List.of("tenant_id", "item_id"));
    assertEquals(List.of("tenant_id", "item_id", "a", "b"), order);
  }

  @Test
  void keyNameNotAmongNamesIsIgnored() {
    assertEquals(List.of("a", "b"), ColumnOrder.canonical(Set.of("b", "a"), List.of("ghost", "a")));
  }

  @Test
  void repeatedKeyNameKeptOnce() {
    assertEquals(List.of("a", "b"), ColumnOrder.canonical(Set.of("a", "b"), List.of("a", "a")));
  }

  @Test
  void sortIsOrdinalNotLocale() {
    // Z is 0x5A, _ is 0x5F, a is 0x61, é is U+00E9: uppercase, underscore, lowercase, non-ASCII.
    // A Collator or a case-folding sort fails this.
    List<String> order = ColumnOrder.canonical(Set.of("écart", "Zeta", "alpha", "_under"), List.of());
    assertEquals(List.of("Zeta", "_under", "alpha", "écart"), order);
  }

  @Test
  void sortIsByUtf16CodeUnitNotCodePoint() {
    // U+1F4E6 (the emoji) is the surrogate pair D83D DCE6 in UTF-16, so String.compareTo puts it
    // before U+FB01 (the fi ligature, one code unit FB01); a code-point sort (codePoints()) puts it
    // after. The order is UTF-16 code units, and the shared golden pins this pair.
    List<String> order = ColumnOrder.canonical(Set.of("ﬁll_pct", "📦_count", "weight_kg"), List.of());
    assertEquals(List.of("weight_kg", "📦_count", "ﬁll_pct"), order);
  }
}
