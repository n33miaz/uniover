using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.BuildingBlocks.Messaging;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Contracts.Pairing;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.PcSharing;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Security;
using UniOver.SharedKernel.Usage;

namespace UniOver.Modules.Devices.Features.PcControl;


/// <summary>
/// O computador que atende o pedido: o agente, se está conectado agora e o que ele declarou no último <c>hello</c> (a
/// presença é lida a cada pedido: a lista acompanha uma atualização do agente sem esperar nada). <c>HelloAt</c> é quando
/// chegou o <c>hello</c> da sessão de agora; nulo = as capacidades não são desta sessão (agente "esperado de volta" depois de
/// uma queda ou de a API reiniciar guarda as de antes), e nada se decide por elas.
/// </summary>
internal sealed record PcTarget(
    Guid AgentId, string Slug, bool Connected, IReadOnlyList<string> Capabilities, DateTimeOffset? HelloAt, string? Os = null, PcMouseInfo? Mouse = null,
    string Name = "", PcMemberScopes? Shared = null)
{
    /// <summary>O PC foi compartilhado com quem pede (ADR 0050); falso para o próprio.</summary>
    public bool IsShared => Shared is not null;

    /// <summary>A conta que pareou o PC pode tudo nele; quem o recebeu, só o que está nos escopos.</summary>
    public bool Allows(PcMemberScopes scope) => Shared is not { } held || held.HasFlag(scope);
}

/// <summary>
/// Um agente ativo com a capacidade do controle do PC, como o resolvedor o vê neste pedido. <c>OnCallerNetwork</c>: a sessão viva dele está na
/// rede de quem pede (só o sim ou não: o endereço nunca entra aqui). <c>HoldsChannel</c>: o canal de controle aberto por este login é dele.
/// </summary>
internal sealed record PcCandidate(
    Guid AgentId,
    string Slug,
    Guid PairedBy,
    DateTimeOffset CreatedAt,
    bool Connected,
    IReadOnlyList<string> Capabilities,
    DateTimeOffset? HelloAt = null,
    string? Os = null,
    PcMouseInfo? Mouse = null,
    string Name = "",
    bool OnCallerNetwork = false,
    bool HoldsChannel = false,
    PcMemberScopes? Shared = null,
    string? OwnerName = null);

/// <summary>
/// Um agente ativo de uma pessoa, como o banco o devolve (a presença nunca entra aqui: é lida a cada pedido). <c>Shared</c>: o que ela pode
/// num PC de outra conta, compartilhado com ela por <c>OwnerName</c>; nulo no PC que ela pareou.
/// </summary>
internal sealed record PcAgentRow(
    Guid Id, string Slug, Guid PairedBy, DateTimeOffset CreatedAt, string Name = "", PcMemberScopes? Shared = null, string? OwnerName = null);

/// <summary>
/// Guarda por poucos segundos a lista dos agentes ativos de cada pessoa, a única leitura de banco do caminho do movimento
/// do mouse (uns 30 pedidos por segundo). Só as linhas do banco ficam aqui: se o PC está conectado e se declarou o controle
/// continua vindo da presença, ao vivo, a cada pedido. Lista vazia nunca é guardada, e um
/// pareamento aprovado esquece tudo logo depois do commit (um PC recém-pareado aparece na hora, também para quem já tinha outro).
/// A revogação de um agente também esquece tudo (<see cref="PcAgentRevokedInvalidator"/>); mesmo sem isso, um agente revogado
/// perde a sessão e a presença, então o pedido falharia como "desconectado". Em memória e da instância.
/// </summary>
internal sealed class PcTargetCache(TimeProvider time)
{
    /// <summary>Curto de propósito: o ganho vem de muitos pedidos seguidos, não de guardar por muito tempo.</summary>
    public static readonly TimeSpan Lifetime = TimeSpan.FromSeconds(5);

    private readonly Dictionary<Guid, (IReadOnlyList<PcAgentRow> Rows, DateTimeOffset Expires)> _entries = [];
    private readonly object _gate = new();
    private long _changes;

    /// <summary>
    /// Muda sempre que algo é esquecido. Quem vai ler o banco o guarda antes e o entrega a <see cref="Set"/>: uma leitura começada antes de um
    /// acesso acabar não devolve à lista o PC que saiu dela.
    /// </summary>
    public long Changes
    {
        get
        {
            lock (_gate)
            {
                return _changes;
            }
        }
    }

