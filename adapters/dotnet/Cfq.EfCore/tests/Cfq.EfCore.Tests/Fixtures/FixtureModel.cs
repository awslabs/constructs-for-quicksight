using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Metadata.Conventions;
using Microsoft.Extensions.DependencyInjection;

namespace Cfq.EfCore.Tests.Fixtures;

/// <summary>
/// Builds a finalized IModel with the SQL Server provider's conventions and type mappings and no
/// connection: SqlServerConventionSetBuilder.CreateModelBuilder() is the documented way to use a
/// ModelBuilder outside OnModelCreating, and FinalizeModel() runs the type-mapping conventions that
/// GetColumnType() and GetTypeMapping() need. Nothing here touches a database.
/// </summary>
public static class FixtureModel
{
    /// <summary>
    /// The golden's status description, the seven parts the golden pins in order: Lifecycle, the no-break
    /// space U+00A0, state, the form feed U+000C, the control character U+001F, the line separator U+2028,
    /// ACTIVE,RETIRED, each spelled by code point so no backslash-u escape sits in this source. The writer
    /// must write the no-break space and the separator raw, the form feed as its short form and the control
    /// as the lowercase escape.
    /// </summary>
    public static readonly string GoldenDescription =
        "Lifecycle" + char.ConvertFromUtf32(0xA0) + "state" + char.ConvertFromUtf32(0x0C) + char.ConvertFromUtf32(0x1F)
        + char.ConvertFromUtf32(0x2028) + "ACTIVE,RETIRED";

    public static IModel Build()
    {
        var mb = SqlServerConventionSetBuilder.CreateModelBuilder();

        mb.Entity<InventoryItem>(e =>
        {
            e.ToTable("inventory_items");
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).HasColumnName("id");
            e.Property(x => x.Zone).HasColumnName("Zone").IsRequired();
            e.Property(x => x.FillPct).HasColumnName("ﬁll_pct");
            e.Property(x => x.BoxCount).HasColumnName("📦_count");
            e.Property(x => x.Sku).HasColumnName("sku").IsRequired();
            e.Property(x => x.QuantityOnHand).HasColumnName("quantity_on_hand");
            e.Property(x => x.UnitPrice).HasColumnName("unit_price").HasColumnType("decimal(18,2)");
            e.Property(x => x.WeightKg).HasColumnName("weight_kg");
            e.Property(x => x.InStock).HasColumnName("in_stock");
            e.Property(x => x.ReceivedAt).HasColumnName("received_at");
            e.Property(x => x.Status).HasColumnName("status").HasConversion<string>().HasComment(GoldenDescription);
        });

