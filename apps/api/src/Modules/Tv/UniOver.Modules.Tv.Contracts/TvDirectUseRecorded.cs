using UniOver.SharedKernel;

namespace UniOver.Modules.Tv.Contracts;

/// <summary>
/// A TV registrou o uso de um canal direto (teclas ou textos). Imutável depois de publicado.
/// A entrega é "pelo menos uma vez": o consumidor trata duplicatas pela idempotência do registro.
/// </summary>
/// <param name="UserId">Quem usou o canal.</param>
/// <param name="TvId">A TV usada.</param>
/// <param name="AgentSlug">O computador (agente) que controla a TV.</param>
/// <param name="Keys">Total de teclas enviadas no canal.</param>
/// <param name="Texts">Total de textos enviados no canal.</param>
/// <param name="Reason">Motivo: <c>opened</c> na abertura, <c>closed</c> no fechamento.</param>
/// <param name="Ip">IP de quem usou (pode ser nulo).</param>
/// <param name="UserAgent">User-Agent de quem usou (pode ser nulo).</param>
public sealed record TvDirectUseRecorded(
    Guid Id,
    DateTimeOffset OccurredAt,
    Guid UserId,
    Guid TvId,
    string AgentSlug,
    int Keys,
    int Texts,
    string Reason,
    string? Ip,
    string? UserAgent) : IIntegrationEvent
{
    public const string EventType = "tv.direct-use-recorded.v1";

    public string Type => EventType;
}