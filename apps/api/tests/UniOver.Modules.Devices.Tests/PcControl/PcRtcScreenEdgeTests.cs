using AwesomeAssertions;
using Microsoft.Extensions.Configuration;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>Os limites do fechamento de canal da tela e da flag <c>pc_screen</c>: combinações de escopo, valores inválidos e mudança de estado.</summary>
public sealed class PcRtcScreenEdgeTests
{
    private static PcRtcSession Session(PcRtcScopes scopes) =>
        new(Guid.CreateVersion7(), Guid.NewGuid(), Guid.NewGuid(), "pc-casa", DateTimeOffset.UnixEpoch, Scopes: scopes);

    private static IConfigurationRoot Config(params (string Key, string? Value)[] items) =>
        new ConfigurationBuilder()
            .AddInMemoryCollection(items.Select(i => new KeyValuePair<string, string?>(i.Key, i.Value)))
            .Build();

    // ---- o evento de fechamento ----

    [Fact]
    public void AScreenOnlyChannelClosesWithItsOwnEvent() =>
        PcRtcAudit.ClosedEvent(Session(PcRtcScopes.Screen)).Should().Be(PairingEvents.PcScreenClosed);

    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(3)]
    public void ChannelsWithoutTheScreenCloseAsDirect(int scopes) =>
        PcRtcAudit.ClosedEvent(Session((PcRtcScopes)scopes)).Should().Be(PairingEvents.PcDirectClosed);

    [Theory]
    [InlineData(9)]
    [InlineData(10)]
    [InlineData(11)]
    public void ACombinedScreenChannelIsNotTreatedAsScreenOnly(int scopes) =>
        PcRtcAudit.ClosedEvent(Session((PcRtcScopes)scopes)).Should().Be(PairingEvents.PcDirectClosed);

    [Fact]
    public void AnUndefinedScopeValueClosesAsDirect() =>
        PcRtcAudit.ClosedEvent(Session((PcRtcScopes)4)).Should().Be(PairingEvents.PcDirectClosed);

    [Fact]
    public void TheTwoClosingEventsAreDistinct() =>
        PairingEvents.PcScreenClosed.Should().NotBe(PairingEvents.PcDirectClosed);

    [Fact]
    public void TheClosingEventDependsOnlyOnTheScopes()
    {
        var first = Session(PcRtcScopes.Screen);
        var second = first with { Id = Guid.CreateVersion7(), RevokePending = true, TvId = Guid.NewGuid() };

        PcRtcAudit.ClosedEvent(second).Should().Be(PcRtcAudit.ClosedEvent(first));
    }

    [Fact]
    public void ANullSessionIsRefused() =>
        FluentActions.Invoking(() => PcRtcAudit.ClosedEvent(null!)).Should().Throw<NullReferenceException>();

    // ---- a flag ----

    [Fact]
    public void TheConfigurationKeyIsTheDocumentedOne() =>
        PcScreenFlag.ConfigurationKey.Should().Be("Modules:Devices:PcScreen:Enabled");

    [Fact]
    public void AnEmptyConfigurationLeavesTheFlagOff() =>
        new PcScreenFlag(Config()).Enabled.Should().BeFalse();

    [Fact]
    public void AnotherKeyDoesNotTurnTheFlagOn() =>
        new PcScreenFlag(Config(("Modules:Devices:PcScreen:Other", "true"), ("Modules:Devices:Enabled", "true"))).Enabled.Should().BeFalse();

    [Theory]
    [InlineData("TRUE", true)]
    [InlineData("tRuE", true)]
    [InlineData(" true ", true)]
    [InlineData("False", false)]
    [InlineData("0", false)]
    [InlineData("on", false)]
    [InlineData("true;", false)]
    [InlineData("tru", false)]
    [InlineData("   ", false)]
    public void TheFlagParsesBooleansTheWayTheFrameworkDoes(string value, bool expected) =>
        new PcScreenFlag(Config((PcScreenFlag.ConfigurationKey, value))).Enabled.Should().Be(expected);

    [Fact]
    public void TheFlagFollowsAReloadOfTheConfiguration()
    {
        var source = new Dictionary<string, string?> { [PcScreenFlag.ConfigurationKey] = "false" };
        var configuration = new ConfigurationBuilder().Add(new ReloadableSource(source)).Build();
        var flag = new PcScreenFlag(configuration);

        flag.Enabled.Should().BeFalse();

        configuration[PcScreenFlag.ConfigurationKey] = "true";
        flag.Enabled.Should().BeTrue();

        configuration[PcScreenFlag.ConfigurationKey] = "nonsense";
        flag.Enabled.Should().BeFalse();
    }

    [Fact]
    public void ANullConfigurationFailsOnlyWhenTheFlagIsRead()
    {
        var flag = new PcScreenFlag(null!);

        FluentActions.Invoking(() => flag.Enabled).Should().Throw<NullReferenceException>();
    }

    private sealed class ReloadableSource(Dictionary<string, string?> data) : IConfigurationSource
    {
        public IConfigurationProvider Build(IConfigurationBuilder builder) => new Provider(data);

        private sealed class Provider(Dictionary<string, string?> data) : ConfigurationProvider
        {
            public override void Load() => Data = new Dictionary<string, string?>(data, StringComparer.OrdinalIgnoreCase);
        }
    }
}
