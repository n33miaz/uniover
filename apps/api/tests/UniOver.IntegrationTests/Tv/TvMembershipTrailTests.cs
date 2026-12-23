using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Messaging;
using UniOver.IntegrationTests.Audit;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// Every change of who may use a TV says where the access came from and who gave it, and leaves one audit entry per person
/// added or removed.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TvMembershipTrailTests(PostgresFixture postgres)
{
    private const string Added = "tv.member.add";
    private const string Removed = "tv.member.remove";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private sealed record Origin(Guid UserId, string Source, Guid? GrantedBy);

    private sealed record Entry(string Command, Guid UserId, string Detail);

    [Fact]
    public async Task TheListOfTheAdministrator_RecordsEachPersonAddedAndRemoved_AndNobodyWhoStayed()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var administrator = await TvRouteOwnership.AdministratorIdAsync(app);
        var tv = await TvRouteOwnership.HouseTvAsync(app);
        var stays = await app.NewGuestAsync("Fica", TvRouteOwnership.TvOnly, 190);
        var leaves = await app.NewGuestAsync("Sai", TvRouteOwnership.TvOnly, 191);
        using var passkey = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(passkey);

        await ReplaceAsync(stays.UserId, leaves.UserId);

        (await OriginsAsync(app, tv)).Should().BeEquivalentTo(
            [new Origin(stays.UserId, "manual", administrator), new Origin(leaves.UserId, "manual", administrator)]);
        (await TrailAsync(app, tv)).Should().BeEquivalentTo(
        [
            new Entry(Added, administrator, Detail(stays.UserId, "manual", administrator)),
            new Entry(Added, administrator, Detail(leaves.UserId, "manual", administrator)),
        ]);

        await ReplaceAsync(stays.UserId);
        await ReplaceAsync(stays.UserId);

        (await TrailAsync(app, tv)).Should().HaveCount(3).And.ContainSingle(e => e.Command == Removed)
            .Which.Should().Be(new Entry(Removed, administrator, Detail(leaves.UserId, "manual", administrator)));

        // The page of the administrator names both accounts, and the filter by person finds what was done to that person.
        using var page = await app.GetAsync($"{AuditKit.Route}?module=tv&person={leaves.UserId}");
        page.StatusCode.Should().Be(HttpStatusCode.OK);
        var items = (await TvApp.JsonAsync(page)).GetProperty("items").EnumerateArray().ToList();
        items.Select(i => i.GetProperty("action").GetString()).Should().BeEquivalentTo([Added, Removed]);
        items.Should().OnlyContain(i => i.GetProperty("actor").GetProperty("id").GetGuid() == administrator
            && i.GetProperty("targetAccount").GetProperty("id").GetGuid() == leaves.UserId);

        async Task ReplaceAsync(params Guid[] userIds)
        {
            await app.ConfirmOwnerActionAsync(passkey, TvRouteOwnership.PasskeyAction);
            using var response = await app.SendAsync(HttpMethod.Put, $"{TvRouteOwnership.TvsUrl}/{tv}/members", new { userIds });
            response.StatusCode.Should().Be(HttpStatusCode.OK);
        }
    }

    [Fact]
    public async Task ALink_IsTheSource_AndItsCreatorTheGrantor_UntilTheOwnerTakesThePersonOut()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var owner = await app.NewGuestAsync("Sogro", TvRouteOwnership.TvOnly, 192);
        var tv = await TvRouteOwnership.TvOfAsync(app, owner.UserId);
        var member = await app.NewGuestAsync("Cunhada", TvRouteOwnership.TvOnly, 193);
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, owner);

        var first = await LinkAsync();
        await AcceptAsync(first);
        // Already a member: the link is used up and no access changed.
        await AcceptAsync(await LinkAsync());

        var detail = Detail(member.UserId, "link", owner.UserId);
        (await OriginsAsync(app, tv)).Should().Equal(new Origin(member.UserId, "link", owner.UserId));
        (await TrailAsync(app, tv)).Should().Equal(new Entry(Added, member.UserId, detail));

        await TvRouteOwnership.ConfirmWithPasswordAsync(app, owner);
        (await PutAsync(member.UserId, Guid.NewGuid())).Should().Be(HttpStatusCode.BadRequest);
        (await TrailAsync(app, tv)).Should().ContainSingle("a refused list changes nothing");
        (await PutAsync()).Should().Be(HttpStatusCode.OK);

        var trail = await TrailAsync(app, tv);
        trail.Should().BeEquivalentTo([new Entry(Added, member.UserId, detail), new Entry(Removed, owner.UserId, detail)]);
        trail.Should().OnlyContain(e => !e.Detail.Contains(first) && !e.Detail.Contains('@') && !e.Detail.Contains("Cunhada"));

        async Task<string> LinkAsync()
        {
            using var response = await app.PostAsync($"{TvRouteOwnership.TvsUrl}/{tv}/share-links", bearer: owner.Login.AccessToken);
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            return (await TvApp.JsonAsync(response)).GetProperty("secret").GetString()!;
        }

        async Task AcceptAsync(string secret)
        {
            using var response = await app.PostAsync("/api/v1/tv/share-links/accept", new { secret }, member.Login.AccessToken);
            response.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        async Task<HttpStatusCode> PutAsync(params Guid[] userIds)
        {
            using var response = await app.SendAsync(
                HttpMethod.Put, $"{TvRouteOwnership.TvsUrl}/{tv}/members", new { userIds }, owner.Login.AccessToken);
            return response.StatusCode;
        }
    }

    [Fact]
    public async Task AnInvite_IsTheSource_AndARepeatedDeliveryRecordsNothingNew()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var owner = await app.NewGuestAsync("Sogro", TvRouteOwnership.TvOnly, 194);
        var tv = await TvRouteOwnership.TvOfAsync(app, owner.UserId);
        var house = await TvRouteOwnership.HouseTvAsync(app);
        var guest = await app.NewGuestAsync("Alice", TvRouteOwnership.TvOnly, 195);
        await app.ConvertImplicitAccessAsync();
        var notice = new GuestInviteTvsShared(Guid.NewGuid(), app.Time.GetUtcNow(), guest.UserId, owner.UserId, [tv]);

        await DeliverAsync(notice);
        await DeliverAsync(notice);

        (await OriginsAsync(app, tv)).Should().ContainEquivalentOf(new Origin(guest.UserId, "invite", owner.UserId));
        (await TrailAsync(app, tv)).Where(e => e.Detail.Contains(guest.UserId.ToString())).Should().Equal(
            new Entry(Added, guest.UserId, Detail(guest.UserId, "invite", owner.UserId)));
        // The conversion had given the default TV, which the invite does not share.
        (await TrailAsync(app, house)).Where(e => e.Detail.Contains(guest.UserId.ToString())).Should().BeEquivalentTo(
        [
            new Entry(Added, Guid.Empty, Detail(guest.UserId, "conversion", null)),
            new Entry(Removed, guest.UserId, Detail(guest.UserId, "conversion", null)),
        ]);

        async Task DeliverAsync(GuestInviteTvsShared integrationEvent)
        {
            await using var scope = app.Services.CreateAsyncScope();
            await scope.ServiceProvider.GetServices<IIntegrationEventHandler<GuestInviteTvsShared>>().Single().HandleAsync(integrationEvent, Ct);
        }
    }

    [Fact]
    public async Task TheConversion_IsTheSource_WithNoGrantorAndNoActor()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var house = await TvRouteOwnership.HouseTvAsync(app);
        var guest = await app.NewGuestAsync("Alice", TvRouteOwnership.TvOnly, 196);

        await app.ConvertImplicitAccessAsync();
        await app.ConvertImplicitAccessAsync();

        (await OriginsAsync(app, house)).Should().Equal(new Origin(guest.UserId, "conversion", null));
        (await TrailAsync(app, house)).Should().Equal(new Entry(Added, Guid.Empty, Detail(guest.UserId, "conversion", null)));
        using var page = await app.GetAsync($"{AuditKit.Route}?module=tv&action={Added}");
        var item = (await TvApp.JsonAsync(page)).GetProperty("items").EnumerateArray().Should().ContainSingle().Subject;
        item.GetProperty("actor").ValueKind.Should().Be(JsonValueKind.Null, "no account did it");
    }

    [Fact]
    public async Task DeletingATv_RecordsEveryPersonWhoLosesIt()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var owner = await app.NewGuestAsync("Sogro", TvRouteOwnership.TvOnly, 197);
        var tv = await TvRouteOwnership.TvOfAsync(app, owner.UserId);
        var first = await app.NewGuestAsync("Cunhada", TvRouteOwnership.TvOnly, 198);
        var second = await app.NewGuestAsync("Primo", TvRouteOwnership.TvOnly, 199);
        await TvRouteOwnership.ShareAsync(app, tv, first.UserId);
        await TvRouteOwnership.ShareAsync(app, tv, second.UserId);
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, owner);

        using var deleted = await app.SendAsync(HttpMethod.Delete, $"{TvRouteOwnership.TvsUrl}/{tv}", bearer: owner.Login.AccessToken);

        deleted.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await TrailAsync(app, tv)).Should().BeEquivalentTo(
        [
            new Entry(Removed, owner.UserId, Detail(first.UserId, "manual", null)),
            new Entry(Removed, owner.UserId, Detail(second.UserId, "manual", null)),
        ]);
    }

    [Fact]
    public async Task ApprovingAPcWithMembers_IsTheSource_AndWhoApprovedTheGrantor()
    {
        await using var app = await DevicesApp.StartAsync(postgres, new DevicesAppOptions { RequireStepUp = false });
        var login = await app.LoginAsync();
        var started = await app.StartAsync("PC da Sala");
        var member = Guid.NewGuid();

        using var response = await app.ApproveWithTvRawAsync(login, started.UserCode, [member]);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        await using var devices = DevicesApp.CreateContext(app.Database.OwnerConnection);
        var approver = await devices.Agents.Select(a => a.PairedBy).SingleAsync(Ct);
        await using var db = TvApp.CreateContext(app.Database.OwnerConnection);
        var tv = await db.Tvs.Select(t => t.Id).SingleAsync(Ct);
        (await OriginsAsync(db, tv)).Should().Equal(new Origin(member, "pairing", approver));
        (await TrailAsync(db, tv)).Should().Equal(new Entry(Added, approver, Detail(member, "pairing", approver)));
    }

    [Fact]
    public async Task ARowWrittenWithoutASource_KeepsWorking_AsManualWithNoGrantor()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var guest = await app.NewGuestAsync("Alice", TvRouteOwnership.TvOnly, 200);

        // What the version before this column still writes.
        await app.ShareDefaultTvAsync(guest.UserId);

        var house = await TvRouteOwnership.HouseTvAsync(app);
        (await OriginsAsync(app, house)).Should().Equal(new Origin(guest.UserId, "manual", null));
        using var seen = await app.GetAsync(TvRouteOwnership.TvsUrl, guest.Login.AccessToken);
        (await TvApp.JsonAsync(seen)).GetProperty("items").EnumerateArray().Select(t => t.GetProperty("id").GetGuid()).Should().Equal(house);
    }

    private static string Detail(Guid person, string source, Guid? grantedBy) =>
        $"person={person} source={source}" + (grantedBy is null ? "" : $" granted-by={grantedBy}");

    private static async Task<List<Origin>> OriginsAsync(TvApp app, Guid tv)
    {
        await using var db = app.Db();
        return await OriginsAsync(db, tv);
    }

    private static Task<List<Origin>> OriginsAsync(TvDbContext db, Guid tv) =>
        db.Database.SqlQuery<Origin>($"SELECT user_id, source, granted_by FROM tv.tv_members WHERE tv_id = {tv}").ToListAsync(Ct);

    private static async Task<List<Entry>> TrailAsync(TvApp app, Guid tv)
    {
        await using var db = app.Db();
        return await TrailAsync(db, tv);
    }

    private static Task<List<Entry>> TrailAsync(TvDbContext db, Guid tv) =>
        db.CommandAudit.AsNoTracking().Where(a => a.TvId == tv && a.Command.StartsWith("tv.member."))
            .OrderBy(a => a.OccurredAt).ThenBy(a => a.Id)
            .Select(a => new Entry(a.Command, a.UserId, a.Detail!)).ToListAsync(Ct);
}
