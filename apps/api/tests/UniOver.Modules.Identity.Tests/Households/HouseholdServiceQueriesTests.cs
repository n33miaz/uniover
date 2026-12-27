using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Features.Households;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.Modules.Identity.Tests.Households;

public sealed class HouseholdServiceQueriesTests : IDisposable
{
    private static readonly DateTimeOffset Now = new(2026, 12, 27, 12, 0, 0, TimeSpan.Zero);

    private readonly IdentityDbContext _db = new(
        new DbContextOptionsBuilder<IdentityDbContext>().UseInMemoryDatabase(Guid.NewGuid().ToString("N")).Options);

    public void Dispose() => _db.Dispose();

    [Fact]
    public async Task Pending_ReturnsOnlyUnusedUnrevokedUnexpiredInvitesOfTheHousehold()
    {
        var householdId = Guid.NewGuid();
        var pending = AddInvite(householdId, Now.AddTicks(1));
        AddInvite(householdId, Now);
        AddInvite(Guid.NewGuid(), Now.AddHours(1));
        var used = AddInvite(householdId, Now.AddHours(1));
        _db.Entry(used).Property(i => i.UsedAt).CurrentValue = Now;
        var revoked = AddInvite(householdId, Now.AddHours(1));
        _db.Entry(revoked).Property(i => i.RevokedAt).CurrentValue = Now;
        await _db.SaveChangesAsync(TestContext.Current.CancellationToken);

        var found = await HouseholdServiceQueries.Pending(_db, householdId, Now).ToListAsync(TestContext.Current.CancellationToken);

        found.Should().ContainSingle().Which.Id.Should().Be(pending.Id);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Membership_CountsOnlyUntilItIsRemoved(bool removed)
    {
        var ct = TestContext.Current.CancellationToken;
        var member = HouseholdMember.Create(Guid.NewGuid(), Guid.NewGuid(), invitedBy: null, Now);
        if (removed)
        {
            member.Remove(Now);
        }

        _db.HouseholdMembers.Add(member);
        await _db.SaveChangesAsync(ct);

        (await HouseholdServiceQueries.IsInHouseholdAsync(_db, member.UserId, ct)).Should().Be(!removed);
        (await HouseholdServiceQueries.ActiveMemberAsync(_db, member.HouseholdId, member.UserId, ct)).Should().Be(removed ? null : member);
        (await HouseholdServiceQueries.ActiveMemberAsync(_db, Guid.NewGuid(), member.UserId, ct)).Should().BeNull();
        (await HouseholdServiceQueries.IsInHouseholdAsync(_db, Guid.NewGuid(), ct)).Should().BeFalse();
    }

    private HouseholdInvite AddInvite(Guid householdId, DateTimeOffset expiresAt)
    {
        var invite = HouseholdInvite.Create(householdId, Guid.NewGuid().ToByteArray(), Guid.NewGuid(), Now.AddDays(-1), expiresAt - Now.AddDays(-1));
        _db.HouseholdInvites.Add(invite);
        return invite;
    }
}
