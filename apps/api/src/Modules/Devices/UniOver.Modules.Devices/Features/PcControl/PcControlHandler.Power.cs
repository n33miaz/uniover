using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Security;

namespace UniOver.Modules.Devices.Features.PcControl;

internal sealed partial class PcControlHandler
{
    /// <summary>
    /// Energia do PC. Desligar e reiniciar devolvem o identificador da contagem aceita (<see cref="PcPowerScheduled"/>); o cancelamento com
    /// <paramref name="countdownId"/> só atinge essa contagem: o agente que declarou <see cref="PcMessages.PowerCancelCapability"/> recebe o
    /// identificador e confere; a um anterior ele só vai (sem o campo) se for a contagem que a API sabe estar correndo lá, e outra volta como
    /// <see cref="PcProblems.CountdownGone"/> sem enviar nada. Sem identificador, o cancelamento de antes. Desligar e reiniciar com <paramref name="forcedCloseWarned"/> falso não vão a um agente
    /// sem a mesma capacidade (ele pode fechar os programas à força): voltam como <see cref="PcProblems.ForcedCloseUnannounced"/>.
    /// <paramref name="delay"/>: o desligamento é agendado para daqui a esse tempo (a mensagem já o leva). Quem recebeu o PC só cancela o que a
    /// própria conta pediu (ver <see cref="OwnCountdownAsync"/>).
    /// </summary>
    public async Task<IResult> PowerAsync(
        Guid userId,
        OutboundMessage message,
        string auditEvent,
        Guid? countdownId,
        ClientInfo client,
        CancellationToken cancellationToken,
        string? requiredCapability = null,
        bool? forcedCloseWarned = null,
        TimeSpan? delay = null)
    {
        if (auditEvent == PairingEvents.PcShutdown || auditEvent == PairingEvents.PcRestart)
        {
            return await RunAsync(
                userId, message, PowerTimeout, auditEvent, client, cancellationToken, requiredCapability,
                onSuccess: (slug, commandId) => TypedResults.Ok(new PcPowerScheduled(
                    commandId, countdowns.ScheduleOf(slug) is { } schedule && schedule.CountdownId == commandId ? schedule.At : null)),
                delay: delay,
                refuse: forcedCloseWarned == false
                    ? (_, capabilities) => capabilities.Contains(PcMessages.PowerCancelCapability, StringComparer.Ordinal)
                        ? null
                        : PcProblems.ForcedCloseUnannounced()
                    : null);
        }

        if (auditEvent != PairingEvents.PcShutdownCancelled)
        {
            return await RunAsync(userId, message, PowerTimeout, auditEvent, client, cancellationToken, requiredCapability);
        }

        var chosen = await ReadyTargetAsync(userId, cancellationToken);
        if (chosen.Failure is not null)
        {
            return chosen.Failure;
        }

        if (chosen.IsShared)
        {
            countdownId = await OwnCountdownAsync(userId, chosen, countdownId, cancellationToken);
            if (countdownId is null)
            {
                return PcProblems.NotShared();
            }
        }

        return await RunAsync(
            userId, message, PowerTimeout, auditEvent, client, cancellationToken, requiredCapability,
            onSuccess: (slug, _) =>
            {
                countdowns.Cancelled(slug, countdownId);
                return TypedResults.NoContent();
            },
            adapt: countdownId is { } id
                ? (capabilities, outbound) => capabilities.Contains(PcMessages.PowerCancelCapability, StringComparer.Ordinal)
                    ? PcMessages.WithCountdown(outbound, id)
                    : outbound
                : null,
            // Um agente anterior cancela às cegas o que estiver contando: só vai a ele o cancelamento da contagem que a API sabe estar
            // correndo lá. Outra (a tela mostrava uma que já acabou) é recusada sem enviar nada, e a viva segue lembrada.
            refuse: countdownId is { } wanted
                ? (slug, capabilities) => capabilities.Contains(PcMessages.PowerCancelCapability, StringComparer.Ordinal)
                    || countdowns.IsLive(slug, wanted)
                        ? null
                        : PcProblems.CountdownGone()
                : null);
    }

    /// <summary>
    /// A contagem que o cancelamento de quem recebeu o PC pode levar; nula quando ele não pode cancelar nada. Com <paramref name="asked"/>, ela
    /// mesma, a não ser que a API saiba que é de outra conta (a que ninguém conhece segue, e quem responde é o PC: é assim que o app pede a
    /// aprovação do celular). Sem ela, a que corre no PC, se foi esta conta que a pediu, ou a que esta conta pediu depois e ficou sem resposta:
    /// o PC pode tê-la aceitado, e confere o identificador.
    /// </summary>
    private async Task<Guid?> OwnCountdownAsync(Guid userId, ReadyTarget target, Guid? asked, CancellationToken cancellationToken)
    {
        // Gravadas antes de o comando sair (ver RunAsync): valem também depois de a API reiniciar.
        var floor = time.GetUtcNow() - PcPowerCountdowns.Lifetime;
        var own = await db.PcMemberShutdowns.AsNoTracking()
            .Where(s => s.AgentId == target.AgentId && s.UserId == userId && s.Due > floor)
            .OrderByDescending(s => s.AskedAt)
            .Select(s => new { s.Id, s.AskedAt, s.AwaitingReply })
            .ToListAsync(cancellationToken);
        var running = countdowns.Running(target.Slug);
        if (asked is { } id)
        {
            var ofAnother = !own.Exists(s => s.Id == id) && (running?.Id == id || countdowns.Peek(target.Slug, id) is not null);
            return ofAnother ? null : id;
        }

        return own.Find(s => s.Id == running?.Id
            || (s.AwaitingReply && (running is not { } other || other.Countdown?.At < s.AskedAt)))?.Id;
    }
}
