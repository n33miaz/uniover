using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Features.ChangePassword;

internal sealed record ChangePasswordRequest(
    string? CurrentPassword, string? NewPassword, string? TotpCode = null, string? RecoveryCode = null);

internal enum ChangePasswordStatus
{
    Changed,
    Unauthenticated,
    InvalidCurrentPassword,
    SamePassword,
    Locked,
    SecondFactorRequired,
    SecondFactorInvalid,
    SecondFactorUnavailable,
}

internal sealed record ChangePasswordResult(ChangePasswordStatus Status, TimeSpan RetryAfter = default);

/// <summary>
/// A própria pessoa confirma a senha atual antes de escolher outra. A sessão em uso continua aberta; todas as outras
/// famílias de refresh são revogadas na mesma transação. Com o autenticador ativo, a troca pede também um código do
/// aplicativo ou de recuperação, com as mesmas respostas da entrada; o código só é consumido junto com a troca.
/// </summary>
internal sealed class ChangePasswordHandler(
    IdentityDbContext db,
    PasswordService passwords,
    LoginAuditWriter audit,
    FailedLoginCounter failures,
    SecondFactorVerifier secondFactor,
    TimeProvider time,
    IOptions<IdentityModuleOptions> options,
    UserAccessNotifier? access = null)
{
    public async Task<ChangePasswordResult> HandleAsync(
        Guid userId, Guid sessionId, string currentPassword, string newPassword,
        string? totpCode, string? recoveryCode, ClientInfo client, CancellationToken cancellationToken = default)
    {
        var now = time.GetUtcNow();
        var before = await db.Users.AsNoTracking().SingleOrDefaultAsync(u => u.Id == userId, cancellationToken);
        if (before is null)
        {
            return new ChangePasswordResult(ChangePasswordStatus.Unauthenticated);
        }

        // As contas de hash são caras: ficam prontas antes da trava, e o resultado só é usado depois das conferências.
        var currentMatches = passwords.Verify(before, currentPassword) != PasswordCheck.Failed;
        var samePassword = string.Equals(currentPassword, newPassword, StringComparison.Ordinal);
        var newHash = currentMatches && !samePassword ? passwords.Hash(newPassword) : null;

        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);

        // Duas trocas simultâneas da mesma conta não podem validar a mesma senha antiga.
        var user = await AccountSessions.LockAccountAsync(db, userId, cancellationToken);
        if (user is null || user.IsBlocked || !await db.RefreshTokens.AnyAsync(
                t => t.UserId == userId && t.FamilyId == sessionId && t.RevokedAt == null, cancellationToken))
        {
            return new ChangePasswordResult(ChangePasswordStatus.Unauthenticated);
        }

        if (user.IsLockedOut(now))
        {
            audit.Add(userId, AuditEvents.LoginLocked, client, "password-change");
            await db.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
            return new ChangePasswordResult(ChangePasswordStatus.Locked, user.RemainingLockout(now));
        }

        if (!currentMatches || user.PasswordHash != before.PasswordHash)
        {
            await failures.RegisterAsync(userId, now, options.Value.Lockout, cancellationToken);
            audit.Add(userId, AuditEvents.PasswordChangeFailed, client);
            await db.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
            return new ChangePasswordResult(ChangePasswordStatus.InvalidCurrentPassword);
        }

        if (newHash is null)
        {
            return new ChangePasswordResult(ChangePasswordStatus.SamePassword);
        }

        // Última conferência: tudo o que recusa a troca vem antes, para a recusa não gastar o código.
        var factor = await secondFactor.VerifyAsync(userId, totpCode, recoveryCode, now, cancellationToken);
        if (factor == SecondFactorStatus.Required) return new ChangePasswordResult(ChangePasswordStatus.SecondFactorRequired);
        if (factor == SecondFactorStatus.Unavailable) return new ChangePasswordResult(ChangePasswordStatus.SecondFactorUnavailable);
        if (factor == SecondFactorStatus.Invalid)
        {
            await failures.RegisterAsync(userId, now, options.Value.Lockout, cancellationToken);
            audit.Add(userId, AuditEvents.PasswordChangeFailed, client, "second-factor");
            await db.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
            return new ChangePasswordResult(ChangePasswordStatus.SecondFactorInvalid);
        }

        user.RegisterSuccess();
        user.ReplacePasswordHash(newHash);

        await AccountSessions.EndAllAsync(db, userId, RevokeReasons.PasswordChanged, now, cancellationToken, keep: sessionId);

        audit.Add(userId, AuditEvents.PasswordChanged, client);
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        // As outras sessões acabaram (a que trocou a senha segue): o canal direto delas fecha na hora.
        if (access is not null)
        {
            await access.NotifyAsync(new UserAccessChange(userId, UserAccessChangeKind.SessionsEnded, sessionId));
        }

        return new ChangePasswordResult(ChangePasswordStatus.Changed);
    }
}

