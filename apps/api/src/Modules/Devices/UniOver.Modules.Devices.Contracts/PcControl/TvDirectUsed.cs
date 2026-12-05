using UniOver.SharedKernel;

namespace UniOver.Modules.Devices.Contracts.PcControl;

/// <summary>
/// Um canal direto com o escopo da TV abriu ou fechou, para a trilha da TV. Sai pela outbox do módulo Devices, na MESMA transação da
/// trilha do canal: a linha da TV não se perde se o processo cair, e a entrega é repetida até dar certo ou atingir o limite de
/// tentativas da outbox (8 por padrão, quando a mensagem vai para a fila de mortos). O <see cref="Id"/> é a chave de
/// idempotência de quem assina (a reentrega não duplica a trilha). Imutável depois de publicado.
/// <para>
/// As teclas e os textos vão só como soma: nenhuma tecla vai uma a uma, e o texto digitado nunca chega aqui, nem o tamanho. IP e
/// User-Agent só vão na abertura (o fechamento vem do agente, sem cliente); a outbox apaga este evento depois de
/// <see cref="RetentionDays"/> dias, o mesmo prazo da trilha de comandos da TV.
/// </para>
/// </summary>
/// <param name="Reason"><see cref="OpenedReason"/> na abertura; no fechamento, o motivo que o agente deu.</param>
public sealed record TvDirectUsed(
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
    public const string EventType = "devices.tv-direct-used.v1";

    /// <summary>O motivo do canal com o escopo da TV que abriu (ainda sem nada levado).</summary>
    public const string OpenedReason = "opened";

    /// <summary>Por quantos dias o evento fica na outbox (e na fila de mortos) depois de criado.</summary>
    public const int RetentionDays = 30;

    public string Type => EventType;
}
