using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using AwesomeAssertions;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Features.UnlockApproval;

namespace UniOver.IntegrationTests.Devices.UnlockApproval;

/// <summary>As rotas dos valores que o PC fixa (ADR 0042): a do dono, com o código, e a do agente daquele PC, sem ele.</summary>
[Collection(PostgresGroup.Name)]
public sealed class UnlockTrustTests(PostgresFixture postgres)
{
    private const string Section = "Modules:Devices:UnlockApproval:";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static string OwnerUrl(Guid id) => $"/api/v1/devices/agents/{id}/unlock-trust";

    private static string AgentUrl(string slug) => $"/api/v1/devices/agents/{slug}/unlock-candidates";

    private static string NewSeed() => Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));

    private static string PublicOf(string seed)
    {
        using var key = UnlockSigningKey.Parse(seed)!;
        return key.PublicKey;
    }

    private Task<TransportApp> StartAsync(string seed, string previous = "", bool enabled = true) =>
        TransportApp.StartAsync(postgres, new DevicesAppOptions
        {
            ExtraSettings = new Dictionary<string, string?>
            {
                [Section + "Enabled"] = enabled ? "true" : "false",
                [Section + "SigningKey"] = seed,
                [Section + "PreviousSigningKey"] = previous,
            },
        });

    private static Task<HttpResponseMessage> GetAsync(TransportApp app, string url, string? bearer) =>
        app.App.SendAsync(HttpMethod.Get, url, bearer: bearer);

    private static async Task<HttpStatusCode> StatusAsync(TransportApp app, string url, string? bearer)
    {
        using var response = await GetAsync(app, url, bearer);
        return response.StatusCode;
    }

    private static string[] KeysOf(JsonElement body) => [.. body.GetProperty("keys").EnumerateArray().Select(k => k.GetString()!)];

    /// <summary>O que uma recusa mostra, sem o que muda a cada pedido (o caminho e o rastreio).</summary>
    internal static async Task<(HttpStatusCode, string?, string)> ShapeAsync(HttpResponseMessage response)
    {
        var text = await response.Content.ReadAsStringAsync(Ct);
        if (response.Content.Headers.ContentType?.MediaType?.EndsWith("json", StringComparison.Ordinal) == true)
        {
            using var document = JsonDocument.Parse(text);
            text = string.Join('|', document.RootElement.EnumerateObject()
                .Select(p => p.Name is "instance" or "traceId" or "requestId" or "correlationId" ? p.Name : $"{p.Name}={p.Value}"));
        }

        return (response.StatusCode, response.Content.Headers.ContentType?.ToString(), text);
    }

    [Fact]
    public async Task TheOwnerGetsTheCode_AndThePcGetsTheSameValuesWithoutIt()
    {
        var (current, previous) = (NewSeed(), NewSeed());
        await using var app = await StartAsync(current, previous);

        // Esta conta não tem passkey, e a API responde assim mesmo: esconder o código é do app; a passkey é exigida ao aprovar.
        using var owner = await GetAsync(app, OwnerUrl(app.Agent.Id), app.Login.AccessToken);
        using var agent = await GetAsync(app, AgentUrl(app.Agent.Slug), app.Agent.Token);

        owner.StatusCode.Should().Be(HttpStatusCode.OK);
        agent.StatusCode.Should().Be(HttpStatusCode.OK);
        (owner.Headers.CacheControl?.NoStore).Should().BeTrue();
        (agent.Headers.CacheControl?.NoStore).Should().BeTrue();
        var (trust, candidates) = (await DevicesApp.JsonAsync(owner), await DevicesApp.JsonAsync(agent));
        string[] keys = [.. new[] { PublicOf(current), PublicOf(previous) }.Order(StringComparer.Ordinal)];
        trust.GetProperty("device").GetString().Should().Be(app.Agent.Slug);
        KeysOf(trust).Should().Equal(keys);
        trust.GetProperty("code").GetString().Should().Be(UnlockTrust.Code(app.Agent.Slug, keys));
        candidates.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo(["device", "keys"], "o código vem da pessoa, nunca do agente");
        candidates.GetProperty("device").GetString().Should().Be(app.Agent.Slug);
        KeysOf(candidates).Should().Equal(keys);
    }

    [Fact]
    public async Task AnInvalidPreviousKey_IsLeftOut_AndTheCodeStillWorks()
    {
        var seed = NewSeed();
        await using var app = await StartAsync(seed, "chave-fora-do-formato");

        using var response = await GetAsync(app, OwnerUrl(app.Agent.Id), app.Login.AccessToken);

        var trust = await DevicesApp.JsonAsync(response);
        KeysOf(trust).Should().Equal(PublicOf(seed));
        trust.GetProperty("code").GetString().Should().Be(UnlockTrust.Code(app.Agent.Slug, [PublicOf(seed)]));
        app.App.Logs.Lines.Should().NotContain(l => l.Contains("chave-fora-do-formato", StringComparison.Ordinal));
    }

    [Fact]
    public async Task WhoDidNotPairThePc_GetsTheAnswerOfAPcThatDoesNotExist()
    {
        await using var app = await StartAsync(NewSeed());
        var guest = await app.App.NewGuestAsync(["module:pc"]);
        var withoutModule = await app.App.NewGuestAsync(["module:tv"], "Sem PC");

        using (var other = await GetAsync(app, OwnerUrl(app.Agent.Id), guest.Login.AccessToken))
        using (var unknown = await GetAsync(app, OwnerUrl(Guid.NewGuid()), guest.Login.AccessToken))
        {
            other.StatusCode.Should().Be(HttpStatusCode.NotFound);
            (await ShapeAsync(other)).Should().Be(await ShapeAsync(unknown));
        }

        (await StatusAsync(app, OwnerUrl(app.Agent.Id), withoutModule.Login.AccessToken)).Should().Be(HttpStatusCode.Forbidden);
        (await StatusAsync(app, OwnerUrl(Guid.NewGuid()), withoutModule.Login.AccessToken)).Should().Be(HttpStatusCode.Forbidden);

        // O PC passa a ser do convidado: ele recebe o código, e o administrador deixa de receber.
        await UnlockApprovalTests.SetOwnerAsync(app, guest.UserId);
        (await StatusAsync(app, OwnerUrl(app.Agent.Id), guest.Login.AccessToken)).Should().Be(HttpStatusCode.OK);
        using var administrator = await GetAsync(app, OwnerUrl(app.Agent.Id), app.Login.AccessToken);
        using var missing = await GetAsync(app, OwnerUrl(Guid.NewGuid()), app.Login.AccessToken);
        administrator.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await ShapeAsync(administrator)).Should().Be(await ShapeAsync(missing));
    }

    [Fact]
    public async Task EachRoute_OnlyAcceptsItsOwnCredential()
    {
        await using var app = await StartAsync(NewSeed());
        var other = await app.PairAnotherAsync("Outro PC");
        using var issued = await app.App.SendAsync(
            HttpMethod.Post, $"/api/v1/devices/agents/{app.Agent.Slug}/presence-token", bearer: app.Agent.Token);
        var presence = (await DevicesApp.JsonAsync(issued)).GetProperty("token").GetString()!;

        foreach (var bearer in new[] { null, app.Agent.Token, presence })
        {
            (await StatusAsync(app, OwnerUrl(app.Agent.Id), bearer)).Should().Be(HttpStatusCode.Unauthorized);
        }

        foreach (var bearer in new[] { null, app.Login.AccessToken, presence })
        {
            (await StatusAsync(app, AgentUrl(app.Agent.Slug), bearer)).Should().Be(HttpStatusCode.Unauthorized);
        }

        (await StatusAsync(app, AgentUrl(app.Agent.Slug), other.Token)).Should().Be(HttpStatusCode.Forbidden, "só o agente daquele PC");
        (await StatusAsync(app, AgentUrl(other.Slug), other.Token)).Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task ARevokedPc_GetsNothing_OnEitherRoute()
    {
        await using var app = await StartAsync(NewSeed());
        (await StatusAsync(app, AgentUrl(app.Agent.Slug), app.Agent.Token)).Should().Be(HttpStatusCode.OK);
        (await app.App.RevokeRawAsync(app.Login, app.Agent.Id)).Dispose();

        (await StatusAsync(app, OwnerUrl(app.Agent.Id), app.Login.AccessToken)).Should().Be(HttpStatusCode.NotFound);
        (await StatusAsync(app, AgentUrl(app.Agent.Slug), app.Agent.Token)).Should().Be(HttpStatusCode.Forbidden, "o token foi revogado junto");
    }

    [Fact]
    public async Task ADisabledOwner_DoesNotGetTheCode()
    {
        await using var app = await StartAsync(NewSeed());
        await UnlockApprovalTests.DisableOwnerAsync(app);

        (await StatusAsync(app, OwnerUrl(app.Agent.Id), app.Login.AccessToken)).Should().Be(HttpStatusCode.Forbidden);
    }

    [Theory]
    [InlineData(false, "valid")]
    [InlineData(true, "chave-fora-do-formato")]
    public async Task TurnedOffOrWithoutAKey_TheRoutesDoNotExist(bool enabled, string key)
    {
        await using var app = await StartAsync(key == "valid" ? NewSeed() : key, enabled: enabled);

        foreach (var (url, bearer) in new[]
        {
            (OwnerUrl(app.Agent.Id), app.Login.AccessToken),
            (AgentUrl(app.Agent.Slug), app.Agent.Token),
        })
        {
            using var response = await GetAsync(app, url, bearer);
            using var madeUp = await GetAsync(app, url[..url.LastIndexOf('/')] + "/rota-inventada", bearer);

            response.IsSuccessStatusCode.Should().BeFalse();
            (await ShapeAsync(response)).Should().Be(await ShapeAsync(madeUp), "a resposta é a de uma rota desconhecida");
        }
    }
}