internal static class ChangePasswordEndpoint
{
    public static void MapChangePassword(this IEndpointRouteBuilder group) =>
        group.MapPost("/me/password", HandleAsync)
            .RequireAuthorization(IdentityAuth.ActiveAccountSessionPolicy)
            .RequireRateLimiting(RateLimitPolicies.Login)
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status428PreconditionRequired)
            .ProducesProblem(StatusCodes.Status429TooManyRequests)
            .ProducesProblem(StatusCodes.Status503ServiceUnavailable);

    private static async Task<IResult> HandleAsync(
        HttpContext http, ICurrentUser current, ChangePasswordRequest? request,
        ChangePasswordHandler handler, IOptions<IdentityModuleOptions> options,
        CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId || current.SessionId is not { } sessionId)
        {
            return IdentityProblems.Unauthenticated();
        }

        var errors = new Dictionary<string, string[]>();
        if (string.IsNullOrEmpty(request?.CurrentPassword) || request.CurrentPassword.Length > PasswordPolicy.MaximumLength)
        {
            errors["currentPassword"] = ["Informe a senha atual."];
        }

        var newPasswordProblems = PasswordPolicy.Validate(request?.NewPassword, options.Value.MinPasswordLength);
        if (newPasswordProblems.Count > 0)
        {
            errors["newPassword"] =
            [
                newPasswordProblems.Contains("password-too-short")
                    ? $"A senha precisa ter ao menos {options.Value.MinPasswordLength} caracteres."
                    : "Informe uma senha nova válida.",
            ];
        }

        if (errors.Count > 0) return ProblemDetailsExtensions.ValidationProblem(errors);

        var result = await handler.HandleAsync(userId, sessionId, request!.CurrentPassword!, request.NewPassword!,
            request.TotpCode, request.RecoveryCode, ClientInfo.From(http), cancellationToken);
        return result.Status switch
        {
            ChangePasswordStatus.Changed => TypedResults.NoContent(),
            ChangePasswordStatus.Unauthenticated => IdentityProblems.Unauthenticated(),
            ChangePasswordStatus.InvalidCurrentPassword => IdentityProblems.InvalidPassword(),
            ChangePasswordStatus.Locked => IdentityProblems.Locked(http.Response, result.RetryAfter),
            ChangePasswordStatus.SamePassword => ProblemDetailsExtensions.ValidationProblem(
                new Dictionary<string, string[]> { ["newPassword"] = ["Escolha uma senha diferente da atual."] }),
            ChangePasswordStatus.SecondFactorRequired => Results.Problem(
                statusCode: StatusCodes.Status428PreconditionRequired,
                title: "Informe o código do autenticador ou um código de recuperação.",
                type: ProblemDetailsExtensions.TypeBase + "second-factor-required"),
            ChangePasswordStatus.SecondFactorInvalid => Results.Problem(
                statusCode: StatusCodes.Status401Unauthorized,
                title: "Código de confirmação inválido.",
                type: ProblemDetailsExtensions.TypeBase + "second-factor-invalid"),
            ChangePasswordStatus.SecondFactorUnavailable => Results.Problem(
                statusCode: StatusCodes.Status503ServiceUnavailable,
                title: "Não foi possível conferir o segundo fator agora."),
            _ => throw new InvalidOperationException("Resultado de troca de senha desconhecido."),
        };
    }
}
