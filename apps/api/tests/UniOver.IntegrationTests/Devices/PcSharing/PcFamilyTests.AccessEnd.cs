using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Tv;
using UniOver.Modules.Tv.Domain;

namespace UniOver.IntegrationTests.Devices.PcSharing;

public sealed partial class PcFamilyTests
{
    private static readonly string[] PcAndTv = ["pc", "tv"];

    // ---- the end ----

    [Theory]
    [InlineData(OnlyShopping, HttpStatusCode.Forbidden)]
    [InlineData(PcModule, HttpStatusCode.NotFound)]
    public async Task TheEnd_IsExact_AlsoOnWhatIsInMemory(string own, HttpStatusCode afterTheEnd)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var bruno = await app.PersonAsync("Bruno", own);
        await GiveAsync(app, alice, bruno, app.App.Time.GetUtcNow().AddSeconds(4), "control");
        (await app.RunAsync(alice.Agent, "key", Key, bruno.Login.AccessToken, alice.Pc.Id)).Status.Should().Be(HttpStatusCode.NoContent);

        // The list of PCs is kept for 5 s and the permissions for 30 s.
        app.App.Time.Advance(TimeSpan.FromSeconds(3));
        (await app.RunAsync(alice.Agent, "key", Key, bruno.Login.AccessToken, alice.Pc.Id)).Status.Should().Be(HttpStatusCode.NoContent, "one second is left");

