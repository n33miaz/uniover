using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using UniOver.BuildingBlocks.Persistence;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;

namespace UniOver.IntegrationTests.Identity.Households;

/// <summary>What the holder shares, with whom and until when, by the routes; and who is refused. The modules here are false ones.</summary>
[Collection(PostgresGroup.Name)]
public sealed class FamilyRoutesTests(PostgresFixture postgres)
{
    private const string Tv = AccessPermissions.TvModule;
    private const string Pc = AccessPermissions.PcModule;

    private static readonly ShareableThing Room = new(Guid.NewGuid(), "Sala");
    private static readonly object AllTvs = new { module = Tv, scopes = new[] { "control" } };
    private static readonly object AllPcs = new { module = Pc, scopes = new[] { "control" } };
    private static readonly string[] Launch = ["launch"];
    private static readonly object ADay = new { kind = "guest", length = "day", shares = new[] { AllTvs } };

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>The TVs of whoever is asked about have <see cref="Room"/>, except the ones of the accounts in <paramref name="without"/>.</summary>
    private sealed class Rooms(HashSet<Guid> without) : IShareableThings
    {
        public string ModulePermission => Tv;

        public Task<IReadOnlyList<ShareableThing>> ListAsync(Guid holderId, CancellationToken cancellationToken = default) =>
            Task.FromResult<IReadOnlyList<ShareableThing>>(without.Contains(holderId) ? [] : [Room]);
    }

    private readonly HashSet<Guid> _withoutRoom = [];

    private Task<HouseholdKit> StartAsync(params (string Name, string Value)[] settings) => HouseholdKit.StartAsync(
        postgres,
        services =>
        {
            // Only the false modules offer something here.
            services.RemoveAll<IShareableThings>();
            services.AddScoped<IShareableThings>(_ => new Rooms(_withoutRoom));
            services.AddScoped<IShareableThings>(_ => new FakeThings(Pc));
        },
        database: null,
        settings);

    private static async Task<(Person Ana, Person Bia)> FamilyAsync(HouseholdKit kit, object? invite = null)
    {
        var (ana, bia) = (await kit.PersonAsync("Ana"), await kit.GuestAsync());
        await kit.CreateAsync(ana);
        await kit.JoinAsync(ana, bia, invite);
        return (ana, bia);
    }

    private static async Task<IReadOnlyList<string>> MeAsync(HouseholdKit kit, Person who)
    {
        using var response = await kit.App.SendAsync(HttpMethod.Get, "/api/v1/identity/me", null, who.Token);
        response.EnsureSuccessStatusCode();
        return [.. (await PasskeyApp.JsonAsync(response)).GetProperty("permissions").EnumerateArray().Select(p => p.GetString()!)];
    }

    private static async Task GrantAsync(HouseholdKit kit, Person who, params string[] permissions)
    {
        await using var db = kit.App.Db();
        db.UserGrants.AddRange(permissions.Select(p => UserGrant.Create(who.UserId, p, Guid.NewGuid(), kit.App.Time.GetUtcNow())));
        await db.SaveChangesAsync(Ct);
    }

    private static async Task ForgetConfirmationsAsync(HouseholdKit kit)
    {
        await using var db = kit.App.Db();
        await db.StepUpConfirmations.ExecuteDeleteAsync(Ct);
    }

    private static async Task<HouseholdMember> RowAsync(HouseholdKit kit, Person who)
    {
        await using var db = kit.App.Db();
        return await db.HouseholdMembers.AsNoTracking().SingleAsync(m => m.UserId == who.UserId, Ct);
    }

    private static async Task AsksToConfirmAsync(HouseholdKit kit, string method, string path, Person who, object? body = null)
    {
        using var response = await kit.SendAsync(method, path, who, body);
        ((int)response.StatusCode).Should().Be(403, $"{method} {path}");
        var problem = await PasskeyApp.JsonAsync(response);
        problem.GetProperty("code").GetString().Should().Be("step_up_required");
        problem.GetProperty("action").GetString().Should().Be(HouseholdKit.ManageAction);
    }

