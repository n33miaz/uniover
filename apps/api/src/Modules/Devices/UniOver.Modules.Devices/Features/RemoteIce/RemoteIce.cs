using System.Security.Claims;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Security;
using UniOver.Modules.Identity.Contracts;
using UniOver.SharedKernel;

namespace UniOver.Modules.Devices.Features.RemoteIce;

/// <summary>
/// The servers for one offer, which names <paramref name="GrantId"/> to use them. Empty, without the id, when no provider is configured: the
/// channel stays direct.
/// </summary>
internal sealed record RemoteIceResponse(
    IReadOnlyList<RemoteIceServer> IceServers,
    int ExpiresInSeconds,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] Guid? GrantId = null);

/// <summary>
/// Issues the relay key of ONE channel (ADR 0060): only to the account that paired the PC, with the PC permission, from a device the PC has
/// already accepted, after a recent passkey. The line of the audit trail is written before the provider is asked and is also what the limits
/// count, so a restart, a failure or two requests at once never issue more than the ceiling.
/// </summary>
internal sealed class RemoteIceHandler(
    PcAgentResolver resolver,
    PcOriginReader origins,
    PcDeviceStates deviceStates,
    IAccessGrants grants,
    ISessionFamilyDirectory families,
    IAccountRoleDirectory accounts,
    IAuthorizationService authorization,
    IRemoteIceProvider provider,
    RemoteIceLeases leases,
    RemoteIceRevoker revoker,
    PairingAuditWriter audit,
    DevicesDbContext db,
    IOptionsMonitor<DevicesModuleOptions> options,
    TimeProvider time)
{
    public const string StepUpAction = "devices.pc-remote";

    private const string LockKey = "devices.remote-ice";

    public async Task<IResult> IssueAsync(
        ClaimsPrincipal user, Guid userId, Guid? sessionFamily, TimeSpan lifetime, ClientInfo client, CancellationToken cancellationToken)
    {
        Guid? agentId = null;
        async Task<IResult> Stop(string stopped, IResult problem, Guid? grant = null)
        {
            audit.Add(stopped, client, agentId, grant, userId);
            await db.SaveChangesAsync(cancellationToken);
            return problem;
        }

        // Before anything about the configuration: who cannot use the PC gets one answer, with the feature on, off or without a key.
        if (!string.Equals(AccountRoles.Of(user), AccountRoles.Owner, StringComparison.Ordinal)
            || !await grants.HasAsync(userId, AccessPermissions.PcModule, cancellationToken))
        {
            return await Stop(PairingEvents.PcRemoteIceRefused, PcProblems.DirectForbidden());
        }

        var settings = options.CurrentValue.RemoteIce;
        if (!settings.HasKey)
        {
            return TypedResults.Ok(new RemoteIceResponse([], 0));
        }

        if (!settings.Issues)
        {
            return await Stop(PairingEvents.PcRemoteIceSwitchedOff, RemoteIceProblems.SwitchedOff());
        }

        if (lifetime < PcRtcHandler.MinLifetime)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        if (sessionFamily is not { } family)
        {
            return await Stop(PairingEvents.PcRemoteIceRefused, PcProblems.DirectForbidden());
        }

        if (await resolver.ResolveAsync(userId, cancellationToken) is not { IsShared: false } target)
        {
            return await Stop(PairingEvents.PcRemoteIceRefused, resolver.Missing());
        }

        agentId = target.AgentId;
        var origin = origins.Read();
        var check = PcRtcOfferChecks.Check(target, PcRtcScopes.Pc, null, false, origin, deviceStates.RefusalFor);
        if (check.IsRefused)
        {
            return await Stop(PairingEvents.PcRemoteIceRefused, check.Problem!);
        }

        // Not being refused is not enough: the PC must have accepted an offer of this device, which is what the direct attempt does.
        if (origin.DeviceId is null || !deviceStates.IsAccepted(target.Slug, origin.DeviceId))
        {
            return await Stop(PairingEvents.PcRemoteIceRefused, RemoteIceProblems.DirectFirst());
        }

        if (!(await authorization.AuthorizeAsync(user, null, StepUp.Policy(StepUpAction))).Succeeded)
        {
            return await Stop(PairingEvents.PcRemoteIceRefused, PcProblems.StepUpRequired(StepUpAction));
        }

        // The keys no offer took would hold their places until they expire. Once taken from memory, the cancellation has to finish even if
        // the request does not.
        foreach (var unclaimed in leases.TakeUnclaimed(userId))
        {
            await revoker.RevokeAsync(unclaimed, CancellationToken.None);
        }

        var grantId = IdGenerator.NewId();
        var channelLife = lifetime < PcRtcHandler.MaxLifetime ? lifetime : PcRtcHandler.MaxLifetime;
        var validity = channelLife + PcRtcSessions.TokenLifetime;
        var lease = new RemoteIceLease(grantId, userId, family, target.AgentId, string.Empty, time.GetUtcNow() + validity);

        // Held before the access is confirmed in the database: an end from here on finds the key, and one from before is already written there.
        leases.Hold(lease);
        var reserved = false;
        try
        {
            if (!await families.IsActiveAsync(userId, family, cancellationToken)
                || !await accounts.KeepsModuleAsync(userId, AccessPermissions.PcModule, cancellationToken))
            {
                return await Stop(PairingEvents.PcRemoteIceRefused, PcProblems.DirectForbidden());
            }

            reserved = await ReserveAsync(settings, grantId, userId, target.AgentId, client, cancellationToken);
            if (!reserved)
            {
                return await Stop(PairingEvents.PcRemoteIceQuotaStopped, RemoteIceProblems.QuotaReached());
            }
        }
        finally
        {
            if (!reserved)
            {
                leases.Discard(grantId);
            }
        }

        // The key counts from now: the reservation may have waited for its turn.
        var expiresAt = time.GetUtcNow() + validity;

        // Not the request's: a key the provider issued for a request that was abandoned still has to be known, to be cancelled.
        var servers = await provider.IssueAsync(grantId, validity, CancellationToken.None);
        if (servers?.FirstOrDefault(s => s.Username is not null) is not { Username: { } username })
        {
            leases.Discard(grantId);
            // What was reserved stays reserved: the provider may have issued the key and only the answer was lost.
            return await Stop(PairingEvents.PcRemoteIceFailed, RemoteIceProblems.ProviderFailed(), grantId);
        }

        if (!leases.Confirm(lease with { Username = username, ExpiresAt = expiresAt }))
        {
            return await Stop(PairingEvents.PcRemoteIceRefused, RemoteIceProblems.GrantRefused(), grantId);
        }

        return TypedResults.Ok(new RemoteIceResponse(servers!, (int)validity.TotalSeconds, grantId));
    }

    /// <summary>Counts and writes under one lock of the database, so two requests (or two instances) never take the same last place.</summary>
    private async Task<bool> ReserveAsync(
        RemoteIceOptions settings, Guid grantId, Guid userId, Guid agentId, ClientInfo client, CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        await db.Database.ExecuteSqlAsync($"SELECT pg_advisory_xact_lock(hashtextextended({LockKey}, 0))", cancellationToken);

        var now = time.GetUtcNow();
        var (window, day, alive) = (now - RemoteIceOptions.Window, now - TimeSpan.FromDays(1), now - RemoteIceOptions.MaxValidity);
        var issued = db.PairingAudit.AsNoTracking().Where(r => r.Event == PairingEvents.PcRemoteIceIssued);
        var revoked = db.PairingAudit.AsNoTracking().Where(r => r.Event == PairingEvents.PcRemoteIceRevoked && r.OccurredAt > alive);

        if ((await issued.CountAsync(r => r.OccurredAt > window, cancellationToken) + 1) * RemoteIceOptions.ReservedGigabytes > settings.MonthlyGigabytes
            || await issued.CountAsync(r => r.UserId == userId && r.OccurredAt > day, cancellationToken) >= settings.PerAccountPerDay
            || await issued.CountAsync(
                r => (r.UserId == userId || r.AgentId == agentId) && r.OccurredAt > alive && !revoked.Any(x => x.PairingId == r.PairingId),
                cancellationToken) >= settings.Concurrent)
        {
            return false;
        }

        audit.Add(PairingEvents.PcRemoteIceIssued, client, agentId, grantId, userId);
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return true;
    }
}