    public bool TryGet(Guid userId, out IReadOnlyList<PcAgentRow> rows)
    {
        lock (_gate)
        {
            if (_entries.TryGetValue(userId, out var entry) && entry.Expires > time.GetUtcNow())
            {
                rows = entry.Rows;
                return true;
            }
        }

        rows = [];
        return false;
    }

    public void Set(Guid userId, IReadOnlyList<PcAgentRow> rows, long? readAt = null)
    {
        if (rows.Count == 0)
        {
            return;
        }

        lock (_gate)
        {
            if (readAt is { } changes && changes != _changes)
            {
                return;
            }

            // Poda o que já venceu: o dicionário nunca passa de umas poucas contas.
            var now = time.GetUtcNow();
            foreach (var expired in _entries.Where(e => e.Value.Expires <= now).Select(e => e.Key).ToList())
            {
                _entries.Remove(expired);
            }

            _entries[userId] = (rows, now + Lifetime);
        }
    }

    public void Clear()
    {
        lock (_gate)
        {
            _changes++;
            _entries.Clear();
        }
    }

    /// <summary>Esquece só a lista desta conta (um PC foi compartilhado com ela, ou deixou de ser).</summary>
    public void Forget(Guid userId)
    {
        lock (_gate)
        {
            _changes++;
            _entries.Remove(userId);
        }
    }
}

/// <summary>Esquece a lista guardada quando um agente é revogado: o próximo pedido lê o banco.</summary>
internal sealed class PcAgentRevokedInvalidator(PcTargetCache cache) : IIntegrationEventHandler<AgentRevoked>
{
    public Task HandleAsync(AgentRevoked integrationEvent, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(integrationEvent);
        cache.Clear();
        return Task.CompletedTask;
    }
}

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
    PcMemberUse? use = null)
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
        var agents = await AgentsAsync(userId, cancellationToken);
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
        if (use is not null && target is { IsShared: true, Connected: true })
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
        InUse(Candidates(await AgentsAsync(userId, cancellationToken), userId), userId);
        return _refused;
    }

    /// <summary>
    /// Este PC, se a pessoa o pareou ou o recebeu e ele não foi revogado (com o controle ligado ou não); senão, nulo.
    /// A lista guardada só basta para um PC com sessão viva: a revogação derruba a sessão antes de a lista ser esquecida, e um PC recém-pareado pode ainda não estar nela. Fora disso, lê o banco.
    /// </summary>
    public async Task<PcAgentRow?> ReachAsync(Guid userId, Guid agentId, CancellationToken cancellationToken)
    {
        if (cache.TryGet(userId, out var known)
            && known.FirstOrDefault(a => a.Id == agentId) is { } row
            && presence.Get(row.Slug) is { Connected: true, ConnectedSince: not null })
        {
            return row;
        }

        return (await ReadAgentsAsync(userId, cancellationToken)).FirstOrDefault(a => a.Id == agentId);
    }

    /// <summary>
    /// O PC <paramref name="agentSlug"/>, se a pessoa o alcança e ele está com o controle ligado, seja ele o escolhido de agora ou não: um canal
    /// já aberto continua valendo no PC em que abriu, mesmo que outro PC dela passe a ser o escolhido. O que ela pode nele está nos escopos.
    /// </summary>
    public async Task<PcTarget?> ReachBySlugAsync(Guid userId, string agentSlug, CancellationToken cancellationToken) =>
        (await CandidatesAsync(userId, cancellationToken)).FirstOrDefault(c => string.Equals(c.Slug, agentSlug, StringComparison.Ordinal)) is { } found
            ? TargetOf(found)
            : null;

    /// <summary>Os PCs que a pessoa pareou ou recebeu, com o controle ligado, do mais antigo ao mais novo (o cabeçalho do controle os lista).</summary>
    public async Task<IReadOnlyList<PcCandidate>> CandidatesAsync(Guid userId, CancellationToken cancellationToken) =>
        Candidates(await AgentsAsync(userId, cancellationToken), userId);

    private async Task<IReadOnlyList<PcAgentRow>> AgentsAsync(Guid userId, CancellationToken cancellationToken) =>
        cache.TryGet(userId, out var agents) ? agents : await ReadAgentsAsync(userId, cancellationToken);

    private PcCandidate[] Candidates(IReadOnlyList<PcAgentRow> agents, Guid userId)
    {
        _hasOwn = agents.Any(a => a.Shared is null && a.PairedBy == userId);
        var callerIp = accessor?.HttpContext is { } http ? ClientInfo.From(http).Ip : null;
        var channelPc = callerIp is null ? null : ChannelPcOf(userId);
        return [.. agents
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
                x.Agent.OwnerName))];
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

    private async Task<IReadOnlyList<PcAgentRow>> ReadAgentsAsync(Guid userId, CancellationToken cancellationToken)
    {
        var readAt = cache.Changes;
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
            .Where(a => a.PairedBy == userId || a.Shared != null)
            .ToListAsync(cancellationToken);
        List<PcAgentRow> agents =
            [.. rows.Select(a => new PcAgentRow(a.Id, a.Slug, a.PairedBy, a.CreatedAt, a.Name, a.PairedBy == userId ? null : a.Shared))];
        if (accounts is not null && agents.Any(a => a.Shared is not null))
        {
            var owners = (await accounts.NamesAsync([.. agents.Where(a => a.Shared is not null).Select(a => a.PairedBy).Distinct()], cancellationToken))
                .ToDictionary(o => o.UserId, o => o.DisplayName);
            agents = [.. agents.Select(a => a.Shared is null ? a : a with { OwnerName = owners.GetValueOrDefault(a.PairedBy) })];
        }

        cache.Set(userId, agents, readAt);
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
        return chosen is null ? null : TargetOf(chosen);
    }

    private static PcTarget TargetOf(PcCandidate pc) =>
        new(pc.AgentId, pc.Slug, pc.Connected, pc.Capabilities, pc.HelloAt, pc.Os, pc.Mouse, pc.Name, pc.Shared);
}