    [Fact]
    public async Task Things_AreOfTheModulesTheHolderHasStored_AndNeverTheReceivedOnes()
    {
        await using var kit = await StartAsync();
        var (ana, bia) = await FamilyAsync(kit);
        await kit.OkAsync("PUT", "/shares", ana, new { shares = new[] { AllTvs } });
        (await MeAsync(kit, bia)).Should().Contain(Tv);
        await GrantAsync(kit, bia, Pc);

        var ofAna = await kit.OkAsync("GET", "/things", ana);
        var ofBia = await kit.OkAsync("GET", "/things", bia);

        ofAna.EnumerateArray().Select(m => m.GetProperty("module").GetString()).Should().BeEquivalentTo([Tv, Pc]);
        var tvs = ofAna.EnumerateArray().Single(m => m.GetProperty("module").GetString() == Tv);
        tvs.GetProperty("things")[0].GetProperty("id").GetGuid().Should().Be(Room.Id);
        tvs.GetProperty("scopes").EnumerateArray().Select(s => s.GetString()).Should().BeEquivalentTo("control", "power", "launch");
        var pcs = ofBia.EnumerateArray().Should().ContainSingle().Subject;
        pcs.GetProperty("module").GetString().Should().Be(Pc);
        pcs.GetProperty("scopes").EnumerateArray().Select(s => s.GetString()).Should().BeEquivalentTo(["control", "power"], "the screen needs a permission of its own");
    }

    [Fact]
    public async Task Shares_OfTheFamily_ReachItsPeopleAtOnce_AndNotTheGuests()
    {
        await using var kit = await StartAsync();
        var (ana, bia) = await FamilyAsync(kit);
        var caio = await kit.GuestAsync();
        await kit.JoinAsync(ana, caio, new { kind = "guest", length = "day" });
        (await MeAsync(kit, bia)).Should().BeEmpty();

        var family = await kit.OkAsync("PUT", "/shares", ana, new { shares = new[] { AllTvs } });

        family.GetProperty("shares")[0].GetProperty("module").GetString().Should().Be(Tv);
        (await MeAsync(kit, bia)).Should().Equal(Tv, AccessPermissions.TvControl);
        (await MeAsync(kit, caio)).Should().BeEmpty("nothing was chosen for the guest");
        await kit.OkAsync("PUT", "/shares", ana, new { shares = Array.Empty<object>() });
        (await MeAsync(kit, bia)).Should().BeEmpty();
    }

    [Fact]
    public async Task Shares_OfWhatIsNotTheHolders_Return400_InEveryRoute()
    {
        await using var kit = await StartAsync();
        var (ana, bia) = await FamilyAsync(kit);
        await kit.OkAsync("PUT", "/shares", ana, new { shares = new[] { AllTvs } });
        await kit.ConfirmAsync(bia);
        await GrantAsync(kit, bia, Pc);
        await kit.CreateAsync(bia);
        var caio = await kit.GuestAsync();
        await kit.JoinAsync(bia, caio);
        _withoutRoom.Add(ana.UserId);

        foreach (var (who, member, share) in new (Person, Person, object)[]
        {
            (bia, caio, AllTvs),
            (bia, caio, new { module = Pc, scopes = new[] { "screen" } }),
            (ana, bia, new { module = Tv, itemId = Room.Id, scopes = new[] { "control" } }),
            (ana, bia, new { module = Tv, itemId = Guid.NewGuid(), scopes = new[] { "control" } }),
            (ana, bia, new { module = Tv, scopes = new[] { "files" } }),
            (ana, bia, new { module = "module:training", scopes = new[] { "use" } }),
            (ana, bia, new { module = AccessPermissions.ShoppingModule, scopes = new[] { "use" } }),
            (ana, bia, new { scopes = new[] { "use" } }),
        })
        {
            var shares = new[] { share };
            (await kit.StatusAsync("PUT", "/shares", who, new { shares })).Should().Be(400, $"{share}");
            (await kit.StatusAsync("POST", "/invites", who, new { kind = "guest", length = "day", shares })).Should().Be(400, $"{share}");
            (await kit.StatusAsync("PUT", $"/members/{member.UserId}", who, new { shares })).Should().Be(400, $"{share}");
        }

        (await kit.StatusAsync("PUT", "/shares", ana, new { shares = new[] { AllPcs, AllPcs } })).Should().Be(400, "the same thing twice");
        (await kit.StatusAsync("PUT", "/shares", ana)).Should().Be(400);
        (await kit.StatusAsync("PUT", $"/members/{bia.UserId}", ana, new { })).Should().Be(400, "nothing to change");
    }

