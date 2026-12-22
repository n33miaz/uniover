using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PresenceService;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Features.UnlockApproval;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Security;

namespace UniOver.Modules.Devices.Features.ListAgents;

/// <summary>
/// <c>LastSeenAt</c> é o último sinal do agente: o persistido só é gravado ao conectar, ao desconectar e quando o <c>hello</c>
/// traz algo novo (nunca por batimento). Quando ele está conectado, a presença em memória traz o instante mais recente.
/// Os campos de manutenção vêm do <c>hello</c> do agente e ficam vazios até ele falar: <c>AgentVersion</c> e
/// <c>AgentBuild</c> (o commit instalado, curto), <c>Os</c>, <c>TvKind</c> e <c>TvHost</c>. <c>CanReadLogs</c> e
/// <c>CanMaintain</c> dizem o que o agente sabe fazer (falso = a tela pede para atualizar o agente).
/// <c>Update</c> é o estado da auto-atualização (vazio = agente antigo, que não conta isso: "versão desconhecida") e
/// <c>CanRollback</c> diz que há uma versão anterior guardada para voltar atrás. <c>BootedAt</c> é desde quando o PC está ligado,
/// com o agente conectado (vem do <c>hello</c> desta conexão) ou, sem ele, com o serviço de presença no ar; nunca é gravado.
/// <c>Presence</c> é o que o serviço de presença do PC (ADR 0025) contou por último, só com a conexão dele no ar: nulo sem
/// serviço instalado ou com ele fora do ar. É o que separa "desligado" de "ligado, sem sessão". <c>Own</c> diz só se quem
/// pergunta pareou o PC (e então pode renomeá-lo); quem pareou o PC dos outros não sai na lista.
/// </summary>
internal sealed record AgentSummary(
    Guid Id,
    string Slug,
    string Name,
    string Platform,
    DateTimeOffset CreatedAt,
    bool Revoked,
    DateTimeOffset? LastSeenAt,
    bool Connected = false,
    string? AgentVersion = null,
    string? AgentBuild = null,
    string? Os = null,
    string? TvKind = null,
    string? TvHost = null,
    bool CanReadLogs = false,
    bool CanMaintain = false,
    AgentUpdateSummary? Update = null,
    bool CanRollback = false,
    DateTimeOffset? BootedAt = null,
    PresenceServiceSummary? Presence = null,
    bool Own = false);

/// <summary>
/// O relato do serviço de presença, como a lista o mostra. <c>Session</c>: <c>none</c> (ninguém entrou no Windows),
/// <c>open</c> ou <c>locked</c>. <c>Agent</c>: <c>running</c>, <c>stopped</c> ou <c>unknown</c>. <c>ReportedAt</c> é quando
/// chegou o último relato, pelo relógio da API.
/// </summary>
internal sealed record PresenceServiceSummary(string Session, string Agent, string ServiceVersion, DateTimeOffset ReportedAt);

/// <summary>
/// O PC como a conta que o pareou o vê: só o que serve para reconhecê-lo e cuidar dele. Endereço da TV, tempo ligado, serviço de
/// presença, registro e manutenção ficam de fora: o ADR 0027 os reserva ao administrador (<see cref="AgentSummary"/>).
/// <c>CanUnlock</c> só é verdadeiro com o PC conectado e a conexão viva declarando o destrave da tela de bloqueio.
/// </summary>
internal sealed record OwnAgentSummary(
    Guid Id,
    string Slug,
    string Name,
    string Platform,
    DateTimeOffset CreatedAt,
    DateTimeOffset? LastSeenAt,
    bool Connected,
    string? AgentVersion,
    bool UpdatePending,
    bool CanUnlock);

