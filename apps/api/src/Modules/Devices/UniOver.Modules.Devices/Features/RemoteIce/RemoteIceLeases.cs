using System.Threading.Channels;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Security;

namespace UniOver.Modules.Devices.Features.RemoteIce;

/// <summary>A relay key that was handed out: of which account, login session and PC, and the channel that took it.</summary>
internal sealed record RemoteIceLease(
    Guid GrantId, Guid UserId, Guid SessionFamily, Guid AgentId, string Username, DateTimeOffset ExpiresAt, Guid? ChannelId = null)
{
    public override string ToString() => $"{nameof(RemoteIceLease)} {GrantId:N}";
}

/// <summary>
/// The keys alive, in memory. The browser needs the key before it writes its offer, so the key waits here for the offer that names it, and
/// ends with the channel of that offer, whatever closes it. After a restart only the validity of the key ends it.
/// </summary>
internal sealed class RemoteIceLeases(TimeProvider time)
{
    private readonly object _gate = new();
    private readonly List<RemoteIceLease> _leases = [];
    private readonly Channel<RemoteIceLease> _ended = Channel.CreateUnbounded<RemoteIceLease>();

    /// <summary>The keys to cancel at the provider.</summary>
    public ChannelReader<RemoteIceLease> Ended => _ended.Reader;

    public void Hold(RemoteIceLease lease)
    {
        lock (_gate)
        {
            _leases.RemoveAll(l => l.ExpiresAt <= time.GetUtcNow());
            _leases.Add(lease);
        }
    }

    /// <summary>
    /// Ties a key to the channel of the offer that named it: once, and only to a channel that carries the PC, of the same account, login
    /// session and PC. The answer never says which of these failed.
    /// </summary>
    public bool TryTake(Guid grantId, PcRtcSession channel)
    {
        lock (_gate)
        {
            var index = _leases.FindIndex(l => l.GrantId == grantId && l.ChannelId is null && l.ExpiresAt > time.GetUtcNow()
                && l.UserId == channel.UserId && l.SessionFamily == channel.SessionFamily && l.AgentId == channel.AgentId);
            if (index < 0 || !channel.Scopes.HasFlag(PcRtcScopes.Pc))
            {
                return false;
            }

            _leases[index] = _leases[index] with { ChannelId = channel.Id };
            return true;
        }
    }

    public void ChannelClosed(Guid channelId)
    {
        lock (_gate)
        {
            foreach (var lease in _leases.Where(l => l.ChannelId == channelId).ToList())
            {
                _leases.Remove(lease);
                if (lease.ExpiresAt > time.GetUtcNow())
                {
                    _ended.Writer.TryWrite(lease);
                }
            }
        }
    }
}

/// <summary>Says at the start why no key is issued: the estimate of the ceiling was not accepted, or a value of the key is malformed.</summary>
internal sealed partial class RemoteIceStartupNotice(
    IOptionsMonitor<DevicesModuleOptions> options, ILogger<RemoteIceStartupNotice> logger) : IHostedService
{
    public Task StartAsync(CancellationToken cancellationToken)
    {
        if (options.CurrentValue.RemoteIce is { Enabled: true, AcceptEstimatedCeiling: false })
        {
            LogNotAccepted();
        }

        foreach (var option in options.CurrentValue.RemoteIce.MalformedOptions)
        {
            LogMalformed(option);
        }

        return Task.CompletedTask;
    }

    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    [LoggerMessage(Level = LogLevel.Warning, Message = "Modules:Devices:RemoteIce is enabled but issues no relay key: MonthlyGigabytes is an "
        + "estimate, real use can pass it and the provider can charge for the excess. Set AcceptEstimatedCeiling to true to accept this.")]
    private partial void LogNotAccepted();

    [LoggerMessage(Level = LogLevel.Warning, Message = "Modules:Devices:RemoteIce:{Option} has a character that is not accepted (a space, a line "
        + "break or a non-ASCII letter, for example), so no relay key is issued and the channel stays direct. Fix the value and restart the API.")]
    private partial void LogMalformed(string option);
}

/// <summary>Cancels at the provider the keys whose channel closed. It sleeps until there is one, and never wakes the database without it.</summary>
internal sealed partial class RemoteIceRevocations(
    RemoteIceLeases leases, IServiceScopeFactory scopes, ILogger<RemoteIceRevocations> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await foreach (var lease in leases.Ended.ReadAllAsync(stoppingToken))
        {
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                var revoked = await scope.ServiceProvider.GetRequiredService<IRemoteIceProvider>().RevokeAsync(lease.Username, stoppingToken);
                scope.ServiceProvider.GetRequiredService<PairingAuditWriter>().Add(
                    revoked ? PairingEvents.PcRemoteIceRevoked : PairingEvents.PcRemoteIceFailed,
                    new ClientInfo(null, null), lease.AgentId, lease.GrantId, lease.UserId);
                await scope.ServiceProvider.GetRequiredService<DevicesDbContext>().SaveChangesAsync(stoppingToken);
            }
#pragma warning disable CA1031 // One failure must not stop the next cancellations: this key ends by its validity.
            catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
#pragma warning restore CA1031
            {
                LogFailed(ex.GetType().Name);
            }
        }
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "The cancellation of a relay key failed ({Error}).")]
    private partial void LogFailed(string error);
}