    [Fact]
    public async Task Shares_BeyondTheLimitOfTheFamily_Return409_AlsoTwoAtTheSameTime()
    {
        await using var kit = await StartAsync(("Modules:Identity:Households:MaxShares", "3"));
        var (ana, bia) = await FamilyAsync(kit);
        var caio = await kit.GuestAsync();
        await kit.JoinAsync(ana, caio);
        await kit.OkAsync("PUT", "/shares", ana, new { shares = new[] { AllTvs } });
        var two = new { shares = new[] { AllTvs, AllPcs } };

        var answers = await Race.RunTogetherAsync(
            2, i => kit.StatusAsync("PUT", $"/members/{(i == 0 ? bia : caio).UserId}", ana, two), Ct);

        answers.Should().BeEquivalentTo([200, 409]);
        (await kit.StatusAsync("POST", "/invites", ana, new { kind = "guest", length = "day", two.shares })).Should().Be(409);
        await using var db = kit.App.Db();
        (await db.HouseholdShares.CountAsync(Ct)).Should().Be(3);
    }

    [Fact]
    public async Task Invite_AppliesTheKindTheEndAndTheShares_WhenItIsAccepted()
    {
        await using var kit = await StartAsync();
        var ana = await kit.PersonAsync("Ana");
        await kit.CreateAsync(ana);
        await kit.OkAsync("PUT", "/shares", ana, new { shares = new[] { AllPcs } });
        var bia = await kit.GuestAsync();
        var (_, token) = await kit.InviteAsync(ana, new { kind = "guest", length = "hours:3", shares = new[] { AllTvs } });
        kit.App.Time.Advance(TimeSpan.FromMinutes(5));
        var until = kit.App.Time.GetUtcNow().AddHours(3);

        var shown = await kit.OkAsync("POST", "/invites/preview", bia, new { token });
        shown.GetProperty("until").GetDateTimeOffset().Should().Be(until);
        shown.GetProperty("modules").EnumerateArray().Select(m => m.GetString()).Should().Equal(Tv);
        var joined = await kit.OkAsync("POST", "/invites/accept", bia, new { token });

        var self = joined.GetProperty("members").EnumerateArray().Single(m => m.GetProperty("userId").GetGuid() == bia.UserId);
        (self.GetProperty("kind").GetString(), self.GetProperty("until").GetDateTimeOffset()).Should().Be(("guest", until));
        (await MeAsync(kit, bia)).Should().Equal(Tv, AccessPermissions.TvControl);
        kit.App.Time.Advance(TimeSpan.FromHours(3) - TimeSpan.FromSeconds(1));
        (await kit.App.Services.GetRequiredService<IFamilyAccess>().ReceivedAsync(bia.UserId, Tv, Ct)).Should().ContainSingle();
        kit.App.Time.Advance(TimeSpan.FromSeconds(1));
        (await kit.App.Services.GetRequiredService<IFamilyAccess>().ReceivedAsync(bia.UserId, Tv, Ct)).Should().BeEmpty();
    }

    [Theory]
    [InlineData("{\"kind\":\"guest\",\"length\":\"day\",\"until\":\"2030-01-01T00:00:00Z\"}")]
    [InlineData("{\"kind\":\"guest\",\"until\":\"2030-01-01T00:00:00Z\"}")]
    [InlineData("{\"kind\":\"guest\",\"length\":\"hours:13\"}")]
    [InlineData("{\"kind\":\"guest\",\"length\":\"year\"}")]
    [InlineData("{\"kind\":\"guest\"}")]
    [InlineData("{\"kind\":\"owner\",\"length\":\"day\"}")]
    [InlineData("{\"length\":\"day\"}")]
    [InlineData("{}")]
    public async Task AnInstantOfTheClient_AndAnUnknownChoice_Return400(string json)
    {
        await using var kit = await StartAsync();
        var (ana, bia) = await FamilyAsync(kit, ADay);
        var body = JsonSerializer.Deserialize<JsonElement>(json);
        var before = (await RowAsync(kit, bia)).Until;

        (await kit.StatusAsync("POST", "/invites", ana, body)).Should().Be(400);
        if (body.TryGetProperty("until", out _))
        {
            (await kit.StatusAsync("PUT", $"/members/{bia.UserId}", ana, body)).Should().Be(400);
            (await kit.StatusAsync("PUT", $"/members/{bia.UserId}", ana, new { until = before!.Value.AddYears(1) })).Should().Be(400);
        }

        (await RowAsync(kit, bia)).Until.Should().Be(before);
    }

