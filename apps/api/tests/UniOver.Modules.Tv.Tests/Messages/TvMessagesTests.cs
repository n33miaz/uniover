using AwesomeAssertions;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;

namespace UniOver.Modules.Tv.Tests.Messages;

public class TvMessagesTests
{
    [Fact]
    public void Key_BuildsTheV2BodyWithTheContractName()
    {
        var message = TvMessages.Key(TvKeyV3BodyKey.VolumeUp);

        message.Type.Should().Be("tv.key.v2");
        message.Body.GetRawText().Should().Be("{\"key\":\"VOLUME_UP\"}");
    }

    [Fact]
    public void PowerOff_BuildsTheSafeTurnOffMessageWithAnEmptyBody()
    {
        var message = TvMessages.PowerOff();

        message.Type.Should().Be("tv.power.off.v1");
        message.Body.GetRawText().Should().Be("{}");
    }

    [Fact]
    public void PowerOn_BuildsItsOwnMessageWithAnEmptyBody()
    {
        var message = TvMessages.PowerOn();

        message.Type.Should().Be("tv.power.on.v1");
        message.Body.GetRawText().Should().Be("{}");
        TvMessages.PowerOn("a1b2c3d4e5f60718").Body.GetRawText().Should().Be("""{"tvId":"a1b2c3d4e5f60718"}""");
        TvMessages.PowerOff("a1b2c3d4e5f60718").Body.GetRawText().Should().Be("""{"tvId":"a1b2c3d4e5f60718"}""");
    }

    [Fact]
    public void AdbRebind_BuildsTheMessageWithAnEmptyBody()
    {
        var message = TvMessages.AdbRebind();

        message.Type.Should().Be("tv.adb.rebind.v1");
        message.Body.GetRawText().Should().Be("{}");
    }

    [Theory]
    [InlineData(TvSettingsScreen.Wifi, "{\"screen\":\"WIFI\"}")]
    [InlineData(TvSettingsScreen.Settings, "{\"screen\":\"SETTINGS\"}")]
    public void OpenSettings_BuildsTheClosedScreenBody(TvSettingsScreen screen, string expected)
    {
        var message = TvMessages.OpenSettings(screen);

        message.Type.Should().Be("tv.settings.open.v1");
        message.Body.GetRawText().Should().Be(expected);
        TvSettingsScreens.WireName(screen).Should().Be(screen == TvSettingsScreen.Wifi ? "WIFI" : "SETTINGS");
    }

    [Fact]
    public void OpenSettings_RefusesAValueOutsideTheClosedList()
    {
        var build = () => TvMessages.OpenSettings((TvSettingsScreen)99);

        build.Should().Throw<ArgumentOutOfRangeException>();
    }

    [Fact]
    public void Key_OutsideTheV2List_GoesInTheV3Message()
    {
        var message = TvMessages.Key(TvKeyV3BodyKey.Guide, TvKeyV2BodyDirection.Short);

        message.Type.Should().Be("tv.key.v3");
        message.Body.GetRawText().Should().Be("{\"direction\":\"SHORT\",\"key\":\"GUIDE\"}");
    }

    [Fact]
    public void Key_WithADirection_CarriesIt()
    {
        var message = TvMessages.Key(TvKeyV3BodyKey.Right, TvKeyV2BodyDirection.StartLong);

        message.Body.GetRawText().Should().Be("{\"direction\":\"START_LONG\",\"key\":\"RIGHT\"}");
    }

