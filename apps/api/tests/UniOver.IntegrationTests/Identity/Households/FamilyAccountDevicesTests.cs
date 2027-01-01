using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Http;
using Microsoft.IdentityModel.JsonWebTokens;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.PcSharing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Host.Climate;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Shopping;
using UniOver.IntegrationTests.Training;
using UniOver.IntegrationTests.Tv;
using UniOver.Modules.Identity.Domain;

namespace UniOver.IntegrationTests.Identity.Households;

/// <summary>An account created by a link uses the computer and the TV it connects, and nothing of anybody else beyond what it was given.</summary>
[Collection(PostgresGroup.Name)]
public sealed class FamilyAccountDevicesTests(PostgresFixture postgres)
{
    private const string Pc = "module:pc";
    private const string Tv = "module:tv";
    private const string Guests = "/api/v1/identity/guests";

    /// <summary>What the web offers as the whole access (<c>COMPLETE_ACCESS</c> in <c>people-permissions.ts</c>).</summary>
    private static readonly string[] CompleteAccess =
    [
        Tv, "tv:control", "tv:power", "tv:launch", "tv:edit-shortcuts", "module:training", "module:shopping", Pc, "pc:screen", "pc:files",
    ];

    private static readonly string[] PcScopes = ["control", "screen", "power"];
    private static readonly string[] TvScopes = ["control", "power", "launch"];
    private static readonly object Key = new { key = "ENTER" };
    private static readonly object OnlyControl = PcSharingApp.Scopes("control");
    private static readonly object OnlyShopping = new { permissions = new List<string> { "module:shopping" } };

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private sealed record Holder(PcOwner Owner, Guid Tv) : IAsyncDisposable
    {
        public GuestSession Session => Owner.Session;

        public Guid PcId => Owner.Pc.Id;

        public ValueTask DisposeAsync() => Owner.DisposeAsync();
    }

    /// <summary>Every module at work, with an administrator who has a PC, a TV, a shopping list and an air conditioner.</summary>
    private sealed class Scene(TransportApp app, GuestSession admin, FakeAgent adminAgent, Guid adminTv) : IAsyncDisposable
    {
        public TransportApp App { get; } = app;

        public GuestSession Admin { get; } = admin;

        public Guid AdminPc => App.Agent.Id;

        public Guid AdminTv { get; } = adminTv;

        public async Task<(int Status, JsonElement Body)> SendAsync(string method, string url, GuestSession? who, object? body = null)
        {
            using var response = await App.App.SendAsync(new HttpMethod(method), url, body, who?.Login.AccessToken);
            return ((int)response.StatusCode, response.Content.Headers.ContentLength is 0 ? default : await JsonOrNothingAsync(response));
        }

        public async Task<int> StatusAsync(string method, string url, GuestSession who, object? body = null) =>
            (await SendAsync(method, url, who, body)).Status;

        public async Task<JsonElement> OkAsync(string method, string url, GuestSession who, object? body = null)
        {
            var (status, answer) = await SendAsync(method, url, who, body);
            status.Should().Be(200, $"{method} {url}: {answer}");
            return answer;
        }

        /// <summary>The account connects its PC, and the TV of it.</summary>
        public async Task<Holder> ConnectAsync(GuestSession who, string label)
        {
            var owner = await App.ConnectOwnAsync(who, label, createTv: true);
            return new Holder(owner, await TvOfAsync(App, owner.Pc.Slug));
        }

        /// <summary>The family of the account, with nothing shared.</summary>
        public async Task FamilyOfAsync(GuestSession holder)
        {
            await ConfirmAsync(holder);
            await OkAsync("POST", HouseholdKit.Route, holder, new { name = "Casa" });
        }

        /// <summary>A person without an account opens a link of the family and creates one.</summary>
        public async Task<GuestSession> NewAccountAsync(GuestSession holder, object? invite = null)
        {
            var link = await OkAsync("POST", HouseholdKit.Route + "/invites", holder, invite ?? HouseholdKit.Forever);
            var (email, password) = (GuestSeed.NewEmail(), GuestSeed.NewPassword());
            using var request = new HttpRequestMessage(HttpMethod.Post, HouseholdKit.Route + "/invites/accept-new")
            {
                Content = JsonContent.Create(new { token = link.GetProperty("token").GetString(), name = "Nina", email, password }),
            };
            request.Headers.Add(IdentityApp.ClientHeader, "web");
            using var response = await App.App.Client.SendAsync(request, Ct);
            var login = await GuestSeed.ReadLoginAsync(response);
            var account = new GuestSession(TrainingApp.UserIdOf(login), email, password, login);
            await ConfirmAsync(account);
            return account;
        }