    [Fact]
    public async Task AWeekend_EndsAtTheMidnightOfTheHolder_AndSoDoesTheLinkStillWaiting()
    {
        await using var kit = await StartAsync();
        var local = kit.App.Time.GetUtcNow().ToOffset(TimeSpan.FromHours(9));
        var days = ((int)DayOfWeek.Monday - (int)local.DayOfWeek + 7) % 7;
        var end = new DateTimeOffset(local.Date, local.Offset).AddDays(days == 0 ? 7 : days);
        kit.App.Time.Advance(end.AddHours(-2) - kit.App.Time.GetUtcNow());
        var (ana, bia) = (await kit.PersonAsync("Ana"), await kit.GuestAsync());
        await using (var db = kit.App.Db())
        {
            await db.Users.Where(u => u.Id == ana.UserId).ExecuteUpdateAsync(s => s.SetProperty(u => u.TimeZone, "Asia/Tokyo"), Ct);
        }

        await kit.CreateAsync(ana);
        var weekend = new { kind = "guest", length = "weekend", shares = new[] { AllTvs } };
        var first = await kit.OkAsync("POST", "/invites", ana, weekend);
        var second = await kit.InviteAsync(ana, weekend);

        first.GetProperty("expiresAt").GetDateTimeOffset().Should().Be(end);
        (await kit.AcceptAsync(bia, first.GetProperty("token").GetString())).Should().Be(200);
        (await RowAsync(kit, bia)).Until.Should().Be(end);
        kit.App.Time.Advance(TimeSpan.FromHours(2));
        (await kit.AcceptAsync(await kit.GuestAsync(), second.Token)).Should().Be(410);
    }

    [Fact]
    public async Task ThePerson_HasTheirOwnShares_InPlaceOfTheOnesOfTheFamily_OnlyInThatModule()
    {
        await using var kit = await StartAsync();
        var (ana, bia) = await FamilyAsync(kit);
        await kit.OkAsync("PUT", "/shares", ana, new { shares = new[] { AllTvs, AllPcs } });
        var path = $"/members/{bia.UserId}";

        await kit.OkAsync("PUT", path, ana, new { shares = new[] { new { module = Tv, scopes = Array.Empty<string>() } } });
        (await MeAsync(kit, bia)).Should().Equal(Pc);
        await kit.OkAsync("PUT", path, ana, new { shares = new[] { new { module = Tv, itemId = Room.Id, scopes = Launch } } });
        (await MeAsync(kit, bia)).Should().Equal(Tv, AccessPermissions.TvLaunch, Pc);
        await kit.OkAsync("PUT", path, ana, new { shares = Array.Empty<object>() });
        (await MeAsync(kit, bia)).Should().Equal([Tv, AccessPermissions.TvControl, Pc], "back to what the family has");
        await kit.OkAsync("PUT", path, ana, new { kind = "guest" });
        (await MeAsync(kit, bia)).Should().BeEmpty();
    }

    [Fact]
    public async Task Increasing_AsksForTheConfirmation_AndTakingAwayDoesNot()
    {
        await using var kit = await StartAsync();
        var (ana, bia) = await FamilyAsync(kit);
        await kit.OkAsync("PUT", "/shares", ana, new { shares = new[] { AllTvs } });
        await ForgetConfirmationsAsync(kit);
        var path = $"/members/{bia.UserId}";
        object[] none = [];

        await AsksToConfirmAsync(kit, "PUT", "/shares", ana, new { shares = new[] { AllTvs, AllPcs } });
        await AsksToConfirmAsync(kit, "PUT", path, ana, new { shares = new[] { AllPcs } });
        await kit.OkAsync("PUT", path, ana, new { length = "week" });
        await kit.OkAsync("PUT", path, ana, new { length = "day" });
        await AsksToConfirmAsync(kit, "PUT", path, ana, new { length = "week" });
        await AsksToConfirmAsync(kit, "PUT", path, ana, new { length = "forever" });
        await kit.OkAsync("PUT", path, ana, new { kind = "guest" });
        await AsksToConfirmAsync(kit, "PUT", path, ana, new { kind = "family" });
        (await kit.StatusAsync("POST", $"{path}/pause", ana)).Should().Be(204);
        await AsksToConfirmAsync(kit, "POST", $"{path}/resume", ana);
        await kit.OkAsync("PUT", "/shares", ana, new { shares = none });
        (await kit.StatusAsync("POST", $"{path}/remove", ana)).Should().Be(204);
    }

