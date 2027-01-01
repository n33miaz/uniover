using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Security;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>A entrega de um comando ao agente: recusas antes do envio, espera da resposta, trilha e registro.</summary>
internal sealed partial class PcControlHandler
{
    /// <summary>
    /// <paramref name="requiredCapability"/>: a capacidade que o agente precisa ter declarado para entender a mensagem (a v2 de
    /// uma tecla). Sem ela nada é enviado e o pedido volta como 409 <c>pc-key-unsupported</c>; PC ausente e desconectado
    /// continuam sendo a resposta de antes. <paramref name="isReading"/>: só pergunta algo ao PC, e a tela aberta o repete sozinha; não
    /// conta no tempo de uso.
    /// </summary>
    public async Task<IResult> RunAsync(
        Guid userId,
        OutboundMessage message,
        TimeSpan timeout,
        string? auditEvent,
        ClientInfo client,
        CancellationToken cancellationToken,
        string? requiredCapability = null,
        int? seq = null,
        string? epoch = null,
        string? focus = null,
        Func<string, Guid, IResult>? onSuccess = null,
        Func<IReadOnlyList<string>, OutboundMessage, OutboundMessage>? adapt = null,
        Func<string, IReadOnlyList<string>, IResult?>? refuse = null,
        TimeSpan? delay = null,
        bool isReading = false)
    {
        var target = await ReadyTargetAsync(userId, cancellationToken);
        if (target.Failure is not null)
        {
            return target.Failure;
        }

        if (requiredCapability is not null && CapabilityProblem(target.HelloAt, target.Capabilities, requiredCapability, time.GetUtcNow()) is { } problem)
        {
            return problem;
        }

        // O programa que precisa estar na frente: só um agente que o confere recebe o campo. Para um anterior o pedido é recusado (e não
        // mandado sem o campo), pois a tecla iria para a janela que estivesse na frente.
        if (focus is not null && CapabilityProblem(target.HelloAt, target.Capabilities, PcMessages.TargetCapability, time.GetUtcNow()) is { } focusProblem)
        {
            return focusProblem;
        }

        // O pedido que não pode ir a este agente (pelo que ele declarou e pelo que a API sabe dele): nada é enviado.
        if (refuse?.Invoke(target.Slug, target.Capabilities) is { } refused)
        {
            return refused;
        }

        var focused = focus is null ? message : PcMessages.WithTarget(message, focus);
        // Campo que só um agente que o declarou entende (o corpo de um anterior é fechado): quem chama decide pelas capacidades dele.
        focused = adapt is null ? focused : adapt(target.Capabilities, focused);
        focused = PcMessages.WithOwner(focused, target.IsOwner, target.HelloAt, target.Capabilities);
        var origin = origins.Read();
        var outbound = PcMessages.WithOrigin(NumberedFor(target, focused, seq, epoch), target.Capabilities, origin, withOperation: true);
        using var clipboardRead = message.RequestId is { } requestId
            ? clipboard.Expect(target.Slug, requestId, cancellationToken)
            : null;
        // Quem segura uma tecla ou um botão fica anotado antes de sair, para o fim do acesso soltar: a conta que recebeu o PC e também a que
        // o pareou, que perde o acesso com o módulo ou com o tempo de uso.
        var holds = held.Observe(userId, target.AgentId, target.Slug, outbound);
        // A soltura só é esquecida quando o PC a confirma: até lá o fim do acesso a repete.
        var released = held.Releasing(userId, target.AgentId, outbound);
        // O desligamento de quem recebeu o PC é gravado antes de sair: se o acesso acabar, a qualquer momento, dá para cancelá-lo.
        var countsDown = target.IsShared && (auditEvent is PairingEvents.PcShutdown or PairingEvents.PcRestart);
        if (countsDown)
        {
            var happensIn = delay ?? PcPowerCountdowns.ImmediateDelay;
            if (target.PowerUntil <= time.GetUtcNow() + happensIn)
            {
                return PcProblems.PowerAfterAccess();
            }

            outbound = outbound with { RequestId = Guid.CreateVersion7() };
            if (!await shutdowns.RememberAsync(userId, target.AgentId, outbound.RequestId!.Value, origin, delay, cancellationToken))
            {
                // O acesso acabou depois de o PC ser escolhido: sem o registro ninguém cancelaria o desligamento, então nada é enviado.
                return PcProblems.NotShared();
            }
        }

        var started = time.GetTimestamp();
        // O comando que deixa linha é esperado mesmo que o app largue o pedido: o PC age assim mesmo, e a trilha precisa dizer quem pediu.
        var wait = auditEvent is null ? cancellationToken : lifetime.ApplicationStopping;
        UniOver.SharedKernel.Result<AgentReply> reply;
        try
        {
            reply = await gateway.RequestAsync(target.Slug, outbound, timeout, wait);
        }
        finally
        {
            // Também quando o app largou o pedido: a tecla já pode ter saído.
            if (holds)
            {
                await ReleaseIfEndedAsync(userId, target, outbound);
            }
        }

        if (countsDown)
        {
            var countdown = outbound.RequestId!.Value;
            if (reply.IsSuccess)
            {
                await shutdowns.AnsweredAsync(countdown);
            }

            if (reply.IsSuccess && reply.Value.Ok)
            {
                // Antes do cancelamento logo abaixo, que precisa saber qual contagem corre lá e tira da lembrança a que cancelar.
                RememberCountdown(auditEvent, target, userId, client, reply.Value.CorrelationId, DueAfter(delay));
                await shutdowns.AcceptedAsync(userId, target.AgentId, countdown);
            }
            else if (reply.IsSuccess && PcProblems.IsDeviceRefusal(reply.Value.Error?.Code))
            {
                await shutdowns.RefusedAsync(countdown);
            }

            // O acesso pode ter acabado com o comando a caminho. Quem ainda pode desligar o PC fica como está.
            await shutdowns.CancelAsync(userId, target.AgentId, ended: false);
        }

        if (reply.IsSuccess && reply.Value.Ok)
        {
            released?.Invoke();
        }

        var elapsedMs = (long)time.GetElapsedTime(started).TotalMilliseconds;
        var outcome = OutcomeOf(reply);
        LogOperation(origin.OperationId, message.Type, "nuvem", elapsedMs, outcome);
        if (reply.IsFailure)
        {
            // Sem resposta no prazo o comando já estava com o agente e pode ter sido executado: fica na trilha. Sem sessão
            // para entregar (nada saiu) e mensagem recusada pelo contrato (nunca saiu daqui) não deixam linha. Limite
            // conhecido: se o socket cai depois da entrega e antes da resposta, o gateway também diz "offline" e a
            // tentativa fica sem linha.
            if (reply.Error.Code == AgentErrors.TimeoutCode)
            {
                await AuditFailedAttemptAsync(auditEvent, client, target.AgentId, userId);
            }

            return PcProblems.FromGateway(reply.Error);
        }

        if (!reply.Value.Ok && reply.Value.Error?.Code == PcProblems.CountdownGoneCode)
        {
            // O agente não cancelou nada (a contagem pedida já tinha acabado): nem o cancelamento nem uma falha vão à trilha.
            return PcProblems.CountdownGone();
        }

        if (!reply.Value.Ok)
        {
            await AuditFailedAttemptAsync(auditEvent, client, target.AgentId, userId);
            // O dono não aprovou este aparelho no PC (ainda ou nunca): 403 claro, e não "o agente não conseguiu".
            return PcProblems.IsDeviceRefusal(reply.Value.Error?.Code)
                ? PcProblems.DeviceRefused(reply.Value.Error!.Code)
                : RemoteCareProblems.CommandFailed(reply.Value.Error?.Code);
        }

        if (!isReading)
        {
            usage.Command(userId, target.AgentId);
        }

        if (auditEvent is not null)
        {
            audit.Add(auditEvent, client, agentId: target.AgentId, userId: userId);
            await db.SaveChangesAsync(CancellationToken.None);
        }

        if (!countsDown)
        {
            RememberCountdown(auditEvent, target, userId, client, reply.Value.CorrelationId, DueAfter(delay));
        }

        // Os comandos que devolvem dados (o que toca, o texto da área de transferência) montam a resposta com o que o agente mandou antes do
        // resultado, achado pelo agente e pelo identificador deste pedido.
        return onSuccess is null ? TypedResults.NoContent() : onSuccess(target.Slug, reply.Value.CorrelationId);
    }