/// <summary>Respostas de erro do controle do PC, com os <c>type</c> estáveis que a tela reconhece.</summary>
internal static class PcProblems
{
    public const string UnavailableType = "pc-unavailable";

    /// <summary>Nenhum computador tem o controle do PC ligado: a tela explica como ligar.</summary>
    public static IResult Unavailable() => Results.Problem(
        statusCode: StatusCodes.Status409Conflict,
        title: "Nenhum computador está com o controle do PC ligado.",
        type: ProblemDetailsExtensions.TypeBase + UnavailableType);

    public const string NotSharedType = "pc-not-shared";

    /// <summary>O PC é de outra conta e quem o pareou não compartilhou isto (ADR 0050), ou isto nunca se compartilha. Nada é enviado.</summary>
    public static IResult NotShared() => Results.Problem(
        statusCode: StatusCodes.Status403Forbidden,
        title: "O dono deste computador não compartilhou isto com você.",
        type: ProblemDetailsExtensions.TypeBase + NotSharedType);

    /// <summary>Falta a confirmação recente com a passkey: o app a pede e repete o pedido.</summary>
    public static IResult StepUpRequired(string action) => Results.Problem(
        statusCode: StatusCodes.Status403Forbidden,
        title: "Esta ação precisa da confirmação com a passkey.",
        type: ProblemDetailsExtensions.TypeBase + StepUp.RequiredProblemType,
        extensions: new Dictionary<string, object?> { ["code"] = StepUp.RequiredCode, ["action"] = action });

    public const string KeyUnsupportedType = "pc-key-unsupported";

    public const string CountdownGoneType = "pc-power-countdown-gone";

    /// <summary>O código do agente para o cancelamento de uma contagem que não é a que está correndo (nada foi cancelado).</summary>
    public const string CountdownGoneCode = "power_countdown_gone";

    /// <summary>
    /// O cancelamento era de uma contagem que já acabou (cancelada no PC, recusada, perdida) ou que a API não sabe estar correndo naquele
    /// agente: nada foi cancelado, e a contagem que estiver correndo segue. A tela para de oferecer o botão.
    /// </summary>
    public static IResult CountdownGone() => Results.Problem(
        statusCode: StatusCodes.Status409Conflict,
        title: "Essa contagem já terminou. Nada foi cancelado.",
        type: ProblemDetailsExtensions.TypeBase + CountdownGoneType);

    public const string ForcedCloseType = "pc-power-forced-close";

    /// <summary>
    /// A folha não avisou do fechamento forçado, mas o agente que receberia o desligamento ou o reinício não declarou que pede sem forçar:
    /// nada é enviado, para o trabalho aberto não se perder sem aviso. Relido o estado, a folha passa a avisar.
    /// </summary>
    public static IResult ForcedCloseUnannounced() => Results.Problem(
        statusCode: StatusCodes.Status409Conflict,
        title: "Este PC pode fechar os programas sem pedir para salvar. Nada foi enviado.",
        type: ProblemDetailsExtensions.TypeBase + ForcedCloseType);

