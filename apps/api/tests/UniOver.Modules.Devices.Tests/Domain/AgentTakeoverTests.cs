using AwesomeAssertions;
using UniOver.Modules.Devices.Domain;

namespace UniOver.Modules.Devices.Tests.Domain;

public class AgentTakeoverTests
{
    private static readonly string Hash = new('a', 64);
    private static readonly string OtherHash = new('b', 64);

    private static TakeoverCandidate Old(string? hash, string name = "PC Casa", bool connected = false, string platform = "windows") =>
        new(Guid.NewGuid(), name, platform, hash, connected);

    [Fact]
    public void Choose_TheOfflineAgentWithTheSameHash()
    {
        var old = Old(Hash, name: "Outro nome");

        AgentTakeover.Choose(Hash, "PC Casa", "windows", [old, Old(OtherHash)]).Should().Be(old.Id);
    }

    [Fact]
    public void Choose_TheOfflineLegacyAgentWithTheSameName_IgnoringCase()
    {
        var legacy = Old(null, name: "pc casa");

        AgentTakeover.Choose(Hash, "PC Casa", "windows", [legacy]).Should().Be(legacy.Id);
    }

    [Fact]
    public void Choose_NeverAConnectedAgent_ByHashOrByName()
    {
        AgentTakeover.Choose(Hash, "PC Casa", "windows", [Old(Hash, connected: true)]).Should().BeNull();
        AgentTakeover.Choose(Hash, "PC Casa", "windows", [Old(null, connected: true)]).Should().BeNull();
    }

    [Fact]
    public void Choose_NothingWhenTheOldHashDiffers_EvenWithTheSameName()
    {
        AgentTakeover.Choose(Hash, "PC Casa", "windows", [Old(OtherHash)]).Should().BeNull();
    }

    [Fact]
    public void Choose_NothingWithoutAHashInTheNewRequest()
    {
        AgentTakeover.Choose(null, "PC Casa", "windows", [Old(null), Old(Hash)]).Should().BeNull();
    }

    [Fact]
    public void Choose_NothingWhenMoreThanOneAgentMatches()
    {
        AgentTakeover.Choose(Hash, "PC Casa", "windows", [Old(Hash), Old(null)]).Should().BeNull();
    }

    [Fact]
    public void Choose_NothingOnAnotherPlatform()
    {
        AgentTakeover.Choose(Hash, "PC Casa", "windows", [Old(Hash, platform: "linux")]).Should().BeNull();
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")]
    [InlineData("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")]
    [InlineData("gaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")]
    public void IsValidMachineHash_RefusesAnythingButLowercaseSha256Hex(string? value)
    {
        AgentTakeover.IsValidMachineHash(value).Should().BeFalse();
        AgentTakeover.IsValidMachineHash(Hash).Should().BeTrue();
    }
}
