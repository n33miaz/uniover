using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// Turning on the living room (<c>scene.Other</c>) while its PC drives the bedroom (<c>scene.Phone.Tv</c>): the PC gets the id of the
/// living room, and never an order that would turn the bedroom on in its place.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TvPowerOnParkedTests(PostgresFixture postgres)
{
    private const string PowerOn = "tv.power.on.v1";
    private const string Target = "tv.power.on.target.v1";

    private static readonly string[] _named = [.. TvPhoneAccessScene.Capable, PowerOn, Target];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static Task<HttpResponseMessage> TurnOnAsync(TvOpenScene scene, Guid tv, string? bearer = null) =>
        scene.App.PostAsync($"/api/v1/tv/power/on?tvId={tv}", bearer: bearer ?? scene.Bearer);

    /// <summary>The PC leaves the living room for the bedroom.</summary>
    private static async Task<(TvOpenScene Scene, FakeAgent Agent)> ParkAsync(TvApp app, string[] capabilities)
    {
        var scene = await TvOpenScene.SetAsync(app);
        var agent = await TvSharedPc.ConnectAsync(app, scene.Phone.Pc, capabilities);
        await scene.OpenAndSelectAsync(agent);
        return (scene, agent);
    }

    /// <summary>The PC gets the order with this body, answers it, and the app gets <paramref name="expected"/>.</summary>
    private static async Task<JsonElement> TurnedOnAsync(
        FakeAgent agent, Task<HttpResponseMessage> request, string body, JsonObject? result, HttpStatusCode expected = HttpStatusCode.OK)
    {
        await TvOpenScene.ShouldStillWaitAsync(request);
        var command = await TvPhoneAccessScene.ReceiveAsync(agent, PowerOn);
        command.GetProperty("body").GetRawText().Should().Be(body);
        await TvApp.ReplyAsync(agent, command, result);
        using var response = await TvSharedPc.Within(request);
        response.StatusCode.Should().Be(expected);
        return await TvApp.JsonAsync(response);
    }

    private static string Naming(string id) => $$"""{"tvId":"{{id}}"}""";

    private static async Task ShouldBeRefusedAsync(Task<HttpResponseMessage> request)
    {
        await Task.WhenAny(request, Task.Delay(TimeSpan.FromSeconds(5), Ct));
        request.IsCompleted.Should().BeTrue("the order went to the PC");
        using var response = await request;
        response.StatusCode.Should().Be(HttpStatusCode.UnprocessableEntity);
        (await TvApp.JsonAsync(response)).GetProperty("title").GetString().Should().Contain("outra TV");
    }

    [Theory]
    [InlineData("waking")]
    [InlineData("already_on")]
    public async Task TheLivingRoom_WhileThePcDrivesTheBedroom_IsNamed_AndTheBedroomGetsNothing(string outcome)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (scene, agent) = await ParkAsync(app, _named);
        await using var _ = agent;
        var livingRoom = scene.Other!.Value;

        var body = await TurnedOnAsync(agent, TurnOnAsync(scene, livingRoom), Naming(TvOpenScene.OtherTv), TvApp.Failed(outcome));

        body.GetProperty("outcome").GetString().Should().Be(outcome);
        await scene.Phone.NothingElseReachedAsync(agent);
        await scene.ShouldRefuseTheKeyAsync(livingRoom, scene.Bearer);
        (await TvRouteOwnership.ReadAsync(app, scene.Phone.Tv))!.AgentSlug.Should().Be(scene.Phone.Pc.Slug, "the PC stays on the bedroom");
        await using var db = app.Db();
        var row = await db.CommandAudit.SingleAsync(a => a.Command == "tv.wake", Ct);
        (row.TvId, row.AgentId, row.Detail, row.Ok).Should().Be((livingRoom, scene.Phone.Pc.Slug, "POWER", true));
    }

    [Fact]
    public async Task TheBedroom_WhichThePcDrives_IsNamedToo()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (scene, agent) = await ParkAsync(app, _named);
        await using var _ = agent;

        var body = await TurnedOnAsync(agent, TurnOnAsync(scene, scene.Phone.Tv), Naming(TvSharedPc.FoundTv), null);

        body.GetProperty("outcome").GetString().Should().Be("on");
    }

    [Fact]
    public async Task AnAgentThatDoesNotTakeTheTv_IsNotAskedForTheLivingRoom_AndGetsNoIdForTheBedroom()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (scene, agent) = await ParkAsync(app, [.. _named.Where(c => c != Target)]);
        await using var _ = agent;

        await ShouldBeRefusedAsync(TurnOnAsync(scene, scene.Other!.Value));

        // The first order the PC gets is the one of the bedroom.
        await TurnedOnAsync(agent, TurnOnAsync(scene, scene.Phone.Tv), "{}", null);
    }

    [Theory]
    [InlineData("removed")]
    [InlineData("of-another-account")]
    [InlineData("no-id")]
    [InlineData("never-had-a-pc")]
    public async Task WithoutAPcThatTheAccountStillHas_OrAnId_ItIsRefusedAsBefore_AndNothingIsSent(string why)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (scene, agent) = await ParkAsync(app, _named);
        await using var _ = agent;
        var livingRoom = scene.Other!.Value;
        if (why is "removed" or "of-another-account")
        {
            // Only the record: the PC stays connected, so an order would reach it.
            var administrator = await TvRouteOwnership.AdministratorIdAsync(app);
            await using var devices = DevicesApp.CreateContext(app.Database.OwnerConnection);
            var pc = devices.Agents.Where(a => a.Id == scene.Phone.Pc.Id);
            await (why == "removed"
                ? pc.ExecuteUpdateAsync(set => set.SetProperty(a => a.RevokedAt, DateTimeOffset.UtcNow), Ct)
                : pc.ExecuteUpdateAsync(set => set.SetProperty(a => a.PairedBy, administrator), Ct));
        }
        else
        {
            await app.ExecuteSqlAsync($"UPDATE tv.tvs SET {(why == "no-id" ? "nearby_id" : "parked_on")} = NULL WHERE id = '{livingRoom}'");
        }

        var request = TurnOnAsync(scene, livingRoom);
        if (why == "never-had-a-pc")
        {
            using var response = await TvSharedPc.Within(request);
            response.StatusCode.Should().Be(HttpStatusCode.UnprocessableEntity);
        }
        else
        {
            await ShouldBeRefusedAsync(request);
        }

        await using var db = app.Db();
        (await db.CommandAudit.AnyAsync(a => a.Command == "tv.wake", Ct)).Should().BeFalse("nothing was sent");
    }

    [Fact]
    public async Task AMemberOfTheLivingRoom_TurnsItOn_AndWhoHasNoAccessGetsTheAnswerOfATvThatDoesNotExist()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (scene, agent) = await ParkAsync(app, _named);
        await using var _ = agent;
        var livingRoom = scene.Other!.Value;
        var member = await scene.MemberOfOtherAsync();
        var stranger = await TvSharedPc.PersonAsync(app, "Vizinho", 143);

        using (var refused = await TvSharedPc.Within(TurnOnAsync(scene, livingRoom, stranger.Login.AccessToken)))
        {
            refused.StatusCode.Should().Be(HttpStatusCode.NotFound);
        }

        await TurnedOnAsync(
            agent, TurnOnAsync(scene, livingRoom, member.Login.AccessToken), Naming(TvOpenScene.OtherTv), TvApp.Failed("waking"));
    }

    [Fact]
    public async Task AFailureOfThePc_ArrivesWithItsCode_AndAPcThatLeftIsOffline()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (scene, agent) = await ParkAsync(app, _named);
        var livingRoom = scene.Other!.Value;

        var body = await TurnedOnAsync(
            agent, TurnOnAsync(scene, livingRoom), Naming(TvOpenScene.OtherTv), TvApp.Failed("tv_unreachable"), HttpStatusCode.BadGateway);
        body.GetProperty("agentError").GetString().Should().Be("tv_unreachable");

        await agent.DisposeAsync();
        await TvApp.WaitUntilAsync(() => app.Presence.Get(scene.Phone.Pc.Slug)?.Connected == false, "the PC left");
        app.PassReconnectGrace();
        using var offline = await TvSharedPc.Within(TurnOnAsync(scene, livingRoom));
        offline.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
    }
}
