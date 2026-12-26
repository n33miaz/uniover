using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;
using UniOver.SharedKernel;

namespace UniOver.Modules.Identity.Features.QrLogin;

internal static class PollQrLoginEndpoint
{
    /// <summary>
    /// Anônimas: a credencial é o segredo de consulta (32 bytes aleatórios, só o hash no banco), no corpo e nunca na URL. Um
    /// segredo que não existe, que venceu ou que já recebeu a sessão respondem igual (<c>expired</c>). A consulta só informa
    /// o estado (e, aprovado, a conta que aprovou); a sessão sai apenas da confirmação feita no próprio computador, que
    /// nunca troca o cookie de uma sessão que este navegador já tem.
    /// </summary>
    public static void MapPollQrLogin(this IEndpointRouteBuilder group)
    {
        group.MapPost("/auth/qr/poll", PollAsync)
            .AllowAnonymous()
            .RequireRateLimiting(RateLimitPolicies.QrPoll)
            .Produces<PollQrLoginResponse>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);
        group.MapPost("/auth/qr/confirm", ConfirmAsync)
            .AllowAnonymous()
            .RequireRateLimiting(RateLimitPolicies.QrPoll)
            .Produces<PollQrLoginResponse>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);
    }

    private static Task<IResult> PollAsync(
        HttpContext http,
        PollQrLoginRequest? request,
        PollQrLoginHandler handler,
        AuthCookieWriter cookies,
        CancellationToken cancellationToken) =>
        HandleAsync(http, request, handler, cookies, confirm: false, cancellationToken);

    private static Task<IResult> ConfirmAsync(
        HttpContext http,
        PollQrLoginRequest? request,
        PollQrLoginHandler handler,
        AuthCookieWriter cookies,
        CancellationToken cancellationToken) =>
        HandleAsync(http, request, handler, cookies, confirm: true, cancellationToken);

    private static async Task<IResult> HandleAsync(
        HttpContext http,
        PollQrLoginRequest? request,
        PollQrLoginHandler handler,
        AuthCookieWriter cookies,
        bool confirm,
        CancellationToken cancellationToken)
    {
        if (!IdentityProblems.HasClientHeader(http.Request))
        {
            return IdentityProblems.MissingClientHeader();
        }

        if (SecretTokens.Hash(request?.Secret) is null)
        {
            return ProblemDetailsExtensions.ValidationProblem(new Dictionary<string, string[]>
            {
                ["secret"] = ["Informe o segredo da consulta."],
            });
        }

        // Sem rastro em cache: a resposta pode trazer um token de acesso.
        http.Response.Headers.CacheControl = "no-store";
        http.Request.Cookies.TryGetValue(AuthCookieWriter.RefreshCookieName, out var current);
        var command = new PollQrLoginCommand(request!.Secret!, ClientInfo.From(http), confirm ? current ?? string.Empty : null);
        var result = await handler.HandleAsync(command, cancellationToken);
        if (result.Status == QrLoginStatuses.SessionOpen)
        {
            return IdentityProblems.QrSessionAlreadyOpen();
        }

        if (result.RefreshSecret is null)
        {
            return TypedResults.Ok(new PollQrLoginResponse(
                result.Status,
                ExpiresIn: result.Account is null ? null : result.ExpiresInSeconds,
                Account: result.Account));
        }

        cookies.AppendRefresh(http.Response, result.RefreshSecret, result.RefreshMaxAge);
        return TypedResults.Ok(new PollQrLoginResponse(result.Status, result.AccessToken, result.ExpiresInSeconds));
    }
}

/// <summary><c>CurrentRefresh</c> nulo: só consulta. Preenchido (vazio se não há cookie): a confirmação do computador.</summary>
internal sealed record PollQrLoginCommand(string Secret, ClientInfo Client, string? CurrentRefresh = null)
{
    public bool Confirm => CurrentRefresh is not null;
}

internal sealed record PollQrLoginResult(
    string Status,
    string? AccessToken = null,
    int ExpiresInSeconds = 0,
    string? RefreshSecret = null,
    TimeSpan RefreshMaxAge = default,
    QrLoginAccountResponse? Account = null);