    [Theory]
    [InlineData("NUM_0", TvKeyV3BodyKey.Num0)]
    [InlineData("NUM_9", TvKeyV3BodyKey.Num9)]
    [InlineData("PLAY_PAUSE", TvKeyV3BodyKey.PlayPause)]
    [InlineData("MEDIA_NEXT", TvKeyV3BodyKey.MediaNext)]
    [InlineData("CHANNEL_DOWN", TvKeyV3BodyKey.ChannelDown)]
    [InlineData("OK", TvKeyV3BodyKey.Ok)]
    [InlineData("GUIDE", TvKeyV3BodyKey.Guide)]
    [InlineData("E_MANUAL", TvKeyV3BodyKey.EManual)]
    public void Keys_MapsTheContractNameToTheGeneratedEnum(string wire, TvKeyV3BodyKey expected)
    {
        TvMessages.Keys.Should().ContainKey(wire).WhoseValue.Should().Be(expected);
    }

    [Fact]
    public void Keys_CoversEveryKeyOfTheContract_AndNothingElse()
    {
        TvMessages.Keys.Should().HaveCount(Enum.GetValues<TvKeyV3BodyKey>().Length);
        TvMessages.Keys.Values.Should().BeEquivalentTo(Enum.GetValues<TvKeyV3BodyKey>());
        TvMessages.Keys.Keys.Should().NotContain("volume_up", "o nome é exatamente o do contrato");
    }

    [Fact]
    public void Directions_MapTheThreeContractValues()
    {
        TvMessages.Directions.Keys.Should().BeEquivalentTo(["SHORT", "START_LONG", "END_LONG"]);
    }

    [Fact]
    public void Text_BuildsTheBodyWithTheExactText()
    {
        var message = TvMessages.Text("olá \"mundo\"");

        message.Type.Should().Be("tv.text.v1");
        message.Body.GetProperty("text").GetString().Should().Be("olá \"mundo\"");
    }

    [Fact]
    public void LaunchPackage_TargetsAPackage()
    {
        var message = TvMessages.LaunchPackage("com.exemplo.app");

        message.Type.Should().Be("tv.app.launch.v1");
        message.Body.GetRawText().Should().Be("{\"target\":{\"kind\":\"package\",\"value\":\"com.exemplo.app\"}}");
    }

    [Fact]
    public void WakeAndRefresh_HaveAnEmptyBody()
    {
        TvMessages.Wake().Type.Should().Be("tv.wake.v1");
        TvMessages.Wake().Body.GetRawText().Should().Be("{}");
        TvMessages.AppsRefresh().Type.Should().Be("tv.apps.refresh.v1");
        TvMessages.AppsRefresh().Body.GetRawText().Should().Be("{}");
    }

    [Fact]
    public void Pair_WithoutACode_HasAnEmptyBody()
    {
        var message = TvMessages.Pair(null);
        message.Type.Should().Be("tv.pair.v1");
        message.Body.GetRawText().Should().Be("{}");
    }

    [Fact]
    public void Pair_Cancelling_CarriesOnlyTheCancelFlag()
    {
        var message = TvMessages.Pair(null, cancel: true);
        message.Type.Should().Be("tv.pair.v1");
        message.Body.GetRawText().Should().Be("{\"cancel\":true}");
    }

    [Fact]
    public void Pair_WithACode_CarriesItInTheBody()
    {
        var message = TvMessages.Pair("A1B2C3");
        message.Type.Should().Be("tv.pair.v1");
        message.Body.GetRawText().Should().Be("{\"code\":\"A1B2C3\"}");
    }

    [Fact]
    public void TheTvARequestIsFor_GoesInTheBody_ExceptWhenGivingUp()
    {
        const string tvId = "a1b2c3d4e5f60718";

        TvMessages.PermissionRequest(tvId).Body.GetRawText().Should().Be("{\"tvId\":\"a1b2c3d4e5f60718\"}");
        TvMessages.Pair(null, tvId: tvId).Body.GetRawText().Should().Be("{\"tvId\":\"a1b2c3d4e5f60718\"}");
        TvMessages.Pair("A1B2C3", tvId: tvId).Body.GetProperty("tvId").GetString().Should().Be(tvId);
        TvMessages.Pair(null, cancel: true, tvId).Body.GetRawText().Should().Be("{\"cancel\":true}");
    }
}
