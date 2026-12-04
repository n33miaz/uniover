using UniOver.BuildingBlocks.Messaging;
using UniOver.Modules.Devices.Contracts.Pairing;
using UniOver.Modules.Devices.Ports;

namespace UniOver.Modules.Devices.Features.PresenceService;

/// <summary>
/// Quando um agente é revogado, fecha a conexão viva do serviço de presença dele (o token de presença deixa de valer com
/// o agente). A entrega é "pelo menos uma vez"; fechar o que já fechou não faz nada.
/// </summary>
internal sealed class PresenceRevokedCloser(PresenceServiceStates states) : IIntegrationEventHandler<AgentRevoked>
{
    public Task HandleAsync(AgentRevoked integrationEvent, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(integrationEvent);
        return states.CloseAsync(integrationEvent.Slug, AgentCloseReason.Revoked, cancellationToken);
    }
}
