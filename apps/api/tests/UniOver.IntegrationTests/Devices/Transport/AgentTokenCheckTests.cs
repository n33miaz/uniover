using System.Net;
using AwesomeAssertions;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Domain;

namespace UniOver.IntegrationTests.Devices.Transport;

[Collection(PostgresGroup.Name)]
public sealed class AgentTokenCheckTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static string Route(string slug) => $"/api/v1/devices/agents/{slug}/token";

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
}
