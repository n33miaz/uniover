using System.Text.Json;
using AwesomeAssertions;
using UniOver.Modules.Devices.Contracts.Agents;

namespace UniOver.Modules.Devices.Tests;

public class AgentPresenceContractTests
{
    private static readonly DateTimeOffset At = new(2026, 1, 2, 3, 4, 5, TimeSpan.Zero);

    private static readonly string[] PublicFields =
        ["agentId", "connected", "connectedSince", "agentVersion", "capabilities", "lastMessageAt", "disconnectedAt"];

    [Fact]
    public void Serialize_NeverCarriesTheComputerDetails()
    {
        var info = Connected() with
        {
            Host = new AgentHostInfo("Windows 11", "android", "192.168.0.20", new PcMouseInfo(true, 10), At),
            Update = new AgentUpdateInfo("failed", "installed-sha", At, "latest-sha", At, At, "offline", "blocked-sha", "previous-sha", true),
            HelloAt = At.AddSeconds(1),
            SessionId = Guid.Parse("11111111-2222-3333-4444-555555555555"),
        };

        var json = JsonSerializer.Serialize(info, JsonSerializerOptions.Web);

        Fields(json).Should().BeEquivalentTo(PublicFields);
        json.Should().NotContainAny("Windows 11", "192.168.0.20", "installed-sha", "offline", "11111111-2222-3333-4444-555555555555");
    }

    [Fact]
    public void Serialize_WritesUnknownValuesAsNullButOmitsTheUnmeasuredHealth()
    {
        var info = new AgentPresenceInfo("agent-1", false, null, null, [], null);

        using var json = JsonDocument.Parse(JsonSerializer.Serialize(info, JsonSerializerOptions.Web));
        var root = json.RootElement;

        root.EnumerateObject().Select(property => property.Name).Should().BeEquivalentTo(PublicFields);
        root.GetProperty("connectedSince").ValueKind.Should().Be(JsonValueKind.Null);
        root.GetProperty("agentVersion").ValueKind.Should().Be(JsonValueKind.Null);
        root.GetProperty("lastMessageAt").ValueKind.Should().Be(JsonValueKind.Null);
        root.GetProperty("disconnectedAt").ValueKind.Should().Be(JsonValueKind.Null);
        root.GetProperty("capabilities").GetArrayLength().Should().Be(0);
    }

    [Theory]
    [InlineData("ready")]
    [InlineData("slow")]
    [InlineData("unresponsive")]
    [InlineData("")]
    public void Serialize_CarriesAnyNonNullHealthAsGiven(string health)
    {
        var info = Connected() with { Health = health };

        using var json = JsonDocument.Parse(JsonSerializer.Serialize(info, JsonSerializerOptions.Web));

        json.RootElement.GetProperty("health").GetString().Should().Be(health);
    }

    [Fact]
    public void Deserialize_IgnoresTheServerOnlyFields()
    {
        const string Json = """
            {"agentId":"agent-1","connected":true,"capabilities":["tv.pair.v1"],
             "host":{"os":"Windows 11"},"update":{"outcome":"updated"},
             "helloAt":"2026-01-02T03:04:05Z","sessionId":"11111111-2222-3333-4444-555555555555"}
            """;

        var info = JsonSerializer.Deserialize<AgentPresenceInfo>(Json, JsonSerializerOptions.Web)!;

        info.AgentId.Should().Be("agent-1");
        info.Capabilities.Should().Equal("tv.pair.v1");
        info.Host.Should().BeNull();
        info.Update.Should().BeNull();
        info.HelloAt.Should().BeNull();
        info.SessionId.Should().BeNull();
    }

    [Fact]
    public void Equality_TellsApartTheSessionsOfAReconnection()
    {
        var first = Connected() with { SessionId = Guid.NewGuid() };
        var reconnected = first with { SessionId = Guid.NewGuid() };

        reconnected.Should().NotBe(first);
        (first with { LastMessageAt = At.AddMinutes(1) }).SessionId.Should().Be(first.SessionId);
    }

    private static AgentPresenceInfo Connected() => new("agent-1", true, At, "1.0.0", ["tv.pair.v1"], At);

    private static IEnumerable<string> Fields(string json)
    {
        using var document = JsonDocument.Parse(json);
        return [.. document.RootElement.EnumerateObject().Select(property => property.Name)];
    }
}
