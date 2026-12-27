using Microsoft.AspNetCore.Authorization;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Contracts;

namespace UniOver.Modules.Identity.Security;

/// <summary>
/// O dono tem <see cref="ClimateAccess"/> como tem as outras permissões. A conferência compartilhada só responde pelo dono nas
/// permissões do catálogo dela; a do convidado, que lê o banco, já serve para esta.
/// </summary>
internal sealed class ClimateAccessHandler : AuthorizationHandler<PermissionRequirement>
{
    protected override Task HandleRequirementAsync(AuthorizationHandlerContext context, PermissionRequirement requirement)
    {
        if (requirement is { Permission: ClimateAccess.Module, Alternatives.Count: 0 }
            && context.User.Identity?.IsAuthenticated == true
            && AccountRoles.Of(context.User) == AccountRoles.Owner)
        {
            context.Succeed(requirement);
        }

        return Task.CompletedTask;
    }
}
