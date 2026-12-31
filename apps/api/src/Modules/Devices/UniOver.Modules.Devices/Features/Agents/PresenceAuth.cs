using System.Globalization;
using System.Net.Http.Headers;
using System.Security.Claims;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PrelogonAccess;
using UniOver.Modules.Devices.Features.PresenceService;
using UniOver.Modules.Devices.Features.Tokens;
using UniOver.Modules.Devices.Ports;

namespace UniOver.Modules.Devices.Features.Agents;

/// <summary>
/// Esquema do serviço de presença: <c>Authorization: Bearer uo_prs_...</c> no cabeçalho da abertura da rota de presença,
/// validado pelo <see cref="IPresenceTokenValidator"/>.
/// </summary>
internal sealed class PresenceTokenAuthentication(
    IOptionsMonitor<AuthenticationSchemeOptions> options,
    ILoggerFactory loggerFactory,
    UrlEncoder encoder,
    IPresenceTokenValidator validator,
    PresenceServiceStates states) : ServiceTokenAuthentication(options, loggerFactory, encoder)
{
    protected override string Prefix => DeviceSecrets.PresenceTokenPrefix;

    protected override PresenceAdmission BeginAdmission() => states.BeginAdmission();

    protected override Task<DeviceTokenValidation> ValidateAsync(string token, string client, CancellationToken cancellationToken) =>
        validator.ValidateAsync(token, client, cancellationToken);
}

/// <summary>The scheme of the network component of the sign-in screen (ADR 0046): <c>Bearer uo_pre_...</c>, only on its channel.</summary>
internal sealed class PrelogonCredentialAuthentication(
    IOptionsMonitor<AuthenticationSchemeOptions> options,
    ILoggerFactory loggerFactory,
    UrlEncoder encoder,
    PrelogonCredentialValidator validator,
    PrelogonConnections connections) : ServiceTokenAuthentication(options, loggerFactory, encoder)
{
    protected override string Prefix => DeviceSecrets.PrelogonCredentialPrefix;

    protected override PresenceAdmission BeginAdmission() => connections.BeginAdmission();

    protected override Task<DeviceTokenValidation> ValidateAsync(string token, string client, CancellationToken cancellationToken)
    {
        // The channel checks it once more, in the same step that takes the place of the PC.
        if (Context.Items[DeviceAuth.PresenceAdmissionItem] is PresenceAdmission admission)
        {
            admission.CredentialHash = DeviceSecrets.HashPresentedPrelogonCredential(token);
        }

        return validator.ValidateAsync(token, client, cancellationToken);
    }
}

/// <summary>
/// O que os serviços do PC com canal próprio têm em comum. Fora do prefixo do token de cada um nada é decidido aqui. Token
/// inexistente dá 401, de agente revogado dá 403, e a origem que errou demais recebe 429. O token nunca vai para log.
/// </summary>
internal abstract class ServiceTokenAuthentication(
    IOptionsMonitor<AuthenticationSchemeOptions> options, ILoggerFactory loggerFactory, UrlEncoder encoder)
    : AuthenticationHandler<AuthenticationSchemeOptions>(options, loggerFactory, encoder)
{
    protected abstract string Prefix { get; }

    protected abstract PresenceAdmission BeginAdmission();

    protected abstract Task<DeviceTokenValidation> ValidateAsync(string token, string client, CancellationToken cancellationToken);

    protected override async Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        if (!AuthenticationHeaderValue.TryParse(Request.Headers.Authorization, out var header)
            || !string.Equals(header.Scheme, "Bearer", StringComparison.OrdinalIgnoreCase)
            || header.Parameter is not { } token
            || !token.StartsWith(Prefix, StringComparison.Ordinal))
        {
            return AuthenticateResult.NoResult();
        }

        // Antes da leitura no banco: uma revogação que termine depois dela já conta como posterior a esta abertura.
        // O fim do pedido solta a abertura em qualquer caminho que não chegue ao registro da conexão.
        var admission = BeginAdmission();
        Context.Response.RegisterForDispose(admission);
        Context.Items[DeviceAuth.PresenceAdmissionItem] = admission;
        var client = Context.Connection.RemoteIpAddress?.ToString() ?? "unknown";
        var result = await ValidateAsync(token, client, Context.RequestAborted);
        switch (result.Check)
        {
            case TokenCheck.Valid:
                var identity = new ClaimsIdentity(
                    [
                        new Claim(DeviceAuth.SlugClaim, result.AgentId),
                        new Claim(DeviceAuth.KeyClaim, result.Id.ToString()),
                    ],
                    Scheme.Name);
                return AuthenticateResult.Success(
                    new AuthenticationTicket(new ClaimsPrincipal(identity), Scheme.Name));

            case TokenCheck.Revoked:
                Context.Items[DeviceAuth.FailureItem] = DeviceAuth.RevokedFailure;
                return AuthenticateResult.Fail("revoked");

            case TokenCheck.Throttled:
                Context.Items[DeviceAuth.FailureItem] = DeviceAuth.ThrottledFailure;
                Context.Items[DeviceAuth.RetryAfterItem] = result.RetryAfter;
                return AuthenticateResult.Fail("throttled");

            default:
                Context.Items[DeviceAuth.FailureItem] = DeviceAuth.UnknownFailure;
                return AuthenticateResult.Fail("unknown");
        }
    }

    protected override Task HandleChallengeAsync(AuthenticationProperties properties)
    {
        Context.Items.TryGetValue(DeviceAuth.FailureItem, out var failure);
        if (failure is DeviceAuth.ThrottledFailure)
        {
            var retry = Context.Items.TryGetValue(DeviceAuth.RetryAfterItem, out var value) && value is TimeSpan span ? span : TimeSpan.FromSeconds(60);
            Response.StatusCode = StatusCodes.Status429TooManyRequests;
            Response.Headers.RetryAfter = Math.Max(1, (int)Math.Ceiling(retry.TotalSeconds)).ToString(CultureInfo.InvariantCulture);
            return Task.CompletedTask;
        }

        Response.StatusCode = failure is DeviceAuth.RevokedFailure ? StatusCodes.Status403Forbidden : StatusCodes.Status401Unauthorized;
        return Task.CompletedTask;
    }

    protected override Task HandleForbiddenAsync(AuthenticationProperties properties)
    {
        Response.StatusCode = StatusCodes.Status403Forbidden;
        return Task.CompletedTask;
    }
}