        mb.Entity<Attachment>(e =>
        {
            e.ToTable("attachments");
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).HasColumnName("id");
            e.Property(x => x.RawContent).HasColumnName("content");
            e.Property(x => x.ExternalRef).HasColumnName("external_ref");
        });

        mb.Entity<Ticket>(e =>
        {
            e.ToTable("tickets");
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).HasColumnName("id");
            e.Property(x => x.Priority).HasColumnName("priority");
            e.Property(x => x.Notes).HasColumnName("notes");
        });

        mb.Entity<Warehouse>(e =>
        {
            e.ToTable("warehouses");
            e.HasKey(x => x.Id);
            e.OwnsOne(x => x.Location);
        });

        mb.Entity<Vehicle>(e =>
        {
            e.ToTable("vehicles");
            e.HasKey(x => x.Id);
        });
        mb.Entity<Truck>();

        mb.Entity<Parcel>(e =>
        {
            e.ToTable("parcels");
            e.HasKey(x => x.Id);
            e.ComplexProperty(x => x.Dims);           // EF Core 8 complex type, not an owned type
        });

        mb.Entity<Order>(e =>
        {
            e.ToTable("orders");
            e.HasKey(x => x.Id);
        });
        mb.Entity<OrderDetails>(e =>
        {
            e.ToTable("orders");                      // table splitting: the same table as Order
            e.HasKey(x => x.Id);
            e.HasOne(d => d.Order).WithOne(o => o.Details).HasForeignKey<OrderDetails>(d => d.Id);
        });

        mb.Entity<Clock>(e =>
        {
            e.ToTable("clocks");
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).HasColumnName("id");
            e.Property(x => x.OpensAt).HasColumnName("opens_at");
            e.Property(x => x.Elapsed).HasColumnName("elapsed").HasColumnType("time"); // the time-of-day DDL spelling
        });

        // The code point is spelled by number (char.ConvertFromUtf32), never as a backslash-u escape.
        mb.Entity<Separated>(e =>
        {
            e.ToTable("separated");
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).HasColumnName("id");
            e.Property(x => x.Marker).HasColumnName("a" + char.ConvertFromUtf32(0x2028) + "b");
        });

        return Finalize(mb);
    }

    /// <summary>
    /// The unsigned-spelling fixture alone: an explicit store type the SQL Server provider has no mapping
    /// for, kept out of Build() so that a provider that refuses to finalize it fails one test and not every
    /// test.
    /// </summary>
    public static IModel BuildMeter()
    {
        var mb = SqlServerConventionSetBuilder.CreateModelBuilder();
        mb.Entity<Meter>(e =>
        {
            e.ToTable("meters");
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).HasColumnName("id");
            e.Property(x => x.Reading).HasColumnName("reading").HasColumnType("bigint unsigned"); // the unsigned 64-bit DDL spelling
            e.Property(x => x.Total).HasColumnName("total");
        });
        return Finalize(mb);
    }

    /// <summary>
    /// The JSON fixture alone: a primitive collection and a string with a json store type, kept out of Build()
    /// so that a provider that refuses to finalize either fails one test and not every test.
    /// </summary>
    public static IModel BuildDocument()
    {
        var mb = SqlServerConventionSetBuilder.CreateModelBuilder();
        mb.Entity<Document>(e =>
        {
            e.ToTable("documents");
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).HasColumnName("id");
            e.Property(x => x.Tags).HasColumnName("tags");
            e.Property(x => x.Notes).HasColumnName("notes").HasColumnType("json");
        });
        return Finalize(mb);
    }

    /// <summary>
    /// The Npgsql fixture: the Document entity under the PostgreSQL provider, where a List of int is stored as
    /// a native integer[] column. The design-time model is read from a context that is configured with the
    /// provider and never opened, so nothing here connects.
    /// </summary>
    public static IModel BuildNpgsqlDocument()
    {
        using var context = new NpgsqlDocumentContext();
        return context.GetService<IDesignTimeModel>().Model;
    }

    private sealed class NpgsqlDocumentContext : DbContext
    {
        protected override void OnConfiguring(DbContextOptionsBuilder options) =>
            options.UseNpgsql("Host=localhost;Database=unused");

        protected override void OnModelCreating(ModelBuilder mb) =>
            mb.Entity<Document>(e =>
            {
                e.ToTable("documents");
                e.HasKey(x => x.Id);
                e.Property(x => x.Id).HasColumnName("id");
                e.Property(x => x.Tags).HasColumnName("tags");
                e.Property(x => x.Notes).HasColumnName("notes");
            });
    }

    /// <summary>
    /// The serial-spelling fixture alone: the word serial as an explicit store type, judged by the provider
    /// name the test passes, kept out of Build() for the same reason as BuildMeter(), so a provider that
    /// refuses to finalize it fails one test and not every test.
    /// </summary>
    public static IModel BuildSequence()
    {
        var mb = SqlServerConventionSetBuilder.CreateModelBuilder();
        mb.Entity<Sequence>(e =>
        {
            e.ToTable("sequences");
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).HasColumnName("id");
            e.Property(x => x.Ticket).HasColumnName("ticket").HasColumnType("serial"); // judged by the provider hint
            e.Property(x => x.Token).HasColumnName("token").HasColumnType("serial"); // the same word on a string: STRING under an allowlisted non-MySQL hint
            e.Property(x => x.Total).HasColumnName("total");
        });
        return Finalize(mb);
    }

    /// <summary>
    /// Finalizes a stand-alone ModelBuilder and runs the model's runtime initialization with the SQL Server
    /// provider's services, which GetTypeMapping() and GetColumnType() need. The model keeps its design-time
    /// annotations (column comments included). Nothing here opens a connection.
    /// </summary>
    public static IModel Finalize(ModelBuilder mb)
    {
        using var services = new ServiceCollection().AddEntityFrameworkSqlServer().BuildServiceProvider();
        using var scope = services.CreateScope();
        return scope.ServiceProvider.GetRequiredService<IModelRuntimeInitializer>().Initialize(mb.FinalizeModel());
    }

    public static IEntityType Entity<T>(IModel model) =>
        model.FindEntityType(typeof(T)) ?? throw new InvalidOperationException(typeof(T).Name);
}
