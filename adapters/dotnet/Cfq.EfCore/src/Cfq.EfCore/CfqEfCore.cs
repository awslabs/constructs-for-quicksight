// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

using Cfq.Core;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata;

namespace Cfq.EfCore;

/// <summary>
/// EF Core IModel to constructs-for-quicksight TableSchema. Reads a finalized model (DbContext.Model
/// or ModelBuilder.FinalizeModel()) and never opens a connection. Refuses what one entity type's
/// property list does not describe: owned types, inheritance hierarchies, and store types with no
/// QuickSight counterpart.
/// </summary>
public static class CfqEfCore
{
    public const string Adapter = "cfq-efcore";

    /// <param name="overrides">QuickSight type by column name; an entry wins over the mapping and over a refusal of that column.</param>
    /// <param name="providerName">
    /// The CALLER-SUPPLIED dialect hint: DbContext.Database.ProviderName, the provider's invariant name,
    /// NORMALIZED to a closed allowlist before it decides anything (SerialMapsUnder). It decides
    /// one word, a store type whose first word is serial: refused under a MySQL or MariaDB provider (BIGINT
    /// UNSIGNED NOT NULL AUTO_INCREMENT UNIQUE there); under an allowlisted other provider (Npgsql, SqlServer,
    /// Sqlite, Oracle) the word is no DDL family and the store CLR type decides (PostgreSQL's serial is a
    /// signed 32-bit type, so a long maps to INTEGER by the CLR table, never by the word); refused when null
    /// or empty, and when the name is outside the allowlist, because no dialect is known. A finalized IModel
    /// carries no provider name, so the caller passes it.
    /// </param>
    public static ITableSchema TableSchema(
        IEntityType entityType, IReadOnlyDictionary<string, QsType>? overrides = null, string? providerName = null)
    {
        overrides ??= new Dictionary<string, QsType>();
        var table = entityType.GetTableName()
            ?? throw new InvalidOperationException($"entity type {entityType.Name} is not mapped to a table");
        if (entityType.BaseType is not null || entityType.GetDirectlyDerivedTypes().Any())
        {
            throw new UnmappedColumnTypeException(table, entityType.ClrType.Name, "inheritance hierarchy");
        }
        // Table splitting: another non-owned entity type on this table means neither type's property
        // list is the table's column list (owned types share tables by design; the owner refuses them below).
        var sharing = entityType.Model.GetEntityTypes()
            .Where(other => other != entityType && !other.IsOwned()
                && other.GetTableName() == table && other.GetSchema() == entityType.GetSchema())
            .Select(other => other.ClrType.Name)
            .ToList();
        if (sharing.Count > 0)
        {
            throw new UnmappedColumnTypeException(table, entityType.ClrType.Name, "table split with " + string.Join(", ", sharing));
        }
        foreach (var nav in entityType.GetNavigations())
        {
            if (nav.ForeignKey.IsOwnership && !nav.IsOnDependent)
            {
                throw new UnmappedColumnTypeException(table, nav.Name, "owned type " + nav.TargetEntityType.ClrType.FullName);
            }
        }
        foreach (var complex in entityType.GetComplexProperties())
        {
            // EF Core 8 complex types: their columns are on this table but are neither in GetProperties()
            // nor navigations, so without this they would vanish with no refusal.
            throw new UnmappedColumnTypeException(table, complex.Name, "complex type " + complex.ComplexType.ClrType.FullName);
        }

        var storeObject = StoreObjectIdentifier.Create(entityType, StoreObjectType.Table)
            ?? throw new InvalidOperationException($"entity type {entityType.Name} is not mapped to a table");
        var byColumn = new Dictionary<string, IProperty>(StringComparer.Ordinal);
        foreach (var p in entityType.GetProperties())
        {
            var name = p.GetColumnName(storeObject)
                ?? throw new InvalidOperationException($"property {entityType.Name}.{p.Name} has no column in table {table}");
            byColumn[name] = p;
        }
        var primaryKey = (entityType.FindPrimaryKey()?.Properties ?? Array.Empty<IProperty>())
            .Select(p => p.GetColumnName(storeObject)!)
            .ToList();
        // No column name is refused: the writer writes every name raw but the JSON control set.
        // An overrides key that names no column of the table is refused, never ignored, before any
        // column is mapped; the keys in canonical (UTF-16 code-unit) order, never the dictionary's
        // enumeration order, which is not specified for a Dictionary that has had a key removed.
        var unknown = overrides.Keys.Where(k => !byColumn.ContainsKey(k)).OrderBy(k => k, StringComparer.Ordinal).ToList();
        if (unknown.Count > 0)
        {
            throw new ArgumentException($"overrides name columns that are not in table \"{table}\": {string.Join(", ", unknown)}");
        }

        var columns = new List<IColumnSchema>();
        foreach (var name in ColumnOrder.Canonical(byColumn.Keys, primaryKey))
        {
            var p = byColumn[name];
            var type = overrides.TryGetValue(name, out var o) ? o : StoreType(table, name, p, providerName);
            var comment = p.GetComment();
            columns.Add(new ColumnSchema
            {
                Name = name,
                QsType = type,
                Nullable = p.IsNullable,
                Description = string.IsNullOrEmpty(comment) ? null : comment,
            });
        }

        return new Cfq.Core.TableSchema
        {
            Name = table,
            Columns = columns.ToArray(),
            PrimaryKey = primaryKey.ToArray(),
            Provenance = new TableSchemaProvenance { Adapter = Adapter, Source = entityType.ClrType.FullName ?? entityType.Name },
        };
    }

