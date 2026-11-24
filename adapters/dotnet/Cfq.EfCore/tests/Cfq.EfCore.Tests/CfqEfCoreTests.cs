// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

using System.Text.Json.Nodes;
using Cfq.Core;
using Cfq.EfCore.Tests.Fixtures;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata;
using Xunit;

namespace Cfq.EfCore.Tests;

/// <summary>
/// A fact that is skipped when the runtime runs in globalization-invariant mode
/// (DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1), where constructing a named culture such as en-US throws.
/// </summary>
public sealed class CultureDataFactAttribute : FactAttribute
{
    public CultureDataFactAttribute()
    {
        var invariant = AppContext.TryGetSwitch("System.Globalization.Invariant", out var on) && on;
        var env = Environment.GetEnvironmentVariable("DOTNET_SYSTEM_GLOBALIZATION_INVARIANT");
        if (invariant || env == "1" || string.Equals(env, "true", StringComparison.OrdinalIgnoreCase))
        {
            Skip = "culture data is not available in globalization-invariant mode";
        }
    }
}

public class CfqEfCoreTests
{
    private static readonly IModel Model = FixtureModel.Build();

    private static JsonNode Golden() =>
        JsonNode.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "testdata", "expected", "inventory_item.json")))!;

    private static JsonNode WithoutProvenance(string json)
    {
        var node = JsonNode.Parse(json)!.AsObject();
        node.Remove("provenance");
        return node;
    }

    private static Dictionary<string, IColumnSchema> ByName(ITableSchema s) =>
        s.Columns.ToDictionary(c => c.Name, c => c, StringComparer.Ordinal);

    [Fact]
    public void InventoryItemMatchesTheSharedGolden()
    {
        var schema = CfqEfCore.TableSchema(FixtureModel.Entity<InventoryItem>(Model));
        Assert.True(JsonNode.DeepEquals(Golden(), WithoutProvenance(CfqEfCore.ToJson(schema))),
            CfqEfCore.ToJson(schema));
    }

    [Fact]
    public void ProvenanceNamesAdapterAndClrType()
    {
        var schema = CfqEfCore.TableSchema(FixtureModel.Entity<InventoryItem>(Model));
        Assert.Equal("cfq-efcore", schema.Provenance!.Adapter);
        Assert.Equal("Cfq.EfCore.Tests.Fixtures.InventoryItem", schema.Provenance.Source);
    }

    [Fact]
    public void ColumnsAreInCanonicalOrder()
    {
        // Zone (capital Z) sorts right after the primary key; 📦_count (UTF-16 D83D DCE6) sorts second
        // to last and ﬁll_pct (FB01) last under StringComparer.Ordinal. The culture-sensitive default
        // comparer moves Zone; a code-point sort (EnumerateRunes) swaps the last two.
        var schema = CfqEfCore.TableSchema(FixtureModel.Entity<InventoryItem>(Model));
        Assert.Equal(
            "id,Zone,in_stock,quantity_on_hand,received_at,sku,status,unit_price,weight_kg,📦_count,ﬁll_pct",
            string.Join(",", schema.Columns.Select(c => c.Name)));
    }

    [Fact]
    public void ColumnNamesAreStorageNamesNotPropertyNames()
    {
        // The property is FillPct; the column EF resolved is ﬁll_pct: adapters emit the storage name.
        var names = CfqEfCore.TableSchema(FixtureModel.Entity<InventoryItem>(Model)).Columns.Select(c => c.Name).ToHashSet(StringComparer.Ordinal);
        Assert.Contains("ﬁll_pct", names);
        Assert.Contains("📦_count", names);
        Assert.DoesNotContain("FillPct", names);
        Assert.DoesNotContain("BoxCount", names);
    }

    [Fact]
    public void HasColumnTypeKeepsClrMapping()
    {
        var schema = CfqEfCore.TableSchema(FixtureModel.Entity<InventoryItem>(Model));
        Assert.Equal(QsType.DECIMAL, ByName(schema)["unit_price"].QsType);
    }

    [Fact]
    public void ByteArrayIsRefusedFirstInCanonicalOrder()
    {
        var e = Assert.Throws<UnmappedColumnTypeException>(
            () => CfqEfCore.TableSchema(FixtureModel.Entity<Attachment>(Model)));
        Assert.Equal("attachments", e.Table);
        Assert.Equal("content", e.Column);
        Assert.StartsWith("System.Byte[] (", e.SourceType);
    }

    [Fact]
    public void GuidMapsToStringAsTheDocumentedException()
    {
        // With content overridden, nothing refuses: external_ref is a Guid and maps to STRING on its own.
        var schema = CfqEfCore.TableSchema(
            FixtureModel.Entity<Attachment>(Model),
            new Dictionary<string, QsType> { ["content"] = QsType.STRING });
        Assert.Equal(QsType.STRING, ByName(schema)["external_ref"].QsType);
        Assert.False(ByName(schema)["external_ref"].Nullable);
    }

    [Fact]
    public void OverridesAreKeyedByTheStorageName()
    {
        // The property is RawContent, the column is content. An override keyed by the property name names
        // no column of the table and is REFUSED before any column is mapped; one keyed by the storage name
        // clears the type refusal.
        var byProperty = Assert.Throws<ArgumentException>(
            () => CfqEfCore.TableSchema(
                FixtureModel.Entity<Attachment>(Model),
                new Dictionary<string, QsType> { ["RawContent"] = QsType.STRING }));
        Assert.Equal("overrides name columns that are not in table \"attachments\": RawContent", byProperty.Message);
        var schema = CfqEfCore.TableSchema(
            FixtureModel.Entity<Attachment>(Model),
            new Dictionary<string, QsType> { ["content"] = QsType.STRING });
        Assert.Equal(QsType.STRING, ByName(schema)["content"].QsType);
    }

    [Fact]
    public void UnknownOverrideKeyIsRefused()
    {
        // Every unknown key, comma-separated, in canonical (UTF-16 code-unit, Ordinal) order whatever the
        // dictionary's enumeration order ('B' 0x42 sorts before 'z' 0x7A); a known key (sku) is not listed.
        var want = "overrides name columns that are not in table \"inventory_items\": BoxCount, zzz";
        var e = Assert.Throws<ArgumentException>(
            () => CfqEfCore.TableSchema(
                FixtureModel.Entity<InventoryItem>(Model),
                new Dictionary<string, QsType> { ["sku"] = QsType.STRING, ["zzz"] = QsType.STRING, ["BoxCount"] = QsType.INTEGER }));
        Assert.Equal(want, e.Message);
        var immutable = System.Collections.Immutable.ImmutableDictionary.CreateRange(
            StringComparer.Ordinal,
            new[]
            {
                new KeyValuePair<string, QsType>("sku", QsType.STRING),
                new KeyValuePair<string, QsType>("zzz", QsType.STRING),
                new KeyValuePair<string, QsType>("BoxCount", QsType.INTEGER),
            });
        var e2 = Assert.Throws<ArgumentException>(
            () => CfqEfCore.TableSchema(FixtureModel.Entity<InventoryItem>(Model), immutable));
        Assert.Equal(want, e2.Message);
        // A Dictionary that has had a key removed reuses the slot, so its enumeration order is not insertion order.
        var recycled = new Dictionary<string, QsType>
        {
            ["zzz"] = QsType.STRING, ["BoxCount"] = QsType.INTEGER, ["BoxCount2"] = QsType.INTEGER,
        };
        recycled.Remove("zzz");
        recycled["zzz"] = QsType.STRING;
        var e3 = Assert.Throws<ArgumentException>(
            () => CfqEfCore.TableSchema(FixtureModel.Entity<InventoryItem>(Model), recycled));
        Assert.Equal("overrides name columns that are not in table \"inventory_items\": BoxCount, BoxCount2, zzz", e3.Message);
    }

    [CultureDataFact]
    public void UnknownKeysAreListedInOrdinalOrderUnderACultureThatOrdersThemDifferently()
    {
        // 'a', 'B', 'c': UTF-16 code-unit order is B (0x42), a (0x61), c (0x63); a culture comparer reads
        // a, B, c. The current culture is en-US for the call, so a bare OrderBy(k => k) in either refusal
        // (columns or tables) lists a, B, c and fails here.
        var previous = System.Globalization.CultureInfo.CurrentCulture;
        System.Globalization.CultureInfo.CurrentCulture = new System.Globalization.CultureInfo("en-US");
        try
        {
            var columns = Assert.Throws<ArgumentException>(
                () => CfqEfCore.TableSchema(
                    FixtureModel.Entity<InventoryItem>(Model),
                    new Dictionary<string, QsType> { ["c"] = QsType.STRING, ["a"] = QsType.STRING, ["B"] = QsType.STRING }));
            Assert.Equal("overrides name columns that are not in table \"inventory_items\": B, a, c", columns.Message);

            var none = new Dictionary<string, QsType>();
            var mb = Microsoft.EntityFrameworkCore.Metadata.Conventions.SqlServerConventionSetBuilder.CreateModelBuilder();
            mb.Entity<Ticket>(e => { e.ToTable("tickets"); e.HasKey(x => x.Id); });
            var tables = Assert.Throws<ArgumentException>(
                () => CfqEfCore.FromModel(
                    FixtureModel.Finalize(mb),
                    new Dictionary<string, IReadOnlyDictionary<string, QsType>> { ["c"] = none, ["a"] = none, ["B"] = none }));
            Assert.Equal("overrides name tables that are not in the model: B, a, c", tables.Message);
        }
        finally
        {
            System.Globalization.CultureInfo.CurrentCulture = previous;
        }
    }

    [Fact]
    public void PrimitiveCollectionIsJsonAndJsonColumnTypeOnAStringIsString()
    {
        // The ORM itself types a primitive collection as a JSON column: JSON. JSON spelled only as store type
        // text on a string property stays STRING (the language type decides; the override is the route).
        var model = FixtureModel.BuildDocument();
        var schema = CfqEfCore.TableSchema(FixtureModel.Entity<Document>(model));
        Assert.Equal(QsType.JSON, ByName(schema)["tags"].QsType);
        Assert.Equal(QsType.STRING, ByName(schema)["notes"].QsType);
        Assert.Equal(QsType.INTEGER, ByName(schema)["id"].QsType);
    }

    [Fact]
    public void NativeArrayPrimitiveCollectionUnderNpgsqlIsRefusedAndTheOverrideWins()
    {
        // Npgsql stores a List of int as a native integer[] column, not as JSON text: the adapter refuses it
        // and names the column type, and the overrides map is the route.
        var model = FixtureModel.BuildNpgsqlDocument();
        var entity = FixtureModel.Entity<Document>(model);
        var e = Assert.Throws<UnmappedColumnTypeException>(() => CfqEfCore.TableSchema(entity));
        Assert.Equal("tags", e.Column);
        Assert.Contains("[]", e.SourceType);
        Assert.Contains("overrides", e.SourceType);
        var schema = CfqEfCore.TableSchema(entity, new Dictionary<string, QsType> { ["tags"] = QsType.JSON });
        Assert.Equal(QsType.JSON, ByName(schema)["tags"].QsType);
    }

    private static IModel SchemaModel(string? defaultSchema, string? salesSchema, string? archiveSchema)
    {
        var mb = Microsoft.EntityFrameworkCore.Metadata.Conventions.SqlServerConventionSetBuilder.CreateModelBuilder();
        if (defaultSchema is not null)
        {
            mb.HasDefaultSchema(defaultSchema);
        }
        mb.Entity<SalesOrder>(e =>
        {
            e.ToTable("orders", salesSchema);
            e.HasKey(x => x.Id);
        });
        if (archiveSchema is not null)
        {
            mb.Entity<ArchiveOrder>(e =>
            {
                e.ToTable("orders", archiveSchema);
                e.HasKey(x => x.Id);
            });
        }
        return FixtureModel.Finalize(mb);
    }

    [Fact]
    public void OverrideKeysAreSchemaQualifiedInFromModel()
    {
        var model = SchemaModel(null, "sales", "archive");
        var keyed = new Dictionary<string, IReadOnlyDictionary<string, QsType>>
        {
            ["sales.orders"] = new Dictionary<string, QsType> { ["Total"] = QsType.STRING },
        };
        var result = CfqEfCore.FromModel(model, keyed);
        Assert.Equal(2, result.Count);
        var sales = result.Single(s => s.Provenance!.Source == typeof(SalesOrder).FullName);
        var archive = result.Single(s => s.Provenance!.Source == typeof(ArchiveOrder).FullName);
        Assert.Equal(QsType.STRING, ByName(sales)["Total"].QsType);
        Assert.Equal(QsType.DECIMAL, ByName(archive)["Total"].QsType);
        Assert.Equal("orders", sales.Name);

        var bare = new Dictionary<string, IReadOnlyDictionary<string, QsType>>
        {
            ["orders"] = new Dictionary<string, QsType> { ["Total"] = QsType.STRING },
        };
        var e = Assert.Throws<ArgumentException>(() => CfqEfCore.FromModel(model, bare));
        Assert.Equal("overrides name tables that are not in the model: orders", e.Message);
    }

    [Fact]
    public void DefaultSchemaIsPartOfTheFromModelKey()
    {
        var model = SchemaModel("sales", null, null);
        var qualified = new Dictionary<string, IReadOnlyDictionary<string, QsType>>
        {
            ["sales.orders"] = new Dictionary<string, QsType> { ["Total"] = QsType.STRING },
        };
        var result = CfqEfCore.FromModel(model, qualified);
        Assert.Equal(QsType.STRING, ByName(result.Single())["Total"].QsType);
        var bare = new Dictionary<string, IReadOnlyDictionary<string, QsType>>
        {
            ["orders"] = new Dictionary<string, QsType> { ["Total"] = QsType.STRING },
        };
        // A bare key is refused for a table in the model's default schema: the key is sales.orders only.
        var refused = Assert.Throws<ArgumentException>(() => CfqEfCore.FromModel(model, bare));
        Assert.Equal("overrides name tables that are not in the model: orders", refused.Message);
        var ghost = new Dictionary<string, IReadOnlyDictionary<string, QsType>>
        {
            ["ghost"] = new Dictionary<string, QsType> { ["Total"] = QsType.STRING },
        };
        var e = Assert.Throws<ArgumentException>(() => CfqEfCore.FromModel(model, ghost));
        Assert.Equal("overrides name tables that are not in the model: ghost", e.Message);
    }

    [Fact]
    public void MapNamingOneTableUnderTwoSpellingsIsRefused()
    {
        // Default schema sales: SalesOrder is sales.orders only; the bare spelling is an unknown key.
        var model = SchemaModel("sales", null, "archive");
        var both = new Dictionary<string, IReadOnlyDictionary<string, QsType>>
        {
            ["orders"] = new Dictionary<string, QsType> { ["Total"] = QsType.INTEGER },
            ["sales.orders"] = new Dictionary<string, QsType> { ["Total"] = QsType.STRING },
        };
        var e = Assert.Throws<ArgumentException>(() => CfqEfCore.FromModel(model, both));
        Assert.Equal("overrides name tables that are not in the model: orders", e.Message);
        var qualifiedOnly = new Dictionary<string, IReadOnlyDictionary<string, QsType>>
        {
            ["sales.orders"] = new Dictionary<string, QsType> { ["Total"] = QsType.STRING },
        };
        var result = CfqEfCore.FromModel(model, qualifiedOnly);
        Assert.Equal(QsType.STRING, ByName(result.Single(s => s.Provenance!.Source == typeof(SalesOrder).FullName))["Total"].QsType);
        Assert.Equal(QsType.DECIMAL, ByName(result.Single(s => s.Provenance!.Source == typeof(ArchiveOrder).FullName))["Total"].QsType);
    }

    [Fact]
    public void ComplexTypeIsRefused()
    {
        // EF Core 8 complex types are neither properties nor navigations of the owner, so without the
        // GetComplexProperties() check their columns would vanish silently.
        var e = Assert.Throws<UnmappedColumnTypeException>(
            () => CfqEfCore.TableSchema(FixtureModel.Entity<Parcel>(Model)));
        Assert.Equal("parcels", e.Table);
        Assert.Equal("Dims", e.Column);
        Assert.Equal("complex type Cfq.EfCore.Tests.Fixtures.Dims", e.SourceType);
    }

    [Fact]
    public void TableSplitAcrossEntityTypesIsRefused()
    {
        // Two non-owned entity types on one table: each schema would carry a partial column list.
        var order = Assert.Throws<UnmappedColumnTypeException>(
            () => CfqEfCore.TableSchema(FixtureModel.Entity<Order>(Model)));
        Assert.Equal("orders", order.Table);
        Assert.Equal("Order", order.Column);
        Assert.Equal("table split with OrderDetails", order.SourceType);
        var details = Assert.Throws<UnmappedColumnTypeException>(
            () => CfqEfCore.TableSchema(FixtureModel.Entity<OrderDetails>(Model)));
        Assert.Equal("table split with Order", details.SourceType);
    }

    [Fact]
    public void OverridesResolveEveryRefusal()
    {
        var schema = CfqEfCore.TableSchema(
            FixtureModel.Entity<Attachment>(Model),
            new Dictionary<string, QsType> { ["content"] = QsType.STRING });
        Assert.Equal(new[] { "id", "content", "external_ref" }, schema.Columns.Select(c => c.Name).ToArray());
        Assert.Equal(QsType.STRING, ByName(schema)["content"].QsType);
    }

    [Fact]
    public void EnumStoredAsIntIsInteger()
    {
        var schema = CfqEfCore.TableSchema(FixtureModel.Entity<Ticket>(Model));
        Assert.Equal(QsType.INTEGER, ByName(schema)["priority"].QsType);
    }

    [Fact]
    public void NullableReferenceStringIsNullable()
    {
        var schema = CfqEfCore.TableSchema(FixtureModel.Entity<Ticket>(Model));
        Assert.True(ByName(schema)["notes"].Nullable);
        Assert.Equal(QsType.STRING, ByName(schema)["notes"].QsType);
    }

    [Fact]
    public void OwnedTypeIsRefused()
    {
        var e = Assert.Throws<UnmappedColumnTypeException>(
            () => CfqEfCore.TableSchema(FixtureModel.Entity<Warehouse>(Model)));
        Assert.Equal("warehouses", e.Table);
        Assert.Equal("Location", e.Column);
        Assert.Equal("owned type Cfq.EfCore.Tests.Fixtures.Address", e.SourceType);
    }

    [Fact]
    public void DerivedTypeIsRefused()
    {
        var truck = Assert.Throws<UnmappedColumnTypeException>(
            () => CfqEfCore.TableSchema(FixtureModel.Entity<Truck>(Model)));
        Assert.Equal("inheritance hierarchy", truck.SourceType);
        var vehicle = Assert.Throws<UnmappedColumnTypeException>(
            () => CfqEfCore.TableSchema(FixtureModel.Entity<Vehicle>(Model)));
        Assert.Equal("vehicles", vehicle.Table);
        Assert.Equal("inheritance hierarchy", vehicle.SourceType);
    }

    [Fact]
    public void TimeOfDayColumnsAreRefused()
    {
        // QuickSight has no time-of-day type and no measurement says how a time-only column declared
        // DATETIME ingests, so TimeOnly and TimeSpan (stored as time) are refused with the store type in
        // the source type; the store type word time is the one DDL spelling read for this purpose and fires
        // before the CLR table on elapsed. The overrides dictionary is the remedy. Canonical order: id,
        // elapsed, opens_at.
        var first = Assert.Throws<UnmappedColumnTypeException>(
            () => CfqEfCore.TableSchema(FixtureModel.Entity<Clock>(Model)));
        Assert.Equal("clocks", first.Table);
        Assert.Equal("elapsed", first.Column);
        Assert.Equal("System.TimeSpan (time)", first.SourceType);
        var second = Assert.Throws<UnmappedColumnTypeException>(
            () => CfqEfCore.TableSchema(
                FixtureModel.Entity<Clock>(Model),
                new Dictionary<string, QsType> { ["elapsed"] = QsType.STRING }));
        Assert.Equal("opens_at", second.Column);
        Assert.StartsWith("System.TimeOnly (time", second.SourceType);
        var schema = CfqEfCore.TableSchema(
            FixtureModel.Entity<Clock>(Model),
            new Dictionary<string, QsType> { ["elapsed"] = QsType.STRING, ["opens_at"] = QsType.DATETIME });
        Assert.Equal(new[] { "id", "elapsed", "opens_at" }, schema.Columns.Select(c => c.Name).ToArray());
    }

    [Fact]
    public void LineOrParagraphSeparatorInAColumnNameIsWrittenRaw()
    {
        // No column name is refused: a name holding U+2028 is emitted like any other, and the writer (the
        // hand-written encoder) writes the character raw, never as a backslash-u escape.
        var name = "a" + char.ConvertFromUtf32(0x2028) + "b";
        var schema = CfqEfCore.TableSchema(FixtureModel.Entity<Separated>(Model));
        Assert.Equal(new[] { "id", name }, schema.Columns.Select(c => c.Name).ToArray());
        var json = CfqEfCore.ToJson(schema);
        Assert.Contains("\"name\":\"" + name + "\"", json);
        Assert.DoesNotContain("\\" + "u2028", json);
    }

    [Fact]
    public void UnsignedBigintSpellingIsRefused()
    {
        // HasColumnType("bigint unsigned") on a long the CLR table maps marks an unsigned 64-bit storage type,
        // refused with the store type in the source type before the CLR table is consulted; the override
        // (DECIMAL for a column the user knows fits) is the remedy and total, a plain long, is INTEGER. The
        // fixture has its own model (FixtureModel.BuildMeter) in case the provider refuses the store type.
        var model = FixtureModel.BuildMeter();
        var e = Assert.Throws<UnmappedColumnTypeException>(
            () => CfqEfCore.TableSchema(FixtureModel.Entity<Meter>(model)));
        Assert.Equal("meters", e.Table);
        Assert.Equal("reading", e.Column);
        Assert.Equal("System.Int64 (bigint unsigned)", e.SourceType);
        var schema = CfqEfCore.TableSchema(
            FixtureModel.Entity<Meter>(model),
            new Dictionary<string, QsType> { ["reading"] = QsType.DECIMAL });
        Assert.Equal(QsType.DECIMAL, ByName(schema)["reading"].QsType);
        Assert.Equal(QsType.INTEGER, ByName(schema)["total"].QsType);
    }

    // HasColumnType("serial") is judged by the DIALECT HINT, the provider name the CALLER passes from
    // DbContext.Database.ProviderName, normalized to the closed allowlist first. One case per verdict and one
    // for the empty string: no provider is no dialect known and REFUSES (the fail-closed side); the empty
    // string is no hint and REFUSES; an unknown provider name, outside the allowlist, is no hint and REFUSES
    // too; a MySQL provider (Pomelo's name here; MariaDB rides the same providers) is BIGINT UNSIGNED NOT NULL
    // AUTO_INCREMENT UNIQUE and REFUSES; under a PostgreSQL provider (Npgsql's name, allowlisted) the word is
    // NO FAMILY and the store CLR type decides: ticket (a long) is INTEGER by the CLR table and token (a
    // string with the same store type) is STRING, which a direct INTEGER off the word would get wrong. The
    // refusal carries the store type in the source type before the CLR table is consulted and names ticket
    // first (canonical order: id, ticket, token, total), then token once ticket is overridden; the override
    // (DECIMAL for a MySQL column the user knows fits, INTEGER or STRING for a PostgreSQL one with no provider
    // at hand) is the remedy, and total, a plain long, is INTEGER in every case. The hint is a string, so no
    // MySQL or PostgreSQL provider package is referenced; the SQL Server convention set supplies the store
    // type text alone. The fixture has its own model (FixtureModel.BuildSequence), as Meter does.
    [Theory]
    [InlineData(null, false)]
    [InlineData("", false)]
    [InlineData("Some.Unknown.Provider", false)]
    [InlineData("Pomelo.EntityFrameworkCore.MySql", false)]
    [InlineData("Npgsql.EntityFrameworkCore.PostgreSQL", true)]
    public void SerialSpellingIsJudgedByTheProviderHint(string? providerName, bool maps)
    {
        var model = FixtureModel.BuildSequence();
        if (maps)
        {
            var mapped = CfqEfCore.TableSchema(FixtureModel.Entity<Sequence>(model), providerName: providerName);
            Assert.Equal(QsType.INTEGER, ByName(mapped)["ticket"].QsType);
            Assert.Equal(QsType.STRING, ByName(mapped)["token"].QsType); // the CLR type decides, not the word
            Assert.Equal(QsType.INTEGER, ByName(mapped)["total"].QsType);
            return;
        }
        var e = Assert.Throws<UnmappedColumnTypeException>(
            () => CfqEfCore.TableSchema(FixtureModel.Entity<Sequence>(model), providerName: providerName));
        Assert.Equal("sequences", e.Table);
        Assert.Equal("ticket", e.Column);
        Assert.Equal("System.Int64 (serial)", e.SourceType);
        var next = Assert.Throws<UnmappedColumnTypeException>(
            () => CfqEfCore.TableSchema(
                FixtureModel.Entity<Sequence>(model),
                new Dictionary<string, QsType> { ["ticket"] = QsType.DECIMAL },
                providerName));
        Assert.Equal("token", next.Column);
        Assert.Equal("System.String (serial)", next.SourceType);
        var schema = CfqEfCore.TableSchema(
            FixtureModel.Entity<Sequence>(model),
            new Dictionary<string, QsType> { ["ticket"] = QsType.DECIMAL, ["token"] = QsType.STRING },
            providerName);
        Assert.Equal(QsType.DECIMAL, ByName(schema)["ticket"].QsType);
        Assert.Equal(QsType.STRING, ByName(schema)["token"].QsType);
        Assert.Equal(QsType.INTEGER, ByName(schema)["total"].QsType);
    }

    [Fact]
    public void FromModelRefusesBecauseTheFixtureHoldsRefusedTypes()
    {
        Assert.Throws<UnmappedColumnTypeException>(() => CfqEfCore.FromModel(Model));
    }

    [Fact]
    public void FromModelOnAnAcceptedModelIsSortedByTable()
    {
        var mb = Microsoft.EntityFrameworkCore.Metadata.Conventions.SqlServerConventionSetBuilder.CreateModelBuilder();
        mb.Entity<Ticket>(e => { e.ToTable("tickets"); e.HasKey(x => x.Id); });
        mb.Entity<InventoryItem>(e =>
        {
            e.ToTable("inventory_items");
            e.HasKey(x => x.Id);
            e.Property(x => x.Status).HasConversion<string>();
        });
        var schemas = CfqEfCore.FromModel(FixtureModel.Finalize(mb));
        Assert.Equal(new[] { "inventory_items", "tickets" }, schemas.Select(s => s.Name).ToArray());
    }

    [Fact]
    public void UnknownOverrideTableIsRefusedByFromModel()
    {
        // An OUTER overridesByTable key that names no table of the model is REFUSED, never ignored. The text
        // is the one text every language uses, the keys in canonical (UTF-16 code-unit, StringComparer.Ordinal)
        // order whatever the dictionary's enumeration order (zz is inserted first and listed last: 'a' 0x61 <
        // 'z' 0x7A), raised BEFORE any entity is read, the message alone with no paramName. A known table key
        // refuses nothing.
        var mb = Microsoft.EntityFrameworkCore.Metadata.Conventions.SqlServerConventionSetBuilder.CreateModelBuilder();
        mb.Entity<Ticket>(e => { e.ToTable("tickets"); e.HasKey(x => x.Id); });
        mb.Entity<InventoryItem>(e =>
        {
            e.ToTable("inventory_items");
            e.HasKey(x => x.Id);
            e.Property(x => x.Status).HasConversion<string>();
        });
        var model = FixtureModel.Finalize(mb);
        var none = new Dictionary<string, QsType>();
        var e1 = Assert.Throws<ArgumentException>(() => CfqEfCore.FromModel(
            model, new Dictionary<string, IReadOnlyDictionary<string, QsType>> { ["ghost"] = none }));
        Assert.Equal("overrides name tables that are not in the model: ghost", e1.Message);
        var e2 = Assert.Throws<ArgumentException>(() => CfqEfCore.FromModel(
            model, new Dictionary<string, IReadOnlyDictionary<string, QsType>> { ["zz"] = none, ["tickets"] = none, ["aa"] = none }));
        Assert.Equal("overrides name tables that are not in the model: aa, zz", e2.Message);
        Assert.Equal(2, CfqEfCore.FromModel(
            model, new Dictionary<string, IReadOnlyDictionary<string, QsType>> { ["tickets"] = none }).Count);
    }
}
