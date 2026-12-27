using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Persistence;
using UniOver.Modules.Climate.Domain;

namespace UniOver.Modules.Climate.Persistence;

/// <summary>O schema <c>climate</c>: a conexão de cada conta, os ids opacos dos aparelhos dela e o consumo por dia. Nenhum estado de aparelho é gravado.</summary>
public sealed class ClimateDbContext(DbContextOptions<ClimateDbContext> options) : ModuleDbContext(options)
{
    public const string SchemaName = "climate";

    protected override string Schema => SchemaName;

    internal DbSet<ClimateConnection> Connections => Set<ClimateConnection>();
    internal DbSet<ClimateUnitId> Units => Set<ClimateUnitId>();
    internal DbSet<ClimateEnergyDay> EnergyDays => Set<ClimateEnergyDay>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        ArgumentNullException.ThrowIfNull(modelBuilder);
        base.OnModelCreating(modelBuilder);

        modelBuilder.Entity<ClimateConnection>(e =>
        {
            e.ToTable("connections", t => t.HasCheckConstraint("ck_connections_country", "country ~ '^[A-Z]{2}$'"));
            e.HasKey(x => x.UserId);
            e.Property(x => x.UserId).ValueGeneratedNever();
            e.Property(x => x.Country).HasMaxLength(2);
            e.Property(x => x.ClientId).HasMaxLength(64);
            e.Property(x => x.KwhPrice).HasPrecision(6, 4);
        });

        modelBuilder.Entity<ClimateUnitId>(e =>
        {
            e.ToTable("units");
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.MakerId).HasMaxLength(ClimateUnitId.MakerIdMaxLength);
            e.HasIndex(x => new { x.UserId, x.MakerId }).IsUnique();

            // Desconectar apaga a conexão, e os ids vão junto.
            e.HasOne<ClimateConnection>().WithMany().HasForeignKey(x => x.UserId).OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<ClimateEnergyDay>(e =>
        {
            e.ToTable("energy_days");
            e.HasKey(x => new { x.UnitId, x.Day });
            e.Property(x => x.Wh).HasPrecision(12, 3);
            e.HasOne<ClimateUnitId>().WithMany().HasForeignKey(x => x.UnitId).OnDelete(DeleteBehavior.Cascade);
        });
    }
}

public sealed class ClimateDesignTimeFactory : ModuleDesignTimeFactory<ClimateDbContext>
{
    protected override string Schema => ClimateDbContext.SchemaName;

    protected override ClimateDbContext Create(DbContextOptions<ClimateDbContext> options) => new(options);
}
