using System.Collections.Concurrent;
using System.Data.Common;
using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;
using UniOver.Modules.Tv;
using UniOver.Modules.Tv.Contracts;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Features.PowerSchedule;
using UniOver.Modules.Tv.Features.Selection;
using UniOver.Modules.Tv.Features.Tvs;
using ClientInfo = UniOver.Modules.Tv.Domain.ClientInfo;
using Schedule = UniOver.Modules.Tv.Domain.PowerSchedule;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// The TVs of an account given to its family and guests (ADR 0058): who receives them, what they may do with each one and the instant it
/// ends. The administrator is the holder unless a test says otherwise, and the clock only moves when the test moves it.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TvFamilyTests(PostgresFixture postgres)
{
    private const string TvUrl = "/api/v1/tv";
    private const string FamilyUrl = "/api/v1/identity/household";
    private const string HolderName = "Ana Teste";

    private static readonly string[] Nothing = [];
    private static readonly string[] VolumeUp = ["volume_up"];
    private static readonly string[] Everything = [ShareScopes.Control, ShareScopes.Power, ShareScopes.Launch];
    private static readonly TimeSpan OneSecond = TimeSpan.FromSeconds(1);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>The whole text of what is asked to the database of the Identity.</summary>
    private sealed class IdentityQueries : DbCommandInterceptor
    {
        public ConcurrentQueue<string> Seen { get; } = [];

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            Seen.Enqueue(command.CommandText);
            return ValueTask.FromResult(result);
        }
    }

    /// <summary>The administrator, their family and the TV of the house, which is the default one.</summary>
    private sealed class House(TvApp app, CommandCounter counter, IdentityQueries queries, Guid holderId, Guid tvId) : IAsyncDisposable
    {
        private readonly Dictionary<Guid, Guid> _families = [];
        private int _ip = 60;

        public TvApp App { get; } = app;

        public CommandCounter Counter { get; } = counter;

        public ConcurrentQueue<string> Queries => queries.Seen;

        public Guid HolderId { get; } = holderId;

        public Guid TvId { get; } = tvId;

        public Task<GuestSession> PersonAsync(params string[] permissions) => App.NewGuestAsync("Bia", permissions, _ip++);

        /// <summary>An account whose permissions were all taken away: what it has comes from the family.</summary>
        public async Task<GuestSession> NewcomerAsync()
        {
            var person = await PersonAsync(AccessPermissions.TrainingModule);
            await App.ExecuteSqlAsync($"DELETE FROM identity.user_grants WHERE user_id = '{person.UserId}'");
            Forget(person.UserId);
            return person;
        }

        public void Forget(Guid userId) => App.Services.GetRequiredService<AccessGrantsService>().Invalidate(userId);

        public async Task<Guid> FamilyOfAsync(Guid holder)
        {
            if (!_families.TryGetValue(holder, out var id))
            {
                var now = App.Time.GetUtcNow();
                var family = Household.Create("Casa", holder, now);
                await using var db = App.Identity();
                db.Households.Add(family);
                db.HouseholdMembers.Add(HouseholdMember.Create(family.Id, holder, invitedBy: null, now));
                await db.SaveChangesAsync(Ct);
                _families[holder] = id = family.Id;
            }

            return id;
        }

        /// <summary>Puts the person in the family with these scopes of one TV or, without <paramref name="tvId"/>, of all of them.</summary>
        public async Task GiveAsync(
            GuestSession person, string[] scopes, Guid? tvId = null, DateTimeOffset? until = null, Guid? holder = null)
        {
            var from = holder ?? HolderId;
            var family = await FamilyOfAsync(from);
            var now = App.Time.GetUtcNow();
            await using var db = App.Identity();
            if (!await db.HouseholdMembers.AnyAsync(m => m.HouseholdId == family && m.UserId == person.UserId, Ct))
            {
                var member = HouseholdMember.Create(family, person.UserId, from, now);
                member.Set(HouseholdKinds.Guest, "day", until);
                db.HouseholdMembers.Add(member);
            }

            db.HouseholdShares.Add(HouseholdShare.Create(family, person.UserId, AccessPermissions.TvModule, tvId, scopes, from, now));
            await db.SaveChangesAsync(Ct);
            Forget(person.UserId);
        }

        /// <summary>One more TV, on a PC paired by the administrator.</summary>
        public async Task<(Guid Id, string Slug)> AnotherTvAsync(string name = "PC do Quarto")
        {
            var pc = await App.PairAsync(name, keepTv: true);
            await using var db = App.Db();
            return (await db.Tvs.Where(t => t.AgentSlug == pc.Slug).Select(t => t.Id).SingleAsync(Ct), pc.Slug);
        }

        public Task MoveToAsync(string slug, Guid owner) =>
            App.ExecuteSqlAsync($"UPDATE devices.agents SET paired_by = '{owner}' WHERE slug = '{slug}'");

        public Task AddMemberAsync(Guid tv, Guid userId) =>
            App.ExecuteSqlAsync($"INSERT INTO tv.tv_members (tv_id, user_id, added_at) VALUES ('{tv}', '{userId}', now())");

        public async Task<IReadOnlyList<JsonElement>> ListAsync(GuestSession? person)
        {
            using var response = await App.GetAsync(TvUrl + "/tvs", person?.Login.AccessToken ?? "");
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            return [.. (await TvApp.JsonAsync(response)).GetProperty("items").EnumerateArray()];
        }

        public async Task<IReadOnlyList<Guid>> IdsAsync(GuestSession? person) =>
            [.. (await ListAsync(person)).Select(t => t.GetProperty("id").GetGuid())];

        public async Task<int> StatusAsync(HttpMethod method, string path, GuestSession? person, object? body = null)
        {
            using var response = await App.SendAsync(method, path, body, person?.Login.AccessToken ?? "");
            return (int)response.StatusCode;
        }

        /// <summary>503 = allowed: the command got to the PC, which is off in these tests.</summary>
        public Task<int> KeyAsync(GuestSession person, Guid tv) =>
            StatusAsync(HttpMethod.Post, $"{TvUrl}/keys?tvId={tv}", person, new { key = "HOME" });

        public Task<int> PowerOffAsync(GuestSession person, Guid tv) =>
            StatusAsync(HttpMethod.Post, $"{TvUrl}/power/off?tvId={tv}", person);

        public Task<int> ScheduleAsync(GuestSession person, Guid tv, DateTimeOffset due) =>
            StatusAsync(HttpMethod.Put, $"{TvUrl}/power/schedule?tvId={tv}", person, new { dueAtUtc = due, timeZone = "America/Sao_Paulo" });

        public async Task<TvDirectTarget?> DirectAsync(GuestSession person, Guid tv)
        {
            await using var scope = App.Services.CreateAsyncScope();
            return await scope.ServiceProvider.GetRequiredService<ITvDirectChannels>().ResolveAsync(person.UserId, tv, Ct);
        }

        /// <summary>The same rule as the list, for a clock that went past the session of the person.</summary>
        public async Task<IEnumerable<Guid>> IdsOfAsync(GuestSession person)
        {
            await using var scope = App.Services.CreateAsyncScope();
            return (await scope.ServiceProvider.GetRequiredService<TvSelectionService>().ListVisibleAsync(person.UserId, Ct)).Select(t => t.Id);
        }

        public async Task<int> DispatchAsync()
        {
            await using var scope = App.Services.CreateAsyncScope();
            return await scope.ServiceProvider.GetRequiredService<ScheduledPowerOffDispatcher>().RunOnceAsync(Ct);
        }

        public ValueTask DisposeAsync() => App.DisposeAsync();
    }

    /// <param name="family">The option of the TVs.</param>
    /// <param name="pcs">The one of the PCs: off, what is asked to the family is asked by the TVs alone.</param>
    private async Task<House> StartAsync(bool family = true, bool pcs = true)
    {
        var (counter, queries) = (new CommandCounter(), new IdentityQueries());
        var app = await TvApp.StartAsync(postgres, new TvAppOptions
        {
            ManualPowerOff = true,
            ConfigureServices = services =>
            {
                counter.Watch(services);
                services.ConfigureDbContext<IdentityDbContext>(builder => builder.AddInterceptors(queries));
            },
            Settings = new Dictionary<string, string?>
            {
                ["Modules:Tv:Family"] = family.ToString(),
                ["Modules:Devices:Family"] = pcs.ToString(),
                // The tables of these three are not in this database.
                ["Modules:Shopping:Family"] = "false",
                ["Modules:Climate:Enabled"] = "false",
                ["Modules:Vacuum:Family"] = "false",
            },
        });
        // A PC that is off is waited for only while it may be coming back.
        app.PassReconnectGrace();
        await using var identity = app.Identity();
        var holder = await identity.Users.SingleAsync(u => u.Email == app.OwnerEmail, Ct);
        await app.ExecuteSqlAsync($"UPDATE identity.users SET display_name = '{HolderName}' WHERE id = '{holder.Id}'");
        await using var db = app.Db();
        return new House(app, counter, queries, holder.Id, await db.Tvs.Where(t => t.IsDefault).Select(t => t.Id).SingleAsync(Ct));
    }

    private static string? Text(JsonElement tv, string name) => tv.GetProperty(name).GetString();

    [Fact]
    public async Task AllTheTvs_IncludeOneConnectedLater_WithNoAction()
    {
        await using var house = await StartAsync();
        var bia = await house.NewcomerAsync();
        await house.GiveAsync(bia, Everything);
        (await house.IdsAsync(bia)).Should().Equal(house.TvId);

        var later = await house.AnotherTvAsync();

        (await house.IdsAsync(bia)).Should().BeEquivalentTo([house.TvId, later.Id]);
        (await house.KeyAsync(bia, later.Id)).Should().Be(503);
    }

    [Fact]
    public async Task TheHolder_IsOfferedTheirOwnTvs_AndNeverTheReceivedOnes()
    {
        await using var house = await StartAsync();
        var carla = await house.PersonAsync(AccessPermissions.TvModule, AccessPermissions.TvControl);
        var ofCarla = await house.AnotherTvAsync();
        await house.MoveToAsync(ofCarla.Slug, carla.UserId);
        await house.GiveAsync(carla, Everything);

        async Task<IEnumerable<Guid>> OfferedAsync(GuestSession? who)
        {
            using var response = await house.App.GetAsync(FamilyUrl + "/things", who?.Login.AccessToken ?? "");
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            return (await TvApp.JsonAsync(response)).EnumerateArray()
                .Where(m => Text(m, "module") == AccessPermissions.TvModule)
                .SelectMany(m => m.GetProperty("things").EnumerateArray()).Select(t => t.GetProperty("id").GetGuid()).ToList();
        }

        (await OfferedAsync(null)).Should().Equal(house.TvId);
        (await OfferedAsync(carla)).Should().Equal(ofCarla.Id);
        (await house.IdsAsync(carla)).Should().BeEquivalentTo([house.TvId, ofCarla.Id]);
    }

    [Fact]
    public async Task TheList_SaysWhoSharesAndUntilWhen_AndNothingElseOfTheHolder()
    {
        await using var house = await StartAsync();
        var bia = await house.NewcomerAsync();
        var until = house.App.Time.GetUtcNow().AddHours(3);
        await house.GiveAsync(bia, Everything, until: until);

        using var response = await house.App.GetAsync(TvUrl + "/tvs", bia.Login.AccessToken);
        var raw = await response.Content.ReadAsStringAsync(Ct);
        var tv = JsonDocument.Parse(raw).RootElement.GetProperty("items")[0];

        tv.GetProperty("until").GetDateTimeOffset().Should().Be(until);
        Text(tv, "sharedBy").Should().Be(HolderName);
        tv.GetProperty("isOwner").GetBoolean().Should().BeFalse();
        Text(tv, "agentSlug").Should().BeNull();
        raw.Should().NotContain("@").And.NotContain(TvApp.AgentSlug).And.NotContain(house.HolderId.ToString());
        (await house.ListAsync(null)).Should().OnlyContain(t => Text(t, "sharedBy") == null && t.GetProperty("until").ValueKind == JsonValueKind.Null);
    }

    [Fact]
    public async Task OneTv_GivesOnlyThatOne_AndAnyOtherIsLikeOneThatDoesNotExist()
    {
        await using var house = await StartAsync();
        var bia = await house.NewcomerAsync();
        var other = await house.AnotherTvAsync();
        await house.GiveAsync(bia, Everything, tvId: other.Id);

        (await house.IdsAsync(bia)).Should().Equal(other.Id);
        (await house.KeyAsync(bia, other.Id)).Should().Be(503);
        (await house.KeyAsync(bia, house.TvId)).Should().Be(404);
        (await house.KeyAsync(bia, Guid.NewGuid())).Should().Be(404);
        (await house.DirectAsync(bia, house.TvId)).Should().BeNull();
    }

    [Fact]
    public async Task AGuestOfTheTvOfAPhone_KeepsItWithTheSameScopesAndEnd_AndTheHolderCanStillTakeItBack()
    {
        await using var house = await StartAsync();
        var (guest, other) = (await house.NewcomerAsync(), await house.NewcomerAsync());
        using var registered = await house.App.PostAsync(
            TvUrl + "/tvs?followsJoined=true", new { name = "Sala do Celular", family = "android", deviceHash = new string('a', 64) });
        var fromPhone = (await TvApp.JsonAsync(registered)).GetProperty("id").GetGuid();
        var another = await house.AnotherTvAsync();
        var until = house.App.Time.GetUtcNow().AddHours(3);
        await house.GiveAsync(guest, [ShareScopes.Control], tvId: fromPhone, until: until);
        await house.GiveAsync(other, Everything, tvId: another.Id);

        await using (var scope = house.App.Services.CreateAsyncScope())
        {
            var (_, error) = await scope.ServiceProvider.GetRequiredService<TvsWithoutPcHandler>().MergeAsync(
                fromPhone, house.TvId, new TvCommandOrigin(house.HolderId, new ClientInfo(null, null)), Ct);
            error.Should().BeNull();
        }

        var tv = (await house.ListAsync(guest)).Should().ContainSingle().Subject;
        tv.GetProperty("id").GetGuid().Should().Be(house.TvId);
        tv.GetProperty("until").GetDateTimeOffset().Should().Be(until);
        (await house.KeyAsync(guest, house.TvId)).Should().Be(503);
        (await house.PowerOffAsync(guest, house.TvId)).Should().Be(403, "the scope was not given");
        (await house.IdsAsync(other)).Should().Equal(another.Id);

        // The share is stored with the old id: the holder still sees it by the name it had, and can save or remove it.
        using var things = await house.App.GetAsync(FamilyUrl + "/things");
        (await TvApp.JsonAsync(things)).EnumerateArray().Single(m => Text(m, "module") == AccessPermissions.TvModule)
            .GetProperty("things").EnumerateArray().Select(t => (t.GetProperty("id").GetGuid(), Text(t, "name")))
            .Should().ContainSingle(t => t.Item1 == fromPhone).Which.Item2.Should().Be("Sala do Celular");
        house.App.Time.Advance(TimeSpan.FromHours(3));
        (await house.IdsOfAsync(guest)).Should().BeEmpty();
    }

    [Fact]
    public async Task TheTvOfOneHolder_IsNotReachedByTheShareOfAnother()
    {
        await using var house = await StartAsync();
        var (bia, carla) = (await house.NewcomerAsync(), await house.PersonAsync(AccessPermissions.TvModule, AccessPermissions.TvControl));
        var ofCarla = await house.AnotherTvAsync();
        await house.MoveToAsync(ofCarla.Slug, carla.UserId);
        // Each share names the TV of the other holder: none of them gives anything.
        await house.GiveAsync(bia, Everything, tvId: ofCarla.Id);
        await house.GiveAsync(bia, [ShareScopes.Control], tvId: house.TvId, holder: carla.UserId);

        (await house.IdsAsync(bia)).Should().BeEmpty();
        (await house.KeyAsync(bia, house.TvId)).Should().Be(404);
        (await house.KeyAsync(bia, ofCarla.Id)).Should().Be(404);
    }

    [Fact]
    public async Task ATvThatChangedOwner_IsNoLongerReceived()
    {
        await using var house = await StartAsync();
        var (bia, carla) = (await house.NewcomerAsync(), await house.PersonAsync(AccessPermissions.TvModule));
        var moved = await house.AnotherTvAsync();
        await house.GiveAsync(bia, Everything);
        (await house.KeyAsync(bia, moved.Id)).Should().Be(503);

        await house.MoveToAsync(moved.Slug, carla.UserId);

        (await house.IdsAsync(bia)).Should().Equal(house.TvId);
        (await house.KeyAsync(bia, moved.Id)).Should().Be(404);
    }

    [Fact]
    public async Task TheEnd_IsExact_AlsoWithTheAnswerInMemory()
    {
        await using var house = await StartAsync();
        // Bia has a TV of the old way too, so the module stays open; Caio has nothing else.
        var (bia, caio) = (await house.PersonAsync(AccessPermissions.TvModule, AccessPermissions.TvControl), await house.NewcomerAsync());
        var old = await house.AnotherTvAsync();
        await house.AddMemberAsync(old.Id, bia.UserId);
        var until = house.App.Time.GetUtcNow().AddSeconds(20);
        await house.GiveAsync(bia, Everything, tvId: house.TvId, until: until);
        await house.GiveAsync(caio, Everything, until: until);
        (await house.KeyAsync(bia, house.TvId)).Should().Be(503);

        house.App.Time.Advance(until - OneSecond - house.App.Time.GetUtcNow());
        (await house.KeyAsync(bia, house.TvId)).Should().Be(503);
        (await house.KeyAsync(caio, house.TvId)).Should().Be(503);
        (await house.IdsAsync(bia)).Should().BeEquivalentTo([house.TvId, old.Id]);

        house.App.Time.Advance(OneSecond);
        (await house.KeyAsync(bia, house.TvId)).Should().Be(404);
        (await house.IdsAsync(bia)).Should().Equal(old.Id);
        (await house.KeyAsync(bia, old.Id)).Should().Be(503);
        (await house.KeyAsync(caio, house.TvId)).Should().Be(403, "no TV is left to this account");
    }

    [Fact]
    public async Task TheDirectChannel_IsNotOfferedWhenItCouldOutliveTheAccess()
    {
        await using var house = await StartAsync();
        var bia = await house.NewcomerAsync();
        var until = house.App.Time.GetUtcNow().AddMinutes(17);
        await house.GiveAsync(bia, Everything, until: until);
        (await house.DirectAsync(bia, house.TvId))!.TvId.Should().Be(house.TvId);

        // The longest channel lives 15 minutes and nothing asks again while it is open.
        house.App.Time.Advance(TimeSpan.FromMinutes(2));
        (await house.DirectAsync(bia, house.TvId)).Should().BeNull();
        (await house.KeyAsync(bia, house.TvId)).Should().Be(503, "the cloud carries the commands until the end");

        house.App.Time.Advance(TimeSpan.FromMinutes(15));
        (await house.DirectAsync(bia, house.TvId)).Should().BeNull();
        (await house.IdsOfAsync(bia)).Should().BeEmpty();
    }

    [Fact]
    public async Task TheDirectChannel_NeedsTheControlOfThatTv()
    {
        await using var house = await StartAsync();
        var bia = await house.PersonAsync(AccessPermissions.TvModule);
        var old = await house.AnotherTvAsync();
        await house.AddMemberAsync(old.Id, bia.UserId);
        await house.GiveAsync(bia, [ShareScopes.Control], tvId: house.TvId);

        (await house.DirectAsync(bia, house.TvId))!.TvId.Should().Be(house.TvId);
        (await house.DirectAsync(bia, old.Id)).Should().BeNull();
        (await house.KeyAsync(bia, old.Id)).Should().Be(403);
    }

    [Theory]
    [InlineData("end")]
    [InlineData("pause")]
    [InlineData("leave")]
    public async Task TheStream_EndsWithinOneCheck(string how)
    {
        await using var house = await StartAsync();
        var bia = await house.NewcomerAsync();
        var start = house.App.Time.GetUtcNow();
        await house.GiveAsync(bia, Everything, until: how == "end" ? start.AddSeconds(20) : null);
        using var response = await house.App.OpenEventsAsync(await house.App.StreamTicketAsync(bia.Login.AccessToken));
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        using var reader = new SseReader(await response.Content.ReadAsStreamAsync(Ct));
        (await reader.NextAsync())!.EventType.Should().Be("tv.state");
        (await reader.NextAsync())!.EventType.Should().Be("tv.shortcuts");

        // The check of 15 s finds the access in force, and the stream says it is alive.
        house.App.Time.Advance(TimeSpan.FromSeconds(15));
        (await reader.NextAsync()).Should().NotBeNull();
        await LoseAsync(house, bia, how);
        house.App.Time.Advance(TimeSpan.FromSeconds(15));

        (await reader.NextAsync()).Should().BeNull();
    }

    private static async Task LoseAsync(House house, GuestSession person, string how)
    {
        var family = await house.FamilyOfAsync(house.HolderId);
        if (how == "pause")
        {
            (await house.StatusAsync(HttpMethod.Post, $"{FamilyUrl}/members/{person.UserId}/pause", null)).Should().BeOneOf(200, 204);
        }
        else if (how == "leave")
        {
            (await house.StatusAsync(HttpMethod.Post, $"{FamilyUrl}/{family}/leave", person)).Should().BeOneOf(200, 204);
        }
    }

    [Theory]
    [InlineData("pause")]
    [InlineData("leave")]
    public async Task WhoIsPausedOrLeft_LosesTheTvsAtTheNextCheck(string how)
    {
        await using var house = await StartAsync();
        var bia = await house.NewcomerAsync();
        await house.GiveAsync(bia, Everything);
        (await house.KeyAsync(bia, house.TvId)).Should().Be(503);
        (await house.DirectAsync(bia, house.TvId)).Should().NotBeNull();

        await LoseAsync(house, bia, how);

        (await house.KeyAsync(bia, house.TvId)).Should().Be(403);
        (await house.DirectAsync(bia, house.TvId)).Should().BeNull();
    }

    [Fact]
    public async Task ThePowerOfOneTv_NeverReachesAnother_AlsoInTheSchedule()
    {
        await using var house = await StartAsync();
        var bia = await house.PersonAsync(AccessPermissions.TvModule, AccessPermissions.TvControl);
        var old = await house.AnotherTvAsync();
        await house.AddMemberAsync(old.Id, bia.UserId);
        await house.GiveAsync(bia, [ShareScopes.Power], tvId: house.TvId);
        var due = house.App.Time.GetUtcNow().AddMinutes(5);

        (await house.PowerOffAsync(bia, house.TvId)).Should().Be(503);
        (await house.ScheduleAsync(bia, house.TvId, due)).Should().Be(200);
        (await house.PowerOffAsync(bia, old.Id)).Should().Be(403);
        (await house.ScheduleAsync(bia, old.Id, due)).Should().Be(403);
        (await house.StatusAsync(HttpMethod.Get, $"{TvUrl}/power/schedule?tvId={old.Id}", bia)).Should().Be(403);
        // And the control of the old one does not reach the TV given only to be turned off.
        (await house.KeyAsync(bia, old.Id)).Should().Be(503);
        (await house.KeyAsync(bia, house.TvId)).Should().Be(403);

        // One that is already in the queue is checked by the same rule when its time comes.
        await using (var db = house.App.Db())
        {
            db.PowerSchedules.Add(Schedule.Create(old.Id, old.Slug, bia.UserId, false, due, "UTC", house.App.Time.GetUtcNow()));
            await db.SaveChangesAsync(Ct);
        }

        house.App.Time.Advance(TimeSpan.FromMinutes(5));
        (await house.DispatchAsync()).Should().Be(1);
        (await house.DispatchAsync()).Should().Be(1);
        await using var check = house.App.Db();
        var schedules = await check.PowerSchedules.AsNoTracking().ToDictionaryAsync(s => s.TvId, Ct);
        schedules[old.Id].Reason.Should().Be("permission_removed");
        schedules[house.TvId].Status.Should().Be(Schedule.Pending, "it waits for the PC, which is off");
    }

    [Fact]
    public async Task AScheduledPowerOff_AfterTheEnd_IsCancelled()
    {
        await using var house = await StartAsync();
        var bia = await house.NewcomerAsync();
        var due = house.App.Time.GetUtcNow().AddMinutes(5);
        await house.GiveAsync(bia, Everything, until: due);
        (await house.ScheduleAsync(bia, house.TvId, due)).Should().Be(200);

        house.App.Time.Advance(TimeSpan.FromMinutes(5));
        (await house.DispatchAsync()).Should().Be(1);

        await using var db = house.App.Db();
        (await db.PowerSchedules.AsNoTracking().SingleAsync(Ct)).Reason.Should().Be("permission_removed");
    }

    [Fact]
    public async Task WhoReceives_ChangesNothingOfTheHolder_AndConnectsNothing()
    {
        await using var house = await StartAsync();
        var bia = await house.NewcomerAsync();
        await house.GiveAsync(bia, Everything);
        var tv = $"{TvUrl}/tvs/{house.TvId}";
        var before = await house.App.TvFingerprintAsync();

        foreach (var (method, path, body, expected) in new (HttpMethod, string, object?, int)[]
        {
            // The module received opens the use of the TV, not the routes of who has one.
            (HttpMethod.Patch, tv, new { name = "Outra" }, 403),
            (HttpMethod.Delete, tv, null, 403),
            (HttpMethod.Get, tv + "/members", null, 403),
            (HttpMethod.Post, tv + "/share-links", null, 403),
            (HttpMethod.Post, TvUrl + "/tvs", new { name = "TV", family = "android", deviceHash = new string('a', 64) }, 403),
            (HttpMethod.Get, TvUrl + "/tvs/nearby", null, 403),
            (HttpMethod.Get, TvUrl + "/config/agent", null, 403),
            (HttpMethod.Post, TvUrl + "/share-links/accept", new { token = "x" }, 403),
            (HttpMethod.Post, $"{TvUrl}/pair?tvId={house.TvId}", new { }, 404),
            (HttpMethod.Post, $"{TvUrl}/adb/rebind?tvId={house.TvId}", new { }, 404),
            (HttpMethod.Put, $"{TvUrl}/layout?tvId={house.TvId}", new { buttonSize = "large" }, 404),
            (HttpMethod.Get, $"{TvUrl}/livre?tvId={house.TvId}", null, 404),
            (HttpMethod.Put, $"{TvUrl}/shortcuts/order?tvId={house.TvId}", new { ids = new[] { Guid.NewGuid() } }, 403),
        })
        {
            (await house.StatusAsync(method, path, bia, body)).Should().Be(expected, $"{method} {path}");
        }

        (await house.App.TvFingerprintAsync()).Should().Be(before);
        (await house.StatusAsync(HttpMethod.Put, tv + "/default", bia)).Should().Be(204, "it only changes what this account opens on");
        (await house.StatusAsync(HttpMethod.Get, TvUrl + "/permission", bia)).Should().Be(200);
    }

    [Fact]
    public async Task WithTheOwnModule_TheTvOfAnother_StillAnswersAsOneThatDoesNotExist()
    {
        await using var house = await StartAsync();
        var bia = await house.PersonAsync(AccessPermissions.TvModule, AccessPermissions.TvControl, AccessPermissions.TvEditShortcuts);
        await house.GiveAsync(bia, Everything);

        foreach (var id in new[] { house.TvId, Guid.NewGuid() })
        {
            (await house.StatusAsync(HttpMethod.Patch, $"{TvUrl}/tvs/{id}", bia, new { name = "Outra" })).Should().Be(404);
            (await house.StatusAsync(HttpMethod.Put, $"{TvUrl}/tvs/{id}/members", bia, new { userIds = Nothing })).Should().Be(404);
            (await house.StatusAsync(HttpMethod.Post, $"{TvUrl}/tvs/{id}/share-links", bia)).Should().Be(404);
        }

        (await house.StatusAsync(HttpMethod.Put, $"{TvUrl}/shortcuts/order?tvId={house.TvId}", bia, new { ids = new[] { Guid.NewGuid() } }))
            .Should().Be(403, "the edition of the shortcuts is never shared, and the one of the account is for its own TVs");
    }

    [Fact]
    public async Task TheAdministrator_WhoReceives_IsNoMoreThanAnybodyElse()
    {
        await using var house = await StartAsync();
        using var authenticator = new VirtualAuthenticator();
        await house.App.RegisterOwnerPasskeyAsync(authenticator);
        var carla = await house.PersonAsync(AccessPermissions.TvModule, AccessPermissions.TvControl);
        var ofCarla = await house.AnotherTvAsync();
        await house.MoveToAsync(ofCarla.Slug, carla.UserId);
        await house.GiveAsync(
            new GuestSession(house.HolderId, house.App.OwnerEmail, house.App.OwnerPassword, carla.Login), [ShareScopes.Control], holder: carla.UserId);

        (await house.IdsAsync(null)).Should().BeEquivalentTo([house.TvId, ofCarla.Id]);
        (await house.StatusAsync(HttpMethod.Post, $"{TvUrl}/keys?tvId={ofCarla.Id}", null, new { key = "HOME" })).Should().Be(503);
        (await house.StatusAsync(HttpMethod.Post, $"{TvUrl}/power/off?tvId={ofCarla.Id}", null)).Should().Be(403);
        (await house.StatusAsync(HttpMethod.Post, $"{TvUrl}/pair?tvId={ofCarla.Id}", null, new { })).Should().Be(404);
        (await house.StatusAsync(HttpMethod.Get, $"{TvUrl}/commands/recent?tvId={ofCarla.Id}", null)).Should().Be(404);

        // A key of the phone's shortcuts would give the TV to whoever has it.
        await house.App.ConfirmOwnerActionAsync(authenticator, TvAuth.SiriTokenAction);
        (await house.StatusAsync(
            HttpMethod.Post, TvUrl + "/siri/tokens", null, new { name = "Sala", tvId = ofCarla.Id, actions = VolumeUp })).Should().Be(404);
    }

    [Fact]
    public async Task TheOwnTvsOfAnAccountWithoutTheModule_AreNotOpenedByWhatItReceives()
    {
        await using var house = await StartAsync();
        var bia = await house.NewcomerAsync();
        var own = await house.AnotherTvAsync();
        await house.MoveToAsync(own.Slug, bia.UserId);
        await house.GiveAsync(bia, Everything);

        (await house.IdsAsync(bia)).Should().Equal(house.TvId);
        (await house.KeyAsync(bia, own.Id)).Should().Be(404);
        (await house.StatusAsync(HttpMethod.Delete, $"{TvUrl}/tvs/{own.Id}", bia)).Should().Be(403);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task WhatIsSharedTheOldWay_StaysAsItIs(bool family)
    {
        await using var house = await StartAsync(family);
        var member = await house.PersonAsync(AccessPermissions.TvModule, AccessPermissions.TvControl);
        var stranger = await house.PersonAsync(AccessPermissions.TvModule, AccessPermissions.TvControl);
        await house.AddMemberAsync(house.TvId, member.UserId);

        (await house.IdsAsync(null)).Should().Equal(house.TvId);
        var tv = (await house.ListAsync(member)).Should().ContainSingle().Subject;
        tv.GetProperty("isOwner").GetBoolean().Should().BeFalse();
        Text(tv, "sharedBy").Should().BeNull();
        tv.GetProperty("until").ValueKind.Should().Be(JsonValueKind.Null);
        (await house.IdsAsync(stranger)).Should().BeEmpty();

        (await house.KeyAsync(member, house.TvId)).Should().Be(503);
        (await house.PowerOffAsync(member, house.TvId)).Should().Be(403);
        (await house.DirectAsync(member, house.TvId)).Should().NotBeNull();
        (await house.KeyAsync(stranger, house.TvId)).Should().Be(404);
        (await house.DirectAsync(stranger, house.TvId)).Should().BeNull();
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task OnlyWithTheOption_IsTheFamilyReadAndAnythingGiven(bool family)
    {
        await using var house = await StartAsync(family, pcs: false);
        var (bia, member) = (await house.NewcomerAsync(), await house.PersonAsync(AccessPermissions.TvModule, AccessPermissions.TvControl));
        await house.AddMemberAsync(house.TvId, member.UserId);
        await house.GiveAsync(bia, Everything);
        var another = await house.AnotherTvAsync();
        await house.GiveAsync(member, Everything);

        house.Queries.Clear();
        (await house.KeyAsync(bia, house.TvId)).Should().Be(family ? 503 : 403);
        (await house.IdsAsync(member)).Should().HaveCount(family ? 2 : 1).And.Contain(house.TvId);
        (await house.KeyAsync(member, another.Id)).Should().Be(family ? 503 : 404);

        house.Queries.Should().NotBeEmpty();
        house.Queries.Any(sql => sql.Contains("household", StringComparison.Ordinal)).Should().Be(family);
        using var things = await house.App.GetAsync(FamilyUrl + "/things");
        (await TvApp.JsonAsync(things)).GetArrayLength().Should().Be(family ? 1 : 0);
    }

    [Fact]
    public async Task AKey_MakesTheSameTwoQueries_WhoeverSendsIt()
    {
        await using var house = await StartAsync();
        var (member, one, all) = (
            await house.PersonAsync(AccessPermissions.TvModule, AccessPermissions.TvControl), await house.NewcomerAsync(), await house.NewcomerAsync());
        var carla = await house.PersonAsync(AccessPermissions.TvModule, AccessPermissions.TvControl);
        await house.AddMemberAsync(house.TvId, member.UserId);
        await house.GiveAsync(one, Everything, tvId: house.TvId);
        await house.GiveAsync(all, Everything, until: house.App.Time.GetUtcNow().AddDays(1));
        // A second holder does not add a query.
        await house.GiveAsync(all, [ShareScopes.Control], holder: carla.UserId);

        foreach (var person in new[] { member, one, all })
        {
            (await house.KeyAsync(person, house.TvId)).Should().Be(503);
            var commands = await house.Counter.DuringAsync(() => house.KeyAsync(person, house.TvId));
            // The trail is written after the answer, by a queue of its own.
            commands.Where(sql => !sql.StartsWith("INSERT", StringComparison.Ordinal)).Should().HaveCount(2, string.Join(" | ", commands));

            var state = await house.Counter.DuringAsync(() => house.App.GetAsync($"{TvUrl}/state?tvId={house.TvId}", person.Login.AccessToken));
            state.Should().HaveCount(2, string.Join(" | ", state));

            house.Forget(person.UserId);
            var cold = await house.Counter.DuringAsync(() => house.App.GetAsync($"{TvUrl}/state?tvId={house.TvId}", person.Login.AccessToken));
            cold.Should().HaveCount(3, "the permissions and what is received are one query: " + string.Join(" | ", cold));
        }
    }
}
