namespace UniOver.Modules.Devices.Ports;

/// <summary>
/// Quem conduz uma conexão do serviço de presença (ADR 0025), já autenticada pelo token de presença. É outra porta que a
/// do canal do agente: essa conexão nunca entra no hub, nunca recebe comando e nunca substitui a conexão do agente.
/// </summary>
public interface IPresenceSessionHandler
{
    /// <summary>
    /// Lê a conexão até ela acabar. <paramref name="admission"/> é a abertura começada antes de validar o token (o item
    /// <see cref="Features.Agents.DeviceAuth.PresenceAdmissionItem"/> do pedido); <paramref name="stopping"/> é o
    /// desligamento da API.
    /// </summary>
    Task RunAsync(IAgentSession session, PresenceAdmission admission, CancellationToken stopping);
}
