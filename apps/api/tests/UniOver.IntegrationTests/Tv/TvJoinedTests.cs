using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Tvs;

namespace UniOver.IntegrationTests.Tv;

/// <summary>Where the record of a phone went after it was joined to the one of a PC, and who is told (ADR 0061, stage 2).</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvJoinedTests(PostgresFixture postgres)
{
    private const string TvsUrl = TvRouteOwnership.TvsUrl;
    private const string Follows = "?followsJoined=true";
    private const string MigrationBefore = "20261226120000_AddTvMemberConnectedOn";

    private static readonly string[] Person = ["module:tv", "tv:control"];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task TheOwner_KeepsTheTv_AndEveryPhoneLearnsWhereTheRecordWent()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, from, into) = await TwoRecordsAsync(app);
        (await JoinedAsync(app, owner)).Should().BeEmpty();

        await JoinAsync(app, owner, from, into);

        (await IdsAsync(app, owner)).Should().Equal(into);
        (await JoinedAsync(app, owner)).Should().Equal((from, into));
        await ShouldPointToAsync(app, owner, from, into);
    }

    [Fact]
    public async Task ThePersonWithTheShare_KeepsTheTv_AndIsToldToo()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, from, into) = await TwoRecordsAsync(app);
        var member = await app.NewGuestAsync("Primo", Person, 231);
        await TvRouteOwnership.ShareAsync(app, from, member.UserId);

        await JoinAsync(app, owner, from, into);

        (await IdsAsync(app, member)).Should().Equal(into);
        (await JoinedAsync(app, member)).Should().Equal((from, into));
        await ShouldPointToAsync(app, member, from, into);
        using var manage = await app.SendAsync(HttpMethod.Patch, $"{TvsUrl}/{into}", new { name = "Outro" }, member.Login.AccessToken);
        manage.StatusCode.Should().Be(HttpStatusCode.NotFound, "who uses the TV still does not manage it");
    }

    [Fact]
    public async Task WhoHadNoAccess_GainsNone_AndTheAnswerIsTheOneOfAnUnknownId()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, from, into) = await TwoRecordsAsync(app);
        var stranger = await app.NewGuestAsync("Vizinho", Person, 231);
        await JoinAsync(app, owner, from, into);

        (await IdsAsync(app, stranger)).Should().BeEmpty();
        (await JoinedAsync(app, stranger)).Should().BeEmpty();
        foreach (var url in new[] { "/api/v1/tv/state?tvId=", $"{TvsUrl}/" })
        {
            var path = (Guid id) => url.EndsWith('=') ? url + id : $"{url}{id}/members";
            using var known = await app.GetAsync(path(from), stranger.Login.AccessToken);
            using var unknown = await app.GetAsync(path(Guid.NewGuid()), stranger.Login.AccessToken);
            known.StatusCode.Should().Be(HttpStatusCode.NotFound);
            (await TvRouteOwnership.BodyAsync(known)).Should().Be(await TvRouteOwnership.BodyAsync(unknown));
        }
    }

    [Fact]
    public async Task WhoLosesTheTvLater_IsNoLongerTold_AndDeletingItEndsTheAnswer()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, from, into) = await TwoRecordsAsync(app);
        var member = await app.NewGuestAsync("Primo", Person, 231);
        await TvRouteOwnership.ShareAsync(app, from, member.UserId);
        await JoinAsync(app, owner, from, into);

        using (var remove = await app.SendAsync(
            HttpMethod.Put, $"{TvsUrl}/{into}/members", new { userIds = Array.Empty<Guid>() }, owner.Login.AccessToken))
        {
            remove.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        (await JoinedAsync(app, member)).Should().BeEmpty();
        using (var delete = await app.SendAsync(HttpMethod.Delete, $"{TvsUrl}/{into}", bearer: owner.Login.AccessToken))
        {
            delete.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        (await JoinedAsync(app, owner)).Should().BeEmpty();
        await using var db = app.Db();
        (await db.TvJoins.CountAsync(Ct)).Should().Be(0);
    }

    [Fact]
    public async Task SomeoneTakenOutOfTheTvOfThePc_WhoStillUsesTheOther_StopsTheJoin()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, from, into) = await TwoRecordsAsync(app);
        var person = await app.NewGuestAsync("Primo", Person, 231);
        await TvRouteOwnership.ShareAsync(app, from, person.UserId);
        await using (var db = app.Db())
        {
            db.TvMemberRemovals.Add(TvMemberRemoval.Create(into, person.UserId, app.Time.GetUtcNow()));
            await db.SaveChangesAsync(Ct);
        }

        await ShouldBeRefusedAsync(app, owner, from, into, "person-removed");
        (await IdsAsync(app, person)).Should().Equal(from);
    }

    [Theory]
    [InlineData("", Follows)]
    [InlineData(Follows, "")]
    public async Task AnAppThatDoesNotFollow_StopsTheJoin_WhetherItRegisteredTheTvOrOnlySawIt(string registering, string listing)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, from, into) = await TwoRecordsAsync(app, registering);
        await IdsAsync(app, owner, listing);

        await ShouldBeRefusedAsync(app, owner, from, into, "phone-outdated");
        // Another phone, up to date, does not vouch for the first one.
        await IdsAsync(app, owner);
        await ShouldBeRefusedAsync(app, owner, from, into, "phone-outdated");
    }

    [Theory]
    [InlineData("", Follows)]
    [InlineData(Follows, "")]
    public async Task AnAppThatDoesNotFollow_StopsTheJoinForFourteenDays_AndNotAfterThem(string registering, string listing)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, from, into) = await TwoRecordsAsync(app, registering);
        await IdsAsync(app, owner, listing);

        await PassAsync(app, "13 days 23 hours 59 minutes");
        await ShouldBeRefusedAsync(app, owner, from, into, "phone-outdated");

        await PassAsync(app, "2 minutes");
        await JoinAsync(app, owner, from, into);
        (await JoinedAsync(app, owner)).Should().Equal((from, into));
    }

    [Fact]
    public async Task EachListGivenToTheOldApp_StartsTheDaysAgain_AndOneThatFollowsDoesNot()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, from, into) = await TwoRecordsAsync(app, registering: "");
        await PassAsync(app, "10 days");
        await IdsAsync(app, owner, listing: "");

        await PassAsync(app, "10 days");
        await IdsAsync(app, owner);
        await ShouldBeRefusedAsync(app, owner, from, into, "phone-outdated");

        await PassAsync(app, "5 days");
        await JoinAsync(app, owner, from, into);
    }

    [Fact]
    public async Task TheOldAppOfAPersonWithTheShare_AlsoStopsTheJoin()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, from, into) = await TwoRecordsAsync(app);
        var member = await app.NewGuestAsync("Primo", Person, 231);
        await TvRouteOwnership.ShareAsync(app, from, member.UserId);
        await IdsAsync(app, member, listing: "");

        await ShouldBeRefusedAsync(app, owner, from, into, "phone-outdated");
    }

    [Fact]
    public async Task AnInviteThatNamedTheOldRecord_GivesTheOneThatStayed()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, from, into) = await TwoRecordsAsync(app);
        var invited = await app.NewGuestAsync("Primo", Person, 231);
        await JoinAsync(app, owner, from, into);

        await using (var scope = app.Services.CreateAsyncScope())
        {
            await ActivatorUtilities.CreateInstance<GuestInviteTvsSharedHandler>(scope.ServiceProvider).HandleAsync(
                new GuestInviteTvsShared(Guid.NewGuid(), app.Time.GetUtcNow(), invited.UserId, owner.UserId, [from]), Ct);
        }

        (await IdsAsync(app, invited)).Should().Equal(into);
    }

    [Fact]
    public async Task TheMigration_OnlyAdds_AndThePreviousVersionStillWritesAndDeletes()
    {
        var database = await postgres.CreateDatabaseAsync();
        await using var db = TvApp.CreateContext(database.OwnerConnection);
        await db.GetService<IMigrator>().MigrateAsync(MigrationBefore, Ct);
        var (before, after) = (Guid.NewGuid(), Guid.NewGuid());
        await InsertAsPreviousVersionAsync(before);

        await db.Database.MigrateAsync(Ct);
        await InsertAsPreviousVersionAsync(after);

        var seen = await db.Tvs.AsNoTracking().ToDictionaryAsync(t => t.Id, t => t.ForgettingAppAt, Ct);
        seen.Keys.Should().BeEquivalentTo([before, after]);
        seen.Values.Should().AllSatisfy(at => at.Should().BeCloseTo(
            DateTimeOffset.UtcNow, TimeSpan.FromMinutes(5), "nobody vouched for the phones of these TVs, so the days start now"));
        (await db.Database.SqlQuery<bool>($"SELECT phones_follow AS \"Value\" FROM tv.tvs").ToListAsync(Ct))
            .Should().Equal([false, false], "the previous version still reads its mark, and refuses the join");
        db.TvJoins.Add(TvJoin.Create(Guid.NewGuid(), after, "Sala", DateTimeOffset.UtcNow));
        await db.SaveChangesAsync(Ct);
        await db.Database.ExecuteSqlAsync($"DELETE FROM tv.tvs WHERE id = {after}", Ct);
        (await db.TvJoins.CountAsync(Ct)).Should().Be(0);

        await db.GetService<IMigrator>().MigrateAsync(MigrationBefore, Ct);

        Task InsertAsPreviousVersionAsync(Guid id) => db.Database.ExecuteSqlAsync(
            $"INSERT INTO tv.tvs (id, name, owner_id, family, device_hash, is_default, created_at, updated_at, updated_by) VALUES ({id}, 'TV', {Guid.NewGuid()}, 'roku', 'x', false, now(), now(), {Guid.Empty})", Ct);
    }

    private static async Task<(GuestSession Owner, Guid From, Guid Into)> TwoRecordsAsync(TvApp app, string registering = Follows)
    {
        var owner = await app.NewGuestAsync("Sogro", Person, 230);
        using var response = await app.PostAsync(
            TvsUrl + registering, new { name = "Sala", family = "android", deviceHash = new string('a', 64) }, owner.Login.AccessToken);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var from = (await TvApp.JsonAsync(response)).GetProperty("id").GetGuid();
        var into = await TvRouteOwnership.TvOfAsync(app, owner.UserId, "TV do PC");
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, owner);
        return (owner, from, into);
    }

    /// <summary>Moves the last time an app that does not follow had the TV, and not the clock, which would end the session.</summary>
    private static Task PassAsync(TvApp app, string interval) =>
        app.ExecuteSqlAsync($"UPDATE tv.tvs SET forgetting_app_at = forgetting_app_at - interval '{interval}'");

    private static async Task<JsonElement> ListAsync(TvApp app, GuestSession person, string listing)
    {
        using var response = await app.GetAsync(TvsUrl + listing, person.Login.AccessToken);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return await TvApp.JsonAsync(response);
    }

    private static async Task<List<Guid>> IdsAsync(TvApp app, GuestSession person, string listing = Follows) =>
        [.. (await ListAsync(app, person, listing)).GetProperty("items").EnumerateArray().Select(t => t.GetProperty("id").GetGuid())];

    private static async Task<List<(Guid, Guid)>> JoinedAsync(TvApp app, GuestSession person) =>
        [.. (await ListAsync(app, person, Follows)).GetProperty("joined").EnumerateArray()
            .Select(j => (j.GetProperty("id").GetGuid(), j.GetProperty("tvId").GetGuid()))];

    private static async Task JoinAsync(TvApp app, GuestSession owner, Guid from, Guid into)
    {
        using var response = await app.SendAsync(HttpMethod.Patch, $"{TvsUrl}/{from}", new { sameAs = into }, owner.Login.AccessToken);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    private static async Task ShouldBeRefusedAsync(TvApp app, GuestSession owner, Guid from, Guid into, string reason)
    {
        using var response = await app.SendAsync(HttpMethod.Patch, $"{TvsUrl}/{from}", new { sameAs = into }, owner.Login.AccessToken);
        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        var problem = await TvApp.JsonAsync(response);
        problem.GetProperty("type").GetString().Should().EndWith("tv-merge-refused");
        problem.GetProperty("reason").GetString().Should().Be(reason);
        (await TvRouteOwnership.ReadAsync(app, from)).Should().NotBeNull("nothing changed");
    }

    /// <summary>Both kinds of route, by the TV of the request and by the TV of the path, still answer 404 and now say where it went.</summary>
    private static async Task ShouldPointToAsync(TvApp app, GuestSession person, Guid from, Guid into)
    {
        foreach (var url in new[] { $"/api/v1/tv/state?tvId={from}", $"{TvsUrl}/{from}/members" })
        {
            using var response = await app.GetAsync(url, person.Login.AccessToken);
            response.StatusCode.Should().Be(HttpStatusCode.NotFound);
            var problem = await TvApp.JsonAsync(response);
            problem.GetProperty("type").GetString().Should().EndWith("tv-joined");
            problem.GetProperty("tvId").GetGuid().Should().Be(into);
        }
    }
}