    /// <summary>
    /// One TableSchema per non-owned entity type mapped to a table, sorted by table name; providerName is the dialect hint of
    /// TableSchema, passed through. The outer overridesByTable key is schema.table when the mapping names a schema
    /// (GetSchema(), the default schema included), else the bare table name, the key space of the Python adapter. An outer key that names no table of the model is refused before any
    /// entity is read, never ignored, with the one text every language uses and the unknown keys in canonical (UTF-16
    /// code-unit) order.
    /// </summary>
    public static IReadOnlyList<ITableSchema> FromModel(
        IModel model,
        IReadOnlyDictionary<string, IReadOnlyDictionary<string, QsType>>? overridesByTable = null,
        string? providerName = null)
    {
        var tables = model.GetEntityTypes()
            .Where(et => !et.IsOwned() && et.GetTableName() is not null)
            .Select(TableKey)
            .ToHashSet(StringComparer.Ordinal);
        if (overridesByTable is not null)
        {
            // The keys in canonical (UTF-16 code-unit) order, never the dictionary's enumeration order;
            // StringComparer.Ordinal compares UTF-16 code units, as Java's String.compareTo and the Python
            // adapter's utf-16-be key do.
            var unknown = overridesByTable.Keys.Where(k => !tables.Contains(k)).OrderBy(k => k, StringComparer.Ordinal).ToList();
            if (unknown.Count > 0)
            {
                throw new ArgumentException($"overrides name tables that are not in the model: {string.Join(", ", unknown)}");
            }
        }
        var result = new List<ITableSchema>();
        foreach (var et in model.GetEntityTypes())
        {
            if (et.IsOwned())
            {
                continue;
            }
            var table = et.GetTableName();
            if (table is null)
            {
                continue;
            }
            IReadOnlyDictionary<string, QsType>? overrides = null;
            if (overridesByTable is not null)
            {
                overridesByTable.TryGetValue(TableKey(et), out overrides);
            }
            result.Add(TableSchema(et, overrides, providerName));
        }
        result.Sort((a, b) => string.CompareOrdinal(a.Name, b.Name));
        return result;
    }

