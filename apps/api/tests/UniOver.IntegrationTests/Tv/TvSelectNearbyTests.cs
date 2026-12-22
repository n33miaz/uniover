using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv.Domain;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// "Conectar nova TV": any TV the PC found on its network can be chosen, not only the one it drives. The API tells that
/// PC's agent to switch (<c>tv.select.v1</c> with the opaque id); only the PC's own account can ask, and no address
/// travels either way.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TvSelectNearbyTests(PostgresFixture postgres)
{
    private const string SelectUrl = "/api/v1/tv/tvs/nearby/select";
    private const string TvId = "a1b2c3d4e5f60718";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<FakeAgent> ConnectAsync(TvApp app, PairedAgent pc, params string[] capabilities)
    {
        var agent = await app.ConnectAsync(pc);
        await agent.SendHelloAsync("2.0.0", ["tv.remote", "tv.kind.samsung", "tv.discovery.v1", .. capabilities]);
        string[] expected = ["tv.discovery.v1", .. capabilities];
        await TvApp.WaitUntilAsync(
            () => app.Presence.Get(pc.Slug)?.Capabilities is { } caps
                && expected.All(c => caps.Contains(c, StringComparer.Ordinal)),
            "hello");
        return agent;
    }

    private static async Task<string?> StatusAsync(HttpResponseMessage response)
    {
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await TvApp.JsonAsync(response)).GetProperty("status").GetString();
    }

    [Fact]
    public async Task Select_ANonCurrentTv_SendsItsOpaqueIdToThePc_AndAnswersOk()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, app.Agent, "tv.select.v1");

        var request = app.PostAsync(SelectUrl, new { agentSlug = TvApp.AgentSlug, tvId = TvId });
        var command = await TvApp.NextCommandAsync(agent);
        command.GetProperty("type").GetString().Should().Be("tv.select.v1");
        command.GetProperty("body").GetProperty("tvId").GetString().Should().Be(TvId);
        await TvApp.ReplyAsync(agent, command);

        using var response = await request.WaitAsync(TimeSpan.FromSeconds(20), Ct);
        (await StatusAsync(response)).Should().Be("ok");
        await using var tv = app.Db();
        (await tv.CommandAudit.AnyAsync(a => a.Command == TvCommandNames.Select && a.Ok, Ct))
            .Should().BeTrue();
    }

    [Fact]
    public async Task Select_ATvThatLeftTheNetwork_IsNotFound()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, app.Agent, "tv.select.v1");

        var request = app.PostAsync(SelectUrl, new { agentSlug = TvApp.AgentSlug, tvId = TvId });
        var command = await TvApp.NextCommandAsync(agent);
        await TvApp.ReplyAsync(agent, command, TvApp.Failed("tv_not_found"));

        using var response = await request.WaitAsync(TimeSpan.FromSeconds(20), Ct);
        (await StatusAsync(response)).Should().Be("not_found");
    }

    [Fact]
    public async Task Select_OnAnAgentThatCannotSwitch_IsUnsupported()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, app.Agent);

        using var response = await app.PostAsync(SelectUrl, new { agentSlug = TvApp.AgentSlug, tvId = TvId });

        (await StatusAsync(response)).Should().Be("unsupported");
    }

    [Fact]
    public async Task Select_OnAnOfflinePc_IsOffline()
    {
        await using var app = await TvApp.StartAsync(postgres);

        using var response = await app.PostAsync(SelectUrl, new { agentSlug = TvApp.AgentSlug, tvId = TvId });

        (await StatusAsync(response)).Should().Be("offline");
    }

    [Theory]
    [InlineData("192.168.0.20")]
    [InlineData("AA:BB:CC:DD:EE:FF")]
    [InlineData("A1B2C3D4E5F60718")]
    public async Task Select_WithAnythingButAnOpaqueId_IsRefused(string tvId)
    {
        await using var app = await TvApp.StartAsync(postgres);

        using var response = await app.PostAsync(SelectUrl, new { agentSlug = TvApp.AgentSlug, tvId });

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Select_OnAnotherPersonsPc_IsNotFound_AndNothingReachesTheAgent()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await app.NewGuestAsync("Sogro", ["module:tv", "tv:control"], 85);
        var theirs = await app.PairAsync("PC do Sogro");
        await using (var devices = DevicesApp.CreateContext(app.Database.OwnerConnection))
        {
            await devices.Agents.Where(a => a.Slug == theirs.Slug)
                .ExecuteUpdateAsync(set => set.SetProperty(a => a.PairedBy, person.UserId), Ct);
        }

        await using var agent = await ConnectAsync(app, theirs, "tv.select.v1");

        using var response = await app.PostAsync(SelectUrl, new { agentSlug = theirs.Slug, tvId = TvId });

        response.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Select_ByAGuest_OnTheAdministratorsPc_IsNotFound()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var guest = await app.NewGuestAsync("Visita", ["module:tv", "tv:control"], 86);

        using var response = await app.PostAsync(SelectUrl, new { agentSlug = TvApp.AgentSlug, tvId = TvId }, guest.Login.AccessToken);

        response.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }
}
