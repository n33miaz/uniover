using System.Net;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.JsonWebTokens;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Devices.PcSharing;

public sealed partial class PcMemberAccessTests
{
    [Fact]
    public async Task AChannelTheAgentStillHolds_IsNotReconciledAfterTheAccessEnded()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken);
        var (control, ticket) = await app.OpenChannelAsync(alice, member.Login.AccessToken);
        await ReconcileAsync();
        TypeOf(await alice.Agent.NextAsync()).Should().Be("pc.rtc.reconciled.v1", "the member still has the PC");

        // The membership ends somewhere else (another instance of the API): this one only learns it from the database.
        await using (var db = app.App.Db())
        {
            await db.PcMembers.ExecuteDeleteAsync(Ct);
        }

        app.App.Time.Advance(TimeSpan.FromSeconds(6));
        await ReconcileAsync();

        var closed = await alice.Agent.NextAsync();
        TypeOf(closed).Should().Be("pc.rtc.close.v1");
        closed.GetProperty("body").GetProperty("reason").GetString().Should().Be("revoked");

        Task ReconcileAsync() => alice.Agent.SendTextAsync(alice.Agent.Envelope("pc.rtc.reconcile.v1", new JsonObject
        {
            ["sessions"] = new JsonArray(new JsonObject { ["sessionId"] = control, ["ticket"] = ticket }),
        }));
    }

    [Fact]
    public async Task TheOwnerOfThePcTakesTheChannel_AndAMemberNeverDoes_WhateverTheRole()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken);
        await app.ShareAsync(alice, app.Login.AccessToken);
        var (ofTheMember, _) = await app.OpenChannelAsync(alice, member.Login.AccessToken);

        await app.OpenChannelAsync(alice, alice.Bearer);
        var replaced = await alice.Agent.NextAsync();
        TypeOf(replaced).Should().Be("pc.rtc.close.v1");
        replaced.GetProperty("body").GetProperty("sessionId").GetGuid().Should().Be(ofTheMember);

        foreach (var bearer in new[] { member.Login.AccessToken, app.Login.AccessToken })
        {
            using var busy = await app.SendAsync(
                HttpMethod.Post, $"/api/v1/pc/rtc/offer?pcId={alice.Pc.Id}", bearer, new { sdp = PcSharingApp.FakeSdp });
            await busy.ShouldBeProblemAsync(HttpStatusCode.Conflict, "pc-direct-busy");
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task AnOfferForTheTvOnly_TakesTheChannelOfTheOwnerOnlyInAPcNotSharedWithTheAdministrator(bool shared)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var administrator = Guid.Parse(
            new JsonWebTokenHandler().ReadJsonWebToken(app.Login.AccessToken).Subject);
        Guid tvId;
        await using (var tvs = Tv.TvApp.CreateContext(app.App.Database.OwnerConnection))
        {
            var now = app.App.Time.GetUtcNow();
            var tv = UniOver.Modules.Tv.Domain.ConfiguredTv.Create("TV da sala", alice.Pc.Slug, isDefault: false, alice.Session.UserId, now);
            tvs.Tvs.Add(tv);
            tvs.TvMembers.Add(UniOver.Modules.Tv.Domain.TvMember.Create(tv.Id, administrator, now));
            await tvs.SaveChangesAsync(Ct);
            tvId = tv.Id;
        }

        if (shared)
        {
            await app.ShareAsync(alice, app.Login.AccessToken);
        }

        var (ofTheOwner, _) = await app.OpenChannelAsync(alice, alice.Bearer);
        var offer = new { sdp = PcSharingApp.FakeSdp, scopes = new[] { "tv" }, tvId };
        if (shared)
        {
            using var busy = await app.SendAsync(HttpMethod.Post, $"{PcSharingApp.Prefix}/rtc/offer", app.Login.AccessToken, offer);
            await busy.ShouldBeProblemAsync(HttpStatusCode.Conflict, "pc-direct-busy");
            await app.NothingReachedAsync(alice);
            return;
        }

        var (_, status, _) = await app.RunAsync(alice.Agent, "rtc/offer", offer, app.Login.AccessToken);
        status.Should().Be(HttpStatusCode.OK, "nothing changes in a PC that is not shared with the administrator");
        var replaced = await alice.Agent.NextAsync();
        TypeOf(replaced).Should().Be("pc.rtc.close.v1");
        replaced.GetProperty("body").GetProperty("sessionId").GetGuid().Should().Be(ofTheOwner);
    }
}
