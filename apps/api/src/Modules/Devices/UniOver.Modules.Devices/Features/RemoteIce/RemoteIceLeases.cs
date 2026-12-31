using System.Threading.Channels;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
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
/// The keys alive, in memory. The browser needs the key before it writes its offer, so the key waits here for the next channel of the same
/// account, login session and PC, and ends with that channel, whatever closes it. After a restart only the validity of the key ends it.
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

    public void ChannelOpened(PcRtcSession channel)
    {
        lock (_gate)
        {
            var index = _leases.FindIndex(l => l.ChannelId is null && l.UserId == channel.UserId
                && l.SessionFamily == channel.SessionFamily && l.AgentId == channel.AgentId);
            if (index >= 0)
            {
                _leases[index] = _leases[index] with { ChannelId = channel.Id };
            }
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
