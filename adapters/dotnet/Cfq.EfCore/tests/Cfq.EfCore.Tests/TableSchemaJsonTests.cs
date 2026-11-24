// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

using Cfq.Core;
using Xunit;

namespace Cfq.EfCore.Tests;

public class TableSchemaJsonTests
{
    [Fact]
    public void KeyOrderAndOptionalKeysFollowTheWireForm()
    {
        var s = new TableSchema
        {
            Name = "t",
            Columns = new IColumnSchema[]
            {
                new ColumnSchema { Name = "id", QsType = QsType.INTEGER, Nullable = false },
                new ColumnSchema { Name = "note", QsType = QsType.STRING, Nullable = true, Description = "free text" },
            },
            PrimaryKey = new[] { "id" },
            Provenance = new TableSchemaProvenance { Adapter = "cfq-efcore", Source = "A.B" },
        };
        Assert.Equal(
            "{\"name\":\"t\",\"columns\":[{\"name\":\"id\",\"qsType\":\"INTEGER\",\"nullable\":false},"
            + "{\"name\":\"note\",\"qsType\":\"STRING\",\"nullable\":true,\"description\":\"free text\"}],"
            + "\"primaryKey\":[\"id\"],\"provenance\":{\"adapter\":\"cfq-efcore\",\"source\":\"A.B\"}}",
            TableSchemaJson.Write(s));
    }

    [Fact]
    public void EmptyPrimaryKeyAndAbsentProvenanceAreOmitted()
    {
        var s = new TableSchema
        {
            Name = "v",
            Columns = new IColumnSchema[] { new ColumnSchema { Name = "x", QsType = QsType.BOOLEAN, Nullable = true } },
            PrimaryKey = Array.Empty<string>(),
        };
        Assert.Equal("{\"name\":\"v\",\"columns\":[{\"name\":\"x\",\"qsType\":\"BOOLEAN\",\"nullable\":true}]}", TableSchemaJson.Write(s));
    }

    [Fact]
    public void UnsetNullableIsWrittenAsTrue()
    {
        // The wire form: nullable is always written, and unset means nullable. A struct whose
        // Nullable is null is written as true, never as false and never omitted.
        var s = new TableSchema
        {
            Name = "u",
            Columns = new IColumnSchema[] { new ColumnSchema { Name = "x", QsType = QsType.STRING } },
        };
        Assert.Equal("{\"name\":\"u\",\"columns\":[{\"name\":\"x\",\"qsType\":\"STRING\",\"nullable\":true}]}", TableSchemaJson.Write(s));
    }

    // The golden's status description, the seven parts the golden pins in order, built from code points:
    // Lifecycle, the no-break space U+00A0, state, the form feed U+000C, the control U+001F, the line separator
    // U+2028, ACTIVE,RETIRED. The expected escapes are assembled from two halves so that no backslash-u
    // sequence sits in this source.
    private static readonly string Description =
        "Lifecycle" + char.ConvertFromUtf32(0xA0) + "state" + char.ConvertFromUtf32(0x0C) + char.ConvertFromUtf32(0x1F)
        + char.ConvertFromUtf32(0x2028) + "ACTIVE,RETIRED";
    private const string EscapedUs = "\\" + "u001f";
    private const string EscapedFf = "\\" + "f";

    [Fact]
    public void ControlCharactersUseShortFormsAndLowercaseHex()
    {
        // The one escape rule: the five short forms as themselves, every other C0 control as a backslash, u
        // and four LOWERCASE hex digits, and U+007F, the no-break space U+00A0, U+2028 and U+2029 RAW. Every
        // character is spelled by code point. UnsafeRelaxedJsonEscaping fails this on the supplementary plane
        // (the golden test) and the default encoder on every non-ASCII character; this test pins the control.
        var controls = "a\b\f\n\r\t" + char.ConvertFromUtf32(0x01) + char.ConvertFromUtf32(0x1F)
            + char.ConvertFromUtf32(0x7F) + char.ConvertFromUtf32(0xA0) + "z";
        var s = new TableSchema
        {
            Name = "c",
            Columns = new IColumnSchema[] { new ColumnSchema { Name = "x", QsType = QsType.STRING, Nullable = true, Description = controls } },
        };
        var expected = "{\"name\":\"c\",\"columns\":[{\"name\":\"x\",\"qsType\":\"STRING\",\"nullable\":true,\"description\":\"a"
            + "\\b\\f\\n\\r\\t" + "\\" + "u0001" + EscapedUs + char.ConvertFromUtf32(0x7F) + char.ConvertFromUtf32(0xA0) + "z\"}]}";
        Assert.Equal(expected, TableSchemaJson.Write(s));
    }

