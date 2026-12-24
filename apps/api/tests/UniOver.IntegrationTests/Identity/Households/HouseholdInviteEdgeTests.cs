using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Domain;

namespace UniOver.IntegrationTests.Identity.Households;

/// <summary>Invites that are no longer valid, people who do not own the household, and members who accept again.</summary>
[Collection(PostgresGroup.Name)]
public sealed class HouseholdInviteEdgeTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Accept_WorksUntilTheLastSecond_AndReturns410AtTheDeadline()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var ana = await kit.PersonAsync("Ana");
        await kit.CreateAsync(ana);
        var (first, second) = (await kit.InviteAsync(ana), await kit.InviteAsync(ana));

        kit.App.Time.Advance(TimeSpan.FromHours(24) - TimeSpan.FromSeconds(1));
        var (bia, caio) = (await kit.PersonAsync("Bia"), await kit.PersonAsync("Caio"));
        (await kit.AcceptAsync(bia, first.Token)).Should().Be(200);

        kit.App.Time.Advance(TimeSpan.FromSeconds(1));
        (await kit.StatusAsync("POST", "/invites/preview", caio, new { token = second.Token })).Should().Be(410);
        (await kit.AcceptAsync(caio, second.Token)).Should().Be(410);
        (await kit.MembersAsync(bia)).Should().BeEquivalentTo([ana.UserId, bia.UserId]);
        (await InviteRowAsync(kit, second.Id)).UsedAt.Should().BeNull();
    }

    [Fact]
    public async Task ExpiredInvite_LeavesThePendingList_AndFreesItsPlace()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres, ("Modules:Identity:Households:MaxPendingInvites", "1"));
        var ana = await kit.PersonAsync("Ana");
        await kit.CreateAsync(ana);
        var expired = await kit.InviteAsync(ana);
        (await kit.StatusAsync("POST", "/invites", ana)).Should().Be(409, "the only place is taken");
        await using (var db = kit.App.Db())
        {
            await db.Database.ExecuteSqlAsync(
                $"UPDATE identity.household_invites SET expires_at = {kit.App.Time.GetUtcNow()} WHERE id = {expired.Id}", Ct);
        }

        (await PendingAsync(kit, ana)).Should().BeEmpty();
        var fresh = await kit.InviteAsync(ana);
        (await PendingAsync(kit, ana)).Should().Equal(fresh.Id);
    }

    [Fact]
    public async Task Revoke_Twice_Returns204_AndKeepsTheFirstRevocation()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var (ana, bia) = (await kit.PersonAsync("Ana"), await kit.PersonAsync("Bia"));
        await kit.CreateAsync(ana);
        var (id, token) = await kit.InviteAsync(ana);
        var revokedAt = kit.App.Time.GetUtcNow();
        (await kit.StatusAsync("POST", $"/invites/{id}/revoke", ana)).Should().Be(204);

        kit.App.Time.Advance(TimeSpan.FromMinutes(1));
        (await kit.StatusAsync("POST", $"/invites/{id}/revoke", ana)).Should().Be(204);

        (await InviteRowAsync(kit, id)).RevokedAt.Should().Be(revokedAt);
        (await PendingAsync(kit, ana)).Should().BeEmpty();
        (await kit.StatusAsync("POST", "/invites/preview", bia, new { token })).Should().Be(410);
        await using var db = kit.App.Db();
        (await db.LoginAudit.CountAsync(a => a.Event == "household_invite_revoked", Ct)).Should().Be(1);
    }

    [Fact]
    public async Task Revoke_AnAcceptedInvite_Returns410_AndKeepsTheMember()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var (ana, bia) = (await kit.PersonAsync("Ana"), await kit.PersonAsync("Bia"));
        await kit.CreateAsync(ana);
        var (id, token) = await kit.InviteAsync(ana);
        (await kit.AcceptAsync(bia, token)).Should().Be(200);

        (await kit.StatusAsync("POST", $"/invites/{id}/revoke", ana)).Should().Be(410);

        (await InviteRowAsync(kit, id)).RevokedAt.Should().BeNull();
        (await kit.MembersAsync(ana)).Should().BeEquivalentTo([ana.UserId, bia.UserId]);
    }

    [Fact]
    public async Task Accept_AUsedInvite_NeverBringsBackWhoLeftOrWasRemoved()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var (ana, bia) = (await kit.PersonAsync("Ana"), await kit.PersonAsync("Bia"));
        await kit.CreateAsync(ana);
        var first = await kit.InviteAsync(ana);
        (await kit.AcceptAsync(bia, first.Token)).Should().Be(200);
        (await kit.StatusAsync("POST", "/leave", bia)).Should().Be(204);
        (await kit.AcceptAsync(bia, first.Token)).Should().Be(410, "the invite was spent before leaving");

        kit.App.Time.Advance(TimeSpan.FromSeconds(1));
        var second = await kit.InviteAsync(ana);
        (await kit.AcceptAsync(bia, second.Token)).Should().Be(200);
        (await kit.StatusAsync("POST", $"/members/{bia.UserId}/remove", ana)).Should().Be(204);
        (await kit.AcceptAsync(bia, first.Token)).Should().Be(410);
        (await kit.AcceptAsync(bia, second.Token)).Should().Be(410, "a removed member needs a new invite");

        (await kit.MembersAsync(ana)).Should().Equal(ana.UserId);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Accept_AnInviteCreatedBeforeTheMembershipEnded_Returns410_AndANewerOneWorks(bool removedByTheOwner)
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var (ana, bia, caio) = (await kit.PersonAsync("Ana"), await kit.PersonAsync("Bia"), await kit.PersonAsync("Caio"));
        await kit.CreateAsync(ana);
        var older = await kit.InviteAsync(ana);
        await kit.JoinAsync(ana, bia);
        kit.App.Time.Advance(TimeSpan.FromSeconds(1));
        var (path, who) = removedByTheOwner ? ($"/members/{bia.UserId}/remove", ana) : ("/leave", bia);
        (await kit.StatusAsync("POST", path, who)).Should().Be(204);

        (await kit.AcceptAsync(bia, older.Token)).Should().Be(410, "the end of the membership is newer than the invite");

        (await kit.MembersAsync(ana)).Should().Equal(ana.UserId);
        (await InviteRowAsync(kit, older.Id)).UsedAt.Should().BeNull();
        (await kit.AcceptAsync(caio, older.Token)).Should().Be(200, "the invite stays valid for anybody else");

        kit.App.Time.Advance(TimeSpan.FromSeconds(1));
        await kit.JoinAsync(ana, bia);
        (await kit.MembersAsync(ana)).Should().BeEquivalentTo([ana.UserId, bia.UserId, caio.UserId]);
    }

    [Fact]
    public async Task Accept_RepeatedWithTheSameKey_AnswersAgain_ButANewRequestReturns410()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var (ana, bia) = (await kit.PersonAsync("Ana"), await kit.PersonAsync("Bia"));
        await kit.CreateAsync(ana);
        var (_, token) = await kit.InviteAsync(ana);
        var key = Guid.NewGuid();

        for (var attempt = 1; attempt <= 2; attempt++)
        {
            using var response = await kit.App.SendAsync(
                HttpMethod.Post, HouseholdKit.Route + "/invites/accept", new { token }, bia.Token, key);
            ((int)response.StatusCode).Should().Be(200, $"attempt {attempt}");
        }

        (await kit.AcceptAsync(bia, token)).Should().Be(410);
        (await kit.MembersAsync(ana)).Should().BeEquivalentTo([ana.UserId, bia.UserId]);
        await using var db = kit.App.Db();
        (await db.LoginAudit.CountAsync(a => a.Event == "household_invite_accepted", Ct)).Should().Be(1);
    }

    [Fact]
    public async Task RemoveMember_ByAMember_Returns403_ForAnotherMemberAndForItself()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var (ana, bia, caio) = (await kit.PersonAsync("Ana"), await kit.PersonAsync("Bia"), await kit.PersonAsync("Caio"));
        await kit.CreateAsync(ana);
        await kit.JoinAsync(ana, bia);
        await kit.JoinAsync(ana, caio);

        foreach (var target in new[] { caio.UserId, bia.UserId, Guid.NewGuid() })
        {
            (await kit.StatusAsync("POST", $"/members/{target}/remove", bia)).Should().Be(403);
        }

        (await kit.MembersAsync(ana)).Should().BeEquivalentTo([ana.UserId, bia.UserId, caio.UserId]);
    }

    [Fact]
    public async Task OwnerActions_ByAnAccountWithoutAHousehold_Return404_AndChangeNothing()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var (ana, bia, davi) = (await kit.PersonAsync("Ana"), await kit.PersonAsync("Bia"), await kit.PersonAsync("Davi"));
        await kit.CreateAsync(ana);
        await kit.JoinAsync(ana, bia);
        var (id, _) = await kit.InviteAsync(ana);

        foreach (var (method, path) in new[]
        {
            ("PUT", ""), ("DELETE", ""), ("POST", "/invites"), ("GET", "/invites"), ("POST", $"/invites/{id}/revoke"),
            ("POST", $"/members/{bia.UserId}/remove"), ("POST", "/owner"),
        })
        {
            (await kit.StatusAsync(method, path, davi, method == "GET" ? null : new { name = "X", userId = davi.UserId }))
                .Should().Be(404, $"{method} {path}");
        }

        (await kit.OkAsync("GET", "", ana)).GetProperty("name").GetString().Should().Be("Casa");
        (await kit.MembersAsync(ana)).Should().BeEquivalentTo([ana.UserId, bia.UserId]);
        (await PendingAsync(kit, ana)).Should().Equal(id);
    }

    [Fact]
    public async Task FormerOwner_AfterTheTransfer_NoLongerManagesMembersOrInvites()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var (ana, bia, caio) = (await kit.PersonAsync("Ana"), await kit.PersonAsync("Bia"), await kit.PersonAsync("Caio"));
        await kit.CreateAsync(ana);
        await kit.JoinAsync(ana, bia);
        await kit.JoinAsync(ana, caio);
        var (id, _) = await kit.InviteAsync(ana);
        (await kit.StatusAsync("POST", "/owner", ana, new { userId = bia.UserId })).Should().Be(204);

        (await kit.StatusAsync("POST", $"/members/{caio.UserId}/remove", ana)).Should().Be(403);
        (await kit.StatusAsync("POST", "/invites", ana)).Should().Be(403);
        (await kit.StatusAsync("POST", $"/invites/{id}/revoke", ana)).Should().Be(403, "even for an invite it created");

        (await PendingAsync(kit, bia)).Should().Equal(id);
        (await kit.StatusAsync("POST", $"/invites/{id}/revoke", bia)).Should().Be(204);
        (await kit.StatusAsync("POST", $"/members/{caio.UserId}/remove", bia)).Should().Be(204);
        (await kit.MembersAsync(bia)).Should().BeEquivalentTo([ana.UserId, bia.UserId]);
    }

    [Fact]
    public async Task Accept_ByTheOwnerOrAMemberOfTheSameHousehold_Returns409_AndKeepsInviteAndMembership()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var (ana, bia, caio) = (await kit.PersonAsync("Ana"), await kit.PersonAsync("Bia"), await kit.PersonAsync("Caio"));
        await kit.CreateAsync(ana);
        await kit.JoinAsync(ana, bia);
        var (id, token) = await kit.InviteAsync(ana);
        var before = (await kit.OkAsync("GET", "", ana)).GetRawText();
        kit.App.Time.Advance(TimeSpan.FromMinutes(1));

        foreach (var member in new[] { ana, bia })
        {
            using var response = await kit.SendAsync("POST", "/invites/accept", member, new { token });
            ((int)response.StatusCode).Should().Be(409);
            (await IdentityApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("household-already-in");
        }

        (await kit.OkAsync("GET", "", ana)).GetRawText().Should().Be(before, "role and joining date stay the same");
        var invite = await InviteRowAsync(kit, id);
        invite.UsedAt.Should().BeNull();
        invite.UsedBy.Should().BeNull();
        (await kit.AcceptAsync(caio, token)).Should().Be(200, "a refusal does not spend the invite");
    }

    private static async Task<IReadOnlyList<Guid>> PendingAsync(HouseholdKit kit, Person owner) =>
        [.. (await kit.OkAsync("GET", "/invites", owner)).EnumerateArray().Select(i => i.GetProperty("id").GetGuid())];

    private static async Task<HouseholdInvite> InviteRowAsync(HouseholdKit kit, Guid id)
    {
        await using var db = kit.App.Db();
        return await db.HouseholdInvites.AsNoTracking().SingleAsync(i => i.Id == id, Ct);
    }
}
