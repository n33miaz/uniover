using System.Text.Json;
using AwesomeAssertions;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Ports;
using UniOver.Modules.Tv.Tests.Support;

namespace UniOver.Modules.Tv.Tests.Commands;

/// <summary>The network of the phone never decides where a command goes, and the cause of a failure is kept.</summary>
public class TvAnyNetworkTests
{
    private static readonly TvMessage Message = new("tv.key.v2", JsonSerializer.SerializeToElement(new { key = "OK" }));

    private sealed class RecordingSender(TvSendOutcome outcome) : ITvCommandSender
    {
        public List<(string AgentId, TvMessage Message, TimeSpan Timeout)> Sent { get; } = [];

        public Task<TvSendOutcome> RequestAsync(string agentId, TvMessage message, TimeSpan timeout, CancellationToken cancellationToken)
        {
            Sent.Add((agentId, message, timeout));
            return Task.FromResult(outcome);
        }

        public Task<TvSendOutcome> PostAsync(string agentId, TvMessage message, CancellationToken cancellationToken) =>
            throw new NotSupportedException();
    }

    private sealed class RecordingAudit : ITvCommandAudit
    {
        public List<CommandAuditEntry> Entries { get; } = [];

        public Task RecordAsync(CommandAuditEntry entry, CancellationToken cancellationToken)
        {
            Entries.Add(entry);
            return Task.CompletedTask;
        }
    }

    private sealed class NoStream : ITvStreamPublisher
    {
        public void PublishState(TvState state)
        {
        }

        public void PublishShortcuts(IReadOnlyList<TvShortcut> shortcuts)
        {
        }

        public void PublishWatchdog(TvWatchdogEntry entry)
        {
        }
    }

    private static TvCommandRunner Runner(ITvCommandSender sender, ITvCommandAudit audit) => new(
        Options.Create(new TvModuleOptions()), new FixedAgentResolver("pc-casa"), new FakePresence(), sender, new InMemoryTvStateStore(), audit,
        new NoStream(), TimeProvider.System, NullLogger<TvCommandRunner>.Instance);

    [Theory]
    [InlineData("192.0.2.10", "the network of the PC, on any band")]
    [InlineData("198.51.100.7", "another range of the same house")]
    [InlineData("203.0.113.9", "mobile data")]
    [InlineData("2001:db8::7", "mobile data by IPv6")]
    [InlineData(null, "an address the server does not know")]
    public async Task ACommand_ReachesThePcOfTheTv_WhereverThePhoneIs(string? phone, string where)
    {
        var sender = new RecordingSender(TvSendOutcome.Ok(TimeSpan.Zero));
        var origin = new TvCommandOrigin(Guid.NewGuid(), new ClientInfo(phone, "test"));

        var outcome = await Runner(sender, new RecordingAudit()).RunAsync(
            origin, TvCommandNames.Key, "OK", Message, waitForReply: true, CancellationToken.None);

        outcome.IsDelivered.Should().BeTrue(where);
        sender.Sent.Should().ContainSingle().Which.Should().Be(("pc-casa", Message, new TvModuleOptions().CommandTimeout), where);
    }

    [Theory]
    [InlineData("tv_unreachable")]
    [InlineData("tv_other_network")]
    [InlineData("tv_permission_needed")]
    public async Task TheCauseOfAFailure_IsRecorded_AndReachesTheApp(string cause)
    {
        var audit = new RecordingAudit();
        var sender = new RecordingSender(TvSendOutcome.Failed(TvSendStatus.CommandFailed, cause, "free text"));

        var outcome = await Runner(sender, audit).RunAsync(
            new TvCommandOrigin(Guid.NewGuid(), new ClientInfo(null, null)), TvCommandNames.Key, "OK", Message, waitForReply: true, CancellationToken.None);

        audit.Entries.Should().ContainSingle().Which.ErrorCode.Should().Be(cause);
        TvProblems.ToResult(outcome).Should().BeOfType<ProblemHttpResult>().Which.ProblemDetails.Extensions["agentError"].Should().Be(cause);
    }
}
