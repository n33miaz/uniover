using System.Text;
using System.Text.Json;
using AwesomeAssertions;
using UniOver.Modules.Devices.Features.Agents;
using Xunit;

namespace UniOver.Modules.Devices.Tests.Transport;

public sealed class AgentHubReadingTests
{
    private const string Correlation = "0b7e2f4c-1d3a-4c55-9a10-6f1c2e8b7a41";

    [Fact]
    public void Peek_keeps_a_well_formed_type_and_correlation_id()
    {
        var frame = Encoding.UTF8.GetBytes($$"""{"type":"agent.hello.v1","correlationId":"{{Correlation}}"}""");

        AgentHub.Peek(frame).Should().Be(("agent.hello.v1", (Guid?)Guid.Parse(Correlation)));
    }

    [Theory]
    [InlineData("""{"type":"free text from the agent","correlationId":"x"}""")]
    [InlineData("""{"type":1,"correlationId":2}""")]
    [InlineData("[1]")]
    [InlineData("not json")]
    public void Peek_drops_anything_else(string frame) =>
        AgentHub.Peek(Encoding.UTF8.GetBytes(frame)).Should().Be(((string?)null, (Guid?)null));

    [Fact]
    public void ReadUpdate_leaves_absent_fields_empty()
    {
        using var body = JsonDocument.Parse("""{"outcome":"current","installedSha":"abc"}""");

        var update = AgentHub.ReadUpdate(body.RootElement);

        update.Outcome.Should().Be("current");
        update.InstalledSha.Should().Be("abc");
        update.LatestSha.Should().BeNull();
        update.CheckedAt.Should().BeNull();
        update.RolledBack.Should().BeFalse();
    }
}
