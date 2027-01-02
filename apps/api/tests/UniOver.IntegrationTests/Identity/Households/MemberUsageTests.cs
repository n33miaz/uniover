using System.Globalization;
using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Audit;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.People;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Tv;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PcUsageTime;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Tv.Domain;
using UniOver.SharedKernel.Usage;

namespace UniOver.IntegrationTests.Identity.Households;

/// <summary>What the head of a family sees of the use of a member (ADR 0064): only their own things, and the member sees the same.</summary>
[Collection(PostgresGroup.Name)]
public sealed class MemberUsageTests(PostgresFixture postgres)
{
    private const string TvPermission = AccessPermissions.TvModule;
    private const string PcPermission = AccessPermissions.PcModule;
    private const string Address = "203.0.113.5";
    private const string Browser = "UA-family";

    private static readonly string[] Control = [ShareScopes.Control];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private sealed class Scene(IdentityApp app) : IAsyncDisposable
    {
        private int _things;

        public IdentityApp App { get; } = app;

        /// <summary>15:00 of a Wednesday for every account here.</summary>
        public DateTimeOffset Now => App.Time.GetUtcNow();

        public Task<GuestSession> PersonAsync(string name) => PeopleKit.GuestAsync(App, name);

        public async Task<Guid> TvAsync(GuestSession owner, string name)
        {
            var tv = ConfiguredTv.CreateWithoutPc(
                name, "android", (++_things).ToString("x64", CultureInfo.InvariantCulture), owner.UserId, Now.AddDays(-40));
            await using var db = TvApp.CreateContext(App.Database.OwnerConnection);
            db.Tvs.Add(tv);
            await db.SaveChangesAsync(Ct);
            return tv.Id;
        }

        public async Task<Guid> PcAsync(GuestSession owner, string name)
        {
            var pc = Agent.Create(Guid.CreateVersion7(), $"pc-{++_things}", name, "windows", owner.UserId, Now.AddDays(-40));
            await AuditKit.AddAgentAsync(App.Database, pc);
            return pc.Id;
        }

        /// <summary>The family of the head, which shares every TV and every PC of theirs, with these people in it for 20 days.</summary>
        public async Task<Guid> FamilyAsync(GuestSession head, params GuestSession[] people)
        {
            var id = await EmptyFamilyAsync(head, Now.AddDays(-20), people);
            await ShareAsync(id, null, TvPermission, null, Control);
            await ShareAsync(id, null, PcPermission, null, Control);
            return id;
        }

        public async Task<Guid> EmptyFamilyAsync(GuestSession head, DateTimeOffset joined, params GuestSession[] people)
        {
            var family = Household.Create("Casa", head.UserId, joined);
            await using var db = App.Db();
            db.Households.Add(family);
            db.HouseholdMembers.Add(HouseholdMember.Create(family.Id, head.UserId, invitedBy: null, joined));
            db.HouseholdMembers.AddRange(people.Select(p => HouseholdMember.Create(family.Id, p.UserId, head.UserId, joined)));
            await db.SaveChangesAsync(Ct);
            return family.Id;
        }

        public async Task ShareAsync(Guid family, GuestSession? person, string module, Guid? item, params string[] scopes)
        {
            await using var db = App.Db();
            db.HouseholdShares.Add(HouseholdShare.Create(family, person?.UserId, module, item, scopes, Guid.NewGuid(), Now));
            await db.SaveChangesAsync(Ct);
        }

        public async Task ChangeAsync(Guid family, GuestSession person, Action<HouseholdMember> change)
        {
            await using var db = App.Db();
            change(await db.HouseholdMembers.SingleAsync(m => m.HouseholdId == family && m.UserId == person.UserId, Ct));
            await db.SaveChangesAsync(Ct);
        }

        public static CommandAuditEntry Line(
            GuestSession person, Guid tv, DateTimeOffset at, string command = TvCommandNames.Key, string? detail = "HOME") =>
            CommandAuditEntry.Create(person.UserId, "agent", command, detail, true, null, 1, new ClientInfo(Address, Browser), at, tv);

        public static PairingAuditEntry PcLine(
            GuestSession person, Guid? pc, DateTimeOffset at, string name = PairingEvents.PcLock, Guid? about = null) =>
            PairingAuditEntry.Create(name, pc, null, person.UserId, Address, Browser, at, about);

        /// <summary>One key every minute, for that many minutes: worth four more, the window of the last one.</summary>
        public Task UseTvAsync(GuestSession person, Guid tv, DateTimeOffset from, int minutes) =>
            AuditKit.AddAsync(App.Database, [.. Enumerable.Range(0, minutes).Select(i => Line(person, tv, from.AddMinutes(i)))]);

        public Task UsePcAsync(GuestSession person, Guid pc, DateTimeOffset from, DateTimeOffset to) => AuditKit.ExecuteAsync(
            App.Database.OwnerConnection,
            string.Create(CultureInfo.InvariantCulture, $"""
                INSERT INTO devices.pc_usage (id, user_id, agent_id, started_at, last_at, actions)
                VALUES ('{Guid.CreateVersion7()}', '{person.UserId}', '{pc}', '{from:O}', '{to:O}', 1000)
                """));

        public Task<HttpResponseMessage> GetAsync(string token, Guid member, string what) =>
            App.GetAsync($"{HouseholdKit.Route}/members/{member}/{what}", token);

        public async Task<JsonElement> OkAsync(GuestSession head, GuestSession member, string what)
        {
            using var response = await GetAsync(head.Login.AccessToken, member.UserId, what);
            response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync(Ct));
            return await IdentityApp.JsonAsync(response);
        }

