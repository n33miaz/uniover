using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Identity.QrLogin;

/// <summary>
/// A entrada pelo QR de ponta a ponta contra o Host e o Postgres reais: o computador abre o pedido, o celular logado vê e
/// confirma, o computador recebe a sessão UMA vez. Sem passkey aqui (a conta do convidado), então a prova é a sessão recente
/// ou a senha; o caminho com passkey está em <see cref="QrLoginPasskeyTests"/>.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed partial class QrLoginTests(PostgresFixture postgres)
{
    private const string Pc = "203.0.113.50";
    private const string Phone = "203.0.113.60";
    private const string PcAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36";
    private const string PhoneAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static IdentityAppOptions Options(IReadOnlyDictionary<string, string?>? extra = null) =>
        new() { ForwardedHeaders = true, Extra = extra };

    private static async Task<(string Code, string Secret, JsonElement Body)> StartAsync(IdentityApp app, string ip = Pc, string agent = PcAgent)
    {
        using var response = await app.SendAsync(HttpMethod.Post, QrRoutes.Start, forwardedFor: ip, userAgent: agent);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Headers.CacheControl?.NoStore.Should().BeTrue("a resposta leva o segredo de consulta");
        var body = await IdentityApp.JsonAsync(response);
        return (body.GetProperty("code").GetString()!, body.GetProperty("pollSecret").GetString()!, body);
    }

    private static async Task<JsonElement> PollAsync(IdentityApp app, string secret, string ip = Pc, string agent = PcAgent)
    {
        using var response = await app.SendAsync(
            HttpMethod.Post, QrRoutes.Poll, new { secret }, forwardedFor: ip, userAgent: agent);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Headers.CacheControl?.NoStore.Should().BeTrue();
        return await IdentityApp.JsonAsync(response);
    }

    private static Task<HttpResponseMessage> PollRawAsync(IdentityApp app, string secret, string ip = Pc, string agent = PcAgent) =>
        app.SendAsync(HttpMethod.Post, QrRoutes.Poll, new { secret }, forwardedFor: ip, userAgent: agent);

    private static Task<HttpResponseMessage> ConfirmRawAsync(IdentityApp app, string secret, string? cookie = null) =>
        app.SendAsync(HttpMethod.Post, QrRoutes.Confirm, new { secret }, cookie: cookie, forwardedFor: Pc, userAgent: PcAgent);

    private static Task<HttpResponseMessage> InfoAsync(IdentityApp app, string? bearer, string code, string ip = Phone) =>
        app.SendAsync(HttpMethod.Post, QrRoutes.Info, new { code }, bearer, forwardedFor: ip, userAgent: PhoneAgent);

    private static Task<HttpResponseMessage> ApproveAsync(
        IdentityApp app, string? bearer, string code, string? password = null, string ip = Phone) =>
        app.SendAsync(HttpMethod.Post, QrRoutes.Approve, new { code, password }, bearer, forwardedFor: ip, userAgent: PhoneAgent);

    private static Task<HttpResponseMessage> DenyAsync(IdentityApp app, string? bearer, string code) =>
        app.SendAsync(HttpMethod.Post, QrRoutes.Deny, new { code }, bearer, forwardedFor: Phone, userAgent: PhoneAgent);

    private static async Task<GuestSession> NewGuestAsync(IdentityApp app) =>
        await GuestSeed.CreateGuestAsync(app.Client, app.Database, app.Time.GetUtcNow());
}

/// <summary>As rotas do QR, num lugar só.</summary>
internal static class QrRoutes
{
    public const string Start = "/api/v1/identity/auth/qr/start";
    public const string Poll = "/api/v1/identity/auth/qr/poll";
    public const string Confirm = "/api/v1/identity/auth/qr/confirm";
    public const string Info = "/api/v1/identity/auth/qr/info";
    public const string Approve = "/api/v1/identity/auth/qr/approve";
    public const string Deny = "/api/v1/identity/auth/qr/deny";
}
