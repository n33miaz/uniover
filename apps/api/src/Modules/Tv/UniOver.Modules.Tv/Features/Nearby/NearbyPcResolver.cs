using Microsoft.Extensions.Logging;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Config;

namespace UniOver.Modules.Tv.Features.Nearby;

/// <summary>The PC chosen for a discovery and why: <see cref="SameNetwork"/>, <see cref="FallbackRecent"/> or <see cref="None"/>.</summary>
internal sealed record NearbyPcChoice(string? Slug, string? Name, string Reason)
{
    public const string SameNetwork = "same_network";
    public const string FallbackRecent = "fallback_recent";
    public const string None = "none";
}

/// <summary>
/// When the phone does not name a PC, picks the one to scan from the PCs this account may search with
/// (<see cref="TvLinkedAgents.SearchableSlugsAsync"/>) and that are connected now:
/// the one on the phone's network (same public address), else the most recently seen. PCs that can scan come first, so a
/// recent PC with an old agent never hides one that can answer. Only reads what the API already keeps.
/// </summary>
internal sealed partial class NearbyPcResolver(
    TvLinkedAgents linked, IAgentDirectory directory, IAgentPresenceReader presence, IAgentNetwork network,
    ILogger<NearbyPcResolver> logger)
{
    public async Task<NearbyPcChoice> ResolveAsync(Guid userId, bool isAdministrator, string? phoneIp, CancellationToken cancellationToken)
    {
        var slugs = await linked.SearchableSlugsAsync(userId, isAdministrator, cancellationToken);
        var connected = new List<(string Slug, AgentPresenceInfo Info)>();
        foreach (var slug in slugs.Order(StringComparer.Ordinal))
        {
            if (presence.Get(slug) is { Connected: true } info)
            {
                connected.Add((slug, info));
            }
        }

        var best = connected
            .OrderByDescending(c => c.Info.Capabilities.Contains(TvCapabilities.DiscoveryV1, StringComparer.Ordinal))
            .ThenByDescending(c => network.IsOnSameNetwork(c.Slug, phoneIp))
            .ThenByDescending(c => c.Info.LastMessageAt ?? c.Info.ConnectedSince ?? DateTimeOffset.MinValue)
            .Select(c => ((string Slug, AgentPresenceInfo Info)?)c)
            .FirstOrDefault();
        if (best is not { } chosen)
        {
            LogChoice(userId, "-", NearbyPcChoice.None);
            return new NearbyPcChoice(null, null, NearbyPcChoice.None);
        }

        var reason = network.IsOnSameNetwork(chosen.Slug, phoneIp) ? NearbyPcChoice.SameNetwork : NearbyPcChoice.FallbackRecent;
        var name = (await directory.FindAsync(chosen.Slug, cancellationToken))?.Name;
        LogChoice(userId, chosen.Slug, reason);
        return new NearbyPcChoice(chosen.Slug, name, reason);
    }

    [LoggerMessage(Level = LogLevel.Information, Message = "TV discovery PC chosen: user={UserId} agent={Agent} reason={Reason}")]
    private partial void LogChoice(Guid userId, string agent, string reason);
}
