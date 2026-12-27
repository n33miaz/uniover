using AwesomeAssertions;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Shopping.Features;

namespace UniOver.Modules.Shopping.Tests.Features;

public sealed class ShoppingAccessTests
{
    private static ReceivedAccess From(Guid holder, Guid? item = null) => new(holder, item, [ShareScopes.Use], Until: null);

    [Fact]
    public void TheFamily_IsOnByDefault() => new ShoppingModuleOptions().Family.Should().BeTrue();

    [Fact]
    public void TheListsReceived_ComeBeforeOnesOwn_EachHolderOnce()
    {
        var (me, ana, caio) = (Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());

        new ShoppingAccess(me, Own: true, [From(caio), From(ana), From(caio, Guid.NewGuid())]).Holders.Should().Equal(caio, ana, me);
        new ShoppingAccess(me, Own: true, []).Holders.Should().Equal(me);
    }

    [Fact]
    public void WithoutTheModule_OnesOwnListIsNotReached()
    {
        var (me, ana) = (Guid.NewGuid(), Guid.NewGuid());

        new ShoppingAccess(me, Own: false, [From(ana)]).Holders.Should().Equal(ana);
        new ShoppingAccess(me, Own: false, []).Holders.Should().BeEmpty();
    }
}
