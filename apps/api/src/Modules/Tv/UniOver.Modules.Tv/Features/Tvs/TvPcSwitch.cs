using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Features.Config;
using UniOver.Modules.Tv.Features.Nearby;
using UniOver.Modules.Tv.Persistence;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Features.Tvs;

/// <summary>
/// Starts <see cref="TvPcSwitch"/> behind a request that uses a TV whose PC does not reach it. There is no timer: a TV that nobody uses
/// starts no search in a home and wakes no database. Each TV rests between two looks, which also keeps it from going back and forth.
/// </summary>
internal sealed partial class TvPcSwitchWorker(
    IServiceScopeFactory scopes, IAgentPresenceReader pcs, ITvAgentPresence presence, ITvStateStore states, TimeProvider time,
    IOptions<TvModuleOptions> options, IHostApplicationLifetime lifetime, ILogger<TvPcSwitchWorker> logger)
{
    private readonly ConcurrentDictionary<Guid, DateTimeOffset> _looked = new();

    /// <summary>The PC is here, and can look for TVs and be pointed at one.</summary>
    public static bool CanTake(AgentPresenceInfo? pc) => pc is { Connected: true }
        && pc.Capabilities.Contains(TvCapabilities.DiscoveryV1, StringComparer.Ordinal)
        && pc.Capabilities.Contains(TvCapabilities.SelectV1, StringComparer.Ordinal);

    /// <summary>
    /// The PC has been away for longer than a restart takes, or says that it has no connection to its TV. A TV that is off, that did not
    /// give its permission or of which nothing is known does not count.
    /// </summary>
    public bool IsLost(string agentSlug) => presence.OfflineSince(agentSlug) is { } since
        ? time.GetUtcNow() - since >= options.Value.PcLost
        : presence.IsOnline(agentSlug) && states.Last(agentSlug)?.Connection == TvStateText.ConnectionDisconnected;

    /// <summary>A request just read this TV. Costs only memory, and the request never waits.</summary>
    public void Seen(Guid tvId, string? agentSlug)
    {
        if (!options.Value.SwitchLostPc || agentSlug is null || !IsLost(agentSlug)
            || !pcs.All().Any(pc => pc.AgentId != agentSlug && CanTake(pc)))
        {
            return;
        }

        var now = time.GetUtcNow();
        var last = _looked.GetOrAdd(tvId, DateTimeOffset.MinValue);
        if (now - last >= options.Value.PcSwitchRest && _looked.TryUpdate(tvId, now, last))
        {
            _ = Task.Run(() => LookAsync(tvId, agentSlug));
        }
    }

    private async Task LookAsync(Guid tvId, string agentSlug)
    {
        try
        {
            await using var scope = scopes.CreateAsyncScope();
            await scope.ServiceProvider.GetRequiredService<TvPcSwitch>().TryAsync(tvId, agentSlug, lifetime.ApplicationStopping);
        }
#pragma warning disable CA1031 // Nobody waits for it: the TV stays as it is, and its next use after the rest tries again.
        catch (Exception ex)
#pragma warning restore CA1031
        {
            if (!lifetime.ApplicationStopping.IsCancellationRequested)
            {
                LogFailed(ex.GetType().Name);
            }
        }
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "Another PC for a TV could not be looked for ({ErrorType}).")]
    private partial void LogFailed(string errorType);
}

