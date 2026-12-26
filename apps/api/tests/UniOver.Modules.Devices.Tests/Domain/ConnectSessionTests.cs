using AwesomeAssertions;
using UniOver.Modules.Devices.Domain;

namespace UniOver.Modules.Devices.Tests.Domain;

public class ConnectSessionTests
{
    private static readonly DateTimeOffset _now = new(2030, 1, 15, 12, 0, 0, TimeSpan.Zero);
    private static readonly Guid _userId = new("11111111-1111-1111-1111-111111111111");
    private static readonly TimeSpan _validity = TimeSpan.FromMinutes(30);

    private static ConnectSession Create(string? ip = "203.0.113.7", bool guest = false, TimeSpan? validFor = null) =>
        ConnectSession.Create(_userId, guest, ip, _now, validFor ?? _validity);

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void Create_KeepsTheOwnerAndTheAddress(bool guest)
    {
        var session = Create(guest: guest);

        session.Id.Should().NotBe(Guid.Empty);
        session.UserId.Should().Be(_userId);
        session.Guest.Should().Be(guest);
        session.Ip.Should().Be("203.0.113.7");
    }

    [Fact]
    public void Create_GivesEachSessionItsOwnId()
    {
        Create().Id.Should().NotBe(Create().Id);
    }

    [Fact]
    public void Create_StartsWithoutATicketOrALinkedComputer()
    {
        var session = Create();

        session.TicketHash.Should().BeNull();
        session.TicketExpiresAt.Should().BeNull();
        session.LinkedAt.Should().BeNull();
        session.AgentId.Should().BeNull();
    }

    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    [InlineData(TimeSpan.TicksPerDay)]
    public void Create_ExpiresExactlyAfterTheValidity(long validForTicks)
    {
        var session = Create(validFor: TimeSpan.FromTicks(validForTicks));

        session.CreatedAt.Should().Be(_now);
        session.ExpiresAt.Should().Be(_now.AddTicks(validForTicks));
    }

    [Fact]
    public void Create_AcceptsAMissingAddress()
    {
        Create(ip: null).Ip.Should().BeNull();
    }

    [Theory]
    [InlineData(AuditText.IpMax - 1, AuditText.IpMax - 1)]
    [InlineData(AuditText.IpMax, AuditText.IpMax)]
    [InlineData(AuditText.IpMax + 1, AuditText.IpMax)]
    public void Create_CutsTheAddressToTheColumnSize(int length, int kept)
    {
        var ip = new string('a', length);

        Create(ip: ip).Ip.Should().Be(ip[..kept]);
    }

    [Theory]
    [InlineData("203.0.113.7", "203.0.113.7")]
    [InlineData("::ffff:203.0.113.7", "203.0.113.7")]
    [InlineData("203.0.113.7", "::ffff:203.0.113.7")]
    [InlineData("2001:db8:1:2::1", "2001:db8:1:2:ffff:ffff:ffff:ffff")]
    public void SameNetwork_IsTrueForTheSameHome(string left, string right)
    {
        ConnectSession.SameNetwork(left, right).Should().BeTrue();
    }

    [Theory]
    [InlineData("203.0.113.7", "203.0.113.8")]
    [InlineData("2001:db8:1:2::1", "2001:db8:1:3::1")]
    [InlineData("203.0.113.7", "2001:db8:1:2::1")]
    public void SameNetwork_IsFalseForDifferentNetworks(string left, string right)
    {
        ConnectSession.SameNetwork(left, right).Should().BeFalse();
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("not-an-address")]
    [InlineData("203.0.113.256")]
    public void SameNetwork_IsFalseWhenEitherAddressIsUnusable(string? unusable)
    {
        ConnectSession.SameNetwork(unusable, "203.0.113.7").Should().BeFalse();
        ConnectSession.SameNetwork("203.0.113.7", unusable).Should().BeFalse();
        ConnectSession.SameNetwork(unusable, unusable).Should().BeFalse();
    }
}
