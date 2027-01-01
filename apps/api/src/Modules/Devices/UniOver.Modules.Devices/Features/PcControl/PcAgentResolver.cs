using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Contracts.Pairing;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.PcSharing;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Security;
using UniOver.Modules.Identity.Contracts;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>
/// Qual computador o controle do PC usa. Só conta agente ativo que declarou <c>pc.control.v1</c> (a pessoa ligou o controle
/// naquele PC) E que foi pareado pela própria pessoa ou compartilhado com ela por quem o pareou (ADR 0050). Fora isso nunca há
/// reserva no PC de outra pessoa, nem do dono para o convidado, nem de um convidado para o dono, nem de um convidado para outro:
/// conceder <c>module:pc</c> libera a tela, não o computador de ninguém. No PC compartilhado, só atende a rota que disse servir a um dos
/// escopos da pessoa (<see cref="PcMemberRoutes"/>); a que não disse nada é recusada. Sem o pedido nomear um PC, quem tem algum próprio nunca
/// usa um compartilhado, nem com o próprio fora do ar ou com o controle desligado. Com vários próprios, o
/// conectado vence; entre os conectados, o do canal que este login tem aberto, depois o da rede de quem pede (a mesma regra da instalação pela
/// página <c>/conectar</c>), e depois o mais antigo. A rede só ordena os PCs da pessoa: nunca dá acesso a um. Se o pedido nomeou um
/// (<see cref="PcSelectionFilter"/>), só ele serve, mesmo fora do ar.
/// <para>
/// A PC received from a family (ADR 0058) is a shared one like the others, until its end, which every reading compares with the clock. The
/// permission that comes with it serves only it: this is the one place that keeps an account without its own <c>module:pc</c> away from the
/// PC it paired and from the one shared by a link.
/// </para>
/// </summary>
internal sealed class PcAgentResolver(
    DevicesDbContext db,
    IAgentPresenceReader presence,
    PcTargetCache cache,
    AgentConnections? connections = null,
    IHttpContextAccessor? accessor = null,
    ICurrentUser? current = null,
    PcRtcSessions? sessions = null,
    TimeProvider? time = null,
    IAccountDirectory? accounts = null,
    PcMemberUse? use = null,
    PcFamily? family = null)
{
    // O resolvedor é da requisição: o PC nomeado, ou o primeiro que ela resolver, vale para tudo o que vier depois, sem nenhuma rota precisar
    // repassá-lo.
    private Guid? _named;

    // A pessoa pareou algum PC que ainda vale: sem nome, o pedido nunca vai a um compartilhado.
    private bool _hasOwn;
    private bool _refused;

    /// <summary>
    /// A resposta de quando não há PC para este pedido: "não foi compartilhado com você para isto" se o que atenderia é de outra conta e a rota
    /// não serve aos escopos da pessoa; senão, "nenhum PC".
    /// </summary>
    public IResult Missing() => _refused ? PcProblems.NotShared() : PcProblems.Unavailable();

    /// <summary>Daqui em diante este pedido só alcança o PC <paramref name="agentId"/>, que quem chama já conferiu ser da pessoa.</summary>
    public void UseOnly(Guid agentId) => _named = agentId;

    /// <summary>
    /// O PC do pedido, o mesmo em todos os passos dele. Na partida do servidor, espera (por pouco) um PC da pessoa que ainda não chegou a ele.
    /// </summary>
    public async Task<PcTarget?> ResolveAsync(Guid userId, CancellationToken cancellationToken)
    {
        var agents = await AgentsAsync(userId, cancellationToken, own => _named is null || own.Id == _named);
        PcTarget? Now() => InUse(Candidates(agents, userId), userId);
        if (connections is not null && Now() is not { Connected: true } && !_refused)
        {
            await connections.WaitForArrivalAsync(
                [.. agents.Where(a => _named is null ? a.Shared is null || !_hasOwn : a.Id == _named).Select(a => a.Slug)],
                cancellationToken,
                () => Now() is { Connected: true });
        }

        var target = Now();
        _named ??= target?.AgentId;
        // Only a link leaves a row where the use is written, and it always has the control.
        if (use is not null && target is { IsShared: true, Connected: true } && target.Family?.Scopes.HasFlag(PcMemberScopes.Control) != true)
        {
            await use.RecordAsync(db, userId, target.AgentId, cancellationToken);
        }

        return target;
    }

    /// <summary>
    /// O PC que atende este pedido entre os candidatos: o que ele nomeou ou, sem nome, o da regra de sempre. Nulo também quando ele é
    /// compartilhado e a rota não serve aos escopos da pessoa (<see cref="Missing"/> diz qual dos dois).
    /// </summary>
    public PcTarget? InUse(IEnumerable<PcCandidate> candidates, Guid userId)
    {
        ArgumentNullException.ThrowIfNull(candidates);

        var target = Choose(_named is null && _hasOwn ? candidates.Where(c => c.Shared is null) : candidates, userId, _named);
        _refused = target?.Shared is { } held && !PcMemberRoutes.Serves(accessor?.HttpContext, held);
        return _refused ? null : target;
    }

    /// <summary>O pedido, sem nomear um PC, iria a um compartilhado que a rota não serve? Não espera ninguém chegar.</summary>
    public async Task<bool> IsRefusedAsync(Guid userId, CancellationToken cancellationToken)
    {
        InUse(Candidates(await AgentsAsync(userId, cancellationToken, _ => true), userId), userId);
        return _refused;
    }

    /// <summary>
    /// Este PC, se a pessoa o pareou ou o recebeu e ele não foi revogado (com o controle ligado ou não); senão, nulo.
    /// A lista guardada só basta para um PC com sessão viva: a revogação derruba a sessão antes de a lista ser esquecida, e um PC recém-pareado pode ainda não estar nela. Fora disso, lê o banco.
    /// </summary>
    public async Task<PcAgentRow?> ReachAsync(Guid userId, Guid agentId, CancellationToken cancellationToken)
    {
        if (cache.TryGet(userId, out var known, out var partial)
            && known.FirstOrDefault(a => a.Id == agentId) is { } row
            && (!partial || row.Shared is null)
            && presence.Get(row.Slug) is { Connected: true, ConnectedSince: not null })
        {
            return row.At(UtcNow());
        }

        return (await ReadAsync(userId, own => own.Id == agentId, cancellationToken)).FirstOrDefault(a => a.Id == agentId)?.At(UtcNow());
    }

    /// <summary>
    /// O PC <paramref name="agentSlug"/>, se a pessoa o alcança e ele está com o controle ligado, seja ele o escolhido de agora ou não: um canal
    /// já aberto continua valendo no PC em que abriu, mesmo que outro PC dela passe a ser o escolhido. O que ela pode nele está nos escopos.
    /// </summary>
    public async Task<PcTarget?> ReachBySlugAsync(Guid userId, string agentSlug, CancellationToken cancellationToken) =>
        Candidates(await AgentsAsync(userId, cancellationToken, own => own.Slug == agentSlug), userId)
            .FirstOrDefault(c => string.Equals(c.Slug, agentSlug, StringComparison.Ordinal)) is { } found
            ? TargetOf(found, userId)
            : null;

    /// <summary>Os PCs que a pessoa pareou ou recebeu, com o controle ligado, do mais antigo ao mais novo (o cabeçalho do controle os lista).</summary>
    public async Task<IReadOnlyList<PcCandidate>> CandidatesAsync(Guid userId, CancellationToken cancellationToken)
    {
        var agents = await AgentsAsync(userId, cancellationToken);

        // Only the list says whose a PC is: a command never pays for the names.
        if (accounts is not null && agents.Any(a => a is { Shared: not null, OwnerName: null, OwnerAsked: false }))
        {
            var owners = (await accounts.NamesAsync([.. agents.Where(a => a.Shared is not null).Select(a => a.PairedBy).Distinct()], cancellationToken))
                .ToDictionary(o => o.UserId, o => o.DisplayName);
            IReadOnlyList<PcAgentRow> named =
                [.. agents.Select(a => a.Shared is null ? a : a with { OwnerName = owners.GetValueOrDefault(a.PairedBy), OwnerAsked = true })];
            cache.Replace(userId, agents, named);
            agents = named;
        }

        return Candidates(agents, userId);
    }

    private DateTimeOffset UtcNow() => time?.GetUtcNow() ?? DateTimeOffset.UtcNow;

    /// <param name="userId">The account.</param>
    /// <param name="cancellationToken">Cancels the reading.</param>
    /// <param name="enough">The PCs the account paired that answer this request by themselves; null = it needs the whole list.</param>
    private async Task<IReadOnlyList<PcAgentRow>> AgentsAsync(
        Guid userId, CancellationToken cancellationToken, Func<PcAgentRow, bool>? enough = null) =>
        cache.TryGet(userId, out var agents, out var partial) && (!partial || Answers(agents, enough))
            ? agents
            : await ReadAsync(userId, enough, cancellationToken);

    private static bool Answers(IReadOnlyList<PcAgentRow> agents, Func<PcAgentRow, bool>? enough) =>
        enough is not null && agents.Any(a => a.Shared is null && enough(a));

    /// <summary>
    /// The list from the database, in one query, with what the family gives. The policy of the route has just read the permissions of
    /// everybody but the administrator, and what is received comes with them; for the administrator it would be one more query in every
    /// command, so their own PC answers without it.
    /// </summary>
    private async Task<IReadOnlyList<PcAgentRow>> ReadAsync(
        Guid userId, Func<PcAgentRow, bool>? enough, CancellationToken cancellationToken)
    {
        if (family?.IsOn != true)
        {
            return await ReadAgentsAsync(userId, [], cancellationToken);
        }

        if (enough is null || accessor?.HttpContext is not { } http
            || !string.Equals(AccountRoles.Of(http.User), AccountRoles.Owner, StringComparison.Ordinal))
        {
            return await ReadAgentsAsync(userId, await family.ReceivedAsync(userId, cancellationToken), cancellationToken);
        }

        var readAt = cache.Changes;
        var agents = await ReadAgentsAsync(userId, [], cancellationToken, partial: true);
        if (Answers(agents, enough))
        {
            return agents;
        }

        var received = await family.ReceivedAsync(userId, cancellationToken);
        if (received.Count > 0)
        {
            return await ReadAgentsAsync(userId, received, cancellationToken);
        }

        cache.Set(userId, agents, readAt);
        return agents;
    }

    private PcCandidate[] Candidates(IReadOnlyList<PcAgentRow> agents, Guid userId)
    {
        _hasOwn = agents.Any(a => a.Shared is null && a.PairedBy == userId);
        var callerIp = accessor?.HttpContext is { } http ? ClientInfo.From(http).Ip : null;
        var channelPc = callerIp is null ? null : ChannelPcOf(userId);
        var now = UtcNow();
        return [.. agents
            .Select(a => a.At(now))
            .OfType<PcAgentRow>()
            .Where(a => a.PairedBy == userId || a.Shared is not null)
            .OrderBy(a => a.CreatedAt)
            .Select(a => (Agent: a, Info: presence.Get(a.Slug)))
            .Where(x => x.Info is not null && x.Info.Capabilities.Contains(PcMessages.Capability, StringComparer.Ordinal))
            .Select(x => new PcCandidate(x.Agent.Id, x.Agent.Slug, x.Agent.PairedBy, x.Agent.CreatedAt, x.Info!.Connected, x.Info.Capabilities,
                // Só vale o `hello` de uma sessão viva: quem está "esperado de volta" ainda não mandou o desta conexão.
                x.Info.Connected && x.Info.ConnectedSince is not null ? x.Info.HelloAt : null,
                x.Info.Host?.Os,
                x.Info.Host?.PcMouse,
                x.Agent.Name,
                x.Info.Connected && connections?.IsOnSameNetwork(x.Agent.Slug, callerIp) == true,
                x.Info.Connected && x.Agent.Id == channelPc,
                x.Agent.Shared,
                x.Agent.OwnerName,
                x.Agent.Family,
                x.Info.Host?.StartupProtector ?? AgentHostInfo.UnknownProtector))];
    }

    /// <summary>
    /// O PC em que este login tem um canal de controle de pé (as mesmas condições que a tela e os arquivos exigem dele): o celular que troca de
    /// rede com o canal aberto segue nesse PC. Só memória; nulo sem canal, ou fora de um pedido do app. Sem o endereço de quem pede não há rede a
    /// comparar, e quem chama nem pergunta: vale a ordem de antes.
    /// </summary>
    private Guid? ChannelPcOf(Guid userId)
    {
        if (sessions is null || time is null || current?.SessionId is not { } login)
        {
            return null;
        }

        var now = time.GetUtcNow();
        return sessions
            .FindWhere(userId, s => s.SessionFamily == login && s.Scopes.HasFlag(PcRtcScopes.Pc) && !s.RevokePending && s.NegotiatedUntil > now)
            .MaxBy(s => s.OpenedAt)?.AgentId;
    }

    private async Task<IReadOnlyList<PcAgentRow>> ReadAgentsAsync(
        Guid userId, IReadOnlyList<ReceivedAccess> received, CancellationToken cancellationToken, bool partial = false)
    {
        var readAt = cache.Changes;
        var holders = received.Where(r => r.ItemId is null).Select(r => r.HolderId).Distinct().ToList();
        var items = received.Select(r => r.ItemId).OfType<Guid>().Distinct().ToList();
        var rows = await db.Agents.AsNoTracking()
            .Where(a => a.RevokedAt == null)
            .Select(a => new
            {
                a.Id,
                a.Slug,
                a.PairedBy,
                a.CreatedAt,
                a.Name,
                Shared = db.PcMembers.Where(m => m.AgentId == a.Id && m.UserId == userId).Select(m => (PcMemberScopes?)m.Scopes).FirstOrDefault(),
            })
            .Where(a => a.PairedBy == userId || a.Shared != null || holders.Contains(a.PairedBy) || items.Contains(a.Id))
            .ToListAsync(cancellationToken);

        // With nothing received, the policy of the route has already asked for the permission of the account.
        var hasOwn = received.Count == 0 || await family!.HasOwnAsync(userId, AccessPermissions.PcModule, cancellationToken);
        List<PcAgentRow> agents = [];
        foreach (var a in rows)
        {
            var row = new PcAgentRow(a.Id, a.Slug, a.PairedBy, a.CreatedAt, a.Name);
            if (a.PairedBy == userId)
            {
                if (hasOwn)
                {
                    agents.Add(row);
                }

                continue;
            }

            var byLink = hasOwn ? a.Shared ?? PcMemberScopes.None : PcMemberScopes.None;
            var share = PcFamily.In(received, a.Id, a.PairedBy);
            if (share?.Scopes.HasFlag(PcMemberScopes.Screen) == true && byLink.HasFlag(PcMemberScopes.Screen)
                && !await family!.HasOwnAsync(userId, AccessPermissions.PcScreen, cancellationToken))
            {
                // What came by the link does not show the screen to this account; what came from the family may.
                byLink &= ~PcMemberScopes.Screen;
            }

            var added = (share?.Scopes ?? PcMemberScopes.None) & ~byLink;
            if ((byLink | added) != PcMemberScopes.None)
            {
                agents.Add(row with { Shared = byLink | added, Family = added == PcMemberScopes.None ? null : share! with { Scopes = added } });
            }
        }

        cache.Set(userId, agents, readAt, partial);
        return agents;
    }

    /// <summary>
    /// O agente pelo nome (o que controla uma TV), qualquer que seja o dono: quem decide se a pessoa pode usá-lo é quem chama (o módulo
    /// TV, que conhece as filiações). Revogado ou nunca visto: nulo. Só vale o <c>hello</c> de uma sessão viva, como na outra rota.
    /// </summary>
    public async Task<PcTarget?> ResolveBySlugAsync(string slug, CancellationToken cancellationToken)
    {
        var row = await db.Agents.AsNoTracking()
            .Where(a => a.RevokedAt == null && a.Slug == slug)
            .Select(a => new { a.Id, a.Slug })
            .FirstOrDefaultAsync(cancellationToken);
        if (row is null || presence.Get(slug) is not { } info)
        {
            return null;
        }

        return new PcTarget(row.Id, row.Slug, info.Connected, info.Capabilities, info.Connected && info.ConnectedSince is not null ? info.HelloAt : null);
    }

    /// <summary>
    /// A regra pura: só os agentes da própria pessoa e os compartilhados com ela; os dela primeiro, sempre; entre eles, o conectado,
    /// depois o do canal aberto, o da rede de quem pede e, entre iguais, o mais antigo. Com <paramref name="named"/>, só esse agente: se ele não está entre os candidatos não há PC, e nunca o outro.
    /// </summary>
    public static PcTarget? Choose(IEnumerable<PcCandidate> candidates, Guid userId, Guid? named = null)
    {
        ArgumentNullException.ThrowIfNull(candidates);

        var chosen = candidates
            .Where(c => (c.PairedBy == userId || c.Shared is not null) && (named is null || c.AgentId == named))
            .OrderBy(c => c.Shared is not null)
            .ThenByDescending(c => c.Connected)
            .ThenByDescending(c => c.HoldsChannel)
            .ThenByDescending(c => c.OnCallerNetwork)
            .ThenBy(c => c.CreatedAt)
            .FirstOrDefault();
        return chosen is null ? null : TargetOf(chosen, userId);
    }

    private static PcTarget TargetOf(PcCandidate pc, Guid userId) =>
        new(pc.AgentId, pc.Slug, pc.Connected, pc.Capabilities, pc.HelloAt, pc.Os, pc.Mouse, pc.Name, pc.Shared, pc.Family, pc.StartupProtector,
            IsOwner: pc.PairedBy == userId);
}