    private DateTimeOffset? DueAfter(TimeSpan? delay) => delay is { } after ? time.GetUtcNow() + after : null;

    /// <summary>
    /// O acesso acabou com o comando a caminho: o que ele apertou pode ter chegado depois da soltura, que já o tirou da lista. Anota de novo e
    /// solta outra vez (soltar o que já está solto não faz nada). Com prazo próprio, o das outras solturas: quem pediu pode já ter ido embora.
    /// </summary>
    private async Task ReleaseIfEndedAsync(Guid userId, ReadyTarget target, OutboundMessage pressed)
    {
        using var limit = new CancellationTokenSource(PcRtcAccessListener.Timeout);
        try
        {
            if (await grants.HasAsync(userId, AccessPermissions.PcModule, limit.Token)
                && await resolver.ReachAsync(userId, target.AgentId, limit.Token) is not null)
            {
                return;
            }
        }
        catch (OperationCanceledException)
        {
            // Não deu para saber a tempo: o agente solta sozinho o que fica preso.
            return;
        }

        held.Observe(userId, target.AgentId, target.Slug, pressed);
        await ender.ReleaseAsync(userId, target.AgentId);
    }

    /// <summary>
    /// A contagem de desligar ou reiniciar que o agente acabou de aceitar fica lembrada (quem pediu, de onde): se ela não terminar no
    /// pedido, o agente avisa depois, com o identificador dela (o id do comando que a agendou), e a falha vai à auditoria com essa pessoa.
    /// O cancelamento aceito a esquece (ver <see cref="PowerAsync"/>).
    /// </summary>
    private void RememberCountdown(
        string? auditEvent, ReadyTarget target, Guid userId, ClientInfo client, Guid commandId, DateTimeOffset? due)
    {
        if (auditEvent == PairingEvents.PcShutdown || auditEvent == PairingEvents.PcRestart)
        {
            // O desfecho guardado era da contagem anterior.
            powerNotices.Forget(target.Slug);
            countdowns.Scheduled(
                target.Slug,
                commandId,
                new PcPowerCountdown(target.AgentId, userId, client, auditEvent == PairingEvents.PcShutdown ? "SHUTDOWN" : "RESTART", Due: due));
            if (due is { } at)
            {
                LogSchedule(commandId, at);
            }
        }
    }

