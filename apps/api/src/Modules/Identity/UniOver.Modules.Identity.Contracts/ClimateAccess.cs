namespace UniOver.Modules.Identity.Contracts;

/// <summary>
/// A permissão do módulo de Clima e o nome da política que a exige. O Identity a soma ao catálogo compartilhado (<c>AccessPermissions</c>)
/// e registra a política; o módulo só a cita nas rotas.
/// </summary>
public static class ClimateAccess
{
    /// <summary>Usar o módulo de Clima: só os aparelhos da própria conta.</summary>
    public const string Module = "module:climate";

    public const string Policy = "permission:" + Module;
}
