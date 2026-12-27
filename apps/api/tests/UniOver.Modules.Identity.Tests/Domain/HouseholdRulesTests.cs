using AwesomeAssertions;
using UniOver.Modules.Identity.Domain;

namespace UniOver.Modules.Identity.Tests.Domain;

public class HouseholdRulesTests
{
    private static readonly DateTimeOffset Now = new(2026, 10, 19, 12, 0, 0, TimeSpan.Zero);

    [Fact]
    public void Create_RecordsNameOwnerAndTime()
    {
        var owner = Guid.NewGuid();

        var household = Household.Create("Home", owner, Now);

        household.Id.Should().NotBeEmpty();
        household.Name.Should().Be("Home");
        household.OwnerUserId.Should().Be(owner);
        household.CreatedAt.Should().Be(Now);
        household.DeletedAt.Should().BeNull();
    }

    [Fact]
    public void NormalizeName_TrimsAndCollapsesSpaces()
    {
        var result = Household.NormalizeName("  Our \u00A0  home  ");

        result.Value.Should().Be("Our home");
        result.Error.Should().BeNull();
    }

    [Theory]
    [InlineData("a")]
    [InlineData("\U0001F3E0")] // two UTF-16 units, one code point
    public void NormalizeName_AcceptsUpToTheLimitInCodePoints(string unit)
    {
        var name = string.Concat(Enumerable.Repeat(unit, Household.NameMaxLength));

        var result = Household.NormalizeName(name);

        result.Value.Should().Be(name);
        result.Error.Should().BeNull();
    }

    [Theory]
    [InlineData("a", Household.NameMaxLength + 1)]
    [InlineData("\U0001F3E0", Household.NameMaxLength + 1)]
    [InlineData("a", DisplayNameRules.MaxLength + 1)]
    public void NormalizeName_RefusesNamesOverTheLimit(string unit, int codePoints)
    {
        var result = Household.NormalizeName(string.Concat(Enumerable.Repeat(unit, codePoints)));

        result.Value.Should().BeNull();
        result.Error.Should().Be(DisplayNameError.TooLong);
    }

    [Fact]
    public void NormalizeName_AppliesTheLimitAfterTrimming()
    {
        var name = new string('a', Household.NameMaxLength);

        Household.NormalizeName($"   {name}   ").Value.Should().Be(name);
    }

    [Theory]
    [InlineData(null, DisplayNameError.Empty)]
    [InlineData("", DisplayNameError.Empty)]
    [InlineData("   ", DisplayNameError.Empty)]
    [InlineData("...", DisplayNameError.Empty)]
    [InlineData("Ho\nme", DisplayNameError.InvalidCharacters)]
    [InlineData("Ho\u202Eme", DisplayNameError.InvalidCharacters)]
    public void NormalizeName_RefusesWhatADisplayNameRefuses(string? raw, DisplayNameError expected)
    {
        var result = Household.NormalizeName(raw);

        result.Value.Should().BeNull();
        result.Error.Should().Be(expected);
    }

    [Fact]
    public void Rename_ChangesOnlyTheName()
    {
        var owner = Guid.NewGuid();
        var household = Household.Create("Home", owner, Now);
        var id = household.Id;

        household.Rename("Beach house");

        household.Name.Should().Be("Beach house");
        household.OwnerUserId.Should().Be(owner);
        household.Id.Should().Be(id);
        household.CreatedAt.Should().Be(Now);
        household.DeletedAt.Should().BeNull();
    }

    [Fact]
    public void Delete_KeepsTheFirstDeletionTime()
    {
        var household = Household.Create("Home", Guid.NewGuid(), Now);

        household.Delete(Now.AddDays(1));
        household.Delete(Now.AddDays(2));

        household.DeletedAt.Should().Be(Now.AddDays(1));
    }

    [Fact]
    public void Member_ForTheCreator_HasNoInviter()
    {
        var householdId = Guid.NewGuid();
        var userId = Guid.NewGuid();

        var member = HouseholdMember.Create(householdId, userId, null, Now);

        member.HouseholdId.Should().Be(householdId);
        member.UserId.Should().Be(userId);
        member.InvitedBy.Should().BeNull();
        member.JoinedAt.Should().Be(Now);
        member.RemovedAt.Should().BeNull();
    }

    [Fact]
    public void Member_Remove_KeepsTheFirstRemovalTime()
    {
        var member = HouseholdMember.Create(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Now);

        member.Remove(Now.AddDays(1));
        member.Remove(Now.AddDays(2));

        member.RemovedAt.Should().Be(Now.AddDays(1));
    }

    [Fact]
    public void Member_Rejoin_ReactivatesTheSameMembership()
    {
        var householdId = Guid.NewGuid();
        var userId = Guid.NewGuid();
        var newInviter = Guid.NewGuid();
        var member = HouseholdMember.Create(householdId, userId, Guid.NewGuid(), Now);
        member.Remove(Now.AddDays(1));

        member.Rejoin(newInviter, Now.AddDays(2));

        member.HouseholdId.Should().Be(householdId);
        member.UserId.Should().Be(userId);
        member.InvitedBy.Should().Be(newInviter);
        member.JoinedAt.Should().Be(Now.AddDays(2));
        member.RemovedAt.Should().BeNull();

        member.Remove(Now.AddDays(3));

        member.RemovedAt.Should().Be(Now.AddDays(3));
    }

    [Fact]
    public void Invite_Create_ExpiresAfterTheValidity_AndStartsUnused()
    {
        var householdId = Guid.NewGuid();
        var createdBy = Guid.NewGuid();
        byte[] tokenHash = [1, 2, 3];

        var invite = HouseholdInvite.Create(householdId, tokenHash, createdBy, Now, TimeSpan.FromHours(48));

        invite.Id.Should().NotBeEmpty();
        invite.HouseholdId.Should().Be(householdId);
        invite.TokenHash.Should().Equal(tokenHash);
        invite.CreatedBy.Should().Be(createdBy);
        invite.CreatedAt.Should().Be(Now);
        invite.ExpiresAt.Should().Be(Now.AddHours(48));
        invite.UsedAt.Should().BeNull();
        invite.UsedBy.Should().BeNull();
        invite.RevokedAt.Should().BeNull();
    }

    [Fact]
    public void Invite_WithAFixedEnd_ExpiresWithIt()
    {
        HouseholdInvite Create(DateTimeOffset until) => HouseholdInvite.Create(
            Guid.NewGuid(), [1], Guid.NewGuid(), Now, TimeSpan.FromHours(48), HouseholdKinds.Guest, "weekend", until);

        Create(Now.AddHours(5)).ExpiresAt.Should().Be(Now.AddHours(5));
        Create(Now.AddDays(5)).ExpiresAt.Should().Be(Now.AddHours(48));
    }
}
