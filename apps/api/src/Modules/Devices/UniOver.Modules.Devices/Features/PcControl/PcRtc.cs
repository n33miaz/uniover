using System.Collections.Concurrent;
using System.Security.Cryptography;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;
using Microsoft.Extensions.Logging;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.BuildingBlocks.Messaging;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Contracts.PcControl;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Security;
using UniOver.Modules.Tv.Contracts;
using UniOver.SharedKernel;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>
/// Quem espera a resposta SDP do agente. O pedido registra a espera ANTES de mandar a oferta (a resposta pode chegar antes do
/// resultado do comando) e a mensagem <c>pc.rtc.answer.v1</c> a completa. Em memória e da instância: o pedido e a resposta
/// do agente passam pela mesma instância, porque o agente tem uma conexão só.
/// </summary>
internal sealed class PcRtcAnswers(TimeProvider time)
{
    private readonly ConcurrentDictionary<(string Slug, Guid SessionId), TaskCompletionSource<string>> _waiting = new();

    public Pending Expect(string agentSlug, Guid sessionId)
    {
        var source = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        _waiting[(agentSlug, sessionId)] = source;
        return new Pending(this, (agentSlug, sessionId), source, time);
    }

    public void Complete(string agentSlug, Guid sessionId, string sdp)
    {
        if (_waiting.TryRemove((agentSlug, sessionId), out var source))
        {
            source.TrySetResult(sdp);
        }
    }

    internal sealed class Pending(
        PcRtcAnswers owner, (string, Guid) key, TaskCompletionSource<string> source, TimeProvider time) : IDisposable
    {
        public async Task<string?> WaitAsync(TimeSpan timeout, CancellationToken cancellationToken)
        {
            try
            {
                return await source.Task.WaitAsync(timeout, time, cancellationToken);
            }
            catch (TimeoutException)
            {
                return null;
            }
        }

        public void Dispose() => owner._waiting.TryRemove(key, out _);
    }
}

