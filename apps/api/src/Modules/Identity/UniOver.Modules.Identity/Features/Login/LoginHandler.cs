using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;
using UniOver.SharedKernel;

namespace UniOver.Modules.Identity.Features.Login;

internal enum LoginStatus
{
    Succeeded,
    InvalidCredentials,

    /// <summary>Conta em bloqueio por falhas seguidas: a rota responde igual a <see cref="InvalidCredentials"/>.</summary>
    Locked,

    /// <summary>Senha certa, mas o dono pausou a conta: o app mostra só "Acesso pausado".</summary>
    Paused,
    SecondFactorRequired,
    SecondFactorInvalid,
    SecondFactorUnavailable,
}

internal sealed record LoginResult(
    LoginStatus Status,
    string? AccessToken = null,
    int ExpiresInSeconds = 0,
    string? RefreshSecret = null,
    TimeSpan RefreshMaxAge = default);

internal sealed class LoginHandler(
    IdentityDbContext db,
    PasswordService passwords,
    AccessTokenIssuer tokens,
    LoginAuditWriter audit,
    FailedLoginCounter failures,
    SecondFactorVerifier secondFactor,
    TimeProvider time,
    IOptions<IdentityModuleOptions> options)
{
    public async Task<LoginResult> HandleAsync(LoginCommand command, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(command);

        var settings = options.Value;
        var now = time.GetUtcNow();
        var email = EmailRules.Normalize(command.Email);

        var user = await db.Users.AsNoTracking().SingleOrDefaultAsync(u => u.Email == email, cancellationToken);

        // Nas tentativas que falham (abaixo) o ator da trilha é NULO: quem chuta a senha não está autenticado e não se sabe
        // quem é; gravar a conta como autora faria o ataque aparecer como "a conta tentou entrar e errou". A conta vai
        // como ALVO (no detalhe) e o IP e o aparelho seguem gravados.

        // A senha é sempre conferida, com ou sem conta (hash fictício) e em bloqueio ou não: o tempo de resposta é um só.
        var check = passwords.Verify(user, command.Password);

        // Em bloqueio o resultado da conferência não é usado, certo ou errado: a tentativa não entra no contador, então não
        // prolonga o bloqueio, e a resposta é a da senha errada. O bloqueio em si aparece no histórico de acessos.
        if (user is not null && user.IsLockedOut(now))
        {
            audit.Add(null, AuditEvents.LoginLocked, command.Client, AuditAboutAccount.Detail(user.Id));
            await db.SaveChangesAsync(cancellationToken);
            return new LoginResult(LoginStatus.Locked);
        }

        if (user is null || check == PasswordCheck.Failed)
        {
            if (user is not null)
            {
                await failures.RegisterAsync(user.Id, now, settings.Lockout, cancellationToken);
            }

            audit.Add(null, AuditEvents.LoginFailed, command.Client, user is null ? null : AuditAboutAccount.Detail(user.Id));
            await db.SaveChangesAsync(cancellationToken);
            return new LoginResult(LoginStatus.InvalidCredentials);
        }

        // Convidado revogado falha igual a senha errada (a senha já foi conferida, então o tempo não revela nada).
        if (user.IsDisabled)
        {
            audit.Add(null, AuditEvents.LoginFailed, command.Client, AuditAboutAccount.Detail(user.Id, "account-disabled"));
            await db.SaveChangesAsync(cancellationToken);
            return new LoginResult(LoginStatus.InvalidCredentials);
        }

        // Pausado: a senha também já foi conferida, então dizer que a conta está pausada só chega a quem a conhece.
        if (user.IsPaused)
        {
            audit.Add(null, AuditEvents.LoginFailed, command.Client, AuditAboutAccount.Detail(user.Id, "account-paused"));
            await db.SaveChangesAsync(cancellationToken);
            return new LoginResult(LoginStatus.Paused);
        }

        // A conta do hash é cara: fica pronta antes da trava.
        var rehash = check == PasswordCheck.SuccessRehashNeeded ? passwords.Hash(command.Password) : null;

        // O código de recuperação ou o passo TOTP e a nova sessão entram na mesma transação.
        // Se salvar a sessão falhar, o código não é consumido.
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);

        // A sessão só nasce para a conta como ela está agora: a linha fica travada até o fim e é conferida de novo.
        var account = await AccountSessions.LockAccountAsync(db, user.Id, cancellationToken);
        if (account is null || account.IsBlocked || account.PasswordHash != user.PasswordHash)
        {
            audit.Add(null, AuditEvents.LoginFailed, command.Client, AuditAboutAccount.Detail(user.Id, "account-changed"));
            await db.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
            return new LoginResult(LoginStatus.InvalidCredentials);
        }

        var factor = await secondFactor.VerifyAsync(
            user.Id, command.TotpCode, command.RecoveryCode, now, cancellationToken);
        if (factor == SecondFactorStatus.Required) return new LoginResult(LoginStatus.SecondFactorRequired);
        if (factor == SecondFactorStatus.Unavailable) return new LoginResult(LoginStatus.SecondFactorUnavailable);
        if (factor == SecondFactorStatus.Invalid)
        {
            await failures.RegisterAsync(user.Id, now, settings.Lockout, cancellationToken);
            audit.Add(null, AuditEvents.LoginFailed, command.Client, AuditAboutAccount.Detail(user.Id, "second-factor"));
            await db.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
            return new LoginResult(LoginStatus.SecondFactorInvalid);
        }

        account.RegisterSuccess();
        if (rehash is not null)
        {
            account.ReplacePasswordHash(rehash);
        }

        var familyId = IdGenerator.NewId();
        var (secret, hash) = SecretTokens.Generate();
        var expiresAt = settings.Refresh.ExpiryFor(now, now);
        db.RefreshTokens.Add(RefreshToken.Create(
            user.Id, familyId, hash, now, expiresAt, command.Client.Ip, command.Client.UserAgent,
            command.Client.Platform, command.Client.Installed));
        await DeviceKeyRegistration.AddAsync(db, familyId, user.Id, command.Client, now, cancellationToken);

        var access = tokens.Issue(account.Id, familyId, account.Role, UniOverAuth.ApiAudience, settings.AccessLifetime, now);
        audit.Add(user.Id, AuditEvents.LoginSucceeded, command.Client);
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        return new LoginResult(
            LoginStatus.Succeeded,
            access.Value,
            (int)settings.AccessLifetime.TotalSeconds,
            secret,
            expiresAt - now);
    }
}
