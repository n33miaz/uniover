using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Npgsql;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Security;

namespace UniOver.Modules.Devices.Features.StartPairing;

internal sealed record StartPairingCommand(
    string AgentName, string Platform, string AgentVersion, ClientInfo Client, string? MachineHash = null);

internal sealed record StartPairingResult(
    bool TooManyActive,
    Guid PairingId = default,
    string? DeviceCode = null,
    string? UserCode = null,
    int ExpiresInSeconds = 0,
    int IntervalSeconds = 0,
    TimeSpan RetryAfter = default);

internal sealed class StartPairingHandler(
    DevicesDbContext db,
    PairingAuditWriter audit,
    TimeProvider time,
    IOptions<DevicesModuleOptions> options)
{
    private const string UniqueViolation = "23505";
    private const int CodeAttempts = 5;
    private const long ActivePairingLockKey = 0x6465_7669_6365_735F;

    /// <summary>Pedidos vencidos há mais que isto são apagados: a tabela não cresce e o código volta a ficar livre.</summary>
    private static readonly TimeSpan Retention = TimeSpan.FromHours(1);

    public async Task<StartPairingResult> HandleAsync(StartPairingCommand command, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(command);

        var settings = options.Value.Pairing;
        var now = time.GetUtcNow();
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        await db.Database.ExecuteSqlAsync($"SELECT pg_advisory_xact_lock({ActivePairingLockKey})", cancellationToken);

        // Limpeza oportunista (a rota é anônima e não há tarefa de fundo): nada pendente mais velho que a retenção sobra.
        var cutoff = now - Retention;
        await db.Pairings
            .Where(p => p.ExpiresAt < cutoff || (p.ConsumedAt != null && p.ConsumedAt < cutoff) || (p.DeniedAt != null && p.DeniedAt < cutoff))
            .ExecuteDeleteAsync(cancellationToken);

        var open = db.Pairings.Where(p => p.ExpiresAt > now && p.ApprovedAt == null && p.DeniedAt == null && p.ConsumedAt == null);
        var active = await open.CountAsync(cancellationToken);
        if (active >= settings.MaxActive
            || await CountOpenFromClientAsync(open, command, cutoff, cancellationToken) >= settings.MaxActivePerClient)
        {
            await transaction.CommitAsync(cancellationToken);
            return new StartPairingResult(true, RetryAfter: settings.MinPollInterval);
        }

        var slug = AgentSlug.Derive(command.AgentName);
        for (var attempt = 1; ; attempt++)
        {
            var (deviceCode, deviceCodeHash) = DeviceSecrets.NewDeviceCode();
            var userCode = UserCode.Generate();
            var pairing = PairingRequest.Create(
                deviceCodeHash, userCode, command.AgentName, slug, command.Platform, command.AgentVersion, now, settings.Validity,
                command.MachineHash);
            db.Pairings.Add(pairing);
            audit.Add(PairingEvents.Started, command.Client, pairingId: pairing.Id);

            try
            {
                await db.SaveChangesAsync(cancellationToken);
            }
            catch (DbUpdateException ex) when (attempt < CodeAttempts && IsUniqueViolation(ex))
            {
                // Colisão de código de usuário (probabilidade desprezível): descarta e sorteia outro.
                db.ChangeTracker.Clear();
                continue;
            }

            await transaction.CommitAsync(cancellationToken);
            return new StartPairingResult(
                false,
                pairing.Id,
                deviceCode,
                UserCode.Format(userCode),
                (int)settings.Validity.TotalSeconds,
                (int)settings.MinPollInterval.TotalSeconds);
        }
    }

    /// <summary>
    /// Pedidos abertos do mesmo cliente: mesmo IP (lido da auditoria de início, sem coluna nova no pedido) ou mesma
    /// identidade do PC. O maior dos dois vale, para que nem trocar a identidade nem trocar o IP fure o teto.
    /// </summary>
    private async Task<int> CountOpenFromClientAsync(
        IQueryable<PairingRequest> open, StartPairingCommand command, DateTimeOffset since, CancellationToken cancellationToken)
    {
        var fromClient = 0;
        if (AuditText.Truncate(command.Client.Ip, AuditText.IpMax) is { } ip)
        {
            var startedFromIp = db.PairingAudit
                .Where(a => a.Event == PairingEvents.Started && a.OccurredAt >= since && a.Ip == ip && a.PairingId != null)
                .Select(a => a.PairingId!.Value);
            fromClient = await open.CountAsync(p => startedFromIp.Contains(p.Id), cancellationToken);
        }

        if (command.MachineHash is { } machineHash)
        {
            fromClient = Math.Max(fromClient, await open.CountAsync(p => p.MachineHash == machineHash, cancellationToken));
        }

        return fromClient;
    }

    private static bool IsUniqueViolation(DbUpdateException ex) =>
        ex.InnerException is PostgresException { SqlState: UniqueViolation };
}
