// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

namespace Cfq.EfCore;

/// <summary>
/// The canonical column order every adapter uses: primary key columns first, in key order, then every
/// other column sorted by name, ordinal, by UTF-16 code unit, ascending. The comparer is
/// StringComparer.Ordinal, named here on purpose: List.Sort() with no comparer and OrderBy with no
/// comparer are culture-sensitive and would ignore case or accents. Ordinal compares UTF-16 code units,
/// which is the adapters' order (the same order Java's String.compareTo and JavaScript's &lt; produce);
/// it is not code-point order (string.EnumerateRunes() would be): a surrogate pair sorts before a BMP
/// character above U+E000, which the golden's emoji and ligature columns pin. EF Core orders
/// properties itself (key first, then by name), which happens to agree, but the rule is applied
/// explicitly so the wire JSON never depends on it. A key name that is not among the names is ignored and a
/// repeated key name is kept once, the contract adapters/README.md states.
/// </summary>
internal static class ColumnOrder
{
    public static List<string> Canonical(IEnumerable<string> names, IReadOnlyList<string> primaryKey)
    {
        var all = names.ToList();
        var present = new HashSet<string>(all, StringComparer.Ordinal);
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var result = new List<string>();
        foreach (var k in primaryKey)
        {
            // A key name that is not among names is ignored; a repeated key name is kept once.
            if (present.Contains(k) && seen.Add(k))
            {
                result.Add(k);
            }
        }
        var rest = all.Where(n => !seen.Contains(n)).ToList();
        rest.Sort(StringComparer.Ordinal); // never the culture-sensitive default
        result.AddRange(rest);
        return result;
    }
}
