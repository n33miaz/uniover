using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Messaging;
using UniOver.BuildingBlocks.Persistence;
using UniOver.Modules.Devices.Domain;

namespace UniOver.Modules.Devices.Persistence;

/// <summary>Banco do módulo: schema <c>devices</c>, nada em outro schema e nenhuma FK para fora dele.</summary>
public sealed class DevicesDbContext(DbContextOptions<DevicesDbContext> options) : ModuleDbContext(options)
{
    public const string SchemaName = "devices";

    protected override string Schema => SchemaName;

    public DbSet<PairingRequest> Pairings => Set<PairingRequest>();

    public DbSet<ConnectSession> ConnectSessions => Set<ConnectSession>();

    public DbSet<Agent> Agents => Set<Agent>();

    public DbSet<AgentPresenceSnapshot> AgentPresenceSnapshots => Set<AgentPresenceSnapshot>();

    public DbSet<PairingAuditEntry> PairingAudit => Set<PairingAuditEntry>();

    public DbSet<AgentOutage> AgentOutages => Set<AgentOutage>();

    public DbSet<AgentDiagnosticEvent> AgentDiagnosticEvents => Set<AgentDiagnosticEvent>();

    public DbSet<AgentBeacon> AgentBeacons => Set<AgentBeacon>();

    public DbSet<ClientEvent> ClientEvents => Set<ClientEvent>();

    public DbSet<PcPowerOutcomeReceipt> PcPowerOutcomeReceipts => Set<PcPowerOutcomeReceipt>();

    public DbSet<PcShareLink> PcShareLinks => Set<PcShareLink>();

    public DbSet<PcMember> PcMembers => Set<PcMember>();

    public DbSet<PcMemberShutdown> PcMemberShutdowns => Set<PcMemberShutdown>();

    public DbSet<PcUsage> PcUsage => Set<PcUsage>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        ArgumentNullException.ThrowIfNull(modelBuilder);
        base.OnModelCreating(modelBuilder);

        // Chaves de idempotência das escritas de aparelhos: devices.idempotency_keys.
        modelBuilder.AddIdempotency();