    [Fact]
    public async Task TheSameRequest_WithTheSameKey_WorksAfterTheConfirmation()
    {
        await using var kit = await StartAsync();
        var (ana, _) = await FamilyAsync(kit);
        await ForgetConfirmationsAsync(kit);
        var key = Guid.NewGuid();
        foreach (var expected in new[] { 403, 200, 200 })
        {
            using var response = await kit.App.SendAsync(
                HttpMethod.Put, HouseholdKit.Route + "/shares", new { shares = new[] { AllTvs } }, ana.Token, key);
            ((int)response.StatusCode).Should().Be(expected);
            if (expected == 403)
            {
                await kit.ConfirmAsync(ana);
            }
        }

        await using var db = kit.App.Db();
        (await db.LoginAudit.CountAsync(a => a.Event == "household_shares_changed", Ct)).Should().Be(1);
    }

    [Fact]
    public async Task Extend_RepeatsTheChoice_UpToTwoLengthsFromNow()
    {
        await using var kit = await StartAsync();
        var (ana, bia) = await FamilyAsync(kit, ADay);
        await ForgetConfirmationsAsync(kit);
        var joined = kit.App.Time.GetUtcNow();
        var path = $"/members/{bia.UserId}/extend";

        kit.App.Time.Advance(TimeSpan.FromMinutes(1));
        var answers = await Race.RunTogetherAsync(2, _ => kit.StatusAsync("POST", path, ana), Ct);
        answers.Should().BeEquivalentTo([200, 200]);
        (await RowAsync(kit, bia)).Until.Should().Be(joined.AddDays(2).AddMinutes(1), "two lengths from now are the most");
        using (var third = await kit.SendAsync("POST", path, ana))
        {
            ((int)third.StatusCode).Should().Be(409);
            (await PasskeyApp.JsonAsync(third)).GetProperty("type").GetString().Should().EndWith("household-extend-limit");
        }

        (await kit.StatusAsync("POST", $"/members/{ana.UserId}/extend", ana)).Should().Be(409);
    }

    [Fact]
    public async Task AfterTheEnd_ExtendingAsksForTheConfirmation_AndBringsBackFor30Days()
    {
        await using var kit = await StartAsync(("Modules:Identity:Households:MaxMembers", "2"));
        var (ana, bia) = await FamilyAsync(kit, new { kind = "guest", length = "hours:1", shares = new[] { AllTvs } });
        await ForgetConfirmationsAsync(kit);
        await using (var db = kit.App.Db())
        {
            await db.HouseholdMembers.Where(m => m.UserId == bia.UserId)
                .ExecuteUpdateAsync(s => s.SetProperty(m => m.Until, kit.App.Time.GetUtcNow()), Ct);
        }

        var path = $"/members/{bia.UserId}/extend";
        await AsksToConfirmAsync(kit, "POST", path, ana);
        await AsksToConfirmAsync(kit, "PUT", $"/members/{bia.UserId}", ana, new { length = "hours:1" });
        await kit.ConfirmAsync(ana);
        await kit.OkAsync("POST", path, ana);
        (await RowAsync(kit, bia)).Until.Should().Be(kit.App.Time.GetUtcNow().AddHours(1));
        (await MeAsync(kit, bia)).Should().Contain(Tv);

        await using (var db = kit.App.Db())
        {
            await db.HouseholdMembers.Where(m => m.UserId == bia.UserId)
                .ExecuteUpdateAsync(s => s.SetProperty(m => m.Until, kit.App.Time.GetUtcNow()), Ct);
        }

        await kit.JoinAsync(ana, await kit.GuestAsync());
        (await kit.StatusAsync("POST", path, ana)).Should().Be(409, "the place was taken meanwhile");
        await using (var db = kit.App.Db())
        {
            await db.HouseholdMembers.Where(m => m.UserId == bia.UserId)
                .ExecuteUpdateAsync(s => s.SetProperty(m => m.Until, kit.App.Time.GetUtcNow().AddDays(-30)), Ct);
        }

        (await kit.StatusAsync("POST", path, ana)).Should().Be(404);
    }

