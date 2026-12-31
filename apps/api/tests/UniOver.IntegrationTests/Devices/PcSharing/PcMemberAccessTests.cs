using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.JsonWebTokens;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;

namespace UniOver.IntegrationTests.Devices.PcSharing;

/// <summary>What a member of a shared PC reaches, route by route, and how the access ends (ADR 0050).</summary>
[Collection(PostgresGroup.Name)]
public sealed class PcMemberAccessTests(PostgresFixture postgres)
{
    private const string Owner = "owner";

    private static readonly string[] OnlyTheTv = ["module:tv"];

    /// <summary>
    /// What each route asks of a member, written out on purpose: a new route under <c>/api/v1/pc</c> fails the test until somebody
    /// decides here (and in the code) what it is. The routes about the sharing itself name the PC in the path and are apart.
    /// </summary>
    private static readonly Dictionary<string, (string Needs, object? Body)> Routes = new()
    {
        ["GET /api/v1/pc/status"] = ("control", null),
        ["GET /api/v1/pc/now-playing"] = ("control", null),
        ["POST /api/v1/pc/clipboard/read"] = (Owner, null),
        ["POST /api/v1/pc/clipboard/write"] = ("control", new { text = "texto" }),
        ["POST /api/v1/pc/pointer"] = ("control", new { dx = 1, dy = 1 }),
        ["POST /api/v1/pc/click"] = ("control", new { button = "LEFT" }),
        ["POST /api/v1/pc/key"] = ("control", new { key = "ENTER" }),
        ["POST /api/v1/pc/key/release"] = ("control", new { key = "ALT" }),
        ["POST /api/v1/pc/text"] = ("control", new { text = "abc" }),
        ["POST /api/v1/pc/media"] = ("control", new { action = "MUTE" }),
        ["POST /api/v1/pc/zoom"] = ("control", new { steps = 1 }),
        ["POST /api/v1/pc/volume"] = ("control", new { level = 10 }),
        ["POST /api/v1/pc/power"] = ("power", new { action = "LOCK" }),
        ["POST /api/v1/pc/apps/{appId}/launch"] = ("control", null),
        ["GET /api/v1/pc/power/lid"] = (Owner, null),
        ["POST /api/v1/pc/power/lid"] = (Owner, new { ac = "sleep" }),
        ["GET /api/v1/pc/files/roots"] = (Owner, null),
        ["POST /api/v1/pc/files/list"] = (Owner, new { }),
        ["POST /api/v1/pc/files/change"] = (Owner, new { }),
        ["POST /api/v1/pc/files/put"] = (Owner, new { }),
        ["POST /api/v1/pc/files/get"] = (Owner, new { }),
        ["POST /api/v1/pc/files/cancel"] = (Owner, new { }),
        ["POST /api/v1/pc/rtc/ice"] = (Owner, null),
        ["POST /api/v1/pc/rtc/offer"] = ("control", new { sdp = PcSharingApp.FakeSdp }),
        ["POST /api/v1/pc/rtc/{sessionId:guid}/candidates"] = ("control", new { }),
        ["POST /api/v1/pc/rtc/{sessionId:guid}/usage"] = ("control", new { totalSeconds = 1 }),
        ["POST /api/v1/pc/rtc/{sessionId:guid}/extend"] = ("screen", new { parentSessionId = Guid.NewGuid() }),
        ["POST /api/v1/pc/rtc/{sessionId:guid}/close"] = ("control", null),
    };

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task EveryRouteOfThePc_ServesAMemberOnlyWithinTheScopes()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var mapped = app.App.Services.GetServices<EndpointDataSource>().SelectMany(s => s.Endpoints).OfType<RouteEndpoint>()
            .Where(r => r.RoutePattern.RawText!.StartsWith("/api/v1/pc/", StringComparison.Ordinal))
            .Where(r => !r.RoutePattern.RawText!.StartsWith("/api/v1/pc/pcs/", StringComparison.Ordinal)
                && r.RoutePattern.RawText != PcSharingApp.AcceptUrl)
            .SelectMany(r => r.Metadata.GetMetadata<HttpMethodMetadata>()!.HttpMethods.Select(m => $"{m} {r.RoutePattern.RawText}"))
            .Distinct();
        mapped.Should().BeEquivalentTo(Routes.Keys, "a new route has to say what it asks of a member");

