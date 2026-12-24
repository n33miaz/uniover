using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Features.Totp;

/// <summary>The password of the account and exactly one proof: a code of the app or a recovery code.</summary>
internal sealed record ManageTotpRequest(string? Password, string? TotpCode = null, string? RecoveryCode = null);

internal enum TotpManagementStatus
{
    Succeeded,
    Unauthenticated,
    InvalidPassword,
    InvalidCode,
    Locked,
    StepUpRequired,
    NotActive,
    Unavailable,
}

internal sealed record TotpManagementResult(
    TotpManagementStatus Status, TimeSpan RetryAfter = default, IReadOnlyList<string>? RecoveryCodes = null);

/// <summary>
/// What the person does with an authenticator that is already on: turn it off or get a new set of recovery codes. Changing
/// phones is turning it off and activating it again.
/// </summary>
internal sealed partial class TotpEnrollmentHandler
{
    /// <summary>Why a change was refused, in the detail of <see cref="AuditEvents.TotpChangeFailed"/>.</summary>
    private const string PasswordReason = "password";
    private const string SecondFactorReason = "second-factor";

    public Task<TotpManagementResult> DisableAsync(
        Guid userId, Guid sessionId, ManageTotpRequest request, ClientInfo client, CancellationToken cancellationToken) =>
        ChangeAsync(userId, sessionId, request, client, "totp-disable", async _ =>
        {
            await db.AccountRecoveryCodes.Where(c => c.UserId == userId).ExecuteDeleteAsync(cancellationToken);
            await db.TotpFactors.Where(f => f.UserId == userId).ExecuteDeleteAsync(cancellationToken);
            audit.Add(userId, AuditEvents.TotpDisabled, client);
            return null;
        }, cancellationToken);

    public Task<TotpManagementResult> RenewRecoveryCodesAsync(
        Guid userId, Guid sessionId, ManageTotpRequest request, ClientInfo client, CancellationToken cancellationToken) =>
        ChangeAsync(userId, sessionId, request, client, "totp-recovery-codes", async now =>
        {
            await db.AccountRecoveryCodes.Where(c => c.UserId == userId).ExecuteDeleteAsync(cancellationToken);
            var codes = AddRecoveryCodes(userId, now);
            audit.Add(userId, AuditEvents.TotpRecoveryCodesRenewed, client);
            return codes;
        }, cancellationToken);

    /// <summary>
    /// Every check, then the change, in one transaction. The proof is consumed only if the change is saved with it, and a
    /// refusal before the proof (password, confirmation with the passkey) does not spend it.
    /// </summary>
    private async Task<TotpManagementResult> ChangeAsync(
        Guid userId, Guid sessionId, ManageTotpRequest request, ClientInfo client, string action,
        Func<DateTimeOffset, Task<IReadOnlyList<string>?>> change, CancellationToken cancellationToken)
    {
        var now = time.GetUtcNow();
        var before = await db.Users.AsNoTracking().SingleOrDefaultAsync(u => u.Id == userId, cancellationToken);
        if (before is null) return new(TotpManagementStatus.Unauthenticated);

        // The password hash is expensive: it is computed before the locks and used only after the other checks.
        var passwordMatches = passwords.Verify(before, request.Password!) != PasswordCheck.Failed;

        await using var tx = await db.Database.BeginTransactionAsync(cancellationToken);
        await LockFactorAsync(userId, cancellationToken);
        // A sign-in holds the account row while it checks the second factor: it sees all of this change or none of it.
        var user = await AccountSessions.LockAccountAsync(db, userId, cancellationToken);
        if (user is null || user.IsBlocked || !await db.RefreshTokens.AnyAsync(
            t => t.UserId == userId && t.FamilyId == sessionId && t.RevokedAt == null, cancellationToken))
            return new(TotpManagementStatus.Unauthenticated);
        if (user.IsLockedOut(now))
        {
            audit.Add(userId, AuditEvents.LoginLocked, client, action);
            await db.SaveChangesAsync(cancellationToken);
            await tx.CommitAsync(cancellationToken);
            return new(TotpManagementStatus.Locked, user.RemainingLockout(now));
        }

        if (!passwordMatches || user.PasswordHash != before.PasswordHash)
            return await RefuseAsync(TotpManagementStatus.InvalidPassword, PasswordReason);
        if (!await db.TotpFactors.AnyAsync(f => f.UserId == userId && f.ActivatedAt != null, cancellationToken))
            return new(TotpManagementStatus.NotActive);
        if (await NeedsStepUpAsync(user, sessionId, now, cancellationToken))
            return new(TotpManagementStatus.StepUpRequired);

        var proof = await secondFactor.VerifyAsync(
            userId, request.TotpCode, request.RecoveryCode, now, cancellationToken);
        if (proof == SecondFactorStatus.Unavailable) return new(TotpManagementStatus.Unavailable);
        if (proof != SecondFactorStatus.Accepted)
            return await RefuseAsync(TotpManagementStatus.InvalidCode, SecondFactorReason);

        var codes = await change(now);
        user.RegisterSuccess();
        await db.SaveChangesAsync(cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return new(TotpManagementStatus.Succeeded, RecoveryCodes: codes);

        async Task<TotpManagementResult> RefuseAsync(TotpManagementStatus status, string reason)
        {
            await failures.RegisterAsync(userId, now, options.Value.Lockout, cancellationToken);
            audit.Add(userId, AuditEvents.TotpChangeFailed, client, reason);
            await db.SaveChangesAsync(cancellationToken);
            await tx.CommitAsync(cancellationToken);
            return new(status);
        }
    }
}

internal static class TotpManagementEndpoint
{
    public const string InvalidSecondFactorType = "invalid-second-factor";

