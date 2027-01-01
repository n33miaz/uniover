using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Messaging;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Contracts.Pairing;
using UniOver.Modules.Tv.Domain;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// Nobody asks for it, and the PC still has to drop the permission: who gave it lost the TV, the PC or the account (ADR 0062). What
/// erases or replaces a TV or a PC keeps knowing which PC has it.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TvPhoneAccessLossTests(PostgresFixture postgres)
{
    private const string DropType = "tv.access.drop.v1";
    private const string OtherTv = "b1b2c3d4e5f60718";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData("sharing", false)]
    [InlineData("tv", false)]
    [InlineData("sharing", true)]
    public async Task WhoGaveIt_LosesThePcOrTheTv_AndThePcDropsIt_WithNobodyAsking(string lost, bool whileAway)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        var member = await TvSharedPc.PersonAsync(app, "Primo", 141);
        await TvSharedPc.ShareAsync(app, scene.Pc, member.UserId);
        var theirs = scene with { Owner = member, Tv = await TvPhoneAccessScene.PhoneTvAsync(app, member, "samsung", 'c') };
        await theirs.AddRowAsync(mayHold: true);
        var kept = await scene.AddRowAsync(mayHold: true, nearbyId: OtherTv);
        FakeAgent? agent = null;
        if (!whileAway)
        {
            agent = await scene.ConnectAsync();
            await scene.NothingElseReachedAsync(agent);
        }

        await LoseAsync(app, theirs, lost);

        JsonElement drop;
        if (agent is null)
        {
            agent = await scene.ConnectAsync();
            drop = await TvPhoneAccessScene.ReceiveAsync(agent, DropType);
        }
        else
        {
            drop = await app.AdvanceWhilePendingAsync(TvApp.NextCommandAsync(agent));
            drop.GetProperty("type").GetString().Should().Be(DropType);
        }

        await using (agent)
        {
            drop.GetProperty("body").GetProperty("tvId").GetString().Should().Be(TvSharedPc.FoundTv);
            await TvApp.ReplyAsync(agent, drop);
            await TvApp.WaitUntilAsync(async () => (await scene.RowsAsync()).Count == 1, "the confirmation");
            (await scene.RowsAsync()).Single().Should().Match<TvPhoneAccess>(a => a.Id == kept.Id && a.DropAt == null, "its giver lost nothing");
        }
    }

    [Fact]
    public async Task ARemovedAccount_LosesWhatItGave_AlsoOnAPcAndATvThatAreStillItsOwn()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await scene.AddRowAsync(mayHold: true);
        await using (var identity = app.Identity())
        {
            await identity.Users.Where(u => u.Id == scene.Owner.UserId)
                .ExecuteUpdateAsync(set => set.SetProperty(u => u.DisabledAt, app.Time.GetUtcNow()), Ct);
        }

        await using var agent = await scene.ConnectAsync();

        await TvPhoneAccessScene.ReceiveAsync(agent, DropType);
    }

    [Fact]
    public async Task TheTimer_ErasesTheAbandonedDeliveries_AndRestsWhileNoPcTakesTheseMessages()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await using (var agent = await scene.ConnectAsync())
        {
            await scene.NothingElseReachedAsync(agent);
            await scene.AddRowAsync(mayHold: false);
            await app.ExecuteSqlAsync("UPDATE tv.tv_phone_access SET begun_at = begun_at - interval '11 minutes'");
            var held = await scene.AddRowAsync(mayHold: true);
            // The table may have been seen empty after the hello: a delivery is what tells the timer that it is not.
            await scene.OpenAsync(agent);
            await scene.AddRowAsync(mayHold: false, nearbyId: OtherTv);
            await app.ExecuteSqlAsync($"UPDATE tv.tv_phone_access SET begun_at = begun_at - interval '11 minutes' WHERE nearby_id = '{OtherTv}'");

            await app.AdvanceUntilAsync(async () => (await scene.RowsAsync()).All(a => a.NearbyId != OtherTv), "the timer");
            (await scene.RowsAsync()).Should().HaveCount(2, "one is held and the other is still open").And.Contain(a => a.Id == held.Id);
        }

        await TvApp.WaitUntilAsync(() => app.Presence.Get(scene.Pc.Slug)?.Connected == false, "the connection fell");
        await scene.AddRowAsync(mayHold: false, nearbyId: OtherTv);
        await app.ExecuteSqlAsync("UPDATE tv.tv_phone_access SET begun_at = begun_at - interval '11 minutes'");
        for (var i = 0; i < 4; i++)
        {
            app.Time.Advance(TimeSpan.FromMinutes(1));
            await Task.Delay(50, Ct);
        }

        (await scene.RowsAsync()).Should().HaveCount(3);
        await using var back = await scene.ConnectAsync();
        await TvApp.WaitUntilAsync(async () => (await scene.RowsAsync()).Count == 1, "the hello");
    }

    [Fact]
    public async Task ATvThatIsDeleted_LeavesTheDrop_WhichGoesAtOnceToAPcThatIsHere()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await using var agent = await scene.ConnectAsync();
        await scene.AddRowAsync(mayHold: true);

        await DeleteTvAsync(scene);

        (await TvRouteOwnership.ReadAsync(app, scene.Tv)).Should().BeNull();
        var drop = await TvPhoneAccessScene.ReceiveAsync(agent, DropType);
        (await scene.RowsAsync()).Should().ContainSingle().Which.DropAt.Should().NotBeNull();
        await TvApp.ReplyAsync(agent, drop);
        await TvApp.WaitUntilAsync(async () => (await scene.RowsAsync()).Count == 0, "the confirmation");
    }

    [Fact]
    public async Task ATvThatIsDeletedWithThePcAway_StillHasTheDropSentWhenItComesBack()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        var row = await scene.AddRowAsync(mayHold: true);

        await DeleteTvAsync(scene);

        (await scene.RowsAsync()).Should().ContainSingle().Which.Should().Match<TvPhoneAccess>(a => a.Id == row.Id && a.DropAt != null);
        await using var agent = await scene.ConnectAsync();
        await TvPhoneAccessScene.ReceiveAsync(agent, DropType);
    }

    [Fact]
    public async Task AJoin_TakesTheRowsToTheTvThatStays_AndTheDailyErasingTakesTheOnesThatCameLater()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, from, into) = await TvJoinedTests.TwoRecordsAsync(app);
        var pc = await TvRouteOwnership.PcOfAsync(app, owner.UserId, "PC do Quarto");
        var scene = new TvPhoneAccessScene(app, owner, from, pc);
        var held = await scene.AddRowAsync(mayHold: true);
        var dropping = await scene.AddRowAsync(mayHold: true, dropping: true, nearbyId: OtherTv);

        await TvJoinedTests.JoinAsync(app, owner, from, into);

        (await scene.RowsAsync()).Should().HaveCount(2).And.OnlyContain(a => a.TvId == into)
            .And.Contain(a => a.Id == held.Id && a.DropAt == null).And.Contain(a => a.Id == dropping.Id && a.DropAt != null);

        var late = await scene.AddRowAsync(mayHold: true, nearbyId: "c1b2c3d4e5f60718");
        await TvJoinedTests.PassAsync(app, "15 days");
        await TvJoinOldAppTests.AnswerAsync(app, owner, into, ok: true);
        await TvJoinOldAppTests.PurgeAsync(app);

        (await TvRouteOwnership.ReadAsync(app, from)).Should().BeNull();
        (await scene.RowsAsync()).Should().HaveCount(3).And.OnlyContain(a => a.TvId == into)
            .And.Contain(a => a.Id == late.Id && a.DropAt == null, "the TV is the same and nobody lost it");
    }

    [Fact]
    public async Task ThePcWithANewAgent_HasToDropWhatTheFormerOneGot_AlsoWhenTheEventComesTwice()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        var held = await scene.AddRowAsync(mayHold: true);
        var next = scene with { Pc = await TvRouteOwnership.PcOfAsync(app, scene.Owner.UserId, "PC do Sogro 2") };
        var untouched = await next.AddRowAsync(mayHold: true, nearbyId: OtherTv);
        var replaced = new AgentReplaced(
            Guid.NewGuid(), app.Time.GetUtcNow(), scene.Pc.Id, scene.Pc.Slug, next.Pc.Id, next.Pc.Slug, scene.Owner.UserId);

        for (var i = 0; i < 2; i++)
        {
            await using var scope = app.Services.CreateAsyncScope();
            await scope.ServiceProvider.GetRequiredService<IIntegrationEventHandler<AgentReplaced>>().HandleAsync(replaced, Ct);
        }

        (await scene.RowsAsync()).Should().HaveCount(2).And.OnlyContain(a => a.AgentSlug == next.Pc.Slug)
            .And.Contain(a => a.Id == held.Id && a.DropAt != null).And.Contain(a => a.Id == untouched.Id && a.DropAt == null);
        await using var agent = await next.ConnectAsync();
        (await TvPhoneAccessScene.ReceiveAsync(agent, DropType)).GetProperty("body").GetProperty("tvId").GetString().Should().Be(TvSharedPc.FoundTv);
    }

    [Fact]
    public async Task ADropAskedOnAnotherInstance_IsSentByTheOneWithTheConnection_Once()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await scene.AddRowAsync(mayHold: true);
        await using var agent = await scene.ConnectAsync();
        await scene.NothingElseReachedAsync(agent);
        await using var other = app.SecondInstance();
        using var client = other.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost") });

        using (var asked = await app.SendAsync(
            HttpMethod.Delete, $"{scene.BeginUrl}/{scene.Pc.Slug}", bearer: scene.Owner.Login.AccessToken, client: client))
        {
            asked.StatusCode.Should().Be(HttpStatusCode.OK);
            (await TvApp.JsonAsync(asked)).GetProperty("status").GetString().Should().Be("pending");
        }

        var drop = await app.AdvanceWhilePendingAsync(TvApp.NextCommandAsync(agent));
        drop.GetProperty("type").GetString().Should().Be(DropType);
        await TvApp.ReplyAsync(agent, drop);
        await TvApp.WaitUntilAsync(async () => (await scene.RowsAsync()).Count == 0, "the confirmation");
        await scene.NothingElseReachedAsync(agent);
    }

    private static async Task LoseAsync(TvApp app, TvPhoneAccessScene theirs, string lost)
    {
        if (lost == "sharing")
        {
            await TvSharedPc.EndShareAsync(app, theirs.Pc, theirs.Owner.UserId);
            return;
        }

        await using var db = app.Db();
        await db.Tvs.Where(t => t.Id == theirs.Tv).ExecuteDeleteAsync(Ct);
    }

    private static async Task DeleteTvAsync(TvPhoneAccessScene scene)
    {
        await TvRouteOwnership.ConfirmWithPasswordAsync(scene.App, scene.Owner);
        using var deleted = await scene.App.SendAsync(
            HttpMethod.Delete, $"{TvRouteOwnership.TvsUrl}/{scene.Tv}", bearer: scene.Owner.Login.AccessToken);
        deleted.IsSuccessStatusCode.Should().BeTrue();
    }
}
