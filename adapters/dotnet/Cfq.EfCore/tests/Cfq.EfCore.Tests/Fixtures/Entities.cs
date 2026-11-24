namespace Cfq.EfCore.Tests.Fixtures;

public enum ItemStatus { Active, Retired }

/// <summary>
/// The fixture behind adapters/testdata/expected/inventory_item.json. Zone (mixed case), ﬁll_pct
/// (begins with U+FB01) and 📦_count (begins with U+1F4E6) are STORAGE names set through HasColumnName
/// in FixtureModel; the properties behind them are ASCII identifiers, and the adapter emits the
/// storage name.
/// </summary>
public class InventoryItem
{
    public long Id { get; set; }
    public string Zone { get; set; } = "";
    public double? FillPct { get; set; }
    public int? BoxCount { get; set; }
    public string Sku { get; set; } = "";
    public int QuantityOnHand { get; set; }
    public decimal UnitPrice { get; set; }
    public double? WeightKg { get; set; }
    public bool InStock { get; set; }
    public DateTime ReceivedAt { get; set; }
    public ItemStatus Status { get; set; }
}

/// <summary>
/// RawContent (column content) is refused; ExternalRef is the Guid exception that maps to STRING.
/// The property and the column differ on purpose, so the refusal and the overrides key are proven
/// to be the STORAGE name.
/// </summary>
public class Attachment
{
    public long Id { get; set; }
    public byte[] RawContent { get; set; } = Array.Empty<byte>();
    public Guid ExternalRef { get; set; }
}

public enum Priority { Low, High }

public class Ticket
{
    public long Id { get; set; }
    public Priority Priority { get; set; }      // stored as int: EF's default for enums
    public string? Notes { get; set; }          // nullable reference type
}

public class Address
{
    public string Line1 { get; set; } = "";
    public string City { get; set; } = "";
}

public class Warehouse
{
    public long Id { get; set; }
    public Address Location { get; set; } = new();   // owned type, table-split onto warehouses
}

public class Vehicle
{
    public long Id { get; set; }
    public string Make { get; set; } = "";
}

public class Truck : Vehicle
{
    public int? PayloadKg { get; set; }
}

/// <summary>EF Core 8 complex type: its two columns live on parcels but are not in GetProperties().</summary>
public class Dims
{
    public int WidthMm { get; set; }
    public int HeightMm { get; set; }
}

public class Parcel
{
    public long Id { get; set; }
    public Dims Dims { get; set; } = new();        // ComplexProperty in FixtureModel
}

/// <summary>Table splitting: Order and OrderDetails are two entity types on the one table orders.</summary>
public class Order
{
    public long Id { get; set; }
    public string Status { get; set; } = "";
    public OrderDetails? Details { get; set; }
}

public class OrderDetails
{
    public long Id { get; set; }
    public string Notes { get; set; } = "";
    public Order Order { get; set; } = null!;
}

/// <summary>
/// Time-of-day storage types are refused until a measurement record shows how QuickSight ingests a
/// time-only column declared DATETIME: OpensAt by its store CLR type (TimeOnly) and Elapsed by its
/// store type, time, which the SQL Server provider gives a TimeSpan and which FixtureModel also names
/// with HasColumnType("time"), the one DDL spelling read for this purpose.
/// </summary>
public class Clock
{
    public long Id { get; set; }
    public TimeOnly OpensAt { get; set; }
    public TimeSpan Elapsed { get; set; }
}

/// <summary>
/// A column name holding U+2028 (set through HasColumnName in FixtureModel) is a name like any other:
/// the adapter emits it and the writer writes it raw.
/// </summary>
public class Separated
{
    public long Id { get; set; }
    public int Marker { get; set; }
}

/// <summary>
/// Reading is a long the CLR table maps, declared with the store type bigint unsigned: an unsigned 64-bit
/// storage type that overflows QuickSight's signed 64-bit INTEGER, refused with the store type in the
/// source type. It is built into its own model by the test that uses it, because the SQL Server provider
/// may not finalize an unknown store type beside the shared fixtures.
/// </summary>
public class Meter
{
    public long Id { get; set; }
    public long Reading { get; set; }
    public long Total { get; set; }
}

/// <summary>
/// Ticket is a long and Token a string, both declared with the store type serial, a word that means two
/// types: MySQL's and MariaDB's SERIAL is BIGINT UNSIGNED NOT NULL AUTO_INCREMENT UNIQUE (unsigned 64-bit,
/// refused), PostgreSQL's serial a signed 32-bit auto-increment. The adapter judges it by the provider name
/// the caller passes: refused under a MySQL or MariaDB provider and with no provider; under any other
/// allowlisted provider the word is NO family and the store CLR type decides, so Ticket is INTEGER and Token
/// is STRING there (two CLR types behind one word, which is what tells a fall-through from a direct INTEGER).
/// Built into its own model by the test that uses it, as Meter is.
/// </summary>
public class SalesOrder
{
    public long Id { get; set; }
    public decimal Total { get; set; }
}

public class ArchiveOrder
{
    public long Id { get; set; }
    public decimal Total { get; set; }
}

/// <summary>
/// Tags is an EF Core 8 primitive collection (stored as a JSON column); Notes is a string whose store type
/// text is json, which is DDL text on a text-typed property.
/// </summary>
public class Document
{
    public int Id { get; set; }
    public List<int> Tags { get; set; } = new();
    public string Notes { get; set; } = "";
}

public class Sequence
{
    public long Id { get; set; }
    public long Ticket { get; set; }
    public string Token { get; set; } = "";
    public long Total { get; set; }
}
