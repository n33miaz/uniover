using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Features.Selection;
using UniOver.Modules.Tv.Persistence;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Features.Config;

/// <summary>De onde vem o computador da TV, em texto estável que a tela reconhece.</summary>
internal static class TvConfigSource
{
    /// <summary>Salvo no app pelo administrador.</summary>
    public const string Saved = "saved";

    /// <summary>Nada definido.</summary>
    public const string None = "none";

    public static string Of(TvAgentSource source) => source switch
    {
        TvAgentSource.Saved => Saved,
        _ => None,
    };
}

/// <summary>Como está o computador escolhido, em texto estável que a tela reconhece.</summary>
internal static class TvAgentStatus
{
    /// <summary>Pareado, não revogado e conectado agora.</summary>
    public const string Online = "online";

    /// <summary>Pareado e não revogado, mas sem conexão agora (desligado, sem rede ou a API acabou de subir).</summary>
    public const string Offline = "offline";

    /// <summary>Revogado: não recebe comando e não volta sem um novo pareamento.</summary>
    public const string Revoked = "revoked";

    /// <summary>Nenhum computador escolhido, ou um que nunca foi pareado.</summary>
    public const string Unknown = "unknown";
}

/// <summary>Um computador pareado que o administrador pode escolher para controlar a TV.</summary>
internal sealed record TvAgentChoice(string Slug, string Name, string Platform, bool Online);

/// <summary>
/// A configuração da TV padrão como o administrador a vê. <c>AgentSlug</c> e <c>AgentName</c> são nulos quando nada está
/// escolhido; <c>AgentName</c> também é nulo quando o computador escolhido nunca foi pareado. <c>Agents</c> traz só os
/// pareados e não revogados: é a lista de onde a escolha sai.
/// </summary>
internal sealed record TvConfigResponse(
    string Name,
    string? AgentSlug,
    string? AgentName,
    string Source,
    string AgentStatus,
    IReadOnlyList<TvAgentChoice> Agents);

/// <summary>
/// A PC the caller paired or, with <c>Shared</c>, was given. <c>TvId</c> is the TV it drives; null when it drives none, or one the
/// caller cannot see (every route would answer 404 to that id). <c>InUse</c> tells the two apart: a TV is saved on this PC. A shared
/// one is also in use while its connector drives a TV that is not saved, or while nothing can tell.
/// </summary>
internal sealed record OwnTvAgentChoice(string Slug, string Name, string Platform, bool Online, Guid? TvId, bool Shared, bool InUse);

/// <summary>The PCs the caller paired and did not remove, then the ones shared with it: where choosing a TV starts.</summary>
internal sealed record OwnTvAgentsResponse(IReadOnlyList<OwnTvAgentChoice> Agents);

/// <summary>Monta a <see cref="TvConfigResponse"/> a partir do valor resolvido, do diretório de agentes e da presença.</summary>
internal sealed class TvConfigView(
    IAgentDirectory directory, ITvAgentPresence presence, TvSelectionService selection, TvSharedPcs sharedPcs, TvDbContext db)
{
    public async Task<OwnTvAgentsResponse> ReadOwnAsync(Guid userId, CancellationToken cancellationToken)
    {
        var own = await directory.ListActivePairedByAsync(userId, cancellationToken);
        var shared = await sharedPcs.ListAsync(userId, cancellationToken);
        var slugs = own.Concat(shared).Select(a => a.Slug).ToArray();
        if (slugs.Length == 0)
        {
            return new OwnTvAgentsResponse([]);
        }

        // Only whether a TV is saved on each PC is read here: nothing about a TV the account does not see leaves.
        var taken = (await db.Tvs.Where(t => slugs.Contains(t.AgentSlug)).Select(t => t.AgentSlug).ToListAsync(cancellationToken))
            .ToHashSet(StringComparer.Ordinal);

        // The PC of a TV is unique, so each PC has at most one TV here.
        var tvs = (await selection.ListVisibleAsync(userId, cancellationToken)).Where(tv => !tv.IsAppOnly)
            .ToDictionary(tv => tv.AgentSlug, tv => tv.Id, StringComparer.Ordinal);
        return new OwnTvAgentsResponse(
        [
            .. own.Select(a => Choice(a, shared: false, taken.Contains(a.Slug))),
            .. shared.Select(a => Choice(a, shared: true, taken.Contains(a.Slug) || !sharedPcs.LooksFree(userId, a.Slug))),
        ]);

        OwnTvAgentChoice Choice(AgentListing pc, bool shared, bool inUse) => new(
            pc.Slug, pc.Name, pc.Platform, presence.IsOnline(pc.Slug), tvs.TryGetValue(pc.Slug, out var tvId) ? tvId : null, shared, inUse);
    }

    /// <summary>The list of choices only brings the PCs <paramref name="userId"/> paired, even when the TV is on another one.</summary>
    public async Task<TvConfigResponse> ReadAsync(TvAgentBinding binding, Guid userId, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(binding);

        var own = await directory.ListActivePairedByAsync(userId, cancellationToken);

        AgentListing? current = null;
        var status = TvAgentStatus.Unknown;
        if (binding.IsConfigured)
        {
            current = own.FirstOrDefault(a => a.Slug == binding.AgentSlug)
                ?? await directory.FindAsync(binding.AgentSlug!, cancellationToken);
            status = current switch
            {
                null => TvAgentStatus.Unknown,
                { Revoked: true } => TvAgentStatus.Revoked,
                _ => presence.IsOnline(current.Slug) ? TvAgentStatus.Online : TvAgentStatus.Offline,
            };
        }

        return new TvConfigResponse(
            binding.Name,
            binding.AgentSlug,
            current?.Name,
            TvConfigSource.Of(binding.Source),
            status,
            [.. own.Select(ToChoice)]);
    }

    private TvAgentChoice ToChoice(AgentListing agent) => new(agent.Slug, agent.Name, agent.Platform, presence.IsOnline(agent.Slug));
}