/// <summary>
/// A consulta e a confirmação do computador. Com o celular já de acordo, a consulta mostra QUAL conta aprovou, sem abrir
/// nada: quem está no computador confere e confirma. Só então a sessão sai, UMA vez, do mesmo jeito que no login (uma
/// família de refresh nova, com o IP e o aparelho do COMPUTADOR), e o pedido deixa de valer.
/// </summary>
internal sealed class PollQrLoginHandler(
    IdentityDbContext db,
    AccessTokenIssuer tokens,
    LoginAuditWriter audit,
    TimeProvider time,
    IOptions<IdentityModuleOptions> options)
{
    private static PollQrLoginResult Of(string status) => new(status);

    public async Task<PollQrLoginResult> HandleAsync(PollQrLoginCommand command, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(command);

        var hash = SecretTokens.Hash(command.Secret);
        if (hash is null)
        {
            return Of(QrLoginStatuses.Expired);
        }

        var request = await db.QrLoginRequests.AsNoTracking()
            .SingleOrDefaultAsync(r => r.PollSecretHash == hash, cancellationToken);
        if (request is null)
        {
            return Of(QrLoginStatuses.Expired);
        }

        var now = time.GetUtcNow();
        switch (request.Evaluate(now))
        {
            case QrLoginState.Pending:
                return Of(QrLoginStatuses.Pending);
            case QrLoginState.Denied:
                return Of(QrLoginStatuses.Denied);
            case QrLoginState.Expired:
                return Of(QrLoginStatuses.Expired);
        }

        // Confirmado e ainda sem sessão entregue. A conta pode ter sido revogada entre a confirmação e agora.
        var settings = options.Value;
        var userId = request.ApprovedBy!.Value;
        var account = await db.Users
            .Where(u => u.Id == userId)
            .Select(u => new { u.Role, u.DisabledAt, u.PausedAt, u.DisplayName, u.Email })
            .SingleOrDefaultAsync(cancellationToken);
        if (account is null || account.DisabledAt is not null || account.PausedAt is not null)
        {
            return Of(QrLoginStatuses.Denied);
        }

        if (!command.Confirm)
        {
            // Arredonda para cima: o último segundo ainda é um prazo, e nunca zero.
            return new PollQrLoginResult(
                QrLoginStatuses.Approved,
                ExpiresInSeconds: (int)Math.Ceiling((request.ExpiresAt - now).TotalSeconds),
                Account: new QrLoginAccountResponse(account.DisplayName, account.Email));
        }

        // Este navegador já tem uma sessão viva (outra entrada terminou antes): o cookie dela não é trocado pelo do QR.
        if (await HasLiveSessionAsync(command.CurrentRefresh, now, cancellationToken))
        {
            return Of(QrLoginStatuses.SessionOpen);
        }

        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);

        // A linha da conta, travada: uma pausa ou revogação em voo termina antes e esta leitura já a vê, ou só começa
        // depois e a revogação dela alcança a sessão que nasce aqui. Sem a trava, a sessão escaparia da pausa.
        var locked = await db.Users
            .FromSqlInterpolated($"SELECT * FROM identity.users WHERE id = {userId} FOR UPDATE")
            .AsNoTracking()
            .SingleOrDefaultAsync(cancellationToken);
        if (locked is null || locked.IsBlocked)
        {
            return Of(QrLoginStatuses.Denied);
        }

        // Quem consome é quem consegue marcar a linha: dois pedidos ao mesmo tempo (duas abas com o mesmo segredo, ou o
        // reenvio de uma resposta perdida) nunca recebem duas sessões. O perdedor vê "expirou".
        var requestId = request.Id;
        var claimed = await db.QrLoginRequests
            .Where(r => r.Id == requestId && r.ConsumedAt == null && r.ApprovedAt != null && r.DeniedAt == null && r.ExpiresAt > now)
            .ExecuteUpdateAsync(s => s.SetProperty(r => r.ConsumedAt, now), cancellationToken);
        if (claimed != 1)
        {
            return Of(QrLoginStatuses.Expired);
        }

        var familyId = IdGenerator.NewId();
        var (secret, secretHash) = SecretTokens.Generate();
        var expiresAt = settings.Refresh.ExpiryFor(now, now);
        db.RefreshTokens.Add(RefreshToken.Create(
            userId, familyId, secretHash, now, expiresAt, command.Client.Ip, command.Client.UserAgent,
            command.Client.Platform, command.Client.Installed));
        await DeviceKeyRegistration.AddAsync(db, familyId, userId, command.Client, now, cancellationToken);
        audit.Add(userId, AuditEvents.QrLoginSucceeded, command.Client, request.Id.ToString("N"));
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        var access = tokens.Issue(userId, familyId, locked.Role, UniOverAuth.ApiAudience, settings.AccessLifetime, now);
        return new PollQrLoginResult(
            QrLoginStatuses.Approved,
            access.Value,
            (int)settings.AccessLifetime.TotalSeconds,
            secret,
            expiresAt - now);
    }

    private async Task<bool> HasLiveSessionAsync(string? secret, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var hash = SecretTokens.Hash(secret);
        return hash is not null && await db.RefreshTokens.AnyAsync(
            t => t.TokenHash == hash && t.RevokedAt == null && t.ExpiresAt > now, cancellationToken);
    }
}
