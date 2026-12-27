using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.IdentityModel.JsonWebTokens;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Training;
using UniOver.IntegrationTests.Tv;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Tv.Domain;

namespace UniOver.IntegrationTests.Devices.PcSharing;

/// <summary>The PCs a person holds, received by the family and by the guests, with an end, through the cloud and the direct channel.</summary>
[Collection(PostgresGroup.Name)]
public sealed class PcFamilyTests(PostgresFixture postgres)
{
    private const string PcModule = "module:pc";
    private const string Household = "/api/v1/identity/household";
    private const string NotShared = "pc-not-shared";

    // An account that has nothing of the PC of its own: what it reaches comes from the family.
    private const string OnlyShopping = "module:shopping";

    private static readonly object Key = new { key = "ENTER" };
    private static readonly object Lock = new { action = "LOCK" };
    private static readonly object Offer = new { sdp = PcSharingApp.FakeSdp };
    private static readonly string[] PcAndTv = ["pc", "tv"];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    // ---- what is received ----

    [Fact]
    public async Task AReceivedPc_IsListedWithItsEnd_AndServesOnlyWhatWasGiven()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        await using var carol = await app.OwnerAsync("Carol");
        var bruno = await app.PersonAsync("Bruno", OnlyShopping);
        var until = app.App.Time.GetUtcNow().AddHours(3);
        await GiveAsync(app, alice, bruno, until, "control");

        var status = await app.StatusAsync(bruno.Login.AccessToken);
        var pc = status.GetProperty("pcs").EnumerateArray().Should().ContainSingle().Subject;
        (pc.GetProperty("agentId").GetGuid(), pc.GetProperty("shared").GetBoolean(), pc.GetProperty("ownerName").GetString())
            .Should().Be((alice.Pc.Id, true, "Alice"));
        pc.GetProperty("until").GetDateTimeOffset().Should().Be(until);
        pc.Texts("scopes").Should().Equal("control");
        status.Texts("capabilities").Should().NotContain(c => c.StartsWith("pc.power") || c.StartsWith("pc.screen") || c.StartsWith("pc.files"));

        (await app.RunAsync(alice.Agent, "key", Key, bruno.Login.AccessToken)).Status.Should().Be(HttpStatusCode.NoContent);
        (await app.RunAsync(alice.Agent, "key", Key, bruno.Login.AccessToken, alice.Pc.Id)).Status.Should().Be(HttpStatusCode.NoContent);
        await RefusedAsync(app, bruno, "power", Lock, alice.Pc.Id, HttpStatusCode.Forbidden, NotShared);
        await RefusedAsync(app, bruno, "files/list", new { }, alice.Pc.Id, HttpStatusCode.Forbidden);
        var (control, _) = await app.OpenChannelAsync(alice, bruno.Login.AccessToken);
        foreach (var scope in new[] { "screen", "files" })
        {
            await RefusedAsync(
                app, bruno, "rtc/offer", PcSharingApp.AttachedOffer(scope, control), alice.Pc.Id, HttpStatusCode.Forbidden, "pc-direct-forbidden");
        }

        // The PC of somebody else answers like one that does not exist, and the own one has no end.
        foreach (var other in new[] { carol.Pc.Id, Guid.NewGuid() })
        {
            await RefusedAsync(app, bruno, "key", Key, other, HttpStatusCode.NotFound);
        }