        public Task<JsonElement> UsageAsync(GuestSession head, GuestSession member) => OkAsync(head, member, "usage");

        public async Task<IReadOnlyList<JsonElement>> FamiliesAsync(GuestSession member) =>
            [.. (await PeopleKit.JsonAsync(App, PeopleKit.MyUsage, member.Login)).GetProperty("families").EnumerateArray()];

        public async Task<IReadOnlyList<JsonElement>> LinesAsync(GuestSession head, GuestSession member) =>
            [.. (await OkAsync(head, member, "activity")).GetProperty("items").EnumerateArray()];

        public ValueTask DisposeAsync() => App.DisposeAsync();
    }

    private async Task<Scene> StartAsync(IReadOnlyDictionary<string, string?>? settings = null) =>
        new(await PeopleKit.StartAsync(postgres, settings));

    private static JsonElement Module(JsonElement usage, string module) =>
        usage.GetProperty("modules").EnumerateArray().Single(m => m.GetProperty("module").GetString() == module);

    private static int Minutes(JsonElement usage, string module, string what = "minutesLast30Days") =>
        Module(usage, module).GetProperty(what).GetInt32();

    private static IEnumerable<string?> Devices(JsonElement usage) =>
        usage.GetProperty("devices").EnumerateArray().Select(d => d.GetProperty("name").GetString());

    [Fact]
    public async Task TheHead_SeesTheUseOfTheirThings_AndNothingOfTheOnesOfTheMember()
    {
        await using var scene = await StartAsync();
        var (ana, bia) = (await scene.PersonAsync("Ana"), await scene.PersonAsync("Bia"));
        var (tv, pc) = (await scene.TvAsync(ana, "Sala"), await scene.PcAsync(ana, "PC da casa"));
        var (own, ownPc) = (await scene.TvAsync(bia, "Sala"), await scene.PcAsync(bia, "PC da Bia"));
        await scene.FamilyAsync(ana, bia);
        var now = scene.Now;
        await scene.UseTvAsync(bia, tv, now.AddHours(-3), 16);
        await scene.UseTvAsync(bia, tv, now.AddDays(-10), 6);
        await scene.UsePcAsync(bia, pc, now.AddHours(-2), now.AddHours(-2).AddMinutes(25));

        // The ones of the member, one of them with the name of the one of the head, and used later.
        await scene.UseTvAsync(bia, own, now.AddHours(-1), 40);
        await scene.UseTvAsync(bia, own, now.AddDays(-3), 40);
        await scene.UsePcAsync(bia, ownPc, now.AddMinutes(-20), now.AddMinutes(-10));
        await scene.UseTvAsync(ana, tv, now.AddHours(-4), 30);

        var usage = await scene.UsageAsync(ana, bia);

        Minutes(usage, TvPermission, "minutesUsedToday").Should().Be(20);
        Minutes(usage, TvPermission, "minutesLast7Days").Should().Be(20);
        Minutes(usage, TvPermission).Should().Be(30);
        Minutes(usage, PcPermission, "minutesUsedToday").Should().Be(30);
        Module(usage, TvPermission).GetProperty("measured").GetBoolean().Should().BeTrue();
        Module(usage, TvPermission).GetProperty("days").EnumerateArray()
            .Select(d => (d.GetProperty("day").GetString(), d.GetProperty("minutes").GetInt32()))
            .Should().Equal(("2026-12-06", 10), ("2026-12-16", 20));
        Devices(usage).Should().Equal("PC da casa", "Sala");
        usage.GetProperty("lastActivityAt").GetDateTimeOffset().Should().Be(now.AddHours(-2).AddMinutes(25));
        usage.GetProperty("timeZone").GetString().Should().Be("America/Sao_Paulo");
    }

    [Fact]
    public async Task TheAnswer_HasNoFieldOfTheLimitsOfTheAccount()
    {
        await using var scene = await StartAsync();
        var (ana, bia) = (await scene.PersonAsync("Ana"), await scene.PersonAsync("Bia"));
        await scene.FamilyAsync(ana, bia);

        var usage = await scene.UsageAsync(ana, bia);

        usage.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo("timeZone", "lastActivityAt", "modules", "devices");
        Module(usage, TvPermission).EnumerateObject().Select(p => p.Name)
            .Should().BeEquivalentTo("module", "measured", "minutesUsedToday", "minutesLast7Days", "minutesLast30Days", "days");
    }

    [Fact]
    public async Task InTwoFamilies_EachHeadSeesOnlyTheirThings_AndTheMemberSeesTheNumbersOfBoth()
    {
        await using var scene = await StartAsync();
        var (ana, caio, bia) = (await scene.PersonAsync("Ana"), await scene.PersonAsync("Caio"), await scene.PersonAsync("Bia"));
        var (ofAna, ofCaio) = (await scene.TvAsync(ana, "Sala"), await scene.TvAsync(caio, "Quarto"));
        var (first, second) = (await scene.FamilyAsync(ana, bia), await scene.FamilyAsync(caio, bia));
        await scene.UseTvAsync(bia, ofAna, scene.Now.AddHours(-3), 6);
        await scene.UseTvAsync(bia, ofCaio, scene.Now.AddHours(-2), 26);

        var (toAna, toCaio) = (await scene.UsageAsync(ana, bia), await scene.UsageAsync(caio, bia));

        (Minutes(toAna, TvPermission), Minutes(toCaio, TvPermission)).Should().Be((10, 30));
        Devices(toAna).Should().Equal("Sala");
        Devices(toCaio).Should().Equal("Quarto");
        (await scene.LinesAsync(ana, bia)).Should().HaveCount(6);
        (await scene.LinesAsync(caio, bia)).Should().HaveCount(26);

        var families = await scene.FamiliesAsync(bia);
        families.Select(f => (f.GetProperty("id").GetGuid(), f.GetProperty("holderId").GetGuid(), f.GetProperty("holderName").GetString()))
            .Should().BeEquivalentTo([(first, ana.UserId, "Ana"), (second, caio.UserId, "Caio")]);
        families.Should().OnlyContain(f => f.GetProperty("name").GetString() == "Casa");
        families.ToDictionary(f => f.GetProperty("id").GetGuid(), f => f.GetProperty("usage").GetRawText())
            .Should().BeEquivalentTo(new Dictionary<Guid, string> { [first] = toAna.GetRawText(), [second] = toCaio.GetRawText() });
        (await scene.FamiliesAsync(ana)).Should().BeEmpty("the head is not seen by anyone");
    }

    [Fact]
    public async Task UseBeforeJoining_IsLeftOut()
    {
        await using var scene = await StartAsync();
        var (ana, bia) = (await scene.PersonAsync("Ana"), await scene.PersonAsync("Bia"));
        var (tv, pc) = (await scene.TvAsync(ana, "Sala"), await scene.PcAsync(ana, "PC da casa"));
        var joined = scene.Now.AddHours(-2);
        var family = await scene.EmptyFamilyAsync(ana, joined, bia);
        await scene.ShareAsync(family, null, TvPermission, null, Control);
        await scene.ShareAsync(family, null, PcPermission, null, Control);
        await scene.UseTvAsync(bia, tv, joined.AddMinutes(-60), 60);
        await scene.UsePcAsync(bia, pc, joined.AddMinutes(-30), joined.AddMinutes(10));

        var before = await scene.UsageAsync(ana, bia);
        Minutes(before, TvPermission).Should().Be(0);
        Minutes(before, PcPermission).Should().Be(15, "of a use that was going on, only what came after");
        (await scene.LinesAsync(ana, bia)).Should().BeEmpty();

        await scene.UseTvAsync(bia, tv, joined, 1);
        Minutes(await scene.UsageAsync(ana, bia), TvPermission).Should().Be(5);
        (await scene.LinesAsync(ana, bia)).Should().ContainSingle();
    }

    [Fact]
    public async Task APausedMember_GoesOnBeingSeen()
    {
        await using var scene = await StartAsync();
        var (ana, bia) = (await scene.PersonAsync("Ana"), await scene.PersonAsync("Bia"));
        var tv = await scene.TvAsync(ana, "Sala");
        var family = await scene.FamilyAsync(ana, bia);
        await scene.UseTvAsync(bia, tv, scene.Now.AddHours(-3), 6);
        await scene.ChangeAsync(family, bia, m => m.Pause(scene.Now));

        Minutes(await scene.UsageAsync(ana, bia), TvPermission).Should().Be(10);
        (await scene.LinesAsync(ana, bia)).Should().HaveCount(6);
        (await scene.FamiliesAsync(bia)).Should().ContainSingle("the member knows while the head sees");
    }

    [Fact]
    public async Task WhoIsNotTheHead_GetsTheAnswerOfAnUnknownMember()
    {
        await using var scene = await StartAsync();
        var owner = await scene.App.LoginAsync();
        var (ana, bia) = (await scene.PersonAsync("Ana"), await scene.PersonAsync("Bia"));
        var caio = await PeopleKit.ManagerAsync(scene.App, owner, "Caio");
        var davi = await scene.PersonAsync("Davi");
        var family = await scene.FamilyAsync(ana, bia, davi);

        async Task ShouldBeUnknownAsync(string token, Guid member, string why)
        {
            foreach (var what in new[] { "usage", "activity" })
            {
                using var unknown = await scene.GetAsync(ana.Login.AccessToken, Guid.NewGuid(), what);
                using var answer = await scene.GetAsync(token, member, what);
                unknown.StatusCode.Should().Be(HttpStatusCode.NotFound);
                answer.StatusCode.Should().Be(HttpStatusCode.NotFound, $"{why}: {what}");
                answer.Content.Headers.ContentType.Should().Be(unknown.Content.Headers.ContentType);
                (await TvRouteOwnership.BodyAsync(answer)).Should().Be(await TvRouteOwnership.BodyAsync(unknown), $"{why}: {what}");
            }
        }

        await ShouldBeUnknownAsync(davi.Login.AccessToken, bia.UserId, "another member");
        await ShouldBeUnknownAsync(bia.Login.AccessToken, bia.UserId, "the member");
        await ShouldBeUnknownAsync(caio.Login.AccessToken, bia.UserId, "a people manager without the family");
        await ShouldBeUnknownAsync(owner.AccessToken, bia.UserId, "the owner of the installation");
        await ShouldBeUnknownAsync(ana.Login.AccessToken, ana.UserId, "the head about themselves");
        await ShouldBeUnknownAsync(ana.Login.AccessToken, caio.UserId, "somebody who never was in it");

        await scene.UsageAsync(ana, davi);
        await scene.ChangeAsync(family, davi, m => m.Remove(scene.Now));
        await ShouldBeUnknownAsync(ana.Login.AccessToken, davi.UserId, "a former member");

        await scene.ChangeAsync(family, bia, m => m.Set(HouseholdKinds.Guest, "hours:1", scene.Now.AddSeconds(1)));
        await scene.UsageAsync(ana, bia);
        await scene.ChangeAsync(family, bia, m => m.Set(HouseholdKinds.Guest, "hours:1", scene.Now));
        await ShouldBeUnknownAsync(ana.Login.AccessToken, bia.UserId, "a guest whose access ended");
        (await scene.FamiliesAsync(bia)).Should().BeEmpty();

        await scene.ChangeAsync(family, bia, m => m.Set(HouseholdKinds.Family, null, null));
        await scene.UsageAsync(ana, bia);
        await using (var db = scene.App.Db())
        {
            await db.Households.Where(h => h.Id == family).ExecuteUpdateAsync(s => s.SetProperty(h => h.DeletedAt, scene.Now), Ct);
        }

        await ShouldBeUnknownAsync(ana.Login.AccessToken, bia.UserId, "a deleted family");
        (await scene.FamiliesAsync(bia)).Should().BeEmpty();
    }

    [Theory]
    [InlineData("usage")]
    [InlineData("activity")]
    public async Task AnAnonymousCall_GetsUnauthorized(string what)
    {
        await using var scene = await StartAsync();

        using var response = await scene.App.GetAsync($"{HouseholdKit.Route}/members/{Guid.NewGuid()}/{what}");

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task OnlyWhatIsSharedWithTheMember_IsSeen()
    {
        await using var scene = await StartAsync();
        var (ana, bia) = (await scene.PersonAsync("Ana"), await scene.PersonAsync("Bia"));
        var (shared, kept) = (await scene.TvAsync(ana, "Sala"), await scene.TvAsync(ana, "Quarto"));
        var pc = await scene.PcAsync(ana, "PC da casa");
        var family = await scene.EmptyFamilyAsync(ana, scene.Now.AddDays(-20), bia);
        await scene.ShareAsync(family, null, TvPermission, shared, Control);
        await scene.ShareAsync(family, null, PcPermission, null, Control);

        // The row of the person takes the PCs away from them alone.
        await scene.ShareAsync(family, bia, PcPermission, null);
        await scene.UseTvAsync(bia, shared, scene.Now.AddHours(-3), 6);
        await scene.UseTvAsync(bia, kept, scene.Now.AddHours(-2), 6);
        await scene.UsePcAsync(bia, pc, scene.Now.AddHours(-1), scene.Now.AddMinutes(-50));
        await AuditKit.AddAsync(scene.App.Database, Scene.PcLine(bia, pc, scene.Now.AddHours(-1)));

        var usage = await scene.UsageAsync(ana, bia);
        (Minutes(usage, TvPermission), Minutes(usage, PcPermission)).Should().Be((10, 0));
        Devices(usage).Should().Equal("Sala");
        (await scene.LinesAsync(ana, bia)).Should().HaveCount(6);

        await using (var db = scene.App.Db())
        {
            await db.HouseholdShares.Where(s => s.HouseholdId == family).ExecuteDeleteAsync(Ct);
        }

        var nothing = await scene.UsageAsync(ana, bia);
        Minutes(nothing, TvPermission).Should().Be(0);
        nothing.GetProperty("lastActivityAt").ValueKind.Should().Be(JsonValueKind.Null);
        Devices(nothing).Should().BeEmpty();
        (await scene.LinesAsync(ana, bia)).Should().BeEmpty();
    }

    [Fact]
    public async Task WhatThePcDidAndIsNotWrittenYet_IsSeenOnlyForThePcOfTheHead()
    {
        await using var scene = await StartAsync();
        var (ana, bia) = (await scene.PersonAsync("Ana"), await scene.PersonAsync("Bia"));
        var (pc, own) = (await scene.PcAsync(ana, "PC da casa"), await scene.PcAsync(bia, "PC da Bia"));
        await scene.FamilyAsync(ana, bia);
        var ledger = scene.App.Services.GetRequiredService<PcUsageLedger>();
        ledger.Command(bia.UserId, own);
        ledger.Channel(new PcUse(Guid.CreateVersion7(), bia.UserId, pc, scene.Now.AddMinutes(-30), scene.Now.AddMinutes(-20), 600, true));

        var usage = await scene.UsageAsync(ana, bia);

        Minutes(usage, PcPermission).Should().Be(15);
        Devices(usage).Should().Equal("PC da casa");
    }

    [Fact]
    public async Task TheActivity_ComesInFullPages_WithNoHoleWhereTheOtherThingsAre()
    {
        await using var scene = await StartAsync();
        var (ana, bia) = (await scene.PersonAsync("Ana"), await scene.PersonAsync("Bia"));
        var (tv, own) = (await scene.TvAsync(ana, "Sala"), await scene.TvAsync(bia, "Sala"));
        var (pc, ownPc) = (await scene.PcAsync(ana, "PC da casa"), await scene.PcAsync(bia, "PC da Bia"));
        await scene.FamilyAsync(ana, bia);
        var start = scene.Now.AddDays(-2);
        var lines = Enumerable.Range(0, 30).Select(i => Scene.Line(bia, tv, start.AddHours(i))).ToList();
        var ofPc = Enumerable.Range(0, 25).Select(i => Scene.PcLine(bia, pc, start.AddHours(i))).ToList();
        await AuditKit.AddAsync(scene.App.Database, [.. lines, .. Enumerable.Range(0, 300).Select(i => Scene.Line(bia, own, start.AddMinutes(i * 7)))]);
        await AuditKit.AddAsync(scene.App.Database, [.. ofPc, .. Enumerable.Range(0, 300).Select(i => Scene.PcLine(bia, ownPc, start.AddMinutes(i * 7)))]);

        var seen = new List<Guid>();
        var sizes = new List<int>();
        string? cursor = null;
        do
        {
            var page = await scene.OkAsync(ana, bia, $"activity?limit=10{(cursor is null ? "" : $"&cursor={cursor}")}");
            var items = page.GetProperty("items").EnumerateArray().ToList();
            sizes.Add(items.Count);
            seen.AddRange(items.Select(i => i.GetProperty("id").GetGuid()));
            cursor = page.GetProperty("nextCursor").GetString();
        }
        while (cursor is not null && sizes.Count < 20);

        sizes.Should().Equal(10, 10, 10, 10, 10, 5);
        seen.Should().OnlyHaveUniqueItems().And.BeEquivalentTo(lines.Select(l => l.Id).Concat(ofPc.Select(l => l.Id)));
        (await scene.LinesAsync(ana, bia)).Should().HaveCount(50, "the size of a page that does not say one");
        (await scene.OkAsync(ana, bia, "activity?limit=200")).GetProperty("items").GetArrayLength().Should().Be(55);
        foreach (var query in new[] { "limit=0", "limit=201", "cursor=x", $"cursor={new UniOver.SharedKernel.Audit.AuditCursor(start, "identity", Guid.NewGuid()).Encode()}" })
        {
            using var refused = await scene.GetAsync(ana.Login.AccessToken, bia.UserId, $"activity?{query}");
            refused.StatusCode.Should().Be(HttpStatusCode.BadRequest, query);
        }
    }

    [Fact]
    public async Task TheActivity_IsOnlyWhatTheMemberDid_WithoutAddressBrowserOrTheAccount()
    {
        await using var scene = await StartAsync();
        var (ana, bia) = (await scene.PersonAsync("Ana"), await scene.PersonAsync("Bia"));
        var (tv, pc) = (await scene.TvAsync(ana, "Sala"), await scene.PcAsync(ana, "PC da casa"));
        await scene.FamilyAsync(ana, bia);
        var at = scene.Now.AddHours(-1);
        var gone = Guid.NewGuid();
        var (key, locked) = (Scene.Line(bia, tv, at), Scene.PcLine(bia, pc, at.AddMinutes(1)));
        await AuditKit.AddAsync(
            scene.App.Database,
            key,
            Scene.Line(ana, tv, at, TvCommandNames.MemberAdd, $"user={bia.UserId} source=direct"),
            Scene.Line(ana, tv, at),
            Scene.Line(bia, Guid.Empty, at),
            Scene.Line(bia, gone, at),

            // It counts every line of the account, so it would tell that there is use somewhere else.
            Scene.Line(bia, tv, at, TvCommandNames.AuditLimit, "limit=5000"));
        await AuditKit.AddAsync(
            scene.App.Database,
            locked, Scene.PcLine(ana, pc, at, PairingEvents.PcMemberChanged, bia.UserId), Scene.PcLine(bia, null, at));
        await AuditKit.AddAsync(
            scene.App.Database,
            TvRemovalAuditEntry.Create(gone, bia.UserId, "agent", "android", new ClientInfo(Address, Browser), at),
            TvRemovalAuditEntry.Create(tv, bia.UserId, "agent", "android", new ClientInfo(Address, Browser), at));

        var page = await scene.OkAsync(ana, bia, "activity");

        page.GetProperty("items").EnumerateArray().Select(i => i.GetProperty("id").GetGuid()).Should().Equal(locked.Id, key.Id);
        page.GetProperty("items").EnumerateArray().Should().OnlyContain(i =>
            i.GetProperty("ip").ValueKind == JsonValueKind.Null && i.GetProperty("userAgent").ValueKind == JsonValueKind.Null
            && i.GetProperty("actor").GetProperty("id").GetGuid() == bia.UserId);
        page.GetRawText().Should().NotContain(Address).And.NotContain(Browser).And.NotContain(bia.Email);
        page.GetProperty("nextCursor").ValueKind.Should().Be(JsonValueKind.Null);
    }

    /// <summary>What was shared with the id of a record that was joined gives the TV that stayed, and what was done on both is of it.</summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task AJoinedRecord_IsTheSameTv(bool sharedByTheOldId)
    {
        await using var scene = await StartAsync();
        var (ana, bia) = (await scene.PersonAsync("Ana"), await scene.PersonAsync("Bia"));
        var (from, into) = (await scene.TvAsync(ana, "TV do celular"), await scene.TvAsync(ana, "Sala"));
        await using (var db = TvApp.CreateContext(scene.App.Database.OwnerConnection))
        {
            db.TvJoins.Add(TvJoin.Create(from, into, "TV do celular", scene.Now.AddDays(-1)));
            await db.SaveChangesAsync(Ct);
        }

        var family = await scene.EmptyFamilyAsync(ana, scene.Now.AddDays(-20), bia);
        await scene.ShareAsync(family, null, TvPermission, sharedByTheOldId ? from : into, Control);
        await scene.UseTvAsync(bia, from, scene.Now.AddDays(-2), 6);
        await scene.UseTvAsync(bia, into, scene.Now.AddHours(-2), 6);

        var usage = await scene.UsageAsync(ana, bia);

        Minutes(usage, TvPermission).Should().Be(20);
        Devices(usage).Should().Equal("Sala");
        (await scene.LinesAsync(ana, bia)).Should().HaveCount(12);
    }

    [Fact]
    public async Task ADirectChannel_KeepsItsTime_WhenTheNextOneIsOfATvOutOfTheList()
    {
        await using var scene = await StartAsync();
        var (ana, bia) = (await scene.PersonAsync("Ana"), await scene.PersonAsync("Bia"));
        var (tv, own) = (await scene.TvAsync(ana, "Sala"), await scene.TvAsync(bia, "Sala"));
        var start = scene.Now.AddHours(-1);
        var closed = start.AddMinutes(9).AddSeconds(2);
        await AuditKit.AddAsync(
            scene.App.Database,
            Scene.Line(bia, tv, start, detail: "via=direct opened"),
            Scene.Line(bia, own, start.AddMinutes(9), detail: "via=direct opened"),
            Scene.Line(bia, tv, closed, detail: "via=direct count=30 reason=replaced"),
            Scene.Line(bia, own, start.AddMinutes(15), detail: "via=direct count=20 reason=idle"));
        await using var scope = scene.App.Services.CreateAsyncScope();
        var source = scope.ServiceProvider.GetServices<IUsageTimeSource>().Single(s => s.ModulePermission == TvPermission);

        (await source.ReadAsync(bia.UserId, start, scene.Now, [tv], Ct)).Should().Equal(
            new UsageStretch(bia.UserId, start, closed, 30, "Sala"));
        (await source.ReadAsync(bia.UserId, start, scene.Now, things: null, Ct)).Should().HaveCount(2);
    }

    [Fact]
    public async Task WithTheSharingOff_NothingIsSeen()
    {
        await using var scene = await StartAsync(new Dictionary<string, string?> { ["Modules:Identity:Households:Shares"] = "false" });
        var (ana, bia) = (await scene.PersonAsync("Ana"), await scene.PersonAsync("Bia"));
        var tv = await scene.TvAsync(ana, "Sala");
        await scene.FamilyAsync(ana, bia);
        await scene.UseTvAsync(bia, tv, scene.Now.AddHours(-3), 6);

        var usage = await scene.UsageAsync(ana, bia);
        Minutes(usage, TvPermission).Should().Be(0);
        usage.GetProperty("timeZone").ValueKind.Should().Be(JsonValueKind.Null);
        (await scene.FamiliesAsync(bia)).Single().GetProperty("usage").GetProperty("timeZone").ValueKind.Should().Be(JsonValueKind.Null);
        (await scene.LinesAsync(ana, bia)).Should().BeEmpty();
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task WithNoSharedDevice_TheZoneOfTheMemberIsLeftOut(bool sharesEverything)
    {
        await using var scene = await StartAsync();
        var (ana, bia) = (await scene.PersonAsync("Ana"), await scene.PersonAsync("Bia"));

        // Either everything is shared by a head who has no device, or a head with a TV shares nothing.
        if (sharesEverything)
        {
            await scene.FamilyAsync(ana, bia);
        }
        else
        {
            await scene.TvAsync(ana, "Sala");
            await scene.EmptyFamilyAsync(ana, scene.Now.AddDays(-20), bia);
        }

        var usage = await scene.UsageAsync(ana, bia);

        usage.GetProperty("timeZone").ValueKind.Should().Be(JsonValueKind.Null);
        (await scene.FamiliesAsync(bia)).Single().GetProperty("usage").GetProperty("timeZone").ValueKind.Should().Be(JsonValueKind.Null);
    }
}
