using System.Text;
using System.Threading.Channels;
using AwesomeAssertions;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using UniOver.BuildingBlocks.AgentProtocol;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PresenceService;
using UniOver.Modules.Devices.Ports;

namespace UniOver.Modules.Devices.Tests.PresenceService;

/// <summary>Uma conexão roteirizada: o teste entrega os quadros e vê como ela foi fechada.</summary>
internal sealed class ScriptedSession(string agentId) : IAgentSession
{
    private readonly Channel<byte[]?> _inbound = Channel.CreateUnbounded<byte[]?>();

    public string AgentId { get; } = agentId;

    public List<AgentCloseReason> Closes { get; } = [];

    public int Sent { get; private set; }

    public void Receive(string json) => _inbound.Writer.TryWrite(Encoding.UTF8.GetBytes(json));

    public void Hangup() => _inbound.Writer.TryWrite(null);

    public async ValueTask<byte[]?> ReceiveAsync(CancellationToken cancellationToken) =>
        await _inbound.Reader.ReadAsync(cancellationToken);

    public ValueTask<bool> SendAsync(ReadOnlyMemory<byte> envelope, CancellationToken cancellationToken)
    {
        Sent++;
        return ValueTask.FromResult(true);
    }

    public Task CloseAsync(AgentCloseReason reason, CancellationToken cancellationToken)
    {
        Closes.Add(reason);
        _inbound.Writer.TryWrite(null);
        return Task.CompletedTask;
    }

    public ValueTask DisposeAsync() => ValueTask.CompletedTask;
}

/// <summary>Uma conexão cujo fechamento falha: o socket não pôde ser fechado.</summary>
internal sealed class FailingCloseSession(string agentId) : IAgentSession
{
    public string AgentId { get; } = agentId;

    public ValueTask<byte[]?> ReceiveAsync(CancellationToken cancellationToken) => ValueTask.FromResult<byte[]?>(null);

    public ValueTask<bool> SendAsync(ReadOnlyMemory<byte> envelope, CancellationToken cancellationToken) => ValueTask.FromResult(true);

    public Task CloseAsync(AgentCloseReason reason, CancellationToken cancellationToken) => throw new OperationCanceledException(cancellationToken);

    public int Disposals { get; private set; }

    public bool DisposeThrows { get; init; }

    public ValueTask DisposeAsync()
    {
        Disposals++;
        return DisposeThrows ? throw new InvalidOperationException("dispose") : ValueTask.CompletedTask;
    }
}

internal sealed class CapturingLogger<T> : ILogger<T>
{
    public List<(LogLevel Level, string Message)> Entries { get; } = [];

    public IDisposable? BeginScope<TState>(TState state)
        where TState : notnull => null;

    public bool IsEnabled(LogLevel logLevel) => true;

    public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
        Entries.Add((logLevel, formatter(state, exception)));
}

public class PresenceServiceTests
{
    private static readonly DateTimeOffset Start = new(2026, 12, 4, 9, 0, 0, TimeSpan.Zero);
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(10);

    private static string State(
        string source = "agent:pc-casa",
        string type = "presence.state.v1",
        string session = "none",
        string agent = "stopped",
        long uptime = 600,
        string target = "api") =>
        $$"""
        { "v": 1, "id": "{{Guid.CreateVersion7()}}", "type": "{{type}}", "source": "{{source}}", "target": "{{target}}",
          "ts": "2026-12-04T09:00:00Z", "correlationId": null,
          "body": { "uptimeSeconds": {{uptime}}, "session": "{{session}}", "agent": "{{agent}}", "serviceVersion": "0.79.1+3f2a9c1d" } }
        """;

    private static (PresenceServiceChannel Channel, PresenceServiceStates States, FakeTimeProvider Time) Rig()
    {
        var time = new FakeTimeProvider(Start);
        var states = new PresenceServiceStates();
        var channel = new PresenceServiceChannel(new AgentEnvelopeValidator(), states, time, NullLogger<PresenceServiceChannel>.Instance);
        return (channel, states, time);
    }

