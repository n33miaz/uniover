using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv.Domain;

namespace UniOver.IntegrationTests.Tv;

/// <summary>The owner takes the permission of the phone back from a PC (ADR 0062): stored first, and repeated until the PC confirms it.</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvPhoneAccessDropTests(PostgresFixture postgres)
{
    private const string DropType = "tv.access.drop.v2";
    private const string OtherTv = "b1b2c3d4e5f60718";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Drop_NamesEachDeliveryOfTheTv_AndErasesItsRow_AndOnlyThenAnotherDeliveryBegins()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await using var agent = await scene.ConnectAsync();
        var given = await scene.AddRowAsync(mayHold: true);
        app.Time.Advance(TimeSpan.FromSeconds(1));
        var again = await scene.AddRowAsync(mayHold: true);
        var others = await scene.AddRowAsync(mayHold: true, ofSomebodyElse: true);

        var request = scene.DropAsync();
        var drop = await TvPhoneAccessScene.ReceiveAsync(agent, DropType);
        TvPhoneAccessScene.ShouldName(drop, given);
        (await scene.RowsAsync()).Where(a => a.Id != others.Id).Should().HaveCount(2)
            .And.OnlyContain(a => a.DropAt != null, "it is stored before it is sent");
        var early = scene.BeginAsync();
        await TvSharedPc.AnswerSearchAsync(agent, controlled: true, kind: "samsung");
        await TvPhoneAccessScene.StatusAsync(early, "drop_pending");
        await TvApp.ReplyAsync(agent, drop);
        var second = await TvPhoneAccessScene.ReceiveAsync(agent, DropType);
        TvPhoneAccessScene.ShouldName(second, again);
        (await scene.RowsAsync()).Select(a => a.Id).Should().BeEquivalentTo([again.Id, others.Id]);
        await TvApp.ReplyAsync(agent, second);

        await TvPhoneAccessScene.StatusAsync(request, "ok");
        (await scene.RowsAsync()).Should().ContainSingle().Which.Should().Match<TvPhoneAccess>(a => a.Id == others.Id && a.DropAt == null);
        await scene.OpenAsync(agent);
        await scene.NothingElseReachedAsync(agent);
    }

    [Fact]
    public async Task Drop_WithThePcAway_IsPending_AndGoesAfterEachHello_UntilThePcConfirms()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await scene.AddRowAsync(mayHold: true);

        await TvPhoneAccessScene.StatusAsync(scene.DropAsync(), "pending");
        (await scene.RowsAsync()).Should().ContainSingle().Which.DropAt.Should().NotBeNull();

        await using (var agent = await scene.ConnectAsync())
        {
            await TvApp.ReplyAsync(agent, await TvPhoneAccessScene.ReceiveAsync(agent, DropType), TvApp.Failed("failed"));
            await scene.NothingElseReachedAsync(agent);
        }

        await TvApp.WaitUntilAsync(() => app.Presence.Get(scene.Pc.Slug)?.Connected == false, "the connection fell");
        await using (var agent = await scene.ConnectAsync())
        {
            await TvPhoneAccessScene.ReceiveAsync(agent, DropType);
        }

        await TvApp.WaitUntilAsync(() => app.Presence.Get(scene.Pc.Slug)?.Connected == false, "the connection fell again");
        (await scene.RowsAsync()).Should().ContainSingle("it fell before it confirmed");
        await using var back = await scene.ConnectAsync();
        await TvApp.ReplyAsync(back, await TvPhoneAccessScene.ReceiveAsync(back, DropType));
        await TvApp.WaitUntilAsync(async () => (await scene.RowsAsync()).Count == 0, "the confirmation");
        await scene.NothingElseReachedAsync(back);
    }

    [Fact]
    public async Task ACopyOfADrop_NeverFollowsTheOneThatWasConfirmed_SoItCannotEraseANewerPermission()
    {
        var counter = new CommandCounter();
        await using var app = await TvApp.StartAsync(postgres, new() { ConfigureServices = counter.Watch });
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await using var agent = await scene.ConnectAsync();
        await scene.AddRowAsync(mayHold: true);

        var first = scene.DropAsync();
        var drop = await TvPhoneAccessScene.ReceiveAsync(agent, DropType);
        counter.Enabled = true;
        Task<HttpResponseMessage>[] copies = [scene.DropAsync(), scene.DropAsync()];
        // A copy that reaches the server after the rows are gone finds nothing to drop: both must have stored their order before
        // the PC answers. Each reads the rows and then marks them.
        await TvApp.WaitUntilAsync(() => counter.CountOf("tv_phone_access") >= 4, "the two copies at their turn");
        counter.Enabled = false;
        // Another hello asks for the pending drop too.
        await agent.SendHelloAsync("2.0.1", TvPhoneAccessScene.Capable);
        await TvApp.WaitUntilAsync(() => app.Presence.Get(scene.Pc.Slug)?.AgentVersion == "2.0.1", "the second hello");
        // The search is the next thing that the PC gets: no copy went out while the first one waits.
        await scene.NothingElseReachedAsync(agent);
        await TvApp.ReplyAsync(agent, drop);

        await TvPhoneAccessScene.StatusAsync(first, "ok");
        foreach (var copy in copies)
        {
            await TvPhoneAccessScene.StatusAsync(copy, "ok");
        }

        var transfer = await scene.OpenAsync(agent);
        var put = scene.PutAsync(transfer);
        await TvApp.ReplyAsync(agent, await TvPhoneAccessScene.ReceiveAsync(agent, "tv.access.put.v1"));
        await TvPhoneAccessScene.StatusAsync(put, "ok");
        await scene.NothingElseReachedAsync(agent);
        (await scene.RowsAsync()).Should().ContainSingle().Which.Should().Match<TvPhoneAccess>(a => a.ProvenAt != null && a.DropAt == null);
    }

    [Fact]
    public async Task Drop_ThatThePcDoesNotAnswer_IsPending()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await using var agent = await scene.ConnectAsync();
        await scene.AddRowAsync(mayHold: true);

        var request = scene.DropAsync();
        await TvPhoneAccessScene.ReceiveAsync(agent, DropType);

        using var response = await app.AdvanceWhilePendingAsync(request);
        (await TvApp.JsonAsync(response)).GetProperty("status").GetString().Should().Be("pending");
        (await scene.RowsAsync()).Should().ContainSingle().Which.DropAt.Should().NotBeNull();
    }

    [Fact]
    public async Task Drop_OnAPcThatNoLongerAnnouncesIt_IsPending_AndNothingIsSent()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await scene.AddRowAsync(mayHold: true);
        await using var agent = await TvSharedPc.ConnectAsync(app, scene.Pc, TvPhoneAccessScene.OfTheFormerAgent);

        await TvPhoneAccessScene.StatusAsync(scene.DropAsync(), "pending");

        await scene.NothingElseReachedAsync(agent);
    }

    [Fact]
    public async Task Drop_OfAnOpenDelivery_CancelsItOnThePc_AndItsPutIsExpired()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await using var agent = await scene.ConnectAsync();
        var transfer = await scene.OpenAsync(agent);

        var request = scene.DropAsync();
        await TvApp.ReplyAsync(agent, await TvPhoneAccessScene.ReceiveAsync(agent, DropType));

        await TvPhoneAccessScene.StatusAsync(request, "ok");
        await TvPhoneAccessScene.StatusAsync(scene.PutAsync(transfer), "expired");
        await scene.NothingElseReachedAsync(agent);
    }

    [Fact]
    public async Task OnlyTheOwnerOfTheTv_TakesItBack_AlsoFromAPcThatNoLongerReachesThem()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await TvPhoneAccessScene.ShouldBeNotFoundAsync(scene.DropAsync());
        var member = await TvSharedPc.PersonAsync(app, "Primo", 141);
        await TvRouteOwnership.ShareAsync(app, scene.Tv, member.UserId);
        await TvSharedPc.ShareAsync(app, scene.Pc, member.UserId);
        await scene.AddRowAsync(mayHold: true);

        await TvPhoneAccessScene.ShouldBeNotFoundAsync(scene.DropAsync(bearer: member.Login.AccessToken));
        await TvPhoneAccessScene.ShouldBeNotFoundAsync(scene.DropAsync(TvSharedPc.UnknownPc));
        (await scene.RowsAsync()).Should().ContainSingle().Which.DropAt.Should().BeNull();

        var theirs = scene with { Owner = member, Tv = await TvPhoneAccessScene.PhoneTvAsync(app, member, "samsung", 'c') };
        await theirs.AddRowAsync(mayHold: true, nearbyId: OtherTv);
        await TvSharedPc.EndShareAsync(app, scene.Pc, member.UserId);
        await TvPhoneAccessScene.StatusAsync(theirs.DropAsync(), "pending");
    }

    [Fact]
    public async Task ADrop_LeavesIdsAndOutcomes_InTheLogAndTheTrail_AndNothingElse()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await scene.AddRowAsync(mayHold: true);
        await TvPhoneAccessScene.StatusAsync(scene.DropAsync(), "pending");
        await using var agent = await scene.ConnectAsync();
        await TvApp.ReplyAsync(agent, await TvPhoneAccessScene.ReceiveAsync(agent, DropType));
        await TvApp.WaitUntilAsync(async () => (await scene.RowsAsync()).Count == 0, "the confirmation");

        await using var db = app.Db();
        var trail = new List<CommandAuditEntry>();
        await TvApp.WaitUntilAsync(async () =>
        {
            trail = await db.CommandAudit.AsNoTracking().Where(a => a.Command == TvCommandNames.AccessDrop)
                .OrderBy(a => a.OccurredAt).ThenBy(a => a.Id).ToListAsync(Ct);
            return trail.Count == 2;
        }, "the trail");
        trail.Select(a => (a.UserId, a.TvId, a.AgentId, a.Detail, a.Ok, a.ErrorCode)).Should().Equal(
            (scene.Owner.UserId, scene.Tv, scene.Pc.Slug, null, false, "pending"),
            (scene.Owner.UserId, scene.Tv, scene.Pc.Slug, null, true, null));
        app.Logs.Lines.Should().ContainSingle(line => line.Contains(DropType, StringComparison.Ordinal) && line.Contains(scene.Pc.Slug, StringComparison.Ordinal));
        app.Logs.Lines.Concat(app.Logs.Scopes).Should().NotContain(line => line.Contains(TvSharedPc.FoundTv, StringComparison.Ordinal));
    }
}