    public static void MapTotpManagement(this IEndpointRouteBuilder group)
    {
        Describe(group.MapPost("/me/totp/disable", DisableAsync))
            .Produces(StatusCodes.Status204NoContent);
        Describe(group.MapPost("/me/totp/recovery-codes", RenewAsync))
            .Produces<ConfirmTotpResponse>();
    }

    private static RouteHandlerBuilder Describe(RouteHandlerBuilder route) => route
        .RequireAuthorization(IdentityAuth.ActiveAccountSessionPolicy)
        .RequireRateLimiting(RateLimitPolicies.Login)
        .ProducesProblem(StatusCodes.Status400BadRequest)
        .ProducesProblem(StatusCodes.Status401Unauthorized)
        .ProducesProblem(StatusCodes.Status403Forbidden)
        .ProducesProblem(StatusCodes.Status409Conflict)
        .ProducesProblem(StatusCodes.Status429TooManyRequests)
        .ProducesProblem(StatusCodes.Status503ServiceUnavailable);

    private static Task<IResult> DisableAsync(
        HttpContext http, ICurrentUser current, ManageTotpRequest? request,
        TotpEnrollmentHandler handler, CancellationToken cancellationToken) =>
        RunAsync(http, current, request, handler.DisableAsync, _ => TypedResults.NoContent(), cancellationToken);

    private static Task<IResult> RenewAsync(
        HttpContext http, ICurrentUser current, ManageTotpRequest? request,
        TotpEnrollmentHandler handler, CancellationToken cancellationToken) =>
        RunAsync(http, current, request, handler.RenewRecoveryCodesAsync,
            codes => TypedResults.Ok(new ConfirmTotpResponse(codes!)), cancellationToken);

    private static async Task<IResult> RunAsync(
        HttpContext http, ICurrentUser current, ManageTotpRequest? request,
        Func<Guid, Guid, ManageTotpRequest, ClientInfo, CancellationToken, Task<TotpManagementResult>> run,
        Func<IReadOnlyList<string>?, IResult> succeeded, CancellationToken cancellationToken)
    {
        http.Response.Headers.CacheControl = "no-store";
        if (current.UserId is not { } userId || current.SessionId is not { } sessionId)
            return IdentityProblems.Unauthenticated();
        var errors = Validate(request);
        if (errors.Count > 0) return ProblemDetailsExtensions.ValidationProblem(errors);

        var result = await run(userId, sessionId, request!, ClientInfo.From(http), cancellationToken);
        return result.Status switch
        {
            TotpManagementStatus.Succeeded => succeeded(result.RecoveryCodes),
            TotpManagementStatus.Unauthenticated => IdentityProblems.Unauthenticated(),
            TotpManagementStatus.InvalidPassword => IdentityProblems.InvalidPassword(),
            // Not a 401: the session is fine, only the code was refused.
            TotpManagementStatus.InvalidCode => Results.Problem(
                statusCode: StatusCodes.Status403Forbidden,
                title: "Código inválido ou já usado.",
                type: ProblemDetailsExtensions.TypeBase + InvalidSecondFactorType),
            TotpManagementStatus.Locked => IdentityProblems.Locked(http.Response, result.RetryAfter),
            TotpManagementStatus.StepUpRequired => IdentityProblems.StepUpRequired(StepUpActions.FactorManage),
            TotpManagementStatus.NotActive => Results.Problem(
                statusCode: StatusCodes.Status409Conflict, title: "Não há autenticador ativo."),
            _ => Results.Problem(
                statusCode: StatusCodes.Status503ServiceUnavailable, title: "Autenticador indisponível."),
        };
    }

    private static Dictionary<string, string[]> Validate(ManageTotpRequest? request)
    {
        var errors = new Dictionary<string, string[]>();
        if (string.IsNullOrEmpty(request?.Password) || request.Password.Length > PasswordPolicy.MaximumLength)
            errors["password"] = ["Informe a senha atual."];
        var appCode = request?.TotpCode is { Length: 6 } code && code.All(char.IsAsciiDigit);
        var recoveryCode = RecoveryCodes.Hash(request?.RecoveryCode) is not null;
        var onlyOne = string.IsNullOrEmpty(request?.TotpCode) || string.IsNullOrEmpty(request.RecoveryCode);
        if (!onlyOne || (!appCode && !recoveryCode))
            errors["code"] = ["Informe um código do aplicativo ou um código de recuperação."];
        return errors;
    }
}
