using AwesomeAssertions;
using UniOver.Modules.Tv.Domain;

namespace UniOver.Modules.Tv.Tests.Domain;

public class WatchdogEventTests
{
    private static readonly DateTimeOffset Received = new(2026, 3, 10, 12, 0, 0, TimeSpan.Zero);

    private static WatchdogEvent Create(
        string agentId = "agent-1",
        string kind = "relaunch",
        string severity = "warn",
        string detail = "app restarted",
        int attempts = 1,
        DateTimeOffset? occurredAt = null) =>
        WatchdogEvent.Create(agentId, kind, severity, detail, attempts, occurredAt ?? Received, Received);

    [Fact]
    public void Create_KeepsEveryValueInItsOwnField()
    {
        var occurredAt = Received.AddMinutes(-5);

        var entry = WatchdogEvent.Create("agent-1", "relaunch", "warn", "app restarted", 3, occurredAt, Received);

        entry.AgentId.Should().Be("agent-1");
        entry.Kind.Should().Be("relaunch");
        entry.Severity.Should().Be("warn");
        entry.Detail.Should().Be("app restarted");
        entry.Attempts.Should().Be(3);
        entry.OccurredAt.Should().Be(occurredAt);
        entry.ReceivedAt.Should().Be(Received);
    }

    [Fact]
    public void Create_GivesEachEventItsOwnVersion7Id()
    {
        var first = Create();
        var second = Create();

        first.Id.Should().NotBe(second.Id);
        first.Id.Version.Should().Be(7);
        second.Id.Version.Should().Be(7);
    }

    // The agent's clock and the API's clock are independent, so neither instant bounds the other.
    [Theory]
    [InlineData(-TimeSpan.TicksPerDay)]
    [InlineData(TimeSpan.TicksPerDay)]
    public void Create_DoesNotOrderTheAgentInstantAgainstTheArrival(long skewTicks)
    {
        var occurredAt = Received.AddTicks(skewTicks);

        var entry = Create(occurredAt: occurredAt);

        entry.OccurredAt.Should().Be(occurredAt);
        entry.ReceivedAt.Should().Be(Received);
    }

    [Fact]
    public void Create_KeepsTheOffsetTheAgentReported()
    {
        var occurredAt = new DateTimeOffset(2026, 3, 10, 9, 0, 0, TimeSpan.FromHours(-3));

        var entry = Create(occurredAt: occurredAt);

        entry.OccurredAt.Offset.Should().Be(TimeSpan.FromHours(-3));
        entry.OccurredAt.Should().Be(occurredAt);
    }

    [Fact]
    public void TheTextLimits_AreTheOnesTheColumnsWereCreatedWith()
    {
        WatchdogEvent.AgentMax.Should().Be(40);
        WatchdogEvent.KindMax.Should().Be(30);
        WatchdogEvent.SeverityMax.Should().Be(10);
        WatchdogEvent.DetailMax.Should().Be(200);
    }

    // The factory does not judge its input: cutting and refusing belong to whoever reads the message.
    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    public void Create_DoesNotCutTextAtOrPastTheLimits(int extra)
    {
        var agentId = new string('a', WatchdogEvent.AgentMax + extra);
        var kind = new string('k', WatchdogEvent.KindMax + extra);
        var severity = new string('s', WatchdogEvent.SeverityMax + extra);
        var detail = new string('d', WatchdogEvent.DetailMax + extra);

        var entry = Create(agentId, kind, severity, detail);

        entry.AgentId.Should().Be(agentId);
        entry.Kind.Should().Be(kind);
        entry.Severity.Should().Be(severity);
        entry.Detail.Should().Be(detail);
    }

    [Theory]
    [InlineData("", 0)]
    [InlineData("  ", -1)]
    [InlineData("x", int.MaxValue)]
    public void Create_TakesEmptyTextAndAnyAttemptCountAsGiven(string text, int attempts)
    {
        var entry = Create(text, text, text, text, attempts);

        entry.AgentId.Should().Be(text);
        entry.Kind.Should().Be(text);
        entry.Severity.Should().Be(text);
        entry.Detail.Should().Be(text);
        entry.Attempts.Should().Be(attempts);
    }
}