    /// <summary>
    /// O pedido precisa de uma mensagem v2 (<c>pc.key.v2</c>, <c>pc.text.v2</c> ou <c>pc.click.v2</c>: tecla nova, repetição, segurar, apagar e digitar, clique com modificador) e o agente deste PC é de antes
    /// dela: nada é enviado (o esquema fechado dele recusaria a mensagem e o toque morreria sem explicação). A tela mostra
    /// "atualize o agente do PC".
    /// </summary>
    public static IResult KeyUnsupported() => Results.Problem(
        statusCode: StatusCodes.Status409Conflict,
        title: "O agente deste PC é antigo demais para este comando. Atualize o agente do PC.",
        type: ProblemDetailsExtensions.TypeBase + KeyUnsupportedType);

    /// <summary>
    /// As repetições de teclas num minuto passaram do teto da conta: <c>repeat</c> conta cada aperto, e não um por pedido.
    /// Soltar um modificador nunca entra na conta.
    /// </summary>
    public static IResult KeyBudgetExceeded() => Results.Problem(
        statusCode: StatusCodes.Status429TooManyRequests,
        title: "Muitas teclas seguidas. Espere um instante.",
        type: ProblemDetailsExtensions.TypeBase + ProblemDetailsExtensions.RateLimited);

    public const string DeviceDeniedType = "pc-device-denied";

    public const string DevicePendingType = "pc-device-pending";

    public const string DeviceUnknownType = "pc-device-unknown";

    /// <summary>O código do agente: o comando veio sem aparelho enquanto ele ainda não sabe se a API faz a aprovação (negociação em curso).</summary>
    public const string DeviceUnknownCode = "device_unknown";

    /// <summary>O código do agente: o dono recusou, no PC, este aparelho.</summary>
    public const string DeviceDeniedCode = "device_denied";

    /// <summary>O código do agente: a pergunta ao dono ainda está aberta no PC.</summary>
    public const string DevicePendingCode = "device_pending";

    /// <summary>
    /// O aparelho não foi aprovado pelo dono no PC: 403 claro, com o tipo que diz se ainda aguarda ou se foi recusado. É um erro de
    /// permissão do aparelho, não do usuário: a conta tem a permissão do módulo.
    /// </summary>
    public static IResult DeviceRefused(string agentCode) => agentCode switch
    {
        DeviceDeniedCode => Results.Problem(
            statusCode: StatusCodes.Status403Forbidden,
            title: "O dono do PC não permitiu este aparelho.",
            type: ProblemDetailsExtensions.TypeBase + DeviceDeniedType),
        DeviceUnknownCode => Results.Problem(
            statusCode: StatusCodes.Status403Forbidden,
            title: "O PC ainda não identificou este aparelho. Tente de novo.",
            type: ProblemDetailsExtensions.TypeBase + DeviceUnknownType),
        _ => Results.Problem(
            statusCode: StatusCodes.Status403Forbidden,
            title: "Aguardando o dono permitir este aparelho na tela do PC.",
            type: ProblemDetailsExtensions.TypeBase + DevicePendingType),
    };

    public static bool IsDeviceRefusal(string? agentCode) => agentCode is DeviceDeniedCode or DevicePendingCode or DeviceUnknownCode;

    public const string DirectUnavailableType = "pc-direct-unavailable";

    /// <summary>O PC não declara o canal direto (agente anterior, ou a biblioteca não está instalada): o app segue pela nuvem.</summary>
    public static IResult DirectUnavailable() => Results.Problem(
        statusCode: StatusCodes.Status409Conflict,
        title: "Este computador não oferece o canal direto.",
        type: ProblemDetailsExtensions.TypeBase + DirectUnavailableType);

    public const string DirectBusyType = "pc-direct-busy";

    /// <summary>
    /// O canal do computador está com outra pessoa (o dono usando o PC, por exemplo) e um convidado nunca o toma: o app segue pela nuvem e
    /// tenta de novo mais tarde, sem tratar como falha da conta.
    /// </summary>
    public static IResult DirectBusy() => Results.Problem(
        statusCode: StatusCodes.Status409Conflict,
        title: "O canal direto deste computador está em uso por outra pessoa.",
        type: ProblemDetailsExtensions.TypeBase + DirectBusyType);

    public const string DirectForbiddenType = "pc-direct-forbidden";