    /// <summary>
    /// The keys of an entity type's table in the overridesByTable map of FromModel: schema.table when the
    /// mapping names a schema (GetSchema() already folds in HasDefaultSchema), else the bare table name.
    /// A table in the model's default schema has the qualified key only; its bare table name is an unknown
    /// key, so one table is never named under two spellings. It is the key space the Python adapter uses
    /// (MetaData.tables) and cfq-jpa uses; the wire TableSchema.Name stays the bare table name. The catalog
    /// is never part of the key.
    /// </summary>
    internal static string TableKey(IEntityType entityType)
    {
        var table = entityType.GetTableName()!;
        var schema = entityType.GetSchema();
        return string.IsNullOrEmpty(schema) ? table : schema + "." + table;
    }

    public static string ToJson(ITableSchema schema) => TableSchemaJson.Write(schema);

    private static QsType StoreType(string table, string column, IProperty property, string? providerName)
    {
        var columnType = property.GetColumnType();
        var family = DdlFamilyOf(columnType); // the anchored word-prefix rule
        if (family == DdlFamily.Uuid)
        {
            return QsType.STRING; // the first DDL family read: the UUID exception
        }
        var storeClr = property.GetTypeMapping().Converter?.ProviderClrType ?? property.ClrType;
        var unwrapped = Nullable.GetUnderlyingType(storeClr) ?? storeClr;
        if (family == DdlFamily.TimeOfDay)
        {
            // the second, and a refusal never a mapping: a time-of-day storage type, refused until a
            // measurement shows how QuickSight ingests it; TimeOnly and TimeSpan reach ClrTypeMap's
            // refusal the same way
            throw new UnmappedColumnTypeException(table, column, $"{unwrapped.FullName} ({columnType})");
        }
        if (family == DdlFamily.Unsigned64)
        {
            // the third: an unsigned 64-bit storage type, which overflows the signed 64-bit INTEGER
            throw new UnmappedColumnTypeException(table, column, $"{unwrapped.FullName} ({columnType})");
        }
        if (family == DdlFamily.Serial && SerialMapsUnder(providerName) != true)
        {
            // the fourth, judged by the caller's dialect hint, normalized to the closed allowlist: MySQL's
            // and MariaDB's SERIAL is BIGINT UNSIGNED NOT NULL AUTO_INCREMENT UNIQUE and refuses; with no
            // provider named, an empty name or a name outside the allowlist nothing is known and the refusal
            // is the fail-closed side. Under an allowlisted other provider the word is NO family and this
            // branch is not taken: the store CLR type decides below, a long to INTEGER by the table, never a
            // direct INTEGER off the word.
            throw new UnmappedColumnTypeException(table, column, $"{unwrapped.FullName} ({columnType})");
        }
        if (property.IsPrimitiveCollection)
        {
            // An EF Core 8 primitive collection is JSON only where the provider stores it as JSON text (the
            // SQL Server form: a string-typed column behind a converter). The ORM itself types that column as
            // JSON: the one rule. A provider that stores it as a native array (Npgsql's integer[] and text[])
            // is refused: QuickSight has no array type and the overrides map is the route.
            if (!IsJsonStringCollection(property, columnType))
            {
                throw new UnmappedColumnTypeException(
                    table, column, $"{unwrapped.FullName} ({columnType}; a native array column, set the type in the overrides map)");
            }
            return QsType.JSON;
        }
        var mapped = ClrTypeMap.Map(storeClr);
        if (mapped is QsType t)
        {
            return t;
        }
        throw new UnmappedColumnTypeException(table, column, $"{unwrapped.FullName} ({columnType})");
    }

    /// <summary>
    /// True when a primitive collection is stored as JSON text: its store type does not end in the array
    /// brackets and its provider type is string (the converter's, or the mapping's own).
    /// </summary>
    private static bool IsJsonStringCollection(IProperty property, string columnType)
    {
        if (columnType.TrimEnd().EndsWith("[]", StringComparison.Ordinal))
        {
            return false;
        }
        var mapping = property.GetTypeMapping();
        return (mapping.Converter?.ProviderClrType ?? mapping.ClrType) == typeof(string);
    }