    [Fact]
    public async Task Pause_StopsAtOnce_IsNotSolvedByAnotherLink_AndResumeGivesItBack()
    {
        await using var kit = await StartAsync();
        var (ana, bia) = await FamilyAsync(kit, ADay);
        (await MeAsync(kit, bia)).Should().Contain(Tv);

        (await kit.StatusAsync("POST", $"/members/{bia.UserId}/pause", ana)).Should().Be(204);
        (await kit.StatusAsync("POST", $"/members/{bia.UserId}/pause", ana)).Should().Be(204);

        (await MeAsync(kit, bia)).Should().BeEmpty();
        (await kit.AcceptAsync(bia, (await kit.InviteAsync(ana, ADay)).Token)).Should().Be(409);
        (await kit.StatusAsync("POST", $"/members/{bia.UserId}/resume", ana)).Should().Be(204);
        (await MeAsync(kit, bia)).Should().Contain(Tv);
        await using var db = kit.App.Db();
        (await db.LoginAudit.Where(a => a.Event.StartsWith("household_member_")).Select(a => a.Event).ToListAsync(Ct))
            .Should().BeEquivalentTo(["household_member_paused", "household_member_resumed"], "pausing twice changes nothing");
    }

    [Fact]
    public async Task AnEndedPerson_IsNotBroughtBackByAnOlderLink_AndANewerOneStartsAgain()
    {
        await using var kit = await StartAsync();
        var (ana, bia) = await FamilyAsync(kit, ADay);
        var older = await kit.InviteAsync(ana, new { kind = "guest", length = "forever", shares = new[] { AllPcs } });
        kit.App.Time.Advance(TimeSpan.FromSeconds(1));
        await using (var db = kit.App.Db())
        {
            await db.HouseholdMembers.Where(m => m.UserId == bia.UserId)
                .ExecuteUpdateAsync(s => s.SetProperty(m => m.Until, kit.App.Time.GetUtcNow()), Ct);
        }

        (await kit.AcceptAsync(bia, older.Token)).Should().Be(410);
        kit.App.Time.Advance(TimeSpan.FromSeconds(1));
        await kit.JoinAsync(ana, bia, new { kind = "guest", length = "forever", shares = new[] { AllPcs } });

        (await MeAsync(kit, bia)).Should().Equal([Pc], "nothing of the previous stay comes back");
    }

    [Fact]
    public async Task TheActionsOfTheHolder_ByAnybodyElse_Return404_AndChangeNothing()
    {
        await using var kit = await StartAsync();
        var (ana, family) = await FamilyAsync(kit);
        var (guest, ended, paused, stranger, other) = (
            await kit.GuestAsync(), await kit.GuestAsync(), await kit.GuestAsync(), await kit.GuestAsync(), await kit.PersonAsync("Davi"));
        await kit.JoinAsync(ana, guest, ADay);
        await kit.JoinAsync(ana, ended, ADay);
        await kit.JoinAsync(ana, paused);
        await kit.CreateAsync(other);
        var (invite, _) = await kit.InviteAsync(ana);
        (await kit.StatusAsync("POST", $"/members/{paused.UserId}/pause", ana)).Should().Be(204);
        await using (var db = kit.App.Db())
        {
            await db.HouseholdMembers.Where(m => m.UserId == ended.UserId)
                .ExecuteUpdateAsync(s => s.SetProperty(m => m.Until, kit.App.Time.GetUtcNow()), Ct);
        }

        var before = (await kit.OkAsync("GET", "", ana)).GetRawText();
        var target = $"/members/{guest.UserId}";
        foreach (var who in new[] { family, guest, ended, paused, stranger, other })
        {
            if (who != other)
            {
                await kit.ConfirmAsync(who);
                (await kit.StatusAsync("PUT", "/shares", who, new { shares = Array.Empty<object>() })).Should().Be(404);
                (await kit.StatusAsync("POST", "/invites", who, HouseholdKit.Forever)).Should().Be(404);
                (await kit.StatusAsync("PUT", "", who, new { name = "X" })).Should().Be(404);
                (await kit.StatusAsync("DELETE", "", who)).Should().Be(404);
            }

            (await kit.StatusAsync("PUT", target, who, new { length = "forever" })).Should().Be(404);
            foreach (var action in new[] { "extend", "pause", "resume", "remove" })
            {
                (await kit.StatusAsync("POST", $"{target}/{action}", who)).Should().Be(404, action);
            }

            (await kit.StatusAsync("POST", $"/invites/{invite}/revoke", who)).Should().Be(404);
        }

        (await kit.OkAsync("GET", "", ana)).GetRawText().Should().Be(before);
    }

