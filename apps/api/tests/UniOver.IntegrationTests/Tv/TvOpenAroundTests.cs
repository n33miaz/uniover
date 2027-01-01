using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Messaging;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Contracts.Pairing;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.PhoneAccess;
using UniOver.Modules.Tv.Features.Siri;

namespace UniOver.IntegrationTests.Tv;

/// <summary>What the rest of the module says and does about a TV whose PC is on another one.</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvOpenAroundTests(PostgresFixture postgres)
{
    private const string OtherPhoneTv = "9a8b7c6d5e4f3021";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task TheDefaultTv_StaysTheDefault_AndTheConfigurationNamesNoPc_UntilItComesBack()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var house = await TvRouteOwnership.HouseTvAsync(app);
        await app.ExecuteSqlAsync($"UPDATE tv.tvs SET nearby_id = '{TvOpenScene.OtherTv}' WHERE id = '{house}'");
        var owner = new GuestSession(await TvRouteOwnership.AdministratorIdAsync(app), app.OwnerEmail, app.OwnerPassword, app.Login);
        var phone = new TvPhoneAccessScene(app, owner, await TvPhoneAccessScene.PhoneTvAsync(app, owner, "samsung", 'a'), app.Agent);
        await TvOpenScene.LinkAsync(phone);
        var scene = new TvOpenScene(phone, house);
        await using var agent = await phone.ConnectAsync();
        var name = (await ConfigAsync()).GetProperty("name").GetString();

        await scene.OpenAndSelectAsync(agent);

        var away = await ConfigAsync();
        away.GetProperty("agentSlug").ValueKind.Should().Be(JsonValueKind.Null);
        away.GetProperty("name").GetString().Should().Be(name);
        (await scene.ListedAsync(house)).GetProperty("isDefault").GetBoolean().Should().BeTrue();
        // What the PC says is about the TV it has now, also for the default kept in memory.
        await agent.SendTextAsync(agent.Envelope("tv.state.v1", TvApp.StateBody(app: "com.exemplo.video")));
        await TvApp.WaitUntilAsync(
            async () => (await scene.StateAsync(phone.Tv)).GetProperty("app").GetString() == "com.exemplo.video", "state");
        (await scene.StateAsync(house)).GetProperty("agentLinked").GetBoolean().Should().BeFalse();

        await scene.OpenAndSelectAsync(agent, house, TvOpenScene.OtherTv);
        (await ConfigAsync()).GetProperty("agentSlug").GetString().Should().Be(TvApp.AgentSlug);

        async Task<JsonElement> ConfigAsync()
        {
            using var response = await app.GetAsync("/api/v1/tv/config");
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            return await TvApp.JsonAsync(response);
        }
    }

    [Fact]
    public async Task ATvWaitingForItsPc_ComesBackOnTheNewAgentOfThatPc()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        await using (var before = await TvSharedPc.ConnectAsync(app, scene.Phone.Pc, TvSharedPc.Driving))
        {
            await scene.OpenAndSelectAsync(before);
        }

        var owner = scene.Phone.Owner.UserId;
        var next = await TvRouteOwnership.PcOfAsync(app, owner, "PC do Sogro 2");
        await using (var scope = app.Services.CreateAsyncScope())
        {
            await scope.ServiceProvider.GetRequiredService<IIntegrationEventHandler<AgentReplaced>>().HandleAsync(
                new(Guid.NewGuid(), app.Time.GetUtcNow(), scene.Phone.Pc.Id, scene.Phone.Pc.Slug, next.Id, next.Slug, owner), Ct);
        }

        await using var agent = await TvSharedPc.ConnectAsync(app, next, TvSharedPc.Driving);
        var open = scene.OpenAsync(scene.Other);
        await TvOpenScene.ShouldStillWaitAsync(open);
        // A new agent: which TV it drives is asked before it leaves that one.
        await TvSharedPc.AnswerSearchAsync(agent, controlled: true, kind: "samsung");
        await TvOpenScene.SelectedAsync(agent, open, TvOpenScene.OtherTv);

        (await TvRouteOwnership.ReadAsync(app, scene.Other!.Value))!.AgentSlug.Should().Be(next.Slug);
    }

    [Fact]
    public async Task ATvWaitingForItsPc_IsNotJoinedToTheTvThatHasIt()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, scene.Phone.Owner);
        await using var agent = await scene.Phone.ConnectAsync();

        await scene.OpenAndSelectAsync(agent);
        await TvJoinedTests.ShouldBeRefusedAsync(app, scene.Phone.Owner, scene.Other!.Value, scene.Phone.Tv, "not-the-same");
        await scene.OpenAndSelectAsync(agent, scene.Other, TvOpenScene.OtherTv);
        await TvJoinedTests.ShouldBeRefusedAsync(app, scene.Phone.Owner, scene.Phone.Tv, scene.Other.Value, "not-the-same");
        (await scene.ListedAsync(scene.Phone.Tv)).GetProperty("sameAs").ValueKind.Should().Be(JsonValueKind.Null);
    }

    [Fact]
    public async Task ATvOfAPcWaitingForIt_DoesNotTakeThePlaceOfOneOfThePhone()
    {
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions
        {
            Settings = new Dictionary<string, string?> { ["Modules:Tv:MaxTvsWithoutPcPerAccount"] = "1" },
        });
        var scene = await TvOpenScene.SetAsync(app);
        await using var agent = await scene.Phone.ConnectAsync();

        await scene.OpenAndSelectAsync(agent);

        await TvPhoneAccessScene.PhoneTvAsync(app, scene.Phone.Owner, "samsung", 'b');
    }

    [Fact]
    public async Task TwoTvsOfThePhone_TakeTurnsOnOnePc()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app, withOther: false);
        var second = scene.Phone with { Tv = await TvPhoneAccessScene.PhoneTvAsync(app, scene.Phone.Owner, "samsung", 'b') };
        await second.AddRowAsync(mayHold: true, nearbyId: OtherPhoneTv);
        await app.ExecuteSqlAsync("UPDATE tv.tv_phone_access SET proven_at = now()");
        await using var agent = await scene.Phone.ConnectAsync();

        await scene.OpenAndSelectAsync(agent);
        await scene.OpenAndSelectAsync(agent, second.Tv, OtherPhoneTv);
        await scene.OpenAndSelectAsync(agent);

        (await TvRouteOwnership.ReadAsync(app, second.Tv))!.AgentSlug.Should().BeNull();
        (await scene.ListedAsync(second.Tv)).GetProperty("away").GetBoolean().Should().BeTrue();
    }

    [Fact]
    public async Task AKeyOfTheTvOfThePhone_WorksAfterTheJoinThatTheListOffers()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app, TvSharedPc.FoundTv);
        var key = await AddKeyAsync(app, scene.Phone.Owner.UserId, scene.Phone.Tv);
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, scene.Phone.Owner);
        var into = (await scene.ListedAsync(scene.Phone.Tv)).GetProperty("sameAs").GetGuid();
        using (var joined = await app.SendAsync(
            HttpMethod.Patch, $"{TvRouteOwnership.TvsUrl}/{scene.Phone.Tv}", new { sameAs = into, nameFrom = scene.Phone.Tv }, scene.Bearer))
        {
            joined.StatusCode.Should().Be(HttpStatusCode.OK);
            (await TvApp.JsonAsync(joined)).GetProperty("name").GetString().Should().Be("Sala a");
        }

        await using var agent = await scene.Phone.ConnectAsync();
        await ShouldPressAsync(app, agent, key);
    }

    [Fact]
    public async Task AKey_FollowsItsTv_WhileThePcIsOnAnotherOne()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        var key = await AddKeyAsync(app, scene.Phone.Owner.UserId, scene.Phone.Tv);
        var ofOther = await AddKeyAsync(app, scene.Phone.Owner.UserId, scene.Other!.Value);
        await using var agent = await scene.Phone.ConnectAsync();

        await scene.OpenAndSelectAsync(agent);

        using (var away = await TriggerAsync(app, ofOther))
        {
            away.StatusCode.Should().Be(HttpStatusCode.UnprocessableEntity);
            (await TvApp.JsonAsync(away)).GetProperty("title").GetString().Should().Contain("outra TV");
        }

        await ShouldPressAsync(app, agent, key);
    }

    [Fact]
    public async Task ThePermissionOfThePhone_StaysValidForTheCheck_AfterAnOpenAndAfterTheWayBack()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        await using var agent = await scene.Phone.ConnectAsync();

        await scene.OpenAndSelectAsync(agent);
        await ShouldKeepThePermissionAsync(scene);

        await scene.OpenAndSelectAsync(agent, scene.Other, TvOpenScene.OtherTv);
        await ShouldKeepThePermissionAsync(scene);

        // The select is the next command: no drop was sent, and the permission is still the way to the PC.
        await scene.OpenAndSelectAsync(agent);
    }

    /// <summary>The check runs as after a request about the PC and as the safety net does.</summary>
    private static async Task ShouldKeepThePermissionAsync(TvOpenScene scene)
    {
        foreach (var slug in new[] { scene.Phone.Pc.Slug, null })
        {
            await using var scope = scene.App.Services.CreateAsyncScope();
            (await scope.ServiceProvider.GetRequiredService<PhoneAccessReconciler>().ReconcileAsync(slug, Ct)).Should().BeFalse();
        }

        var row = (await scene.Phone.RowsAsync()).Should().ContainSingle().Subject;
        (row.TvId, row.AgentSlug, row.NearbyId).Should().Be((scene.Phone.Tv, scene.Phone.Pc.Slug, TvSharedPc.FoundTv));
        row.ProvenAt.Should().NotBeNull();
        row.DropAt.Should().BeNull();
    }

    private static async Task<string> AddKeyAsync(TvApp app, Guid person, Guid tv)
    {
        var (secret, hash) = SiriSecrets.New();
        var now = app.Time.GetUtcNow();
        await using var db = app.Db();
        db.SiriTokens.Add(SiriToken.Create(person, tv, "iPhone", hash, ["volume_up"], now, now.AddDays(90)));
        await db.SaveChangesAsync(Ct);
        return secret;
    }

    private static async Task ShouldPressAsync(TvApp app, FakeAgent agent, string key)
    {
        var request = TriggerAsync(app, key);
        await TvOpenScene.ShouldStillWaitAsync(request);
        await TvApp.ReplyAsync(agent, await TvPhoneAccessScene.ReceiveAsync(agent, "tv.key.v2"));
        using var response = await TvSharedPc.Within(request);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    private static Task<HttpResponseMessage> TriggerAsync(TvApp app, string key)
    {
        var request = new HttpRequestMessage(HttpMethod.Post, "/api/v1/shortcuts/tv") { Content = JsonContent.Create(new { action = "volume_up" }) };
        request.Headers.Add("X-Atalho-Token", key);
        request.Headers.Add("X-Forwarded-For", TvApp.ClientIp);
        return app.Client.SendAsync(request, Ct);
    }
}