        (await app.StatusAsync(alice.Bearer)).GetProperty("pcs")[0].GetProperty("until").ValueKind.Should().Be(JsonValueKind.Null);
        await app.NothingReachedAsync(carol);
        await app.NothingReachedAsync(alice);
    }

    [Theory]
    [InlineData("screen")]
    [InlineData("power")]
    public async Task TheScreenAndTheShutdown_AreGivenApart(string scope)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var bruno = await app.PersonAsync("Bruno", OnlyShopping);
        await GiveAsync(app, alice, bruno, until: null, "control", scope);

        var (control, _) = await app.OpenChannelAsync(alice, bruno.Login.AccessToken);
        if (scope == "screen")
        {
            await app.OpenChannelAsync(alice, bruno.Login.AccessToken, control);
            await RefusedAsync(app, bruno, "power", Lock, alice.Pc.Id, HttpStatusCode.Forbidden, NotShared);
            return;
        }

        (await app.RunAsync(alice.Agent, "power", Lock, bruno.Login.AccessToken, alice.Pc.Id)).Status.Should().Be(HttpStatusCode.NoContent);
        await RefusedAsync(
            app, bruno, "rtc/offer", PcSharingApp.AttachedOffer("screen", control), alice.Pc.Id, HttpStatusCode.Forbidden, "pc-direct-forbidden");
    }

    [Fact]
    public async Task OnePcIsOnlyThatOne_AllBringsWhatComesLater_AndAPcThatChangedHolderIsGone()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        await using var carol = await app.OwnerAsync("Carol");
        var (bruno, dora) = (await app.PersonAsync("Bruno", OnlyShopping), await app.PersonAsync("Dora", OnlyShopping));
        var family = await FamilyAsync(app, alice, until: null, bruno, dora);
        await ShareAsync(app, family, with: null, item: null, "control");
        await ShareAsync(app, family, dora, alice.Pc.Id, "control");

        // A share of a PC that its holder does not have gives nothing.
        await ShareAsync(app, family, dora, carol.Pc.Id, "control");
        (await PcsAsync(app, bruno)).Should().Equal(alice.Pc.Id);
        (await PcsAsync(app, dora)).Should().Equal(alice.Pc.Id);

        await MoveAsync(app, carol.Pc.Id, alice.Session.UserId);
        app.App.Time.Advance(TimeSpan.FromSeconds(6));
        (await PcsAsync(app, bruno)).Should().BeEquivalentTo([alice.Pc.Id, carol.Pc.Id]);

        await MoveAsync(app, alice.Pc.Id, carol.Session.UserId);
        app.App.Time.Advance(TimeSpan.FromSeconds(6));
        (await PcsAsync(app, bruno)).Should().Equal(carol.Pc.Id);
        (await PcsAsync(app, dora)).Should().Equal(carol.Pc.Id);
    }

    [Fact]
    public async Task WithoutANamedPc_TheOwnOneWins()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        await using var bruno = await app.OwnerAsync("Bruno");
        await GiveAsync(app, alice, bruno.Session, until: null, "control", "power");

        (await app.RunAsync(bruno.Agent, "key", Key, bruno.Bearer)).Status.Should().Be(HttpStatusCode.NoContent);
        (await app.RunAsync(alice.Agent, "key", Key, bruno.Bearer, alice.Pc.Id)).Status.Should().Be(HttpStatusCode.NoContent);
        await bruno.Agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(bruno.Pc.Slug)?.Connected == false, "queda registrada");
        await RefusedAsync(app, bruno.Session, "key", Key, pc: null, HttpStatusCode.ServiceUnavailable);
        await app.NothingReachedAsync(alice);
    }

    [Fact]
    public async Task TheAdministrator_ReceivesToo()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        await ShareAsync(app, await FamilyAsync(app, alice, until: null, AdministratorOf(app)), with: null, item: null, "control");

        (await app.RunAsync(alice.Agent, "key", Key, app.Login.AccessToken, alice.Pc.Id)).Status.Should().Be(HttpStatusCode.NoContent);
        using var refused = await SendAsync(app, "power", Lock, app.Login.AccessToken, alice.Pc.Id);
        await refused.ShouldBeProblemAsync(HttpStatusCode.Forbidden, NotShared);
    }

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

    // ---- what the account already had ----

    /// <summary>An owner, a person who receives by a link and a person who receives nothing: the same with the family and without it.</summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task WhatIsAlreadyShared_GoesOnAsItWas(bool family)
    {
        await using var app = await StartAsync(family);
        await using var alice = await app.OwnerAsync("Alice");
        var (bruno, carol) = (await app.PersonAsync("Bruno"), await app.PersonAsync("Carol"));
        await app.ShareAsync(alice, bruno.Login.AccessToken, "power");

        async Task<string> SeenAsync(string bearer) =>
            string.Join('|', (await app.StatusAsync(bearer)).GetProperty("pcs") is { ValueKind: JsonValueKind.Array } pcs
                ? pcs.EnumerateArray().Select(p =>
                    $"{p.GetProperty("agentId").GetGuid()} {p.GetProperty("shared")} {string.Join(',', p.Texts("scopes"))} {p.GetProperty("until").ValueKind}")
                : []);

        (await SeenAsync(alice.Bearer)).Should().Be($"{alice.Pc.Id} False control,screen,power Null");
        (await SeenAsync(bruno.Login.AccessToken)).Should().Be($"{alice.Pc.Id} True control,power Null");
        (await SeenAsync(carol.Login.AccessToken)).Should().BeEmpty();
        foreach (var bearer in new[] { alice.Bearer, bruno.Login.AccessToken })
        {
            (await app.RunAsync(alice.Agent, "power", Lock, bearer)).Status.Should().Be(HttpStatusCode.NoContent);
            var (control, _) = await app.OpenChannelAsync(alice, bearer);
            using var closed = await app.SendAsync(HttpMethod.Post, $"{PcSharingApp.Prefix}/rtc/{control}/close", bearer);
            closed.StatusCode.Should().Be(HttpStatusCode.NoContent);
            TypeOf(await alice.Agent.NextAsync()).Should().Be("pc.rtc.close.v1");
        }

        await RefusedAsync(app, carol, "key", Key, alice.Pc.Id, HttpStatusCode.NotFound);
        await RefusedAsync(app, carol, "key", Key, pc: null, HttpStatusCode.Conflict, "pc-unavailable");
        await app.NothingReachedAsync(alice);
    }

    [Fact]
    public async Task WhatCameByALink_StaysWhenWhatCameFromTheFamilyEnds()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var bruno = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, bruno.Login.AccessToken);
        await GiveAsync(app, alice, bruno, app.App.Time.GetUtcNow().AddSeconds(4), "control", "power");

        var pc = (await app.StatusAsync(bruno.Login.AccessToken)).GetProperty("pcs")[0];
        pc.Texts("scopes").Should().Equal("control", "power");
        pc.GetProperty("until").ValueKind.Should().Be(JsonValueKind.Null, "the PC itself has no end");
        (await app.RunAsync(alice.Agent, "power", Lock, bruno.Login.AccessToken, alice.Pc.Id)).Status.Should().Be(HttpStatusCode.NoContent);
        var (offer, _, _) = await app.RunAsync(alice.Agent, "rtc/offer", Offer, bruno.Login.AccessToken, alice.Pc.Id);
        BodyOf(offer).GetProperty("maxLifetimeSeconds").GetInt32().Should().Be(600);

        app.App.Time.Advance(TimeSpan.FromSeconds(4));
        await RefusedAsync(app, bruno, "power", Lock, alice.Pc.Id, HttpStatusCode.Forbidden, NotShared);
        (await app.RunAsync(alice.Agent, "key", Key, bruno.Login.AccessToken, alice.Pc.Id)).Status.Should().Be(HttpStatusCode.NoContent);
    }

    /// <summary>The permission that comes with a received PC serves only that PC, and nobody gives anything with it.</summary>
    [Fact]
    public async Task ThePermissionOfAReceivedPc_ServesNothingElse()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        await using var bruno = await app.OwnerAsync("Bruno");
        await using var carol = await app.OwnerAsync("Carol");
        await app.ShareAsync(carol, bruno.Bearer, "screen");
        await GiveAsync(app, alice, bruno.Session, until: null, "control", "screen");

        // Without the permission of the screen, the family gives it for the PC of Alice and for no other.
        using (var changed = await PcMemberAccessTests.TakeTheModuleAsync(app, bruno.Session, PcModule))
        {
            changed.IsSuccessStatusCode.Should().BeTrue();
        }

        foreach (var (owner, sees) in new[] { (bruno, false), (carol, false), (alice, true) })
        {
            var (control, _) = await app.OpenChannelAsync(owner, bruno.Bearer);
            if (sees)
            {
                await app.OpenChannelAsync(owner, bruno.Bearer, control);
                continue;
            }

            await RefusedAsync(
                app, bruno.Session, "rtc/offer", PcSharingApp.AttachedOffer("screen", control), owner.Pc.Id, HttpStatusCode.Forbidden,
                "pc-direct-forbidden");
        }

        // Without the module, neither the own PC nor the one that came by a link.
        using (var changed = await PcMemberAccessTests.TakeTheModuleAsync(app, bruno.Session, OnlyShopping))
        {
            changed.IsSuccessStatusCode.Should().BeTrue();
        }

        (await PcsAsync(app, bruno.Session)).Should().Equal(alice.Pc.Id);
        await RefusedAsync(app, bruno.Session, "key", Key, bruno.Pc.Id, HttpStatusCode.NotFound);
        await RefusedAsync(app, bruno.Session, "key", Key, carol.Pc.Id, HttpStatusCode.NotFound);
        using (var link = await app.CreateLinkRawAsync(bruno.Bearer, bruno.Pc.Id))
        {
            link.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }

        using var ofAlice = await app.CreateLinkRawAsync(bruno.Bearer, alice.Pc.Id);
        ofAlice.IsSuccessStatusCode.Should().BeFalse();
    }

    // ---- what is offered ----

    [Fact]
    public async Task OnlyWhatTheAccountPaired_IsOffered()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        await using var bruno = await app.OwnerAsync("Bruno");
        await app.ShareAsync(alice, bruno.Bearer, "screen", "power");
        await GiveAsync(app, alice, bruno.Session, until: null, "control");

        using var things = await app.SendAsync(HttpMethod.Get, $"{Household}/things", bruno.Bearer);
        var pcs = (await DevicesApp.JsonAsync(things)).EnumerateArray().Single(m => m.GetProperty("module").GetString() == PcModule);
        pcs.Texts("scopes").Should().Equal("control", "screen", "power");
        pcs.GetProperty("things").EnumerateArray().Select(t => (t.GetProperty("id").GetGuid(), t.GetProperty("name").GetString()))
            .Should().Equal((bruno.Pc.Id, "PC de Bruno"));

        using (var removed = await app.SendAsync(
            HttpMethod.Post, $"/api/v1/devices/agents/{bruno.Pc.Id}/revoke-own", bruno.Bearer, new { }))
        {
            removed.IsSuccessStatusCode.Should().BeTrue();
        }

        using var after = await app.SendAsync(HttpMethod.Get, $"{Household}/things", bruno.Bearer);
        (await DevicesApp.JsonAsync(after)).EnumerateArray().Single(m => m.GetProperty("module").GetString() == PcModule)
            .GetProperty("things").GetArrayLength().Should().Be(0);
    }

    [Theory]
    [InlineData(true, false, true)]
    [InlineData(true, true, false)]
    [InlineData(false, false, false)]
    public async Task ATvIsConnectedThroughAReceivedPc_OnlyWithTheControlAndNoEnd(bool control, bool ends, bool listed)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var bruno = await app.PersonAsync("Bruno", OnlyShopping);
        await GiveAsync(app, alice, bruno, ends ? app.App.Time.GetUtcNow().AddDays(1) : null, control ? "control" : "power");

        await using var scope = app.App.Services.CreateAsyncScope();
        var agents = await scope.ServiceProvider.GetRequiredService<IAgentDirectory>().ListActiveOfAccountAsync(bruno.UserId, Ct);

        agents.Paired.Should().BeEmpty();
        agents.Shared.Select(a => a.Slug).Should().Equal(listed ? [alice.Pc.Slug] : []);
    }

    // ---- the option and the queries ----

    [Fact]
    public async Task WithTheOptionOff_NothingOfTheFamilyIsRead()
    {
        var family = new CountingFamily();
        await using var app = await StartAsync(family: false, services =>
        {
            services.RemoveAll<IFamilyAccess>();
            services.AddSingleton<IFamilyAccess>(family);
        });
        await using var alice = await app.OwnerAsync("Alice");
        var bruno = await app.PersonAsync("Bruno", PcModule);
        await GiveAsync(app, alice, bruno, until: null, "control", "screen");
        await using var own = await app.OwnerAsync("Carol");
        await app.ShareAsync(alice, own.Bearer, "power");

        (await PcsAsync(app, bruno)).Should().BeEmpty();
        await RefusedAsync(app, bruno, "key", Key, alice.Pc.Id, HttpStatusCode.NotFound);
        await app.OpenChannelAsync(own, own.Bearer);
        await PcMemberAccessTests.ScheduleAsync(app, alice, own.Bearer);
        using (var things = await app.SendAsync(HttpMethod.Get, $"{Household}/things", alice.Bearer))
        {
            (await DevicesApp.JsonAsync(things)).EnumerateArray().Should().NotContain(m => m.GetProperty("module").GetString() == PcModule);
        }

        await using var scope = app.App.Services.CreateAsyncScope();
        await scope.ServiceProvider.GetRequiredService<IAgentDirectory>().ListActiveOfAccountAsync(bruno.UserId, Ct);
        (await scope.ServiceProvider.GetRequiredService<UniOver.BuildingBlocks.Web.IAccessGrants>().HasAsync(bruno.UserId, "pc:screen", Ct))
            .Should().BeFalse("a module that does not ask the family brings no permission by it");
        family.Asked.Should().Be(0);
    }

    /// <summary>
    /// Each command with what is in memory, with the list of PCs read again (5 s) and with the permissions read again too (30 s), as many
    /// queries as with the option off. A PC received from the family costs what one shared by a link costs.
    /// </summary>
    [Theory]
    [InlineData("own")]
    [InlineData("link")]
    [InlineData("administrator")]
    public async Task ACommand_MakesNoMoreQueriesThanBefore(string account)
    {
        var before = await MeasureAsync(family: false, account);
        var after = await MeasureAsync(family: true, account);
        after.Should().Equal(before);
        if (account == "link")
        {
            (await MeasureAsync(family: true, "received")).Should().Equal(before);
        }
    }

    private async Task<List<string>> MeasureAsync(bool family, string account)
    {
        var counter = new CommandCounter();
        await using var app = await StartAsync(family, counter.Watch);
        await using var alice = await app.OwnerAsync("Alice");
        await using var bruno = await app.OwnerAsync("Bruno");
        var member = await app.PersonAsync("Carol");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        var received = await app.PersonAsync("Dora", OnlyShopping);
        await ShareAsync(
            app, await FamilyAsync(app, alice, until: null, bruno.Session.UserId, received.UserId, AdministratorOf(app)),
            with: null, item: null, "control", "power");
        await using var house = await app.ConnectAsync(app.Agent);
        var (bearer, agent, pc) = account switch
        {
            "own" => (bruno.Bearer, bruno.Agent, bruno.Pc.Id),
            "link" => (member.Login.AccessToken, alice.Agent, alice.Pc.Id),
            "received" => (received.Login.AccessToken, alice.Agent, alice.Pc.Id),
            _ => (app.Login.AccessToken, house, app.Agent.Id),
        };

        // The first use of a shared PC is written down once in ten minutes.
        await app.RunAsync(agent, "key", Key, bearer, pc);
        var measured = new List<string>();
        foreach (var (wait, what) in new[] { (0, "in memory"), (6, "list read again"), (31, "all read again") })
        {
            foreach (var named in new[] { true, false })
            {
                foreach (var (path, body) in new[] { ("key", Key), ("media", new { action = "MUTE" }), ("power", Lock), ("rtc/offer", Offer) })
                {
                    app.App.Time.Advance(TimeSpan.FromSeconds(wait));
                    await agent.SendHelloAsync("0.1.0+3f2a9c1d4e5b", PcSharingApp.Capabilities);
                    var seenAt = app.App.Time.GetUtcNow();
                    var slug = pc == alice.Pc.Id ? alice.Pc.Slug : pc == bruno.Pc.Id ? bruno.Pc.Slug : app.Agent.Slug;
                    await TransportApp.WaitUntilAsync(() => app.Presence.Get(slug)?.LastMessageAt >= seenAt, "hello");
                    var command = default(JsonElement);
                    var commands = await counter.DuringAsync(async () =>
                    {
                        (command, var status, _) = await app.RunAsync(agent, path, body, bearer, named ? pc : null);
                        ((int)status).Should().BeInRange(200, 204);
                    });
                    measured.Add($"{path}, {(named ? "named" : "not named")}, {what}: {commands.Count}");

                    // The channel that the next offer replaces is told to the PC and written down.
                    if (path == "rtc/offer")
                    {
                        var channel = BodyOf(command).GetProperty("sessionId").GetGuid();
                        using var closed = await app.SendAsync(HttpMethod.Post, $"{PcSharingApp.Prefix}/rtc/{channel}/close", bearer);
                        closed.StatusCode.Should().Be(HttpStatusCode.NoContent);
                        TypeOf(await agent.NextAsync()).Should().Be("pc.rtc.close.v1");
                    }
                }
            }
        }

        return measured;
    }

    // ---- shortcuts ----

    private sealed class CountingFamily : IFamilyAccess
    {
        public int Asked { get; private set; }

        public Task<IReadOnlyList<ReceivedAccess>> ReceivedAsync(Guid userId, string modulePermission, CancellationToken cancellationToken = default)
        {
            Asked++;
            return Task.FromResult<IReadOnlyList<ReceivedAccess>>([]);
        }
    }

    private Task<TransportApp> StartAsync(bool family, Action<IServiceCollection>? configure = null) => TransportApp.StartAsync(
        postgres,
        new DevicesAppOptions
        {
            PcScreen = true,
            ConfigureServices = configure,
            ExtraSettings = family ? null : new Dictionary<string, string?> { ["Modules:Devices:Family"] = "false" },
        });

    private static Guid AdministratorOf(TransportApp app) => TrainingApp.UserIdOf(app.Login);

    private static string TypeOf(JsonElement message) => message.GetProperty("type").GetString()!;

    private static JsonElement BodyOf(JsonElement message) => message.GetProperty("body");

    /// <summary>The household of the owner of the PC with this person in it, who receives everything there is, with these scopes.</summary>
    private static async Task<Guid> GiveAsync(TransportApp app, PcOwner holder, GuestSession person, DateTimeOffset? until, params string[] scopes)
    {
        var family = await FamilyAsync(app, holder, until, person.UserId);
        await ShareAsync(app, family, with: null, item: null, scopes);
        return family;
    }

    private static Task<Guid> FamilyAsync(TransportApp app, PcOwner holder, DateTimeOffset? until, params GuestSession[] people) =>
        FamilyAsync(app, holder, until, [.. people.Select(p => p.UserId)]);

    /// <summary>Written as the database has it, before anybody asks anything.</summary>
    private static async Task<Guid> FamilyAsync(TransportApp app, PcOwner holder, DateTimeOffset? until, params Guid[] people)
    {
        var now = app.App.Time.GetUtcNow();
        var household = UniOver.Modules.Identity.Domain.Household.Create("Casa", holder.Session.UserId, now);
        await using var db = IdentityApp.CreateContext(app.App.Database.OwnerConnection);
        db.Households.Add(household);
        db.HouseholdMembers.Add(HouseholdMember.Create(household.Id, holder.Session.UserId, invitedBy: null, now));
        foreach (var person in people)
        {
            var member = HouseholdMember.Create(household.Id, person, holder.Session.UserId, now);
            member.Set(HouseholdKinds.Family, "forever", until);
            db.HouseholdMembers.Add(member);
        }

        await db.SaveChangesAsync(Ct);
        Forget(app, people);
        return household.Id;
    }

    private static async Task ShareAsync(TransportApp app, Guid family, GuestSession? with, Guid? item, params string[] scopes)
    {
        await using var db = IdentityApp.CreateContext(app.App.Database.OwnerConnection);
        db.HouseholdShares.Add(HouseholdShare.Create(family, with?.UserId, PcModule, item, scopes, Guid.NewGuid(), app.App.Time.GetUtcNow()));
        await db.SaveChangesAsync(Ct);
        Forget(app, await db.HouseholdMembers.Where(m => m.HouseholdId == family).Select(m => m.UserId).ToArrayAsync(Ct));
    }

    /// <summary>What was written behind the application is not in its memory.</summary>
    private static void Forget(TransportApp app, IEnumerable<Guid> people)
    {
        var grants = app.App.Services.GetRequiredService<UniOver.Modules.Identity.Security.AccessGrantsService>();
        foreach (var person in people)
        {
            grants.Invalidate(person);
        }
    }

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

    private static async Task MoveAsync(TransportApp app, Guid pc, Guid holder)
    {
        await using var db = app.App.Db();
        (await db.Agents.Where(a => a.Id == pc).ExecuteUpdateAsync(set => set.SetProperty(a => a.PairedBy, holder), Ct)).Should().Be(1);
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

    private static async Task<List<Guid>> PcsAsync(TransportApp app, GuestSession person) =>
        (await app.StatusAsync(person.Login.AccessToken)).GetProperty("pcs") is { ValueKind: JsonValueKind.Array } pcs
            ? [.. pcs.EnumerateArray().Select(p => p.GetProperty("agentId").GetGuid())]
            : [];

    private static Task<HttpResponseMessage> SendAsync(TransportApp app, string path, object body, string bearer, Guid? pc) =>
        app.SendAsync(HttpMethod.Post, $"{PcSharingApp.Prefix}/{path}{(pc is { } id ? $"?pcId={id}" : "")}", bearer, body);

    private static async Task RefusedAsync(
        TransportApp app, GuestSession person, string path, object body, Guid? pc, HttpStatusCode status, string? type = null)
    {
        using var refused = await SendAsync(app, path, body, person.Login.AccessToken, pc);
        refused.StatusCode.Should().Be(status, path);
        if (type is not null)
        {
            await refused.ShouldBeProblemAsync(status, type, path);
        }
    }
}