    /// <summary>A pessoa não pode levar nada pelo canal agora (sem a permissão pedida ou sem a TV): o app fica na nuvem, que também a recusaria.</summary>
    public static IResult DirectForbidden() => Results.Problem(
        statusCode: StatusCodes.Status403Forbidden,
        title: "Você não tem acesso ao canal direto deste computador.",
        type: ProblemDetailsExtensions.TypeBase + DirectForbiddenType);

    /// <summary>
    /// A conta tem o PC, mas os limites de uso (ADR 0051) o fecharam por agora. É só para quem pergunta a permissão por conta própria: nas
    /// rotas que a pedem na política, a recusa já sai assim, e com a hora em que reabre.
    /// </summary>
    public static IResult OutOfTime() => Results.Problem(
        statusCode: StatusCodes.Status403Forbidden,
        title: "O tempo de uso do PC acabou ou está fora do horário permitido.",
        type: ProblemDetailsExtensions.TypeBase + UsageTimeRefusal.ProblemType);

    /// <summary>
    /// <see cref="OutOfTime"/> se foi o tempo que fechou o PC para a conta: ela ainda tem a permissão, e a conferência a recusa. Nulo se o
    /// motivo é outro.
    /// </summary>
    public static async Task<IResult?> RefusedByTimeAsync(IAccessGrants grants, Guid userId, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(grants);
        return (await grants.GetAsync(userId, cancellationToken)).Contains(AccessPermissions.PcModule, StringComparer.Ordinal)
            && !await grants.HasAsync(userId, AccessPermissions.PcModule, cancellationToken)
                ? OutOfTime()
                : null;
    }

    public const string DirectExpiredType = "pc-direct-expired";

    /// <summary>A sessão do canal direto não existe mais (venceu a janela de negociação, ou nunca foi desta pessoa).</summary>
    public static IResult DirectExpired() => Results.Problem(
        statusCode: StatusCodes.Status410Gone,
        title: "A sessão do canal direto acabou.",
        type: ProblemDetailsExtensions.TypeBase + DirectExpiredType);

    public const string DirectRevokedType = "pc-direct-revoked";

    /// <summary>A pessoa perdeu o acesso (sessão encerrada, senha trocada, permissão retirada) enquanto o canal era negociado: nada dele vale.</summary>
    public static IResult DirectRevoked() => Results.Problem(
        statusCode: StatusCodes.Status409Conflict,
        title: "O acesso mudou enquanto o canal direto abria. Entre de novo.",
        type: ProblemDetailsExtensions.TypeBase + DirectRevokedType);

    public const string ReconnectingType = "agent-reconnecting";

    /// <summary>
    /// O PC aparece conectado (a presença segue verde na graça depois de uma queda) mas não há sessão viva agora: o comando não
    /// foi enviado nem será entregue depois. A tela mostra "reconectando", e não "desconectado".
    /// </summary>
    public static IResult Reconnecting() => Results.Problem(
        statusCode: StatusCodes.Status503ServiceUnavailable,
        title: "O PC está reconectando. Tente de novo em instantes.",
        type: ProblemDetailsExtensions.TypeBase + ReconnectingType);

    /// <summary>
    /// Falha de entrega do gateway como resposta HTTP. Só se chega aqui com o PC mostrado como conectado (sem isso o pedido já
    /// voltou como "desconectado"), então "sem sessão" é a queda que ainda está na graça: reconectando.
    /// </summary>
    public static IResult FromGateway(UniOver.SharedKernel.Error error)
    {
        ArgumentNullException.ThrowIfNull(error);
        return error.Code switch
        {
            AgentErrors.OfflineCode => Reconnecting(),
            AgentErrors.StalledCode => Stalled(),
            _ => RemoteCareProblems.FromGateway(error),
        };
    }

    /// <summary>
    /// O PC está conectado, mas mudo (laço parado): o comando não saiu. Mesmo tipo do "reconectando", que a tela de antes já
    /// entende sem marcar o PC como desconectado; a de agora lê <c>stalled</c> e diz "PC lento".
    /// </summary>
    public static IResult Stalled() => Results.Problem(
        statusCode: StatusCodes.Status503ServiceUnavailable,
        title: "O PC está lento e não respondeu. Tente de novo em instantes.",
        type: ProblemDetailsExtensions.TypeBase + ReconnectingType,
        extensions: new Dictionary<string, object?> { ["stalled"] = true });
}

