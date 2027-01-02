using System.Collections.Concurrent;
using System.Text;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.AgentProtocol;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Ports;
using static UniOver.Modules.Devices.Tests.Transport.AgentHubHandoverKit;

namespace UniOver.Modules.Devices.Tests.Transport;

/// <summary>
/// The content that answers a request comes in its own message, before the result: the link that took the request still delivers both
/// after a handover, and nothing else.
/// </summary>
public sealed partial class AgentHubHandoverTests
{
    private const string OtherPc = "pc-outro";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>Keeps what reached the handlers, each held until <paramref name="gate"/> ends.</summary>
    private sealed class RecordingHandler(Task? gate = null) : IAgentMessageHandler
    {
        public ConcurrentQueue<InboundMessage> Seen { get; } = new();

        public IReadOnlyCollection<string> HandledTypes { get; } = AgentMessageDirections.FromAgent;

        public async Task HandleAsync(InboundMessage message, CancellationToken cancellationToken)
        {
            Seen.Enqueue(message);
            if (gate is not null)
            {
                await gate.WaitAsync(cancellationToken);
            }
        }
    }

    private static string Clipboard(Guid? request) =>
        Valid(AgentMessageTypes.PcClipboardV1, """{"text":"texto","at":"2026-11-10T12:00:00Z"}""", request);

    /// <summary>A message that the contract refuses would be dropped for another reason, and prove nothing.</summary>
    private static string Valid(string type, string body, Guid? request)
    {
        var json = Envelope(type, JsonNode.Parse(body)!.AsObject(), request);
        new AgentEnvelopeValidator().Validate(Encoding.UTF8.GetBytes(json)).IsSuccess.Should().BeTrue();
        return json;
    }

    private static async Task<(ScriptedSession Old, Task OldRun, ScriptedSession New, Task NewRun)> HandOverAsync(
        Rig rig, Func<ScriptedSession, Task>? beforeTheHandover = null)
    {
        var links = await ConnectAsync(rig, candidate: true);
        if (beforeTheHandover is not null)
        {
            await beforeTheHandover(links.Old);
        }

        links.New.Push(Hello(handover: true));
        await WaitUntil(() => rig.Connections.IsCurrent(links.New), "the new link to be the current one");
        return links;
    }

    [Fact]
    public async Task ARequestAnsweredByTheLinkThatLeaves_GivesTheCallerTheContentAndTheResult()
    {
        var inbox = new PcLidInbox();
        var rig = new Rig(handlers: new PcLidMessageHandler(inbox));
        var gateway = new AgentGateway(
            rig.Connections,
            new OutboundEnvelopeFactory(new AgentEnvelopeValidator(), new FixedClock(Start)),
            rig.Correlator,
            Options.Create(new DevicesTransportOptions()),
            rig.Time,
            NullLogger<AgentGateway>.Instance);
        var message = PcMessages.Lid();
        var request = message.RequestId!.Value;
        using var expected = inbox.Expect(request);
        Task<SharedKernel.Result<AgentReply>>? asking = null;
        var (old, oldRun, fresh, freshRun) = await HandOverAsync(rig, async old =>
        {
            asking = gateway.RequestAsync(Slug, message, TimeSpan.FromMinutes(5), Ct);
            await WaitUntil(
                () =>
                {
                    lock (old.Sent)
                    {
                        return old.Sent.Any(json => json.Contains(request.ToString(), StringComparison.Ordinal));
                    }
                },
                "the request to leave by the first link");
        });

        old.Push(Valid(
            AgentMessageTypes.PcPowerLidStateV1, """{"ac":"nothing","dc":"sleep","at":"2026-11-10T12:00:00Z"}""", request));
        old.Push(CommandResult(request));
        var reply = await asking!.WaitAsync(TimeSpan.FromSeconds(5), Ct);

        reply.IsSuccess.Should().BeTrue();
        reply.Value.Ok.Should().BeTrue();
        inbox.Take(Slug, request).Should().NotBeNull("the result came with the content that was asked for");

        await AdvanceUntil(rig, oldRun);
        old.Closed.Should().Equal(AgentCloseReason.Handover);
        await Finish(freshRun, fresh);
    }

