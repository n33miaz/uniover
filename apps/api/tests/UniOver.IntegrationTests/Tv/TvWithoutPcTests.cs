using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv.Domain;

namespace UniOver.IntegrationTests.Tv;

/// <summary>A TV registered by the app belongs to the account by itself, with no PC behind it.</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvWithoutPcTests(PostgresFixture postgres)
{
    private const string TvsUrl = TvRouteOwnership.TvsUrl;
    private const string MigrationBefore = "20261223230000_AddTvAccountDefaults";

    private static readonly string[] Person =
        ["module:tv", "tv:control", "tv:power", "tv:launch", "tv:edit-shortcuts"];

    private static readonly object Layout = new
    {
        name = "Sala", buttonSize = "large", showMedia = true, showChannel = false, startPage = "directions",
        padSpeed = "normal", pillLayout = "sides", extraKeys = (string[]?)null, dismissedSuggestions = Array.Empty<string>(),
    };

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static string Hash(char digit) => new(digit, 64);

    [Fact]
    public async Task ATvWithoutPc_IsListedSharedLeftAndDeleted_AndNobodyElseSeesIt()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var owner = await app.NewGuestAsync("Sogro", Person, 200);
        var other = await app.NewGuestAsync("Primo", Person, 201);
        var tv = await RegisterAsync(app, owner, "TV da Sala", "roku", Hash('a'));

        var item = (await ListAsync(app, owner)).Should().ContainSingle().Subject;
        item.GetProperty("id").GetGuid().Should().Be(tv);
        item.GetProperty("name").GetString().Should().Be("TV da Sala");
        item.GetProperty("kind").GetString().Should().Be("roku");
        item.GetProperty("agentSlug").ValueKind.Should().Be(JsonValueKind.Null);
        item.GetProperty("isOwner").GetBoolean().Should().BeTrue();
        item.GetProperty("appOnly").GetBoolean().Should().BeTrue();
        item.GetProperty("isAccountDefault").GetBoolean().Should().BeTrue();
        item.GetProperty("isDefault").GetBoolean().Should().BeFalse("the default of the installation follows a PC");
        (await ListAsync(app, other)).Should().BeEmpty();
        await TvRouteOwnership.ShouldAnswerAsUnknownAsync(app, tv, other.Login.AccessToken);
        await TvRouteOwnership.ShouldAnswerAsUnknownAsync(app, tv, bearer: "");

        await TvRouteOwnership.ConfirmWithPasswordAsync(app, owner);
        await ShareAsync(app, owner, other, tv);
        var shared = (await ListAsync(app, other)).Should().ContainSingle().Subject;
        shared.GetProperty("isOwner").GetBoolean().Should().BeFalse();
        shared.GetProperty("appOnly").GetBoolean().Should().BeTrue();

        using (var remove = await app.SendAsync(
            HttpMethod.Put, $"{TvsUrl}/{tv}/members", new { userIds = Array.Empty<Guid>() }, owner.Login.AccessToken))
        {
            remove.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        (await ListAsync(app, other)).Should().BeEmpty();
        (await ListAsync(app, owner)).Should().ContainSingle();

        using (var delete = await app.SendAsync(HttpMethod.Delete, $"{TvsUrl}/{tv}", bearer: owner.Login.AccessToken))
        {
            delete.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        (await ListAsync(app, owner)).Should().BeEmpty();
        await using var db = app.Db();
        (await db.TvRemovalAudit.SingleAsync(r => r.TvId == tv, Ct)).Kind.Should().Be("roku");
    }

    [Fact]
    public async Task ALinkOfATvWithoutPc_GivesItToWhoAccepts_AndToNobodyElse()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var owner = await app.NewGuestAsync("Dono", Person, 220);
        var friend = await app.NewGuestAsync("Amigo", Person, 221);
        var stranger = await app.NewGuestAsync("Outro", Person, 222);
        var tv = await RegisterAsync(app, owner, "TV da Sala", "android", Hash('a'));
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, owner);

        var secret = await CreateLinkAsync(app, owner, tv);
        await CreateLinkAsync(app, owner, tv);
        var links = await LinksAsync(app, owner, tv);
        links.Should().HaveCount(2);
        // Newest first: the one nobody received is taken back.
        using (var revoke = await app.SendAsync(
            HttpMethod.Delete, $"{TvsUrl}/{tv}/share-links/{links[0].GetProperty("id").GetGuid()}", bearer: owner.Login.AccessToken))
        {
            revoke.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        using (var accept = await AcceptAsync(app, friend, secret))
        {
            accept.StatusCode.Should().Be(HttpStatusCode.OK);
            (await TvApp.JsonAsync(accept)).GetProperty("tvId").GetGuid().Should().Be(tv);
        }

        using (var again = await AcceptAsync(app, stranger, secret))
        {
            again.StatusCode.Should().Be(HttpStatusCode.Gone);
        }

        (await LinksAsync(app, owner, tv)).Should().BeEmpty();
        var received = (await ListAsync(app, friend)).Should().ContainSingle().Subject;
        received.GetProperty("id").GetGuid().Should().Be(tv);
        received.GetProperty("isOwner").GetBoolean().Should().BeFalse();
        (await ListAsync(app, owner)).Should().ContainSingle().Which.GetProperty("isOwner").GetBoolean().Should().BeTrue();
        (await ListAsync(app, stranger)).Should().BeEmpty();
        // Receiving the TV does not let the person pass it on.
        using var share = await app.PostAsync($"{TvsUrl}/{tv}/share-links", bearer: friend.Login.AccessToken);
        share.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task TwoTvsWithoutPc_Coexist_AndTheOwnerOpensOnTheOneChosen()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var owner = await app.NewGuestAsync("Sogro", Person, 202);
        var first = await RegisterAsync(app, owner, "A", "android", Hash('a'));
        var second = await RegisterAsync(app, owner, "B", "samsung", Hash('b'));

        using (var choose = await app.SendAsync(HttpMethod.Put, $"{TvsUrl}/{second}/default", bearer: owner.Login.AccessToken))
        {
            choose.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        var tvs = await ListAsync(app, owner);
        tvs.Select(t => t.GetProperty("id").GetGuid()).Should().BeEquivalentTo([first, second]);
        tvs.Single(t => t.GetProperty("isAccountDefault").GetBoolean()).GetProperty("id").GetGuid().Should().Be(second);

        // The own PCs are listed next to them: the TVs without a PC do not get in the way.
        using var agents = await app.GetAsync("/api/v1/tv/config/agent", owner.Login.AccessToken);
        agents.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task DeletingTheDefaultTv_NeverMakesATvWithoutPcTheDefaultOfTheInstallation()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var owner = await app.NewGuestAsync("Sogro", Person, 203);
        var tv = await RegisterAsync(app, owner, "Sala", "roku", Hash('a'));
        var house = await TvRouteOwnership.HouseTvAsync(app);
        await using (var devices = Devices.Pairing.DevicesApp.CreateContext(app.Database.OwnerConnection))
        {
            await devices.Agents.ExecuteUpdateAsync(set => set.SetProperty(a => a.PairedBy, owner.UserId), Ct);
        }

        await TvRouteOwnership.ConfirmWithPasswordAsync(app, owner);
        using var delete = await app.SendAsync(HttpMethod.Delete, $"{TvsUrl}/{house}", bearer: owner.Login.AccessToken);
        delete.StatusCode.Should().Be(HttpStatusCode.NoContent);

        (await TvRouteOwnership.ReadAsync(app, tv))!.IsDefault.Should().BeFalse();
    }

    [Theory]
    [InlineData("""{"name":"Sala","family":"roku","deviceHash":"HASH","address":"192.0.2.10"}""")]
    [InlineData("""{"name":"Sala","family":"roku","deviceHash":"HASH","mac":"02:00:5e:00:53:01"}""")]
    [InlineData("""{"name":"Sala","family":"roku","deviceHash":"HASH","token":"x"}""")]
    [InlineData("""{"name":"Sala","family":"roku","deviceHash":"HASH","certificate":"x"}""")]
    [InlineData("""{"name":"Sala","family":"roku","deviceHash":"HASH","agentSlug":"pc-casa"}""")]
    [InlineData("""{"name":"Sala","family":"roku","deviceHash":"02:00:5e:00:53:01"}""")]
    [InlineData("""{"name":"Sala","family":"roku","deviceHash":"192.0.2.10"}""")]
    [InlineData("""{"name":"Sala","family":"roku"}""")]
    [InlineData("""{"name":"Sala","family":"outra","deviceHash":"HASH"}""")]
    [InlineData("""{"name":"Roku 192.0.2.10","family":"roku","deviceHash":"HASH"}""")]
    [InlineData("""{"name":"Roku 02-00-5e-00-53-01","family":"roku","deviceHash":"HASH"}""")]
    [InlineData("""{"name":"Roku 02005e005301","family":"roku","deviceHash":"HASH"}""")]
    [InlineData("""{"name":"Roku 2001:db8::1","family":"roku","deviceHash":"HASH"}""")]
    public async Task ABodyWithMoreThanNameFamilyAndHash_IsRefused_AndNothingIsStored(string json)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var owner = await app.NewGuestAsync("Sogro", Person, 204);
        var body = JsonDocument.Parse(json.Replace("HASH", Hash('a'), StringComparison.Ordinal)).RootElement;

        using var response = await app.PostAsync(TvsUrl, body, owner.Login.AccessToken);

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await ListAsync(app, owner)).Should().BeEmpty();
    }

    [Fact]
    public async Task TheHashOfATvTheAccountAlreadyHas_SuggestsIt_AndTheOwnerDecides()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var owner = await app.NewGuestAsync("Sogro", Person, 207);
        var other = await app.NewGuestAsync("Primo", Person, 208);
        var tv = await RegisterAsync(app, owner, "Sala", "android", Hash('a'));

        using (var again = await app.PostAsync(TvsUrl, Body("Sala", "android", Hash('a')), owner.Login.AccessToken))
        {
            again.StatusCode.Should().Be(HttpStatusCode.Conflict);
            var problem = await TvApp.JsonAsync(again);
            problem.GetProperty("type").GetString().Should().EndWith("tv-already-registered");
            problem.GetProperty("tvId").GetGuid().Should().Be(tv);
        }

        (await ListAsync(app, owner)).Should().ContainSingle();
        await RegisterAsync(app, other, "Sala", "android", Hash('a'));

        using var separate = await app.PostAsync(
            TvsUrl, new { name = "Quarto", family = "android", deviceHash = Hash('a'), separate = true }, owner.Login.AccessToken);
        separate.StatusCode.Should().Be(HttpStatusCode.OK);
        (await ListAsync(app, owner)).Should().HaveCount(2);
    }

    [Fact]
    public async Task AnAccount_RegistersUpToTheLimit()
    {
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions
        {
            ConfigureServices = services => Microsoft.Extensions.DependencyInjection.OptionsServiceCollectionExtensions
                .PostConfigure<UniOver.Modules.Tv.TvModuleOptions>(services, o => o.MaxTvsWithoutPcPerAccount = 1),
        });
        var owner = await app.NewGuestAsync("Sogro", Person, 209);
        await RegisterAsync(app, owner, "Sala", "android", Hash('a'));

        using var second = await app.PostAsync(TvsUrl, Body("Quarto", "android", Hash('b')), owner.Login.AccessToken);

        second.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await TvApp.JsonAsync(second)).GetProperty("type").GetString().Should().EndWith("tv-too-many");
    }

    [Theory]
    [InlineData("POST", "keys")]
    [InlineData("POST", "text")]
    [InlineData("POST", "wake")]
    [InlineData("POST", "power/off")]
    [InlineData("PUT", "power/schedule")]
    [InlineData("POST", "settings/open")]
    [InlineData("POST", "inputs/refresh")]
    [InlineData("POST", "inputs/select")]
    [InlineData("POST", "cleanup")]
    [InlineData("POST", "shortcuts/refresh")]
    [InlineData("POST", "permission/request")]
    [InlineData("POST", "pair")]
    [InlineData("POST", "livre/sleep")]
    [InlineData("POST", "livre/refresh")]
    [InlineData("POST", "adb/rebind")]
    public async Task ACommandToATvWithoutPc_SaysItOnlyWorksFromTheApp(string method, string route)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var owner = await app.NewGuestAsync("Sogro", Person, 210);
        var tv = await RegisterAsync(app, owner, "Sala", "android", Hash('a'));
        object body = route switch
        {
            "keys" => new { key = "HOME" },
            "text" => new { text = "filme" },
            "settings/open" => new { screen = "WIFI" },
            "inputs/select" => new { inputId = "tvinput.hdmi1" },
            "power/off" => new { mode = "safe" },
            "power/schedule" => new { dueAtUtc = app.Time.GetUtcNow().AddHours(1), timeZone = "America/Sao_Paulo" },
            _ => new { },
        };

        using var response = await app.SendAsync(new HttpMethod(method), $"/api/v1/tv/{route}?tvId={tv}", body, owner.Login.AccessToken);

        response.StatusCode.Should().Be(HttpStatusCode.UnprocessableEntity);
        (await TvApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("tv-app-only");
    }

    [Fact]
    public async Task StateLayoutFavouritesAndOrder_WorkWithoutPc()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var owner = await app.NewGuestAsync("Sogro", Person, 211);
        var tv = await RegisterAsync(app, owner, "Sala", "roku", Hash('a'));
        var bearer = owner.Login.AccessToken;
        Guid first, second;
        await using (var db = app.Db())
        {
            var apps = new[] { Shortcut.Create(tv, "roku.app.1", "Um", 1, app.Time.GetUtcNow()), Shortcut.Create(tv, "roku.app.2", "Dois", 2, app.Time.GetUtcNow()) };
            (first, second) = (apps[0].Id, apps[1].Id);
            db.Shortcuts.AddRange(apps);
            await db.SaveChangesAsync(Ct);
        }

        using (var state = await app.GetAsync($"/api/v1/tv/state?tvId={tv}", bearer))
        {
            state.StatusCode.Should().Be(HttpStatusCode.OK);
            var read = await TvApp.JsonAsync(state);
            read.GetProperty("agentLinked").GetBoolean().Should().BeFalse();
            read.GetProperty("agentOnline").GetBoolean().Should().BeFalse();
        }

        using (var saved = await app.SendAsync(HttpMethod.Put, $"/api/v1/tv/layout?tvId={tv}", Layout, bearer))
        {
            saved.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        using (var order = await app.SendAsync(HttpMethod.Put, $"/api/v1/tv/shortcuts/order?tvId={tv}", new { ids = new[] { second, first } }, bearer))
        {
            order.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        using (var hide = await app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/shortcuts/{first}?tvId={tv}", new { enabled = false }, bearer))
        {
            hide.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        using var list = await app.GetAsync($"/api/v1/tv/shortcuts?tvId={tv}", bearer);
        var shortcuts = (await TvApp.JsonAsync(list)).EnumerateArray().ToList();
        shortcuts.Select(s => s.GetProperty("id").GetGuid()).Should().Equal(second, first);
        shortcuts[1].GetProperty("enabled").GetBoolean().Should().BeFalse();
        using var layout = await app.GetAsync($"/api/v1/tv/layout?tvId={tv}", bearer);
        (await TvApp.JsonAsync(layout)).GetProperty("name").GetString().Should().Be("Sala");
    }

    [Fact]
    public async Task TheOwner_RenamesIt_AndGivesItAFreePc_ButHasNoPcSettings()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var owner = await app.NewGuestAsync("Sogro", Person, 212);
        var tv = await RegisterAsync(app, owner, "Sala", "android", Hash('a'));
        var pc = await TvRouteOwnership.PcOfAsync(app, owner.UserId, "PC do Sogro");
        var bearer = owner.Login.AccessToken;

        using (var rename = await app.SendAsync(HttpMethod.Patch, $"{TvsUrl}/{tv}", new { name = "Quarto" }, bearer))
        {
            rename.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        using (var settings = await app.SendAsync(HttpMethod.Patch, $"{TvsUrl}/{tv}", new { allowBackgroundAppClosing = true }, bearer))
        {
            settings.StatusCode.Should().Be(HttpStatusCode.Conflict);
        }

        await TvRouteOwnership.ConfirmWithPasswordAsync(app, owner);
        using (var give = await app.SendAsync(HttpMethod.Patch, $"{TvsUrl}/{tv}", new { agentSlug = pc.Slug }, bearer))
        {
            give.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        var read = await TvRouteOwnership.ReadAsync(app, tv);
        read!.AgentSlug.Should().Be(pc.Slug);
        read.OwnerId.Should().BeNull("with a PC the owner is who paired it");
        read.Name.Should().Be("Quarto");
        var item = (await ListAsync(app, owner)).Should().ContainSingle().Subject;
        item.GetProperty("isOwner").GetBoolean().Should().BeTrue();
        item.GetProperty("appOnly").GetBoolean().Should().BeFalse();
    }

    [Fact]
    public async Task JoiningTheTvOfThePhoneToTheOneOfThePc_LeavesOneRecord_WithWhatBothHad()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var owner = await app.NewGuestAsync("Sogro", Person, 213);
        var member = await app.NewGuestAsync("Primo", Person, 214);
        var removed = await app.NewGuestAsync("Vizinho", Person, 215);
        var bearer = owner.Login.AccessToken;
        var fromPhone = await RegisterAsync(app, owner, "Sala", "android", Hash('a'));
        var fromPc = await TvRouteOwnership.TvOfAsync(app, owner.UserId, "TV do PC");
        await TvRouteOwnership.ShareAsync(app, fromPhone, member.UserId);
        await using (var db = app.Db())
        {
            db.TvMemberRemovals.Add(TvMemberRemoval.Create(fromPc, removed.UserId, app.Time.GetUtcNow()));
            db.TvAccountDefaults.Add(TvAccountDefault.Create(owner.UserId, fromPhone));
            db.Shortcuts.Add(Shortcut.Create(fromPc, "com.exemplo.a", "A", 1, app.Time.GetUtcNow()));
            await db.SaveChangesAsync(Ct);
        }

        using (var layout = await app.SendAsync(HttpMethod.Put, $"/api/v1/tv/layout?tvId={fromPhone}", Layout, bearer))
        {
            layout.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        await app.ExecuteSqlAsync($"UPDATE tv.tvs SET nearby_id = 'a1b2c3d4e5f60718' WHERE id = '{fromPc}'");
        var url = $"{TvsUrl}/{fromPhone}";
        using (var unconfirmed = await app.SendAsync(HttpMethod.Patch, url, new { sameAs = fromPc }, bearer))
        {
            await TvRouteOwnership.ShouldAskForAsync(unconfirmed, TvRouteOwnership.PasswordAction);
        }

        await TvRouteOwnership.ConfirmWithPasswordAsync(app, owner);
        using (var merged = await app.SendAsync(HttpMethod.Patch, url, new { sameAs = fromPc }, bearer))
        {
            merged.StatusCode.Should().Be(HttpStatusCode.OK);
            (await TvApp.JsonAsync(merged)).GetProperty("id").GetGuid().Should().Be(fromPc);
        }

        (await ListAsync(app, owner)).Should().ContainSingle().Which.GetProperty("id").GetGuid().Should().Be(fromPc);
        (await ListAsync(app, member)).Should().ContainSingle().Which.GetProperty("id").GetGuid().Should().Be(fromPc);
        (await ListAsync(app, removed)).Should().BeEmpty("who was taken out of the TV stays out");
        await using (var db = app.Db())
        {
            (await db.TvAccountDefaults.Where(d => d.TvId == fromPc).Select(d => d.UserId).ToListAsync(Ct)).Should().Equal(owner.UserId);
            (await db.TvLayouts.Select(l => l.TvId).ToListAsync(Ct)).Should().BeEquivalentTo([fromPhone, fromPc], "nothing is erased");
            (await db.Shortcuts.CountAsync(s => s.TvId == fromPc, Ct)).Should().Be(1);
            (await db.Tvs.Where(t => t.Id == fromPc).Select(t => t.NearbyId).SingleAsync(Ct)).Should().Be("a1b2c3d4e5f60718");
        }

        // From now on the hash finds the TV of the PC.
        using var again = await app.PostAsync(TvsUrl, Body("Sala", "android", Hash('a')), bearer);
        (await TvApp.JsonAsync(again)).GetProperty("tvId").GetGuid().Should().Be(fromPc);
    }

    [Fact]
    public async Task Joining_KeepsOutWhoWasTakenOutOfTheTvOfThePhone_EvenWithAnOlderLink()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var owner = await app.NewGuestAsync("Sogro", Person, 218);
        var removed = await app.NewGuestAsync("Vizinho", Person, 219);
        var another = await app.NewGuestAsync("Primo", Person, 220);
        var fromPhone = await RegisterAsync(app, owner, "Sala", "android", Hash('a'));
        var fromPc = await TvRouteOwnership.TvOfAsync(app, owner.UserId, "TV do PC");
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, owner);
        await ShareAsync(app, owner, removed, fromPhone);
        var secret = await CreateLinkAsync(app, owner, fromPhone);
        app.Time.Advance(TimeSpan.FromSeconds(1));
        using (var remove = await app.SendAsync(
            HttpMethod.Put, $"{TvsUrl}/{fromPhone}/members", new { userIds = Array.Empty<Guid>() }, owner.Login.AccessToken))
        {
            remove.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        await JoinAsync(app, owner, fromPhone, fromPc);

        using (var refused = await AcceptAsync(app, removed, secret))
        {
            refused.StatusCode.Should().Be(HttpStatusCode.Gone, "the removal is newer than the link");
        }

        (await ListAsync(app, removed)).Should().BeEmpty();
        using var accepted = await AcceptAsync(app, another, secret);
        accepted.StatusCode.Should().Be(HttpStatusCode.OK, "the link moved with the TV and stays valid for anybody else");
    }

    [Fact]
    public async Task Joining_KeepsTheLatestRemovalOfEachAccount_AndNoneOfACurrentMember()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var owner = await app.NewGuestAsync("Sogro", Person, 221);
        var member = await app.NewGuestAsync("Primo", Person, 222);
        var fromPhone = await RegisterAsync(app, owner, "Sala", "android", Hash('a'));
        var fromPc = await TvRouteOwnership.TvOfAsync(app, owner.UserId, "TV do PC");
        await TvRouteOwnership.ShareAsync(app, fromPc, member.UserId);
        var (onlyOnPhone, laterOnPhone, laterOnPc) = (Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());
        var earlier = app.Time.GetUtcNow();
        var later = earlier.AddMinutes(1);
        await using (var db = app.Db())
        {
            db.TvMemberRemovals.AddRange(
                TvMemberRemoval.Create(fromPhone, onlyOnPhone, earlier),
                TvMemberRemoval.Create(fromPhone, laterOnPhone, later),
                TvMemberRemoval.Create(fromPc, laterOnPhone, earlier),
                TvMemberRemoval.Create(fromPhone, laterOnPc, earlier),
                TvMemberRemoval.Create(fromPc, laterOnPc, later),
                TvMemberRemoval.Create(fromPhone, member.UserId, later));
            await db.SaveChangesAsync(Ct);
        }

        app.Time.Advance(TimeSpan.FromMinutes(2));
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, owner);
        await JoinAsync(app, owner, fromPhone, fromPc);

        await using var after = app.Db();
        var kept = await after.TvMemberRemovals.AsNoTracking().Where(r => r.TvId == fromPc).ToListAsync(Ct);
        kept.Select(r => (r.TvId, r.UserId, r.RemovedAt)).Should().BeEquivalentTo(
            [(fromPc, onlyOnPhone, earlier), (fromPc, laterOnPhone, later), (fromPc, laterOnPc, later)]);
        (await ListAsync(app, member)).Should().ContainSingle().Which.GetProperty("id").GetGuid().Should().Be(fromPc);
    }

    [Fact]
    public async Task Joining_OnlyTakesTwoOwnTvs_AndOnlyFromThePhoneToThePc()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var owner = await app.NewGuestAsync("Sogro", Person, 216);
        var other = await app.NewGuestAsync("Primo", Person, 217);
        var fromPhone = await RegisterAsync(app, owner, "Sala", "android", Hash('a'));
        var second = await RegisterAsync(app, owner, "Quarto", "android", Hash('b'));
        var fromPc = await TvRouteOwnership.TvOfAsync(app, owner.UserId, "TV do PC");
        var foreign = await TvRouteOwnership.TvOfAsync(app, other.UserId, "TV do Primo");
        await TvRouteOwnership.ShareAsync(app, foreign, owner.UserId);
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, owner);
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, other);

        foreach (var (from, into, person, expected) in new[]
        {
            (fromPhone, foreign, owner, HttpStatusCode.NotFound),
            (fromPhone, Guid.NewGuid(), owner, HttpStatusCode.NotFound),
            (fromPhone, foreign, other, HttpStatusCode.NotFound),
            (fromPhone, fromPhone, owner, HttpStatusCode.Conflict),
            (fromPhone, second, owner, HttpStatusCode.Conflict),
            (fromPc, fromPhone, owner, HttpStatusCode.Conflict),
        })
        {
            using var response = await app.SendAsync(HttpMethod.Patch, $"{TvsUrl}/{from}", new { sameAs = into }, person.Login.AccessToken);
            response.StatusCode.Should().Be(expected);
        }

        using (var mixed = await app.SendAsync(
            HttpMethod.Patch, $"{TvsUrl}/{fromPhone}", new { sameAs = fromPc, name = "Outro" }, owner.Login.AccessToken))
        {
            mixed.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        }

        (await ListAsync(app, owner)).Should().HaveCount(4);
    }

    [Fact]
    public async Task TheMigration_KeepsTheTvsThatExist_AndThePreviousVersionStillWrites()
    {
        var database = await postgres.CreateDatabaseAsync();
        await using var db = TvApp.CreateContext(database.OwnerConnection);
        await db.GetService<IMigrator>().MigrateAsync(MigrationBefore, Ct);
        var id = Guid.NewGuid();
        await InsertAsPreviousVersionAsync(id, "pc-sala", isDefault: true);
        await db.Database.ExecuteSqlAsync(
            $"INSERT INTO tv.tv_state (agent_id, power, app, connection, updated_at) VALUES ('pc-sala', 'on', NULL, 'hot', now())", Ct);

        await db.Database.MigrateAsync(Ct);

        var tv = await db.Tvs.AsNoTracking().SingleAsync(Ct);
        (tv.Id, tv.AgentSlug, tv.OwnerId, tv.IsDefault).Should().Be((id, "pc-sala", null, true));
        (await db.States.AsNoTracking().SingleAsync(Ct)).AgentId.Should().Be("pc-sala");

        await InsertAsPreviousVersionAsync(Guid.NewGuid(), "pc-quarto", isDefault: false);
        var repeated = () => InsertAsPreviousVersionAsync(Guid.NewGuid(), "pc-quarto", isDefault: false);
        (await repeated.Should().ThrowAsync<Npgsql.PostgresException>()).Which.ConstraintName.Should().Be("ix_tvs_agent_slug");

        await db.GetService<IMigrator>().MigrateAsync(MigrationBefore, Ct);
        (await db.Database.SqlQuery<string>($"SELECT agent_slug AS \"Value\" FROM tv.tvs").ToListAsync(Ct))
            .Should().BeEquivalentTo("pc-sala", "pc-quarto");

        Task InsertAsPreviousVersionAsync(Guid tvId, string slug, bool isDefault) => db.Database.ExecuteSqlAsync(
            $"INSERT INTO tv.tvs (id, name, agent_slug, is_default, created_at, updated_at, updated_by) VALUES ({tvId}, 'TV', {slug}, {isDefault}, now(), now(), {Guid.Empty})", Ct);
    }

    private static object Body(string name, string family, string deviceHash) => new { name, family, deviceHash };

    private static async Task<Guid> RegisterAsync(TvApp app, GuestSession person, string name, string family, string hash)
    {
        using var response = await app.PostAsync(TvsUrl + "?followsJoined=true", Body(name, family, hash), person.Login.AccessToken);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await TvApp.JsonAsync(response)).GetProperty("id").GetGuid();
    }

    private static async Task<List<JsonElement>> ListAsync(TvApp app, GuestSession person)
    {
        using var response = await app.GetAsync(TvsUrl + "?followsJoined=true", person.Login.AccessToken);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return [.. (await TvApp.JsonAsync(response)).GetProperty("items").EnumerateArray()];
    }

    private static async Task ShareAsync(TvApp app, GuestSession owner, GuestSession person, Guid tv)
    {
        using var accept = await AcceptAsync(app, person, await CreateLinkAsync(app, owner, tv));
        accept.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    private static async Task<string> CreateLinkAsync(TvApp app, GuestSession owner, Guid tv)
    {
        using var create = await app.PostAsync($"{TvsUrl}/{tv}/share-links", bearer: owner.Login.AccessToken);
        create.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await TvApp.JsonAsync(create)).GetProperty("secret").GetString()!;
    }

    private static async Task<List<JsonElement>> LinksAsync(TvApp app, GuestSession owner, Guid tv)
    {
        using var list = await app.GetAsync($"{TvsUrl}/{tv}/share-links", owner.Login.AccessToken);
        list.StatusCode.Should().Be(HttpStatusCode.OK);
        return [.. (await TvApp.JsonAsync(list)).GetProperty("items").EnumerateArray()];
    }

    private static Task<HttpResponseMessage> AcceptAsync(TvApp app, GuestSession person, string secret) =>
        app.PostAsync("/api/v1/tv/share-links/accept", new { secret }, person.Login.AccessToken);

    private static async Task JoinAsync(TvApp app, GuestSession owner, Guid from, Guid into)
    {
        using var merged = await app.SendAsync(HttpMethod.Patch, $"{TvsUrl}/{from}", new { sameAs = into }, owner.Login.AccessToken);
        merged.StatusCode.Should().Be(HttpStatusCode.OK);
    }
}
