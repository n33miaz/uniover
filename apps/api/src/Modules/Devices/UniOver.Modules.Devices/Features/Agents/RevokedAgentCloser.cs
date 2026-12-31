using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using UniOver.Modules.Devices.Features.PrelogonAccess;
using UniOver.Modules.Devices.Features.PresenceService;
using UniOver.Modules.Devices.Ports;

namespace UniOver.Modules.Devices.Features.Agents;

/// <summary>
/// Derruba as conexões vivas de um agente que acabou de perder o lugar (revogado ou substituído): o canal principal, o do
/// serviço de presença e o da tela de entrada. Só é chamado depois do commit, e por isso não recebe o token do pedido: quem chamou pode desistir,
/// a revogação já vale. Cada fechamento tem o próprio prazo (<see cref="DevicesTransportOptions.RevokedCloseWaitSeconds"/>), e
/// a falha de um não impede o outro nem chega a quem chamou.
/// </summary>
/// <remarks>
/// O fechamento é pelo slug, que é único entre todos os agentes, inclusive os revogados: o agente novo do mesmo PC recebe
/// outro slug e nunca é alcançado por aqui.
/// </remarks>
internal sealed partial class RevokedAgentCloser(
    IAgentSessionCloser sessions,
    PresenceServiceStates presence,
    TimeProvider time,
    IOptions<DevicesTransportOptions> options,
    ILogger<RevokedAgentCloser> logger,
    PrelogonConnections? prelogon = null)
{
    private readonly TimeSpan _wait = options.Value.RevokedCloseWait;

    public Task CloseAsync(string slug)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(slug);
        return Task.WhenAll(
            TryCloseAsync(slug, "main", token => sessions.CloseAsync(slug, AgentCloseReason.Revoked, token)),
            TryCloseAsync(slug, "presence", token => presence.CloseAsync(slug, AgentCloseReason.Revoked, token)),
            TryCloseAsync(slug, "prelogon", token => prelogon?.CloseRevokedAsync(slug, token) ?? Task.CompletedTask));
    }

    private async Task TryCloseAsync(string slug, string channel, Func<CancellationToken, Task> close)
    {
        try
        {
            // O prazo vale duas vezes: cancela o fechamento e solta quem espera, mesmo que ele ignore o cancelamento.
            await CloseWithinAsync(close).WaitAsync(_wait, time);
        }
#pragma warning disable CA1031 // A revogação já foi gravada: a falha do fechamento é registrada, nunca devolvida como erro.
        catch (Exception ex)
#pragma warning restore CA1031
        {
            LogCloseFailed(slug, channel, ex.GetType().Name);
        }
    }

    /// <summary>O prazo pertence ao fechamento, não a quem espera: ele só é descartado quando o fechamento termina.</summary>
    private async Task CloseWithinAsync(Func<CancellationToken, Task> close)
    {
        using var limit = new CancellationTokenSource(_wait, time);
        await close(limit.Token);
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "A conexão {Channel} do agente revogado {AgentId} não pôde ser fechada ({ErrorType}).")]
    private partial void LogCloseFailed(string agentId, string channel, string errorType);
}