/// <summary>
/// O canal direto (WebRTC) entre o app e o PC. A API só faz o papel de sinalização autenticada: confere o que a pessoa pode levar
/// pelo canal (o PC dela, se tem <c>module:pc</c>; e/ou as teclas e o texto de uma TV que ela pode controlar, se tem <c>tv:control</c>
/// e a TV é dela, decidido pelo módulo TV agora), repassa a oferta ao agente pelo canal que já existe, devolve a resposta (com a
/// impressão digital DTLS) e um token de uso único e vida curta, que a primeira mensagem do canal precisa apresentar. Os escopos
/// concedidos vão na oferta e o agente só os aplica. Nenhum SDP é guardado nem vai para o registro, e o token só passa daqui para o
/// agente e para o app. A oferta da tela recusada deixa uma linha no registro com o código fixo do motivo.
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
    PcScreenFlag? screenFlag = null)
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

    /// <param name="isOwner">O administrador: o único que toma o canal de outra pessoa (um convidado nunca derruba o canal de ninguém).</param>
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

        if (OpenOfferSession(offer, target, origin, check) is not { } opened)
        {
            return offer.IsScreen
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

        /// <summary>Pede a tela, sozinha ou (o que é recusado) com outros escopos.</summary>
        public bool AsksScreen => Requested.HasFlag(PcRtcScopes.Screen);
    }

    /// <summary>A sessão aberta para a oferta, as que ela substitui e o que as conferências do agente deixaram passar.</summary>
    private readonly record struct OpenedOffer(
        PcRtcSession Session, IReadOnlyList<PcRtcSession> Previous, PcTarget Target, PcOrigin Origin, PcRtcOfferCheck Check);

    private readonly record struct OfferTargetResolution(PcTarget? Target, PcRtcScopes Granted, Guid? TvId, IResult? Error);

    private IResult RefuseOffer(OfferContext offer, string reason, IResult problem, Guid? openedId = null)
    {
        LogScreenRefusal(offer.AsksScreen, reason, openedId, offer.Request.ParentSessionId);
        return problem;
    }

    private void LogScreenRefusal(bool asksScreen, string reason, Guid? openedId, Guid? parentSessionId)
    {
        // Só a oferta que pede a tela é anotada, e só com códigos fixos e ids curtos: nunca o SDP, o token nem o texto do agente.
        if (asksScreen)
        {
            LogScreenOfferRefused(reason, ShortId(openedId), ShortId(parentSessionId));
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
        // do convidado que a recebeu; o computador continua sendo só o que a própria conta pareou.
        if (offer.AsksScreen
            && await ScreenBlockAsync(
                offer.UserId, offer.SessionFamily, offer.Requested, offer.Request.ParentSessionId, cancellationToken) is { } blocked)
        {
            return RefuseOffer(offer, blocked, PcProblems.DirectForbidden());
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
                target = tvAgent;
                tvId = tvTarget.TvId;
                granted |= PcRtcScopes.Tv;
            }
        }

        // O PC: a permissão do módulo e o computador da própria pessoa. Se o canal já é do agente da TV, o PC só entra se for o mesmo.
        if ((offer.Requested.HasFlag(PcRtcScopes.Pc) || offer.IsScreen)
            && await grants.HasAsync(offer.UserId, AccessPermissions.PcModule, cancellationToken))
        {
            allowed = true;
            var pc = await resolver.ResolveAsync(offer.UserId, cancellationToken);
            if (pc is not null && PcRtcOfferScopes.PcJoinsTarget(target?.Slug, pc.Slug))
            {
                target = pc;
                granted |= PcRtcOfferScopes.PcGrant(offer.IsScreen);
            }
            else if (pc is null && target is null)
            {
                return Refused("pc_unavailable", PcProblems.Unavailable());
            }
        }

        if (!allowed)
        {
            return Refused("pc_permission_missing", PcProblems.DirectForbidden());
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
        // com a TV de um computador que não é dele nunca derruba o canal de quem usa o PC.
        // A decisão "há canal vivo de outra pessoa?", a captura das sessões a substituir e a abertura são UMA operação no registro: duas
        // ofertas ao mesmo tempo não passam as duas, e a lista a fechar depois é exatamente a que estava lá no instante da abertura.
        // Para a tela, a API confere a sessão de login e o agente confirma que o controle pai foi autenticado por este aparelho.
        var session = offer.IsScreen
            ? sessions.TryOpenScreen(
                offer.UserId, target.AgentId, target.Slug, offer.SessionFamily, offer.Request.ParentSessionId!.Value, out var previous)
            : sessions.TryOpen(
                offer.UserId, offer.IsOwner, target.AgentId, target.Slug, offer.SessionFamily, check.Granted, check.TvId, out previous);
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
            LogScreenRefusal(offer.AsksScreen, "cancelled", sessionId, offer.Request.ParentSessionId);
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
            offer.IsScreen, tickets is not null, offer.SessionFamily, target.Capabilities);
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
        LogScreenRefusal(offer.AsksScreen, AgentReason(errorCode), opened.Session.Id, offer.Request.ParentSessionId);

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
        if (!offer.IsScreen && errorCode != RtcClosedCode)
        {
            await ReplacePreviousAsync(opened.Previous, opened.Target.Slug, offer.Client, cancellationToken);
        }

        return errorCode == RtcClosedCode
            ? PcProblems.DirectRevoked()
            : RemoteCareProblems.CommandFailed(errorCode);
    }

    /// <summary>
    /// O que falta depois de o agente aceitar a oferta, nesta ordem: as anteriores saem, a permissão é reconferida, a resposta é
    /// esperada e o canal é entregue ao app. O cancelamento sobe para quem abriu a sessão, que a limpa.
    /// </summary>
    private async Task<IResult> CompleteAcceptedOfferAsync(
        PcRtcAnswers.Pending pending,
        PcRtcSession session,
        IReadOnlyList<PcRtcSession> previous,
        PcTarget target,
        string token,
        DateTimeOffset issuedAt,
        int maxLifetime,
        ClientInfo client,
        CancellationToken cancellationToken)
    {
        var granted = session.Scopes;
        var isScreen = granted == PcRtcScopes.Screen;

        // O agente aceitou a oferta: agora sim as anteriores do mesmo tipo saem do registro, com o aviso e a trilha.
        await ReplacePreviousAsync(previous, target.Slug, client, cancellationToken);

        // A permissão pode ter caído entre a primeira conferência e a aceitação do agente (o ouvinte de revogação não achava a sessão: ela
        // ainda não estava aceita). Reconfere com a MESMA regra da oferta (e do reconcile); se algum escopo caiu, nada do canal chega ao app.
        // As anteriores já saíram acima: o agente as trocou ao aceitar, e elas não podem ficar no registro segurando o PC.
        if (await PcRtcRights.StillValidAsync(
            resolver, grants, tv, session.UserId, granted, session.TvId, target.Slug, cancellationToken) != granted)
        {
            sessions.TakeOwned(session.Id, session.UserId);
            LogScreenRefusal(isScreen, "rights_revoked", session.Id, session.ParentSessionId);
            await CloseWithoutRequestAsync(target.Slug, session.Id);
            return PcProblems.DirectRevoked();
        }

        var negotiationResult = await WaitForAnswerAndCompleteNegotiationAsync(
            pending, session, session.UserId, isScreen, target.Slug, issuedAt, maxLifetime, target, session.TvId, client,
            session.ParentSessionId, cancellationToken);
        if (negotiationResult is null)
        {
            return RemoteCareProblems.Timeout();
        }

        var result = negotiationResult.Value;
        if (result.IsRevoked)
        {
            return PcProblems.DirectRevoked();
        }

        return TypedResults.Ok(new PcRtcOfferResponse(
            session.Id, result.Answer, token, (int)PcRtcSessions.TokenLifetime.TotalSeconds, PcRtcScopeNames.ToWire(granted),
            (granted & (PcRtcScopes.Pc | PcRtcScopes.Screen)) != PcRtcScopes.None ? target.AgentId : null));
    }

    private async Task RecordOfferOpenedAsync(
        Guid userId,
        PcTarget target,
        Guid? tvId,
        bool isScreen,
        ClientInfo client,
        CancellationToken cancellationToken)
    {
        // A trilha diz que o canal foi negociado e entregue (ele só abre depois, direto entre o app e o PC) e nunca leva SDP nem token.
        audit.Add(isScreen ? PairingEvents.PcScreenOpened : PairingEvents.PcDirectOpened, client, agentId: target.AgentId, userId: userId);
        if (tvId is { } openedTv)
        {
            // A trilha da TV: o canal com o escopo da TV abriu (a soma do que ele levar vem ao fechar). Vai pela outbox, no mesmo
            // SaveChanges da trilha do canal: as duas linhas saem juntas ou nenhuma sai.
            await events.PublishAsync(
                new TvDirectUsed(
                    IdGenerator.NewId(), time?.GetUtcNow() ?? DateTimeOffset.UtcNow, userId, openedTv, target.Slug, 0, 0,
                    TvDirectUsed.OpenedReason,
                    AuditText.Truncate(client.Ip, AuditText.IpMax), AuditText.Truncate(client.UserAgent, AuditText.UserAgentMax)),
                cancellationToken);
        }

        await db.SaveChangesAsync(cancellationToken);
    }

    /// <summary>Resultado da espera pela resposta e conclusão da negociação.</summary>
    private readonly record struct NegotiationResult(string Answer, bool IsRevoked);

    /// <summary>Espera a resposta do agente e completa a negociação: valida timeout, cancelamento, revogação e grava a trilha de abertura.</summary>
    private async Task<NegotiationResult?> WaitForAnswerAndCompleteNegotiationAsync(
        PcRtcAnswers.Pending pending,
        PcRtcSession session,
        Guid userId,
        bool isScreen,
        string agentSlug,
        DateTimeOffset issuedAt,
        int maxLifetime,
        PcTarget target,
        Guid? tvId,
        ClientInfo client,
        Guid? parentSessionId,
        CancellationToken cancellationToken)
    {
        var answer = await pending.WaitAsync(AnswerGrace, cancellationToken);
        if (answer is null)
        {
            sessions.TakeOwned(session.Id, userId);
            LogScreenRefusal(isScreen, "answer_timeout", session.Id, parentSessionId);
            if (isScreen)
            {
                await CloseWithoutRequestAsync(agentSlug, session.Id);
            }

            return null;
        }

        // A requisição pode ter caído enquanto a resposta chegava: sem ninguém para receber o canal, o catch abaixo o limpa e o registra.
        cancellationToken.ThrowIfCancellationRequested();

        // A negociação leva segundos, e a sessão pode ter sido revogada nesse meio (o ouvinte a tirou daqui e mandou o fechamento,
        // que pode ter passado na frente da oferta no agente): nada do canal chega ao app, e o agente é avisado outra vez.
        if (!sessions.FinishNegotiation(session.Id, userId, issuedAt + TimeSpan.FromSeconds(maxLifetime)))
        {
            if (isScreen)
            {
                sessions.TakeOwned(session.Id, userId);
            }

            LogScreenRefusal(isScreen, "closed_during_negotiation", session.Id, parentSessionId);
            await CloseWithoutRequestAsync(agentSlug, session.Id);
            return new NegotiationResult("", true);
        }

        await RecordOfferOpenedAsync(userId, target, tvId, isScreen, client, cancellationToken);

        // A requisição pode ter caído enquanto a trilha era gravada: sem ninguém para receber o canal, o catch abaixo o limpa e o registra.
        cancellationToken.ThrowIfCancellationRequested();

        return new NegotiationResult(answer, false);
    }

    /// <summary>A vida do canal em segundos: o que resta do token de acesso, limitado pelo teto do tipo de canal.</summary>
    internal static int MaxLifetimeSeconds(TimeSpan lifetime, bool isScreen) =>
        (int)Math.Min(lifetime.TotalSeconds, (isScreen ? ScreenMaxLifetime : MaxLifetime).TotalSeconds);

    /// <summary>A oferta da tela que a validação do pedido recusou, antes de chegar a <see cref="OfferAsync"/>.</summary>
    public void NoteInvalidOffer(PcRtcOfferRequest? request)
    {
        if (PcRtcScopeNames.Parse(request?.Scopes).HasFlag(PcRtcScopes.Screen))
        {
            LogScreenOfferRefused("invalid_request", ShortId(null), ShortId(request?.ParentSessionId));
        }
    }

    /// <summary>O que impede a tela antes de olhar o PC, na ordem da conferência; <c>null</c> se nada impede.</summary>
    private async Task<string?> ScreenBlockAsync(
        Guid userId, Guid? sessionFamily, PcRtcScopes requested, Guid? parentId, CancellationToken cancellationToken)
    {
        if (requested != PcRtcScopes.Screen)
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

    private async Task ReplacePreviousAsync(
        IReadOnlyList<PcRtcSession> previous, string agentSlug, ClientInfo client, CancellationToken cancellationToken)
    {
        foreach (var old in previous)
        {
            if (sessions.TakeOwned(old.Id, old.UserId) is null)
            {
                continue;
            }

            await gateway.SendAsync(agentSlug, PcMessages.RtcClose(old.Id, PcRtcCloseV1BodyReason.Replaced), cancellationToken);
            audit.Add(PcRtcAudit.ClosedEvent(old), client, agentId: old.AgentId, userId: old.UserId);
            // Grava já: o fechamento do canal anterior não pode se perder se algo falhar adiante.
            await db.SaveChangesAsync(cancellationToken);
        }
    }

    public async Task<IResult> CandidateAsync(
        Guid userId, Guid sessionId, PcRtcCandidateRequest request, CancellationToken cancellationToken, Guid? sessionFamily = null)
    {
        ArgumentNullException.ThrowIfNull(request);

        if (sessions.Get(sessionId, userId, negotiating: true, sessionFamily) is not { } session)
        {
            return PcProblems.DirectExpired();
        }

        var sent = await gateway.SendAsync(
            session.AgentSlug,
            PcMessages.RtcCandidate(sessionId, request.Candidate!, request.SdpMid, request.SdpMLineIndex),
            cancellationToken);
        return sent.IsSuccess ? TypedResults.NoContent() : PcProblems.FromGateway(sent.Error);
    }

    /// <summary>Fecha o canal da sessão. Quem não é dono dela (ou sessão que já fechou) recebe "não existe": nada vaza.</summary>
    public async Task<IResult> CloseAsync(Guid userId, Guid sessionId, ClientInfo client, CancellationToken cancellationToken, Guid? sessionFamily = null)
    {
        if (sessions.TakeOwned(sessionId, userId, sessionFamily ?? Guid.Empty) is not { } session)
        {
            return TypedResults.NotFound();
        }

        // Falhar o aviso (o PC caiu) não impede o registro: o canal já morreu junto com a conexão do agente.
        await gateway.SendAsync(session.AgentSlug, PcMessages.RtcClose(sessionId, PcRtcCloseV1BodyReason.Requested), cancellationToken);
        audit.Add(PcRtcAudit.ClosedEvent(session), client, agentId: session.AgentId, userId: userId);
        await db.SaveChangesAsync(cancellationToken);
        return TypedResults.NoContent();
    }

    /// <summary>O aviso de fechamento sem ninguém para esperar a resposta (a pessoa perdeu o acesso ou a requisição caiu): com prazo próprio.</summary>
    private async Task CloseWithoutRequestAsync(string agentSlug, Guid sessionId)
    {
        using var timeout = new CancellationTokenSource(PcRtcAccessListener.Timeout);
        try
        {
            await gateway.SendAsync(agentSlug, PcMessages.RtcClose(sessionId, PcRtcCloseV1BodyReason.Revoked), timeout.Token);
        }
        catch (OperationCanceledException)
        {
            // Sem resposta no prazo: a vida máxima do canal no agente é a garantia.
        }
    }

    /// <summary>A trilha do fechamento de um canal que a requisição cancelada deixou para trás; grava com prazo próprio, pois o token da requisição já caiu.</summary>
    private async Task AuditCancelledCloseAsync(PcRtcSession removed, ClientInfo client)
    {
        using var timeout = new CancellationTokenSource(PcRtcAccessListener.Timeout);
        try
        {
            // O que a gravação interrompida deixou pendente (a trilha de abertura e o aviso da TV na outbox) descreve um canal que o app nunca
            // recebeu: sai do contexto para não ser gravado junto com o fechamento. As trilhas de fechamento pendentes ficam: a troca do canal
            // anterior pode ter sido interrompida ao gravar o fechamento dele, que não se recupera depois (só sessões vivas são auditadas).
            foreach (var pending in db.ChangeTracker.Entries().Where(e => e.State == EntityState.Added && !IsClosingTrail(e)).ToList())
            {
                pending.State = EntityState.Detached;
            }

            audit.Add(PcRtcAudit.ClosedEvent(removed), client, agentId: removed.AgentId, userId: removed.UserId);
            await db.SaveChangesAsync(timeout.Token);
        }
        catch (OperationCanceledException)
        {
            // Sem gravar no prazo: o fechamento já foi feito, e a oferta cancelada segue com a sua exceção.
        }
    }

    private static bool IsClosingTrail(EntityEntry entry) =>
        entry.Entity is PairingAuditEntry { Event: PairingEvents.PcDirectClosed or PairingEvents.PcScreenClosed };
    /// <summary>32 bytes aleatórios em base64url sem preenchimento: 43 caracteres.</summary>
    private static string NewToken() =>
        Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).TrimEnd('=').Replace('+', '-').Replace('/', '_');
}
