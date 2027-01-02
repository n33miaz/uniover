using System.Net;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Tvs;
using UniOver.Modules.Tv.Ports;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// The PC of a saved TV no longer reaches it and another connected PC of the same account does: the TV goes to that PC by itself, and
/// only when it is surely the same TV.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TvPcSwitchTests(PostgresFixture postgres)
{
    private const string TvAddress = "192.168.0.20";
    private const string AnotherTv = "1111222233334444";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>A TV of the account on <c>Current</c>, and <c>Spare</c>, which has none and which the TV obeyed before.</summary>
    private sealed record Scene(TvApp App, GuestSession Owner, Guid Tv, PairedAgent Current, PairedAgent Spare)
    {
        public string Bearer => Owner.Login.AccessToken;

        public static async Task<Scene> SetAsync(TvApp app, string nearbyId = TvSharedPc.FoundTv, bool spareObeyed = true)
        {
            var owner = await TvSharedPc.PersonAsync(app, "Sogro", 150);
            var current = await TvRouteOwnership.PcOfAsync(app, owner.UserId, "PC do Quarto");
            var spare = await TvRouteOwnership.PcOfAsync(app, owner.UserId, "PC da Sala");
            var scene = new Scene(app, owner, await TvOpenScene.AddTvAsync(app, current.Slug, owner.UserId, nearbyId), current, spare);
            if (spareObeyed)
            {
                await scene.ObeyedAsync(spare);
            }

            return scene;
        }

        /// <summary>The TV obeyed an order that went through this PC, so it gave it its permission.</summary>
        public async Task ObeyedAsync(PairedAgent pc)
        {
            await using var db = App.Db();
            db.CommandAudit.Add(CommandAuditEntry.Create(
                Owner.UserId, pc.Slug, TvCommandNames.Key, "HOME", ok: true, errorCode: null, latencyMs: 20, new ClientInfo(null, null),
                App.Time.GetUtcNow(), Tv));
            await db.SaveChangesAsync(Ct);
        }

        /// <summary>The PC of the TV says where its TV is, as every agent does when it connects.</summary>
        public async Task<FakeAgent> ConnectCurrentAsync()
        {
            var agent = await App.ConnectAsync(Current);
            await agent.SendTextAsync(agent.Envelope(
                "agent.hello.v1",
                new JsonObject
                {
                    ["agentVersion"] = "2.0.0",
                    ["capabilities"] = new JsonArray([.. TvSharedPc.Driving.Select(c => (JsonNode)JsonValue.Create(c)!)]),
                    ["os"] = "Windows 11 (10.0.26200)",
                    ["tv"] = new JsonObject { ["kind"] = "android", ["host"] = TvAddress },
                }));
            // A PC that left keeps its host in the presence, so only a connected one counts.
            await TvApp.WaitUntilAsync(() => App.Presence.Get(Current.Slug) is { Connected: true, Host.TvHost: TvAddress }, "hello");
            return agent;
        }

        public Task<FakeAgent> ConnectSpareAsync() => TvSharedPc.ConnectAsync(App, Spare, TvSharedPc.Free);

        /// <summary>The PC of the TV was turned off longer ago than a restart takes.</summary>
        public async Task TurnCurrentOffAsync()
        {
            await (await ConnectCurrentAsync()).DisposeAsync();
            await TvApp.WaitUntilAsync(() => App.Presence.Get(Current.Slug)?.Connected == false, "the PC of the TV is off");
            App.Time.Advance(TimeSpan.FromMinutes(5));
        }

        /// <summary>The page of the TV reads it, as it does while somebody has it open.</summary>
        public async Task UseAsync(string? bearer = null)
        {
            using var response = await App.GetAsync($"/api/v1/tv/state?tvId={Tv}", bearer ?? Bearer);
            response.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        /// <summary>What a use of the TV starts, waited for.</summary>
        public async Task<bool> TryAsync()
        {
            await using var scope = App.Services.CreateAsyncScope();
            return await scope.ServiceProvider.GetRequiredService<TvPcSwitch>().TryAsync(Tv, Current.Slug, Ct);
        }

        /// <summary>The PC is here and says that it has no connection to its TV.</summary>
        public async Task<FakeAgent> LoseTheTvAsync()
        {
            var agent = await ConnectCurrentAsync();
            await agent.SendTextAsync(agent.Envelope("tv.state.v1", TvApp.StateBody("unknown", 10, connection: "disconnected")));
            var states = App.Services.GetRequiredService<ITvStateStore>();
            await TvApp.WaitUntilAsync(() => states.Last(Current.Slug)?.Connection == "disconnected", "the PC lost its TV");
            return agent;
        }

        /// <summary>The next command the PC sees is a search made now, and no other is under way.</summary>
        public async Task NothingReachedAsync(FakeAgent agent, PairedAgent pc, string? bearer = null)
        {
            var probe = TvSharedPc.SearchAsync(App, pc.Slug, bearer ?? Bearer);
            await FindAsync(agent);
            await TvPhoneAccessScene.StatusAsync(probe, "ok");
        }

        public async Task<string?> PcAsync() => (await TvRouteOwnership.ReadAsync(App, Tv))!.AgentSlug;
    }

    [Fact]
    public async Task WhenThePcOfTheTvIsOff_AnotherConnectedPcThatHasTheSameTv_TakesIt()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await Scene.SetAsync(app);
        var member = await TvSharedPc.PersonAsync(app, "Primo", 151);
        await TvRouteOwnership.ShareAsync(app, scene.Tv, member.UserId);
        await scene.TurnCurrentOffAsync();
        await using var spare = await scene.ConnectSpareAsync();

        await scene.UseAsync(member.Login.AccessToken);
        await TvSharedPc.AnswerSearchAsync(spare);
        var select = await TvPhoneAccessScene.ReceiveAsync(spare, "tv.select.v1");
        select.GetProperty("body").GetProperty("tvId").GetString().Should().Be(TvSharedPc.FoundTv);
        (await scene.PcAsync()).Should().Be(scene.Current.Slug, "the other PC did not confirm yet");
        await TvApp.ReplyAsync(spare, select);

        await TvApp.WaitUntilAsync(async () => await scene.PcAsync() == scene.Spare.Slug, "the TV goes to the other PC");
        var tv = (await TvRouteOwnership.ReadAsync(app, scene.Tv))!;
        (tv.NearbyId, tv.ParkedOn, tv.OwnerId, tv.Name).Should().Be((TvSharedPc.FoundTv, null, null, TvOpenScene.OtherName));

        // Who it was shared with keeps it, and the order goes to the PC that has it now.
        var key = app.PostAsync($"/api/v1/tv/keys?tvId={scene.Tv}", new { key = "HOME" }, member.Login.AccessToken);
        JsonElement command;
        do
        {
            // The PC also gets the settings of the TV it has now.
            command = await TvSharedPc.Within(TvApp.NextCommandAsync(spare));
        }
        while (!command.GetProperty("type").GetString()!.StartsWith("tv.key.", StringComparison.Ordinal));
        await TvApp.ReplyAsync(spare, command);
        (await TvSharedPc.Within(key)).EnsureSuccessStatusCode().Dispose();
    }

    /// <summary>The PC answers a search with these TVs.</summary>
    private static async Task FindAsync(FakeAgent agent, params (string Id, bool Controlled)[] tvs)
    {
        var command = await TvPhoneAccessScene.ReceiveAsync(agent, "tv.discover.v1");
        await agent.SendTextAsync(agent.Envelope(
            "tv.discovery.v1",
            new JsonObject
            {
                ["requestId"] = command.GetProperty("body").GetProperty("requestId").GetGuid(),
                ["tvs"] = new JsonArray([.. tvs.Select(tv => (JsonNode)new JsonObject
                {
                    ["id"] = tv.Id, ["kind"] = "android", ["name"] = TvOpenScene.OtherName, ["controlled"] = tv.Controlled,
                })]),
                ["at"] = "2026-12-26T12:00:00Z",
            },
            command.GetProperty("id").GetGuid()));
        await TvApp.ReplyAsync(agent, command);
    }

    private static string IdOf(string basis) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes("uniover-nearby:" + basis)))[..16];

    [Fact]
    public async Task WhenThePcOfTheTvIsHere_ButNoLongerFindsIt_TheOtherPcTakesIt()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await Scene.SetAsync(app);
        await using var spare = await scene.ConnectSpareAsync();
        await using var current = await scene.LoseTheTvAsync();

        var switching = scene.TryAsync();
        await FindAsync(current, (AnotherTv, false));
        await FindAsync(spare, (TvSharedPc.FoundTv, false));
        await TvSharedPc.AnswerAsync(spare, "tv.select.v1");

        (await TvSharedPc.Within(switching)).Should().BeTrue();
        (await scene.PcAsync()).Should().Be(scene.Spare.Slug);
    }

    [Fact]
    public async Task WhileThePcOfTheTvReachesIt_NoOtherPcIsAsked()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await Scene.SetAsync(app);
        await using var spare = await scene.ConnectSpareAsync();
        var current = await scene.ConnectCurrentAsync();

        await scene.UseAsync();
        await scene.NothingReachedAsync(spare, scene.Spare);

        // A restart of the PC is not the end of it.
        await current.DisposeAsync();
        await TvApp.WaitUntilAsync(() => app.Presence.Get(scene.Current.Slug)?.Connected == false, "the PC restarts");
        await scene.UseAsync();
        await scene.NothingReachedAsync(spare, scene.Spare);

        // It lost the connection for a moment, and still finds the TV.
        await using var back = await scene.LoseTheTvAsync();
        var looking = scene.TryAsync();
        await FindAsync(back, (TvSharedPc.FoundTv, true));
        (await TvSharedPc.Within(looking)).Should().BeFalse();
        await scene.NothingReachedAsync(spare, scene.Spare);
        (await scene.PcAsync()).Should().Be(scene.Current.Slug);
    }

    [Fact]
    public async Task APcThatIsOnlySharedWithTheOwnerOfTheTv_IsNotAsked()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await Scene.SetAsync(app);
        var neighbor = await TvSharedPc.PersonAsync(app, "Vizinha", 152);
        var shared = await TvRouteOwnership.PcOfAsync(app, neighbor.UserId, "PC da Vizinha");
        await TvSharedPc.ShareAsync(app, shared, scene.Owner.UserId);
        await scene.ObeyedAsync(shared);
        await scene.TurnCurrentOffAsync();
        await using var agent = await TvSharedPc.ConnectAsync(app, shared, TvSharedPc.Free);

        (await TvSharedPc.Within(scene.TryAsync())).Should().BeFalse();

        await scene.NothingReachedAsync(agent, shared, neighbor.Login.AccessToken);
        (await scene.PcAsync()).Should().Be(scene.Current.Slug);
    }

    [Fact]
    public async Task APcTheTvNeverObeyed_IsNotAskedAndDoesNotTakeIt()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await Scene.SetAsync(app, spareObeyed: false);
        await scene.TurnCurrentOffAsync();
        await using var spare = await scene.ConnectSpareAsync();

        (await TvSharedPc.Within(scene.TryAsync())).Should().BeFalse();

        await scene.NothingReachedAsync(spare, scene.Spare);
        (await scene.PcAsync()).Should().Be(scene.Current.Slug);
    }

    [Fact]
    public async Task WithTwoFreePcs_OnlyTheOneTheTvObeyedCanTakeIt_EvenWhenTheOtherComesFirst()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await Scene.SetAsync(app, spareObeyed: false);
        var third = await TvRouteOwnership.PcOfAsync(app, scene.Owner.UserId, "PC do Escritorio");
        PairedAgent[] ordered = [.. new[] { scene.Spare, third }.OrderBy(pc => pc.Slug, StringComparer.Ordinal)];
        var (never, allowed) = (ordered[0], ordered[1]);
        await scene.ObeyedAsync(allowed);
        await scene.TurnCurrentOffAsync();
        await using var other = await TvSharedPc.ConnectAsync(app, never, TvSharedPc.Free);
        await using var agent = await TvSharedPc.ConnectAsync(app, allowed, TvSharedPc.Free);

        // While the allowed one does not find the TV, it stays: the other is not a second choice.
        var looking = scene.TryAsync();
        await FindAsync(agent);
        (await TvSharedPc.Within(looking)).Should().BeFalse();
        await scene.NothingReachedAsync(other, never);

        var switching = scene.TryAsync();
        await FindAsync(agent, (TvSharedPc.FoundTv, false));
        await TvSharedPc.AnswerAsync(agent, "tv.select.v1");

        (await TvSharedPc.Within(switching)).Should().BeTrue();
        (await scene.PcAsync()).Should().Be(allowed.Slug);
    }

    /// <summary>The name is the same in every case.</summary>
    [Theory]
    [InlineData("another")]
    [InlineData("twice")]
    [InlineData("address")]
    [InlineData("address of a former agent")]
    public async Task ATvThatIsNotSurelyTheSame_IsNotTaken(string found)
    {
        var id = found switch
        {
            "address" => IdOf($"address:android:{TvAddress}"),
            "address of a former agent" => IdOf($"android:{TvAddress}"),
            _ => TvSharedPc.FoundTv,
        };
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await Scene.SetAsync(app, id);
        await scene.TurnCurrentOffAsync();
        await using var spare = await scene.ConnectSpareAsync();

        var looking = scene.TryAsync();
        await FindAsync(spare, found switch
        {
            "another" => [(AnotherTv, false)],
            "twice" => [(id, false), (id, false)],
            _ => [(id, false)],
        });

        (await TvSharedPc.Within(looking)).Should().BeFalse();
        await scene.NothingReachedAsync(spare, scene.Spare);
        (await scene.PcAsync()).Should().Be(scene.Current.Slug);
    }

    [Fact]
    public async Task ATvWithNoKnownIdentity_StartsNoSearch()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await Scene.SetAsync(app);
        await using (var db = app.Db())
        {
            await db.Tvs.Where(t => t.Id == scene.Tv).ExecuteUpdateAsync(set => set.SetProperty(t => t.NearbyId, (string?)null), Ct);
        }

        await scene.TurnCurrentOffAsync();
        await using var spare = await scene.ConnectSpareAsync();

        (await TvSharedPc.Within(scene.TryAsync())).Should().BeFalse();

        await scene.NothingReachedAsync(spare, scene.Spare);
    }

    [Fact]
    public async Task APcThatHasAnotherTv_KeepsIt()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await Scene.SetAsync(app);
        await scene.TurnCurrentOffAsync();
        await using var spare = await scene.ConnectSpareAsync();

        // One that nobody saved yet.
        var looking = scene.TryAsync();
        await FindAsync(spare, (TvSharedPc.FoundTv, false), (AnotherTv, true));
        (await TvSharedPc.Within(looking)).Should().BeFalse();
        await scene.NothingReachedAsync(spare, scene.Spare);

        var saved = await TvOpenScene.AddTvAsync(app, scene.Spare.Slug, scene.Owner.UserId, AnotherTv, "TV da Sala");
        (await TvSharedPc.Within(scene.TryAsync())).Should().BeFalse();
        await scene.NothingReachedAsync(spare, scene.Spare);
        (await scene.PcAsync()).Should().Be(scene.Current.Slug);
        var kept = (await TvRouteOwnership.ReadAsync(app, saved))!;
        (kept.AgentSlug, kept.NearbyId, kept.ParkedOn).Should().Be((scene.Spare.Slug, AnotherTv, null));
    }

    [Theory]
    [InlineData("refused")]
    [InlineData("lost")]
    [InlineData("back")]
    public async Task WhenTheOtherPcDoesNotConfirm_OrThePcOfTheTvComesBack_TheTvStays(string answer)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await Scene.SetAsync(app);
        await scene.TurnCurrentOffAsync();
        await using var spare = await scene.ConnectSpareAsync();

        var switching = scene.TryAsync();
        await FindAsync(spare, (TvSharedPc.FoundTv, false));
        var select = await TvPhoneAccessScene.ReceiveAsync(spare, "tv.select.v1");
        FakeAgent? back = null;
        if (answer == "lost")
        {
            await app.AdvanceWhilePendingAsync(switching);
        }
        else
        {
            back = answer == "back" ? await scene.ConnectCurrentAsync() : null;
            await TvApp.ReplyAsync(spare, select, answer == "refused" ? TvApp.Failed("tv_not_found") : null);
        }

        (await TvSharedPc.Within(switching)).Should().BeFalse();
        var tv = (await TvRouteOwnership.ReadAsync(app, scene.Tv))!;
        (tv.AgentSlug, tv.NearbyId, tv.ParkedOn).Should().Be((scene.Current.Slug, TvSharedPc.FoundTv, null));
        if (back is not null)
        {
            await back.DisposeAsync();
        }
    }

    [Fact]
    public async Task AfterALook_TheTvRests_HoweverMuchItIsUsed()
    {
        // Short enough for the session of the person to outlive it.
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions
        {
            ConfigureServices = services => services.PostConfigure<TvModuleOptions>(o => o.PcSwitchRestMinutes = 5),
        });
        var scene = await Scene.SetAsync(app);
        await scene.TurnCurrentOffAsync();
        await using var spare = await scene.ConnectSpareAsync();

        await scene.UseAsync();
        await FindAsync(spare);
        await TvApp.WaitUntilAsync(
            async () =>
            {
                await using var db = app.Db();
                return await db.CommandAudit.AnyAsync(c => c.AgentId == scene.Spare.Slug && c.Command != TvCommandNames.Key, Ct);
            },
            "the look ends");
        await scene.UseAsync();
        await scene.NothingReachedAsync(spare, scene.Spare);

        app.Time.Advance(TimeSpan.FromMinutes(5));
        await using var again = await scene.ConnectSpareAsync();
        // The connection still open already met that wait: the new one is in place when it replaces the old one.
        (await spare.WaitForCloseAsync()).Status.Should().Be((WebSocketCloseStatus)4409);
        await TvApp.WaitUntilAsync(() => app.Presence.Get(scene.Spare.Slug) is { HelloAt: not null }, "the new hello");
        await scene.UseAsync();
        await FindAsync(again);
    }
}