    [Fact]
    public async Task TheNames_AreForTheHolderAndTheFamily_AndNotForWhoIsAGuestEndedOrPaused()
    {
        await using var kit = await StartAsync();
        var (ana, family) = await FamilyAsync(kit);
        var (guest, paused) = (await kit.GuestAsync(), await kit.GuestAsync());
        await kit.JoinAsync(ana, guest, ADay);
        await kit.JoinAsync(ana, paused);
        (await kit.StatusAsync("POST", $"/members/{paused.UserId}/pause", ana)).Should().Be(204);

        (await kit.MembersAsync(ana)).Should().HaveCount(4);
        (await kit.MembersAsync(family)).Should().HaveCount(4);
        (await kit.MembersAsync(guest)).Should().BeEquivalentTo([ana.UserId, guest.UserId]);
        (await kit.MembersAsync(paused)).Should().BeEquivalentTo([ana.UserId, paused.UserId]);
        var seen = (await kit.HouseholdAsync(family))!.Value.GetProperty("members").EnumerateArray()
            .Single(m => m.GetProperty("userId").GetGuid() == guest.UserId);
        (seen.GetProperty("kind").ValueKind, seen.GetProperty("until").ValueKind, seen.GetProperty("shares").ValueKind)
            .Should().Be((JsonValueKind.Null, JsonValueKind.Null, JsonValueKind.Null));
    }

    [Fact]
    public async Task APerson_HasTheirOwnFamilyAndIsInOthers_UpToTheLimit_AlsoTwoAtTheSameTime()
    {
        await using var kit = await StartAsync(("Modules:Identity:Households:MaxPerAccount", "3"));
        var (ana, bia) = await FamilyAsync(kit);
        await kit.CreateAsync(bia, "Da Bia");
        var (caio, davi) = (await kit.PersonAsync("Caio"), await kit.PersonAsync("Davi"));
        await kit.CreateAsync(caio);
        await kit.CreateAsync(davi);
        string[] tokens = [(await kit.InviteAsync(caio)).Token, (await kit.InviteAsync(davi)).Token];

        (await Race.RunTogetherAsync(2, i => kit.AcceptAsync(bia, tokens[i]), Ct)).Should().BeEquivalentTo([200, 409]);

        var all = await kit.OkAsync("GET", "", bia);
        all.GetProperty("own").GetProperty("name").GetString().Should().Be("Da Bia");
        all.GetProperty("others").GetArrayLength().Should().Be(2);
        await using var scope = kit.App.Services.CreateAsyncScope();
        var directory = scope.ServiceProvider.GetRequiredService<IHouseholdDirectory>();
        (await directory.MembersOfAsync(bia.UserId, Ct)).Should().HaveCount(3);
        (await directory.SharesHouseholdAsync(ana.UserId, bia.UserId, Ct)).Should().BeTrue();
        var ofAna = (await kit.HouseholdAsync(ana))!.Value.GetProperty("id").GetGuid();
        (await kit.LeaveAsync(bia, ofAna)).Should().Be(204);
        (await kit.LeaveAsync(bia, ofAna)).Should().Be(404);
        (await kit.LeaveAsync(bia)).Should().Be(409, "the family is theirs");
        (await kit.OkAsync("GET", "", bia)).GetProperty("others").GetArrayLength().Should().Be(1);
    }

    [Fact]
    public async Task TheLastPlace_IsForOneOfTwoPeopleAtTheSameTime()
    {
        await using var kit = await StartAsync(("Modules:Identity:Households:MaxMembers", "2"));
        var ana = await kit.PersonAsync("Ana");
        await kit.CreateAsync(ana);
        Person[] people = [await kit.GuestAsync(), await kit.GuestAsync()];
        string[] tokens = [(await kit.InviteAsync(ana)).Token, (await kit.InviteAsync(ana)).Token];

        (await Race.RunTogetherAsync(2, i => kit.AcceptAsync(people[i], tokens[i]), Ct)).Should().BeEquivalentTo([200, 409]);
    }

    [Fact]
    public async Task AGuestAccount_ConfirmsTheActionsOfTheFamily_WithThePassword()
    {
        await using var kit = await StartAsync();
        var bia = await kit.GuestAsync();
        await kit.CreateAsync(bia);
        (await kit.StatusAsync("POST", "/invites", bia, HouseholdKit.Forever)).Should().Be(403);

        foreach (var (password, expected) in new[] { ("wrong-password", 403), (bia.Password, 200) })
        {
            using var response = await kit.App.SendAsync(
                HttpMethod.Post, "/api/v1/identity/step-up/password", new { action = HouseholdKit.InviteAction, password }, bia.Token);
            ((int)response.StatusCode).Should().Be(expected);
        }

        (await kit.StatusAsync("POST", "/invites", bia, HouseholdKit.Forever)).Should().Be(200);
        await AsksToConfirmAsync(kit, "PUT", "", bia, new { name = "X" });
    }