internal static class RemoteIceProblems
{
    public static IResult SwitchedOff() => Problem(
        StatusCodes.Status503ServiceUnavailable, "remote-ice-off", "O acesso ao PC por outras redes está desligado.");
    public static IResult DirectFirst() => Problem(
        StatusCodes.Status409Conflict, "remote-ice-direct-first", "Tente primeiro a conexão direta com este computador.");
    /// <summary>One answer for every id an offer cannot use: unknown, expired, used, or of another account, login session or PC.</summary>
    public static IResult GrantRefused() => Problem(
        StatusCodes.Status409Conflict, "remote-ice-grant", "O acesso por outras redes não vale mais. Tente de novo.");
    public static IResult QuotaReached() => Problem(
        StatusCodes.Status429TooManyRequests, "remote-ice-quota", "O limite de uso do acesso por outras redes foi atingido.");
    public static IResult ProviderFailed() => Problem(
        StatusCodes.Status502BadGateway, "remote-ice-failed", "O acesso por outras redes não respondeu. Tente de novo.");

    private static IResult Problem(int status, string type, string title) =>
        Results.Problem(statusCode: status, title: title, type: ProblemDetailsExtensions.TypeBase + type);
}

internal static class RemoteIceRegistration
{
    public static void AddRemoteIce(this IServiceCollection services)
    {
        services.AddSingleton<RemoteIceLeases>();
        services.AddHostedService<RemoteIceStartupNotice>();
        services.AddHostedService<RemoteIceRevocations>();
        services.AddScoped<RemoteIceRevoker>();
        services.AddScoped<UniOver.Modules.Identity.Contracts.IUserAccessListener, RemoteIceAccessListener>();
        services.AddScoped<RemoteIceHandler>();
        services.AddHttpClient<IRemoteIceProvider, CloudflareIceProvider>(CloudflareIceProvider.Configure)
            .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler { AllowAutoRedirect = false, UseCookies = false })
            .RemoveAllLoggers();
    }

    public static void MapRemoteIce(this IEndpointRouteBuilder endpoints) =>
        endpoints.MapGroup("/api/v1/pc/rtc").WithPcSelection().MapPost("/ice", async (
                ICurrentUser current, HttpContext http, RemoteIceHandler handler, TimeProvider time, CancellationToken cancellationToken) =>
            {
                http.Response.Headers.CacheControl = "no-store";
                return current.UserId is { } userId
                    ? await handler.IssueAsync(
                        http.User, userId, current.SessionId, PcRtcEndpoints.RemainingAccess(http.User, time), ClientInfo.From(http), cancellationToken)
                    : RemoteCareProblems.Unauthenticated();
            })
            .RequireAuthorization(PcRtcEndpoints.Policy).RequireRateLimiting(RateLimitPolicies.PcRtc)
            // No client reads it yet: it enters the published contract with the first one.
            .ExcludeFromDescription();
}
