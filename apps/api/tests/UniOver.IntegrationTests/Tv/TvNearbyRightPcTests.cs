using System.Net;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// TV discovery without a named PC: with several connected PCs on the account, the API asks the one on the phone's network
/// (same public address), else the most recently seen one. Naming a PC keeps working as before.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TvNearbyRightPcTests(PostgresFixture postgres)
{
    private const string NearbyUrl = "/api/v1/tv/tvs/nearby";
    private const string OtherNetwork = "203.0.113.77";
    private const string ThirdNetwork = "203.0.113.88";

    private static async Task<FakeAgent> ConnectPcAsync(TvApp app, PairedAgent pc, string publicIp)
    {
        var agent = await FakeAgent.ConnectAsync(app.Server, pc.Slug, pc.Token, forwardedFor: publicIp);
        await agent.SendHelloAsync("2.0.0", "tv.remote", "tv.kind.samsung", "tv.discovery.v1");
        await TvApp.WaitUntilAsync(
            () => app.Presence.Get(pc.Slug)?.Capabilities.Contains("tv.discovery.v1", StringComparer.Ordinal) == true, "hello");
        return agent;
    }

    private static async Task AnswerAsync(FakeAgent agent, System.Text.Json.JsonElement command, string tvId)
    {
        command.GetProperty("type").GetString().Should().Be("tv.discover.v1");
        await agent.SendTextAsync(agent.Envelope(
            "tv.discovery.v1",
            new JsonObject
            {
                ["requestId"] = command.GetProperty("body").GetProperty("requestId").GetGuid(),
                ["tvs"] = new JsonArray(new JsonObject { ["id"] = tvId, ["kind"] = "samsung", ["name"] = "Sala", ["controlled"] = false }),
                ["at"] = "2026-10-31T12:00:00Z",
            },
            command.GetProperty("id").GetGuid()));
        await TvApp.ReplyAsync(agent, command);
    }

    [Fact]
    public async Task Nearby_WithoutAPc_AsksThePcOnThePhonesNetwork()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var second = await app.PairAsync("Notebook");
        await using var first = await ConnectPcAsync(app, app.Agent, OtherNetwork);
        await using var onPhoneNetwork = await ConnectPcAsync(app, second, TvApp.ClientIp);

        var request = app.GetAsync(NearbyUrl);
        var command = await TvApp.NextCommandAsync(onPhoneNetwork);
        await AnswerAsync(onPhoneNetwork, command, "a1b2c3d4e5f60718");

        using var response = await request.WaitAsync(TimeSpan.FromSeconds(20), TestContext.Current.CancellationToken);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await TvApp.JsonAsync(response);
        body.GetProperty("status").GetString().Should().Be("ok");
        body.GetProperty("items").EnumerateArray().Select(i => i.GetProperty("id").GetString()).Should().Equal("a1b2c3d4e5f60718");
        app.Logs.Lines.Should().Contain(l => l.Contains("same_network") && l.Contains(second.Slug));
    }

    [Fact]
    public async Task Nearby_WithoutAPc_FallsBackToTheMostRecentlySeenPc()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var second = await app.PairAsync("Notebook");
        await using var first = await ConnectPcAsync(app, app.Agent, OtherNetwork);
        app.Time.Advance(TimeSpan.FromMinutes(5));
        await using var recent = await ConnectPcAsync(app, second, ThirdNetwork);

        var request = app.GetAsync(NearbyUrl);
        var command = await TvApp.NextCommandAsync(recent);
        await AnswerAsync(recent, command, "f0e1d2c3b4a59687");

        using var response = await request.WaitAsync(TimeSpan.FromSeconds(20), TestContext.Current.CancellationToken);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        app.Logs.Lines.Should().Contain(l => l.Contains("fallback_recent") && l.Contains(second.Slug));
    }

    [Fact]
    public async Task Nearby_WithoutAPc_AndNoneConnected_ReportsOffline()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await app.PairAsync("Notebook");

        using var response = await app.GetAsync(NearbyUrl);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await TvApp.JsonAsync(response)).GetProperty("status").GetString().Should().Be("offline");
        app.Logs.Lines.Should().Contain(l => l.Contains("reason=none") || l.Contains("none"));
    }
}
