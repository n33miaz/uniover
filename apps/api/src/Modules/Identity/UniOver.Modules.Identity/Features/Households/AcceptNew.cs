using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Npgsql;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Features.AcceptGuestInvite;
using UniOver.Modules.Identity.Features.Login;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;
using UniOver.SharedKernel;

namespace UniOver.Modules.Identity.Features.Households;

/// <summary>
/// A link of a family accepted by who has no account: the account, its place in the family and its session are one transaction. It is
/// born with the permissions to use a PC and a TV of its own (<see cref="HouseholdOptions.NewAccountPermissions"/>), which open nothing of
/// anybody else, and appears in the list of people.
/// </summary>
internal sealed class AcceptNewHandler(
    IdentityDbContext db, HouseholdService households, PasswordService passwords, AccessTokenIssuer tokens, LoginAuditWriter audit,
    TimeProvider time, IOptions<IdentityModuleOptions> options)
{
    /// <param name="request">Already validated.</param>
    public async Task<(HouseholdStatus Status, NewSession? Session)> HandleAsync(
        HouseholdNewAccountRequest request, ClientInfo client, CancellationToken ct)
    {
        var (settings, asked) = (options.Value, time.GetUtcNow());

        // Looked at before the hash of the password, which is expensive: who guesses secrets does not spend the server.
        var hash = SecretTokens.Hash(request.Token);
        if (hash is null || !await HouseholdServiceQueries.Open(db.HouseholdInvites, asked).AnyAsync(
            i => i.TokenHash == hash && db.Households.Any(h => h.Id == i.HouseholdId && h.DeletedAt == null), ct))
        {
            return (HouseholdStatus.InviteInvalid, null);
        }

        if (!settings.Households.AllowGuests)
        {
            return (HouseholdStatus.NotAllowed, null);
        }

        // Before the transaction, so the household is not held meanwhile.
        var (userId, passwordHash) = (IdGenerator.NewId(), passwords.Hash(request.Password!));

        // Leaving early undoes it all, so a refused person does not spend the invite.
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var (status, joined) = await households.JoinAsync(userId, hash, client, ct);
        if (joined is not var (household, now))
        {
            return (status, null);
        }

        // Counted under the lock of the household, the only one the holder has: two links at the same time cannot pass the limit. An
        // account created by a link has the instant in which the link was used: one reading of the clock is given to both.
        var holder = await db.Users.AsNoTracking().SingleAsync(u => u.Id == household.OwnerUserId, ct);
        if (holder.IsBlocked)
        {
            return (HouseholdStatus.InviteInvalid, null);
        }

        if (holder.Role != AccountRoles.Owner && !holder.IsPeopleManager
            && await db.HouseholdInvites.CountAsync(
                i => i.CreatedBy == holder.Id && db.Users.Any(u => u.Id == i.UsedBy && u.CreatedAt == i.UsedAt), ct) >= settings.Households.MaxNewAccounts)
        {
            return (HouseholdStatus.TooManyNewAccounts, null);
        }

        var user = User.CreateGuest(userId, request.Email!, request.Name!, passwordHash, now);
        user.SetDisplayName(request.Name!, now);
        var email = user.Email;
        if (await db.Users.AnyAsync(u => u.Email == email, ct))
        {
            return (HouseholdStatus.EmailUnavailable, null);
        }

        db.Users.Add(user);

        // Only here, and not when a PC is connected: that would give back what an administrator took away.
        db.UserGrants.AddRange(settings.Households.GrantedToNewAccounts.Distinct(StringComparer.Ordinal)
            .Select(p => UserGrant.Create(user.Id, p, holder.Id, now)));
        var session = await NewSession.AddAsync(db, tokens, settings, user, client, now, ct);
        audit.Add(user.Id, AuditEvents.LoginSucceeded, client);
        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException ex) when (ex.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation })
        {
            // Another acceptance created the same account meanwhile.
            return (HouseholdStatus.EmailUnavailable, null);
        }

        await transaction.CommitAsync(ct);
        return (HouseholdStatus.Done, session);
    }
}

internal static class AcceptNewEndpoint
{
    /// <summary>
    /// Anonymous: there is no account yet. The credential is the secret of the link (32 random bytes, one use, a short life, only its hash
    /// in the database), in the body and never in the address, with the limit per address of the household invites.
    /// </summary>
    public static void MapAcceptNew(this IEndpointRouteBuilder household) =>
        household.MapPost("/invites/accept-new", HandleAsync)
            .AllowAnonymous()
            .RequireRateLimiting(RateLimitPolicies.HouseholdInvite)
            .Produces<LoginResponse>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status410Gone)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

    private static async Task<IResult> HandleAsync(
        HouseholdNewAccountRequest? request, HttpContext http, AcceptNewHandler handler, AuthCookieWriter cookies,
        IOptions<IdentityModuleOptions> options, CancellationToken ct)
    {
        if (!IdentityProblems.HasClientHeader(http.Request))
        {
            return IdentityProblems.MissingClientHeader();
        }

        var account = new AcceptGuestInviteRequest(request?.Token, request?.Email, request?.Password);
        var errors = AcceptGuestInviteEndpoint.Validate(account, options.Value.MinPasswordLength);
        if (DisplayNameRules.Normalize(request?.Name).Value is null)
        {
            errors["name"] = [$"Informe um nome de até {DisplayNameRules.MaxLength} caracteres, sem caracteres invisíveis."];
        }

        if (errors.Count > 0)
        {
            return ProblemDetailsExtensions.ValidationProblem(errors);
        }

        http.Response.Headers.CacheControl = "no-store";
        var (status, session) = await handler.HandleAsync(request!, ClientInfo.From(http), ct);
        if (session is null)
        {
            return HouseholdProblems.For(status);
        }

        cookies.AppendRefresh(http.Response, session.RefreshSecret, session.RefreshMaxAge);
        return TypedResults.Ok(new LoginResponse(session.AccessToken, session.ExpiresInSeconds));
    }
}