    private static async Task Eventually(Func<bool> condition)
    {
        var deadline = DateTime.UtcNow + Patience;
        while (!condition())
        {
            DateTime.UtcNow.Should().BeBefore(deadline, "a condição deveria ter sido atingida");
            await Task.Delay(10, TestContext.Current.CancellationToken);
        }
    }

    [Fact]
    public async Task AValidState_IsKept_WithBootTimeFromTheApiClock_AndGoesAwayWhenTheConnectionEnds()
    {
        var (channel, states, _) = Rig();
        var session = new ScriptedSession("pc-casa");
        var run = channel.RunAsync(session, states.BeginAdmission(), TestContext.Current.CancellationToken);

        session.Receive(State(session: "locked", agent: "running", uptime: 3600));
        await Eventually(() => states.Get("pc-casa") is not null);

        var report = states.Get("pc-casa")!;
        report.BootedAt.Should().Be(Start.AddHours(-1), "o relógio é o da API, nunca o do PC");
        report.Session.Should().Be("locked");
        report.Agent.Should().Be("running");
        report.ServiceVersion.Should().Be("0.79.1+3f2a9c1d");
        report.ReportedAt.Should().Be(Start);

        session.Hangup();
        await run.WaitAsync(Patience, TestContext.Current.CancellationToken);
        states.Get("pc-casa").Should().BeNull("sem a conexão do serviço, a lista volta a mostrar só o agente");
        session.Sent.Should().Be(0, "a API nunca escreve no canal de presença");
    }

    [Theory]
    [InlineData("agent.keepalive.v1", "agent:pc-casa")]
    [InlineData("presence.state.v1", "agent:outro-pc")]
    public async Task AnythingButTheOwnPresenceState_ClosesTheConnectionByPolicy(string type, string source)
    {
        var (channel, states, _) = Rig();
        var session = new ScriptedSession("pc-casa");
        var run = channel.RunAsync(session, states.BeginAdmission(), TestContext.Current.CancellationToken);

        var frame = type == "agent.keepalive.v1"
            ? """{ "v": 1, "id": "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e9f", "type": "agent.keepalive.v1", "source": "agent:pc-casa", "target": "api", "ts": "2026-12-04T09:00:00Z", "correlationId": null, "body": {} }"""
            : State(source: source);
        session.Receive(frame);
        await run.WaitAsync(Patience, TestContext.Current.CancellationToken);

        session.Closes.Should().Equal(AgentCloseReason.PolicyViolation);
        states.Get("pc-casa").Should().BeNull();
    }

    [Fact]
    public async Task AFrameOutsideTheContract_ClosesTheConnectionByPolicy()
    {
        var (channel, states, _) = Rig();
        var session = new ScriptedSession("pc-casa");
        var run = channel.RunAsync(session, states.BeginAdmission(), TestContext.Current.CancellationToken);

        session.Receive(State(session: "away"));
        await run.WaitAsync(Patience, TestContext.Current.CancellationToken);

        session.Closes.Should().Equal(AgentCloseReason.PolicyViolation);
    }

    [Fact]
    public async Task ANewConnection_ReplacesTheOldOne_AndOnlyTheCurrentOneWritesOrClears()
    {
        var (channel, states, _) = Rig();
        var first = new ScriptedSession("pc-casa");
        var firstRun = channel.RunAsync(first, states.BeginAdmission(), TestContext.Current.CancellationToken);
        first.Receive(State(session: "open"));
        await Eventually(() => states.Get("pc-casa")?.Session == "open");

        var second = new ScriptedSession("pc-casa");
        var secondRun = channel.RunAsync(second, states.BeginAdmission(), TestContext.Current.CancellationToken);
        await firstRun.WaitAsync(Patience, TestContext.Current.CancellationToken);

        first.Closes.Should().Equal(AgentCloseReason.Replaced);
        states.Get("pc-casa").Should().BeNull("a conexão nova ainda não relatou nada, e a antiga não apaga a nova");

        second.Receive(State(session: "none"));
        await Eventually(() => states.Get("pc-casa")?.Session == "none");

        second.Hangup();
        await secondRun.WaitAsync(Patience, TestContext.Current.CancellationToken);
        states.Get("pc-casa").Should().BeNull();
    }