    [Fact]
    public void LineAndParagraphSeparatorsAreWrittenRaw()
    {
        // U+2028 and U+2029 in a name are written raw by the hand-written encoder (the Go writer needs a
        // post-pass for the same bytes).
        var name = "a" + char.ConvertFromUtf32(0x2028) + "b" + char.ConvertFromUtf32(0x2029) + "c";
        var s = new TableSchema
        {
            Name = "l",
            Columns = new IColumnSchema[] { new ColumnSchema { Name = name, QsType = QsType.STRING, Nullable = true } },
        };
        Assert.Equal("{\"name\":\"l\",\"columns\":[{\"name\":\"" + name + "\",\"qsType\":\"STRING\",\"nullable\":true}]}", TableSchemaJson.Write(s));
    }

    [Fact]
    public void NonAsciiAndHtmlCharactersAreWrittenRaw()
    {
        // The goal is "byte-for-byte compatible on the wire": the golden's non-ASCII names come out as
        // raw UTF-8 and <, > and & are left alone, the same bytes Jackson and the Go writer produce
        // (each has this same test). The default System.Text.Json encoder fails it on both counts.
        var s = new TableSchema
        {
            Name = "inventory_items",
            Columns = new IColumnSchema[]
            {
                new ColumnSchema { Name = "📦_count", QsType = QsType.INTEGER, Nullable = true },
                new ColumnSchema { Name = "ﬁll_pct", QsType = QsType.DECIMAL, Nullable = true },
                new ColumnSchema { Name = "a<b&c", QsType = QsType.STRING, Nullable = true },
            },
        };
        Assert.Equal(
            "{\"name\":\"inventory_items\",\"columns\":["
            + "{\"name\":\"📦_count\",\"qsType\":\"INTEGER\",\"nullable\":true},"
            + "{\"name\":\"ﬁll_pct\",\"qsType\":\"DECIMAL\",\"nullable\":true},"
            + "{\"name\":\"a<b&c\",\"qsType\":\"STRING\",\"nullable\":true}]}",
            TableSchemaJson.Write(s));
    }

    private static IColumnSchema Col(string name, QsType type, bool nullable, string? description = null) =>
        new ColumnSchema { Name = name, QsType = type, Nullable = nullable, Description = description };

    [Fact]
    public void HandBuiltGoldenModelMatchesTheGoldenBytes()
    {
        // The writer's bytes for the golden's model equal the golden file's bytes; the file is the compact
        // wire form with no trailing newline, and neither side is reformatted, so a newline an editor appends
        // to the file fails this test, by design. The same test exists in Java and Go with the same model. The
        // description's control character, form feed, no-break space and line separator, and the names'
        // supplementary-plane and BMP characters, fail every built-in encoder here (the surrogate pair) and
        // an escaping, uppercase-hex or six-character-form-feed writer too.
        var s = new TableSchema
        {
            Name = "inventory_items",
            Columns = new[]
            {
                Col("id", QsType.INTEGER, false),
                Col("Zone", QsType.STRING, false),
                Col("in_stock", QsType.BOOLEAN, false),
                Col("quantity_on_hand", QsType.INTEGER, false),
                Col("received_at", QsType.DATETIME, false),
                Col("sku", QsType.STRING, false),
                Col("status", QsType.STRING, false, Description),
                Col("unit_price", QsType.DECIMAL, false),
                Col("weight_kg", QsType.DECIMAL, true),
                Col("📦_count", QsType.INTEGER, true),
                Col("ﬁll_pct", QsType.DECIMAL, true),
            },
            PrimaryKey = new[] { "id" },
        };
        var golden = File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "testdata", "expected", "inventory_item.json"));
        var written = TableSchemaJson.Write(s);
        Assert.Equal(golden, written);
        Assert.Equal(written.IndexOf("\\u", StringComparison.Ordinal), written.LastIndexOf("\\u", StringComparison.Ordinal)); // the control is the only backslash-u
        Assert.Contains(EscapedUs, written);
        Assert.Contains(EscapedFf, written);
        Assert.DoesNotContain(char.ConvertFromUtf32(0x0C), written);
        Assert.Contains(char.ConvertFromUtf32(0xA0), written);
        Assert.Contains(char.ConvertFromUtf32(0x2028), written);
    }
}
