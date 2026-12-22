using System.Text.Json.Serialization;

namespace UniOver.Modules.Identity.Features.QrLogin;

internal sealed record StartQrLoginResponse(
    string Code,
    string PollSecret,
    DateTimeOffset ExpiresAt,
    [property: JsonNumberHandling(JsonNumberHandling.Strict)] int ExpiresIn);

internal sealed record PollQrLoginRequest(string? Secret);

/// <summary>
/// <c>status</c>: <c>pending</c>, <c>approved</c>, <c>denied</c> ou <c>expired</c>. Texto fixo, que o app compara. Na
/// consulta, <c>approved</c> traz só a <c>account</c> que aprovou e, em <c>expiresIn</c>, os segundos que restam para
/// confirmá-la; na confirmação, traz o token de acesso e a validade dele (o refresh vai no cookie).
/// </summary>
internal sealed record PollQrLoginResponse(
    string Status,
    string? AccessToken = null,
    [property: JsonNumberHandling(JsonNumberHandling.Strict)] int? ExpiresIn = null,
    QrLoginAccountResponse? Account = null);

/// <summary>A conta que aprovou no celular, para quem está no computador conferir antes de entrar.</summary>
internal sealed record QrLoginAccountResponse(string DisplayName, string Email);

internal sealed record QrLoginCodeRequest(string? Code);

internal sealed record ApproveQrLoginRequest(string? Code, string? Password);

/// <summary>
/// O que o celular mostra antes de confirmar. <c>verification</c>: <c>passkey</c> (a conta tem passkey: o app confirma
/// com ela e repete), <c>password</c> (sessão antiga e sem passkey: pede a senha) ou <c>none</c> (acabou de entrar).
/// </summary>
internal sealed record QrLoginInfoResponse(
    string? UserAgent,
    bool SameNetwork,
    DateTimeOffset ExpiresAt,
    string Verification);

internal static class QrLoginStatuses
{
    public const string Pending = "pending";
    public const string Approved = "approved";
    public const string Denied = "denied";
    public const string Expired = "expired";

    /// <summary>Só interno: a confirmação chegou com uma sessão viva no navegador (a borda responde 409).</summary>
    public const string SessionOpen = "session-open";
}

internal static class QrLoginVerifications
{
    public const string Passkey = "passkey";
    public const string Password = "password";
    public const string None = "none";
}