internal sealed class ListAgentsHandler(
    DevicesDbContext db,
    IAgentPresenceReader presence,
    PublishedBuild publishedBuild,
    PresenceServiceStates? presenceService = null)
{
    public Task<IReadOnlyList<AgentSummary>> HandleAsync(CancellationToken cancellationToken = default) =>
        HandleAsync(null, cancellationToken);

    public async Task<IReadOnlyList<AgentSummary>> HandleAsync(Guid? viewerId, CancellationToken cancellationToken = default)
    {
        var agents = await db.Agents.AsNoTracking()
            .OrderBy(a => a.CreatedAt)
            .Select(a => new { a.Id, a.Slug, a.Name, a.Platform, a.CreatedAt, a.PairedBy, Revoked = a.RevokedAt != null })
            .ToListAsync(cancellationToken);

        var snapshots = await db.AgentPresenceSnapshots.AsNoTracking()
            .ToDictionaryAsync(snapshot => snapshot.AgentId, cancellationToken);

        return [.. agents.Select(a => Summarize(
            a.Id,
            a.Slug,
            a.Name,
            a.Platform,
            a.CreatedAt,
            a.Revoked,
            presence.Get(a.Slug),
            snapshots.GetValueOrDefault(a.Id),
            publishedBuild,
            a.Revoked ? null : presenceService?.Get(a.Slug)) with
        { Own = a.PairedBy == viewerId })];
    }

    /// <summary>Os PCs que a conta pareou e que não foram removidos, do mais antigo ao mais novo.</summary>
    public async Task<IReadOnlyList<OwnAgentSummary>> HandleOwnAsync(Guid userId, CancellationToken cancellationToken = default)
    {
        var agents = await db.Agents.AsNoTracking()
            .Where(a => a.PairedBy == userId && a.RevokedAt == null)
            .OrderBy(a => a.CreatedAt)
            .Select(a => new { a.Id, a.Slug, a.Name, a.Platform, a.CreatedAt })
            .ToListAsync(cancellationToken);

        var ids = agents.Select(a => a.Id).ToList();
        var snapshots = await db.AgentPresenceSnapshots.AsNoTracking()
            .Where(snapshot => ids.Contains(snapshot.AgentId))
            .ToDictionaryAsync(snapshot => snapshot.AgentId, cancellationToken);

        return [.. agents.Select(a =>
        {
            var info = presence.Get(a.Slug);
            var all = Summarize(
                a.Id, a.Slug, a.Name, a.Platform, a.CreatedAt, false, info, snapshots.GetValueOrDefault(a.Id), publishedBuild, null);
            return new OwnAgentSummary(
                all.Id,
                all.Slug,
                all.Name,
                all.Platform,
                all.CreatedAt,
                all.LastSeenAt,
                all.Connected,
                all.AgentVersion,
                all.Update?.State == AgentUpdateSummary.Pending,
                info is { Connected: true } && info.Capabilities.Contains(UnlockApprovalHandler.Capability, StringComparer.Ordinal));
        })];
    }

    private static AgentSummary Summarize(
        Guid id,
        string slug,
        string name,
        string platform,
        DateTimeOffset createdAt,
        bool revoked,
        AgentPresenceInfo? info,
        AgentPresenceSnapshot? snapshot,
        PublishedBuild publishedBuild,
        PresenceServiceReport? report)
    {
        // Só a conexão viva vence o retrato persistido. Uma desconexão antiga da instância não pode esconder o que
        // sobreviveu a um deploy.
        var live = info is { Connected: true } ? info : null;
        var versionSource = live?.AgentVersion ?? snapshot?.AgentVersion;
        var host = live?.Host ?? snapshot?.Host;
        var update = live?.Update ?? snapshot?.Update;

        // O hello manda "0.1.0+3f2a9c1d4e5b": o pacote e, depois do mais, o commit instalado.
        var (version, build) = SplitVersion(versionSource);
        var capabilities = live?.Capabilities ?? [];
        return new AgentSummary(
            id,
            slug,
            name,
            platform,
            createdAt,
            revoked,
            LastSeen(live, snapshot),
            live is not null,
            version,
            build,
            host?.Os,
            host?.TvKind,
            host?.TvHost,
            !revoked && capabilities.Contains(RemoteCareDefaults.LogsCapability, StringComparer.Ordinal),
            !revoked && capabilities.Contains(RemoteCareDefaults.MaintenanceCapability, StringComparer.Ordinal),
            AgentUpdateSummary.From(update, publishedBuild),
            !revoked
                && capabilities.Contains(RemoteCareDefaults.MaintenanceCapability, StringComparer.Ordinal)
                && live?.Update?.PreviousSha is not null,
            live?.Host?.BootedAt ?? report?.BootedAt,
            report is null ? null : new PresenceServiceSummary(report.Session, report.Agent, report.ServiceVersion, report.ReportedAt));
    }

    private static (string? Version, string? Build) SplitVersion(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            return (null, null);
        }

        var plus = raw.IndexOf('+', StringComparison.Ordinal);
        return plus < 0 ? (raw, null) : (raw[..plus], raw[(plus + 1)..]);
    }

    private static DateTimeOffset? LastSeen(AgentPresenceInfo? live, AgentPresenceSnapshot? snapshot) =>
        live?.LastMessageAt ?? live?.ConnectedSince ?? snapshot?.LastSeenAt;
}

internal static class ListAgentsEndpoint
{
    public static void MapListAgents(this IEndpointRouteBuilder group) =>
        group.MapGet("/agents", async (ICurrentUser current, ListAgentsHandler handler, CancellationToken cancellationToken) =>
            TypedResults.Ok(await handler.HandleAsync(current.UserId, cancellationToken)))
            .RequireAuthorization()
            .ProducesProblem(StatusCodes.Status401Unauthorized);

    /// <summary>Qualquer conta ativa, administradora ou convidada, sem permissão nomeada, e só os PCs que ela mesma pareou.</summary>
    public static void MapListOwnAgents(this IEndpointRouteBuilder group) =>
        group.MapGet("/agents/own", HandleOwnAsync)
            .RequireAuthorization(PairingPolicies.ApproveOwnPermissionOnly)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .Produces<IReadOnlyList<OwnAgentSummary>>()
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

    private static async Task<IResult> HandleOwnAsync(
        ICurrentUser current, HttpContext http, ListAgentsHandler handler, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        http.Response.Headers.CacheControl = "no-store";
        return TypedResults.Ok(await handler.HandleOwnAsync(userId, cancellationToken));
    }
}