    [Fact]
    public async Task CloseAsync_ClosesTheLiveConnection_WithTheGivenReason()
    {
        var (channel, states, _) = Rig();
        var session = new ScriptedSession("pc-casa");
        var run = channel.RunAsync(session, states.BeginAdmission(), TestContext.Current.CancellationToken);
        await Eventually(() => states.TryGetSession("pc-casa", out _));

        await states.CloseAsync("pc-casa", AgentCloseReason.Revoked, TestContext.Current.CancellationToken);
        await run.WaitAsync(Patience, TestContext.Current.CancellationToken);

        session.Closes.Should().Equal(AgentCloseReason.Revoked);
        states.TryGetSession("pc-casa", out _).Should().BeFalse();
    }

    [Fact]
    public async Task CloseAsync_WhenTheRevokedConnectionCannotBeClosed_StillDetachesIt()
    {
        var states = new PresenceServiceStates();
        var session = new FailingCloseSession("pc-casa");
        states.TryAttach(session, states.BeginAdmission(), out _).Should().BeTrue();

        await states.CloseAsync("pc-casa", AgentCloseReason.Revoked, TestContext.Current.CancellationToken);

        states.TryGetSession("pc-casa", out _).Should().BeFalse("a revogação já foi gravada: a conexão não pode ficar no ar");
        session.Disposals.Should().Be(1, "a conexão que não fechou ainda é descartada");
    }

    [Fact]
    public async Task CloseAsync_WhenTheRevokedConnectionCannotBeDisposed_LogsAWarningNamingTheAgent()
    {
        var logger = new CapturingLogger<PresenceServiceStates>();
        var states = new PresenceServiceStates(logger);
        var session = new FailingCloseSession("pc-casa") { DisposeThrows = true };
        states.TryAttach(session, states.BeginAdmission(), out _).Should().BeTrue();

        await states.CloseAsync("pc-casa", AgentCloseReason.Revoked, TestContext.Current.CancellationToken);

        states.TryGetSession("pc-casa", out _).Should().BeFalse();
        logger.Entries.Should().ContainSingle(e => e.Level == LogLevel.Warning && e.Message.Contains("pc-casa", StringComparison.Ordinal));
    }

    [Fact]
    public async Task ARevocation_BetweenTheValidationAndTheAttach_RefusesTheConnection()
    {
        var (channel, states, _) = Rig();
        var admitted = states.BeginAdmission();

        // A revogação termina antes do registro: não há conexão para fechar, e a que entra depois tem de ser recusada.
        await states.CloseAsync("pc-casa", AgentCloseReason.Revoked, TestContext.Current.CancellationToken);
        var session = new ScriptedSession("pc-casa");
        await channel.RunAsync(session, admitted, TestContext.Current.CancellationToken).WaitAsync(Patience, TestContext.Current.CancellationToken);

        session.Closes.Should().Equal(AgentCloseReason.Revoked);
        states.TryGetSession("pc-casa", out _).Should().BeFalse();
        states.Get("pc-casa").Should().BeNull();
    }

    [Fact]
    public async Task AConnectionValidatedAfterTheRevocation_IsAccepted()
    {
        var (channel, states, _) = Rig();
        await states.CloseAsync("pc-casa", AgentCloseReason.Revoked, TestContext.Current.CancellationToken);

        // Um token emitido depois da revogação (uma reinstalação) abre com uma marca já posterior a ela.
        var session = new ScriptedSession("pc-casa");
        var run = channel.RunAsync(session, states.BeginAdmission(), TestContext.Current.CancellationToken);
        session.Receive(State(session: "open"));
        await Eventually(() => states.Get("pc-casa")?.Session == "open");

        session.Closes.Should().BeEmpty();
        session.Hangup();
        await run.WaitAsync(Patience, TestContext.Current.CancellationToken);
    }

