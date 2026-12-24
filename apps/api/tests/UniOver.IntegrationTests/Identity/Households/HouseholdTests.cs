using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Messaging;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Identity.Households;

/// <summary>A household from end to end: create, invite, join, leave, hand over and delete.</summary>
[Collection(PostgresGroup.Name)]
public sealed class HouseholdTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Create_ByAnAccount_MakesTheCallerTheOwner()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var ana = await kit.PersonAsync("Ana");

        (await kit.StatusAsync("GET", "", ana)).Should().Be(204, "there is no household yet");
        await kit.CreateAsync(ana, "  Casa   da Praia ");
        var household = await kit.OkAsync("GET", "", ana);

        household.GetProperty("name").GetString().Should().Be("Casa da Praia");
        household.GetProperty("role").GetString().Should().Be("owner");
        var member = household.GetProperty("members").EnumerateArray().Should().ContainSingle().Subject;
        member.GetProperty("userId").GetGuid().Should().Be(ana.UserId);
        member.GetProperty("isOwner").GetBoolean().Should().BeTrue();
    }

    [Theory]
    [InlineData(null)]
    [InlineData("   ")]
    [InlineData("12345678901234567890123456789012345678901")]
    public async Task Create_WithAnInvalidName_Returns400(string? name)
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);

        (await kit.StatusAsync("POST", "", await kit.PersonAsync("Ana"), new { name })).Should().Be(400);
    }

    [Fact]
    public async Task Create_ASecondHousehold_Returns409()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var ana = await kit.PersonAsync("Ana");
        await kit.CreateAsync(ana);

        (await kit.StatusAsync("POST", "", ana, new { name = "Outra" })).Should().Be(409);
    }

    [Fact]
    public async Task CreateAndAccept_ByAGuest_WhenGuestsAreNotAllowed_Return403_AndKeepTheInvite()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres, ("Modules:Identity:Households:AllowGuests", "false"));
        var ana = await kit.PersonAsync("Ana");
        await kit.CreateAsync(ana);
        var (_, token) = await kit.InviteAsync(ana);
        var guest = await kit.GuestAsync();

        (await kit.StatusAsync("POST", "", guest, new { name = "Casa" })).Should().Be(403);
        (await kit.StatusAsync("POST", "/invites/preview", guest, new { token })).Should().Be(403);
        (await kit.AcceptAsync(guest, token)).Should().Be(403);
        (await kit.AcceptAsync(guest, "unknown")).Should().Be(403, "a guest learns nothing about the token");
        (await kit.AcceptAsync(await kit.PersonAsync("Bia"), token)).Should().Be(200);
    }

    [Theory]
    [InlineData("PUT", "", HouseholdKit.ManageAction)]
    [InlineData("DELETE", "", HouseholdKit.ManageAction)]
    [InlineData("POST", "/invites", HouseholdKit.InviteAction)]
    [InlineData("POST", "/members/{id}/remove", HouseholdKit.ManageAction)]
    [InlineData("POST", "/owner", HouseholdKit.ManageAction)]
    public async Task OwnerAction_WithoutConfirmation_AsksForStepUp(string method, string path, string action)
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var ana = await kit.PersonAsync("Ana", confirmed: false);
        await kit.CreateAsync(ana);

        using var response = await kit.SendAsync(
            method, path.Replace("{id}", $"{Guid.NewGuid()}", StringComparison.Ordinal), ana, new { name = "X", userId = Guid.NewGuid() });

        ((int)response.StatusCode).Should().Be(403);
        (await PasskeyApp.JsonAsync(response)).GetProperty("action").GetString().Should().Be(action);
    }

    [Fact]
    public async Task Accept_AToken_WorksOnce_AndShowsOnlyDisplayNames()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var (ana, bia, caio) = (await kit.PersonAsync("Ana"), await kit.PersonAsync("Bia"), await kit.PersonAsync("Caio"));
        await kit.CreateAsync(ana);
        var (_, token) = await kit.InviteAsync(ana);

        (await kit.AcceptAsync(bia, token)).Should().Be(200);
        (await kit.AcceptAsync(caio, token)).Should().Be(410);

        (await kit.MembersAsync(ana)).Should().BeEquivalentTo([ana.UserId, bia.UserId]);
        var seen = await kit.OkAsync("GET", "", bia);
        seen.GetProperty("role").GetString().Should().Be("member");
        seen.GetRawText().Should().NotContain("@");
    }

    [Fact]
    public async Task Accept_TheSameTokenAtTheSameTime_LetsOnePersonIn()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var (ana, bia, caio) = (await kit.PersonAsync("Ana"), await kit.PersonAsync("Bia"), await kit.PersonAsync("Caio"));
        await kit.CreateAsync(ana);
        var (_, token) = await kit.InviteAsync(ana);

        (await Task.WhenAll(kit.AcceptAsync(bia, token), kit.AcceptAsync(caio, token))).Should().BeEquivalentTo([200, 410]);
        (await kit.MembersAsync(ana)).Should().HaveCount(2);
    }

    [Fact]
    public async Task Accept_ExpiredRevokedUsedAndUnknownTokens_AnswerTheSame()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var (ana, bia, caio) = (await kit.PersonAsync("Ana"), await kit.PersonAsync("Bia"), await kit.PersonAsync("Caio"));
        await kit.CreateAsync(ana);
        var used = await kit.InviteAsync(ana);
        (await kit.AcceptAsync(bia, used.Token)).Should().Be(200);
        var revoked = await kit.InviteAsync(ana);
        (await kit.StatusAsync("POST", $"/invites/{revoked.Id}/revoke", ana)).Should().Be(204);
        var expired = await kit.InviteAsync(ana);
        await using (var db = kit.App.Db())
        {
            await db.Database.ExecuteSqlAsync(
                $"UPDATE identity.household_invites SET expires_at = {kit.App.Time.GetUtcNow()} WHERE id = {expired.Id}", Ct);
        }

        var answers = new List<string>();
        foreach (var token in new[] { used.Token, revoked.Token, expired.Token, new string('A', 43), "short" })
        {
            using var response = await kit.SendAsync("POST", "/invites/accept", caio, new { token });
            var body = await PasskeyApp.JsonAsync(response);
            answers.Add($"{(int)response.StatusCode} {body.GetProperty("type")} {body.GetProperty("title")}");
        }

        answers.Distinct().Should().ContainSingle().Which.Should().StartWith("410 ")
            .And.EndWith("Este convite não vale mais. Peça outro a quem te convidou.");
    }

    [Fact]
    public async Task Invite_LastsOneDay_AndOnlyItsHashIsStored()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var ana = await kit.PersonAsync("Ana");
        await kit.CreateAsync(ana);
        var created = await kit.OkAsync("POST", "/invites", ana);
        var pending = await kit.OkAsync("GET", "/invites", ana);

        created.GetProperty("expiresAt").GetDateTimeOffset().Should().Be(kit.App.Time.GetUtcNow().AddHours(24));
        pending.EnumerateArray().Should().ContainSingle();
        pending.GetRawText().Should().NotContain(created.GetProperty("token").GetString());
        await using var db = kit.App.Db();
        var stored = await db.Database.SqlQuery<byte[]>($"SELECT token_hash AS \"Value\" FROM identity.household_invites").SingleAsync(Ct);
        stored.Should().Equal(UniOver.Modules.Identity.Security.SecretTokens.Hash(created.GetProperty("token").GetString()));
    }

    [Fact]
    public async Task Accept_WithoutASession_Returns401()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);

        (await kit.AcceptAsync(null, new string('A', 43))).Should().Be(401);
    }

    [Fact]
    public async Task Accept_WhenFullOrAlreadyInAnotherHousehold_Returns409_AndKeepsTheInvite()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres, ("Modules:Identity:Households:MaxMembers", "2"));
        var (ana, bia, caio) = (await kit.PersonAsync("Ana"), await kit.PersonAsync("Bia"), await kit.PersonAsync("Caio"));
        await kit.CreateAsync(ana);
        await kit.CreateAsync(caio);
        var (_, token) = await kit.InviteAsync(ana);

        (await kit.AcceptAsync(caio, token)).Should().Be(409, "one household per account");
        await kit.JoinAsync(ana, bia);
        (await kit.StatusAsync("DELETE", "", caio)).Should().Be(204);
        (await kit.AcceptAsync(caio, token)).Should().Be(409, "the household is full");
        (await kit.StatusAsync("POST", "/leave", bia)).Should().Be(204);
        (await kit.AcceptAsync(caio, token)).Should().Be(200, "a refusal does not spend the invite");
    }

    [Fact]
    public async Task Invite_BeyondThePendingLimit_Returns409_UntilOneIsRevoked()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres, ("Modules:Identity:Households:MaxPendingInvites", "1"));
        var ana = await kit.PersonAsync("Ana");
        await kit.CreateAsync(ana);
        var (id, _) = await kit.InviteAsync(ana);

        (await kit.StatusAsync("POST", "/invites", ana)).Should().Be(409);
        (await kit.StatusAsync("POST", $"/invites/{id}/revoke", ana)).Should().Be(204);
        (await kit.StatusAsync("POST", "/invites", ana)).Should().Be(200);
    }

    [Fact]
    public async Task OwnerActions_ByAMember_Return403_AndChangeNothing()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var (ana, bia) = (await kit.PersonAsync("Ana"), await kit.PersonAsync("Bia"));
        await kit.CreateAsync(ana);
        await kit.JoinAsync(ana, bia);
        var (id, _) = await kit.InviteAsync(ana);

        foreach (var (method, path) in new[]
        {
            ("PUT", ""), ("DELETE", ""), ("POST", "/invites"), ("GET", "/invites"), ("POST", $"/invites/{id}/revoke"),
            ("POST", $"/members/{ana.UserId}/remove"), ("POST", "/owner"),
        })
        {
            (await kit.StatusAsync(method, path, bia, method == "GET" ? null : new { name = "X", userId = bia.UserId }))
                .Should().Be(403, $"{method} {path}");
        }

        var household = await kit.OkAsync("GET", "", ana);
        household.GetProperty("name").GetString().Should().Be("Casa");
        household.GetProperty("role").GetString().Should().Be("owner");
    }

    [Fact]
    public async Task Owner_CannotLeave_UntilOwnershipIsTransferred()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var (ana, bia) = (await kit.PersonAsync("Ana"), await kit.PersonAsync("Bia"));
        await kit.CreateAsync(ana);
        await kit.JoinAsync(ana, bia);

        (await kit.StatusAsync("POST", "/leave", ana)).Should().Be(409);
        (await kit.StatusAsync("POST", $"/members/{ana.UserId}/remove", ana)).Should().Be(409);
        (await kit.StatusAsync("POST", "/owner", ana, new { userId = bia.UserId })).Should().Be(204);
        (await kit.OkAsync("GET", "", bia)).GetProperty("role").GetString().Should().Be("owner");
        (await kit.StatusAsync("POST", "/leave", ana)).Should().Be(204);
        (await kit.MembersAsync(bia)).Should().Equal(bia.UserId);
        kit.App.Time.Advance(TimeSpan.FromSeconds(1));
        await kit.JoinAsync(bia, ana);
        (await kit.MembersAsync(bia)).Should().HaveCount(2, "who left may be invited again");
    }

    [Fact]
    public async Task IdsOfAnotherHousehold_Return404()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var (ana, bia, caio) = (await kit.PersonAsync("Ana"), await kit.PersonAsync("Bia"), await kit.PersonAsync("Caio"));
        await kit.CreateAsync(ana);
        await kit.CreateAsync(bia);
        await kit.JoinAsync(bia, caio);
        var (invite, token) = await kit.InviteAsync(bia);

        (await kit.StatusAsync("POST", $"/invites/{invite}/revoke", ana)).Should().Be(404);
        (await kit.StatusAsync("POST", $"/members/{caio.UserId}/remove", ana)).Should().Be(404);
        (await kit.StatusAsync("POST", "/owner", ana, new { userId = caio.UserId })).Should().Be(404);
        (await kit.AcceptAsync(await kit.PersonAsync("Davi"), token)).Should().Be(200, "the invite was not touched");
    }

    [Fact]
    public async Task Accept_BeyondTheLimitPerAddress_Returns429()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var ana = await kit.PersonAsync("Ana");
        for (var i = 0; i < 10; i++)
        {
            (await kit.AcceptAsync(ana, "unknown")).Should().Be(410);
        }

        (await kit.AcceptAsync(ana, "unknown")).Should().Be(429);
    }

    [Fact]
    public async Task EveryChange_WritesItsAuditLine_WithoutTokenNameOrEmail_AndTellsWhoLeft()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var (ana, bia, caio) = (await kit.PersonAsync("Ana"), await kit.PersonAsync("Bia"), await kit.PersonAsync("Caio"));
        await kit.CreateAsync(ana);
        (await kit.StatusAsync("PUT", "", ana, new { name = "Sobrado" })).Should().Be(204);
        var revoked = await kit.InviteAsync(ana);
        (await kit.StatusAsync("POST", $"/invites/{revoked.Id}/revoke", ana)).Should().Be(204);
        await kit.JoinAsync(ana, bia);
        await kit.JoinAsync(ana, caio);
        (await kit.StatusAsync("POST", $"/members/{caio.UserId}/remove", ana)).Should().Be(204);
        (await kit.StatusAsync("GET", "", caio)).Should().Be(204);
        (await kit.StatusAsync("POST", "/owner", ana, new { userId = bia.UserId })).Should().Be(204);
        (await kit.StatusAsync("POST", "/leave", ana)).Should().Be(204);
        var pending = await kit.InviteAsync(bia);
        (await kit.StatusAsync("DELETE", "", bia)).Should().Be(204);
        (await kit.AcceptAsync(caio, pending.Token)).Should().Be(410, "the invites end with the household");

        await using var db = kit.App.Db();
        var lines = await db.LoginAudit.Where(a => a.Event.StartsWith("household_")).ToListAsync(Ct);
        lines.Select(l => l.Event).Distinct().Should().BeEquivalentTo(
            "household_created", "household_renamed", "household_deleted", "household_invite_created", "household_invite_revoked",
            "household_invite_accepted", "household_member_removed", "household_member_left", "household_owner_transferred");
        var details = string.Join(' ', lines.Select(l => l.Detail));
        details.Should().NotContainAny(revoked.Token, pending.Token, "Sobrado", "Casa", "@");
        lines.Single(l => l.Event == "household_member_removed").Detail.Should().StartWith($"{caio.UserId:N}|");

        var sent = await db.Set<OutboxMessage>().Where(m => m.Type.StartsWith("identity.household")).ToListAsync(Ct);
        sent.Where(m => m.Type == "identity.household-member-removed.v1")
            .Select(m => JsonDocument.Parse(m.Payload).RootElement.GetProperty("userId").GetGuid())
            .Should().Equal(caio.UserId, ana.UserId, bia.UserId);
        sent.Should().ContainSingle(m => m.Type == "identity.household-deleted.v1");
    }
}