    /// <summary>
    /// Se o agente não puder receber a mensagem que precisa de <paramref name="capability"/>: sem o <c>hello</c> da sessão de
    /// agora (queda recente, API reiniciada) nada se sabe, e a resposta é "reconectando"; com o <c>hello</c> sem a capacidade,
    /// "atualize o agente" só depois de <see cref="CapabilitySettle"/>, pois antes pode ser um agente novo ainda declarando.
    /// </summary>
    internal static IResult? CapabilityProblem(
        DateTimeOffset? helloAt, IReadOnlyList<string> capabilities, string capability, DateTimeOffset now)
    {
        if (helloAt is not { } at)
        {
            return PcProblems.Reconnecting();
        }

        if (capabilities.Contains(capability, StringComparer.Ordinal))
        {
            return null;
        }

        return now - at < CapabilitySettle ? PcProblems.Reconnecting() : PcProblems.KeyUnsupported();
    }

    /// <summary>O resultado em texto fixo para o registro: nunca o texto livre do agente, só o código estável dele.</summary>
    private static string OutcomeOf(UniOver.SharedKernel.Result<AgentReply> reply) =>
        reply.IsFailure
            ? reply.Error.Code
            : reply.Value.Ok ? "ok" : reply.Value.Error?.Code ?? "falhou";

    /// <summary>
    /// Uma linha por comando do PC que não é movimento: a operação (o <c>X-Operation-Id</c> do pedido, o mesmo que o agente registra), o tipo, o
    /// caminho, quanto levou até o resultado e como terminou. Nunca o texto, as teclas nem as coordenadas.
    /// </summary>
    [LoggerMessage(Level = LogLevel.Information, Message = "Operação {OperationId}: {Type} via {Path}; {ElapsedMs} ms; resultado {Outcome}.")]
    private partial void LogOperation(string operationId, string type, string path, long elapsedMs, string outcome);

    /// <summary>A hora do desligamento agendado, junto da linha da trilha (que não tem coluna para ela).</summary>
    [LoggerMessage(Level = LogLevel.Information, Message = "Desligamento {CountdownId} agendado para {At:O}.")]
    private partial void LogSchedule(Guid countdownId, DateTimeOffset at);

    /// <summary>Grava a tentativa que o agente recusou ou deixou sem resposta; só as ações auditadas têm linha.</summary>
    private async Task AuditFailedAttemptAsync(string? auditEvent, ClientInfo client, Guid agentId, Guid userId)
    {
        if (auditEvent is null || PairingEvents.PcFailureOf(auditEvent) is not { } failedEvent)
        {
            return;
        }

        audit.Add(failedEvent, client, agentId: agentId, userId: userId);
        await db.SaveChangesAsync(CancellationToken.None);
    }
}
