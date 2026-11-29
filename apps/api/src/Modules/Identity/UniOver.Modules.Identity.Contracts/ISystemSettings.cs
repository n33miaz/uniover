namespace UniOver.Modules.Identity.Contracts;

/// <summary>Valores editáveis do sistema; consumidores não conhecem a persistência do Identity.</summary>
public interface ISystemSettings
{
    Task<string> OffContactAsync(CancellationToken cancellationToken = default);
    Task<int> MaxComputersPerGuestAsync(CancellationToken cancellationToken = default);
    Task<int> AgentOfflineMinutesAsync(CancellationToken cancellationToken = default);
    Task<bool> TvLightCleanupEnabledAsync(CancellationToken cancellationToken = default);
    Task<bool> TvDeepCleanupEnabledAsync(CancellationToken cancellationToken = default);
    Task<int> TvDeepCleanupMemoryThresholdMbAsync(CancellationToken cancellationToken = default);
}

/// <summary>
/// Entrega ao agente as preferências de limpeza depois de uma alteração já confirmada. Sem <paramref name="agentSlug"/>
/// vale para todos os computadores com TV; com ele, só para o computador indicado (o que acabou de conectar).
/// </summary>
public interface ITvCleanupSettingsPublisher
{
    Task PublishAsync(string? agentSlug = null, CancellationToken cancellationToken = default);

    /// <summary>
    /// Depois de uma troca de vínculo ou remoção já confirmada, alinha o computador ao vínculo gravado: se ele controla
    /// uma TV, recebe as preferências dela; se não controla nenhuma, quem faz manutenção automática a recebe desligada,
    /// para não agir numa TV que deixou de ser dele. Leitura e envio para o mesmo computador são serializados, então a
    /// última reconciliação sempre entrega o vínculo mais novo. Sem implementação, nada é enviado.
    /// </summary>
    Task ReconcileAsync(string agentSlug, CancellationToken cancellationToken = default) => Task.CompletedTask;
}