    [Fact]
    public async Task ARevocationOfAnotherAgent_OrACloseThatIsNotARevocation_DoesNotRefuseTheConnection()
    {
        var (channel, states, _) = Rig();
        var admitted = states.BeginAdmission();
        await states.CloseAsync("outro-pc", AgentCloseReason.Revoked, TestContext.Current.CancellationToken);
        await states.CloseAsync("pc-casa", AgentCloseReason.Replaced, TestContext.Current.CancellationToken);

        var session = new ScriptedSession("pc-casa");
        var run = channel.RunAsync(session, admitted, TestContext.Current.CancellationToken);
        await Eventually(() => states.TryGetSession("pc-casa", out _));

        session.Closes.Should().BeEmpty();
        session.Hangup();
        await run.WaitAsync(Patience, TestContext.Current.CancellationToken);
    }

    [Fact]
    public async Task ApiShutdown_EndsTheConnectionQuietly()
    {
        var (channel, states, _) = Rig();
        var session = new ScriptedSession("pc-casa");
        using var stopping = new CancellationTokenSource();
        var run = channel.RunAsync(session, states.BeginAdmission(), stopping.Token);
        await Eventually(() => states.TryGetSession("pc-casa", out _));

        await stopping.CancelAsync();
        await run.WaitAsync(Patience, TestContext.Current.CancellationToken);

        states.TryGetSession("pc-casa", out _).Should().BeFalse();
    }

    [Fact]
    public async Task ARevocation_WithNoAdmissionPending_IsNotKept()
    {
        var states = new PresenceServiceStates();

        foreach (var agent in new[] { "pc-casa", "pc-sala", "pc-quarto" })
        {
            await states.CloseAsync(agent, AgentCloseReason.Revoked, TestContext.Current.CancellationToken);
        }

        states.TrackedRevocations.Should().Be(0, "sem abertura pendente, nenhuma revogação precisa ficar na memória");
    }

    [Fact]
    public async Task APendingAdmission_KeepsTheRevocation_WhileOtherAdmissionsComeAndGo()
    {
        var states = new PresenceServiceStates();
        var admitted = states.BeginAdmission();
        var sameMark = states.BeginAdmission();
        await states.CloseAsync("pc-casa", AgentCloseReason.Revoked, TestContext.Current.CancellationToken);

        // Outras aberturas saem (pelo registro e sem ele, até duas vezes): nenhuma solta a que ainda está pendente.
        sameMark.Dispose();
        sameMark.Dispose();
        var later = states.BeginAdmission();
        states.TryAttach(new ScriptedSession("pc-casa"), later, out _).Should().BeTrue();
        later.Dispose();

        states.TrackedRevocations.Should().Be(1);
        states.TryAttach(new ScriptedSession("pc-casa"), admitted, out _).Should().BeFalse();
        states.TrackedRevocations.Should().Be(0, "a última abertura anterior à revogação saiu");
    }

    [Fact]
    public async Task ARevocation_IsDropped_WhenTheAdmissionEndsWithoutAttaching()
    {
        var states = new PresenceServiceStates();
        var older = states.BeginAdmission();
        await states.CloseAsync("pc-casa", AgentCloseReason.Revoked, TestContext.Current.CancellationToken);
        var newer = states.BeginAdmission();
        await states.CloseAsync("pc-sala", AgentCloseReason.Revoked, TestContext.Current.CancellationToken);

        older.Dispose();
        states.TrackedRevocations.Should().Be(1, "só a revogação posterior à abertura que sobrou continua");

        newer.Dispose();
        states.TrackedRevocations.Should().Be(0);
    }

    [Fact]
    public void AnAdmissionAlreadyReleased_IsRefused()
    {
        var states = new PresenceServiceStates();
        var admission = states.BeginAdmission();
        admission.Dispose();

        states.TryAttach(new ScriptedSession("pc-casa"), admission, out _).Should().BeFalse();
    }

