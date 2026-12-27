using System.Net;
using AwesomeAssertions;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Devices.PcSharing;
using UniOver.IntegrationTests.Identity;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Security;
using UniOver.Modules.Tv.Domain;

namespace UniOver.IntegrationTests.Tv;

/// <summary>A TV received from the family over the direct channel of the PC, with the modules of the TV and of the PC together.</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvFamilyChannelTests(PostgresFixture postgres)
{
    private const string Household = "/api/v1/identity/household";

    private static readonly string[] OnlyTv = ["tv"];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData("pause")]
    [InlineData("remove")]
    [InlineData("leave")]
    public async Task TheOpenChannel_ClosesWhenThePersonIsPausedRemovedOrLeaves(string how)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        // Nothing of the TV or of the PC is of this account: the channel exists only by what it receives.
        var bruno = await app.PersonAsync("Bruno", AccessPermissions.ShoppingModule);
        var now = app.App.Time.GetUtcNow();
        var tv = ConfiguredTv.Create("TV da sala", alice.Pc.Slug, isDefault: false, alice.Session.UserId, now);
        await using (var tvs = TvApp.CreateContext(app.App.Database.OwnerConnection))
        {
            tvs.Tvs.Add(tv);
            await tvs.SaveChangesAsync(Ct);
        }

        var family = Modules.Identity.Domain.Household.Create("Casa", alice.Session.UserId, now);
        await using (var db = IdentityApp.CreateContext(app.App.Database.OwnerConnection))
        {
            // A holder gives only what they may do.
            db.UserGrants.AddRange(new[] { AccessPermissions.TvModule, AccessPermissions.TvControl }
                .Select(p => UserGrant.Create(alice.Session.UserId, p, Guid.NewGuid(), now)));
            db.Households.Add(family);
            db.HouseholdMembers.Add(HouseholdMember.Create(family.Id, alice.Session.UserId, invitedBy: null, now));
            db.HouseholdMembers.Add(HouseholdMember.Create(family.Id, bruno.UserId, alice.Session.UserId, now));
            db.HouseholdShares.Add(HouseholdShare.Create(
                family.Id, userId: null, AccessPermissions.TvModule, tv.Id, [ShareScopes.Control], alice.Session.UserId, now));
            await db.SaveChangesAsync(Ct);
        }

        var grants = app.App.Services.GetRequiredService<AccessGrantsService>();
        grants.Invalidate(alice.Session.UserId);
        grants.Invalidate(bruno.UserId);
        var (offer, opened, _) = await app.RunAsync(
            alice.Agent, "rtc/offer", new { sdp = PcSharingApp.FakeSdp, scopes = OnlyTv, tvId = tv.Id }, bruno.Login.AccessToken);
        opened.Should().Be(HttpStatusCode.OK);
        offer.GetProperty("body").Texts("scopes").Should().Equal(OnlyTv);

        using var ended = how == "leave"
            ? await app.SendAsync(HttpMethod.Post, $"{Household}/{family.Id}/leave", bruno.Login.AccessToken)
            : await app.SendAsync(HttpMethod.Post, $"{Household}/members/{bruno.UserId}/{how}", alice.Bearer);
        ended.IsSuccessStatusCode.Should().BeTrue(await ended.Content.ReadAsStringAsync(Ct));

        var closed = await alice.Agent.NextAsync();
        closed.GetProperty("type").GetString().Should().Be("pc.rtc.close.v1");
        var body = closed.GetProperty("body");
        (body.GetProperty("sessionId").GetGuid(), body.GetProperty("reason").GetString())
            .Should().Be((offer.GetProperty("body").GetProperty("sessionId").GetGuid(), "revoked"));
    }
}