    [Fact]
    public async Task TheLogOfTheAgent_AskedByTheLinkThatLeaves_ReachesWhoAskedForIt()
    {
        var rig = new Rig();
        var command = Guid.CreateVersion7();
        using var ticket = rig.LogReports.TryBegin(Slug)!;
        using var pending = rig.Correlator.Expect(Slug, command);
        var (old, oldRun, fresh, freshRun) = await HandOverAsync(rig, old =>
        {
            pending.TryBeginSend(old).Should().BeTrue();
            return Task.CompletedTask;
        });

        old.Push(Valid(
            AgentMessageTypes.AgentLogsV1,
            $$"""{"requestId":"{{ticket.RequestId}}","text":"linha","lines":1,"truncated":false,"at":"2026-11-10T12:00:00Z"}""",
            command));
        old.Push(CommandResult(command));
        await pending.Reply.WaitAsync(TimeSpan.FromSeconds(5), Ct);

        var report = ticket.WaitAsync(TimeSpan.FromSeconds(1), Ct);
        await AdvanceUntil(rig, report);
        ((await report)?.Text).Should().Be("linha");

        await AdvanceUntil(rig, oldRun);
        await Finish(freshRun, fresh);
    }

    [Fact]
    public async Task TheResultOfTheLinkThatLeaves_WaitsForItsContentToBeHandled()
    {
        var gate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var handler = new RecordingHandler(gate.Task);
        var rig = new Rig(handlers: handler);
        var request = Guid.CreateVersion7();
        using var pending = rig.Correlator.Expect(Slug, request);
        var (old, oldRun, fresh, freshRun) = await HandOverAsync(rig, old =>
        {
            pending.TryBeginSend(old).Should().BeTrue();
            return Task.CompletedTask;
        });

        old.Push(Clipboard(request));
        old.Push(CommandResult(request));
        await WaitUntil(() => !handler.Seen.IsEmpty, "the content to reach its handler");
        await Task.Delay(100, Ct);
        pending.Reply.IsCompleted.Should().BeFalse("whoever gets the result reads the content at once");

        gate.SetResult();
        (await pending.Reply.WaitAsync(TimeSpan.FromSeconds(5), Ct)).Ok.Should().BeTrue();

        // Answered: a second content for the same request has nobody to read it.
        old.Push(Clipboard(request));
        await AdvanceUntil(rig, oldRun);
        handler.Seen.Should().ContainSingle().Which.CorrelationId.Should().Be(request);
        await Finish(freshRun, fresh);
    }

    public enum Asked
    {
        Nobody,
        WithoutTheRequest,
        ByTheNewLink,
        NotSentYet,
        OfAnotherPc,
    }

    [Theory]
    [InlineData(Asked.Nobody)]
    [InlineData(Asked.WithoutTheRequest)]
    [InlineData(Asked.ByTheNewLink)]
    [InlineData(Asked.NotSentYet)]
    [InlineData(Asked.OfAnotherPc)]
    public async Task TheLinkThatLeaves_DeliversNoContent_ThatItsOwnRequestsDidNotAskFor(Asked asked)
    {
        var handler = new RecordingHandler();
        var rig = new Rig(handlers: handler);
        var request = Guid.CreateVersion7();
        using var pending = asked is Asked.Nobody or Asked.WithoutTheRequest
            ? null
            : rig.Correlator.Expect(asked == Asked.OfAnotherPc ? OtherPc : Slug, request);
        var (old, oldRun, fresh, freshRun) = await HandOverAsync(rig, old =>
        {
            rig.Correlator.Expect(Slug, Guid.CreateVersion7()).TryBeginSend(old).Should().BeTrue();
            if (asked == Asked.OfAnotherPc)
            {
                // The same link, so that only the PC tells the two apart.
                pending!.TryBeginSend(old).Should().BeTrue();
            }

            return Task.CompletedTask;
        });
        if (asked == Asked.ByTheNewLink)
        {
            pending!.TryBeginSend(fresh).Should().BeTrue();
        }

        old.Push(Clipboard(asked == Asked.WithoutTheRequest ? null : request));
        await Finish(oldRun, old);

        handler.Seen.Should().BeEmpty();
        old.Closed.Should().BeEmpty("the message is dropped, and the link still has a reply to give");
        await EndAsync(rig, fresh, freshRun);
    }