        public async Task ConfirmAsync(GuestSession who, params string[] actions)
        {
            var session = Guid.Parse(new JsonWebToken(who.Login.AccessToken).GetClaim("sid").Value);
            await using var db = IdentityApp.CreateContext(App.App.Database.OwnerConnection);
            db.StepUpConfirmations.AddRange((actions.Length == 0 ? [HouseholdKit.InviteAction, HouseholdKit.ManageAction] : actions)
                .Select(a => StepUpConfirmation.Create(who.UserId, session, a, App.App.Time.GetUtcNow(), TimeSpan.FromDays(3))));
            await db.SaveChangesAsync(Ct);
        }

        public async Task<IReadOnlyList<Guid>> PcsAsync(GuestSession who) =>
            (await App.StatusAsync(who.Login.AccessToken)).GetProperty("pcs") is { ValueKind: JsonValueKind.Array } pcs
                ? [.. pcs.EnumerateArray().Select(p => p.GetProperty("agentId").GetGuid())]
                : [];

        public async Task<IReadOnlyList<Guid>> TvsAsync(GuestSession who) =>
            [.. (await OkAsync("GET", "/api/v1/tv/tvs", who)).GetProperty("items").EnumerateArray().Select(t => t.GetProperty("id").GetGuid())];

        public Task<int> TvStateAsync(GuestSession who, Guid tv) => StatusAsync("GET", $"/api/v1/tv/state?tvId={tv}", who);

        /// <summary>The PC and the TV answer as ones that do not exist, in the lists, by their id and to who tries to share them.</summary>
        public async Task ShouldNotReachAsync(GuestSession who, Guid pc, Guid tv)
        {
            (await PcsAsync(who)).Should().NotContain(pc);
            (await TvsAsync(who)).Should().NotContain(tv);
            (await StatusAsync("POST", $"/api/v1/pc/key?pcId={pc}", who, Key)).Should().Be(404);
            (await StatusAsync("POST", $"/api/v1/pc/pcs/{pc}/share-links", who, OnlyControl)).Should().BeOneOf(403, 404);
            (await TvStateAsync(who, tv)).Should().Be(404);
            foreach (var (path, body) in new (string, object?)[] { ("keys", new { key = "HOME" }), ("power/off", null) })
            {
                (await StatusAsync("POST", $"/api/v1/tv/{path}?tvId={tv}", who, body)).Should().Be(404, path);
            }

            await ShouldNotGiveAsync(who, pc, tv);
        }

        /// <summary>Neither the PC nor the TV is offered to the family of the account, by the family or by a link.</summary>
        public async Task ShouldNotGiveAsync(GuestSession who, Guid pc, Guid tv)
        {
            (await OkAsync("GET", HouseholdKit.Route + "/things", who)).EnumerateArray()
                .SelectMany(m => m.GetProperty("things").EnumerateArray()).Select(t => t.GetProperty("id").GetGuid())
                .Should().NotContain([pc, tv]);
            foreach (var share in new object[] { Share(Pc, pc, "control"), Share(Tv, tv, "control") })
            {
                (await StatusAsync("PUT", HouseholdKit.Route + "/shares", who, new { shares = new[] { share } })).Should().Be(400);
                (await StatusAsync("POST", HouseholdKit.Route + "/invites", who, new { kind = "guest", length = "day", shares = new[] { share } }))
                    .Should().Be(400);
            }

            (await StatusAsync("POST", $"/api/v1/pc/pcs/{pc}/share-links", who, OnlyControl)).Should().BeOneOf(403, 404);
            (await StatusAsync("POST", $"/api/v1/tv/tvs/{tv}/share-links", who, new { })).Should().BeOneOf(403, 404);
        }

        public async ValueTask DisposeAsync()
        {
            await adminAgent.DisposeAsync();
            await App.DisposeAsync();
        }
    }

    private static object Share(string module, Guid? itemId, params string[] scopes) => new { module, itemId, scopes };

    private static async Task<JsonElement> JsonOrNothingAsync(HttpResponseMessage response)
    {
        var text = await response.Content.ReadAsStringAsync(Ct);
        return text.Length == 0 ? default : JsonDocument.Parse(text).RootElement.Clone();
    }

    private static async Task<Guid> TvOfAsync(TransportApp app, string slug)
    {
        await using var db = TvApp.CreateContext(app.App.Database.OwnerConnection);
        return await db.Tvs.Where(t => t.AgentSlug == slug).Select(t => t.Id).SingleAsync(Ct);
    }

