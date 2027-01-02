using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv.Domain;

namespace UniOver.IntegrationTests.Tv;

/// <summary>The sealed permission goes to the PC once, on the connection of its delivery, and leaves no trace on the way (ADR 0062).</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvPhoneAccessPutTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Put_ThatThePcConfirms_StoresTheLink_AndReplacesTheFormerOne()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await scene.AddRowAsync(mayHold: true);
        await using var agent = await scene.ConnectAsync();
        var transfer = await scene.OpenAsync(agent);

        var request = scene.PutAsync(transfer);
        var put = await TvPhoneAccessScene.ReceiveAsync(agent, "tv.access.put.v1");
        (await scene.RowsAsync()).Should().Contain(a => a.TvId == scene.Tv && a.MayHold, "it is known before the PC answers");
        var body = put.GetProperty("body");
        body.GetProperty("transferId").GetGuid().Should().Be(transfer);
        body.GetProperty("tvId").GetString().Should().Be(TvSharedPc.FoundTv);
        body.GetProperty("sealed").GetString().Should().Be(TvPhoneAccessScene.Sealed);
        await TvApp.ReplyAsync(agent, put);

        await TvPhoneAccessScene.StatusAsync(request, "ok");
        var row = (await scene.RowsAsync()).Should().ContainSingle().Subject;
        row.Should().Match<TvPhoneAccess>(a =>
            a.TvId == scene.Tv && a.AgentSlug == scene.Pc.Slug && a.NearbyId == TvSharedPc.FoundTv && a.DeliveryId == transfer && a.TransferId == null
            && a.MayHold && a.ProvenAt != null);
        await TvPhoneAccessScene.StatusAsync(scene.PutAsync(transfer), "expired");
        await scene.NothingElseReachedAsync(agent);
    }

    [Theory]
    [InlineData("busy", "busy", false)]
    [InlineData("expired", "expired", false)]
    [InlineData("sealed_invalid", "sealed_invalid", false)]
    [InlineData("tv_not_selected", "tv_not_selected", false)]
    [InlineData("tv_unreachable", "tv_unreachable", false)]
    [InlineData("tv_standby", "tv_standby", false)]
    [InlineData("phone_permission_refused", "phone_permission_refused", true)]
    [InlineData("failed", "failed", true)]
    [InlineData("agent_stopping", "failed", true)]
    public async Task Put_ThatFails_ReportsTheReason_ProvesNothing_AndRemembersWhatThePcMayHold(string code, string expected, bool mayHold)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await using var agent = await scene.ConnectAsync();
        var transfer = await scene.OpenAsync(agent);

        var request = scene.PutAsync(transfer);
        await TvApp.ReplyAsync(agent, await TvPhoneAccessScene.ReceiveAsync(agent, "tv.access.put.v1"), TvApp.Failed(code));

        await TvPhoneAccessScene.StatusAsync(request, expected);
        var rows = await scene.RowsAsync();
        rows.Should().HaveCount(mayHold ? 1 : 0).And.OnlyContain(a => a.MayHold && a.ProvenAt == null);
    }

    [Fact]
    public async Task Put_WhenTheConnectionFallsAfterItLeft_IsUnknown_AndIsNotRepeated()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        var agent = await scene.ConnectAsync();
        var transfer = await scene.OpenAsync(agent);

        var request = scene.PutAsync(transfer);
        await TvPhoneAccessScene.ReceiveAsync(agent, "tv.access.put.v1");
        await agent.DisposeAsync();

        using var response = await app.AdvanceWhilePendingAsync(request);
        (await TvApp.JsonAsync(response)).GetProperty("status").GetString().Should().Be("unknown");
        (await scene.RowsAsync()).Should().ContainSingle().Which.Should().Match<TvPhoneAccess>(a => a.MayHold && a.ProvenAt == null);
        await using var back = await scene.ConnectAsync();
        await scene.NothingElseReachedAsync(back);
    }

    [Fact]
    public async Task Put_WhenThePcReconnectsBeforeItAnswers_IsUnknown_AndTheNewConnectionGetsNothing()
    {
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions { PresenceGraceSeconds = 30 });
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await using var agent = await scene.ConnectAsync();
        var transfer = await scene.OpenAsync(agent);

        var request = scene.PutAsync(transfer);
        await TvPhoneAccessScene.ReceiveAsync(agent, "tv.access.put.v1");
        var session = app.Presence.Get(scene.Pc.Slug)!.SessionId;
        await using var back = await app.ConnectAsync(scene.Pc);
        await TvApp.WaitUntilAsync(() => app.Presence.Get(scene.Pc.Slug)?.SessionId != session, "the new connection");

        using var response = await app.AdvanceWhilePendingAsync(request);
        (await TvApp.JsonAsync(response)).GetProperty("status").GetString().Should().Be("unknown");
        await back.SendHelloAsync("2.0.0", TvPhoneAccessScene.Capable);
        await TvApp.WaitUntilAsync(() => app.Presence.Get(scene.Pc.Slug) is { HelloAt: not null, Capabilities.Count: > 0 }, "hello");
        await scene.NothingElseReachedAsync(back);
    }

    [Fact]
    public async Task Put_AfterThePcReconnected_IsExpired_AndNothingIsSent()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        Guid transfer;
        await using (var agent = await scene.ConnectAsync())
        {
            transfer = await scene.OpenAsync(agent);
        }

        await TvApp.WaitUntilAsync(() => app.Presence.Get(scene.Pc.Slug)?.Connected == false, "the connection fell");
        await using var back = await scene.ConnectAsync();

        await TvPhoneAccessScene.StatusAsync(scene.PutAsync(transfer), "expired");

        (await scene.RowsAsync()).Should().BeEmpty();
        await scene.NothingElseReachedAsync(back);
    }

    [Fact]
    public async Task TwoPuts_OfOneDelivery_AtTheSameTime_SendOne()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await using var agent = await scene.ConnectAsync();
        var transfer = await scene.OpenAsync(agent);

        Task<HttpResponseMessage>[] requests = [scene.PutAsync(transfer), scene.PutAsync(transfer)];
        var put = await TvPhoneAccessScene.ReceiveAsync(agent, "tv.access.put.v1");
        // The refused one ends while the PC still works on the other.
        var refused = await TvSharedPc.Within(Task.WhenAny(requests));
        await TvPhoneAccessScene.StatusAsync(refused, "expired");
        await TvApp.ReplyAsync(agent, put);

        await TvPhoneAccessScene.StatusAsync(requests.Single(r => r != refused), "ok");
        await scene.NothingElseReachedAsync(agent);
    }

    [Fact]
    public async Task Put_WhenThePcNoLongerReachesThePerson_IsNotFound_AndNothingIsSent()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        var member = await TvSharedPc.PersonAsync(app, "Primo", 141);
        await TvSharedPc.ShareAsync(app, scene.Pc, member.UserId);
        var theirs = scene with { Owner = member, Tv = await TvPhoneAccessScene.PhoneTvAsync(app, member, "samsung", 'c') };
        await using var agent = await scene.ConnectAsync();
        var transfer = await theirs.OpenAsync(agent);
        await TvSharedPc.EndShareAsync(app, scene.Pc, member.UserId);

        await TvPhoneAccessScene.ShouldBeNotFoundAsync(theirs.PutAsync(transfer));

        await scene.NothingElseReachedAsync(agent);
    }

    [Fact]
    public async Task Put_OfADeliveryBeingTakenBack_IsExpired_AndNothingIsSent()
    {
        var look = new LookAfterHello();
        await using var app = await TvApp.StartAsync(postgres, new() { ConfigureServices = look.Watch });
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await using var agent = await scene.ConnectAndBeLookedAtAsync(look);
        var transfer = await scene.OpenAsync(agent);
        var dropping = await scene.AddRowAsync(mayHold: true, dropping: true);

        await TvPhoneAccessScene.StatusAsync(scene.PutAsync(transfer), "expired");

        (await scene.RowsAsync()).Should().Contain(a => a.Id == dropping.Id && a.DropAt != null);
        await scene.NothingElseReachedAsync(agent);
    }

    [Theory]
    [InlineData(127)]
    [InlineData(2052)]
    [InlineData(0)]
    public async Task Put_OfWhatIsNotASealedText_IsRefused(int length)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);

        using var response = await scene.PutAsync(Guid.NewGuid(), length == 0 ? TvPhoneAccessScene.Sealed + "\n" : new string('A', length));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task AWholeDelivery_LeavesIdsAndOutcomes_InTheLogAndTheTrail_AndNothingElse()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await using var agent = await scene.ConnectAsync();
        var transfer = await scene.OpenAsync(agent);
        var request = scene.PutAsync(transfer);
        await TvApp.ReplyAsync(
            agent, await TvPhoneAccessScene.ReceiveAsync(agent, "tv.access.put.v1"), TvApp.Failed("phone_permission_refused"));
        await TvPhoneAccessScene.StatusAsync(request, "phone_permission_refused");

        await using var db = app.Db();
        var trail = await db.CommandAudit.AsNoTracking().Where(a => a.UserId == scene.Owner.UserId && a.TvId == scene.Tv)
            .OrderBy(a => a.OccurredAt).ThenBy(a => a.Id).ToListAsync(Ct);
        trail.Where(a => a.Command.StartsWith("tv.access.", StringComparison.Ordinal))
            .Select(a => (a.Command, a.AgentId, a.Detail, a.Ok, a.ErrorCode)).Should().Equal(
                (TvCommandNames.AccessBegin, scene.Pc.Slug, null, true, null),
                (TvCommandNames.AccessPut, scene.Pc.Slug, null, false, "phone_permission_refused"));
        var written = app.Logs.Lines.Concat(app.Logs.Scopes)
            .Concat(trail.Select(a => string.Join('|', a.Detail, a.ErrorCode, a.Command))).ToList();
        written.Should().NotContain(line => line.Contains(TvPhoneAccessScene.SealedMark, StringComparison.Ordinal));
        written.Should().NotContain(line => line.Contains(TvPhoneAccessScene.PublicKeyMark, StringComparison.Ordinal));
    }
}
