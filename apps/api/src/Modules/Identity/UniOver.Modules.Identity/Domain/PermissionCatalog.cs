using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Contracts;

namespace UniOver.Modules.Identity.Domain;

/// <summary>
/// O catálogo inteiro das permissões: as compartilhadas (<see cref="AccessPermissions"/>) mais <see cref="ClimateAccess"/>. Tudo
/// que o Identity grava, lê e devolve passa por aqui, e o banco confere a mesma lista.
/// </summary>
internal static class PermissionCatalog
{
    /// <summary>Na ordem em que a API as devolve.</summary>
    public static IReadOnlyList<string> All { get; } = [.. AccessPermissions.All, ClimateAccess.Module];

    public static bool IsKnown(string? permission) => permission == ClimateAccess.Module || AccessPermissions.IsKnown(permission);

    public static bool IsModule(string? permission) => permission == ClimateAccess.Module || AccessPermissions.IsModule(permission);
}
