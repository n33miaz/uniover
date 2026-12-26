using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Security;
using UniOver.SharedKernel;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>As chamadas sobre um canal já pedido: candidatos, fechamento e a trilha de cada um.</summary>
internal sealed partial class PcRtcHandler
{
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

    /// <summary>
    /// Fecha as telas que não são do login do canal de controle novo. Só sai do registro a que o aviso alcançou: se uma falhar, ela fica
    /// marcada, para a próxima oferta (ou a volta do agente) a fechar, e o erro devolvido impede a entrega deste canal.
    /// </summary>
    private async Task<Error?> EndScreensOfAnotherLoginAsync(PcRtcSession control, ClientInfo client, CancellationToken cancellationToken)
    {
        foreach (var screen in sessions.ScreensOfAnotherLogin(control))
        {
            var sent = await gateway.SendAsync(
                control.AgentSlug, PcMessages.RtcClose(screen.Id, PcRtcCloseV1BodyReason.Replaced), cancellationToken);
            if (sent.IsFailure)
            {
                sessions.MarkRevokePending(screen.Id);
                return sent.Error;
            }

            if (sessions.TakeOwned(screen.Id, screen.UserId) is not null)
            {
                audit.Add(PcRtcAudit.ClosedEvent(screen), client, agentId: screen.AgentId, userId: screen.UserId);
                await db.SaveChangesAsync(cancellationToken);
            }
        }

        return null;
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
}
