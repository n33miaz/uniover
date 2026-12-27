using UniOver.Modules.Tv.Features.Config;

namespace UniOver.Modules.Tv.Features.Tvs;

/// <summary>
/// Validação dos pedidos de criar e atualizar uma TV: o computador tem de ser um pareado plausível e o nome, quando vem,
/// já normalizado. Diz também se uma atualização pede algum ajuste da TV.
/// </summary>
internal static class TvManageValidator
{
    /// <summary>
    /// Erros por campo de <see cref="CreateTvRequest"/> e <see cref="UpdateTvRequest"/>. O nome sai normalizado
    /// (espaços arrumados, NFC); nulo quando não há nome ou ele foi recusado.
    /// </summary>
    public static Dictionary<string, string[]> Validate(string? agentSlug, string? name, bool requireAgent, out string? normalizedName)
    {
        var errors = BindAgentValidator.ValidateName(name, out normalizedName);
        if ((requireAgent && !BindAgentValidator.IsPlausibleSlug(agentSlug)) || (agentSlug is not null && !BindAgentValidator.IsPlausibleSlug(agentSlug)))
        {
            errors["agentSlug"] = [BindAgentValidator.AgentRefused];
        }

        return errors;
    }

    /// <summary>O pedido mexe em algo que a TV mesma faz (ajustes de luz, fechamento de apps, manutenção).</summary>
    public static bool WantsSettings(UpdateTvRequest request) =>
        WantsLightSettings(request) || request.AllowBackgroundAppClosing == true || request.AutoMaintenanceEnabled is not null;

    /// <summary>
    /// São os ajustes que só fazem sentido quando o agente presente os entende: luz do Modo Foco e catálogo de apps.
    /// </summary>
    public static bool WantsLightSettings(UpdateTvRequest request) =>
        request.FocusModeEnabled == true || request.ShortAnimationsEnabled == true || request.RestrictedBackgroundPackages is { Count: > 0 }
        || request.FocusClosesBackground == true || request.FocusPackages is not null;
}
