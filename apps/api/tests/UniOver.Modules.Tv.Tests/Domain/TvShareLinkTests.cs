using AwesomeAssertions;
using UniOver.Modules.Tv.Domain;

namespace UniOver.Modules.Tv.Tests.Domain;

public class TvShareLinkTests
{
    private static readonly DateTimeOffset Now = new(2026, 3, 10, 12, 0, 0, TimeSpan.Zero);

    private static TvShareLink Create(DateTimeOffset now, TimeSpan lifetime) =>
        TvShareLink.Create(Guid.NewGuid(), Guid.NewGuid(), [1, 2, 3], now, lifetime);

    [Fact]
    public void Create_KeepsTheTvTheCreatorAndTheHash()
    {
        var tvId = Guid.NewGuid();
        var createdBy = Guid.NewGuid();
        byte[] hash = [1, 2, 3];

        var link = TvShareLink.Create(tvId, createdBy, hash, Now, TimeSpan.FromHours(1));

        link.TvId.Should().Be(tvId);
        link.CreatedBy.Should().Be(createdBy);
        link.SecretHash.Should().Equal(hash);
    }

    [Fact]
    public void Create_StartsUnusedAndNotRevoked()
    {
        var link = Create(Now, TimeSpan.FromHours(1));

        link.UsedAt.Should().BeNull();
        link.UsedBy.Should().BeNull();
        link.RevokedAt.Should().BeNull();
    }

    [Fact]
    public void Create_GivesEachLinkItsOwnVersion7Id()
    {
        var first = Create(Now, TimeSpan.FromHours(1));
        var second = Create(Now, TimeSpan.FromHours(1));

        first.Id.Should().NotBe(second.Id);
        first.Id.Version.Should().Be(7);
        second.Id.Version.Should().Be(7);
    }

    [Theory]
    [InlineData(1L)]
    [InlineData(TimeSpan.TicksPerHour)]
    [InlineData(30 * TimeSpan.TicksPerDay)]
    public void Create_ExpiresOneLifetimeAfterTheCreation(long lifetimeTicks)
    {
        var lifetime = TimeSpan.FromTicks(lifetimeTicks);

        var link = Create(Now, lifetime);

        link.CreatedAt.Should().Be(Now);
        link.ExpiresAt.Should().Be(Now + lifetime);
    }

    // The factory does not judge the lifetime: whoever calls it chooses one that makes sense.
    [Theory]
    [InlineData(0L)]
    [InlineData(-TimeSpan.TicksPerMinute)]
    public void Create_TakesALifetimeThatIsNotPositiveAsGiven(long lifetimeTicks)
    {
        var link = Create(Now, TimeSpan.FromTicks(lifetimeTicks));

        link.ExpiresAt.Should().Be(Now.AddTicks(lifetimeTicks));
    }

    [Fact]
    public void Create_ALifetimeThatEndsAtTheLastInstant_IsAccepted()
    {
        var link = Create(Now, DateTimeOffset.MaxValue - Now);

        link.ExpiresAt.Should().Be(DateTimeOffset.MaxValue);
    }

    [Fact]
    public void Create_ALifetimeThatPassesTheLastInstant_IsRefused()
    {
        var act = () => Create(Now, DateTimeOffset.MaxValue - Now + TimeSpan.FromTicks(1));

        act.Should().Throw<ArgumentOutOfRangeException>();
    }
}