        app.App.Time.Advance(TimeSpan.FromSeconds(1));
        await RefusedAsync(app, bruno, "key", Key, alice.Pc.Id, afterTheEnd);
        await RefusedAsync(app, bruno, "rtc/offer", Offer, alice.Pc.Id, afterTheEnd);
        await app.NothingReachedAsync(alice);
    }

    [Theory]
    [InlineData(3600, 600)] // the rest of the access token
    [InlineData(240, 240)]
    [InlineData(30, 30)]
    [InlineData(29, null)]
    [InlineData(20, null)]
    public async Task ADirectChannel_NeverOutlivesTheAccess(int left, int? lives)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var bruno = await app.PersonAsync("Bruno", OnlyShopping);
        await GiveAsync(app, alice, bruno, app.App.Time.GetUtcNow().AddSeconds(left), "control");

        if (lives is { } seconds)
        {
            var (offer, status, _) = await app.RunAsync(alice.Agent, "rtc/offer", Offer, bruno.Login.AccessToken, alice.Pc.Id);
            status.Should().Be(HttpStatusCode.OK);
            offer.GetProperty("body").GetProperty("maxLifetimeSeconds").GetInt32().Should().Be(seconds);
            return;
        }

        await RefusedAsync(app, bruno, "rtc/offer", Offer, alice.Pc.Id, HttpStatusCode.Conflict, "pc-direct-unavailable");
        await app.NothingReachedAsync(alice);
        (await app.RunAsync(alice.Agent, "key", Key, bruno.Login.AccessToken, alice.Pc.Id)).Status.Should().Be(HttpStatusCode.NoContent, "the cloud carries it");
    }

    [Fact]
    public async Task TheScreen_IsOpenedAndExtendedOnlyForTheTimeLeft()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var bruno = await app.PersonAsync("Bruno", OnlyShopping);
        await GiveAsync(app, alice, bruno, app.App.Time.GetUtcNow().AddSeconds(50), "control", "screen");
        var (control, _) = await app.OpenChannelAsync(alice, bruno.Login.AccessToken);
        var (offer, _, _) = await app.RunAsync(
            alice.Agent, "rtc/offer", PcSharingApp.AttachedOffer("screen", control), bruno.Login.AccessToken, alice.Pc.Id);
        offer.GetProperty("body").GetProperty("maxLifetimeSeconds").GetInt32().Should().Be(50);
        var extend = $"rtc/{offer.GetProperty("body").GetProperty("sessionId").GetGuid()}/extend";

        app.App.Time.Advance(TimeSpan.FromSeconds(10));
        var (extended, _, answer) = await app.RunAsync(
            alice.Agent, extend, new { parentSessionId = control }, bruno.Login.AccessToken, alice.Pc.Id);
        extended.GetProperty("body").GetProperty("maxLifetimeSeconds").GetInt32().Should().Be(40);
        answer!.Value.GetProperty("expiresInSeconds").GetInt32().Should().Be(40);

        app.App.Time.Advance(TimeSpan.FromSeconds(11));
        await RefusedAsync(app, bruno, extend, new { parentSessionId = control }, alice.Pc.Id, HttpStatusCode.Conflict, "pc-direct-unavailable");
    }

    [Fact]
    public async Task WithThePcAboutToEnd_TheChannelCarriesOnlyTheTv()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var bruno = await app.PersonAsync("Bruno", "module:tv", "tv:control");
        var tvId = await SeedTvAsync(app, alice, bruno.UserId);
        await GiveAsync(app, alice, bruno, app.App.Time.GetUtcNow().AddSeconds(20), "control");

        var (offer, status, _) = await app.RunAsync(
            alice.Agent, "rtc/offer", new { sdp = PcSharingApp.FakeSdp, scopes = PcAndTv, tvId }, bruno.Login.AccessToken);

        status.Should().Be(HttpStatusCode.OK);
        offer.GetProperty("body").Texts("scopes").Should().Equal("tv");
        offer.GetProperty("body").GetProperty("maxLifetimeSeconds").GetInt32().Should().Be(600, "the TV did not come from the family");
    }

    [Theory]
    [InlineData(3599, true)]
    [InlineData(3600, false)]
    [InlineData(7200, false)]
    public async Task AShutdownPlannedForAfterTheEnd_IsRefused(int delaySeconds, bool goes)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var bruno = await app.PersonAsync("Bruno", OnlyShopping);
        await GiveAsync(app, alice, bruno, app.App.Time.GetUtcNow().AddHours(1), "control", "power");
        var shutdown = new { action = "SHUTDOWN", confirm = true, delaySeconds };

        if (goes)
        {
            (await app.RunAsync(alice.Agent, "power", shutdown, bruno.Login.AccessToken, alice.Pc.Id)).Status.Should().Be(HttpStatusCode.OK);
            return;
        }

        await RefusedAsync(app, bruno, "power", shutdown, alice.Pc.Id, HttpStatusCode.Conflict, "pc-power-after-access");
        await app.NothingReachedAsync(alice);
        await using var db = app.App.Db();
        (await db.PcMemberShutdowns.AnyAsync(Ct)).Should().BeFalse();
    }

    /// <summary>The PC counts by itself before it turns off, and the count would end after the access.</summary>
    [Fact]
    public async Task AShutdownForNow_IsRefusedInTheLastSeconds()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var bruno = await app.PersonAsync("Bruno", OnlyShopping);
        await GiveAsync(app, alice, bruno, app.App.Time.GetUtcNow().AddSeconds(20), "control", "power");

        foreach (var action in new[] { "SHUTDOWN", "RESTART" })
        {
            await RefusedAsync(
                app, bruno, "power", new { action, confirm = true }, alice.Pc.Id, HttpStatusCode.Conflict, "pc-power-after-access");
        }

        (await app.RunAsync(alice.Agent, "power", Lock, bruno.Login.AccessToken, alice.Pc.Id)).Status.Should().Be(HttpStatusCode.NoContent);
    }

    // ---- what is open when the access changes ----

    [Theory]
    [InlineData("pause")]
    [InlineData("remove")]
    [InlineData("leave")]
    [InlineData("nothing")]
    [InlineData("holder-module")]
    [InlineData("holder-revoked")]
    public async Task WhenTheAccessIsTaken_WhatIsOpenEndsAtOnce(string how)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var bruno = await app.PersonAsync("Bruno", PcModule);
        var family = await GiveAsync(app, alice, bruno, app.App.Time.GetUtcNow().AddDays(1), "control", "screen", "power");
        await app.RunAsync(alice.Agent, "key", new { key = "ALT", action = "DOWN" }, bruno.Login.AccessToken);
        var (control, _) = await app.OpenChannelAsync(alice, bruno.Login.AccessToken);
        var (screen, _) = await app.OpenChannelAsync(alice, bruno.Login.AccessToken, control);
        var (countdown, _) = await PcMemberAccessTests.ScheduleAsync(app, alice, bruno.Login.AccessToken);

        var ending = how switch
        {
            "pause" or "remove" => app.SendAsync(HttpMethod.Post, $"{Household}/members/{bruno.UserId}/{how}", alice.Bearer),
            "leave" => app.SendAsync(HttpMethod.Post, $"{Household}/{family}/leave", bruno.Login.AccessToken),
            "nothing" => app.SendAsync(HttpMethod.Put, $"{Household}/shares", alice.Bearer, new { shares = Array.Empty<object>() }),
            "holder-module" => PcMemberAccessTests.TakeTheModuleAsync(app, alice.Session),
            _ => app.SendAsync(HttpMethod.Post, $"/api/v1/identity/guests/{alice.Session.UserId}/revoke", app.Login.AccessToken),
        };

        // The two channels, the key and the shutdown, which is the only one that waits for an answer.
        var arrived = new List<JsonElement>();
        for (var i = 0; i < 4; i++)
        {
            var message = await alice.Agent.NextAsync();
            arrived.Add(message);
            if (TypeOf(message) == "pc.power.v1")
            {
                await alice.Agent.SendTextAsync(alice.Agent.Envelope(
                    "command.result.v1", new JsonObject { ["ok"] = true }, message.GetProperty("id").GetGuid()));
            }
        }

        using (var ended = await ending.WaitAsync(FakeAgent.Patience, Ct))
        {
            ended.IsSuccessStatusCode.Should().BeTrue(await ended.Content.ReadAsStringAsync(Ct));
        }

        arrived.Where(m => TypeOf(m) == "pc.rtc.close.v1").Select(BodyOf)
            .Select(b => (b.GetProperty("sessionId").GetGuid(), b.GetProperty("reason").GetString()))
            .Should().BeEquivalentTo([(control, "revoked"), (screen, "revoked")]);
        BodyOf(arrived.Single(m => TypeOf(m) == "pc.key.v2")).GetProperty("action").GetString().Should().Be("UP");
        BodyOf(arrived.Single(m => TypeOf(m) == "pc.power.v1")).GetProperty("countdownId").GetGuid().Should().Be(countdown);
        await RefusedAsync(app, bruno, "key", Key, alice.Pc.Id, HttpStatusCode.NotFound);
        if (how != "holder-module" && how != "holder-revoked")
        {
            await app.NothingReachedAsync(alice);
        }
    }

    [Fact]
    public async Task AChangeThatTakesNothingOfThePc_LeavesWhatIsOpen()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var bruno = await app.PersonAsync("Bruno", PcModule);
        await GiveAsync(app, alice, bruno, app.App.Time.GetUtcNow().AddDays(1), "control", "screen", "power");
        await app.RunAsync(alice.Agent, "key", new { key = "ALT", action = "DOWN" }, bruno.Login.AccessToken);
        await app.OpenChannelAsync(alice, bruno.Login.AccessToken);
        await PcMemberAccessTests.ScheduleAsync(app, alice, bruno.Login.AccessToken);

        await NarrowAsync(app, alice, "control", "power");

        await app.NothingReachedAsync(alice);
        (await app.StatusAsync(bruno.Login.AccessToken)).GetProperty("pcs")[0].Texts("scopes").Should().Equal("control", "power");
    }

    [Fact]
    public async Task AnEndBroughtForward_ReopensTheChannelThatWouldOutliveIt_AndCancelsTheShutdownThatWouldComeAfter()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var bruno = await app.PersonAsync("Bruno", PcModule);
        await GiveAsync(app, alice, bruno, until: null, "control", "screen", "power");
        var (control, _) = await app.OpenChannelAsync(alice, bruno.Login.AccessToken);
        var (countdown, _) = await PcMemberAccessTests.ScheduleAsync(app, alice, bruno.Login.AccessToken);

        await EndAtAsync(app, bruno, app.App.Time.GetUtcNow().AddMinutes(5));
        var changing = NarrowAsync(app, alice, "control", "power");
        var closed = BodyOf(await alice.Agent.NextAsync());
        (closed.GetProperty("sessionId").GetGuid(), closed.GetProperty("reason").GetString()).Should().Be((control, "rescoped"));
        BodyOf(await alice.Agent.AnswerAsync()).GetProperty("countdownId").GetGuid().Should().Be(countdown);
        await changing.WaitAsync(FakeAgent.Patience, Ct);

        var (offer, _, _) = await app.RunAsync(alice.Agent, "rtc/offer", Offer, bruno.Login.AccessToken, alice.Pc.Id);
        BodyOf(offer).GetProperty("maxLifetimeSeconds").GetInt32().Should().Be(300);
    }

    [Fact]
    public async Task LosingOnlyTheTv_ReopensTheChannelWithThePc()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var bruno = await app.PersonAsync("Bruno", "module:tv", "tv:control");
        var tvId = await SeedTvAsync(app, alice, bruno.UserId);
        await GiveAsync(app, alice, bruno, until: null, "control", "power");
        var both = new { sdp = PcSharingApp.FakeSdp, scopes = PcAndTv, tvId };
        var (first, _, _) = await app.RunAsync(alice.Agent, "rtc/offer", both, bruno.Login.AccessToken);
        BodyOf(first).Texts("scopes").Should().Equal("pc", "tv");

        await using (var tvs = TvApp.CreateContext(app.App.Database.OwnerConnection))
        {
            await tvs.TvMembers.Where(m => m.UserId == bruno.UserId).ExecuteDeleteAsync(Ct);
        }

        await NarrowAsync(app, alice, "control");

        var closed = BodyOf(await alice.Agent.NextAsync());
        closed.GetProperty("sessionId").GetGuid().Should().Be(BodyOf(first).GetProperty("sessionId").GetGuid());
        closed.GetProperty("reason").GetString().Should().Be("rescoped");
        var (_, status, granted) = await app.RunAsync(alice.Agent, "rtc/offer", both, bruno.Login.AccessToken);
        status.Should().Be(HttpStatusCode.OK);
        granted!.Value.Texts("scopes").Should().Equal("pc");
    }

    [Fact]
    public async Task AChannelTheAgentStillHolds_IsNotReconciledAfterTheEnd()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var bruno = await app.PersonAsync("Bruno", OnlyShopping);
        await GiveAsync(app, alice, bruno, app.App.Time.GetUtcNow().AddSeconds(40), "control");
        var (control, ticket) = await app.OpenChannelAsync(alice, bruno.Login.AccessToken);
        await ReconcileAsync();
        TypeOf(await alice.Agent.NextAsync()).Should().Be("pc.rtc.reconciled.v1");

        app.App.Time.Advance(TimeSpan.FromSeconds(40));
        await ReconcileAsync();

        BodyOf(await alice.Agent.NextAsync()).GetProperty("reason").GetString().Should().Be("revoked");

        Task ReconcileAsync() => alice.Agent.SendTextAsync(alice.Agent.Envelope("pc.rtc.reconcile.v1", new JsonObject
        {
            ["sessions"] = new JsonArray(new JsonObject { ["sessionId"] = control, ["ticket"] = ticket }),
        }));
    }

    // ---- shortcuts ----

    private static async Task EndAtAsync(TransportApp app, GuestSession person, DateTimeOffset until)
    {
        await using var db = IdentityApp.CreateContext(app.App.Database.OwnerConnection);
        await db.HouseholdMembers.Where(m => m.UserId == person.UserId).ExecuteUpdateAsync(set => set.SetProperty(m => m.Until, until), Ct);
    }

    /// <summary>The holder leaves the family with only these scopes, which asks for no confirmation and tells everybody in it.</summary>
    private static async Task NarrowAsync(TransportApp app, PcOwner holder, params string[] scopes)
    {
        using var narrowed = await app.SendAsync(
            HttpMethod.Put, $"{Household}/shares", holder.Bearer, new { shares = new[] { new { module = PcModule, scopes } } });
        narrowed.StatusCode.Should().Be(HttpStatusCode.OK, await narrowed.Content.ReadAsStringAsync(Ct));
    }

    private static async Task<Guid> SeedTvAsync(TransportApp app, PcOwner owner, Guid member)
    {
        await using var tvs = TvApp.CreateContext(app.App.Database.OwnerConnection);
        var now = app.App.Time.GetUtcNow();
        var tv = ConfiguredTv.Create("TV da sala", owner.Pc.Slug, isDefault: false, owner.Session.UserId, now);
        tvs.Tvs.Add(tv);
        tvs.TvMembers.Add(TvMember.Create(tv.Id, member, now));
        await tvs.SaveChangesAsync(Ct);
        return tv.Id;
    }
}
