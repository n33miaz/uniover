using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv.Ports;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.Modules.Tv.Features.Cleanup;

/// <summary>
/// Publica a configuração no mesmo canal de comandos, só para agente que a declarou. Cada TV leva a preferência dela
/// de fechar apps em segundo plano (desligada por padrão); os ajustes gerais vêm do Sistema.
/// </summary>
internal sealed class CleanupSettingsPublisher(
    ISystemSettings settings, IAgentPresenceReader presence, ITvCommandSender sender, IServiceScopeFactory scopes)
    : ITvCleanupSettingsPublisher
{
    public const string Capability = "tv.cleanup.automatic.v1";

    /// <summary>
    /// Quem a anuncia entende os campos dos ajustes leves. O schema v1 antigo recusa campo desconhecido e descartaria a
    /// mensagem inteira (inclusive a limpeza que já funciona), então os demais agentes recebem exatamente o corpo antigo.
    /// </summary>
    public const string LightSettingsCapability = "tv.light-settings.v1";

    /// <summary>
    /// Quem a anuncia fecha os apps de fundo no Modo Foco. Mesma razão da capacidade acima: o campo novo só vai a quem
    /// o entende, e o agente só o recebe verdadeiro com o Modo Foco ligado nesta TV.
    /// </summary>
    public const string FocusClosesBackgroundCapability = "tv.focus-closes-background.v1";

    /// <summary>
    /// Quem a anuncia recebe o catálogo do Modo Foco da TV (<c>focusPackages</c>). Sem ela o campo nunca vai (o schema antigo
    /// recusaria a mensagem inteira) e o agente segue com a lista de fábrica dele.
    /// </summary>
    public const string FocusCatalogCapability = "tv.focus-catalog.v1";

    /// <summary>
    /// Quem a anuncia (a TV Samsung) recebe também a preferência da manutenção automática desta TV. O campo só vai a
    /// quem o declara, pelo mesmo motivo das capacidades acima: o schema recusa campo desconhecido.
    /// </summary>
    public const string MaintenanceCapability = "tv.maintenance.v1";

    /// <summary>
    /// Prefixo da chave do bloqueio de transação (<c>pg_advisory_xact_lock</c>) por computador. Vale entre instâncias
    /// da API: duas entregas para o mesmo computador nunca intercalam leitura e envio.
    /// </summary>
    internal const string AgentLockPrefix = "tv-cleanup-config:";

    public async Task PublishAsync(string? agentSlug = null, CancellationToken cancellationToken = default)
    {
        if (agentSlug is not null)
        {
            await DeliverAsync(agentSlug, unboundWhenMissing: false, cancellationToken);
            return;
        }

        // Ajuste geral do Sistema: cada computador com TV recebe a sua, um de cada vez, pela mesma via serializada.
        List<string> slugs;
        await using (var scope = scopes.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<TvDbContext>();
            slugs = await db.Tvs.AsNoTracking().Select(tv => tv.AgentSlug).ToListAsync(cancellationToken);
        }

        foreach (var slug in slugs.Where(CanReceive))
            await DeliverAsync(slug, unboundWhenMissing: false, cancellationToken);
    }

    public Task ReconcileAsync(string agentSlug, CancellationToken cancellationToken = default) =>
        DeliverAsync(agentSlug, unboundWhenMissing: true, cancellationToken);

    /// <summary>
    /// Lê o vínculo confirmado e envia ao computador sob o bloqueio dele, que só é solto depois do envio. Assim uma
    /// entrega que leu um vínculo antigo termina antes de a próxima ler, e a última a enviar sempre leva o vínculo mais
    /// novo; reler sem o bloqueio só estreitaria a janela. A coluna <c>agent_slug</c> é única: o computador controla
    /// no máximo uma TV. Sem ela, só quem faz manutenção automática recebe algo (com a manutenção desligada), e apenas
    /// quando <paramref name="unboundWhenMissing"/> pede, isto é, depois de uma troca ou remoção.
    /// </summary>
    private async Task DeliverAsync(string agentSlug, bool unboundWhenMissing, CancellationToken cancellationToken)
    {
        // Desconectado ou sem a capacidade, nada pode sair: nem abre transação.
        if (!CanReceive(agentSlug))
            return;

        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<TvDbContext>();
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        await db.Database.ExecuteSqlInterpolatedAsync(
            $"SELECT pg_advisory_xact_lock(hashtextextended({AgentLockPrefix + agentSlug}, 0))", cancellationToken);
        // Lida depois do bloqueio: enxerga toda troca confirmada antes desta entrega começar.
        var tv = await db.Tvs.AsNoTracking()
            .Where(tv => tv.AgentSlug == agentSlug)
            .Select(tv => new { tv.AllowBackgroundAppClosing, tv.FocusModeEnabled, tv.ShortAnimationsEnabled, tv.RestrictedBackgroundPackages, tv.FocusClosesBackground, tv.FocusPackages, tv.AutoMaintenanceEnabled })
            .SingleOrDefaultAsync(cancellationToken);
        if (presence.Get(agentSlug) is not { Connected: true } info)
            return;

        var capabilities = info.Capabilities;
        var knowsMaintenance = capabilities.Contains(MaintenanceCapability, StringComparer.Ordinal);
        if (tv is null ? !unboundWhenMissing || !knowsMaintenance
            : !knowsMaintenance && !capabilities.Contains(Capability, StringComparer.Ordinal))
            return;

        var light = await settings.TvLightCleanupEnabledAsync(cancellationToken);
        var deep = await settings.TvDeepCleanupEnabledAsync(cancellationToken);
        var threshold = await settings.TvDeepCleanupMemoryThresholdMbAsync(cancellationToken);
        var body = tv is null
            // O computador não controla mais TV nenhuma: um agendamento pendente não pode agir na que deixou de ser dele.
            ? BuildBody(capabilities, false, false, false, "[]", false, light, deep, threshold, autoMaintenance: false)
            : BuildBody(
                capabilities, tv.AllowBackgroundAppClosing, tv.FocusModeEnabled, tv.ShortAnimationsEnabled,
                tv.RestrictedBackgroundPackages, tv.FocusClosesBackground, light, deep, threshold,
                tv.FocusPackages, tv.AutoMaintenanceEnabled);
        await sender.PostAsync(agentSlug, new TvMessage("tv.cleanup.config.v1", body), cancellationToken);
        await transaction.CommitAsync(cancellationToken);
    }

    private bool CanReceive(string agentSlug) =>
        presence.Get(agentSlug) is { Connected: true } info
        && (info.Capabilities.Contains(Capability, StringComparer.Ordinal)
            || info.Capabilities.Contains(MaintenanceCapability, StringComparer.Ordinal));

    /// <summary>
    /// O corpo que o agente entende: sem <see cref="LightSettingsCapability"/> vai exatamente o corpo antigo, e o campo
    /// <c>focusClosesBackground</c> só existe para quem anuncia <see cref="FocusClosesBackgroundCapability"/>.
    /// </summary>
    internal static JsonElement BuildBody(
        IReadOnlyList<string> capabilities, bool closeBackgroundApps, bool focus, bool shortAnimations, string packages,
        bool focusCloses, bool light, bool deep, int threshold, string? focusPackages = null,
        bool autoMaintenance = true)
    {
        var knowsMaintenance = capabilities.Contains(MaintenanceCapability, StringComparer.Ordinal);
        if (!capabilities.Contains(LightSettingsCapability, StringComparer.Ordinal))
        {
            var old = new Dictionary<string, object>
            {
                ["lightEnabled"] = light,
                ["deepEnabled"] = deep,
                ["deepThresholdMb"] = threshold,
                ["closeBackgroundApps"] = closeBackgroundApps,
            };
            if (knowsMaintenance)
                old["maintenanceEnabled"] = autoMaintenance;
            return JsonSerializer.SerializeToElement(old);
        }

        var knowsFocusCloses = capabilities.Contains(FocusClosesBackgroundCapability, StringComparer.Ordinal);
        var fields = new Dictionary<string, object>
        {
            ["lightEnabled"] = light,
            ["deepEnabled"] = deep,
            ["deepThresholdMb"] = threshold,
            ["closeBackgroundApps"] = closeBackgroundApps,
            ["focusEnabled"] = focus,
            ["shortAnimationsEnabled"] = shortAnimations,
            ["restrictedPackages"] = ReadPackages(packages),
        };
        // Só o Modo Foco ligado nesta TV pode mandar fechar apps: desligado, o campo vai falso.
        if (knowsFocusCloses)
            fields["focusClosesBackground"] = focus && focusCloses;

        // Só uma lista que o administrador mudou vai; sem ela o agente usa a de fábrica (campo ausente = padrão).
        if (focusPackages is not null && capabilities.Contains(FocusCatalogCapability, StringComparer.Ordinal))
            fields["focusPackages"] = ReadPackages(focusPackages);
        if (knowsMaintenance)
            fields["maintenanceEnabled"] = autoMaintenance;
        return JsonSerializer.SerializeToElement(fields);
    }

    private static string[] ReadPackages(string json)
    {
        try { return JsonSerializer.Deserialize<string[]>(json) ?? []; }
        catch (JsonException) { return []; }
    }
}