    [Fact]
    public void Record_FromAReplacedConnection_IsDiscarded()
    {
        var states = new PresenceServiceStates();
        var old = new ScriptedSession("pc-casa");
        var current = new ScriptedSession("pc-casa");
        states.TryAttach(old, states.BeginAdmission(), out var replacedByOld).Should().BeTrue();
        replacedByOld.Should().BeNull();
        states.TryAttach(current, states.BeginAdmission(), out var replacedByCurrent).Should().BeTrue();
        replacedByCurrent.Should().BeSameAs(old);

        states.Record(old, new PresenceServiceReport(Start, "open", "running", "1", Start)).Should().BeFalse();
        states.Detach(old);

        states.TryGetSession("pc-casa", out var live).Should().BeTrue();
        live.Should().BeSameAs(current, "a conexão substituída, ao cair, não tira a atual");
    }
}

public class PresenceTokenDomainTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 4, 9, 0, 0, TimeSpan.Zero);

    private static Agent Paired()
    {
        var agent = Agent.Create(Guid.CreateVersion7(), "pc-casa", "PC", "windows", Guid.CreateVersion7(), Now);
        agent.IssueToken(DeviceSecrets.NewDeviceToken().Hash);
        return agent;
    }

    [Fact]
    public void IssuePresenceToken_LeavesItPending_AndKeepsTheOneInUse()
    {
        var agent = Paired();
        var first = DeviceSecrets.NewPresenceToken().Hash;
        var second = DeviceSecrets.NewPresenceToken().Hash;

        agent.IssuePresenceToken(first, Now);
        agent.PresencePendingHash.Should().Equal(first);
        agent.PresenceTokenHash.Should().BeNull();
        agent.PresenceIssuedAt.Should().Be(Now);

        agent.IssuePresenceToken(second, Now.AddMinutes(1));
        agent.PresencePendingHash.Should().Equal(second, "um pendente nunca usado é trocado pelo novo");
    }

    [Fact]
    public void IssuePresenceToken_IsRefused_BeforeTheDeviceToken_AndForARevokedAgent()
    {
        var unpaired = Agent.Create(Guid.CreateVersion7(), "pc-novo", "PC", "windows", Guid.CreateVersion7(), Now);
        var issueUnpaired = () => unpaired.IssuePresenceToken(DeviceSecrets.NewPresenceToken().Hash, Now);
        issueUnpaired.Should().Throw<InvalidOperationException>();

        var revoked = Paired();
        revoked.Revoke(Now, Guid.CreateVersion7(), "teste");
        var issueRevoked = () => revoked.IssuePresenceToken(DeviceSecrets.NewPresenceToken().Hash, Now);
        issueRevoked.Should().Throw<InvalidOperationException>();
    }

    [Fact]
    public void RevokePresenceToken_ClearsBoth_AndSaysWhetherThereWasOne()
    {
        var agent = Paired();
        agent.RevokePresenceToken().Should().BeFalse();

        agent.IssuePresenceToken(DeviceSecrets.NewPresenceToken().Hash, Now);
        agent.RevokePresenceToken().Should().BeTrue();
        agent.PresencePendingHash.Should().BeNull();
        agent.PresenceTokenHash.Should().BeNull();
    }

    [Fact]
    public void PresenceTokens_HaveTheirOwnPrefix_AndNeitherKindPassesForTheOther()
    {
        var (presence, hash) = DeviceSecrets.NewPresenceToken();
        var device = DeviceSecrets.NewDeviceToken().Token;

        presence.Should().StartWith("uo_prs_");
        DeviceSecrets.HashPresentedPresenceToken(presence).Should().Equal(hash);
        DeviceSecrets.HashPresentedToken(presence).Should().BeNull("o token de presença não tem a forma do token de dispositivo");
        DeviceSecrets.HashPresentedPresenceToken(device).Should().BeNull("o token de dispositivo não tem a forma do token de presença");
        DeviceSecrets.HashPresentedPresenceToken("uo_prs_curto").Should().BeNull();
    }
}
