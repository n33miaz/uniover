using System.Globalization;
using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Audit;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Tv.Domain;
using UniOver.SharedKernel.Usage;
using static UniOver.IntegrationTests.Identity.People.PeopleKit;

namespace UniOver.IntegrationTests.Identity.People;

/// <summary>The time of use of a person: the limits, the refusal of the server, the minutes given for today and what everyone sees.</summary>
[Collection(PostgresGroup.Name)]
public sealed class UsageLimitTests(PostgresFixture postgres)
{
    private static readonly string[] Week = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

    private static object Limits(string module, int? minutes, params (string From, string To)[] hours) => new
    {
        modules = new[]
        {
            new
            {
                module,
                days = Week.Select(day => new { day, minutes, hours = hours.Select(h => new { from = h.From, to = h.To }) }),
            },
        },
    };

    private static async Task SetAsync(IdentityApp app, LoggedIn login, Guid person, object body)
    {
        using var response = await app.SendAsync(HttpMethod.Put, $"{GuestsRoute}/{person}/limits", body, login.AccessToken);
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync(Ct));
    }

    private static async Task<JsonElement> RefusedAsync(IdentityApp app, string route, string token)
    {
        using var response = await app.GetAsync(route, token);
        await ProblemAsync(response, HttpStatusCode.Forbidden, "usage-time");
        return await IdentityApp.JsonAsync(response);
    }

    private static async Task<HttpStatusCode> StatusAsync(IdentityApp app, string route, string token)
    {
        using var response = await app.GetAsync(route, token);
        return response.StatusCode;
    }

    /// <summary>One key every minute: a use that goes on from <paramref name="from"/> for that many minutes.</summary>
    private static Task UseTvAsync(IdentityApp app, Guid person, DateTimeOffset from, int minutes, string? detail = "OK") =>
        AuditKit.AddAsync(app.Database, [.. Enumerable.Range(0, minutes).Select(i =>
            AuditKit.Command(person, TvCommandNames.Key, detail, true, from.AddMinutes(i)))]);

    private static JsonElement Module(JsonElement usage, string module) =>
        usage.GetProperty("modules").EnumerateArray().Single(m => m.GetProperty("module").GetString() == module);

    [Fact]
    public async Task WithoutLimits_NothingIsRefused()
    {
        await using var app = await StartAsync(postgres);
        var person = await GuestAsync(app, "Bia");
        await UseTvAsync(app, person.UserId, app.Time.GetUtcNow().AddHours(-5), 290);

        (await StatusAsync(app, TvRoute, person.Login.AccessToken)).Should().NotBe(HttpStatusCode.Forbidden);
        (await StatusAsync(app, PcRoute, person.Login.AccessToken)).Should().NotBe(HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task WhenTheMinutesOfTheDayEnd_OnlyThatModuleIsRefused_AndItOpensTomorrow()
    {
        await using var app = await StartAsync(postgres);
        var owner = await app.LoginAsync();
        var person = await GuestAsync(app, "Bia");
        var now = app.Time.GetUtcNow();
        await SetAsync(app, owner, person.UserId, Limits(AccessPermissions.TvModule, 30));
        await UseTvAsync(app, person.UserId, now.AddMinutes(-20), 20);
        (await StatusAsync(app, TvRoute, person.Login.AccessToken)).Should().NotBe(HttpStatusCode.Forbidden);

        await UseTvAsync(app, person.UserId, now.AddMinutes(-60), 20);
        app.Time.Advance(TimeSpan.FromSeconds(31));

        var refused = await RefusedAsync(app, TvRoute, person.Login.AccessToken);
        refused.GetProperty("code").GetString().Should().Be("usage_minutes_ended");
        refused.GetProperty("module").GetString().Should().Be(AccessPermissions.TvModule);
        refused.GetProperty("opensAt").GetDateTimeOffset().Should().Be(new DateTimeOffset(2026, 12, 17, 3, 0, 0, TimeSpan.Zero));
        (await StatusAsync(app, PcRoute, person.Login.AccessToken)).Should().NotBe(HttpStatusCode.Forbidden);

        app.Time.Advance(TimeSpan.FromHours(10));
        var tomorrow = await app.LoginAsync(person.Email, person.Password);
        (await StatusAsync(app, TvRoute, tomorrow.AccessToken)).Should().NotBe(HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task OutsideTheHours_TheComputerIsRefused_UntilTheyOpen_InTheTimeZoneOfTheAccount()
    {
        await using var app = await StartAsync(postgres);
        var owner = await app.LoginAsync();
        var person = await GuestAsync(app, "Bia");

        // 15:00 in the default zone: closed between 14:00 and 19:00.
        await SetAsync(app, owner, person.UserId, Limits(AccessPermissions.PcModule, null, ("08:00", "14:00"), ("19:00", "21:30")));
        var refused = await RefusedAsync(app, PcRoute, person.Login.AccessToken);
        refused.GetProperty("code").GetString().Should().Be("usage_outside_hours");
        refused.GetProperty("opensAt").GetDateTimeOffset().Should().Be(new DateTimeOffset(2026, 12, 16, 22, 0, 0, TimeSpan.Zero));

        // The same instant is 18:00 in UTC and 03:00 of the next day in Tokyo.
        using var moved = await app.SendAsync(
            HttpMethod.Put, $"{GuestsRoute}/{person.UserId}/limits",
            new
            {
                timeZone = "Asia/Tokyo",
                modules = new[] { new { module = AccessPermissions.PcModule, days = new[] { new { day = "thursday", hours = new[] { new { from = "02:00", to = "04:00" } } } } } },
            },
            owner.AccessToken);
        moved.StatusCode.Should().Be(HttpStatusCode.OK, await moved.Content.ReadAsStringAsync(Ct));
        (await StatusAsync(app, PcRoute, person.Login.AccessToken)).Should().NotBe(HttpStatusCode.Forbidden, "a change holds at once");
    }

    [Fact]
    public async Task TheAdministrator_GivesMinutesForToday_AndThePersonSeesEverything()
    {
        await using var app = await StartAsync(postgres);
        var owner = await app.LoginAsync();
        var manager = await ManagerAsync(app, owner, "Alice");
        var person = await GuestAsync(app, "Bia");
        await UseTvAsync(app, person.UserId, app.Time.GetUtcNow().AddMinutes(-60), 40);
        await SetAsync(app, manager.Login, person.UserId, Limits(AccessPermissions.TvModule, 30));
        await RefusedAsync(app, TvRoute, person.Login.AccessToken);

        using (var extra = await app.SendAsync(
            HttpMethod.Post, $"{GuestsRoute}/{person.UserId}/extra-minutes", new { module = AccessPermissions.TvModule, minutes = 20 }, manager.Login.AccessToken))
        {
            extra.StatusCode.Should().Be(HttpStatusCode.OK, await extra.Content.ReadAsStringAsync(Ct));
        }

        (await StatusAsync(app, TvRoute, person.Login.AccessToken)).Should().NotBe(HttpStatusCode.Forbidden);
        var mine = await JsonAsync(app, MyUsage, person.Login);
        var tv = Module(mine, AccessPermissions.TvModule);
        tv.GetProperty("open").GetBoolean().Should().BeTrue();
        tv.GetProperty("extraMinutesToday").GetInt32().Should().Be(20);
        tv.GetProperty("minutesUsedToday").GetInt32().Should().Be(44, "the last key counts for the window of activity");
        tv.GetProperty("minutesLeftToday").GetInt32().Should().Be(6);
        tv.GetProperty("limits").GetArrayLength().Should().Be(7);
        mine.GetProperty("managedBy").EnumerateArray().Select(m => m.GetProperty("id").GetGuid())
            .Should().Equal(await AuditKit.OwnerIdAsync(app), manager.UserId);
        mine.GetProperty("measured").EnumerateArray().Select(m => m.GetString()).Should().Contain(["tv.commands", "time.module:tv", "last-activity"]);

        (await AuditAsync(app, "usage_limits_changed")).Should().ContainSingle().Which.UserId.Should().Be(manager.UserId);
        (await AuditAsync(app, "usage_extra_given")).Should().ContainSingle().Which.Detail.Should().Be($"{person.UserId:N}|module:tv,minutes=20");
        (await AuditAsync(app, "usage_time_closed")).Should().ContainSingle().Which.Detail.Should().Be("module:tv|minutes");
    }

    [Fact]
    public async Task ThePanel_HasTheTimeByDay_TheDevices_AndWhatTheLimitsDid_AndNoContent()
    {
        await using var app = await StartAsync(postgres);
        var owner = await app.LoginAsync();
        var person = await GuestAsync(app, "Bia");
        var other = await GuestAsync(app, "Caio");
        var now = app.Time.GetUtcNow();
        var tvId = await TvAsync(app);
        await AuditKit.AddAsync(app.Database, [.. Enumerable.Range(0, 11).Select(i => CommandAuditEntry.Create(
            person.UserId, "agent", TvCommandNames.Key, "SECRETKEY", true, null, 1, new ClientInfo("203.0.113.5", "UA-tv"), now.AddDays(-10).AddMinutes(i), tvId))]);
        await UseTvAsync(app, person.UserId, now.AddMinutes(-30), 16);

        // What a schedule did on its own, and a key of someone else, are not time of this person.
        await AuditKit.AddAsync(
            app.Database,
            AuditKit.Command(person.UserId, TvCommandNames.PowerOff, "scheduled", true, now.AddDays(-2)),
            AuditKit.Command(other.UserId, TvCommandNames.Key, "OK", true, now.AddDays(-3)));
        await SetAsync(app, owner, person.UserId, Limits(AccessPermissions.TvModule, 10));
        await RefusedAsync(app, TvRoute, person.Login.AccessToken);

        var usage = await JsonAsync(app, $"{GuestsRoute}/{person.UserId}/usage", owner);
        var tv = Module(usage, AccessPermissions.TvModule);
        tv.GetProperty("measured").GetBoolean().Should().BeTrue();
        tv.GetProperty("minutesLast7Days").GetInt32().Should().Be(20);
        tv.GetProperty("minutesLast30Days").GetInt32().Should().Be(35);
        var days = tv.GetProperty("days").EnumerateArray().ToDictionary(d => d.GetProperty("day").GetString()!, d => d.GetProperty("minutes").GetInt32());
        days.Should().BeEquivalentTo(new Dictionary<string, int> { ["2026-12-06"] = 15, ["2026-12-16"] = 20 });
        tv.GetProperty("timesClosed").GetProperty("last7Days").GetInt32().Should().Be(1);
        var pc = Module(usage, AccessPermissions.PcModule);
        pc.GetProperty("measured").GetBoolean().Should().BeTrue("the computer reports its time");
        pc.GetProperty("minutesUsedToday").GetInt32().Should().Be(0, "the time of the TV is not time of the computer");
        pc.GetProperty("minutesLast7Days").GetInt32().Should().Be(0);
        pc.GetProperty("minutesLast30Days").GetInt32().Should().Be(0);
        pc.GetProperty("days").GetArrayLength().Should().Be(0);
        usage.GetProperty("devices").EnumerateArray().Select(d => d.GetProperty("name").GetString()).Should().Equal("Sala");
        usage.GetProperty("lastActivityAt").GetDateTimeOffset().Should().Be(now.AddMinutes(-15));
        usage.GetRawText().Should().NotContain("SECRETKEY").And.NotContain("203.0.113.5").And.NotContain("UA-tv").And.NotContain(person.Email);
        (await JsonAsync(app, MyUsage, person.Login)).GetProperty("modules").GetRawText()
            .Should().Be(usage.GetProperty("modules").GetRawText(), "the person sees the same numbers");
    }

    [Fact]
    public async Task ADirectChannel_CountsByWhatItCarried_NeverByHowLongItWasOpen()
    {
        await using var app = await StartAsync(postgres);
        var owner = await app.LoginAsync();
        var person = await GuestAsync(app, "Bia");
        var now = app.Time.GetUtcNow();
        var tvId = Guid.NewGuid();
        CommandAuditEntry Direct(string detail, DateTimeOffset at) => CommandAuditEntry.Create(
            person.UserId, "agent", TvCommandNames.Key, detail, true, null, null, new ClientInfo(null, null), at, tvId);
        await AuditKit.AddAsync(
            app.Database,
            Direct("via=direct opened", now.AddMinutes(-9)),
            Direct("via=direct count=1 reason=idle", now.AddMinutes(-1)));

        var usage = await JsonAsync(app, $"{GuestsRoute}/{person.UserId}/usage", owner);
        Module(usage, AccessPermissions.TvModule).GetProperty("minutesUsedToday").GetInt32().Should().Be(5, "one command is worth five minutes at most");
    }

    [Fact]
    public async Task ADirectChannel_IsNeverJoinedWithTheOpeningOfOneThatCarriedNothing()
    {
        await using var app = await StartAsync(postgres);
        var person = await GuestAsync(app, "Bia");
        var tvId = Guid.NewGuid();
        var two = app.Time.GetUtcNow().AddHours(-10);
        CommandAuditEntry Direct(string detail, DateTimeOffset at, string agent = "agent") => CommandAuditEntry.Create(
            person.UserId, agent, TvCommandNames.Key, detail, true, null, null, new ClientInfo(null, null), at, tvId);
        await AuditKit.AddAsync(
            app.Database,
            Direct("via=direct opened", two),
            Direct("via=direct opened", two.AddMinutes(15)),
            Direct("via=direct opened", two.AddMinutes(30)),
            Direct("via=direct opened", two.AddMinutes(179), "another"),
            Direct("via=direct opened", two.AddMinutes(180)),
            Direct("via=direct count=40 reason=idle", two.AddMinutes(183)));

        (await StretchesAsync(app, person.UserId, two.AddMinutes(-1))).Should().ContainSingle()
            .Which.Should().Be(new UsageStretch(person.UserId, two.AddMinutes(180), two.AddMinutes(183), 40, null));
    }

    [Fact]
    public async Task DirectChannels_ThatFollowEachOther_KeepEachItsOwnTime()
    {
        await using var app = await StartAsync(postgres);
        var person = await GuestAsync(app, "Bia");
        var tvId = Guid.NewGuid();
        var start = app.Time.GetUtcNow().AddHours(-1);
        CommandAuditEntry Direct(string detail, DateTimeOffset at) => CommandAuditEntry.Create(
            person.UserId, "agent", TvCommandNames.Key, detail, true, null, null, new ClientInfo(null, null), at, tvId);

        // A renewal opens the next channel a moment before the one in use closes.
        await AuditKit.AddAsync(
            app.Database,
            Direct("via=direct opened", start),
            Direct("via=direct opened", start.AddMinutes(9)),
            Direct("via=direct count=30 reason=replaced", start.AddMinutes(9).AddSeconds(2)),
            Direct("via=direct count=20 reason=idle", start.AddMinutes(15)));

        (await StretchesAsync(app, person.UserId, start.AddMinutes(12))).Should().Equal(
            new UsageStretch(person.UserId, start.AddMinutes(9), start.AddMinutes(15), 20, null));
        (await StretchesAsync(app, person.UserId, start)).Should().BeEquivalentTo(
        [
            new UsageStretch(person.UserId, start, start.AddMinutes(9).AddSeconds(2), 30, null),
            new UsageStretch(person.UserId, start.AddMinutes(9), start.AddMinutes(15), 20, null),
        ]);
    }

    /// <summary>A silent channel, then twelve that carry twenty keys in one minute each: 12 × (1 + 5) minutes.</summary>
    [Theory]
    [InlineData(9)]
    [InlineData(7)]
    public async Task ASilentDirectChannel_AddsNoTime_ToTheOnesAfterIt(int every)
    {
        await using var app = await StartAsync(postgres);
        var person = await GuestAsync(app, "Bia");
        var start = app.Time.GetUtcNow().AddHours(-3);
        var tvId = Guid.NewGuid();
        await AuditKit.AddAsync(app.Database, [
            Opened(person.UserId, tvId, start),
            .. Enumerable.Range(1, 12).SelectMany(i => new[]
            {
                Opened(person.UserId, tvId, start.AddMinutes(i * every)),
                Closed(person.UserId, tvId, start.AddMinutes((i * every) + 1), 20),
            })]);

        var tv = Module(await JsonAsync(app, MyUsage, person.Login), AccessPermissions.TvModule);
        tv.GetProperty("minutesUsedToday").GetInt32().Should().Be(72);
    }

    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    public async Task SilentOpenings_InsideTheLifeOfTheToken_AreNotTheStartOfTheNextChannel(int silent)
    {
        await using var app = await StartAsync(postgres);
        var person = await GuestAsync(app, "Bia");
        var start = app.Time.GetUtcNow().AddHours(-1);
        var tvId = Guid.NewGuid();
        var opened = start.AddMinutes(silent * 2);
        await AuditKit.AddAsync(app.Database, [
            .. Enumerable.Range(0, silent).Select(i => Opened(person.UserId, tvId, start.AddMinutes(i * 2))),
            Opened(person.UserId, tvId, opened),
            Closed(person.UserId, tvId, opened.AddMinutes(3), 40)]);

        (await StretchesAsync(app, person.UserId, start)).Should().Equal(
            new UsageStretch(person.UserId, opened, opened.AddMinutes(3), 40, null));
    }

    [Theory]
    [InlineData(null, 2)]
    [InlineData("40", 30)]
    public async Task ARenewalAfterASilentChannel_KeepsTheTimeOfTheChannelItReplaces(string? overlap, int closesAfter)
    {
        await using var app = await StartAsync(
            postgres, overlap is null ? null : new Dictionary<string, string?> { ["Modules:Tv:DirectOverlapSeconds"] = overlap });
        var person = await GuestAsync(app, "Bia");
        var start = app.Time.GetUtcNow().AddHours(-1);
        var tvId = Guid.NewGuid();
        var used = start.AddMinutes(1);
        var renewed = start.AddMinutes(9);
        await AuditKit.AddAsync(
            app.Database,
            Opened(person.UserId, tvId, start),
            Opened(person.UserId, tvId, used),
            Opened(person.UserId, tvId, renewed),
            Closed(person.UserId, tvId, renewed.AddSeconds(closesAfter), 30, "replaced"),
            Closed(person.UserId, tvId, renewed.AddMinutes(6), 20));

        (await StretchesAsync(app, person.UserId, start)).Should().BeEquivalentTo(
        [
            new UsageStretch(person.UserId, used, renewed.AddSeconds(closesAfter), 30, null),
            new UsageStretch(person.UserId, renewed, renewed.AddMinutes(6), 20, null),
        ]);
    }

    /// <summary>A channel that lasts less than the overlap: each one is worth its own seconds and the five minutes after its last key.</summary>
    [Fact]
    public async Task ShortDirectChannels_AfterASilentOne_StartAtTheirOwnOpening()
    {
        await using var app = await StartAsync(postgres);
        var person = await GuestAsync(app, "Bia");
        var start = app.Time.GetUtcNow().AddHours(-3);
        var tvId = Guid.NewGuid();
        var openings = Enumerable.Range(1, 12).Select(i => start.AddMinutes(9 * i)).ToList();
        await AuditKit.AddAsync(app.Database, [
            Opened(person.UserId, tvId, start),
            .. openings.SelectMany(at => new[] { Opened(person.UserId, tvId, at), Closed(person.UserId, tvId, at.AddSeconds(5), 3) })]);

        (await StretchesAsync(app, person.UserId, start)).Should().BeEquivalentTo(
            openings.Select(at => new UsageStretch(person.UserId, at, at.AddSeconds(5), 3, null)));
        Module(await JsonAsync(app, MyUsage, person.Login), AccessPermissions.TvModule)
            .GetProperty("minutesUsedToday").GetInt32().Should().Be(61);
    }

    /// <summary>The next channel of the computer may be recorded after the closing, and for another TV or account.</summary>
    [Theory]
    [InlineData(1, false, false)]
    [InlineData(1, true, false)]
    [InlineData(-1, true, false)]
    [InlineData(1, false, true)]
    [InlineData(-1, false, true)]
    public async Task AShortReplacedChannel_StartsAtItsOwnOpening(int nextAfter, bool otherTv, bool otherAccount)
    {
        await using var app = await StartAsync(postgres);
        var person = await GuestAsync(app, "Bia");
        var start = app.Time.GetUtcNow().AddHours(-1);
        var tvId = Guid.NewGuid();
        var opened = start.AddMinutes(9);
        var closed = opened.AddSeconds(5);
        await AuditKit.AddAsync(
            app.Database,
            Opened(person.UserId, tvId, start),
            Opened(person.UserId, tvId, opened),
            Closed(person.UserId, tvId, closed, 3, "replaced"),
            Opened(otherAccount ? Guid.NewGuid() : person.UserId, otherTv ? Guid.NewGuid() : tvId, closed.AddSeconds(nextAfter)));

        (await StretchesAsync(app, person.UserId, start)).Should().Equal(
            new UsageStretch(person.UserId, opened, closed, 3, null));
    }

    private static CommandAuditEntry Opened(Guid person, Guid tvId, DateTimeOffset at) => Direct(person, tvId, "via=direct opened", at);

    private static CommandAuditEntry Closed(Guid person, Guid tvId, DateTimeOffset at, int count, string reason = "idle") =>
        Direct(person, tvId, $"via=direct count={count} reason={reason}", at);

    private static CommandAuditEntry Direct(Guid person, Guid tvId, string detail, DateTimeOffset at) => CommandAuditEntry.Create(
        person, "agent", TvCommandNames.Key, detail, true, null, null, new ClientInfo(null, null), at, tvId);

    [Fact]
    public async Task ACommandThatDidNotReachTheTv_UsesNoMinutes()
    {
        await using var app = await StartAsync(postgres);
        var owner = await app.LoginAsync();
        var person = await GuestAsync(app, "Bia");
        var now = app.Time.GetUtcNow();
        await SetAsync(app, owner, person.UserId, Limits(AccessPermissions.TvModule, 30));
        await AuditKit.AddAsync(app.Database, [.. Enumerable.Range(0, 60).Select(i =>
            AuditKit.Command(person.UserId, TvCommandNames.Key, "OK", false, now.AddMinutes(i - 90)))]);
        await UseTvAsync(app, person.UserId, now.AddMinutes(-20), 1);

        (await StatusAsync(app, TvRoute, person.Login.AccessToken)).Should().NotBe(HttpStatusCode.Forbidden);
        var tv = Module(await JsonAsync(app, MyUsage, person.Login), AccessPermissions.TvModule);
        tv.GetProperty("minutesUsedToday").GetInt32().Should().Be(5);
        tv.GetProperty("minutesLeftToday").GetInt32().Should().Be(25);
    }

    private static async Task<IReadOnlyList<UsageStretch>> StretchesAsync(IdentityApp app, Guid person, DateTimeOffset since)
    {
        await using var scope = app.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetServices<IUsageTimeSource>()
            .Single(s => s.ModulePermission == AccessPermissions.TvModule).ReadAsync(person, since, app.Time.GetUtcNow(), things: null, Ct);
    }

    [Fact]
    public async Task ThePersonIsWarned_SomeMinutesBefore()
    {
        await using var app = await StartAsync(postgres);
        var owner = await app.LoginAsync();
        var person = await GuestAsync(app, "Bia");
        await SetAsync(app, owner, person.UserId, Limits(AccessPermissions.PcModule, null, ("08:00", "15:08")));

        var before = Module(await JsonAsync(app, MyUsage, person.Login), AccessPermissions.PcModule);
        before.GetProperty("warning").GetBoolean().Should().BeFalse();
        before.GetProperty("closesAt").GetDateTimeOffset().Should().Be(app.Time.GetUtcNow().AddMinutes(8));

        app.Time.Advance(TimeSpan.FromMinutes(4));
        Module(await JsonAsync(app, MyUsage, person.Login), AccessPermissions.PcModule).GetProperty("warning").GetBoolean().Should().BeTrue();

        app.Time.Advance(TimeSpan.FromMinutes(4));
        await RefusedAsync(app, PcRoute, person.Login.AccessToken);
    }

    [Fact]
    public async Task AFailureOfTheCount_LetsThePersonIn_AndIsLogged()
    {
        await using var app = await StartAsync(postgres);
        var owner = await app.LoginAsync();
        var person = await GuestAsync(app, "Bia");
        await SetAsync(app, owner, person.UserId, Limits(AccessPermissions.TvModule, 1));
        await UseTvAsync(app, person.UserId, app.Time.GetUtcNow().AddMinutes(-20), 10);
        await using (var db = app.Db())
        {
            await db.Database.ExecuteSqlRawAsync("ALTER TABLE tv.command_audit RENAME TO command_audit_away", Ct);
        }

        // Past the answer kept from before the table went away.
        app.Time.Advance(TimeSpan.FromSeconds(31));

        using var response = await app.GetAsync("/api/v1/tv/tvs", person.Login.AccessToken);
        response.StatusCode.Should().NotBe(HttpStatusCode.Forbidden);
        app.Logs.Lines.Should().Contain(l => l.StartsWith("Warning", StringComparison.Ordinal) && l.Contains("tempo de uso", StringComparison.Ordinal));
    }

    [Fact]
    public async Task ExtraMinutes_SentAgainAfterAFailedAnswer_AreGivenOnce()
    {
        await using var app = await StartAsync(postgres);
        var owner = await app.LoginAsync();
        var person = await GuestAsync(app, "Bia");
        await SetAsync(app, owner, person.UserId, Limits(AccessPermissions.TvModule, 30));
        var key = Guid.NewGuid();
        Task<HttpResponseMessage> GiveAsync(int minutes, Guid sent) => app.SendAsync(
            HttpMethod.Post, $"{GuestsRoute}/{person.UserId}/extra-minutes", new { module = AccessPermissions.TvModule, minutes },
            owner.AccessToken, idempotencyKey: sent);

        // The minutes are saved and then the use cannot be read for the answer.
        await using (var db = app.Db())
        {
            await db.Database.ExecuteSqlRawAsync("ALTER TABLE tv.command_audit RENAME TO command_audit_away", Ct);
            using var failed = await GiveAsync(20, key);
            ((int)failed.StatusCode).Should().BeGreaterThanOrEqualTo(500);
            await db.Database.ExecuteSqlRawAsync("ALTER TABLE tv.command_audit_away RENAME TO command_audit", Ct);
        }

        using var again = await GiveAsync(20, key);
        again.StatusCode.Should().Be(HttpStatusCode.OK, await again.Content.ReadAsStringAsync(Ct));
        Module(await IdentityApp.JsonAsync(again), AccessPermissions.TvModule).GetProperty("extraMinutesToday").GetInt32().Should().Be(20);
        (await AuditAsync(app, "usage_extra_given")).Should().ContainSingle();

        using var another = await GiveAsync(20, Guid.NewGuid());
        Module(await IdentityApp.JsonAsync(another), AccessPermissions.TvModule).GetProperty("extraMinutesToday").GetInt32().Should().Be(40);
    }

    [Fact]
    public async Task AFailureToReadTheLimits_KeepsThePermissions_AndIsLogged()
    {
        await using var app = await StartAsync(postgres);
        var person = await GuestAsync(app, "Bia", AccessPermissions.TvModule, AccessPermissions.TrainingModule);
        await using (var db = app.Db())
        {
            await db.Database.ExecuteSqlRawAsync("ALTER TABLE identity.usage_limits RENAME TO usage_limits_away", Ct);
        }

        var grants = app.Services.GetRequiredService<IAccessGrants>();
        (await grants.GetAsync(person.UserId, Ct)).Should().BeEquivalentTo(AccessPermissions.TvModule, AccessPermissions.TrainingModule);
        (await grants.HasAsync(person.UserId, AccessPermissions.TrainingModule, Ct)).Should().BeTrue();
        (await grants.HasAsync(person.UserId, AccessPermissions.TvModule, Ct)).Should().BeTrue("a limit that cannot be read locks nobody out");
        (await grants.HasAsync(person.UserId, AccessPermissions.PcModule, Ct)).Should().BeFalse();
        app.Logs.Lines.Should().Contain(l => l.StartsWith("Warning", StringComparison.Ordinal) && l.Contains("tempo de uso", StringComparison.Ordinal));
    }

    [Fact]
    public async Task AFailureToReadThePermissions_StillRefusesEverything()
    {
        await using var app = await StartAsync(postgres);
        var person = await GuestAsync(app, "Bia", AccessPermissions.TrainingModule);
        await using (var db = app.Db())
        {
            await db.Database.ExecuteSqlRawAsync("ALTER TABLE identity.user_grants RENAME TO user_grants_away", Ct);
        }

        var grants = app.Services.GetRequiredService<IAccessGrants>();
        (await grants.HasAsync(person.UserId, AccessPermissions.TrainingModule, Ct)).Should().BeFalse();
        (await grants.GetAsync(person.UserId, Ct)).Should().BeEmpty();
    }

    [Fact]
    public async Task ALimitThatWasSet_StillCloses_WhenTheListOfLimitsCouldNotBeReadBefore()
    {
        await using var app = await StartAsync(postgres);
        var owner = await app.LoginAsync();
        var person = await GuestAsync(app, "Bia");
        await SetAsync(app, owner, person.UserId, Limits(AccessPermissions.PcModule, 0));
        var grants = app.Services.GetRequiredService<IAccessGrants>();
        await using (var db = app.Db())
        {
            await db.Database.ExecuteSqlRawAsync("ALTER TABLE identity.usage_limits RENAME TO usage_limits_away", Ct);
            (await grants.HasAsync(person.UserId, AccessPermissions.TrainingModule, Ct)).Should().BeTrue();
            await db.Database.ExecuteSqlRawAsync("ALTER TABLE identity.usage_limits_away RENAME TO usage_limits", Ct);
        }

        (await grants.HasAsync(person.UserId, AccessPermissions.PcModule, Ct)).Should().BeFalse("the gate reads the limit by itself");
        (await grants.HasAsync(person.UserId, AccessPermissions.TvModule, Ct)).Should().BeTrue("the television has no limit");
    }

    [Fact]
    public async Task ALimitThatCouldNotBeRead_IsReadAgain_AtTheNextQuestion()
    {
        await using var app = await StartAsync(postgres);
        var person = await GuestAsync(app, "Bia");
        var grants = app.Services.GetRequiredService<IAccessGrants>();
        await using (var db = app.Db())
        {
            // Written straight to the table: the route would also wake the worker, which asks about the module by itself.
            db.UsageLimits.Add(UsageLimit.Create(
                person.UserId, AccessPermissions.PcModule, [new DayUsageRule(DayOfWeek.Wednesday, 0, [])], person.UserId, app.Time.GetUtcNow()));
            await db.SaveChangesAsync(Ct);
            await db.Database.ExecuteSqlRawAsync("ALTER TABLE identity.usage_limits RENAME TO usage_limits_away", Ct);
            (await grants.HasAsync(person.UserId, AccessPermissions.PcModule, Ct)).Should().BeTrue("a limit that cannot be read locks nobody out");
            await db.Database.ExecuteSqlRawAsync("ALTER TABLE identity.usage_limits_away RENAME TO usage_limits", Ct);
        }

        (await grants.HasAsync(person.UserId, AccessPermissions.PcModule, Ct)).Should().BeFalse("the answer of a failure is not kept");
    }

    public static TheoryData<string> InvalidLimits => new()
    {
        """{"modules":[{"module":"module:training","days":[]}]}""",
        """{"modules":[{"module":"module:tv","days":[{"day":"funday","minutes":10}]}]}""",
        """{"modules":[{"module":"module:tv","days":[{"day":"monday","minutes":1441}]}]}""",
        """{"modules":[{"module":"module:tv","days":[{"day":"monday","minutes":-1}]}]}""",
        """{"modules":[{"module":"module:tv","days":[{"day":"monday","hours":[{"from":"10:00","to":"09:00"}]}]}]}""",
        """{"modules":[{"module":"module:tv","days":[{"day":"monday","hours":[{"from":"08:00","to":"12:00"},{"from":"11:00","to":"13:00"}]}]}]}""",
        """{"modules":[{"module":"module:tv","days":[{"day":"monday"},{"day":"monday"}]}]}""",
        """{"modules":[{"module":"module:tv","days":[]},{"module":"module:tv","days":[]}]}""",
        """{"timeZone":"Nowhere/Land","modules":[]}""",
        "{}",
    };

    [Theory]
    [MemberData(nameof(InvalidLimits))]
    public async Task AnInvalidLimit_Is400_AndNothingIsStored(string body)
    {
        await using var app = await StartAsync(postgres);
        var owner = await app.LoginAsync();
        var person = await GuestAsync(app, "Bia");
        using var response = await app.SendAsync(
            HttpMethod.Put, $"{GuestsRoute}/{person.UserId}/limits", JsonSerializer.Deserialize<JsonElement>(body), owner.AccessToken);
        response.StatusCode.Should().Be(HttpStatusCode.BadRequest, await response.Content.ReadAsStringAsync(Ct));
        (await AuditAsync(app, "usage_limits_changed")).Should().BeEmpty();
    }

    [Fact]
    public async Task ExtraMinutes_NeedALimitOfMinutes_AndAReasonableNumber()
    {
        await using var app = await StartAsync(postgres);
        var owner = await app.LoginAsync();
        var person = await GuestAsync(app, "Bia");
        var route = $"{GuestsRoute}/{person.UserId}/extra-minutes";

        using var none = await app.SendAsync(HttpMethod.Post, route, new { module = AccessPermissions.TvModule, minutes = 10 }, owner.AccessToken);
        await ProblemAsync(none, HttpStatusCode.Conflict, "usage-no-minutes");
        using var tooMany = await app.SendAsync(HttpMethod.Post, route, new { module = AccessPermissions.TvModule, minutes = 10_000 }, owner.AccessToken);
        tooMany.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        using var self = await app.SendAsync(HttpMethod.Post, route, new { module = AccessPermissions.TvModule, minutes = 10 }, person.Login.AccessToken);
        self.StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    private static async Task<Guid> TvAsync(IdentityApp app)
    {
        var tv = ConfiguredTv.CreateDefault("Sala", "agent", await AuditKit.OwnerIdAsync(app), app.Time.GetUtcNow());
        await using var db = UniOver.IntegrationTests.Tv.TvApp.CreateContext(app.Database.OwnerConnection);
        db.Tvs.Add(tv);
        await db.SaveChangesAsync(Ct);
        return tv.Id;
    }

    [Fact]
    public void TheFirstDayOfTheTests_IsAWednesday() =>
        Wednesday.ToOffset(TimeSpan.FromHours(-3)).ToString("dddd HH:mm", CultureInfo.InvariantCulture).Should().Be("Wednesday 15:00");
}
