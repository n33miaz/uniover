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
    /// Prefixo da chave do bloqueio de transação (<c>pg_advisory_xact_lock</c>) usado na leitura do vínculo por
    /// computador. A transação fecha antes do envio para não segurar conexão do pool durante a espera do transporte; a
    /// serialização entre leitura e envio nesta instância fica com o portão em memória por computador.
    /// </summary>
    internal const string AgentLockPrefix = "tv-cleanup-config:";

    private readonly object _gatesLock = new();
    private readonly Dictionary<string, AgentGate> _gates = new(StringComparer.Ordinal);

    internal int PendingCountFor(string agentSlug)
    {
        lock (_gatesLock)
        {
            return _gates.TryGetValue(agentSlug, out var gate) ? gate.Waiters : 0;
        }
    }

    public async Task PublishAsync(string? agentSlug = null, CancellationToken cancellationToken = default)
    {
        if (agentSlug is not null)
        {
            // No hello, o agente pode voltar em outra instância depois de perder a última TV.
            await ReconcileAsync(agentSlug, cancellationToken);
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
    /// Cada WebSocket pertence a uma instância. O semáforo ordena os envios dela e o identificador de sessão impede
    /// que o transporte entregue um corpo antigo num socket posterior. O hello da nova sessão relê o vínculo, inclusive
    /// se a TV foi removida. Com o mesmo socket, outra instância pode gravar enquanto o envio espera sem ter como
    /// avisar o agente. Por isso conferimos o vínculo após a entrega, antes de liberar a vez deste computador.
    /// </summary>
    private async Task DeliverAsync(string agentSlug, bool unboundWhenMissing, CancellationToken cancellationToken)
    {
        // Desconectado ou sem a capacidade, nada pode sair: nem entra na fila nem abre transação.
        if (!CanReceive(agentSlug))
            return;

        var gate = AcquireGate(agentSlug);
        try
        {
            await gate.Semaphore.WaitAsync(cancellationToken);
            try
            {
                await PublishOnSessionAsync(agentSlug, gate, unboundWhenMissing, cancellationToken);
            }
            finally
            {
                gate.Semaphore.Release();
            }
        }
        finally
        {
            ReleaseGate(agentSlug, gate);
        }
    }

    private async Task PublishOnSessionAsync(
        string agentSlug, AgentGate gate, bool unboundWhenMissing, CancellationToken cancellationToken)
    {
        if (presence.Get(agentSlug) is not { Connected: true, SessionId: { } sessionId } info)
            return;

        var capabilities = info.Capabilities;
        var knowsMaintenance = capabilities.Contains(MaintenanceCapability, StringComparer.Ordinal);
        if (!knowsMaintenance && !capabilities.Contains(Capability, StringComparer.Ordinal))
            return;

        var tv = await ReadTvAsync(agentSlug, cancellationToken);
        bool correcting = false;
        while (tv is not null || (unboundWhenMissing && knowsMaintenance))
        {
            var light = await settings.TvLightCleanupEnabledAsync(cancellationToken);
            var deep = await settings.TvDeepCleanupEnabledAsync(cancellationToken);
            var threshold = await settings.TvDeepCleanupMemoryThresholdMbAsync(cancellationToken);
            var body = tv is null
                ? BuildBody(capabilities, false, false, false, "[]", false, light, deep, threshold, autoMaintenance: false)
                : BuildBody(
                    capabilities, tv.AllowBackgroundAppClosing, tv.FocusModeEnabled, tv.ShortAnimationsEnabled,
                    tv.RestrictedBackgroundPackages, tv.FocusClosesBackground, light, deep, threshold,
                    tv.FocusPackages, tv.AutoMaintenanceEnabled);
            if (gate.LastCorrection is { } last && last.RequiredSessionId == sessionId && JsonElement.DeepEquals(last.Body, body))
                return;

            var message = new TvMessage("tv.cleanup.config.v1", body) { RequiredSessionId = sessionId };
            gate.LastCorrection = null;
            var outcome = await sender.PostAsync(agentSlug, message, cancellationToken);
            if (!outcome.IsDelivered || presence.Get(agentSlug) is not { Connected: true } current || current.SessionId != sessionId)
                return;

            if (correcting)
                gate.LastCorrection = message;
            // Depois de enfileirar no socket, a correção de uma troca já confirmada independe do pedido HTTP.
            cancellationToken = CancellationToken.None;
            var confirmed = await ReadTvAsync(agentSlug, cancellationToken);
            if (confirmed == tv)
                return;

            correcting = true;
            tv = confirmed;
            unboundWhenMissing = true;
        }
    }

    private async Task<TvCleanupSnapshot?> ReadTvAsync(string agentSlug, CancellationToken cancellationToken)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<TvDbContext>();
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        await db.Database.ExecuteSqlInterpolatedAsync(
            $"SELECT pg_advisory_xact_lock(hashtextextended({AgentLockPrefix + agentSlug}, 0))", cancellationToken);
        // Lida depois do bloqueio e solta antes do envio: enxerga toda troca confirmada e devolve a conexão ao pool.
        var tv = await db.Tvs.AsNoTracking()
            .Where(tv => tv.AgentSlug == agentSlug)
            .Select(tv => new TvCleanupSnapshot(
                tv.AllowBackgroundAppClosing, tv.FocusModeEnabled, tv.ShortAnimationsEnabled,
                tv.RestrictedBackgroundPackages, tv.FocusClosesBackground, tv.FocusPackages,
                tv.AutoMaintenanceEnabled))
            .SingleOrDefaultAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return tv;
    }

    private AgentGate AcquireGate(string agentSlug)
    {
        lock (_gatesLock)
        {
            if (!_gates.TryGetValue(agentSlug, out var gate))
            {
                gate = new AgentGate();
                _gates[agentSlug] = gate;
            }

            gate.Waiters++;
            return gate;
        }
    }

    private void ReleaseGate(string agentSlug, AgentGate gate)
    {
        lock (_gatesLock)
        {
            if (--gate.Waiters == 0)
            {
                _gates.Remove(agentSlug);
                gate.Semaphore.Dispose();
            }
        }
    }

    private sealed class AgentGate
    {
        public SemaphoreSlim Semaphore { get; } = new(1, 1);
        public int Waiters;
        public TvMessage? LastCorrection { get; set; }
    }

    private sealed record TvCleanupSnapshot(
        bool AllowBackgroundAppClosing,
        bool FocusModeEnabled,
        bool ShortAnimationsEnabled,
        string RestrictedBackgroundPackages,
        bool FocusClosesBackground,
        string? FocusPackages,
        bool AutoMaintenanceEnabled);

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
