using System.Diagnostics.CodeAnalysis;
using System.Threading.Channels;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.Modules.Identity.Features.SessionEnds;

/// <summary>One ended session, with only what is counted.</summary>
internal readonly record struct SessionEnd(DateOnly Day, string Reason, string Browser, string Platform, string Installed);

/// <summary>
/// Bounded queue in memory: signing out and refreshing never wait for the count nor fail because of it. With the queue full (the
/// database away for long) the newest ends are not counted; the log line of each one is still written.
/// </summary>
internal sealed class SessionEndCounter(TimeProvider time)
{
    internal const int Capacity = 1000;

    private readonly Channel<SessionEnd> _channel = Channel.CreateBounded<SessionEnd>(
        new BoundedChannelOptions(Capacity) { SingleReader = true, FullMode = BoundedChannelFullMode.Wait });

    public void Add(string reason, string browser, string platform, string installed) =>
        _channel.Writer.TryWrite(new SessionEnd(DateOnly.FromDateTime(time.GetUtcNow().UtcDateTime), reason, browser, platform, installed));

    public ValueTask<bool> WaitAsync(CancellationToken cancellationToken) => _channel.Reader.WaitToReadAsync(cancellationToken);

    /// <summary>Everything waiting now, added up: many ends of the same kind are one write.</summary>
    public IReadOnlyDictionary<SessionEnd, long> Take()
    {
        var counts = new Dictionary<SessionEnd, long>();
        while (counts.Count < Capacity && _channel.Reader.TryRead(out var end))
        {
            counts[end] = counts.GetValueOrDefault(end) + 1;
        }

        return counts;
    }
}

/// <summary>Stores the counts outside the request. A crash loses only what was still waiting; a normal stop stores it first.</summary>
internal sealed partial class SessionEndCountWorker(
    SessionEndCounter counter, IServiceScopeFactory scopes, ILogger<SessionEndCountWorker> logger) : BackgroundService
{
    private static readonly TimeSpan _lastStoreLimit = TimeSpan.FromSeconds(3);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try
        {
            while (await counter.WaitAsync(stoppingToken))
            {
                // Without the stopping token: a batch already taken from the queue is finished, within the limits of the connection.
                await StoreAsync(counter.Take(), CancellationToken.None);
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            using var limit = new CancellationTokenSource(_lastStoreLimit);
            await StoreAsync(counter.Take(), limit.Token);
        }
    }

    [SuppressMessage("Design", "CA1031:Do not catch general exception types", Justification = "A count that fails must not stop the host.")]
    private async Task StoreAsync(IReadOnlyDictionary<SessionEnd, long> counts, CancellationToken cancellationToken)
    {
        if (counts.Count == 0)
        {
            return;
        }

        try
        {
            await using var scope = scopes.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<IdentityDbContext>();
            foreach (var (end, count) in counts)
            {
                await db.Database.ExecuteSqlAsync(
                    $"""
                    INSERT INTO identity.session_ends AS stored (day, reason, browser, platform, installed, count)
                    VALUES ({end.Day}, {end.Reason}, {end.Browser}, {end.Platform}, {end.Installed}, {count})
                    ON CONFLICT (day, reason, browser, platform, installed) DO UPDATE SET count = stored.count + EXCLUDED.count
                    """,
                    cancellationToken);
            }
        }
        catch (Exception error)
        {
            NotStored(error.GetType().Name);
        }
    }

    [LoggerMessage(EventId = 1, Level = LogLevel.Warning, Message = "Some ended sessions were not counted: {ErrorType}.")]
    private partial void NotStored(string errorType);
}