        modelBuilder.Entity<PairingRequest>(e =>
        {
            e.ToTable("pairings");
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.DeviceCodeHash).HasColumnType("bytea").IsRequired();
            e.HasIndex(x => x.DeviceCodeHash).IsUnique();

            // Único entre todos os pedidos guardados; os vencidos há mais de uma hora são apagados na abertura de um novo.
            e.Property(x => x.UserCode).HasMaxLength(UserCode.Length).IsRequired();
            e.HasIndex(x => x.UserCode).IsUnique();
            e.Property(x => x.RequestedName).HasMaxLength(PairingText.NameMax).IsRequired();
            e.Property(x => x.RequestedSlug).HasMaxLength(AgentSlug.MaxLength).IsRequired();
            e.Property(x => x.Platform).HasMaxLength(PairingText.PlatformMax).IsRequired();
            e.Property(x => x.AgentVersion).HasMaxLength(PairingText.VersionMax).IsRequired();
            e.Property(x => x.MachineHash).HasMaxLength(AgentTakeover.MachineHashLength);
            e.Property(x => x.ApprovedName).HasMaxLength(PairingText.NameMax);
            e.HasIndex(x => x.ExpiresAt);

            // Duas aprovações (ou duas entregas de token) ao mesmo tempo: a segunda grava com o valor antigo
            // e o EF recusa, então só uma vence e o token sai uma única vez.
            e.Property(x => x.ApprovedAt).IsConcurrencyToken();
            e.Property(x => x.ConsumedAt).IsConcurrencyToken();
            e.Property(x => x.DeniedAt).IsConcurrencyToken();

            // Mesmo schema; sem cascata: apagar um agente não apaga o histórico do pedido.
            e.HasOne<Agent>().WithMany().HasForeignKey(x => x.AgentId).OnDelete(DeleteBehavior.SetNull);
        });

        modelBuilder.Entity<ConnectSession>(e =>
        {
            e.ToTable("connect_sessions");
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.Ip).HasMaxLength(AuditText.IpMax);
            e.Property(x => x.TicketHash).HasColumnType("bytea");
            e.HasIndex(x => x.TicketHash).IsUnique();
            e.HasIndex(x => x.UserId);
            e.HasIndex(x => x.ExpiresAt);
            e.HasOne<Agent>().WithMany().HasForeignKey(x => x.AgentId).OnDelete(DeleteBehavior.SetNull);
        });

        modelBuilder.Entity<Agent>(e =>
        {
            e.ToTable("agents");
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.Slug).HasMaxLength(AgentSlug.MaxLength).IsRequired();
            e.HasIndex(x => x.Slug).IsUnique();
            e.Property(x => x.Name).HasMaxLength(PairingText.NameMax).IsRequired();
            e.Property(x => x.Platform).HasMaxLength(PairingText.PlatformMax).IsRequired();

            // Sem índice: a busca da substituição já filtra pela conta, que tem poucos agentes (ADR 0030).
            e.Property(x => x.MachineHash).HasMaxLength(AgentTakeover.MachineHashLength);

            e.Property(x => x.WakeMac).HasMaxLength(Agent.WakeMacLength);

            // Nulo até a entrega do token; o Postgres aceita vários nulos num índice único.
            e.Property(x => x.TokenHash).HasColumnType("bytea");
            e.HasIndex(x => x.TokenHash).IsUnique();

            // Token de presença (ADR 0025): o em uso e o recém-emitido, os dois procurados pelo hash na rota de presença.
            e.Property(x => x.PresenceTokenHash).HasColumnType("bytea");
            e.HasIndex(x => x.PresenceTokenHash).IsUnique();
            e.Property(x => x.PresencePendingHash).HasColumnType("bytea");
            e.HasIndex(x => x.PresencePendingHash).IsUnique();

            // The credential of the network component of the sign-in screen (ADR 0046), found by the hash like the presence one.
            // Also a concurrency token: a credential is never issued over one that has just come into use.
            e.Property(x => x.PrelogonCredentialHash).HasColumnType("bytea").IsConcurrencyToken();
            e.HasIndex(x => x.PrelogonCredentialHash).IsUnique();
            e.Property(x => x.PrelogonPendingHash).HasColumnType("bytea");
            e.HasIndex(x => x.PrelogonPendingHash).IsUnique();
            e.Property(x => x.RevokeReason).HasMaxLength(Agent.ReasonMax);
            // Revogação e entrega do primeiro token não podem vencer com base na mesma leitura antiga.
            e.Property(x => x.RevokedAt).IsConcurrencyToken();
        });

        modelBuilder.Entity<AgentPresenceSnapshot>(e =>
        {
            e.ToTable("agent_presence_snapshots");
            e.HasKey(x => x.AgentId);
            e.Property(x => x.AgentId).ValueGeneratedNever();
            e.Property(x => x.UpdateOutcome).HasMaxLength(AgentPresenceSnapshot.UpdateOutcomeMax);
            e.Property(x => x.InstalledSha).HasMaxLength(AgentPresenceSnapshot.ShaMax);
            e.Property(x => x.LatestSha).HasMaxLength(AgentPresenceSnapshot.ShaMax);
            e.Property(x => x.BlockedSha).HasMaxLength(AgentPresenceSnapshot.ShaMax);
            e.Property(x => x.PreviousSha).HasMaxLength(AgentPresenceSnapshot.ShaMax);
            e.Property(x => x.UpdateReason).HasMaxLength(AgentPresenceSnapshot.UpdateReasonMax);

            // Só o agente deste módulo pode ter o resumo; revogar não apaga o histórico que a tela ainda mostra.
            e.HasOne<Agent>().WithOne().HasForeignKey<AgentPresenceSnapshot>(x => x.AgentId).OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<AgentOutage>(e =>
        {
            e.ToTable("agent_outages");
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).ValueGeneratedNever();

            // Uma queda aberta por agente: dois ciclos do monitor (ou duas instâncias) nunca abrem a mesma queda duas vezes.
            e.HasIndex(x => x.AgentId).IsUnique().HasFilter("recovered_at IS NULL").HasDatabaseName("ux_agent_outages_open");
            e.HasIndex(x => x.DetectedAt);
            e.HasOne<Agent>().WithMany().HasForeignKey(x => x.AgentId).OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<AgentDiagnosticEvent>(e =>
        {
            e.ToTable("agent_diagnostic_events");
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.Kind).HasMaxLength(AgentDiagnosticEvent.KindMax).IsRequired();
            e.Property(x => x.Severity).HasMaxLength(AgentDiagnosticEvent.SeverityMax).IsRequired();
            e.Property(x => x.Component).HasMaxLength(AgentDiagnosticEvent.ComponentMax);
            e.Property(x => x.Detail).HasMaxLength(AgentDiagnosticEvent.DetailMax).IsRequired();

            // O agente reenvia o mesmo lote depois de uma queda de conexão: o id do evento é único por agente.
            e.HasIndex(x => new { x.AgentId, x.EventId }).IsUnique();
            e.HasIndex(x => new { x.AgentId, x.At });
            e.HasOne<Agent>().WithMany().HasForeignKey(x => x.AgentId).OnDelete(DeleteBehavior.Cascade);
        });

        // Telemetria de erros do app: tabela solta (nenhuma chave para outra tabela nem para outro schema); a conta é só um valor (UserId).
        modelBuilder.Entity<ClientEvent>(e =>
        {
            e.ToTable("client_events");
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.Kind).HasMaxLength(ClientEvent.KindMax).IsRequired();
            e.Property(x => x.Module).HasMaxLength(ClientEvent.ModuleMax).IsRequired();
            e.Property(x => x.Code).HasMaxLength(ClientEvent.CodeMax);
            e.Property(x => x.TraceId).HasMaxLength(ClientEvent.TraceIdMax);
            e.Property(x => x.Transport).HasMaxLength(ClientEvent.TransportMax);
            e.Property(x => x.Visibility).HasMaxLength(ClientEvent.VisibilityMax).IsRequired();
            e.Property(x => x.Route).HasMaxLength(ClientEvent.RouteMax).IsRequired();
            e.Property(x => x.Api).HasMaxLength(ClientEvent.RouteMax);
            e.Property(x => x.Version).HasMaxLength(ClientEvent.VersionMax);

            // O app reenvia o mesmo lote depois de uma queda de conexão: o id do evento é único.
            e.HasIndex(x => x.EventId).IsUnique();
            e.HasIndex(x => x.At);
            e.HasIndex(x => new { x.UserId, x.At });
        });

        modelBuilder.Entity<AgentBeacon>(e =>
        {
            e.ToTable("agent_beacons");

            // Uma linha por agente, sobrescrita a cada baliza: o volume do banco não depende de quanto o PC insiste.
            e.HasKey(x => x.AgentId);
            e.Property(x => x.AgentId).ValueGeneratedNever();
            e.Property(x => x.LastStage).HasMaxLength(AgentBeacon.StageMax);
            e.Property(x => x.LastCode).HasMaxLength(AgentBeacon.CodeMax);
            e.Property(x => x.Version).HasMaxLength(AgentBeacon.VersionMax);
            e.Property(x => x.Os).HasMaxLength(AgentBeacon.OsMax);
            e.Property(x => x.LastRejectReason).HasMaxLength(AgentBeacon.ReasonMax);
            e.HasOne<Agent>().WithOne().HasForeignKey<AgentBeacon>(x => x.AgentId).OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<PcPowerOutcomeReceipt>(e =>
        {
            e.ToTable("pc_power_outcome_receipts");

            // O mesmo desfecho da mesma contagem do mesmo agente entra uma vez só: a inclusão usa ON CONFLICT DO NOTHING nesta chave.
            e.HasKey(x => new { x.AgentId, x.CountdownId, x.Outcome });
            e.Property(x => x.Outcome).HasMaxLength(PcPowerOutcomeReceipt.OutcomeMax);

            // A limpeza diária apaga pelo tempo.
            e.HasIndex(x => x.RecordedAt);
            e.HasOne<Agent>().WithMany().HasForeignKey(x => x.AgentId).OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<PcShareLink>(e =>
        {
            e.ToTable("pc_share_links");
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.SecretHash).HasColumnType("bytea").IsRequired();
            // The secret presented is looked up by its hash.
            e.HasIndex(x => x.SecretHash).IsUnique();
            e.HasIndex(x => x.AgentId);
            e.HasOne<Agent>().WithMany().HasForeignKey(x => x.AgentId).OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<PcMember>(e =>
        {
            e.ToTable("pc_members");
            e.HasKey(x => new { x.AgentId, x.UserId });

            // Every reading leaves out the access that ended, without having to remember to; only accepting a link and the cleanup see it.
            e.HasQueryFilter(x => x.RemovedAt == null);
            e.HasIndex(x => x.UserId);
            e.HasOne<Agent>().WithMany().HasForeignKey(x => x.AgentId).OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<PcMemberShutdown>(e =>
        {
            e.ToTable("pc_member_shutdowns");
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.DeviceId).HasMaxLength(64);
            e.Property(x => x.DeviceName).HasMaxLength(100);

            // The default is for the previous API version, which does not know the column.
            e.Property(x => x.AwaitingReply).HasDefaultValue(false);

            // No foreign key to the member: who received the PC from a family has no row there. Each line leaves when its hour has passed.
            e.HasIndex(x => new { x.AgentId, x.UserId });
        });

        modelBuilder.Entity<PcUsage>(e =>
        {
            e.ToTable("pc_usage");
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).ValueGeneratedNever();

            // No foreign key: the lines of all the accounts are written together, and one must not stop the others.
            e.HasIndex(x => new { x.UserId, x.LastAt });
        });

        modelBuilder.Entity<PairingAuditEntry>(e =>
        {
            e.ToTable("pairing_audit");
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.Event).HasMaxLength(40).IsRequired();
            e.Property(x => x.Ip).HasMaxLength(AuditText.IpMax);
            e.Property(x => x.UserAgent).HasMaxLength(AuditText.UserAgentMax);
            e.HasIndex(x => x.OccurredAt);

            // Sem FK de propósito: a trilha sobrevive ao agente e ao pedido, e o usuário é de outro módulo.
            e.HasIndex(x => x.AgentId);
        });

        modelBuilder.AddOutbox().AddDeadLetters();
    }
}

/// <summary>Usada só pelo dotnet ef (migrations e bundle); lê <c>UNIOVER_MIGRATIONS_CONNECTION</c>.</summary>
public sealed class DevicesDesignTimeFactory : ModuleDesignTimeFactory<DevicesDbContext>
{
    protected override string Schema => DevicesDbContext.SchemaName;

    protected override DevicesDbContext Create(DbContextOptions<DevicesDbContext> options) => new(options);
}