/// <summary>
/// O teto de apertos de tecla por conta num minuto, contando cada repetição de <c>repeat</c> (o limite de pedidos por minuto
/// do <c>pc-input</c> conta um por pedido, e um pedido pode apertar 50 vezes). Janela fixa, em memória e da instância (como
/// o limite de pedidos). Só quem aperta paga; soltar um modificador não entra aqui.
/// </summary>
internal sealed class PcKeyBudget(TimeProvider time)
{
    /// <summary>100 apertos por segundo: o dobro do que uma tecla segurada faz, com folga para dois aparelhos.</summary>
    public const int PressesPerMinute = 6000;

    private static readonly TimeSpan Window = TimeSpan.FromMinutes(1);
    private readonly object _gate = new();
    private readonly Dictionary<Guid, (DateTimeOffset Start, int Used)> _windows = [];
    private DateTimeOffset _nextSweep = DateTimeOffset.MinValue;

    public bool TryTake(Guid userId, int presses)
    {
        lock (_gate)
        {
            var now = time.GetUtcNow();
            SweepOccasionally(now);

            // Só a janela desta conta é olhada a cada aperto: se venceu, recomeça.
            var (start, used) = _windows.TryGetValue(userId, out var current) && now - current.Start < Window
                ? current
                : (now, 0);
            if (used + presses > PressesPerMinute)
            {
                return false;
            }

            _windows[userId] = (start, used + presses);
            return true;
        }
    }

    /// <summary>
    /// Devolve o que um pedido gastou e não chegou a sair (PC ausente, desconectado, reconectando ou agente antigo): só o
    /// que foi enviado conta. Nunca passa de zero e só mexe na janela de agora.
    /// </summary>
    public void Refund(Guid userId, int presses)
    {
        lock (_gate)
        {
            if (_windows.TryGetValue(userId, out var current) && time.GetUtcNow() - current.Start < Window)
            {
                _windows[userId] = (current.Start, Math.Max(0, current.Used - presses));
            }
        }
    }

    /// <summary>
    /// Uma varredura por minuto, no máximo, tira as contas que não apertam mais nada: o dicionário não cresce com contas
    /// que passaram uma vez, e nenhum aperto paga a varredura inteira.
    /// </summary>
    private void SweepOccasionally(DateTimeOffset now)
    {
        if (now < _nextSweep)
        {
            return;
        }

        _nextSweep = now + Window;
        foreach (var expired in _windows.Where(w => now - w.Value.Start >= Window).Select(w => w.Key).ToList())
        {
            _windows.Remove(expired);
        }
    }
}

/// <summary>
/// O que o dono do PC decidiu sobre cada aparelho que ainda não está aprovado (<c>pc.device.state.v1</c>): <c>pending</c> (a pergunta está aberta no PC)
/// ou <c>denied</c>. Em memória, por agente e aparelho, com validade curta: o agente renova o aviso (no máximo a cada 10 s) enquanto o aparelho insiste, e
/// <c>approved</c> o apaga. Existe para o movimento do mouse, que o agente descarta sem resposta, também receber o 403: sem uma mensagem por movimento.
/// </summary>
internal sealed class PcDeviceStates(TimeProvider time) : IAgentPresenceListener
{
    /// <summary>Quanto vale um aviso; o agente renova dentro disto.</summary>
    public static readonly TimeSpan Validity = TimeSpan.FromSeconds(30);

    private const int MaxEntries = 256;

    private readonly object _gate = new();
    private readonly Dictionary<(string Agent, string Device), (string State, DateTimeOffset Until)> _states = [];

    public void Set(string agentSlug, string deviceId, string state)
    {
        lock (_gate)
        {
            if (state == "approved")
            {
                _states.Remove((agentSlug, deviceId));
                return;
            }

            var now = time.GetUtcNow();
            foreach (var old in _states.Where(s => s.Value.Until <= now).Select(s => s.Key).ToList())
            {
                _states.Remove(old);
            }

            if (_states.Count < MaxEntries || _states.ContainsKey((agentSlug, deviceId)))
            {
                _states[(agentSlug, deviceId)] = (state, now + Validity);
            }
        }
    }

    /// <summary>O código do agente (<c>device_pending</c> ou <c>device_denied</c>) enquanto o aviso vale; nulo se não há (aprovado, vencido ou nunca avisado).</summary>
    public string? RefusalFor(string agentSlug, string deviceId)
    {
        lock (_gate)
        {
            return _states.TryGetValue((agentSlug, deviceId), out var entry) && entry.Until > time.GetUtcNow()
                ? entry.State == "denied" ? PcProblems.DeviceDeniedCode : PcProblems.DevicePendingCode
                : null;
        }
    }