    /// <summary>
    /// The family a store type text belongs to under the anchored word-prefix rule. Serial is its
    /// own family, because the word's meaning depends on the dialect; StoreType judges it by the provider
    /// hint. Internal, and the tests therefore name a family by its string (nameof), never by the enum type:
    /// a public xunit theory whose parameter is an internal type does not compile (CS0051, inconsistent
    /// accessibility).
    /// </summary>
    internal enum DdlFamily { None, TimeOfDay, Unsigned64, Serial, Uuid }

    /// <summary>The first words of the unsigned family: bigint and the adapter's own 64-bit spellings.</summary>
    internal static readonly HashSet<string> SixtyFourBitWords = new(StringComparer.Ordinal) { "bigint", "int8", "int64" };

    /// <summary>The two names whose SERIAL is BIGINT UNSIGNED NOT NULL AUTO_INCREMENT UNIQUE (the GORM dialector mysql is the first).</summary>
    internal static readonly HashSet<string> MySqlNames = new(StringComparer.Ordinal) { "mysql", "mariadb" };

    /// <summary>The allowlisted other dialects: the five SQLAlchemy names and the Prisma providers sqlserver and cockroachdb.</summary>
    internal static readonly HashSet<string> OtherNames = new(StringComparer.Ordinal)
    {
        "postgresql", "postgres", "sqlite", "mssql", "oracle", "sqlserver", "cockroachdb",
    };

    /// <summary>The FIVE fall-through names that take a +&lt;driver&gt; suffix (a SQLAlchemy URL driver spelling); sqlserver and cockroachdb are provider names, never URL schemes, so they take none.</summary>
    internal static readonly HashSet<string> OtherPlusNames = new(StringComparer.Ordinal)
    {
        "postgresql", "postgres", "sqlite", "mssql", "oracle",
    };

    /// <summary>The words an EF Core provider's dotted invariant name carries for an allowlisted other dialect, lowercased.</summary>
    internal static readonly string[] OtherProviderWords = { "postgresql", "sqlserver", "sqlite", "oracle" };

    /// <summary>
    /// The serial verdict under a provider hint, the hint NORMALIZED to a CLOSED allowlist (the same
    /// table in every language): null for NO HINT, a null or empty name, whitespace, or any name outside the
    /// allowlist (a typo, an unknown provider); false for the MySQL-or-MariaDB hint, a name that, lowercased, is
    /// mysql or mariadb, starts with mysql+ or mariadb+ (a SQLAlchemy driver spelling) or is a dotted provider
    /// name containing mysql or mariadb (Pomelo.EntityFrameworkCore.MySql, MySql.EntityFrameworkCore, and MariaDB
    /// through either), where SERIAL is BIGINT UNSIGNED and refuses; true for an allowlisted other dialect, a
    /// name that, lowercased, is postgresql, postgres, sqlite, mssql, oracle, sqlserver or cockroachdb, starts
    /// with one of the FIVE OtherPlusNames plus + (sqlserver+x and cockroachdb+x are no hint), or is a dotted
    /// provider name containing postgresql, sqlserver, sqlite or oracle (Npgsql.EntityFrameworkCore.PostgreSQL,
    /// Microsoft.EntityFrameworkCore.SqlServer, Microsoft.EntityFrameworkCore.Sqlite, Oracle.EntityFrameworkCore),
    /// where the word is no family and the store CLR type decides (a long maps to INTEGER by the table). The
    /// dotted-provider match is a SUBSTRING test over the lowercased name, and only a name with a dot gets it.
    /// The name is never trimmed and never matched as a bare substring outside a dotted provider name, so the
    /// allowlist is closed.
    /// </summary>
    internal static bool? SerialMapsUnder(string? providerName)
    {
        if (string.IsNullOrEmpty(providerName))
        {
            return null;
        }
        var lower = providerName.ToLowerInvariant();
        if (MySqlNames.Contains(lower)
            || lower.StartsWith("mysql+", StringComparison.Ordinal)
            || lower.StartsWith("mariadb+", StringComparison.Ordinal))
        {
            return false;
        }
        if (OtherNames.Contains(lower))
        {
            return true;
        }
        var plus = lower.IndexOf('+');
        if (plus > 0 && OtherPlusNames.Contains(lower[..plus]))
        {
            return true; // postgresql+psycopg2: the +<driver> form of one of the five SQLAlchemy names
        }
        if (lower.Contains('.'))
        {
            // an EF Core provider's dotted invariant name: a substring test, as the summary states
            if (lower.Contains("mysql") || lower.Contains("mariadb"))
            {
                return false;
            }
            if (OtherProviderWords.Any(word => lower.Contains(word)))
            {
                return true;
            }
        }
        return null; // outside the allowlist: no hint
    }

