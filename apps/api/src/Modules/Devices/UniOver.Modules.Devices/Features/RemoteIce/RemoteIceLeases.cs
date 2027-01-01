using System.Threading.Channels;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Security;
using UniOver.Modules.Identity.Contracts;

namespace UniOver.Modules.Devices.Features.RemoteIce;

/// <summary>A relay key that was handed out: of which account, login session and PC, and the channel that took it.</summary>
internal sealed record RemoteIceLease(
    Guid GrantId, Guid UserId, Guid SessionFamily, Guid AgentId, string Username, DateTimeOffset ExpiresAt, Guid? ChannelId = null)
{
    public override string ToString() => $"{nameof(RemoteIceLease)} {GrantId:N}";
}

/// <summary>
/// The keys alive, in memory. The browser needs the key before it writes its offer, so the key waits here for the offer that names it, and
/// ends with the channel of that offer, whatever closes it. A key no offer took ends when its account asks for another, or with the login or
/// the PC permission. After a restart only the validity of the key ends it.
/// </summary>
internal sealed class RemoteIceLeases(TimeProvider time)
{
    private readonly object _gate = new();
    private readonly List<RemoteIceLease> _leases = [];
    private readonly Channel<RemoteIceLease> _ended = Channel.CreateUnbounded<RemoteIceLease>();

    /// <summary>The keys to cancel when the channel or the access ends.</summary>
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
    /// Completes a key held without a user name while the provider was asked. False when the access ended in between: the key goes to be
    /// cancelled.
    /// </summary>
    public bool Confirm(RemoteIceLease lease)
    {
        lock (_gate)
        {
            var index = _leases.FindIndex(l => l.GrantId == lease.GrantId);
            if (index < 0)
            {
                _ended.Writer.TryWrite(lease);
                return false;
            }

            _leases[index] = lease;
            return true;
        }
    }

    /// <summary>The provider gave no key.</summary>
    public void Discard(Guid grantId)
    {
        lock (_gate)
        {
            _leases.RemoveAll(l => l.GrantId == grantId);
        }
    }

    /// <summary>
    /// Removes the keys of the account that no offer took, for the caller to cancel. One still being asked of the provider stays: a request
    /// that may yet be refused does not undo another.
    /// </summary>
    public IReadOnlyList<RemoteIceLease> TakeUnclaimed(Guid userId)
    {
        lock (_gate)
        {
            var found = _leases.Where(l => l.UserId == userId && l.ChannelId is null && l.Username.Length > 0
                && l.ExpiresAt > time.GetUtcNow()).ToList();
            _leases.RemoveAll(found.Contains);
            return found;
        }
    }

    /// <summary>The access ended: the unclaimed keys of these logins are cancelled, and one still being asked for is when it arrives.</summary>
    public void EndUnclaimed(Guid userId, Func<Guid, bool> ofLogin)
    {
        lock (_gate)
        {
            foreach (var lease in _leases.Where(l => l.UserId == userId && l.ChannelId is null && ofLogin(l.SessionFamily)).ToList())
            {
                _leases.Remove(lease);
                if (lease.Username.Length > 0 && lease.ExpiresAt > time.GetUtcNow())
                {
                    _ended.Writer.TryWrite(lease);
                }
            }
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

/// <summary>The login or the PC permission ended: no offer can take the keys still waiting, so they are cancelled.</summary>
internal sealed class RemoteIceAccessListener(RemoteIceLeases leases) : IUserAccessListener
{
    public Task ChangedAsync(UserAccessChange change, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(change);

        Func<Guid, bool>? ended = change.Kind switch
        {
            UserAccessChangeKind.SessionEnded => family => family == change.SessionId,
            UserAccessChangeKind.SessionsEnded => family => family != change.SessionId,
            UserAccessChangeKind.AccountDisabled => _ => true,
            UserAccessChangeKind.ModuleRemoved when change.Module == AccessPermissions.PcModule => _ => true,
            _ => null,
        };
        if (ended is not null)
        {
            leases.EndUnclaimed(change.UserId, ended);
        }

        return Task.CompletedTask;
    }
}

/// <summary>Cancels one key at the provider and writes it in the trail.</summary>
internal sealed class RemoteIceRevoker(IRemoteIceProvider provider, PairingAuditWriter audit, DevicesDbContext db)
{
    public async Task RevokeAsync(RemoteIceLease lease, CancellationToken cancellationToken)
    {
        var revoked = await provider.RevokeAsync(lease.Username, cancellationToken);
        audit.Add(
            revoked ? PairingEvents.PcRemoteIceRevoked : PairingEvents.PcRemoteIceFailed,
            new ClientInfo(null, null), lease.AgentId, lease.GrantId, lease.UserId);
        await db.SaveChangesAsync(cancellationToken);
    }
}

/// <summary>Says at the start why no key is issued: the estimate of the ceiling was not accepted, or a value of the key is missing or malformed.</summary>
internal sealed partial class RemoteIceStartupNotice(
    IOptionsMonitor<DevicesModuleOptions> options, ILogger<RemoteIceStartupNotice> logger) : IHostedService
{
    public Task StartAsync(CancellationToken cancellationToken)
    {
        if (options.CurrentValue.RemoteIce is { Enabled: true, AcceptEstimatedCeiling: false })
        {
            LogNotAccepted();
        }

        if (options.CurrentValue.RemoteIce is { Issues: true, MissingOptions: { Count: > 0 } missing })
        {
            LogMissing(string.Join(", ", missing));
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

    [LoggerMessage(Level = LogLevel.Warning, Message = "Modules:Devices:RemoteIce is enabled without its key ({Missing}), so no relay key is "
        + "issued and the channel stays direct. Set the missing values and restart the API.")]
    private partial void LogMissing(string missing);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Modules:Devices:RemoteIce:{Option} has a character that is not accepted (a space, a line "
        + "break or a non-ASCII letter, for example), so no relay key is issued and the channel stays direct. Fix the value and restart the API.")]
    private partial void LogMalformed(string option);
}

/// <summary>Cancels at the provider the keys whose channel or access ended. It sleeps until there is one, and never wakes the database without it.</summary>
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
                await scope.ServiceProvider.GetRequiredService<RemoteIceRevoker>().RevokeAsync(lease, stoppingToken);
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
