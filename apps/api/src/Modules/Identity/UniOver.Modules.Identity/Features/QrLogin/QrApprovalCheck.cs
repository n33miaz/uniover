using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Features.Preferences;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Features.QrLogin;

/// <param name="AlwaysConfirmQrLogin">Every approval asks for the passkey or the password; off by default.</param>
/// <param name="Password">The password of the account, needed only to turn the option off.</param>
internal sealed record ChangePreferencesRequest(bool? AlwaysConfirmQrLogin, string? Password = null);

internal enum QrApprovalCheckStatus
{
    Saved,
    Unauthenticated,
    PasswordRequired,
    InvalidPassword,
    Locked,
    StepUpRequired,
}

internal sealed record QrApprovalCheckResult(QrApprovalCheckStatus Status, TimeSpan RetryAfter = default);

/// <summary>
/// The option of the account to confirm every approval of a QR sign-in (<see cref="AccountPreferences.AlwaysConfirmQrLogin"/>).
/// Turning it on only adds a question, so it asks for nothing. Turning it off asks for what the other security changes ask
/// for: the password (a wrong one counts for the lockout of the sign-in) and, from the owner, the passkey too.
/// </summary>
internal sealed class QrApprovalCheckHandler(
    IdentityDbContext db,
    PasswordService passwords,
    LoginAuditWriter audit,
    FailedLoginCounter failures,
    TimeProvider time,
    IOptions<IdentityModuleOptions> options)
{
    public async Task<QrApprovalCheckResult> SetAsync(
        Guid userId, Guid sessionId, bool alwaysConfirm, string? password, ClientInfo client, CancellationToken cancellationToken)
    {
        var now = time.GetUtcNow();
        var before = await db.Users.AsNoTracking().SingleOrDefaultAsync(u => u.Id == userId, cancellationToken);
        if (before is null)
        {
            return new(QrApprovalCheckStatus.Unauthenticated);
        }

        // The password hash is expensive: it is computed before the lock and used only after the other checks.
        var passwordMatches = !alwaysConfirm && !string.IsNullOrEmpty(password)
            && passwords.Verify(before, password) != PasswordCheck.Failed;

        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        var user = await AccountSessions.LockAccountAsync(db, userId, cancellationToken);
        if (user is null || user.IsBlocked || !await db.RefreshTokens.AnyAsync(
            t => t.UserId == userId && t.FamilyId == sessionId && t.RevokedAt == null, cancellationToken))
        {
            return new(QrApprovalCheckStatus.Unauthenticated);
        }

        if (await db.AccountPreferences.AnyAsync(p => p.UserId == userId && p.AlwaysConfirmQrLogin, cancellationToken) == alwaysConfirm)
        {
            return new(QrApprovalCheckStatus.Saved);
        }

        if (!alwaysConfirm)
        {
            if (string.IsNullOrEmpty(password))
            {
                return new(QrApprovalCheckStatus.PasswordRequired);
            }

            if (user.IsLockedOut(now))
            {
                audit.Add(userId, AuditEvents.LoginLocked, client, "qr-approval-check");
                await db.SaveChangesAsync(cancellationToken);
                await transaction.CommitAsync(cancellationToken);
                return new(QrApprovalCheckStatus.Locked, user.RemainingLockout(now));
            }

            if (!passwordMatches || user.PasswordHash != before.PasswordHash)
            {
                await failures.RegisterAsync(userId, now, options.Value.Lockout, cancellationToken);
                audit.Add(userId, AuditEvents.QrApprovalCheckChangeFailed, client);
                await db.SaveChangesAsync(cancellationToken);
                await transaction.CommitAsync(cancellationToken);
                return new(QrApprovalCheckStatus.InvalidPassword);
            }

            if (user.Role == AccountRoles.Owner && !await db.StepUpConfirmations.AnyAsync(
                c => c.UserId == userId && c.SessionFamilyId == sessionId &&
                    c.Action == StepUpActions.FactorManage && c.ExpiresAt > now, cancellationToken))
            {
                return new(QrApprovalCheckStatus.StepUpRequired);
            }

            user.RegisterSuccess();
        }

        // The Home may be saved at the same time, without the lock of the account: one statement creates the row or changes only
        // this column. Version zero says that the Home was never saved.
        await db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO identity.account_preferences (user_id, version, always_confirm_qr_login, created_at, updated_at)
            VALUES ({userId}, 0, {alwaysConfirm}, {now}, {now})
            ON CONFLICT (user_id) DO UPDATE SET always_confirm_qr_login = EXCLUDED.always_confirm_qr_login
            """,
            cancellationToken);
        audit.Add(userId, alwaysConfirm ? AuditEvents.QrApprovalCheckEnabled : AuditEvents.QrApprovalCheckDisabled, client);
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return new(QrApprovalCheckStatus.Saved);
    }
}

internal static class QrApprovalCheckEndpoint
{
    public static void MapQrApprovalCheck(this IEndpointRouteBuilder group) =>
        group.MapPatch("/me/preferences", PatchAsync)
            .RequireAuthorization(IdentityAuth.ActiveAccountSessionPolicy)
            .RequireRateLimiting(RateLimitPolicies.Login)
            .Produces<AccountPreferencesResponse>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

    private static async Task<IResult> PatchAsync(
        HttpContext http,
        ICurrentUser current,
        ChangePreferencesRequest? request,
        QrApprovalCheckHandler handler,
        PreferencesHandler preferences,
        CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId || current.SessionId is not { } sessionId)
        {
            return IdentityProblems.Unauthenticated();
        }

        if (request?.AlwaysConfirmQrLogin is not { } alwaysConfirm)
        {
            return ProblemDetailsExtensions.ValidationProblem(new Dictionary<string, string[]>
            {
                ["alwaysConfirmQrLogin"] = ["Informe se toda entrada pelo QR deve ser confirmada."],
            });
        }

        if (request.Password?.Length > PasswordPolicy.MaximumLength)
        {
            return PasswordRequired();
        }

        var result = await handler.SetAsync(
            userId, sessionId, alwaysConfirm, request.Password, ClientInfo.From(http), cancellationToken);
        return result.Status switch
        {
            QrApprovalCheckStatus.Saved => TypedResults.Ok(await preferences.GetAsync(userId, cancellationToken)),
            QrApprovalCheckStatus.PasswordRequired => PasswordRequired(),
            QrApprovalCheckStatus.InvalidPassword => IdentityProblems.InvalidPassword(),
            QrApprovalCheckStatus.Locked => IdentityProblems.Locked(http.Response, result.RetryAfter),
            QrApprovalCheckStatus.StepUpRequired => IdentityProblems.StepUpRequired(StepUpActions.FactorManage),
            _ => IdentityProblems.Unauthenticated(),
        };
    }

    private static Microsoft.AspNetCore.Http.HttpResults.ProblemHttpResult PasswordRequired() =>
        ProblemDetailsExtensions.ValidationProblem(new Dictionary<string, string[]> { ["password"] = ["Informe a senha atual."] });
}
