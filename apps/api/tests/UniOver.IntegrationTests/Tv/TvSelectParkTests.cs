using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Messaging;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Contracts;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Features.Nearby;
using UniOver.Modules.Tv.Ports;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// The PC of a TV (<c>scene.Other</c>) is given another one in the search. The record of the former TV leaves the PC before the order
/// does, and takes it back only when the PC surely stayed.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TvSelectParkTests(PostgresFixture postgres)
{
    /// <summary>The TV chosen in the search, which has no record.</summary>
    private const string Chosen = "1111222233334444";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static Task<HttpResponseMessage> ChooseAsync(TvOpenScene scene, string tvId = Chosen) =>
        scene.App.PostAsync(TvSharedPc.SelectUrl, new { agentSlug = scene.Phone.Pc.Slug, tvId }, scene.Bearer);

    private static async Task ChosenAsync(
        TvOpenScene scene, FakeAgent agent, string tvId = Chosen, string expected = "ok", JsonObject? result = null) =>
        await TvOpenScene.SelectedAsync(agent, ChooseAsync(scene, tvId), tvId, expected, result);

    private static async Task LoseTheAnswerAsync(TvOpenScene scene, FakeAgent agent, string tvId = Chosen)
    {
        var choice = ChooseAsync(scene, tvId);
        await TvPhoneAccessScene.ReceiveAsync(agent, "tv.select.v1");
        await scene.ShouldFailInTimeAsync(choice);
    }

    private static async Task<int> RemovalsAsync(TvApp app)
    {
        await using var db = app.Db();
        return await db.Set<OutboxMessage>().CountAsync(m => m.Type == TvDirectAccessRemoved.EventType, Ct);
    }

    private static Task<HttpResponseMessage> AskPermissionAsync(TvOpenScene scene, Guid tv, string bearer) =>
        scene.App.PostAsync($"/api/v1/tv/permission/request?tvId={tv}", new { }, bearer);

    private static Task<FakeAgent> ConnectAsync(TvOpenScene scene) =>
        TvSharedPc.ConnectAsync(
            scene.App, scene.Phone.Pc, "tv.remote", "tv.kind.samsung", "tv.discovery.v1", "tv.select.v1", "tv.permission.v1", "tv.target.v1");

    /// <summary>The PC answers the permission request, which names the TV it is for.</summary>
    private static async Task PermissionAsync(TvOpenScene scene, FakeAgent agent, Guid tv, string expectedId)
    {
        var asked = AskPermissionAsync(scene, tv, scene.Bearer);
        await TvOpenScene.ShouldStillWaitAsync(asked);
        var command = await TvPhoneAccessScene.ReceiveAsync(agent, "tv.permission.request.v1");
        command.GetProperty("body").GetProperty("tvId").GetString().Should().Be(expectedId);
        await TvApp.ReplyAsync(agent, command);
        (await TvSharedPc.Within(asked)).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Theory]
    [InlineData("confirmed")]
    [InlineData("lost")]
    public async Task AfterAnotherTvIsChosen_AKeyOfAMemberOfTheFormerTv_NeverReachesThePc(string answer)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        var member = await scene.MemberOfOtherAsync();
        await using var agent = await scene.Phone.ConnectAsync();

        await (answer == "confirmed" ? ChosenAsync(scene, agent) : LoseTheAnswerAsync(scene, agent));

        await scene.ShouldRefuseTheKeyAsync(scene.Other!.Value, member.Login.AccessToken);
        await scene.Phone.NothingElseReachedAsync(agent);
        await scene.ShouldBeParkedAsync();
    }

    /// <summary>
    /// A PC with a TV is refused to who it is only shared with. A TV registered on it after that check, and before the order, keeps it:
    /// the order does not leave.
    /// </summary>
    [Fact]
    public async Task OnASharedPc_ThatHasATv_NothingIsSent_AlsoWhenTheTvCameAfterTheCheck()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        var member = await scene.MemberOfOtherAsync();
        var friend = await TvSharedPc.PersonAsync(app, "Vizinha", 146);
        await TvSharedPc.ShareAsync(app, scene.Phone.Pc, friend.UserId);
        await using var agent = await scene.Phone.ConnectAsync();

        await TvSharedPc.ShouldBeInUseAsync(TvSharedPc.SelectAsync(app, scene.Phone.Pc.Slug, friend.Login.AccessToken));
        await using (var scope = app.Services.CreateAsyncScope())
        {
            var choice = scope.ServiceProvider.GetRequiredService<SelectNearbyTvHandler>().SelectAsync(
                new TvCommandOrigin(friend.UserId, new ClientInfo("203.0.113.9", "teste/1.0")), scene.Phone.Pc.Slug, Chosen, Ct);
            (await Task.WhenAny(choice, Task.Delay(TimeSpan.FromSeconds(5), Ct))).Should().BeSameAs(choice, "the PC must not be asked");
            (await choice).Status.Should().Be("failed");
        }

        await scene.ShouldBeUnchangedAsync();
        (await RemovalsAsync(app)).Should().Be(0);
        await scene.PressAsync(agent, scene.Other!.Value, member.Login.AccessToken);
    }

    [Fact]
    public async Task BeforeThePcAnswers_TheFormerTvIsAlreadyParked_AndItsAccessIsRemovedOnce()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        await using var agent = await scene.Phone.ConnectAsync();

        var choice = ChooseAsync(scene);
        var select = await TvPhoneAccessScene.ReceiveAsync(agent, "tv.select.v1");

        // What a process that stops now leaves behind.
        await scene.ShouldBeParkedAsync();
        (await RemovalsAsync(app)).Should().Be(1);
        await TvApp.ReplyAsync(agent, select);
        await TvPhoneAccessScene.StatusAsync(choice, "ok");
        (await RemovalsAsync(app)).Should().Be(1);
    }

    [Theory]
    [InlineData("tv_not_found", true)]
    [InlineData("select_failed", false)]
    [InlineData("agent_stopping", false)]
    [InlineData("agent_stalled", false)]
    [InlineData("invalid_message", false)]
    public async Task ARefusalOfThePc_GivesItBackOnlyWhenItProvesThatThePcStayed(string code, bool stayed)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        var member = await scene.MemberOfOtherAsync();
        await using var agent = await scene.Phone.ConnectAsync();

        await ChosenAsync(scene, agent, expected: stayed ? "not_found" : "failed", result: TvApp.Failed(code));

        if (stayed)
        {
            await scene.ShouldBeUnchangedAsync();
            await scene.PressAsync(agent, scene.Other!.Value, member.Login.AccessToken);
        }
        else
        {
            await scene.ShouldBeParkedAsync();
        }
    }

    [Theory]
    [InlineData(TvSendStatus.AgentOffline, "agent_stalled", true)]
    [InlineData(TvSendStatus.InvalidMessage, "invalid_message", true)]
    [InlineData(TvSendStatus.AgentOffline, "agent_offline", false)]
    [InlineData(TvSendStatus.AgentTimeout, "agent_timeout", false)]
    public async Task AnOutcomeOfTheGateway_GivesThePcBackOnlyWhenTheOrderNeverLeft(TvSendStatus status, string code, bool stayed)
    {
        var outcome = TvSendOutcome.Failed(status, code);
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions
        {
            ConfigureServices = services => services.AddSingleton<ITvCommandSender>(_ => new FixedSender(outcome)),
        });
        var scene = await TvOpenScene.SetAsync(app);
        await using var agent = await scene.Phone.ConnectAsync();

        await TvPhoneAccessScene.StatusAsync(ChooseAsync(scene), "failed");

        await (stayed ? scene.ShouldBeUnchangedAsync() : scene.ShouldBeParkedAsync());
    }

    [Theory]
    [InlineData(true, "confirmed")]
    [InlineData(true, "lost")]
    [InlineData(false, "confirmed")]
    public async Task ChoosingTheTvThatThePcAlreadyHas_NeverPutsItAway(bool known, string answer)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app, known ? TvOpenScene.OtherTv : null);
        var member = await scene.MemberOfOtherAsync();
        await using var agent = await scene.Phone.ConnectAsync();
        if (!known)
        {
            await SearchAsync(scene, agent, TvOpenScene.OtherTv);
        }

        var choice = ChooseAsync(scene, TvOpenScene.OtherTv);
        var select = await TvPhoneAccessScene.ReceiveAsync(agent, "tv.select.v1");
        await scene.ShouldBeUnchangedAsync();
        if (answer == "confirmed")
        {
            await TvApp.ReplyAsync(agent, select);
            await TvPhoneAccessScene.StatusAsync(choice, "ok");
        }
        else
        {
            await scene.ShouldFailInTimeAsync(choice);
        }

        await scene.ShouldBeUnchangedAsync();
        (await RemovalsAsync(app)).Should().Be(0);
        await scene.PressAsync(agent, scene.Other!.Value, member.Login.AccessToken);
    }

    [Fact]
    public async Task AFormerTvWithNoKnownId_IsPutAwayToo_AndComesBackWhenThePcStayed()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app, otherId: null);
        var member = await scene.MemberOfOtherAsync();
        await using var agent = await scene.Phone.ConnectAsync();

        await ChosenAsync(scene, agent, expected: "not_found", result: TvApp.Failed("tv_not_found"));
        await scene.ShouldBeUnchangedAsync(otherId: null);

        await ChosenAsync(scene, agent);
        await scene.ShouldRefuseTheKeyAsync(scene.Other!.Value, member.Login.AccessToken);
    }

    [Fact]
    public async Task AfterALostAnswer_TheConfirmedIdOfTheFormerTv_GivesItThePcBack_WithItsMembers()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        var member = await scene.MemberOfOtherAsync();
        await using var agent = await scene.Phone.ConnectAsync();
        await LoseTheAnswerAsync(scene, agent);

        await ChosenAsync(scene, agent, TvOpenScene.OtherTv);

        await scene.ShouldBeUnchangedAsync();
        await scene.PressAsync(agent, scene.Other!.Value, member.Login.AccessToken);
    }

    [Fact]
    public async Task TheChosenTv_IsRegisteredOnThePc_AndTheFormerOneStillOpensAgain()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        var member = await scene.MemberOfOtherAsync();
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, scene.Phone.Owner);
        await using var agent = await scene.Phone.ConnectAsync();
        await ChosenAsync(scene, agent);

        using (var created = await TvSharedPc.CreateAsync(app, scene.Phone.Pc.Slug, scene.Bearer))
        {
            created.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        var added = (await TvRouteOwnership.ReadAsync(app, await TvSharedPc.TvOnAsync(app, scene.Phone.Pc.Slug)))!;
        added.Id.Should().NotBe(scene.Other!.Value);
        added.NearbyId.Should().Be(Chosen);
        await scene.PressAsync(agent, added.Id, scene.Bearer);
        await scene.ShouldRefuseTheKeyAsync(scene.Other.Value, member.Login.AccessToken);

        await scene.OpenAndSelectAsync(agent, scene.Other, TvOpenScene.OtherTv);
        await scene.PressAsync(agent, scene.Other.Value, member.Login.AccessToken);
    }

    /// <summary>The owner goes on with the record the PC had, which becomes the one of the chosen TV, as the app does after a swap.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task TheOwnerWhoChose_ReplacesTheTvOfThePc_OnTheSameRecord_AlsoAfterALostAnswer(bool lostFirst)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        var other = scene.Other!.Value;
        var member = await scene.MemberOfOtherAsync();
        await using var agent = await ConnectAsync(scene);
        if (lostFirst)
        {
            await LoseTheAnswerAsync(scene, agent);
            await RefusedAsync(scene.Bearer, "nobody knows which TV the PC has");
        }

        await ChosenAsync(scene, agent);
        await RefusedAsync(member.Login.AccessToken, "only who chose replaces the TV");

        await PermissionAsync(scene, agent, other, Chosen);

        var tv = (await TvRouteOwnership.ReadAsync(app, other))!;
        (tv.AgentSlug, tv.NearbyId, tv.OwnerId, tv.ParkedOn).Should().Be((scene.Phone.Pc.Slug, Chosen, null, null));

        async Task RefusedAsync(string bearer, string why)
        {
            using var refused = await TvSharedPc.Within(AskPermissionAsync(scene, other, bearer));
            refused.StatusCode.Should().Be(HttpStatusCode.UnprocessableEntity, why);
        }
    }

    [Fact]
    public async Task AfterTheChosenTvIsRegistered_TheFormerRecordNoLongerTakesThePc()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, scene.Phone.Owner);
        await using var agent = await ConnectAsync(scene);
        await ChosenAsync(scene, agent);
        (await TvSharedPc.CreateAsync(app, scene.Phone.Pc.Slug, scene.Bearer)).StatusCode.Should().Be(HttpStatusCode.OK);
        var added = await TvSharedPc.TvOnAsync(app, scene.Phone.Pc.Slug);

        await RefusedAsync();
        // Not even when the new record goes away: what the owner chose was given to it.
        await app.ExecuteSqlAsync($"DELETE FROM tv.tvs WHERE id = '{added}'");
        await RefusedAsync();
        await scene.ShouldBeParkedAsync();

        async Task RefusedAsync()
        {
            using var refused = await TvSharedPc.Within(AskPermissionAsync(scene, scene.Other!.Value, scene.Bearer));
            refused.StatusCode.Should().Be(HttpStatusCode.UnprocessableEntity);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task APcWhoseTvIsInDoubt_StaysHeldForWhoChose(bool anEarlierChoiceWasRefused)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        var friend = await TvSharedPc.PersonAsync(app, "Vizinha", 147);
        await TvSharedPc.ShareAsync(app, scene.Phone.Pc, friend.UserId);
        // It says nothing about a TV of its own, so only the hold tells that it is not free.
        await using var agent = await TvSharedPc.ConnectAsync(app, scene.Phone.Pc, TvSharedPc.Free);

        if (anEarlierChoiceWasRefused)
        {
            var first = ChooseAsync(scene, "5555666677778888");
            var refused = await TvPhoneAccessScene.ReceiveAsync(agent, "tv.select.v1");
            var second = ChooseAsync(scene);
            await TvPhoneAccessScene.ReceiveAsync(agent, "tv.select.v1");
            await TvApp.ReplyAsync(agent, refused, TvApp.Failed("tv_not_found"));
            await TvPhoneAccessScene.StatusAsync(first, "not_found");
            await scene.ShouldBeParkedAsync();
            await InUseAsync();
            await scene.ShouldFailInTimeAsync(second);
        }
        else
        {
            await LoseTheAnswerAsync(scene, agent);
        }

        await InUseAsync();

        Task InUseAsync() => TvSharedPc.ShouldBeInUseAsync(TvSharedPc.SelectAsync(app, scene.Phone.Pc.Slug, friend.Login.AccessToken));
    }

    private static async Task SearchAsync(TvOpenScene scene, FakeAgent agent, string controlled)
    {
        var search = TvSharedPc.SearchAsync(scene.App, scene.Phone.Pc.Slug, scene.Bearer);
        var command = await TvPhoneAccessScene.ReceiveAsync(agent, "tv.discover.v1");
        await agent.SendTextAsync(agent.Envelope(
            "tv.discovery.v1",
            new JsonObject
            {
                ["requestId"] = command.GetProperty("body").GetProperty("requestId").GetGuid(),
                ["tvs"] = new JsonArray(new JsonObject { ["id"] = controlled, ["kind"] = "samsung", ["name"] = "Sala", ["controlled"] = true }),
                ["at"] = "2026-12-31T12:00:00Z",
            },
            command.GetProperty("id").GetGuid()));
        await TvApp.ReplyAsync(agent, command);
        (await search).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    private sealed class FixedSender(TvSendOutcome outcome) : ITvCommandSender
    {
        public Task<TvSendOutcome> RequestAsync(string agentId, TvMessage message, TimeSpan timeout, CancellationToken cancellationToken) =>
            Task.FromResult(outcome);

        public Task<TvSendOutcome> PostAsync(string agentId, TvMessage message, CancellationToken cancellationToken) => Task.FromResult(outcome);
    }
}
