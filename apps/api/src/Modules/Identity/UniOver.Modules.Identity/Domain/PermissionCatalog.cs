using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Contracts;

namespace UniOver.Modules.Identity.Domain;

/// <summary>
/// O catálogo inteiro das permissões: as compartilhadas (<see cref="AccessPermissions"/>) mais <see cref="OwnModules"/>. Tudo
/// que o Identity grava, lê e devolve passa por aqui, e o banco confere a mesma lista.
/// </summary>
internal static class PermissionCatalog
{
    /// <summary>As permissões de módulo que o catálogo compartilhado não tem.</summary>
    public static IReadOnlyList<string> OwnModules { get; } = [ClimateAccess.Module, VacuumAccess.Module];

    /// <summary>Na ordem em que a API as devolve.</summary>
    public static IReadOnlyList<string> All { get; } = [.. AccessPermissions.All, .. OwnModules];

    public static bool IsKnown(string? permission) => OwnModules.Contains(permission) || AccessPermissions.IsKnown(permission);

    public static bool IsModule(string? permission) => OwnModules.Contains(permission) || AccessPermissions.IsModule(permission);
}