    [Theory]
    [InlineData(AgentMessageTypes.PcAppsV1, """{"apps":[],"at":"2026-11-10T12:00:00Z"}""")]
    [InlineData(AgentMessageTypes.PcVolumeStateV1, """{"level":10,"muted":false,"at":"2026-11-10T12:00:00Z"}""")]
    [InlineData(AgentMessageTypes.AgentHelloV1, """{"agentVersion":"1.0.0","capabilities":["tv.remote"]}""")]
    public async Task AnEventOfTheLinkThatLeaves_IsDropped_EvenWhenItNamesARequestInCourse(string type, string body)
    {
        var handler = new RecordingHandler();
        var rig = new Rig(handlers: handler);
        var request = Guid.CreateVersion7();
        var (old, oldRun, fresh, freshRun) = await HandOverWithARequestInCourseAsync(rig, request);
        await WaitUntil(() => rig.Presence.Get(Slug)!.HelloAt is not null, "the hello of the new link");
        var before = rig.Presence.Get(Slug);

        old.Push(Valid(type, body, request));
        await Finish(oldRun, old);

        handler.Seen.Should().BeEmpty();
        rig.Presence.Get(Slug).Should().Be(before, "only the current link speaks for the PC");
        await EndAsync(rig, fresh, freshRun);
    }

    [Fact]
    public async Task ARevokedLink_DeliversNoContent_EvenAfterAHandover()
    {
        var handler = new RecordingHandler();
        var rig = new Rig(handlers: handler);
        var request = Guid.CreateVersion7();
        var (old, oldRun, fresh, freshRun) = await HandOverWithARequestInCourseAsync(rig, request);

        await rig.Connections.CloseAsync(Slug, AgentCloseReason.Revoked, Ct);
        old.Push(Clipboard(request));
        await oldRun.WaitAsync(TimeSpan.FromSeconds(5), Ct);

        handler.Seen.Should().BeEmpty();
        old.Closed.Should().Equal(AgentCloseReason.PolicyViolation);
        await EndAsync(rig, fresh, freshRun);
    }

    [Fact]
    public async Task ALinkReplacedWithoutAHandover_DeliversNoContent()
    {
        var handler = new RecordingHandler();
        var rig = new Rig(handlers: handler);
        var (old, oldRun, fresh, freshRun) = await ConnectAsync(rig, candidate: false, oldCompletesOnClose: false);
        var request = Guid.CreateVersion7();
        using var pending = rig.Correlator.Expect(Slug, request);
        pending.TryBeginSend(old).Should().BeTrue();

        old.Push(Clipboard(request));
        await Finish(oldRun, old);

        handler.Seen.Should().BeEmpty();
        await Finish(freshRun, fresh);
    }

    /// <summary>A type that is new in the contract has to be put on one side: a reply left out would be lost in a handover.</summary>
    [Fact]
    public void EveryMessageOfTheAgent_IsEitherAReplyToARequestOrAnEvent()
    {
        string[] events =
        [
            AgentMessageTypes.AgentHelloV1, "agent.keepalive.v1", AgentMessageTypes.AgentDiagnosticsV1,
            AgentMessageTypes.AgentUpdateStatusV1, AgentMessageTypes.PcAppsV1, AgentMessageTypes.PcVolumeStateV1,
            AgentMessageTypes.PcDeviceStateV1, AgentMessageTypes.PcPowerOutcomeV1, AgentMessageTypes.PcRtcClosedV1,
            AgentMessageTypes.PcRtcReconcileV1, AgentMessageTypes.TvPermissionV1, AgentMessageTypes.TvStateV1,
            AgentMessageTypes.TvWatchdogV1,
        ];

        AgentHub.PairedReplies.Should().NotIntersectWith(events);
        AgentMessageDirections.FromAgent.Should()
            .BeEquivalentTo([.. AgentHub.PairedReplies, .. events, AgentMessageTypes.CommandResultV1]);
    }

    /// <summary>The handover happens with a request still without an answer, so the link that leaves is not closed yet.</summary>
    private static Task<(ScriptedSession Old, Task OldRun, ScriptedSession New, Task NewRun)> HandOverWithARequestInCourseAsync(
        Rig rig, Guid request) =>
        HandOverAsync(rig, old =>
        {
            rig.Correlator.Expect(Slug, request).TryBeginSend(old).Should().BeTrue();
            return Task.CompletedTask;
        });

    private static async Task EndAsync(Rig rig, ScriptedSession fresh, Task freshRun)
    {
        rig.Correlator.FailAll(Slug);
        fresh.EndOfStream();
        await AdvanceUntil(rig, freshRun);
        await freshRun.WaitAsync(TimeSpan.FromSeconds(5), Ct);
    }
}