/// <summary>
/// Gives a TV whose PC does not reach it to another PC that does. Only a PC that the same account paired, since the TV of a PC belongs to
/// who paired it (ADR 0043), only one that the TV already obeyed, and only one that has no TV: taking it from another one is for a person
/// to ask (<see cref="OpenTvHandler"/>). It is the same TV only by what identifies the device, never by its name or address.
/// </summary>
internal sealed class TvPcSwitch(
    TvDbContext db, TvPcSwitchWorker worker, TvAppIcons owners, TvLinkedAgents linked, IAgentPresenceReader presence, NearbyTvsHandler nearby,
    NearbyTvChoices choices, SharedPcHolds holds, ITvCommandSender sender, ITvStateStore states, ManageTvsHandler tvs, ITvCommandAudit audit,
    TimeProvider time)
{
    private const string Ok = "ok";

    /// <summary>True when the TV went to another PC.</summary>
    public async Task<bool> TryAsync(Guid tvId, string agentSlug, CancellationToken cancellationToken)
    {
        var nearbyId = await db.Tvs.Where(t => t.Id == tvId && t.AgentSlug == agentSlug).Select(t => t.NearbyId).SingleOrDefaultAsync(cancellationToken);
        if (nearbyId is null || await owners.OwnerOfAsync(agentSlug, null, cancellationToken) is not { } owner)
        {
            return false;
        }

        var free = await FreePcsAsync(tvId, agentSlug, owner, cancellationToken);
        var origin = new TvCommandOrigin(owner, new ClientInfo(null, null));
        // A PC that is here answers for itself first: while it finds the TV, or cannot say, the TV stays with it.
        if (free.Count == 0 || (presence.Get(agentSlug) is { Connected: true }
            && (await nearby.SearchAsync(origin, agentSlug, cancellationToken) is not { Status: Ok } own || own.Items.Any(tv => tv.Id == nearbyId))))
        {
            return false;
        }

        foreach (var pc in free)
        {
            var found = await nearby.SearchAsync(origin, pc, cancellationToken);
            if (found.Status != Ok || found.Items.Any(tv => tv.Controlled && tv.Id != nearbyId)
                || found.Items.Where(tv => tv.Id == nearbyId).ToList() is not [var same])
            {
                continue;
            }

            return !MayBeAnAddress(nearbyId, same.Kind, presence.Get(agentSlug)?.Host?.TvHost) && IsIdle(pc)
                && await SwitchAsync(origin, tvId, agentSlug, new PcHandover(pc, nearbyId, null, null));
        }

        return false;
    }

    /// <summary>
    /// A TV that identifies itself by nothing gets its id from its address, which another TV has in another home. The id does not tell which
    /// kind it is, so it is compared with the ones that the addresses around the TV give, as the agents make and made them. True also when
    /// the address is not known.
    /// </summary>
    internal static bool MayBeAnAddress(string nearbyId, string kind, string? host)
    {
        if (!IPAddress.TryParse(host, out var address) || address.AddressFamily != AddressFamily.InterNetwork)
        {
            return true;
        }

        var text = address.ToString();
        var network = text[..(text.LastIndexOf('.') + 1)];
        return Enumerable.Range(0, 256).Any(last => Gives($"address:{kind}:{network}{last}") || Gives($"{kind}:{network}{last}"));

        bool Gives(string basis) => string.Equals(
            Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes("uniover-nearby:" + basis)))[..16], nearbyId, StringComparison.Ordinal);
    }

    /// <summary>Nobody is connecting a TV through the PC, or switching it.</summary>
    private bool IsIdle(string agentSlug) => holds.Of(agentSlug) is null && choices.Mark(agentSlug) is not null;

    /// <summary>
    /// Only PCs that this TV already obeyed, since they have its permission. Another one would ask for it on the TV, and a TV that was
    /// allowed once is never asked again.
    /// </summary>
    private async Task<List<string>> FreePcsAsync(Guid tvId, string agentSlug, Guid owner, CancellationToken cancellationToken)
    {
        var able = (await linked.SlugsAsync(owner, cancellationToken))
            .Where(pc => pc != agentSlug && TvPcSwitchWorker.CanTake(presence.Get(pc)) && IsIdle(pc)).ToList();
        var taken = await db.Tvs.Where(t => t.AgentSlug != null && able.Contains(t.AgentSlug)).Select(t => t.AgentSlug!).ToListAsync(cancellationToken);
        var obeyed = await db.CommandAudit
            .Where(c => c.TvId == tvId && c.Ok && c.AgentId != null && able.Contains(c.AgentId) && JoinedTvs.Answers.Contains(c.Command))
            .Select(c => c.AgentId!).Distinct().ToListAsync(cancellationToken);
        return [.. obeyed.Except(taken).Order(StringComparer.Ordinal)];
    }

    /// <summary>
    /// The TV stays with its PC until the other one confirms. When the answer is lost nothing is written, and the hold says for a while that
    /// the other PC may be in use.
    /// </summary>
    private async Task<bool> SwitchAsync(TvCommandOrigin origin, Guid tvId, string former, PcHandover pc)
    {
        var (owner, slug) = (origin.UserId, pc.AgentSlug);
        var attempt = choices.Begin(slug, owner);
        bool IsCurrent() => choices.IsCurrent(attempt) && worker.IsLost(former);
        try
        {
            holds.Choose(slug, owner);
            // With no TV to leave it only confirms, under the same rules as any switch, that the PC still has none.
            if (!await tvs.LeaveAsync(null, pc, owner, IsCurrent))
            {
                Stayed();
                return false;
            }

            var outcome = await sender.RequestAsync(slug, TvMessages.Select(pc.NearbyId), SelectNearbyTvHandler.SelectTimeout, CancellationToken.None);
            var moved = false;
            if (SelectNearbyTvHandler.SurelyStayed(outcome))
            {
                Stayed();
            }
            else
            {
                // What the PC said may be about another TV.
                states.Forget(slug);
                moved = outcome.IsDelivered && await tvs.MoveToPcAsync(tvId, former, pc, owner, IsCurrent);
            }

            await RecordAsync(TvCommandNames.Select, null, outcome);
            if (moved)
            {
                choices.Switched(attempt, pc.NearbyId);
                choices.Settle(slug);
                holds.End(slug);
                await RecordAsync(TvCommandNames.ConfigBind, slug, outcome);
                await tvs.AlignAfterSwitchAsync(former);
                await tvs.AlignAfterSwitchAsync(slug);
            }

            return moved;
        }
        finally
        {
            choices.Forget(attempt);
        }

        void Stayed()
        {
            if (choices.IsCurrent(attempt))
            {
                holds.Restore(slug, owner, null);
            }

            choices.Stayed(attempt);
        }

        Task RecordAsync(string command, string? detail, TvSendOutcome outcome) => audit.RecordAsync(
            CommandAuditEntry.Create(
                owner, slug, command, detail, outcome.IsDelivered, outcome.IsDelivered ? null : outcome.ErrorCode ?? outcome.Status.ToString(),
                (int)outcome.Latency.TotalMilliseconds, origin.Client, time.GetUtcNow(), tvId),
            CancellationToken.None);
    }
}
