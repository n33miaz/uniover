using UniOver.SharedKernel;

namespace UniOver.Modules.Devices.Contracts.Pairing;

/// <summary>
/// O dono aprovou um pareamento que substitui um agente antigo do mesmo PC e da mesma conta (ADR 0030): o antigo foi revogado
/// na mesma transação e o que estava ligado a ele passa ao novo. Imutável depois de publicado. Só ids, slugs e instante.
/// </summary>
/// <param name="ReplacedBy">A conta que aprovou a troca (o dono dos dois agentes).</param>
public sealed record AgentReplaced(
    Guid Id,
    DateTimeOffset OccurredAt,
    Guid OldAgentId,
    string OldSlug,
    Guid NewAgentId,
    string NewSlug,
    Guid ReplacedBy) : IIntegrationEvent
{
    public const string EventType = "devices.agent-replaced.v1";

    public string Type => EventType;
}
