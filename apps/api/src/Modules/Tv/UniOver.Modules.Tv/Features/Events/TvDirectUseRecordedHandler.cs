using UniOver.BuildingBlocks.Messaging;
using UniOver.Modules.Tv.Contracts;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Features.Events;

/// <summary>
/// Consome o evento de uso direto da TV vindo da outbox do módulo Devices. A entrega é "pelo menos uma vez":
/// o registro na TV é idempotente (mesma chave composta userId + tvId + agentSlug + reason evita duplicatas).
/// </summary>
internal sealed class TvDirectUseRecordedHandler(ITvDirectChannels tv) : IIntegrationEventHandler<TvDirectUseRecorded>
{
    public async Task HandleAsync(TvDirectUseRecorded integrationEvent, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(integrationEvent);

        var use = new TvDirectUse(
            integrationEvent.UserId,
            integrationEvent.TvId,
            integrationEvent.AgentSlug,
            integrationEvent.Keys,
            integrationEvent.Texts,
            integrationEvent.Reason,
            integrationEvent.Ip,
            integrationEvent.UserAgent);

        await tv.RecordUseAsync(use, cancellationToken);
    }
}