    [Fact]
    public async Task TheCleaning_DeletesWhoEnded30DaysAgo_AndNobodyElse()
    {
        await using var kit = await StartAsync();
        var (ana, gone) = await FamilyAsync(kit, ADay);
        var (recent, family) = (await kit.GuestAsync(), await kit.GuestAsync());
        await kit.JoinAsync(ana, recent, ADay);
        await kit.JoinAsync(ana, family);
        var now = kit.App.Time.GetUtcNow();
        await using (var db = kit.App.Db())
        {
            foreach (var (who, until) in new[] { (gone, now.AddDays(-30)), (recent, now.AddDays(-30).AddSeconds(1)) })
            {
                await db.HouseholdMembers.Where(m => m.UserId == who.UserId).ExecuteUpdateAsync(s => s.SetProperty(m => m.Until, until), Ct);
            }
        }

        for (var run = 0; run < 2; run++)
        {
            await using var scope = kit.App.Services.CreateAsyncScope();
            var job = scope.ServiceProvider.GetServices<AuditPurgeJob>().Single(j => j.Name == "identity.recovery_records");
            (await job.RunAsync(scope.ServiceProvider, Ct)).Should().Be(run == 0 ? 1 : 0);
        }

        (await kit.MembersAsync(ana)).Should().BeEquivalentTo([ana.UserId, recent.UserId, family.UserId]);
        await using var after = kit.App.Db();
        (await after.HouseholdMembers.AnyAsync(m => m.UserId == gone.UserId, Ct)).Should().BeFalse();
        (await after.HouseholdShares.AnyAsync(s => s.UserId == gone.UserId, Ct)).Should().BeFalse();
        (await after.Users.AnyAsync(u => u.Id == gone.UserId, Ct)).Should().BeTrue("the account stays in the list of people");
    }

    [Fact]
    public async Task TheTrail_SaysWhatChangedForWhomAndUntilWhen_ById()
    {
        await using var kit = await StartAsync();
        var (ana, bia) = await FamilyAsync(kit, ADay);
        await kit.OkAsync("PUT", "/shares", ana, new { shares = new[] { AllTvs } });
        await kit.OkAsync("PUT", $"/members/{bia.UserId}", ana, new { kind = "family", length = "hours:2" });
        kit.App.Time.Advance(TimeSpan.FromMinutes(1));
        await kit.OkAsync("POST", $"/members/{bia.UserId}/extend", ana);

        await using var db = kit.App.Db();
        var lines = await db.LoginAudit.Where(a => a.Event.StartsWith("household_")).OrderBy(a => a.OccurredAt).ThenBy(a => a.Id).ToListAsync(Ct);
        var family = (await kit.HouseholdAsync(ana))!.Value.GetProperty("id").GetGuid();
        lines.Select(l => l.Event).Should().BeEquivalentTo(
            "household_created", "household_invite_created", "household_invite_accepted", "household_shares_changed",
            "household_member_changed", "household_member_extended");
        lines.Single(l => l.Event == "household_shares_changed").Detail.Should().Be($"{family:N}|{Tv}");
        var until = (await RowAsync(kit, bia)).Until!.Value;
        lines.Single(l => l.Event == "household_member_extended").Detail.Should().Be($"{bia.UserId:N}|{family:N}|until={until:yyyy-MM-ddTHH:mm:ssZ}");
        lines.Single(l => l.Event == "household_member_changed").Detail.Should().StartWith($"{bia.UserId:N}|{family:N}|kind=family,until=");
        lines.Single(l => l.Event == "household_invite_accepted").Detail.Should().Contain("until=");
        lines.Select(l => l.Detail!.Length).Max().Should().BeLessThan(200);
    }

    [Theory]
    [InlineData("POST", "/owner")]
    [InlineData("POST", "/leave")]
    public async Task TheRoutesThatEnded_AreGone(string method, string path)
    {
        await using var kit = await StartAsync();
        var (ana, bia) = await FamilyAsync(kit);

        (await kit.StatusAsync(method, path, ana, new { userId = bia.UserId })).Should().BeOneOf(404, 405);
        (await kit.HouseholdAsync(ana))!.Value.GetProperty("role").GetString().Should().Be("owner");
    }
}