    private async Task<Scene> StartAsync(params (string Name, string Value)[] settings)
    {
        var all = ClimateKit.Settings();
        all["RateLimiting:household-invite:Permitted"] = "100000";
        all["RateLimiting:commands:Permitted"] = "100000";
        foreach (var (name, value) in settings)
        {
            all[name] = value;
        }

        var maker = new FakeMaker();
        var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions
        {
            PcScreen = true,
            MoreModules = [TrainingApp.CreateContext, TrainingApp.CreateShoppingContext, TrainingApp.CreateClimateContext],
            ExtraSettings = all,
            ConfigureServices = services => services.Configure<HttpClientFactoryOptions>(
                "climate-maker", http => http.HttpMessageHandlerBuilderActions.Add(builder => builder.PrimaryHandler = maker)),
        });
        var admin = new GuestSession(TrainingApp.UserIdOf(app.Login), app.App.OwnerEmail, app.App.OwnerPassword, app.Login);
        var scene = new Scene(app, admin, await app.ConnectAsync(app.Agent), await TvOfAsync(app, app.Agent.Slug));
        (await scene.PcsAsync(admin)).Should().Equal(app.Agent.Id);
        (await scene.StatusAsync("PUT", ClimateKit.Base + "/connection", admin, new { token = ClimateKit.Token, country = "BR" })).Should().Be(204);
        await AddProductAsync(scene, admin, "Café do administrador");
        return scene;
    }

    private static async Task AddProductAsync(Scene scene, GuestSession who, string name) => await scene.OkAsync(
        "PUT", $"{ShoppingClient.Base}/products/{Guid.NewGuid()}", who, new { operationId = Guid.NewGuid(), name, section = "Mercearia" });

    // ---- what is its own ----

    [Fact]
    public async Task ANewAccount_UsesThePcAndTheTvItConnects()
    {
        await using var scene = await StartAsync();
        await scene.FamilyOfAsync(scene.Admin);
        var nina = await scene.NewAccountAsync(scene.Admin);

        await using var own = await scene.ConnectAsync(nina, "Nina");

        (await scene.StatusAsync("GET", "/api/v1/pc/status", nina)).Should().Be(200);
        (await scene.TvStateAsync(nina, own.Tv)).Should().Be(200);
        (await scene.PcsAsync(nina)).Should().Equal(own.PcId);
        (await scene.TvsAsync(nina)).Should().Equal(own.Tv);
        (await scene.App.RunAsync(own.Owner.Agent, "key", Key, own.Owner.Bearer)).Status.Should().Be(HttpStatusCode.NoContent);
        var (control, _) = await scene.App.OpenChannelAsync(own.Owner, own.Owner.Bearer);
        await scene.App.OpenChannelAsync(own.Owner, own.Owner.Bearer, control);
        (await scene.StatusAsync("POST", "/api/v1/pc/files/list", nina, new { })).Should().Be(403, "the files are not in the list");
    }

    [Fact]
    public async Task WhatTheAdministratorTookAway_DoesNotComeBackWithANewPc()
    {
        await using var scene = await StartAsync();
        await scene.FamilyOfAsync(scene.Admin);
        var nina = await scene.NewAccountAsync(scene.Admin);
        await scene.ConfirmAsync(scene.Admin, StepUpActions.PermissionsChange);
        await scene.OkAsync("PUT", $"{Guests}/{nina.UserId}/permissions", scene.Admin, OnlyShopping);

        await using var own = await scene.ConnectAsync(nina, "Nina");

        (await scene.StatusAsync("GET", "/api/v1/pc/status", nina)).Should().Be(403);
        (await scene.TvStateAsync(nina, own.Tv)).Should().Be(403);
    }

    [Fact]
    public async Task ANewAccount_SharesItsPcWithItsOwnFamily()
    {
        await using var scene = await StartAsync();
        await scene.FamilyOfAsync(scene.Admin);
        var nina = await scene.NewAccountAsync(scene.Admin);
        await using var own = await scene.ConnectAsync(nina, "Nina");
        await scene.FamilyOfAsync(nina);
        await scene.OkAsync("PUT", HouseholdKit.Route + "/shares", nina, new { shares = new[] { Share(Pc, own.PcId, "control", "screen") } });

        var otto = await scene.NewAccountAsync(nina);

        (await scene.PcsAsync(otto)).Should().Equal(own.PcId);
        (await scene.App.RunAsync(own.Owner.Agent, "key", Key, otto.Login.AccessToken, own.PcId)).Status.Should().Be(HttpStatusCode.NoContent);
        var (control, _) = await scene.App.OpenChannelAsync(own.Owner, otto.Login.AccessToken);
        await scene.App.OpenChannelAsync(own.Owner, otto.Login.AccessToken, control);
        (await scene.TvsAsync(otto)).Should().BeEmpty("only the PC was shared");
    }

    // ---- what is not ----

    [Theory]
    [InlineData("family")]
    [InlineData("guest")]
    public async Task ANewAccount_SeesNothingOfAnybody_BeyondWhatWasShared(string kind)
    {
        await using var scene = await StartAsync();
        await using var alice = await scene.ConnectAsync(await scene.App.PersonAsync("Alice", CompleteAccess), "Alice");
        await using var carol = await scene.ConnectAsync(await scene.App.PersonAsync("Carol", CompleteAccess), "Carol");
        await scene.FamilyOfAsync(alice.Session);
        var none = await scene.NewAccountAsync(alice.Session, new { kind, length = "day" });
        var one = await scene.NewAccountAsync(alice.Session, new { kind, length = "day", shares = new[] { Share(Pc, alice.PcId, "control") } });

        foreach (var (pc, tv) in new[] { (scene.AdminPc, scene.AdminTv), (carol.PcId, carol.Tv) })
        {
            await scene.ShouldNotReachAsync(none, pc, tv);
            await scene.ShouldNotReachAsync(one, pc, tv);
        }

        await scene.ShouldNotReachAsync(none, alice.PcId, alice.Tv);
        (await scene.PcsAsync(one)).Should().Equal(alice.PcId);
        (await scene.TvsAsync(one)).Should().BeEmpty();
        (await scene.TvStateAsync(one, alice.Tv)).Should().Be(404);
        foreach (var nina in new[] { none, one })
        {
            (await scene.StatusAsync("GET", ShoppingClient.Base + "/group", nina)).Should().Be(403);
            (await scene.StatusAsync("GET", ClimateKit.Base + "/units", nina)).Should().Be(403);
            (await scene.StatusAsync("GET", "/api/v1/training/routines", nina)).Should().Be(403);
        }

        // The own screen and shutdown do not open what was given without them.
        var (control, _) = await scene.App.OpenChannelAsync(alice.Owner, one.Login.AccessToken);
        (await scene.StatusAsync("POST", $"/api/v1/pc/rtc/offer?pcId={alice.PcId}", one, PcSharingApp.AttachedOffer("screen", control))).Should().Be(403);
        (await scene.StatusAsync("POST", $"/api/v1/pc/power?pcId={alice.PcId}", one, new { action = "LOCK" })).Should().Be(403);
    }

    [Fact]
    public async Task ATvGivenWithoutThePower_IsNotTurnedOffWithTheOwnPermission()
    {
        await using var scene = await StartAsync();
        await scene.FamilyOfAsync(scene.Admin);

        var nina = await scene.NewAccountAsync(
            scene.Admin, new { kind = "guest", length = "day", shares = new[] { Share(Tv, scene.AdminTv, "control") } });

        (await scene.TvStateAsync(nina, scene.AdminTv)).Should().Be(200);
        (await scene.StatusAsync("POST", $"/api/v1/tv/power/off?tvId={scene.AdminTv}", nina)).Should().Be(403);
    }

    [Fact]
    public async Task WhatANewAccountReceived_IsNotSharedAgain()
    {
        await using var scene = await StartAsync();
        await scene.FamilyOfAsync(scene.Admin);
        await scene.OkAsync("PUT", HouseholdKit.Route + "/shares", scene.Admin, new { shares = new[] { Share(Pc, null, PcScopes), Share(Tv, null, TvScopes) } });
        var nina = await scene.NewAccountAsync(scene.Admin);
        (await scene.PcsAsync(nina)).Should().Equal(scene.AdminPc);
        (await scene.TvsAsync(nina)).Should().Equal(scene.AdminTv);
        await scene.FamilyOfAsync(nina);

        await scene.ShouldNotGiveAsync(nina, scene.AdminPc, scene.AdminTv);

        // Giving everything of the module gives what is hers, and she has nothing yet.
        await scene.OkAsync("PUT", HouseholdKit.Route + "/shares", nina, new { shares = new[] { Share(Pc, null, PcScopes), Share(Tv, null, TvScopes) } });
        await scene.ShouldNotReachAsync(await scene.NewAccountAsync(nina), scene.AdminPc, scene.AdminTv);
    }

    [Fact]
    public async Task WhatEndsInTheFamily_EndsForANewAccount_WhoKeepsItsOwn()
    {
        await using var scene = await StartAsync();
        await scene.FamilyOfAsync(scene.Admin);
        var nina = await scene.NewAccountAsync(scene.Admin, new
        {
            kind = "guest",
            length = "hours:1",
            shares = new[] { Share(Pc, null, PcScopes), Share(Tv, null, TvScopes) },
        });
        await using var own = await scene.ConnectAsync(nina, "Nina");
        (await scene.PcsAsync(nina)).Should().BeEquivalentTo([scene.AdminPc, own.PcId]);
        (await scene.TvsAsync(nina)).Should().BeEquivalentTo([scene.AdminTv, own.Tv]);

        scene.App.App.Time.Advance(TimeSpan.FromHours(1));
        nina = nina with { Login = await scene.App.App.LoginAsync(nina) };
        await scene.ConfirmAsync(nina);

        (await scene.PcsAsync(nina)).Should().Equal(own.PcId);
        (await scene.TvsAsync(nina)).Should().Equal(own.Tv);
        await scene.ShouldNotReachAsync(nina, scene.AdminPc, scene.AdminTv);
    }

    [Fact]
    public async Task ALimitOfUseAndAPause_CloseWhatANewAccountHasOfItsOwn()
    {
        await using var scene = await StartAsync();
        await scene.FamilyOfAsync(scene.Admin);
        var nina = await scene.NewAccountAsync(scene.Admin);
        await using var own = await scene.ConnectAsync(nina, "Nina");
        (await ReadAsync()).Should().Be((200, 200));

        await LimitAsync(0);
        (await ReadAsync()).Should().Be((403, 403));
        await LimitAsync(null);
        (await ReadAsync()).Should().Be((200, 200));

        (await scene.StatusAsync("POST", $"{Guests}/{nina.UserId}/pause", scene.Admin)).Should().Be(204);
        var (pc, tv) = await ReadAsync();
        pc.Should().BeOneOf(401, 403);
        tv.Should().BeOneOf(401, 403);

        async Task<(int Pc, int Tv)> ReadAsync() =>
            (await scene.StatusAsync("GET", "/api/v1/pc/status", nina), await scene.TvStateAsync(nina, own.Tv));

        Task LimitAsync(int? minutes)
        {
            var days = Enum.GetNames<DayOfWeek>().Select(d => new { day = d.ToLowerInvariant(), minutes }).Where(_ => minutes is not null).ToArray();
            return scene.OkAsync(
                "PUT", $"{Guests}/{nina.UserId}/limits", scene.Admin, new { modules = new[] { new { module = Pc, days }, new { module = Tv, days } } });
        }
    }

    /// <summary>The same for who came by the invite of an account, with every permission that the web offers.</summary>
    [Fact]
    public async Task AnInvitedAccountWithTheWholeAccess_SeesNothingOfTheAdministrator()
    {
        await using var scene = await StartAsync();
        var bruno = await scene.App.PersonAsync("Bruno", CompleteAccess);
        await scene.FamilyOfAsync(bruno);

        await scene.ShouldNotReachAsync(bruno, scene.AdminPc, scene.AdminTv);

        // The same after connecting things of their own.
        await using var own = await scene.ConnectAsync(bruno, "Bruno");
        await AddProductAsync(scene, bruno, "Café do convidado");
        await scene.ShouldNotReachAsync(bruno, scene.AdminPc, scene.AdminTv);
        (await scene.PcsAsync(bruno)).Should().Equal(own.PcId);
        (await scene.TvsAsync(bruno)).Should().Equal(own.Tv);

        var (list, listOfAdmin) = (await GroupAsync(bruno), await GroupAsync(scene.Admin));
        list.Should().NotBe(listOfAdmin);
        (await scene.OkAsync("GET", ShoppingClient.Base + "/changes?after=0", bruno)).ToString()
            .Should().Contain("Café do convidado").And.NotContain("Café do administrador");
        (await scene.StatusAsync("PUT", ShoppingClient.Base + "/group/open", bruno, new { holderId = scene.Admin.UserId })).Should().BeInRange(400, 499);
        (await scene.StatusAsync("GET", ClimateKit.Base + "/units", bruno)).Should().Be(403);
        (await scene.StatusAsync("GET", Guests, bruno)).Should().Be(403);

        async Task<Guid> GroupAsync(GuestSession who) =>
            (await scene.OkAsync("GET", ShoppingClient.Base + "/group", who)).GetProperty("id").GetGuid();
    }
}
