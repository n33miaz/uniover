using AwesomeAssertions;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>Os limites do <c>PcMessages</c>: as ações de energia e as tabelas de nomes.</summary>
public sealed class PcMessagesEdgeTablesTests
{
    // ---- energia ----

    [Theory]
    [InlineData(PcPowerV2BodyAction.Hibernate, "pc.power.hibernate.v1")]
    [InlineData(PcPowerV2BodyAction.Restart, "pc.power.v2")]
    [InlineData(PcPowerV2BodyAction.Logoff, "pc.power.v2")]
    [InlineData(PcPowerV2BodyAction.MonitorOff, "pc.power.v2")]
    [InlineData(PcPowerV2BodyAction.Lock, "pc.power.v2")]
    public void OnlyHibernateAsksForItsOwnCapability(PcPowerV2BodyAction action, string expected) =>
        PcMessages.PowerV2CapabilityFor(action).Should().Be(expected);

    [Fact]
    public void AnUndefinedPowerAction_FallsBackToTheV2Capability() =>
        PcMessages.PowerV2CapabilityFor((PcPowerV2BodyAction)999).Should().Be(PcMessages.PowerV2Capability);

    [Fact]
    public void EveryPowerV1Action_ExistsInTheV2Table_WithTheSameWireName()
    {
        foreach (var (name, _) in PcMessages.PowerActions)
        {
            PcMessages.PowerV2Actions.Should().ContainKey(name);
        }

        PcMessages.PowerV2Actions.Count.Should().Be(Enum.GetValues<PcPowerV2BodyAction>().Length);
    }

    [Fact]
    public void EveryActionThatNeedsConfirmation_IsAKnownPowerAction_AndTheImmediateOnesAreNot()
    {
        foreach (var name in PcMessages.ConfirmedPowerActions)
        {
            PcMessages.PowerV2Actions.Should().ContainKey(name);
        }

        PcMessages.ConfirmedPowerActions.Should().NotContain(["LOCK", "CANCEL_SHUTDOWN", "MONITOR_OFF"]);
    }

    [Fact]
    public void ThePowerTables_AreCaseSensitive()
    {
        PcMessages.PowerV2Actions.ContainsKey("shutdown").Should().BeFalse();
        PcMessages.PowerV2Actions.ContainsKey("").Should().BeFalse();
        PcMessages.ConfirmedPowerActions.Contains("shutdown").Should().BeFalse();
    }

    // ---- as tabelas de nomes ----

    [Fact]
    public void EveryTableHasOneEntryPerEnumValue_SoNoWireNameCollides()
    {
        PcMessages.Buttons.Count.Should().Be(Enum.GetValues<PcClickV1BodyButton>().Length);
        PcMessages.ClickActions.Count.Should().Be(Enum.GetValues<PcClickV1BodyAction>().Length);
        PcMessages.ClickModifiers.Count.Should().Be(Enum.GetValues<PcClickV2BodyModifiersItem>().Length);
        PcMessages.Keys.Count.Should().Be(Enum.GetValues<PcKeyV1BodyKey>().Length);
        PcMessages.KeysV2.Count.Should().Be(Enum.GetValues<PcKeyV2BodyKey>().Length);
        PcMessages.Modifiers.Count.Should().Be(Enum.GetValues<PcKeyV1BodyModifiersItem>().Length);
        PcMessages.ModifiersV2.Count.Should().Be(Enum.GetValues<PcKeyV2BodyModifiersItem>().Length);
        PcMessages.KeyActions.Count.Should().Be(Enum.GetValues<PcKeyV2BodyAction>().Length);
        PcMessages.TextKeys.Count.Should().Be(Enum.GetValues<PcTextV2BodyKey>().Length);
        PcMessages.MediaActions.Count.Should().Be(Enum.GetValues<PcMediaV1BodyAction>().Length);
        PcMessages.PowerActions.Count.Should().Be(Enum.GetValues<PcPowerV1BodyAction>().Length);
    }

    [Fact]
    public void EveryV1Key_IsAlsoAV2Key_ButNotTheOtherWayAround()
    {
        PcMessages.Keys.Keys.Except(PcMessages.KeysV2.Keys).Should().BeEmpty();
        PcMessages.KeysV2.Keys.Except(PcMessages.Keys.Keys).Should().Contain(["CTRL", "WIN"]);
    }

    [Fact]
    public void HoldableKeys_AreExactlyTheModifiers_AndAllAreV2Keys()
    {
        PcMessages.HoldableKeys.Should().BeEquivalentTo(["CTRL", "ALT", "SHIFT", "WIN"]);
        PcMessages.HoldableKeys.Should().OnlyContain(key => PcMessages.KeysV2.ContainsKey(key));
        PcMessages.HoldableKeys.Should().OnlyContain(key => !PcMessages.Keys.ContainsKey(key));
    }

    [Fact]
    public void Targets_AreTheThreeProgramsOfTheContract_InLowercase() =>
        PcMessages.Targets.Should().BeEquivalentTo(["browser", "spotify", "vlc"]);

    [Theory]
    [InlineData("")]
    [InlineData(" ")]
    [InlineData("Browser")]
    [InlineData("enter ")]
    public void TheNameTables_RefuseEmptyBlankAndWrongCaseNames(string name)
    {
        PcMessages.Buttons.ContainsKey(name).Should().BeFalse();
        PcMessages.Keys.ContainsKey(name).Should().BeFalse();
        PcMessages.KeysV2.ContainsKey(name).Should().BeFalse();
        PcMessages.Targets.Contains(name).Should().BeFalse();
    }
}
