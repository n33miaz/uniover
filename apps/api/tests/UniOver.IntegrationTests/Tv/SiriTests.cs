using System.Net;
using System.Net.Http.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv;
using UniOver.Modules.Tv.Domain;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// A chave dos Atalhos do iPhone: criada pelo administrador (com a passkey), mostrada uma vez, guardada só como hash, com
/// escopo de ações e de TV, revogável, com validade, auditada e limitada por IP. O agente falso recebe o contrato de
/// verdade, então uma ação fora do escopo aparece como ausência de comando.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed partial class SiriTests(PostgresFixture postgres)
{
    private const string TokensUrl = "/api/v1/tv/siri/tokens";
    private const string TriggerUrl = "/api/v1/shortcuts/tv";

    private static readonly string[] DefaultActions = ["volume_up", "power_off", "key:HOME"];
    private static readonly string[] VolumeOnly = ["volume_up"];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<T> Within<T>(Task<T> task) => await task.WaitAsync(FakeAgent.Patience, Ct);

    private sealed record Setup(Guid OwnerId, Guid TvId, Guid AppId, VirtualAuthenticator Authenticator, string TvName);

    /// <summary>O dono com passkey, uma TV salva (a do agente falso) e um app instalado nela.</summary>
    private static async Task<Setup> SetUpAsync(TvApp app)
    {
        var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);

        await using var identity = app.Identity();
        var owner = await identity.Users.SingleAsync(u => u.Email == app.OwnerEmail, Ct);

        await using var db = app.Db();
        var tv = await db.Tvs.SingleAsync(t => t.IsDefault, Ct);
        var shortcut = Shortcut.Create(tv.Id, "com.exemplo.video", "Vídeo", 1, app.Time.GetUtcNow());
        db.Shortcuts.Add(shortcut);
        await db.SaveChangesAsync(Ct);
        return new Setup(owner.Id, tv.Id, shortcut.Id, authenticator, tv.Name);
    }

    private static async Task<HttpResponseMessage> CreateAsync(
        TvApp app, Setup setup, object? body = null, bool confirm = true, string? bearer = "")
    {
        if (confirm)
        {
            await app.ConfirmOwnerActionAsync(setup.Authenticator, TvAuth.SiriTokenAction);
        }

        return await app.SendAsync(
            HttpMethod.Post, TokensUrl,
            body ?? new { name = "iPhone do dono", tvId = setup.TvId, actions = DefaultActions },
            bearer: bearer);
    }

    private static async Task<string> NewTokenAsync(TvApp app, Setup setup, object? body = null)
    {
        using var response = await CreateAsync(app, setup, body);
        response.StatusCode.Should().Be(HttpStatusCode.Created);
        return (await TvApp.JsonAsync(response)).GetProperty("token").GetString()!;
    }

    private static Task<HttpResponseMessage> TriggerAsync(TvApp app, string? token, object? body, string? forwardedFor = TvApp.ClientIp)
    {
        var request = new HttpRequestMessage(HttpMethod.Post, TriggerUrl) { Content = body is null ? null : JsonContent.Create(body) };
        if (token is not null)
        {
            request.Headers.Add("X-Atalho-Token", token);
        }

        if (forwardedFor is not null)
        {
            request.Headers.Add("X-Forwarded-For", forwardedFor);
        }

        request.Headers.TryAddWithoutValidation("User-Agent", "Shortcuts/1300 CFNetwork/1568 Darwin/24.0");
        return app.Client.SendAsync(request, Ct);
    }

    private static async Task DeclarePowerOffAsync(TvApp app, FakeAgent agent)
    {
        await agent.SendHelloAsync("1.0.0", "tv.remote", "tv.kind.android", "tv.power.off.v1");
        await TvApp.WaitUntilAsync(
            () => app.Presence.Get(TvApp.AgentSlug)?.Capabilities.Contains("tv.power.off.v1") == true, "capacidades do agente");
    }
}
