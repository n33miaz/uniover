using System.Text.Json;
using AwesomeAssertions;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.SharedKernel;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>Para onde vai cada mensagem do agente: a loja certa, e só ela; sem quem a receba, é descartada.</summary>
public sealed class PcControlSupportAgentMessagesTests
{
    private const string Agent = "pc-a";
    private static readonly DateTimeOffset T0 = new(2026, 12, 6, 12, 0, 0, TimeSpan.Zero);
    private static readonly Guid Id = Guid.Parse("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e33");

    private readonly FakeTimeProvider _time = new(T0);
    private readonly PcAppsStore _apps = new();
    private readonly PcRtcAnswers _answers;
    private readonly PcDeviceStates _devices;
    private readonly PcPowerCountdowns _countdowns;
    private readonly FakeGateway _gateway = new();

    public PcControlSupportAgentMessagesTests()
    {
        _answers = new PcRtcAnswers(_time);
        _devices = new PcDeviceStates(_time);
        _countdowns = new PcPowerCountdowns(_time);
        _apps.Set(Agent, [new PcApp("1", "Um")]);
    }

    private PcAgentMessageHandler Handler(PcClipboardInbox? clipboard = null, params string[] capabilities) =>
        new(
            _apps,
            _answers,
            new PcRtcClosures(new PcRtcSessions(_time), null!, null!, null!, null!, _time),
            new PcVolumeStore(),
            _devices,
            clipboard: clipboard,
            powerOutcomes: new PcPowerOutcomeRecorder(_countdowns, null!, null!, _time),
            gateway: _gateway,
            presence: new FakePresence(capabilities));

    private static InboundMessage Message(string type, string body, Guid? correlationId = null) =>
        new(Agent, Guid.CreateVersion7(), type, correlationId, T0, JsonDocument.Parse(body).RootElement.Clone());

    // Uma ação que não vai à auditoria: o desfecho fica resolvido sem banco.
    private static InboundMessage PowerOutcome(string outcome) => Message(
        AgentMessageTypes.PcPowerOutcomeV1,
        $$"""{"countdownId":"{{Id}}","action":"LOGOFF","outcome":"{{outcome}}","at":"2026-12-06T13:00:00Z"}""");

    [Fact]
    public async Task NullMessage_Throws()
    {
        var act = () => Handler().HandleAsync(null!, TestContext.Current.CancellationToken);
        await act.Should().ThrowAsync<ArgumentNullException>();
    }

    [Fact]
    public async Task RtcAnswer_CompletesTheRequestThatWaitsForIt()
    {
        using var pending = _answers.Expect(Agent, Id);

        await Handler().HandleAsync(
            Message(AgentMessageTypes.PcRtcAnswerV1, $$"""{"sessionId":"{{Id}}","sdp":"v=0"}"""), TestContext.Current.CancellationToken);

        (await pending.WaitAsync(TimeSpan.FromSeconds(1), TestContext.Current.CancellationToken)).Should().Be("v=0");
    }

    [Fact]
    public async Task DeviceState_IsKeptForTheAgent_UntilApproved()
    {
        var handler = Handler();

        await handler.HandleAsync(
            Message(AgentMessageTypes.PcDeviceStateV1, """{"deviceId":"d1","state":"denied"}"""), TestContext.Current.CancellationToken);
        _devices.RefusalFor(Agent, "d1").Should().Be(PcProblems.DeviceDeniedCode);
        _devices.RefusalFor("pc-b", "d1").Should().BeNull();

        await handler.HandleAsync(
            Message(AgentMessageTypes.PcDeviceStateV1, """{"deviceId":"d1","state":"approved"}"""), TestContext.Current.CancellationToken);
        _devices.RefusalFor(Agent, "d1").Should().BeNull();
    }

    [Fact]
    public async Task Clipboard_WithoutTheRequestThatReadIt_IsDiscarded()
    {
        var clipboard = new PcClipboardInbox(_time);
        using var pending = clipboard.Expect(Agent, Id, TestContext.Current.CancellationToken);
        var handler = Handler(clipboard);

        await handler.HandleAsync(Message(AgentMessageTypes.PcClipboardV1, """{"text":"x"}"""), TestContext.Current.CancellationToken);
        clipboard.Take(Agent, Id).Should().BeNull();

        await handler.HandleAsync(Message(AgentMessageTypes.PcClipboardV1, """{"text":"x"}""", Id), TestContext.Current.CancellationToken);
        clipboard.Take(Agent, Id).Should().Be("x");
    }

    [Fact]
    public async Task PowerOutcome_IsAcknowledged_OnlyToTheAgentThatDeclaredIt()
    {
        await Handler().HandleAsync(PowerOutcome("failed"), TestContext.Current.CancellationToken);
        _gateway.Sent.Should().BeEmpty();

        await Handler(null, PcMessages.PowerOutcomeAckCapability).HandleAsync(PowerOutcome("failed"), TestContext.Current.CancellationToken);
        var (agent, sent) = _gateway.Sent.Should().ContainSingle().Subject;
        agent.Should().Be(Agent);
        sent.Type.Should().Be(AgentMessageTypes.PcPowerOutcomeAckV1);
        sent.Body.GetProperty("countdownId").GetGuid().Should().Be(Id);
        sent.Body.GetProperty("outcome").GetString().Should().Be("failed");
    }

    [Fact]
    public async Task PowerSchedule_IsRemembered_AndNeverAcknowledged()
    {
        var handler = Handler(null, PcMessages.PowerOutcomeAckCapability);

        await handler.HandleAsync(PowerOutcome("scheduled"), TestContext.Current.CancellationToken);
        _countdowns.ScheduleOf(Agent)!.CountdownId.Should().Be(Id);

        await handler.HandleAsync(PowerOutcome("unscheduled"), TestContext.Current.CancellationToken);
        _countdowns.ScheduleOf(Agent).Should().BeNull();
        _gateway.Sent.Should().BeEmpty();
    }

    [Theory]
    [InlineData(AgentMessageTypes.PcRtcReconcileV1)]
    [InlineData(AgentMessageTypes.PcPowerOutcomeV1)]
    [InlineData(AgentMessageTypes.PcMediaStateV1)]
    [InlineData(AgentMessageTypes.PcClipboardV1)]
    public async Task WithoutTheOptionalReceiver_TheMessageIsDiscarded_AndTheAppsStay(string type)
    {
        var handler = new PcAgentMessageHandler(_apps, _answers, null!, new PcVolumeStore(), _devices);

        await handler.HandleAsync(Message(type, "{}"), TestContext.Current.CancellationToken);

        _apps.Get(Agent).Should().ContainSingle().Which.Id.Should().Be("1");
    }

    private sealed class FakeGateway : IAgentGateway
    {
        public List<(string Agent, OutboundMessage Message)> Sent { get; } = [];

        public Task<Result> SendAsync(string agentId, OutboundMessage message, CancellationToken cancellationToken = default)
        {
            Sent.Add((agentId, message));
            return Task.FromResult(Result.Success());
        }

        public Task<Result<AgentReply>> RequestAsync(
            string agentId, OutboundMessage message, TimeSpan timeout, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();
    }

    private sealed class FakePresence(string[] capabilities) : IAgentPresenceReader
    {
        public AgentPresenceInfo? Get(string agentId) => new(agentId, true, T0, "1.0", capabilities, T0, HelloAt: T0);

        public IReadOnlyList<AgentPresenceInfo> All() => [];

        public TimeSpan ReconnectGrace => TimeSpan.Zero;

        public DateTimeOffset? OfflineSince(string agentId) => null;
    }
}
