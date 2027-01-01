using System.Net.WebSockets;
using System.Text;
using AwesomeAssertions;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Ports;
using UniOver.Modules.Devices.Transport.WebSocket;

namespace UniOver.IntegrationTests.Devices.PrelogonAccess;

/// <summary>A frame with a condition: what counts is the moment it is written to the socket, not the one it entered the queue.</summary>
public sealed class SendWhileTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task AFrameInTheQueue_LeavesOnlyIfItsConditionStillHolds(bool holds)
    {
        using var socket = new HeldSocket();
        await using var session = Session(socket);
        IAgentSession port = session;
        (await session.SendAsync("first"u8.ToArray(), Ct)).Should().BeTrue();
        await socket.Started.WaitAsync(FakeAgent.Patience, Ct);

        var wanted = true;
        var sending = port.SendWhileAsync("second"u8.ToArray(), write => Volatile.Read(ref wanted) && Run(write), Ct).AsTask();
        (await session.SendAsync("third"u8.ToArray(), Ct)).Should().BeTrue();
        Volatile.Write(ref wanted, holds);
        socket.Release();

        (await sending.WaitAsync(FakeAgent.Patience, Ct)).Should().Be(holds);
        await TransportApp.WaitUntilAsync(() => socket.Sent.Contains("third"), "the queue goes on");
        socket.Sent.Should().Equal(holds ? ["first", "second", "third"] : ["first", "third"]);
    }

    [Fact]
    public async Task AFrameInTheQueueOfASessionThatCloses_IsAnsweredAsNotSent()
    {
        using var socket = new HeldSocket();
        await using var session = Session(socket);
        IAgentSession port = session;
        await session.SendAsync("first"u8.ToArray(), Ct);
        await socket.Started.WaitAsync(FakeAgent.Patience, Ct);

        var sending = port.SendWhileAsync("second"u8.ToArray(), Run, Ct).AsTask();
        await session.CloseAsync(AgentCloseReason.Revoked, Ct);

        (await sending.WaitAsync(FakeAgent.Patience, Ct)).Should().BeFalse();
        (await port.SendWhileAsync("late"u8.ToArray(), Run, Ct)).Should().BeFalse();
        socket.Sent.Should().BeEmpty();
    }

    private static WebSocketAgentSession Session(WebSocket socket) => new("pc", socket, new DevicesTransportOptions { CloseGraceSeconds = 1 });

    private static bool Run(Action write)
    {
        write();
        return true;
    }

    /// <summary>The first send waits for the test, or for the end of the socket.</summary>
    private sealed class HeldSocket : WebSocket
    {
        private readonly TaskCompletionSource _started = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly TaskCompletionSource _turn = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly List<string> _sent = [];
        private WebSocketState _state = WebSocketState.Open;

        public Task Started => _started.Task;

        public IReadOnlyList<string> Sent
        {
            get
            {
                lock (_sent)
                {
                    return [.. _sent];
                }
            }
        }

        public override WebSocketCloseStatus? CloseStatus => null;

        public override string? CloseStatusDescription => null;

        public override WebSocketState State => _state;

        public override string? SubProtocol => null;

        public void Release() => _turn.TrySetResult();

        public override async Task SendAsync(
            ArraySegment<byte> buffer, WebSocketMessageType messageType, bool endOfMessage, CancellationToken cancellationToken)
        {
            _started.TrySetResult();
            await _turn.Task.WaitAsync(cancellationToken);
            lock (_sent)
            {
                _sent.Add(Encoding.UTF8.GetString(buffer));
            }
        }

        public override Task<WebSocketReceiveResult> ReceiveAsync(ArraySegment<byte> buffer, CancellationToken cancellationToken) =>
            throw new WebSocketException(WebSocketError.ConnectionClosedPrematurely);

        public override Task CloseAsync(WebSocketCloseStatus closeStatus, string? statusDescription, CancellationToken cancellationToken) =>
            CloseOutputAsync(closeStatus, statusDescription, cancellationToken);

        public override Task CloseOutputAsync(
            WebSocketCloseStatus closeStatus, string? statusDescription, CancellationToken cancellationToken)
        {
            _state = WebSocketState.CloseSent;
            return Task.CompletedTask;
        }

        public override void Abort()
        {
            _state = WebSocketState.Aborted;
            _turn.TrySetException(new WebSocketException(WebSocketError.ConnectionClosedPrematurely));
        }

        public override void Dispose() => _state = WebSocketState.Closed;
    }
}
