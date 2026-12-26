using AwesomeAssertions;
using UniOver.Modules.Devices.Domain;

namespace UniOver.Modules.Devices.Tests.Domain;

public class PcShareLinkTests
{
    private static readonly Guid Pc = Guid.NewGuid();
    private static readonly Guid Owner = Guid.NewGuid();
    private static readonly byte[] Hash = [1, 2, 3, 4];
    private static readonly DateTimeOffset Now = new(2026, 1, 1, 12, 0, 0, TimeSpan.Zero);
    private static readonly TimeSpan Lifetime = TimeSpan.FromHours(24);

    private static PcShareLink Create(PcMemberScopes scopes = PcMemberScopes.Control, TimeSpan? lifetime = null) =>
        PcShareLink.Create(Pc, Owner, scopes, Hash, Now, lifetime ?? Lifetime);

    [Fact]
    public void A_new_link_records_the_pc_the_creator_and_the_secret_hash()
    {
        var link = Create();

        link.AgentId.Should().Be(Pc);
        link.CreatedBy.Should().Be(Owner);
        link.SecretHash.Should().Equal(1, 2, 3, 4);
    }

    [Fact]
    public void A_new_link_is_neither_used_nor_revoked()
    {
        var link = Create();

        link.UsedAt.Should().BeNull();
        link.UsedBy.Should().BeNull();
        link.RevokedAt.Should().BeNull();
    }

    [Theory]
    [InlineData(PcMemberScopes.None, PcMemberScopes.Control)]
    [InlineData(PcMemberScopes.Control, PcMemberScopes.Control)]
    [InlineData(PcMemberScopes.Screen, PcMemberScopes.Control | PcMemberScopes.Screen)]
    [InlineData(PcMemberScopes.Power, PcMemberScopes.Control | PcMemberScopes.Power)]
    [InlineData(PcMemberScopes.All, PcMemberScopes.All)]
    public void A_link_always_grants_control_besides_the_requested_scopes(PcMemberScopes requested, PcMemberScopes granted)
    {
        Create(requested).Scopes.Should().Be(granted);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    [InlineData(86_400)]
    public void A_link_expires_one_lifetime_after_its_creation(int seconds)
    {
        var lifetime = TimeSpan.FromSeconds(seconds);

        var link = Create(lifetime: lifetime);

        link.CreatedAt.Should().Be(Now);
        link.ExpiresAt.Should().Be(Now + lifetime);
    }

    [Fact]
    public void Each_link_gets_its_own_time_ordered_id()
    {
        var first = Create();
        var second = Create();

        first.Id.Should().NotBe(second.Id);
        first.Id.Version.Should().Be(7);
        second.Id.Version.Should().Be(7);
    }
}
