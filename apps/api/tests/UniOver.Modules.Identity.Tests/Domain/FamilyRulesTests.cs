using AwesomeAssertions;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;

namespace UniOver.Modules.Identity.Tests.Domain;

public sealed class FamilyRulesTests
{
    private const string Tv = AccessPermissions.TvModule;
    private const string Pc = AccessPermissions.PcModule;

    private static readonly DateTimeOffset Until = new(2026, 12, 27, 18, 0, 0, TimeSpan.Zero);
    private static readonly HashSet<string> Offered = [.. PermissionCatalog.All.Where(PermissionCatalog.IsModule)];

    [Theory]
    [InlineData(-1, true)]
    [InlineData(0, false)]
    [InlineData(1, false)]
    public void Access_EndsExactlyAtTheInstant(int secondsAfter, bool inForce) =>
        Only(From(shares: Family(Tv, "control"))).IsInForce(Until.AddSeconds(secondsAfter)).Should().Be(inForce);

    [Fact]
    public void Access_WithoutAnEnd_IsAlwaysInForce() =>
        Only(From(shares: Family(Tv, "control")) with { Until = null }).IsInForce(DateTimeOffset.MaxValue).Should().BeTrue();

    [Theory]
    [InlineData(Tv, "control,power,launch", "module:tv,tv:control,tv:power,tv:launch")]
    [InlineData(Tv, "power", "module:tv,tv:power")]
    [InlineData(Pc, "control,power", "module:pc")]
    [InlineData(Pc, "control,screen", "module:pc,pc:screen")]
    [InlineData(AccessPermissions.ShoppingModule, "use", "module:shopping")]
    [InlineData(ClimateAccess.Module, "use", "module:climate")]
    [InlineData(VacuumAccess.Module, "use", "module:vacuum")]
    public void AShare_BringsItsModuleAndTheActionsOfItsScopes(string module, string scopes, string permissions) =>
        Only(From(shares: Family(module, scopes.Split(',')))).Permissions.Should().Equal(permissions.Split(','));

    [Theory]
    [InlineData(Pc, "files")]
    [InlineData(Pc, "pc:files")]
    [InlineData(Tv, "tv:edit-shortcuts")]
    [InlineData(Tv, "screen")]
    [InlineData(AccessPermissions.TrainingModule, "use")]
    public void WhatIsNeverShared_GivesNothing_EvenIfARowSaysSo(string module, string scope) =>
        Received(From(shares: Family(module, scope))).Should().BeEmpty();

    [Fact]
    public void AHolder_GivesOnlyWhatIsStoredInTheirAccount()
    {
        var shares = new[] { Family(Tv, "control", "power"), Family(Pc, "control") };

        Only(From([Tv, AccessPermissions.TvControl], shares)).Permissions.Should().Equal(Tv, AccessPermissions.TvControl);
        Received(From([AccessPermissions.TvControl], shares)).Should().BeEmpty("an action without its module is worth nothing");
        Received(From([], shares)).Should().BeEmpty();
        Received(From(held: null, shares)).Should().HaveCount(2, "the owner of the installation has everything");
    }

    [Fact]
    public void TheRowsOfThePerson_ReplaceTheOnesOfTheFamily_OnlyInThatModule()
    {
        var (one, two) = (Guid.NewGuid(), Guid.NewGuid());
        var family = From(shares: [Family(Tv, "control") with { ItemId = one }, Family(Pc, "control"), Person(Tv, "power") with { ItemId = two }]);

        var received = Received(family);

        received.Select(r => (r.Module, r.Access.ItemId)).Should().BeEquivalentTo([(Tv, (Guid?)two), (Pc, null)]);
        received.Single(r => r.Module == Tv).Access.Scopes.Should().Equal("power");
    }

    [Fact]
    public void ARowOfThePersonWithoutScopes_MeansNothingOfThatModule() =>
        Received(From(shares: [Family(Tv, "control"), Person(Tv), Family(Pc, "control")])).Should().ContainSingle().Which.Module.Should().Be(Pc);

    [Theory]
    [InlineData(HouseholdKinds.Guest)]
    [InlineData("something-else")]
    public void WhoIsNotOfTheFamily_ReceivesOnlyTheirOwnRows(string kind) =>
        Received(From(shares: [Family(Tv, "control"), Person(Pc, "control")]) with { Kind = kind })
            .Should().ContainSingle().Which.Module.Should().Be(Pc);

    [Fact]
    public void AModuleThatIsNotOffered_IsNotReceived() =>
        FamilyRules.ReceivedFrom([From(shares: [Family(Tv, "control"), Family(Pc, "control")])], new HashSet<string> { Pc })
            .Should().ContainSingle().Which.Module.Should().Be(Pc);

    [Fact]
    public void EachFamily_IsReadByItself_AndKeepsItsHolderAndItsEnd()
    {
        var first = From(shares: [Family(Tv, "control"), Person(Tv)]);
        var second = From(shares: Family(Tv, "control")) with { Until = null };

        var access = Received(first, second).Should().ContainSingle("a row of one family says nothing about the other").Which.Access;

        access.HolderId.Should().Be(second.HolderId);
        access.Until.Should().BeNull();
    }

    private static IReadOnlyList<Received> Received(params StoredMembership[] memberships) => FamilyRules.ReceivedFrom(memberships, Offered);

    private static Received Only(StoredMembership membership) => Received(membership).Should().ContainSingle().Subject;

    private static StoredMembership From(params StoredShare[] shares) => From(held: null, shares);

    private static StoredMembership From(string[]? held, params StoredShare[] shares) =>
        new(Guid.NewGuid(), HouseholdKinds.Family, Until, held, shares);

    private static StoredShare Family(string module, params string[] scopes) => new(ForPerson: false, module, null, scopes);

    private static StoredShare Person(string module, params string[] scopes) => new(ForPerson: true, module, null, scopes);
}
