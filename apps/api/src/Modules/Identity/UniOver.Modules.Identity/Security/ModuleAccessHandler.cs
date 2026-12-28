using Microsoft.AspNetCore.Authorization;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;

namespace UniOver.Modules.Identity.Security;

/// <summary>
/// O dono tem as permissões de <see cref="PermissionCatalog.OwnModules"/> como tem as outras. A conferência compartilhada só responde
/// pelo dono nas permissões do catálogo dela; a do convidado, que lê o banco, já serve para estas.
/// </summary>
internal sealed class ModuleAccessHandler : AuthorizationHandler<PermissionRequirement>
{
    protected override Task HandleRequirementAsync(AuthorizationHandlerContext context, PermissionRequirement requirement)
    {
        if (requirement.Alternatives.Count == 0
            && PermissionCatalog.OwnModules.Contains(requirement.Permission)
            && context.User.Identity?.IsAuthenticated == true
            && AccountRoles.Of(context.User) == AccountRoles.Owner)
        {
            context.Succeed(requirement);
        }

        return Task.CompletedTask;
    }
}
