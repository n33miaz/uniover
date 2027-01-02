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
/// Turning off the living room (<c>scene.Other</c>) while its PC drives the bedroom (<c>scene.Phone.Tv</c>): the PC gets the id of the
/// living room, and never an order that would turn the bedroom off in its place.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TvPowerOffParkedTests(PostgresFixture postgres)
{
    private const string PowerOff = "tv.power.off.v1";
    private const string Target = "tv.power.off.target.v1";

    private static readonly string[] _named = [.. TvPhoneAccessScene.Capable, PowerOff, Target];
    private static readonly string[] _permissions = ["module:tv", "tv:control", "tv:power", "module:pc"];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static Task<HttpResponseMessage> TurnOffAsync(TvOpenScene scene, Guid tv, string? bearer = null) =>
        scene.App.PostAsync($"/api/v1/tv/power/off?tvId={tv}", new { mode = "safe" }, bearer ?? scene.Bearer);

    /// <summary>An account that may turn TVs off, whose PC leaves the living room for the bedroom.</summary>
    private static async Task<(TvOpenScene Scene, FakeAgent Agent)> ParkAsync(TvApp app, string[] capabilities)
    {
        var owner = await app.NewGuestAsync("Sogro", _permissions, 140);
        var tv = await TvPhoneAccessScene.PhoneTvAsync(app, owner, "samsung", 'a');
        var phone = new TvPhoneAccessScene(app, owner, tv, await TvRouteOwnership.PcOfAsync(app, owner.UserId, "PC do Sogro"));
        await TvOpenScene.LinkAsync(phone);
        var scene = new TvOpenScene(phone, await TvOpenScene.AddTvAsync(app, phone.Pc.Slug, owner.UserId, TvOpenScene.OtherTv));
        var agent = await TvSharedPc.ConnectAsync(app, phone.Pc, capabilities);
        await scene.OpenAndSelectAsync(agent);
        return (scene, agent);
    }

    /// <summary>The PC gets the order with this body, answers it, and the app gets <paramref name="expected"/>.</summary>
    private static async Task<JsonElement> TurnedOffAsync(
        FakeAgent agent, Task<HttpResponseMessage> request, string body, JsonObject? result = null,
        HttpStatusCode expected = HttpStatusCode.OK)
    {
        await TvOpenScene.ShouldStillWaitAsync(request);
        var command = await TvPhoneAccessScene.ReceiveAsync(agent, PowerOff);
        command.GetProperty("body").GetRawText().Should().Be(body);
        await TvApp.ReplyAsync(agent, command, result);
        using var response = await TvSharedPc.Within(request);
        response.StatusCode.Should().Be(expected);
        return await TvApp.JsonAsync(response);
    }

    private static string Naming(string id) => $$"""{"tvId":"{{id}}"}""";

    private static async Task<(HttpStatusCode Status, string? Title, string? Type)> RefusalAsync(Task<HttpResponseMessage> request)
    {
        await Task.WhenAny(request, Task.Delay(TimeSpan.FromSeconds(5), Ct));
        request.IsCompleted.Should().BeTrue("the order went to the PC");
        using var response = await request;
        var body = await TvApp.JsonAsync(response);
        return (response.StatusCode, body.GetProperty("title").GetString(), body.GetProperty("type").GetString());
    }

    /// <summary>The answer of a route that does not serve a TV without a PC, which is what this one gave before.</summary>
    private static Task<(HttpStatusCode Status, string? Title, string? Type)> RefusalOfAKeyAsync(TvOpenScene scene, Guid tv) =>
        RefusalAsync(scene.App.PostAsync($"/api/v1/tv/keys?tvId={tv}", new { key = "HOME" }, scene.Bearer));

    private static async Task ShouldHaveSentNothingAsync(TvApp app)
    {
        await using var db = app.Db();
        (await db.CommandAudit.AnyAsync(a => a.Command == "tv.power-off", Ct)).Should().BeFalse("nothing was sent");
    }

    [Theory]
    [InlineData(null, "off")]
    [InlineData("already_off", "already_off")]
    public async Task TheLivingRoom_WhileThePcDrivesTheBedroom_IsNamed_AndTheBedroomGetsNothing(string? code, string outcome)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (scene, agent) = await ParkAsync(app, _named);
        await using var _ = agent;
        var livingRoom = scene.Other!.Value;

        var body = await TurnedOffAsync(
            agent, TurnOffAsync(scene, livingRoom), Naming(TvOpenScene.OtherTv), code is null ? null : TvApp.Failed(code));

        body.GetProperty("outcome").GetString().Should().Be(outcome);
        await scene.Phone.NothingElseReachedAsync(agent);
        (await TvRouteOwnership.ReadAsync(app, scene.Phone.Tv))!.AgentSlug.Should().Be(scene.Phone.Pc.Slug, "the PC stays on the bedroom");
        await using var db = app.Db();
        var row = await db.CommandAudit.SingleAsync(a => a.Command == "tv.power-off", Ct);
        (row.TvId, row.AgentId, row.Detail, row.Ok).Should().Be((livingRoom, scene.Phone.Pc.Slug, "POWER", code is null));
    }

    [Fact]
    public async Task APcThatTakesTheTv_WithoutTurningOffItsOwn_ServesTheLivingRoom_AlsoWithoutABody()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (scene, agent) = await ParkAsync(app, [.. TvPhoneAccessScene.Capable, Target]);
        await using var _ = agent;

        var request = scene.App.PostAsync($"/api/v1/tv/power/off?tvId={scene.Other!.Value}", bearer: scene.Bearer);

        var body = await TurnedOffAsync(agent, request, Naming(TvOpenScene.OtherTv));
        body.GetProperty("outcome").GetString().Should().Be("off");
    }

    [Fact]
    public async Task TheBedroom_WhichThePcDrives_IsNamedToo()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (scene, agent) = await ParkAsync(app, _named);
        await using var _ = agent;

        var body = await TurnedOffAsync(agent, TurnOffAsync(scene, scene.Phone.Tv), Naming(TvSharedPc.FoundTv));

        body.GetProperty("outcome").GetString().Should().Be("off");
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task AnAgentThatDoesNotTakeTheTv_IsNotAskedForTheLivingRoom_AndGetsNoIdForTheBedroom(bool readsThePower)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (scene, agent) = await ParkAsync(app, readsThePower ? [.. TvPhoneAccessScene.Capable, PowerOff] : TvPhoneAccessScene.Capable);
        await using var _ = agent;
        var livingRoom = scene.Other!.Value;

        var refusal = await RefusalAsync(TurnOffAsync(scene, livingRoom));

        refusal.Should().Be(await RefusalOfAKeyAsync(scene, livingRoom));
        refusal.Status.Should().Be(HttpStatusCode.UnprocessableEntity);
        await ShouldHaveSentNothingAsync(app);
        // The first order the PC gets is the one of the bedroom.
        var request = scene.App.PostAsync($"/api/v1/tv/power/off?tvId={scene.Phone.Tv}", bearer: scene.Bearer);
        var command = await TvPhoneAccessScene.ReceiveAsync(agent, readsThePower ? PowerOff : "tv.key.v2");
        command.GetProperty("body").TryGetProperty("tvId", out var named).Should().BeFalse($"it got {named}");
        await TvApp.ReplyAsync(agent, command);
        (await TvSharedPc.Within(request)).Dispose();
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

        var refusal = await RefusalAsync(TurnOffAsync(scene, livingRoom));

        refusal.Should().Be(await RefusalOfAKeyAsync(scene, livingRoom));
        refusal.Status.Should().Be(HttpStatusCode.UnprocessableEntity);
        await ShouldHaveSentNothingAsync(app);
    }

    [Fact]
    public async Task TheLivingRoom_IsTurnedOffOnlyByWhoHasItAndMayTurnItOff()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (scene, agent) = await ParkAsync(app, _named);
        await using var _ = agent;
        var livingRoom = scene.Other!.Value;
        var stranger = await app.NewGuestAsync("Vizinho", _permissions, 143);
        var member = await app.NewGuestAsync("Primo", _permissions, 142);
        await TvRouteOwnership.ShareAsync(app, livingRoom, member.UserId);
        var viewer = await TvSharedPc.PersonAsync(app, "Visita", 144);
        await TvRouteOwnership.ShareAsync(app, livingRoom, viewer.UserId);

        (await RefusalStatusAsync(TurnOffAsync(scene, livingRoom, stranger.Login.AccessToken))).Should().Be(HttpStatusCode.NotFound);
        (await RefusalStatusAsync(TurnOffAsync(scene, livingRoom, viewer.Login.AccessToken))).Should().Be(HttpStatusCode.Forbidden);
        await ShouldHaveSentNothingAsync(app);

        await TurnedOffAsync(agent, TurnOffAsync(scene, livingRoom, member.Login.AccessToken), Naming(TvOpenScene.OtherTv));
    }

    private static async Task<HttpStatusCode> RefusalStatusAsync(Task<HttpResponseMessage> request)
    {
        await Task.WhenAny(request, Task.Delay(TimeSpan.FromSeconds(5), Ct));
        request.IsCompleted.Should().BeTrue("the order went to the PC");
        using var response = await request;
        return response.StatusCode;
    }

    [Theory]
    [InlineData("tv_permission_needed")]
    [InlineData("tv_not_selected")]
    [InlineData("offline")]
    [InlineData("uncertain")]
    [InlineData("failed")]
    public async Task AFailureOfThePc_ArrivesWithItsCode(string code)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (scene, agent) = await ParkAsync(app, _named);
        await using var _ = agent;

        var body = await TurnedOffAsync(
            agent, TurnOffAsync(scene, scene.Other!.Value), Naming(TvOpenScene.OtherTv), TvApp.Failed(code), HttpStatusCode.BadGateway);

        body.GetProperty("agentError").GetString().Should().Be(code);
        body.GetProperty("type").GetString().Should().EndWith("command-failed");
    }

    [Fact]
    public async Task APcThatLeft_IsReconnectingAndThenOffline()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (scene, agent) = await ParkAsync(app, _named);
        var livingRoom = scene.Other!.Value;
        await agent.DisposeAsync();
        await TvApp.WaitUntilAsync(() => app.Presence.Get(scene.Phone.Pc.Slug)?.Connected == false, "the PC left");

        using (var reconnecting = await TvSharedPc.Within(TurnOffAsync(scene, livingRoom)))
        {
            reconnecting.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
            (await TvApp.JsonAsync(reconnecting)).GetProperty("reconnecting").GetBoolean().Should().BeTrue();
        }

        app.PassReconnectGrace();
        using var offline = await TvSharedPc.Within(TurnOffAsync(scene, livingRoom));
        offline.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        (await TvApp.JsonAsync(offline)).TryGetProperty("reconnecting", out _).Should().BeFalse();
    }
}