        foreach (var scopes in new[] { new[] { "control" }, ["control", "screen"], ["control", "power"], ["control", "screen", "power"] })
        {
            var member = await app.PersonAsync("Bruno");
            await app.ShareAsync(alice, member.Login.AccessToken, scopes);
            foreach (var (route, (needs, body)) in Routes.Where(r => !scopes.Contains(r.Value.Needs)))
            {
                var parts = route.Split(' ');
                var path = parts[1].Replace("{sessionId:guid}", Guid.NewGuid().ToString(), StringComparison.Ordinal);
                foreach (var query in new[] { "", $"?pcId={alice.Pc.Id}" })
                {
                    using var refused = await app.SendAsync(new HttpMethod(parts[0]), path + query, member.Login.AccessToken, body);
                    await refused.ShouldBeProblemAsync(
                        HttpStatusCode.Forbidden, "pc-not-shared",
                        $"{route}{query} with {string.Join(',', scopes)}");
                }
            }

            await app.NothingReachedAsync(alice);
        }
    }

    [Fact]
    public async Task WithinTheScopes_TheCommandsOfAMemberReachThePc()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "screen", "power");

        foreach (var (path, body, type) in new (string, object, string)[]
        {
            ("click", new { button = "LEFT" }, "pc.click.v1"),
            ("media", new { action = "MUTE" }, "pc.media.v1"),
            ("power", new { action = "LOCK" }, "pc.power.v1"),
            ("power", new { action = "SHUTDOWN", confirm = true }, "pc.power.v1"),
        })
        {
            var (command, status, _) = await app.RunAsync(alice.Agent, path, body, member.Login.AccessToken, alice.Pc.Id);
            command.GetProperty("type").GetString().Should().Be(type);
            ((int)status).Should().BeInRange(200, 204);
        }

        var (control, _) = await app.OpenChannelAsync(alice, member.Login.AccessToken);
        var (screen, _) = await app.OpenChannelAsync(alice, member.Login.AccessToken, control);
        var (extended, extension, _) = await app.RunAsync(
            alice.Agent, $"rtc/{screen}/extend", new { parentSessionId = control }, member.Login.AccessToken, alice.Pc.Id);
        extension.Should().Be(HttpStatusCode.OK);
        extended.GetProperty("type").GetString().Should().Be("pc.rtc.extend.v1");
    }

    [Theory]
    [InlineData("screen")]
    [InlineData("files")]
    public async Task TheDirectChannelOfAMember_NeverCarriesWhatWasNotShared(string scope)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        var (control, _) = await app.OpenChannelAsync(alice, member.Login.AccessToken);

        foreach (var query in new[] { "", $"?pcId={alice.Pc.Id}" })
        {
            using var refused = await app.SendAsync(
                HttpMethod.Post, $"{PcSharingApp.Prefix}/rtc/offer{query}", member.Login.AccessToken,
                PcSharingApp.AttachedOffer(scope, control));
            await refused.ShouldBeProblemAsync(HttpStatusCode.Forbidden, "pc-direct-forbidden");
        }

        await app.NothingReachedAsync(alice);
    }

    [Fact]
    public async Task TheStatusOfASharedPc_SaysOnlyWhatTheScopesReach()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken);

        var capabilities = (await app.StatusAsync(member.Login.AccessToken)).Texts("capabilities");

        capabilities.Should().Contain("pc.key.v2").And.Contain("pc.rtc.v1");
        capabilities.Should().NotContain(c => c.StartsWith("pc.power") || c.StartsWith("pc.files") || c.StartsWith("pc.screen"));
        (await app.StatusAsync(alice.Bearer)).Texts("capabilities")
            .Should().Contain("pc.power.v2").And.Contain("pc.files.v1").And.Contain("pc.screen.v1");
    }

    [Fact]
    public async Task WithoutANamedPc_AnOwnOneAlwaysWins_EvenWhenOnlyTheSharedOneIsOn()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        await using var bruno = await app.OwnerAsync("Bruno");
        await app.ShareAsync(alice, bruno.Bearer);

        var (_, status, _) = await app.RunAsync(bruno.Agent, "key", new { key = "ENTER" }, bruno.Bearer);
        status.Should().Be(HttpStatusCode.NoContent);
        var listed = (await app.StatusAsync(bruno.Bearer)).GetProperty("pcs").EnumerateArray()
            .Select(p => (p.GetProperty("agentId").GetGuid(), p.GetProperty("shared").GetBoolean(), p.GetProperty("current").GetBoolean()));
        listed.Should().BeEquivalentTo([(bruno.Pc.Id, false, true), (alice.Pc.Id, true, false)]);

        await bruno.Agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(bruno.Pc.Slug)?.Connected == false, "queda registrada");
        using (var offline = await app.SendAsync(HttpMethod.Post, "/api/v1/pc/key", bruno.Bearer, new { key = "ENTER" }))
        {
            offline.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        }

        await app.NothingReachedAsync(alice);
        var (named, reached, _) = await app.RunAsync(alice.Agent, "key", new { key = "ENTER" }, bruno.Bearer, alice.Pc.Id);
        reached.Should().Be(HttpStatusCode.NoContent);
        named.GetProperty("target").GetString().Should().Be($"agent:{alice.Pc.Slug}");
    }

    [Theory]
    [InlineData("remove")]
    [InlineData("leave")]
    [InlineData("pause")]
    [InlineData("narrow")]
    [InlineData("time")]
    public async Task WhenTheAccessEnds_TheChannelClosesAndWhatWasHeldIsReleased(string how)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "screen", "power");
        await app.RunAsync(alice.Agent, "key", new { key = "ALT", action = "DOWN" }, member.Login.AccessToken);
        await app.RunAsync(alice.Agent, "click", new { button = "LEFT", action = "DOWN" }, member.Login.AccessToken);
        var (control, _) = await app.OpenChannelAsync(alice, member.Login.AccessToken);
        var (screen, _) = await app.OpenChannelAsync(alice, member.Login.AccessToken, control);

        using (var ended = await EndAsync(app, alice, member, how))
        {
            ended.IsSuccessStatusCode.Should().BeTrue();
        }

        var arrived = new[] { await alice.Agent.NextAsync(), await alice.Agent.NextAsync(), await alice.Agent.NextAsync(), await alice.Agent.NextAsync() };
        arrived.Where(m => TypeOf(m) == "pc.rtc.close.v1").Select(m => m.GetProperty("body").GetProperty("sessionId").GetGuid())
            .Should().BeEquivalentTo([control, screen]);
        arrived.Where(m => TypeOf(m) == "pc.key.v2").Should().ContainSingle()
            .Which.GetProperty("body").GetRawText().Should().Contain("ALT").And.Contain("UP");
        arrived.Where(m => TypeOf(m) == "pc.click.v1").Should().ContainSingle()
            .Which.GetProperty("body").GetRawText().Should().Contain("LEFT").And.Contain("UP");
        using var after = await app.SendAsync(
            HttpMethod.Post, $"/api/v1/pc/power?pcId={alice.Pc.Id}", member.Login.AccessToken, new { action = "LOCK" });
        after.IsSuccessStatusCode.Should().BeFalse();
        await app.NothingReachedAsync(alice);
    }

    [Theory]
    [InlineData("key", "pc.key.v2", "ALT")]
    [InlineData("click", "pc.click.v1", "LEFT")]
    public async Task AReleaseThePcNeverConfirmed_IsSentAgainWhenTheAccessEnds(string path, string type, string input)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "control");
        object Body(string action) => path == "key" ? new { key = input, action } : new { button = input, action };
        await app.RunAsync(alice.Agent, path, Body("DOWN"), member.Login.AccessToken);

        var releasing = app.App.SendAsync(HttpMethod.Post, $"{PcSharingApp.Prefix}/{path}", Body("UP"), member.Login.AccessToken);
        await alice.Agent.AnswerAsync("failed");
        using var released = await releasing.WaitAsync(FakeAgent.Patience, Ct);
        released.IsSuccessStatusCode.Should().BeFalse();

        using (var ended = await EndAsync(app, alice, member, "remove"))
        {
            ended.IsSuccessStatusCode.Should().BeTrue();
        }

        var again = await alice.Agent.NextAsync();
        TypeOf(again).Should().Be(type);
        again.GetProperty("body").GetRawText().Should().Contain(input).And.Contain("UP");
        await app.NothingReachedAsync(alice);
    }

    private static string TypeOf(JsonElement message) => message.GetProperty("type").GetString()!;

    private static Task<HttpResponseMessage> EndAsync(
        TransportApp app, PcOwner owner, Identity.Guests.GuestSession member, string how) => how switch
        {
            "remove" => app.SendAsync(HttpMethod.Delete, PcSharingApp.PcUrl(owner.Pc.Id, $"members/{member.UserId}"), owner.Bearer),
            "leave" => app.SendAsync(HttpMethod.Delete, PcSharingApp.PcUrl(owner.Pc.Id, "membership"), member.Login.AccessToken),
            "narrow" => app.SendAsync(
                HttpMethod.Put, PcSharingApp.PcUrl(owner.Pc.Id, $"members/{member.UserId}"), owner.Bearer, PcSharingApp.Scopes("screen")),
            "pause" => app.SendAsync(HttpMethod.Post, $"/api/v1/identity/guests/{member.UserId}/pause", app.Login.AccessToken),
            "revoke" => app.SendAsync(HttpMethod.Post, $"/api/v1/identity/guests/{member.UserId}/revoke", app.Login.AccessToken),
            "module" => TakeTheModuleAsync(app, member),
            "time" => CloseTheHoursAsync(app, member),
            "pc" => app.SendAsync(HttpMethod.Post, $"/api/v1/devices/agents/{owner.Pc.Id}/revoke-own", owner.Bearer, new { }),
            _ => throw new ArgumentOutOfRangeException(nameof(how)),
        };

    [Theory]
    [InlineData("remove")]
    [InlineData("leave")]
    [InlineData("narrow")]
    [InlineData("pause")]
    [InlineData("revoke")]
    [InlineData("module")]
    [InlineData("pc")]
    [InlineData("time")]
    public async Task WhenTheAccessEnds_TheShutdownTheMemberLeftCountingIsCancelled(string how)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "screen", "power");
        var (countdown, device) = await ScheduleAsync(app, alice, member.Login.AccessToken);

        var ending = EndAsync(app, alice, member, how);
        var cancel = await alice.Agent.AnswerAsync();
        using var ended = await ending.WaitAsync(FakeAgent.Patience, Ct);

        ended.IsSuccessStatusCode.Should().BeTrue();
        ShouldCancel(cancel, countdown, device);
        await using var db = app.App.Db();
        // The limits of use end what is open out of the request that changed them.
        await TransportApp.WaitUntilAsync(async () => await db.PairingAudit.AnyAsync(a => a.Event == "pc_shutdown_cancelled", Ct), "cancelamento");
        var line = await db.PairingAudit.SingleAsync(a => a.Event == "pc_shutdown_cancelled", Ct);
        (line.AgentId, line.UserId, line.SubjectUserId).Should().Be((alice.Pc.Id, null, member.UserId));
        if (how != "pc")
        {
            (await app.StatusAsync(alice.Bearer)).GetProperty("schedule").ValueKind.Should().Be(JsonValueKind.Null);
            await app.NothingReachedAsync(alice);
        }
    }

    /// <summary>The administrator takes the PC module from the account, with the passkey confirmation of a moment ago.</summary>
    internal static async Task<HttpResponseMessage> TakeTheModuleAsync(
        TransportApp app, Identity.Guests.GuestSession member, params string[] left)
    {
        var token = new JsonWebTokenHandler().ReadJsonWebToken(app.Login.AccessToken);
        await using (var scope = app.App.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<IdentityDbContext>();
            db.StepUpConfirmations.Add(StepUpConfirmation.Create(
                Guid.Parse(token.Subject), Guid.Parse(token.GetClaim("sid").Value), StepUpActions.PermissionsChange,
                app.App.Time.GetUtcNow(), TimeSpan.FromMinutes(5)));
            await db.SaveChangesAsync(Ct);
        }

        return await app.SendAsync(
            HttpMethod.Put, $"/api/v1/identity/guests/{member.UserId}/permissions", app.Login.AccessToken,
            new { permissions = left.Length == 0 ? OnlyTheTv : left });
    }

    /// <summary>The person runs out of time: the hours of the PC, every day, are far from the hour it is now (ADR 0051).</summary>
    private static Task<HttpResponseMessage> CloseTheHoursAsync(TransportApp app, Identity.Guests.GuestSession member)
    {
        var hours = app.App.Time.GetUtcNow().Hour < 12 ? new { from = "20:00", to = "21:00" } : new { from = "02:00", to = "03:00" };
        var days = Enum.GetNames<DayOfWeek>().Select(day => new { day = day.ToLowerInvariant(), hours = new[] { hours } });
        return app.SendAsync(
            HttpMethod.Put, $"/api/v1/identity/guests/{member.UserId}/limits", app.Login.AccessToken,
            new { timeZone = "Etc/UTC", modules = new[] { new { module = "module:pc", days } } });
    }

    [Fact]
    public async Task AnAccessThatKeepsThePower_AndTheShutdownOfTheOwner_AreLeftAlone()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "screen", "power");
        await ScheduleAsync(app, alice, member.Login.AccessToken);
        using (var narrowed = await app.SendAsync(
            HttpMethod.Put, PcSharingApp.PcUrl(alice.Pc.Id, $"members/{member.UserId}"), alice.Bearer, PcSharingApp.Scopes("power")))
        {
            narrowed.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        await app.NothingReachedAsync(alice);
        var (ofTheOwner, _) = await ScheduleAsync(app, alice, alice.Bearer);

        // The one of the member was replaced: asking the PC to cancel it does not touch the one of the owner.
        var ending = EndAsync(app, alice, member, "remove");
        (await alice.Agent.AnswerAsync("power_countdown_gone")).GetProperty("body").GetProperty("countdownId").GetGuid().Should().NotBe(ofTheOwner);
        using var ended = await ending.WaitAsync(FakeAgent.Patience, Ct);
        (await app.StatusAsync(alice.Bearer)).GetProperty("schedule").GetProperty("countdownId").GetGuid().Should().Be(ofTheOwner);
        await using var db = app.App.Db();
        (await db.PairingAudit.AnyAsync(a => a.Event == "pc_shutdown_cancelled", Ct)).Should().BeFalse();
    }

    [Fact]
    public async Task APcThatWasOffWhenTheAccessEnded_IsToldToCancelWhenItReportsTheShutdown()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        var (countdown, device) = await ScheduleAsync(app, alice, member.Login.AccessToken);
        await alice.Agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(alice.Pc.Slug)?.Connected == false, "queda registrada");
        using (var ended = await EndAsync(app, alice, member, "remove"))
        {
            ended.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        await using var back = await app.ConnectAsync(alice.Pc);
        await TellAsync("scheduled");
        ShouldCancel(await back.NextAsync(), countdown, device);
        await TellAsync("unscheduled");

        await using var db = app.App.Db();
        await TransportApp.WaitUntilAsync(
            async () => await db.PairingAudit.AnyAsync(a => a.Event == "pc_shutdown_cancelled" && a.SubjectUserId == member.UserId, Ct), "cancelamento");

        // Forgotten: another message about it is not answered with one more cancellation.
        await TellAsync("scheduled");
        await app.NothingReachedAsync(alice with { Agent = back });

        Task TellAsync(string outcome) => back.SendTextAsync(OutcomeOf(app, back, countdown, outcome));
    }

    /// <summary>The access ended with the PC off and came back before the PC did: the shutdown from before is still to be cancelled.</summary>
    [Fact]
    public async Task AnAccessGivenBackBeforeThePcReturns_StillCancelsTheShutdownFromBefore()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        var (countdown, device) = await ScheduleAsync(app, alice, member.Login.AccessToken);
        await alice.Agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(alice.Pc.Slug)?.Connected == false, "queda registrada");
        using (var ended = await PassTimeAsync(app, EndAsync(app, alice, member, "remove")))
        {
            ended.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        // A link only brings back who was removed when it is newer than the removal.
        app.App.Time.Advance(TimeSpan.FromSeconds(1));
        await app.ShareAsync(alice, member.Login.AccessToken, "power");

        await using var back = await app.ConnectAsync(alice.Pc);
        await back.SendTextAsync(OutcomeOf(app, back, countdown, "scheduled"));
        ShouldCancel(await back.NextAsync(), countdown, device);
        await back.SendTextAsync(OutcomeOf(app, back, countdown, "unscheduled"));
        await using var db = app.App.Db();
        await TransportApp.WaitUntilAsync(async () => !await db.PcMemberShutdowns.AnyAsync(Ct), "cancelamento");

        // What the account asks for with the access it has now is left alone.
        var online = alice with { Agent = back };
        var (latest, _) = await ScheduleAsync(app, online, member.Login.AccessToken);
        await back.SendTextAsync(OutcomeOf(app, back, latest, "scheduled"));
        await app.NothingReachedAsync(online);
    }

    /// <summary>The PC gets the cancellation before the shutdown and says that nothing counts: the shutdown that arrives next is cancelled.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task AShutdownStillOnItsWay_IsCancelledOnceThePcTakesIt(bool givenBack)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        var asking = app.SendAsync(
            HttpMethod.Post, $"{PcSharingApp.Prefix}/power?pcId={alice.Pc.Id}", member.Login.AccessToken,
            new { action = "SHUTDOWN", confirm = true, delaySeconds = 3600 });
        var command = await alice.Agent.NextAsync();
        var countdown = command.GetProperty("id").GetGuid();
        var device = command.GetProperty("deviceId").GetString();

        var ending = EndAsync(app, alice, member, "remove");
        ShouldCancel(await alice.Agent.AnswerAsync("power_countdown_gone"), countdown, device);
        using (var ended = await ending.WaitAsync(FakeAgent.Patience, Ct))
        {
            ended.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        if (givenBack)
        {
            app.App.Time.Advance(TimeSpan.FromSeconds(1));
            await app.ShareAsync(alice, member.Login.AccessToken, "power");
        }

        await alice.Agent.SendTextAsync(alice.Agent.Envelope("command.result.v1", new JsonObject { ["ok"] = true }, countdown));
        ShouldCancel(await alice.Agent.AnswerAsync(), countdown, device);
        using var asked = await asking.WaitAsync(FakeAgent.Patience, Ct);

        asked.StatusCode.Should().Be(HttpStatusCode.OK);
        await using var db = app.App.Db();
        (await db.PcMemberShutdowns.AnyAsync(Ct)).Should().BeFalse("the PC confirmed the cancellation");
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_cancelled", Ct)).Should().Be(1);
        (await app.StatusAsync(alice.Bearer)).GetProperty("schedule").ValueKind.Should().Be(JsonValueKind.Null, "nothing counts there any more");
        await app.NothingReachedAsync(alice);
    }

    /// <summary>A second request that fails leaves the first one counting in the PC, and the API may not know which of them runs there.</summary>
    [Theory]
    [InlineData("refused", true)]
    [InlineData("refused", false)]
    [InlineData("silent", true)]
    [InlineData("silent", false)]
    [InlineData("lost", false)]
    public async Task ASecondShutdownThatFails_DoesNotHideTheOneThatCounts_WhenTheAccessEnds(string how, bool online)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        var (first, device) = await ScheduleAsync(app, alice, member.Login.AccessToken);
        var second = await FailASecondAsync();
        Guid[] mayCount = how == "refused" ? [first] : [first, second];

        if (online)
        {
            var ending = EndAsync(app, alice, member, "remove");
            await ShouldCancelEachAsync(alice.Agent, mayCount, answer: true);
            using var ended = await ending.WaitAsync(FakeAgent.Patience, Ct);
            ended.StatusCode.Should().Be(HttpStatusCode.NoContent);
            await using var db = app.App.Db();
            (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_cancelled", Ct)).Should().Be(1, "only one was counting");
            await app.NothingReachedAsync(alice);
            return;
        }

        await alice.Agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(alice.Pc.Slug)?.Connected == false, "queda registrada");
        using (var ended = await PassTimeAsync(app, EndAsync(app, alice, member, "remove")))
        {
            ended.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        await using var back = await app.ConnectAsync(alice.Pc);
        foreach (var countdown in mayCount)
        {
            await back.SendTextAsync(OutcomeOf(app, back, countdown, "scheduled"));
            await ShouldCancelEachAsync(back, [countdown], answer: false);
        }

        async Task<Guid> FailASecondAsync()
        {
            var asking = app.SendAsync(
                HttpMethod.Post, $"{PcSharingApp.Prefix}/power?pcId={alice.Pc.Id}", member.Login.AccessToken,
                new { action = "SHUTDOWN", confirm = true, delaySeconds = 7200 });
            var command = how == "refused" ? await alice.Agent.AnswerAsync("device_pending") : await alice.Agent.NextAsync();
            if (how == "lost")
            {
                await alice.Agent.DisposeAsync();
            }

            using var failed = await PassTimeAsync(app, asking);
            failed.IsSuccessStatusCode.Should().BeFalse();
            return command.GetProperty("id").GetGuid();
        }

        async Task ShouldCancelEachAsync(FakeAgent agent, Guid[] countdowns, bool answer)
        {
            var cancelled = new List<Guid>();
            while (cancelled.Count < countdowns.Length)
            {
                var command = await agent.NextAsync();
                var countdown = command.GetProperty("body").GetProperty("countdownId").GetGuid();
                ShouldCancel(command, countdown, device);
                cancelled.Add(countdown);
                if (answer)
                {
                    var result = countdown == first
                        ? new JsonObject { ["ok"] = true }
                        : new JsonObject { ["ok"] = false, ["error"] = new JsonObject { ["code"] = "power_countdown_gone", ["message"] = "sem contagem" } };
                    await agent.SendTextAsync(agent.Envelope("command.result.v1", result, command.GetProperty("id").GetGuid()));
                }
            }

            cancelled.Should().BeEquivalentTo(countdowns);
        }
    }

    [Fact]
    public async Task AShutdownThatThePcTook_ReplacesTheOneBefore_AndOnlyItIsCancelled()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        await ScheduleAsync(app, alice, member.Login.AccessToken);
        await using (var db = app.App.Db())
        {
            // Only the request gets older: with the clock moved, the simulated PC would be taken as not answering.
            var before = app.App.Time.GetUtcNow().AddMinutes(-2);
            (await db.PcMemberShutdowns.ExecuteUpdateAsync(set => set.SetProperty(s => s.AskedAt, before), Ct)).Should().Be(1);
        }

        var (last, device) = await ScheduleAsync(app, alice, member.Login.AccessToken);

        var ending = EndAsync(app, alice, member, "remove");
        ShouldCancel(await alice.Agent.AnswerAsync(), last, device);
        using var ended = await ending.WaitAsync(FakeAgent.Patience, Ct);

        ended.StatusCode.Should().Be(HttpStatusCode.NoContent);
        await app.NothingReachedAsync(alice);
    }

    /// <summary>The list of PCs is kept for a few seconds: another instance may have removed the member meanwhile.</summary>
    [Fact]
    public async Task AShutdownThatCannotBeWritten_IsNotSent()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        await app.StatusAsync(member.Login.AccessToken, alice.Pc.Id);
        await using (var db = app.App.Db())
        {
            var now = app.App.Time.GetUtcNow();
            (await db.PcMembers.ExecuteUpdateAsync(set => set.SetProperty(m => m.RemovedAt, now), Ct)).Should().Be(1);
        }

        using var refused = await app.SendAsync(
            HttpMethod.Post, $"{PcSharingApp.Prefix}/power?pcId={alice.Pc.Id}", member.Login.AccessToken,
            new { action = "SHUTDOWN", confirm = true, delaySeconds = 3600 });

        await refused.ShouldBeProblemAsync(HttpStatusCode.Forbidden, "pc-not-shared");
        await app.NothingReachedAsync(alice);
    }

    /// <summary>The clock moves until the request ends: what it waits for in the PC never comes.</summary>
    private static async Task<HttpResponseMessage> PassTimeAsync(TransportApp app, Task<HttpResponseMessage> request)
    {
        while (!request.IsCompleted)
        {
            app.App.Time.Advance(TimeSpan.FromSeconds(1));
            await Task.WhenAny(request, Task.Delay(TimeSpan.FromMilliseconds(50), Ct));
        }

        return await request;
    }

    private static string OutcomeOf(TransportApp app, FakeAgent agent, Guid countdown, string outcome) =>
        agent.Envelope("pc.power.outcome.v1", new JsonObject
        {
            ["countdownId"] = countdown,
            ["action"] = "SHUTDOWN",
            ["outcome"] = outcome,
            ["at"] = app.App.Time.GetUtcNow().AddHours(1).UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ss.fffZ", System.Globalization.CultureInfo.InvariantCulture),
        });

    internal static async Task<(Guid Countdown, string? Device)> ScheduleAsync(TransportApp app, PcOwner owner, string bearer)
    {
        var (command, status, body) = await app.RunAsync(
            owner.Agent, "power", new { action = "SHUTDOWN", confirm = true, delaySeconds = 3600 }, bearer, owner.Pc.Id);
        status.Should().Be(HttpStatusCode.OK);
        body!.Value.GetProperty("countdownId").GetGuid().Should().Be(command.GetProperty("id").GetGuid());
        return (command.GetProperty("id").GetGuid(), command.GetProperty("deviceId").GetString());
    }

    private static void ShouldCancel(JsonElement command, Guid countdown, string? device)
    {
        TypeOf(command).Should().Be("pc.power.v1");
        command.GetProperty("body").GetProperty("action").GetString().Should().Be("CANCEL_SHUTDOWN");
        command.GetProperty("body").GetProperty("countdownId").GetGuid().Should().Be(countdown);
        command.GetProperty("deviceId").GetString().Should().Be(device).And.NotBeNull("the PC only listens to the device that asked");
    }

    [Fact]
    public async Task RemovingThePc_ClosesTheChannelOfTheMemberBeforeTheConnection()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken);
        await app.RunAsync(alice.Agent, "key", new { key = "ALT", action = "DOWN" }, member.Login.AccessToken);
        var (control, _) = await app.OpenChannelAsync(alice, member.Login.AccessToken);

        using (var removed = await app.SendAsync(
            HttpMethod.Post, $"/api/v1/devices/agents/{alice.Pc.Id}/revoke-own", alice.Bearer, new { }))
        {
            removed.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        var arrived = new[] { await alice.Agent.NextAsync(), await alice.Agent.NextAsync() };
        arrived.Select(TypeOf).Should().BeEquivalentTo("pc.rtc.close.v1", "pc.key.v2");
        arrived.Single(m => TypeOf(m) == "pc.rtc.close.v1").GetProperty("body").GetProperty("sessionId").GetGuid().Should().Be(control);
        using var after = await app.SendAsync(
            HttpMethod.Post, $"/api/v1/pc/key?pcId={alice.Pc.Id}", member.Login.AccessToken, new { key = "ENTER" });
        after.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await app.StatusAsync(member.Login.AccessToken)).GetProperty("available").GetBoolean().Should().BeFalse();
    }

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

    [Fact]
    public async Task APcThatDoesNotAnswerTheCancel_IsShownToTheOwnerAsWaiting_AndIsToldAgain()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        var (countdown, device) = await ScheduleAsync(app, alice, member.Login.AccessToken);

        var ending = EndAsync(app, alice, member, "remove");
        ShouldCancel(await alice.Agent.NextAsync(), countdown, device);
        while (!ending.IsCompleted)
        {
            app.App.Time.Advance(TimeSpan.FromSeconds(1));
            await Task.WhenAny(ending, Task.Delay(TimeSpan.FromMilliseconds(50), Ct));
        }

        using var ended = await ending;
        ended.StatusCode.Should().Be(HttpStatusCode.NoContent, "the access ends whatever the PC does");
        (await app.StatusAsync(alice.Bearer)).GetProperty("schedule").GetProperty("countdownId").GetGuid().Should().Be(countdown);

        await alice.Agent.SendTextAsync(OutcomeOf(app, alice.Agent, countdown, "scheduled"));
        ShouldCancel(await alice.Agent.NextAsync(), countdown, device);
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

    [Theory]
    [InlineData("remove")]
    [InlineData("pause")]
    public async Task AKeyPressedWhileTheAccessEnds_IsReleased_AlsoWhenTheAppDropsTheRequest(string how)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken);
        using var dropped = new CancellationTokenSource();
        var pressing = app.App.SendAsync(
            HttpMethod.Post, $"{PcSharingApp.Prefix}/key?pcId={alice.Pc.Id}", new { key = "ALT", action = "DOWN" },
            member.Login.AccessToken, abandon: dropped.Token);
        TypeOf(await alice.Agent.NextAsync()).Should().Be("pc.key.v2");

        using (var ended = await EndAsync(app, alice, member, how))
        {
            ended.IsSuccessStatusCode.Should().BeTrue();
        }

        ShouldRelease(await alice.Agent.NextAsync());

        // The key may still be on its way when that release goes: the request that pressed it, on ending, releases it after.
        await dropped.CancelAsync();
        await FluentActions.Awaiting(() => pressing).Should().ThrowAsync<OperationCanceledException>();
        ShouldRelease(await alice.Agent.NextAsync());

        static void ShouldRelease(JsonElement message)
        {
            TypeOf(message).Should().Be("pc.key.v2");
            message.GetProperty("body").GetRawText().Should().Contain("ALT").And.Contain("UP");
        }
    }

    [Fact]
    public async Task ChangingTheScopes_AsksForTheConfirmationOnlyToGiveMore()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        var url = PcSharingApp.PcUrl(alice.Pc.Id, $"members/{member.UserId}");
        var fresh = (await app.App.LoginAsync(alice.Session)).AccessToken;

        using (var wider = await app.SendAsync(HttpMethod.Put, url, fresh, PcSharingApp.Scopes("power", "screen")))
        {
            await wider.ShouldBeProblemAsync(HttpStatusCode.Forbidden, "step-up-required");
        }

        using (var narrower = await app.SendAsync(HttpMethod.Put, url, fresh, PcSharingApp.Scopes()))
        {
            narrower.StatusCode.Should().Be(HttpStatusCode.OK);
            (await DevicesApp.JsonAsync(narrower)).Texts("scopes").Should().Equal("control");
        }

        using (var confirmed = await app.SendAsync(HttpMethod.Put, url, alice.Bearer, PcSharingApp.Scopes("screen")))
        {
            confirmed.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        using (var invalid = await app.SendAsync(HttpMethod.Put, url, alice.Bearer, PcSharingApp.Scopes("files")))
        {
            invalid.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        }

        using var stranger = await app.SendAsync(
            HttpMethod.Put, PcSharingApp.PcUrl(alice.Pc.Id, $"members/{Guid.NewGuid()}"), alice.Bearer, PcSharingApp.Scopes("screen"));
        stranger.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await app.ItemsAsync(alice.Bearer, alice.Pc.Id, "members")).Should().ContainSingle().Which.Texts("scopes").Should().Equal("control", "screen");
    }

    [Fact]
    public async Task TheOwnerSeesTheMembers_AndWhatEachOneDid()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        var since = app.App.Time.GetUtcNow();
        var before = (await app.ItemsAsync(alice.Bearer, alice.Pc.Id, "members")).Should().ContainSingle().Subject;
        before.GetProperty("userId").GetGuid().Should().Be(member.UserId);
        before.GetProperty("displayName").GetString().Should().NotBeNullOrEmpty();
        before.GetProperty("since").GetDateTimeOffset().Should().Be(since);
        before.GetProperty("lastUsedAt").ValueKind.Should().Be(JsonValueKind.Null);

        app.App.Time.Advance(TimeSpan.FromSeconds(1));
        await app.RunAsync(alice.Agent, "power", new { action = "LOCK" }, member.Login.AccessToken);
        (await app.ItemsAsync(alice.Bearer, alice.Pc.Id, "members")).Single()
            .GetProperty("lastUsedAt").GetDateTimeOffset().Should().Be(since.AddSeconds(1));

        app.App.Time.Advance(TimeSpan.FromSeconds(1));
        using (var narrowed = await EndAsync(app, alice, member, "narrow"))
        {
            // From power to screen: it gives something, and Alice confirmed when she paired the PC.
            narrowed.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        app.App.Time.Advance(TimeSpan.FromSeconds(1));
        using (await EndAsync(app, alice, member, "remove"))
        {
        }

        app.App.Time.Advance(TimeSpan.FromSeconds(1));
        await app.ShareAsync(alice, member.Login.AccessToken);
        app.App.Time.Advance(TimeSpan.FromSeconds(1));
        using (await EndAsync(app, alice, member, "leave"))
        {
        }

        var history = await app.ItemsAsync(alice.Bearer, alice.Pc.Id, "history");
        history.Select(h => h.GetProperty("action").GetString()).Should().ContainInOrder(
            "pc_member_left", "pc_share_accepted", "pc_member_removed", "pc_member_changed", "pc_lock", "pc_share_accepted");
        var lockLine = history.Single(h => h.GetProperty("action").GetString() == "pc_lock");
        lockLine.GetProperty("userId").GetGuid().Should().Be(member.UserId);
        lockLine.GetProperty("displayName").GetString().Should().Be(before.GetProperty("displayName").GetString());
        var removal = history.Single(h => h.GetProperty("action").GetString() == "pc_member_removed");
        removal.GetProperty("userId").GetGuid().Should().Be(alice.Session.UserId);
        removal.GetProperty("memberId").GetGuid().Should().Be(member.UserId);
        history.Should().OnlyContain(h => !h.GetRawText().Contains("secret"));
    }
}
