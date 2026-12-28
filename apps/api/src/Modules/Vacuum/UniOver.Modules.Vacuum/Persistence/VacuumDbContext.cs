using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Persistence;
using UniOver.Modules.Vacuum.Domain;

namespace UniOver.Modules.Vacuum.Persistence;

/// <summary>The schema <c>vacuum</c>: the robots of each account, the PCs that keep their keys and the trail. No state of a robot is stored.</summary>
public sealed class VacuumDbContext(DbContextOptions<VacuumDbContext> options) : ModuleDbContext(options)
{
    public const string SchemaName = "vacuum";

    protected override string Schema => SchemaName;

    internal DbSet<VacuumRobot> Robots => Set<VacuumRobot>();
    internal DbSet<VacuumCarrier> Carriers => Set<VacuumCarrier>();
    internal DbSet<VacuumRobotAuditEntry> RobotAudit => Set<VacuumRobotAuditEntry>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        ArgumentNullException.ThrowIfNull(modelBuilder);
        base.OnModelCreating(modelBuilder);

        modelBuilder.Entity<VacuumRobot>(e =>
        {
            e.ToTable("robots");
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.Name).HasMaxLength(VacuumRobot.NameMaxLength);
            e.Property(x => x.Hash).HasMaxLength(VacuumRobot.HashLength);
            e.HasIndex(x => new { x.OwnerId, x.Hash }).IsUnique();
        });

        modelBuilder.Entity<VacuumCarrier>(e =>
        {
            e.ToTable("carriers");
            e.HasKey(x => new { x.RobotId, x.AgentSlug });
            e.Property(x => x.AgentSlug).HasMaxLength(64);
            e.Property(x => x.State).HasMaxLength(16);
            e.HasIndex(x => x.AgentSlug);
            e.HasOne<VacuumRobot>().WithMany().HasForeignKey(x => x.RobotId).OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<VacuumRobotAuditEntry>(e =>
        {
            e.ToTable("robot_audit");
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.Event).HasMaxLength(24);
            e.Property(x => x.Control).HasMaxLength(32);
            e.Property(x => x.Outcome).HasMaxLength(24);
            e.HasIndex(x => new { x.OccurredAt, x.Id });
        });

        modelBuilder.AddIdempotency();
    }
}

public sealed class VacuumDesignTimeFactory : ModuleDesignTimeFactory<VacuumDbContext>
{
    protected override string Schema => VacuumDbContext.SchemaName;

    protected override VacuumDbContext Create(DbContextOptions<VacuumDbContext> options) => new(options);
}
