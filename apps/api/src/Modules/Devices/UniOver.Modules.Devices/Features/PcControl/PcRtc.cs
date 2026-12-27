using System.Security.Cryptography;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Messaging;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Contracts.PcControl;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Security;
using UniOver.Modules.Tv.Contracts;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>
/// O canal direto (WebRTC) entre o app e o PC. A API só faz o papel de sinalização autenticada: confere o que a pessoa pode levar
/// pelo canal (o PC dela, ou compartilhado com ela e dentro dos escopos, se tem <c>module:pc</c>; e/ou as teclas e o texto de uma TV
/// que ela pode controlar, se tem <c>tv:control</c>
/// e a TV é dela, decidido pelo módulo TV agora), repassa a oferta ao agente pelo canal que já existe, devolve a resposta (com a
/// impressão digital DTLS) e um token de uso único e vida curta, que a primeira mensagem do canal precisa apresentar. Os escopos
/// concedidos vão na oferta e o agente só os aplica. Nenhum SDP é guardado nem vai para o registro, e o token só passa daqui para o
/// agente e para o app. A oferta da tela ou dos arquivos recusada deixa uma linha no registro com o código fixo do motivo.
/// </summary>
internal sealed partial class PcRtcHandler(
    PcAgentResolver resolver,
    IAgentGateway gateway,
    PcRtcSessions sessions,
    PcRtcAnswers answers,
    PairingAuditWriter audit,
    DevicesDbContext db,
    PcOriginReader origins,
    PcDeviceStates deviceStates,
    IAccessGrants grants,
    ILogger<PcRtcHandler> logger,
    IEventBus events,
    ITvDirectChannels? tv = null,
    PcRtcTickets? tickets = null,
    TimeProvider? time = null,
    PcScreenFlag? screenFlag = null,
    IOptions<DevicesModuleOptions>? options = null,
    PcFilesSessions? files = null)
{
    /// <summary>O agente carrega a biblioteca na primeira oferta (cerca de um segundo) e junta os candidatos; o prazo dele é de 12 s, e o desta espera é maior para a recusa dele chegar antes.</summary>
    public static readonly TimeSpan OfferTimeout = TimeSpan.FromSeconds(15);

    /// <summary>Depois do resultado do comando a resposta já devia ter chegado (ela sai antes); uma folga curta basta.</summary>
    public static readonly TimeSpan AnswerGrace = TimeSpan.FromSeconds(2);

    /// <summary>O código com que o agente recusa a oferta de uma sessão que a API já mandou fechar.</summary>
    public const string RtcClosedCode = "rtc_closed";

    /// <summary>A vida máxima de um canal: o que resta do token de acesso da pessoa, entre estes limites.</summary>
    public static readonly TimeSpan MinLifetime = TimeSpan.FromSeconds(60);

    public static readonly TimeSpan MaxLifetime = TimeSpan.FromMinutes(15);

    private static readonly TimeSpan ScreenMaxLifetime = TimeSpan.FromSeconds(90);

    /// <param name="isOwner">O administrador: toma o canal de outra pessoa, menos num PC compartilhado com ele. A conta que pareou o PC também o toma.</param>
    /// <param name="lifetime">O que resta do token de acesso desta requisição: o canal nunca vive mais que ele.</param>
    /// <param name="sessionFamily">A sessão (família do refresh) da requisição; o canal fecha quando ela acaba.</param>
    public async Task<IResult> OfferAsync(
        Guid userId,
        bool isOwner,
        Guid? sessionFamily,
        TimeSpan lifetime,
        PcRtcOfferRequest request,
        ClientInfo client,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        var offer = new OfferContext(
            userId, isOwner, sessionFamily, lifetime, request, client, PcRtcScopeNames.Parse(request.Scopes));
        if (await RefuseBeforeTargetAsync(offer, cancellationToken) is { } refused)
        {
            return refused;
        }

        var resolution = await ResolveOfferTargetAsync(offer, cancellationToken);
        if (resolution.Error is not null)
        {
            return resolution.Error;
        }

        // Presença, canal direto, capacidades e a aprovação do aparelho: as conferências do agente escolhido.
        var target = resolution.Target!;
        var origin = origins.Read();
        var check = PcRtcOfferChecks.Check(
            target, resolution.Granted, resolution.TvId, offer.IsScreen, origin, deviceStates.RefusalFor);
        if (check.IsRefused)
        {
            return check.Reason is null ? check.Problem! : RefuseOffer(offer, check.Reason, check.Problem!);
        }

        // Os bytes só andam com a sessão de arquivos aberta (a passkey de há pouco), que as rotas de controle abrem: o app começa sempre por elas.
        if (check.Granted == PcRtcScopes.Files && files?.Renew(userId, sessionFamily, target.AgentId) != true)
        {
            return RefuseOffer(offer, "files_session_missing", PcProblems.DirectForbidden());
        }

        if (OpenOfferSession(offer, target, origin, check) is not { } opened)
        {
            return offer.IsAttached
                ? RefuseOffer(offer, "parent_not_open", PcProblems.DirectForbidden())
                : PcProblems.DirectBusy();
        }

        return await NegotiateOfferAsync(offer, opened, cancellationToken);
    }

    /// <summary>O pedido de oferta e quem o fez, iguais do começo ao fim da oferta.</summary>
    private readonly record struct OfferContext(
        Guid UserId,
        bool IsOwner,
        Guid? SessionFamily,
        TimeSpan Lifetime,
        PcRtcOfferRequest Request,
        ClientInfo Client,
        PcRtcScopes Requested)
    {
        public bool IsScreen => Requested == PcRtcScopes.Screen;

        /// <summary>A tela ou os arquivos: um canal ligado ao de controle.</summary>
        public bool IsAttached => PcRtcOfferScopes.IsAttached(Requested);

        /// <summary>Pede a tela ou os arquivos, sozinhos ou (o que é recusado) com outros escopos.</summary>
        public bool AsksAttached => (Requested & (PcRtcScopes.Screen | PcRtcScopes.Files)) != PcRtcScopes.None;
    }

    /// <summary>A sessão aberta para a oferta, as que ela substitui e o que as conferências do agente deixaram passar.</summary>
    private readonly record struct OpenedOffer(
        PcRtcSession Session, IReadOnlyList<PcRtcSession> Previous, PcTarget Target, PcOrigin Origin, PcRtcOfferCheck Check);

    private readonly record struct OfferTargetResolution(PcTarget? Target, PcRtcScopes Granted, Guid? TvId, IResult? Error);

    private IResult RefuseOffer(OfferContext offer, string reason, IResult problem, Guid? openedId = null)
    {
        LogAttachedRefusal(offer.Requested, reason, openedId, offer.Request.ParentSessionId);
        return problem;
    }

    private void LogAttachedRefusal(PcRtcScopes requested, string reason, Guid? openedId, Guid? parentSessionId)
    {
        // Só a oferta que pede a tela ou os arquivos é anotada, e só com códigos fixos e ids curtos: nunca o SDP, o token nem o texto do agente.
        if (requested.HasFlag(PcRtcScopes.Screen))
        {
            LogScreenOfferRefused(reason, ShortId(openedId), ShortId(parentSessionId));
        }
        else if (requested.HasFlag(PcRtcScopes.Files))
        {
            LogFilesOfferRefused(reason, ShortId(openedId), ShortId(parentSessionId));
        }
    }

    /// <summary>O que recusa a oferta antes de procurar o agente; <c>null</c> se nada a recusa.</summary>
    private async Task<IResult?> RefuseBeforeTargetAsync(OfferContext offer, CancellationToken cancellationToken)
    {
        // Falta menos que o piso do token de acesso: um canal de 60 s que sobrevive ao token que o autorizou não existe. O app
        // renova o token (o 401 faz isso) e oferece de novo.
        if (offer.Lifetime < MinLifetime)
        {
            return RefuseOffer(offer, "token_expiring", RemoteCareProblems.Unauthenticated());
        }

        // A tela só abre com a flag ligada e com a permissão própria (pc:screen, além de module:pc, conferida mais abaixo), do dono ou
        // do convidado que a recebeu; o computador continua sendo só o que a própria conta pareou. Os arquivos, do mesmo jeito, com a chave
        // e a permissão deles (pc:files, só do dono).
        if (offer.AsksAttached
            && await AttachedBlockAsync(
                offer.UserId, offer.SessionFamily, offer.Requested, offer.Request.ParentSessionId, cancellationToken) is { } blocked)
        {
            return RefuseOffer(
                offer, blocked,
                await PcProblems.RefusedByTimeAsync(grants, offer.UserId, cancellationToken) ?? PcProblems.DirectForbidden());
        }

        return null;
    }

    private async Task<OfferTargetResolution> ResolveOfferTargetAsync(OfferContext offer, CancellationToken cancellationToken)
    {
        var granted = PcRtcScopes.None;
        PcTarget? target = null;
        Guid? tvId = null;
        var allowed = false;

        OfferTargetResolution Refused(string reason, IResult problem) =>
            new(null, PcRtcScopes.None, null, RefuseOffer(offer, reason, problem));

        // A TV: quem decide a permissão e a filiação é o módulo TV, agora; o agente do canal é o da TV.
        if (offer.Requested.HasFlag(PcRtcScopes.Tv) && tv is not null
            && await tv.ResolveAsync(offer.UserId, offer.Request.TvId, cancellationToken) is { } tvTarget)
        {
            allowed = true;
            if (await resolver.ResolveBySlugAsync(tvTarget.AgentSlug, cancellationToken) is { } tvAgent)
            {
                // Pelo caminho da TV também se sabe se o computador foi compartilhado com quem oferece (ver OpenOfferSession).
                target = tvAgent with { Shared = (await resolver.ReachAsync(offer.UserId, tvAgent.AgentId, cancellationToken))?.Shared };
                tvId = tvTarget.TvId;
                granted |= PcRtcScopes.Tv;
            }
        }

        // O PC: a permissão do módulo e o computador da própria pessoa. Se o canal já é do agente da TV, o PC só entra se for o mesmo.
        if ((offer.Requested.HasFlag(PcRtcScopes.Pc) || offer.IsAttached)
            && await grants.HasAsync(offer.UserId, AccessPermissions.PcModule, cancellationToken))
        {
            allowed = true;
            var pc = await resolver.ResolveAsync(offer.UserId, cancellationToken);

            // O PC de outra conta: a tela só com o escopo dela, e os arquivos nunca.
            if (pc is { IsShared: true }
                && (offer.Requested.HasFlag(PcRtcScopes.Files) || offer.IsScreen && !pc.Allows(PcMemberScopes.Screen)))
            {
                return Refused("not_shared", PcProblems.DirectForbidden());
            }

            if (pc is not null && PcRtcOfferScopes.PcJoinsTarget(target?.Slug, pc.Slug))
            {
                target = pc;
                granted |= offer.Requested == PcRtcScopes.Files ? PcRtcScopes.Files : PcRtcOfferScopes.PcGrant(offer.IsScreen);
            }
            else if (pc is null && target is null)
            {
                return Refused("pc_unavailable", resolver.Missing());
            }
        }

        if (!allowed)
        {
            return Refused(
                "pc_permission_missing",
                await PcProblems.RefusedByTimeAsync(grants, offer.UserId, cancellationToken) ?? PcProblems.DirectForbidden());
        }

        if (target is null || granted == PcRtcScopes.None)
        {
            // A TV é dela mas o computador não existe mais (ou nunca conectou): é o mesmo "fora do ar" das outras rotas.
            return Refused("pc_unavailable", RemoteCareProblems.Offline());
        }

        return new OfferTargetResolution(target, granted, tvId, null);
    }

    /// <summary>Registra a sessão da oferta; <c>null</c> se o PC está com outra pessoa ou se a tela não tem o canal pai aberto.</summary>
    private OpenedOffer? OpenOfferSession(OfferContext offer, PcTarget target, PcOrigin origin, PcRtcOfferCheck check)
    {
        // No máximo um canal por PC: a oferta nova substitui a anterior (o agente também troca o par e solta o que segurava). As anteriores
        // só são fechadas e tiradas daqui DEPOIS de o agente aceitar a oferta nova: uma oferta recusada (aparelho pendente ou recusado, canal
        // indisponível) nunca derruba o canal de quem já está usando. O canal de OUTRA pessoa só é tomado pelo administrador: um convidado
        // com a TV de um computador que não é dele nunca derruba o canal de quem usa o PC. No controle do PC quem manda é a conta que o pareou,
        // qualquer que seja o papel: ela toma o canal, e quem recebeu o PC (mesmo o administrador, e mesmo numa oferta só da TV) nunca.
        // A decisão "há canal vivo de outra pessoa?", a captura das sessões a substituir e a abertura são UMA operação no registro: duas
        // ofertas ao mesmo tempo não passam as duas, e a lista a fechar depois é exatamente a que estava lá no instante da abertura.
        // Para a tela e os arquivos, a API confere a sessão de login e o agente confirma que o controle pai foi autenticado por este aparelho.
        var takesOver = !target.IsShared && (offer.IsOwner || check.Granted.HasFlag(PcRtcScopes.Pc));
        var session = offer.IsAttached
            ? sessions.TryOpenScreen(
                offer.UserId, target.AgentId, target.Slug, offer.SessionFamily, offer.Request.ParentSessionId!.Value, out var previous, offer.Requested)
            : sessions.TryOpen(
                offer.UserId, takesOver, target.AgentId, target.Slug, offer.SessionFamily, check.Granted, check.TvId, out previous);
        return session is null ? null : new OpenedOffer(session, previous, target, origin, check);
    }

    /// <summary>Leva a oferta da sessão aberta até a resposta; se a requisição cair antes da entrega, a sessão é limpa aqui.</summary>
    private async Task<IResult> NegotiateOfferAsync(OfferContext offer, OpenedOffer opened, CancellationToken cancellationToken)
    {
        try
        {
            return await SendOfferAsync(offer, opened, cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            await CleanUpCancelledOfferAsync(offer, opened);
            throw;
        }
    }

    private async Task<IResult> SendOfferAsync(OfferContext offer, OpenedOffer opened, CancellationToken cancellationToken)
    {
        var (session, target) = (opened.Session, opened.Target);
        var token = NewToken();
        using var pending = answers.Expect(target.Slug, session.Id);
        var maxLifetime = MaxLifetimeSeconds(offer.Lifetime, offer.IsScreen);
        var issuedAt = time?.GetUtcNow() ?? DateTimeOffset.UtcNow;
        var message = BuildOfferMessage(offer, opened, token, maxLifetime, issuedAt);

        var reply = await gateway.RequestAsync(target.Slug, message, OfferTimeout, cancellationToken);
        if (reply.IsFailure)
        {
            sessions.TakeOwned(session.Id, offer.UserId);
            return RefuseOffer(offer, $"gateway:{reply.Error.Code}", PcProblems.FromGateway(reply.Error), session.Id);
        }

        if (!reply.Value.Ok)
        {
            return await HandleAgentRejectionAsync(offer, opened, reply.Value.Error?.Code, cancellationToken);
        }

        return await CompleteAcceptedOfferAsync(
            pending, session, opened.Previous, target, token, issuedAt, maxLifetime, offer.Client, cancellationToken);
    }

    private async Task CleanUpCancelledOfferAsync(OfferContext offer, OpenedOffer opened)
    {
        // A requisição caiu (a página fechou) com a sessão registrada e a negociação ainda não entregue: o app nunca recebeu o
        // identificador e não tem como pedir o fechamento. A limpeza é idempotente (se a sessão já saiu, nada é refeito) e o aviso
        // ao agente tem prazo próprio, porque não há mais quem espere esta requisição. O motivo não leva SDP nem token.
        var sessionId = opened.Session.Id;
        if (sessions.TakeOwned(sessionId, offer.UserId) is { } removed)
        {
            LogAttachedRefusal(offer.Requested, "cancelled", sessionId, offer.Request.ParentSessionId);
            await CloseWithoutRequestAsync(opened.Target.Slug, sessionId);
            await AuditCancelledCloseAsync(removed, offer.Client);
        }
    }

    private OutboundMessage BuildOfferMessage(
        OfferContext offer, OpenedOffer opened, string token, int maxLifetime, DateTimeOffset issuedAt)
    {
        var (session, _, target, origin, check) = opened;
        var scopes = PcRtcOfferScopes.OfferWireScopes(check.Granted);
        // Quem sabe reconciliar (reconectar depois de a API reiniciar) leva um bilhete assinado pela API, que o agente só guarda e devolve; o
        // esquema da oferta de um agente anterior é fechado, então o campo nem sai para ele. Sem a sessão de login não há bilhete (a API
        // não teria como saber se ela ainda vale): o canal, se sobreviver a uma reinicialização, é reaberto pelo app.
        var reconcilable = PcRtcOfferScopes.IsReconcilable(
            offer.IsAttached, tickets is not null, offer.SessionFamily, target.Capabilities);
        var ticket = reconcilable
            ? tickets!.Issue(new PcRtcTicketClaims(
                session.Id,
                offer.UserId,
                offer.SessionFamily,
                check.WithPc ? origin.DeviceId : null,
                check.Granted,
                check.Granted.HasFlag(PcRtcScopes.Tv) ? check.TvId : null,
                target.Slug,
                issuedAt,
                issuedAt + TimeSpan.FromSeconds(maxLifetime) + PcRtcSessions.TokenLifetime))
            : null;
        var message = PcMessages.RtcOffer(
            session.Id,
            offer.Request.Sdp!,
            token,
            (int)PcRtcSessions.TokenLifetime.TotalSeconds,
            maxLifetime,
            scopes,
            ticket,
            session.ParentSessionId);

        // A oferta leva o aparelho (a aprovação no PC); o canal herda a decisão. Sem a capacidade, ou sem o escopo do PC, o campo nem sai.
        return check.WithPc
            ? PcMessages.WithOrigin(message, target.Capabilities, origin, withOperation: false)
            : message;
    }

    private async Task<IResult> HandleAgentRejectionAsync(
        OfferContext offer, OpenedOffer opened, string? errorCode, CancellationToken cancellationToken)
    {
        sessions.TakeOwned(opened.Session.Id, offer.UserId);
        LogAttachedRefusal(offer.Requested, AgentReason(errorCode), opened.Session.Id, offer.Request.ParentSessionId);

        // O agente já tinha o fechamento desta sessão (a revogação passou na frente da oferta): é a mesma resposta de quando a
        // revogação é descoberta depois, e o app não insiste.
        if (PcProblems.IsDeviceRefusal(errorCode))
        {
            // A decisão do aparelho só vale para PC. O agente pode ser o primeiro a saber que ele está pendente ou recusado (a API ainda
            // não o sabia); refazemos a oferta apenas para a TV. O mesmo SDP serve: o agente recusa pelo aparelho ANTES de criar o par,
            // então nada ficou negociado. Só quando a oferta tinha o PC E a TV: a oferta só da TV não passa pela aprovação do aparelho,
            // e um código desses vindo dela é do agente, não de algo a refazer (e não pode entrar em laço).
            if (PcRtcOfferScopes.RetriesAsTvOnly(opened.Check.Granted))
            {
                return await OfferAsync(
                    offer.UserId, offer.IsOwner, offer.SessionFamily, offer.Lifetime,
                    offer.Request with { Scopes = [PcRtcScopeNames.Tv] }, offer.Client, cancellationToken);
            }

            return PcProblems.DeviceRefused(errorCode!);
        }

        // `rtc_closed` é a recusa de antes da troca do par (a sessão já tinha sido fechada): as anteriores seguem. Só `rtc_failed` e
        // `rtc_unavailable` vêm depois de o agente ter lido a oferta e podido trocar o par: aí o registro acompanha (como sempre foi).
        if (!offer.IsAttached && errorCode != RtcClosedCode)
        {
            await ReplacePreviousAsync(opened.Previous, opened.Target.Slug, offer.Client, cancellationToken);
        }

        return errorCode == RtcClosedCode
            ? PcProblems.DirectRevoked()
            : RemoteCareProblems.CommandFailed(errorCode);
    }

    /// <summary>A vida do canal em segundos: o que resta do token de acesso, limitado pelo teto do tipo de canal.</summary>
    internal static int MaxLifetimeSeconds(TimeSpan lifetime, bool isScreen) =>
        (int)Math.Min(lifetime.TotalSeconds, (isScreen ? ScreenMaxLifetime : MaxLifetime).TotalSeconds);

    /// <summary>A oferta da tela ou dos arquivos que a validação do pedido recusou, antes de chegar a <see cref="OfferAsync"/>.</summary>
    public void NoteInvalidOffer(PcRtcOfferRequest? request) =>
        LogAttachedRefusal(PcRtcScopeNames.Parse(request?.Scopes), "invalid_request", null, request?.ParentSessionId);

    /// <summary>O que impede a tela ou os arquivos antes de olhar o PC, na ordem da conferência; <c>null</c> se nada impede.</summary>
    private async Task<string?> AttachedBlockAsync(
        Guid userId, Guid? sessionFamily, PcRtcScopes requested, Guid? parentId, CancellationToken cancellationToken)
    {
        if (!PcRtcOfferScopes.IsAttached(requested))
        {
            return "mixed_scopes";
        }

        if (sessionFamily is null)
        {
            return "login_session_missing";
        }

        if (parentId is null || parentId == Guid.Empty)
        {
            return "parent_missing";
        }

        if (requested == PcRtcScopes.Files)
        {
            if (options?.Value.PcFiles != true)
            {
                return "files_disabled";
            }

            return await grants.HasAsync(userId, AccessPermissions.PcFiles, cancellationToken) ? null : "files_permission_missing";
        }

        if (screenFlag?.Enabled != true)
        {
            return "screen_disabled";
        }

        return await grants.HasAsync(userId, AccessPermissions.PcScreen, cancellationToken) ? null : "screen_permission_missing";
    }

    /// <summary>O código do agente é texto que vem do fio: só os que a API conhece vão ao registro.</summary>
    internal static string AgentReason(string? code) =>
        code is RtcClosedCode or "rtc_failed" or "rtc_unavailable" || PcProblems.IsDeviceRefusal(code)
            ? $"agent:{code}"
            : "agent:other";

    /// <summary>Os 8 primeiros caracteres do id, os mesmos que o agente escreve; sem id, um traço.</summary>
    private static string ShortId(Guid? id) => id?.ToString("N")[..8] ?? "-";

    [LoggerMessage(Level = LogLevel.Warning, Message = "Oferta da tela recusada em /api/v1/pc/rtc/offer: motivo {Reason}; sessão {Session}; canal do PC {Parent}.")]
    private partial void LogScreenOfferRefused(string reason, string session, string parent);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Oferta dos arquivos recusada em /api/v1/pc/rtc/offer: motivo {Reason}; sessão {Session}; canal do PC {Parent}.")]
    private partial void LogFilesOfferRefused(string reason, string session, string parent);

    /// <summary>32 bytes aleatórios em base64url sem preenchimento: 43 caracteres.</summary>
    private static string NewToken() =>
        Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).TrimEnd('=').Replace('+', '-').Replace('/', '_');
}
