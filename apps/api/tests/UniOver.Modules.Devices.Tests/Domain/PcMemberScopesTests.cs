using AwesomeAssertions;
using UniOver.Modules.Devices.Domain;

namespace UniOver.Modules.Devices.Tests.Domain;

public class PcMemberScopesTests
{
    private static readonly Guid Pc = Guid.NewGuid();
    private static readonly Guid Account = Guid.NewGuid();
    private static readonly Guid FirstOwner = Guid.NewGuid();
    private static readonly Guid NextOwner = Guid.NewGuid();
    private static readonly DateTimeOffset Start = new(2026, 1, 1, 12, 0, 0, TimeSpan.Zero);

    [Theory]
    [InlineData(PcMemberScopes.None, "")]
    [InlineData(PcMemberScopes.Control, "control")]
    [InlineData(PcMemberScopes.Screen, "screen")]
    [InlineData(PcMemberScopes.Power | PcMemberScopes.Control, "control,power")]
    [InlineData(PcMemberScopes.All, "control,screen,power")]
    [InlineData((PcMemberScopes)8, "")]
    [InlineData((PcMemberScopes)10, "screen")]
    public void ToWire_NamesOnlyTheKnownScopes_InAFixedOrder(PcMemberScopes scopes, string expected) =>
        string.Join(',', PcMemberScopeNames.ToWire(scopes)).Should().Be(expected);

    [Fact]
    public void Parse_AMissingList_IsRefused() => PcMemberScopeNames.Parse(null).Should().BeNull();

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData(" screen")]
    [InlineData("all")]
    [InlineData("none")]
    [InlineData("2")]
    public void Parse_ANameThatIsNotAScope_RefusesTheWholeList(string? name) =>
        PcMemberScopeNames.Parse(["power", name]).Should().BeNull();

    [Fact]
    public void Parse_RepeatedNames_CountOnce() =>
        PcMemberScopeNames.Parse(["screen", "screen", "control"]).Should().Be(PcMemberScopes.Control | PcMemberScopes.Screen);

    [Fact]
    public void Create_StartsAnActiveMember_ThatAlwaysHasTheControl()
    {
        var member = PcMember.Create(Pc, Account, PcMemberScopes.None, FirstOwner, Start);

        member.AgentId.Should().Be(Pc);
        member.UserId.Should().Be(Account);
        member.Scopes.Should().Be(PcMemberScopes.Control);
        member.GrantedBy.Should().Be(FirstOwner);
        member.AddedAt.Should().Be(Start);
        member.LastUsedAt.Should().BeNull();
        member.RemovedAt.Should().BeNull();
        member.LastRemovedAt.Should().BeNull();
    }

    [Theory]
    [InlineData(PcMemberScopes.None, PcMemberScopes.Control)]
    [InlineData(PcMemberScopes.Screen, PcMemberScopes.Control | PcMemberScopes.Screen)]
    [InlineData(PcMemberScopes.All, PcMemberScopes.All)]
    public void Change_ReplacesTheScopes_AndKeepsTheControl(PcMemberScopes asked, PcMemberScopes expected)
    {
        var member = PcMember.Create(Pc, Account, PcMemberScopes.Power, FirstOwner, Start);

        member.Change(asked);

        member.Scopes.Should().Be(expected);
        member.GrantedBy.Should().Be(FirstOwner);
        member.AddedAt.Should().Be(Start);
    }

    [Fact]
    public void Accept_ByACurrentMember_KeepsWhoGrantedTheAccess()
    {
        var member = PcMember.Create(Pc, Account, PcMemberScopes.Screen, FirstOwner, Start);

        member.Accept(PcMemberScopes.Power, NextOwner, Start.AddDays(1));

        member.Scopes.Should().Be(PcMemberScopes.All);
        member.GrantedBy.Should().Be(FirstOwner);
        member.AddedAt.Should().Be(Start);
    }

    [Fact]
    public void Remove_ThenAccept_RecordsTheRemoval_AndTheNewGrant()
    {
        var removedAt = Start.AddDays(1);
        var member = PcMember.Create(Pc, Account, PcMemberScopes.All, FirstOwner, Start);

        member.Remove(removedAt);

        member.RemovedAt.Should().Be(removedAt);
        member.LastRemovedAt.Should().Be(removedAt);

        member.Accept(PcMemberScopes.None, NextOwner, removedAt.AddDays(1));

        member.Scopes.Should().Be(PcMemberScopes.Control);
        member.GrantedBy.Should().Be(NextOwner);
        member.RemovedAt.Should().BeNull();
        member.LastRemovedAt.Should().Be(removedAt);
    }
}
