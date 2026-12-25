using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using UniOver.Modules.Devices.Domain;

namespace UniOver.Modules.Devices.Features.PcSharing;

/// <summary>What a route of the PC asks of a member of a shared PC; <see cref="PcMemberScopes.None"/> refuses every member.</summary>
internal sealed record PcMemberAccess(PcMemberScopes Scope);

/// <summary>
/// Each route of the PC says here what it asks of a member (ADR 0050). A route that says nothing is refused to every member: whoever adds
/// one has to decide.
/// </summary>
internal static class PcMemberRoutes
{
    /// <summary>A member reaches the route with <paramref name="scope"/>.</summary>
    public static RouteHandlerBuilder ForMembersWith(this RouteHandlerBuilder route, PcMemberScopes scope) =>
        route.WithMetadata(new PcMemberAccess(scope));

    /// <summary>Only the account that paired the PC reaches the route.</summary>
    public static RouteHandlerBuilder OnlyForTheOwner(this RouteHandlerBuilder route) => route.ForMembersWith(PcMemberScopes.None);

    public static PcMemberScopes ScopeOf(HttpContext? http) =>
        http?.GetEndpoint()?.Metadata.GetMetadata<PcMemberAccess>()?.Scope ?? PcMemberScopes.None;

    /// <summary>The route in progress serves a member with these scopes. Without a route, or with one that said nothing, never.</summary>
    public static bool Serves(HttpContext? http, PcMemberScopes held) =>
        ScopeOf(http) is var asked && asked != PcMemberScopes.None && held.HasFlag(asked);
}