    /// <summary>The words a type text stops at: a constraint, a default, a generated clause.</summary>
    internal static readonly HashSet<string> DdlStopWords = new(StringComparer.Ordinal)
    {
        "not", "null", "default", "primary", "auto_increment", "references", "check", "unique", "comment", "collate",
        "character", "constraint", "generated", "as", "stored", "virtual",
    };

    private static readonly System.Text.RegularExpressions.Regex Parenthesized = new(@"\([^)]*\)");
    private static readonly System.Text.RegularExpressions.Regex Whitespace = new(@"\s+");

    /// <summary>
    /// The leading type words of a store type text: every parenthesized group removed wherever it appears (a (n) or
    /// (n, m) length or precision suffix, a CHECK (...) clause's parentheses), lowercased, split on whitespace and cut
    /// at the first stop word. Null or blank gives an empty list.
    /// </summary>
    internal static List<string> DdlWords(string? columnType)
    {
        var words = new List<string>();
        if (string.IsNullOrWhiteSpace(columnType))
        {
            return words;
        }
        var withoutArguments = Parenthesized.Replace(columnType, " ");
        foreach (var word in Whitespace.Split(withoutArguments.Trim().ToLowerInvariant()))
        {
            if (word.Length == 0 || DdlStopWords.Contains(word))
            {
                break;
            }
            words.Add(word);
        }
        return words;
    }

    /// <summary>
    /// The ONE algorithm for a DDL type text: the FIRST word decides, the words compared whole. "time" or
    /// "timetz" is the time-of-day family whatever follows (so "timestamp" is a different word and "TIMESTAMP WITH TIME
    /// ZONE" is no family); "bigint", or one of the adapter's own 64-bit spellings, "int8" and
    /// "int64", with "unsigned" or "zerofill" anywhere before the first stop word is the unsigned family (zerofill
    /// counts as unsigned); a first word "serial" by itself, whatever follows, is the Serial family, which StoreType
    /// judges by the caller's provider hint, normalized to the closed allowlist (MySQL's and MariaDB's SERIAL is an
    /// alias of BIGINT UNSIGNED NOT NULL AUTO_INCREMENT UNIQUE and refuses; under an allowlisted other provider the
    /// word is no family and the store CLR type decides; with no hint, an empty name or a name outside the allowlist
    /// it is refused, the fail-closed side); "uuid" is the UUID family; anything else is None.
    /// </summary>
    internal static DdlFamily DdlFamilyOf(string? columnType)
    {
        var words = DdlWords(columnType);
        if (words.Count == 0)
        {
            return DdlFamily.None;
        }
        var first = words[0];
        if (first == "time" || first == "timetz")
        {
            return DdlFamily.TimeOfDay;
        }
        if (first == "uuid")
        {
            return DdlFamily.Uuid;
        }
        if (first == "serial")
        {
            return DdlFamily.Serial; // judged by the caller's provider hint in StoreType
        }
        if (SixtyFourBitWords.Contains(first) && (words.Contains("unsigned") || words.Contains("zerofill")))
        {
            return DdlFamily.Unsigned64;
        }
        return DdlFamily.None;
    }
}