    /// <summary>Queda ou conexão nova: o agente que volta pergunta de novo, e o que valia era de outra sessão dele.</summary>
    public void OnPresenceChanged(AgentPresenceInfo info)
    {
        ArgumentNullException.ThrowIfNull(info);
        if (info.Connected && info.HelloAt is not null)
        {
            return;
        }

        lock (_gate)
        {
            foreach (var key in _states.Keys.Where(k => k.Agent == info.AgentId).ToList())
            {
                _states.Remove(key);
            }
        }
    }
}

/// <summary>Guarda a lista de favoritos que o agente anuncia (<c>pc.apps.v1</c>), na ordem em que ele a mandou.</summary>
internal sealed class PcAgentMessageHandler(
    PcAppsStore store,
    PcRtcAnswers answers,
    PcRtcClosures closures,
    PcVolumeStore volume,
    PcDeviceStates deviceStates,
    PcRtcReconciler? reconciler = null,
    PcMediaStates? media = null,
    PcClipboardInbox? clipboard = null,
    PcPowerOutcomeRecorder? powerOutcomes = null,
    IAgentGateway? gateway = null,
    IAgentPresenceReader? presence = null,
    PcMemberShutdowns? shutdowns = null) : IAgentMessageHandler
{
    public IReadOnlyCollection<string> HandledTypes { get; } =
        [AgentMessageTypes.PcAppsV1, AgentMessageTypes.PcRtcAnswerV1, AgentMessageTypes.PcRtcClosedV1, AgentMessageTypes.PcRtcReconcileV1, AgentMessageTypes.PcVolumeStateV1, AgentMessageTypes.PcDeviceStateV1, AgentMessageTypes.PcMediaStateV1, AgentMessageTypes.PcClipboardV1, AgentMessageTypes.PcPowerOutcomeV1];

    /// <summary>
    /// Confirma ao agente o desfecho resolvido, só ao que declarou <see cref="PcMessages.PowerOutcomeAckCapability"/>. Sem entrega (o agente
    /// caiu), ele reenvia na conexão seguinte e a confirmação sai de novo, sem outra linha na auditoria.
    /// </summary>
    private async Task AckPowerOutcomeAsync(string agentSlug, PcPowerNotice outcome, CancellationToken cancellationToken)
    {
        if (gateway is null
            || presence?.Get(agentSlug)?.Capabilities.Contains(PcMessages.PowerOutcomeAckCapability, StringComparer.Ordinal) != true)
        {
            return;
        }

        await gateway.SendAsync(agentSlug, PcMessages.PowerOutcomeAck(outcome.CountdownId, outcome.Outcome), cancellationToken);
    }

    public async Task HandleAsync(InboundMessage message, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(message);

        // O canal direto: a resposta à oferta (o SDP só passa por aqui, nunca é guardado) e o aviso de que ele fechou.
        if (string.Equals(message.Type, AgentMessageTypes.PcRtcAnswerV1, StringComparison.Ordinal))
        {
            answers.Complete(message.AgentId, message.Body.GetProperty("sessionId").GetGuid(), message.Body.GetProperty("sdp").GetString()!);
            return;
        }

        if (string.Equals(message.Type, AgentMessageTypes.PcRtcClosedV1, StringComparison.Ordinal))
        {
            // A soma de teclas e textos da TV só vem de um canal com o escopo da TV (campos opcionais do contrato).
            await closures.AgentClosedAsync(
                message.AgentId,
                message.Body.GetProperty("sessionId").GetGuid(),
                message.Body.TryGetProperty("reason", out var reason) ? reason.GetString() : null,
                message.Body.TryGetProperty("tvKeys", out var keys) ? keys.GetInt32() : null,
                message.Body.TryGetProperty("tvTexts", out var texts) ? texts.GetInt32() : null,
                cancellationToken);
            return;
        }

        // O canal que o agente diz ter aberto ao reconectar: a API o reconstrói e o confere de novo (ver PcRtcReconciler).
        if (string.Equals(message.Type, AgentMessageTypes.PcRtcReconcileV1, StringComparison.Ordinal))
        {
            if (reconciler is not null)
            {
                var claims = message.Body.GetProperty("sessions").EnumerateArray().Select(ClaimOf).ToList();
                await reconciler.ReconcileAsync(message.AgentId, claims, cancellationToken);
            }

            return;
        }

        // A contagem de desligar ou reiniciar não terminou no pedido (o Windows recusou, o agente reiniciou no meio, ou quem está no PC
        // cancelou no aviso): vai à auditoria, com quem pediu se a instância ainda lembra daquela contagem.
        if (string.Equals(message.Type, AgentMessageTypes.PcPowerOutcomeV1, StringComparison.Ordinal))
        {
            if (powerOutcomes is not null)
            {
                var outcome = new PcPowerNotice(
                    message.Body.GetProperty("countdownId").GetGuid(),
                    message.Body.GetProperty("action").GetString()!,
                    message.Body.GetProperty("outcome").GetString()!,
                    message.Body.GetProperty("at").GetDateTimeOffset());
                // Falha ao gravar sobe sem confirmação: o agente guarda o desfecho e o reenvia. O reenvio do que já foi gravado também é
                // confirmado (sem outra linha), senão o agente o reenviaria até desistir.
                await powerOutcomes.RecordAsync(message.AgentId, outcome, cancellationToken);
                if (!PcPowerOutcomeRecorder.IsScheduleState(outcome.Outcome))
                {
                    await AckPowerOutcomeAsync(message.AgentId, outcome, cancellationToken);
                }
                else if (shutdowns is not null)
                {
                    // O que espera no PC pode ser de quem já não tem acesso a ele: o PC estava fora do ar quando o acesso acabou.
                    await shutdowns.ReportedAsync(
                        message.AgentId, outcome.CountdownId, PcPowerOutcomeRecorder.IsWaiting(outcome.Outcome), cancellationToken);
                }
            }

            return;
        }

        // O estado de um aparelho que o dono do PC ainda não aprovou (ou recusou): guardado por pouco tempo, para o movimento do mouse
        // (que o agente descarta sem resposta) receber o 403 também.
        if (string.Equals(message.Type, AgentMessageTypes.PcDeviceStateV1, StringComparison.Ordinal))
        {
            deviceStates.Set(
                message.AgentId,
                message.Body.GetProperty("deviceId").GetString()!,
                message.Body.GetProperty("state").GetString()!);
            return;
        }

        // O volume de agora: nível (0 a 100, o contrato já limitou) e mudo. Só o último fica, e só em memória.
        if (string.Equals(message.Type, AgentMessageTypes.PcVolumeStateV1, StringComparison.Ordinal))
        {
            volume.Set(
                message.AgentId,
                new PcVolumeState(message.Body.GetProperty("level").GetInt32(), message.Body.GetProperty("muted").GetBoolean()));
            return;
        }

        // O que toca agora: só o último fica, só em memória, e o título nunca é registrado.
        if (string.Equals(message.Type, AgentMessageTypes.PcMediaStateV1, StringComparison.Ordinal))
        {
            media?.Set(
                message.AgentId,
                new PcNowPlaying(
                    message.Body.GetProperty("status").GetString()!,
                    message.Body.GetProperty("title").GetString()!,
                    message.Body.GetProperty("artist").GetString()!,
                    message.Body.GetProperty("app").GetString()!,
                    message.Body.GetProperty("at").GetDateTimeOffset()));
            return;
        }

        // O texto da área de transferência, à espera do pedido que o leu (entregue uma vez, nunca registrado). Sem o pedido de origem não há
        // a quem entregar: descartado.
        if (string.Equals(message.Type, AgentMessageTypes.PcClipboardV1, StringComparison.Ordinal))
        {
            if (message.CorrelationId is { } requestId)
            {
                clipboard?.Set(message.AgentId, requestId, message.Body.GetProperty("text").GetString()!);
            }

            return;
        }

        // O gateway já validou a mensagem contra o contrato: os campos existem e têm o tipo certo.
        var apps = message.Body.GetProperty("apps").EnumerateArray()
            .Select(a => new PcApp(a.GetProperty("id").GetString()!, a.GetProperty("label").GetString()!))
            .ToList();
        store.Set(message.AgentId, apps);

        // O agente manda a lista de favoritos a cada conexão: é o sinal de que ele voltou. A revogação que não o alcançou na queda é refeita agora.
        await closures.RetryRevocationsAsync(message.AgentId, cancellationToken);
    }

    /// <summary>A sessão do <c>pc.rtc.reconcile.v1</c>: o gateway já validou o contrato, então os campos obrigatórios existem.</summary>
    internal static PcRtcClaim ClaimOf(JsonElement session) =>
        new(session.GetProperty("sessionId").GetGuid(), session.GetProperty("ticket").GetString()!);
}
