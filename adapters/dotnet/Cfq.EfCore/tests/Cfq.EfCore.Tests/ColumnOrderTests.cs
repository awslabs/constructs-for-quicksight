// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

using Xunit;

namespace Cfq.EfCore.Tests;

public class ColumnOrderTests
{
    [Fact]
    public void PrimaryKeyFirstThenSortedRemainder()
    {
        var order = ColumnOrder.Canonical(new[] { "weight_kg", "sku", "id", "in_stock", "status" }, new[] { "id" });
        Assert.Equal(new[] { "id", "in_stock", "sku", "status", "weight_kg" }, order);
    }

    [Fact]
    public void CompositeKeyKeepsKeyOrder()
    {
        var order = ColumnOrder.Canonical(new[] { "b", "a", "tenant_id", "item_id" }, new[] { "tenant_id", "item_id" });
        Assert.Equal(new[] { "tenant_id", "item_id", "a", "b" }, order);
    }

    [Fact]
    public void KeyNameNotAmongNamesIsIgnored()
    {
        var order = ColumnOrder.Canonical(new[] { "b", "a" }, new[] { "ghost", "a" });
        Assert.Equal(new[] { "a", "b" }, order);
    }

    [Fact]
    public void RepeatedKeyNameKeptOnce()
    {
        var order = ColumnOrder.Canonical(new[] { "a", "b" }, new[] { "a", "a" });
        Assert.Equal(new[] { "a", "b" }, order);
    }

    [Fact]
    public void SortIsOrdinal()
    {
        // Z is 0x5A, _ is 0x5F, a is 0x61, é is U+00E9: uppercase, underscore, lowercase, non-ASCII.
        // The culture-sensitive default comparer fails this.
        var order = ColumnOrder.Canonical(new[] { "écart", "Zeta", "alpha", "_under" }, Array.Empty<string>());
        Assert.Equal(new[] { "Zeta", "_under", "alpha", "écart" }, order);
    }

    [Fact]
    public void SortIsByUtf16CodeUnitNotCodePoint()
    {
        // U+1F4E6 (the emoji) is the surrogate pair D83D DCE6 in UTF-16, so StringComparer.Ordinal
        // puts it before U+FB01 (the fi ligature, one code unit); a code-point sort (EnumerateRunes)
        // puts it after. The adapters' order is UTF-16 code units, the golden pins this pair.
        var order = ColumnOrder.Canonical(new[] { "ﬁll_pct", "📦_count", "weight_kg" }, Array.Empty<string>());
        Assert.Equal(new[] { "weight_kg", "📦_count", "ﬁll_pct" }, order);
    }
}
