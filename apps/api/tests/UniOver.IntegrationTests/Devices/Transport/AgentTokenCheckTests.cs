using System.Net;
using AwesomeAssertions;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Domain;

namespace UniOver.IntegrationTests.Devices.Transport;

[Collection(PostgresGroup.Name)]
public sealed class AgentTokenCheckTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static string Route(string slug) => $"/api/v1/devices/agents/{slug}/token";

    private static Task<HttpResponseMessage> CheckAsync(TransportApp app, string? forwardedFor = null) =>
        app.App.SendAsync(HttpMethod.Get, Route(app.Agent.Slug), bearer: app.Agent.Token, forwardedFor: forwardedFor);

    /// <summary>Início de pareamento como o agente manda (o corpo é o mesmo da rota anônima).</summary>
    private static Task<HttpResponseMessage> StartPairingAsync(TransportApp app, string? forwardedFor = null) =>
        app.App.SendAsync(
            HttpMethod.Post, "/api/v1/devices/pairing/start",
            new { agentName = "PC Novo", platform = "windows", agentVersion = "0.1.0" }, forwardedFor: forwardedFor);

    [Fact]
    public async Task AgentTokenCheck_ValidToken_Returns200WithTheSlug_AndNeverTheToken()
    {
        await using var app = await TransportApp.StartAsync(postgres);

        using var response = await app.App.SendAsync(HttpMethod.Get, Route(app.Agent.Slug), bearer: app.Agent.Token);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (response.Headers.CacheControl?.NoStore).Should().BeTrue();
        var body = await response.Content.ReadAsStringAsync(Ct);
        body.Should().Contain(app.Agent.Slug).And.NotContain(app.Agent.Token);
    }

    [Fact]
    public async Task AgentTokenCheck_UnknownTokenOrOwnerJwtOrNoToken_Returns401()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var unknown = DeviceSecrets.NewDeviceToken().Token;

        foreach (var bearer in new string?[] { unknown, "lixo", app.Login.AccessToken, null })
        {
            using var response = await app.App.SendAsync(HttpMethod.Get, Route(app.Agent.Slug), bearer: bearer);
            response.StatusCode.Should().Be(HttpStatusCode.Unauthorized, $"bearer: {bearer}");
        }
    }

    [Fact]
    public async Task AgentTokenCheck_RevokedToken_Returns403_AndAnotherAgentsSlugToo()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var other = await app.PairAnotherAsync("Outro");

        using (var wrong = await app.App.SendAsync(HttpMethod.Get, Route(other.Slug), bearer: app.Agent.Token))
        {
            wrong.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }

        using var revoke = await app.App.RevokeRawAsync(app.Login, app.Agent.Id, "teste");
        revoke.StatusCode.Should().Be(HttpStatusCode.OK);

        using var response = await app.App.SendAsync(HttpMethod.Get, Route(app.Agent.Slug), bearer: app.Agent.Token);
        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task AgentTokenCheck_AndPairing_HaveSeparateBuckets_SoNeitherStarvesTheOther()
    {
        // Quatro pareamentos e seis conferências por minuto e por IP. O pareamento do próprio teste (início, aprovação e
        // consulta, feitos pelo DevicesApp) sai do laço local, com a cota só dele; o que é medido aqui sai de 203.0.113.30.
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions
        {
            ForwardedHeaders = true,
            PairingPermitted = 4,
            AgentTokenPermitted = 6,
        });

        const string ip = "203.0.113.30";

        // Mais conferências do que o teto do pareamento: dividindo o balde, o pareamento abaixo já viria recusado.
        for (var i = 1; i <= 5; i++)
        {
            using var check = await CheckAsync(app, ip);
            check.StatusCode.Should().Be(HttpStatusCode.OK, $"a conferência {i} está dentro do limite próprio");
        }

        using (var started = await StartPairingAsync(app, ip))
        {
            started.StatusCode.Should().Be(HttpStatusCode.OK, "as conferências do token não gastam a cota do pareamento");
        }

        // E o pareamento também não gasta a cota da conferência: a sexta passa (o teto é 6), a sétima é recusada pelo limite próprio.
        using (var sixth = await CheckAsync(app, ip))
        {
            sixth.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        using var seventh = await CheckAsync(app, ip);
        seventh.StatusCode.Should().Be(HttpStatusCode.TooManyRequests, "a conferência tem balde e teto próprios");
        seventh.Headers.RetryAfter.Should().NotBeNull();
        (await DevicesApp.JsonAsync(seventh)).GetProperty("type").GetString().Should().EndWith("/rate-limited");
    }
}
