using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using UniOver.Modules.Devices.Persistence;

namespace UniOver.Modules.Devices.Features.PcUsageTime;

/// <summary>
/// Writes the use of the PCs, one command for all of it, at most once in <see cref="PcUsageTimeOptions.SaveSeconds"/> and when the API
/// stops. With no PC in use it sleeps in memory and does not wake the database.
/// </summary>
internal sealed partial class PcUsageWriter(
    PcUsageLedger ledger, IServiceScopeFactory scopes, TimeProvider time, IOptions<DevicesModuleOptions> options, ILogger<PcUsageWriter> logger)
    : BackgroundService
{
    private static readonly TimeSpan Idle = TimeSpan.FromDays(1);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try
        {
            while (true)
            {
                if (ledger.Pending().Count == 0)
                {
                    await ledger.Wake.WaitAsync(Idle, time, stoppingToken);
                    continue;
                }

                await Task.Delay(options.Value.PcUsageTime.SaveInterval, time, stoppingToken);
                await SaveAsync(stoppingToken);
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // The API is stopping: StopAsync writes what is left.
        }
    }

    public override async Task StopAsync(CancellationToken cancellationToken)
    {
        await base.StopAsync(cancellationToken);
        await SaveAsync(cancellationToken);
    }

    /// <summary>Writes what is pending. A failure is logged and what was not written waits for the next time.</summary>
    internal async Task SaveAsync(CancellationToken cancellationToken)
    {
        var uses = ledger.Pending();
        if (uses.Count == 0)
        {
            return;
        }

        try
        {
            await using var scope = scopes.CreateAsyncScope();
            await WriteAsync(scope.ServiceProvider.GetRequiredService<DevicesDbContext>(), uses, cancellationToken);
            ledger.Written(uses);
        }
#pragma warning disable CA1031 // The time of use is a measure: it must not stop the API, and the next round tries again.
        catch (Exception ex) when (ex is not OperationCanceledException)
#pragma warning restore CA1031
        {
            LogNotWritten(ex.GetType().Name);
        }
    }

    /// <summary>The same stretch written again only grows: a repeated or late write never takes time away nor counts it twice.</summary>
    private static Task<int> WriteAsync(DevicesDbContext db, IReadOnlyList<PcUse> uses, CancellationToken cancellationToken)
    {
        var ids = uses.Select(u => u.Id).ToArray();
        var users = uses.Select(u => u.UserId).ToArray();
        var agents = uses.Select(u => u.AgentId).ToArray();
        var starts = uses.Select(u => u.From).ToArray();
        var ends = uses.Select(u => u.To).ToArray();
        var actions = uses.Select(u => u.Actions).ToArray();
        return db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO devices.pc_usage AS saved (id, user_id, agent_id, started_at, last_at, actions)
            SELECT * FROM unnest({ids}, {users}, {agents}, {starts}, {ends}, {actions})
            ON CONFLICT (id) DO UPDATE SET
              last_at = greatest(saved.last_at, excluded.last_at), actions = greatest(saved.actions, excluded.actions)
            """,
            cancellationToken);
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "O tempo de uso dos computadores não foi gravado ({Error}): nova tentativa em seguida.")]
    private partial void LogNotWritten(string error);
}

internal static class PcUsageRetention
{
    public static Task<int> PurgeExpiredAsync(
        DevicesDbContext db, TimeProvider time, TimeSpan retention, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(time);
        var floor = time.GetUtcNow() - retention;
        return db.PcUsage.Where(u => u.LastAt < floor).ExecuteDeleteAsync(cancellationToken);
    }
}
