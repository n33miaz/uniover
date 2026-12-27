using Microsoft.AspNetCore.Http;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.PcControl;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Security;
using UniOver.Modules.Tv.Contracts;
using UniOver.SharedKernel;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>O que vem depois de o agente aceitar a oferta: a reconferência, a espera pela resposta e a trilha de abertura.</summary>
internal sealed partial class PcRtcHandler
{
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

        // O agente aceitou a oferta: agora sim as anteriores do mesmo tipo saem do registro, com o aviso e a trilha.
        await ReplacePreviousAsync(previous, target.Slug, client, cancellationToken);
        if (!PcRtcOfferScopes.IsAttached(granted))
        {
            // A tela que esperava no PC só pode seguir no canal da mesma sessão de login; o app ainda não tem o token deste.
            if (await EndScreensOfAnotherLoginAsync(session, client, cancellationToken) is { } unreachable)
            {
                sessions.TakeOwned(session.Id, session.UserId);
                await CloseWithoutRequestAsync(target.Slug, session.Id);
                return PcProblems.FromGateway(unreachable);
            }
        }

        // A permissão pode ter caído entre a primeira conferência e a aceitação do agente (o ouvinte de revogação não achava a sessão: ela
        // ainda não estava aceita). Reconfere com a MESMA regra da oferta (e do reconcile); se algum escopo caiu, nada do canal chega ao app.
        // As anteriores já saíram acima: o agente as trocou ao aceitar, e elas não podem ficar no registro segurando o PC.
        if (await PcRtcRights.StillValidAsync(
            resolver, grants, tv, session.UserId, granted, session.TvId, target.Slug, cancellationToken,
            issuedAt + TimeSpan.FromSeconds(maxLifetime)) != granted)
        {
            sessions.TakeOwned(session.Id, session.UserId);
            LogAttachedRefusal(granted, "rights_revoked", session.Id, session.ParentSessionId);
            await CloseWithoutRequestAsync(target.Slug, session.Id);
            return PcProblems.DirectRevoked();
        }

        var negotiationResult = await WaitForAnswerAndCompleteNegotiationAsync(
            pending, session, target, issuedAt, maxLifetime, client, cancellationToken);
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
            (granted & (PcRtcScopes.Pc | PcRtcScopes.Screen | PcRtcScopes.Files)) != PcRtcScopes.None ? target.AgentId : null));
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
        PcTarget target,
        DateTimeOffset issuedAt,
        int maxLifetime,
        ClientInfo client,
        CancellationToken cancellationToken)
    {
        var isScreen = session.Scopes == PcRtcScopes.Screen;
        var isAttached = PcRtcOfferScopes.IsAttached(session.Scopes);

        var answer = await pending.WaitAsync(AnswerGrace, cancellationToken);
        if (answer is null)
        {
            sessions.TakeOwned(session.Id, session.UserId);
            LogAttachedRefusal(session.Scopes, "answer_timeout", session.Id, session.ParentSessionId);
            if (isAttached)
            {
                await CloseWithoutRequestAsync(target.Slug, session.Id);
            }

            return null;
        }

        // A requisição pode ter caído enquanto a resposta chegava: sem ninguém para receber o canal, o catch abaixo o limpa e o registra.
        cancellationToken.ThrowIfCancellationRequested();

        // A negociação leva segundos, e a sessão pode ter sido revogada nesse meio (o ouvinte a tirou daqui e mandou o fechamento,
        // que pode ter passado na frente da oferta no agente): nada do canal chega ao app, e o agente é avisado outra vez.
        if (!sessions.FinishNegotiation(session.Id, session.UserId, issuedAt + TimeSpan.FromSeconds(maxLifetime)))
        {
            if (isAttached)
            {
                sessions.TakeOwned(session.Id, session.UserId);
            }

            LogAttachedRefusal(session.Scopes, "closed_during_negotiation", session.Id, session.ParentSessionId);
            await CloseWithoutRequestAsync(target.Slug, session.Id);
            return new NegotiationResult("", true);
        }

        await RecordOfferOpenedAsync(session.UserId, target, session.TvId, isScreen, client, cancellationToken);

        // A requisição pode ter caído enquanto a trilha era gravada: sem ninguém para receber o canal, o catch abaixo o limpa e o registra.
        cancellationToken.ThrowIfCancellationRequested();

        return new NegotiationResult(answer, false);
    }
}
