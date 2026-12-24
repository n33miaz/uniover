using System.Diagnostics;
using System.Net.WebSockets;
using System.Threading.Channels;
using AwesomeAssertions;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Ports;
using UniOver.Modules.Devices.Transport.WebSocket;

namespace UniOver.Modules.Devices.Tests.Transport;

/// <summary>
/// Soquete que só faz o que o teste manda: o envio pode ficar pendurado sem falhar (agente que parou de ler, buffer de
/// TCP cheio) e o outro lado só responde ao fechamento quando o teste quer. Nada de rede.
/// </summary>
internal sealed class FakeWebSocket(bool sendHangs, bool abortUnblocksSend) : System.Net.WebSockets.WebSocket
{
    private readonly TaskCompletionSource _sendStarted = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource _sendGate = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource<WebSocketReceiveResult> _incoming = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly List<byte[]> _sent = [];
    private readonly Channel<byte[]> _sentSignal = Channel.CreateUnbounded<byte[]>();
    private readonly List<(WebSocketCloseStatus Status, string? Reason)> _closes = [];
    private WebSocketState _state = WebSocketState.Open;
    private int _abortCalls;

    public override WebSocketCloseStatus? CloseStatus => null;

    public override string? CloseStatusDescription => null;

    public override WebSocketState State => _state;

    public override string? SubProtocol => null;

    /// <summary>Completa quando o escritor da sessão entrou no envio (e, portanto, segura o cadeado de escrita).</summary>
    public Task SendStarted => _sendStarted.Task;

    public int AbortCalls => Volatile.Read(ref _abortCalls);

    public IReadOnlyList<byte[]> Sent => _sent;

    /// <summary>Completes with the next frame that went out, in order, so tests need not poll <see cref="Sent"/>.</summary>
    public Task<byte[]> NextSentAsync(CancellationToken cancellationToken) => _sentSignal.Reader.ReadAsync(cancellationToken).AsTask();

    public IReadOnlyList<(WebSocketCloseStatus Status, string? Reason)> Closes => _closes;

    /// <summary>O agente "responde" ao fechamento: o próximo <c>ReceiveAsync</c> devolve o quadro de fechamento.</summary>
    public void PeerClosesOutput()
    {
        _state = _state == WebSocketState.CloseSent ? _state : WebSocketState.CloseReceived;
        _incoming.TrySetResult(new WebSocketReceiveResult(0, WebSocketMessageType.Close, true, WebSocketCloseStatus.NormalClosure, "bye"));
    }

    /// <summary>Solta um envio pendurado (para o teste não deixar tarefa presa quando ele falha).</summary>
    public void ReleaseSend() => _sendGate.TrySetResult();

    public override void Abort()
    {
        Interlocked.Increment(ref _abortCalls);
        _state = WebSocketState.Aborted;
        _incoming.TrySetException(new WebSocketException(WebSocketError.ConnectionClosedPrematurely));
        if (abortUnblocksSend)
        {
            _sendGate.TrySetException(new WebSocketException(WebSocketError.ConnectionClosedPrematurely));
        }
    }

    public override async Task SendAsync(
        ArraySegment<byte> buffer, WebSocketMessageType messageType, bool endOfMessage, CancellationToken cancellationToken)
    {
        _sendStarted.TrySetResult();
        if (sendHangs)
        {
            // Ignora o token de propósito: é o pior caso, um envio que nem o cancelamento solta.
            await _sendGate.Task;
        }

        var frame = buffer.ToArray();
        _sent.Add(frame);
        _sentSignal.Writer.TryWrite(frame);
    }

    public override async Task<WebSocketReceiveResult> ReceiveAsync(ArraySegment<byte> buffer, CancellationToken cancellationToken)
    {
        var result = await _incoming.Task.WaitAsync(cancellationToken);
        if (result.MessageType == WebSocketMessageType.Close && _state == WebSocketState.CloseSent)
        {
            _state = WebSocketState.Closed;
        }

        return result;
    }

    public override Task CloseOutputAsync(WebSocketCloseStatus closeStatus, string? statusDescription, CancellationToken cancellationToken)
    {
        // Um soquete de verdade não fecha com o token já cancelado.
        cancellationToken.ThrowIfCancellationRequested();
        _closes.Add((closeStatus, statusDescription));
        _state = _state == WebSocketState.CloseReceived ? WebSocketState.Closed : WebSocketState.CloseSent;
        return Task.CompletedTask;
    }

    public override Task CloseAsync(WebSocketCloseStatus closeStatus, string? statusDescription, CancellationToken cancellationToken) =>
        CloseOutputAsync(closeStatus, statusDescription, cancellationToken);

    public override void Dispose()
    {
    }
}

/// <summary>
/// O fechamento da sessão do agente nunca fica sem prazo: um envio que não termina nem falha (agente que parou de ler)
/// não pode segurar a revogação ou a substituição da sessão para sempre.
/// </summary>
public sealed class WebSocketSessionCloseTests
{
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(10);

    private static readonly DevicesTransportOptions OneSecondGrace = new() { CloseGraceSeconds = 1 };

    /// <summary>With no grace every bounded wait ends at once: only a wait outside the grace could delay the abort.</summary>
    private static readonly DevicesTransportOptions NoGrace = new() { CloseGraceSeconds = 0 };

    /// <summary>Longer than <see cref="Patience"/>: a close that waits for the whole grace fails the test.</summary>
    private static readonly DevicesTransportOptions GraceBeyondPatience = new() { CloseGraceSeconds = 30 };

    /// <summary>Below the 250 ms the session always keeps for the close frame: a close this quick cannot have used them up.</summary>
    private static readonly TimeSpan WithinTheFrameMinimum = TimeSpan.FromMilliseconds(200);

    private static readonly byte[] Frame = "{}"u8.ToArray();

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Close_WhenTheWriterIsStuckInASend_AbortsTheSocketWithinTheGrace_AndTheSessionIsReleased(bool abortUnblocksSend)
    {
        var socket = new FakeWebSocket(sendHangs: true, abortUnblocksSend);
        await using var session = new WebSocketAgentSession("pc-casa", socket, OneSecondGrace);
        try
        {
            (await session.SendAsync(Frame, TestContext.Current.CancellationToken)).Should().BeTrue();
            await socket.SendStarted.WaitAsync(Patience, TestContext.Current.CancellationToken);

            await session.CloseAsync(AgentCloseReason.Revoked, CancellationToken.None).WaitAsync(Patience, TestContext.Current.CancellationToken);

            socket.AbortCalls.Should().BeGreaterThan(0, "sem conseguir fechar com educação, derruba a conexão");
            socket.State.Should().Be(WebSocketState.Aborted);

            // A leitura que ficaria presa num socket derrubado é liberada, e a sessão pode ser descartada e concluída.
            await session.DisposeAsync().AsTask().WaitAsync(Patience, TestContext.Current.CancellationToken);
            await session.Completion.WaitAsync(Patience, TestContext.Current.CancellationToken);
        }
        finally
        {
            socket.ReleaseSend();
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Close_WhenTheWriterIsStuckInASend_WaitsForNothingBeyondTheGrace(bool abortUnblocksSend)
    {
        var socket = new FakeWebSocket(sendHangs: true, abortUnblocksSend);
        await using var session = new WebSocketAgentSession("pc-casa", socket, NoGrace);
        try
        {
            (await session.SendAsync(Frame, TestContext.Current.CancellationToken)).Should().BeTrue();
            await socket.SendStarted.WaitAsync(Patience, TestContext.Current.CancellationToken);

            var closing = session.CloseAsync(AgentCloseReason.Revoked, CancellationToken.None);

            socket.AbortCalls.Should().BeGreaterThan(0, "o cadeado de escrita também tem prazo, e ele é só a graça");
            await closing.WaitAsync(Patience, TestContext.Current.CancellationToken);
        }
        finally
        {
            socket.ReleaseSend();
        }
    }

    [Fact]
    public async Task AnswerClose_WhenTheWriterIsStuckInASend_WaitsForNothingBeyondTheGrace()
    {
        var socket = new FakeWebSocket(sendHangs: true, abortUnblocksSend: false);
        await using var session = new WebSocketAgentSession("pc-casa", socket, NoGrace);
        try
        {
            (await session.SendAsync(Frame, TestContext.Current.CancellationToken)).Should().BeTrue();
            await socket.SendStarted.WaitAsync(Patience, TestContext.Current.CancellationToken);

            socket.PeerClosesOutput();
            var reading = session.ReceiveAsync(TestContext.Current.CancellationToken).AsTask();

            socket.AbortCalls.Should().BeGreaterThan(0, "o leitor só espera a graça pelo cadeado de escrita");
            (await reading.WaitAsync(Patience, TestContext.Current.CancellationToken)).Should().BeNull();
        }
        finally
        {
            socket.ReleaseSend();
        }
    }

    [Fact]
    public async Task AnswerClose_WhenTheWriterIsStuckInASend_DoesNotHoldTheReaderForever()
    {
        var socket = new FakeWebSocket(sendHangs: true, abortUnblocksSend: false);
        await using var session = new WebSocketAgentSession("pc-casa", socket, OneSecondGrace);
        try
        {
            (await session.SendAsync(Frame, TestContext.Current.CancellationToken)).Should().BeTrue();
            await socket.SendStarted.WaitAsync(Patience, TestContext.Current.CancellationToken);

            // O agente pede o fechamento enquanto o escritor está preso: o leitor responde ao quadro e termina.
            socket.PeerClosesOutput();
            var read = await session.ReceiveAsync(TestContext.Current.CancellationToken).AsTask().WaitAsync(Patience, TestContext.Current.CancellationToken);

            read.Should().BeNull();
            socket.AbortCalls.Should().BeGreaterThan(0);
        }
        finally
        {
            socket.ReleaseSend();
        }
    }

    [Fact]
    public async Task Close_WhenTheWriterIsIdle_DeliversTheQueuedFrameAndClosesWithTheCodeWithoutAborting()
    {
        var socket = new FakeWebSocket(sendHangs: false, abortUnblocksSend: false);
        await using var session = new WebSocketAgentSession("pc-casa", socket, GraceBeyondPatience);
        (await session.SendAsync(Frame, TestContext.Current.CancellationToken)).Should().BeTrue();

        await session.CloseAsync(AgentCloseReason.Revoked, CancellationToken.None).WaitAsync(Patience, TestContext.Current.CancellationToken);

        socket.Sent.Should().ContainSingle("a resposta que já estava na fila precede o fechamento");
        socket.Closes.Should().Equal([((WebSocketCloseStatus)4403, "revoked")]);
        socket.AbortCalls.Should().Be(0, "o caminho normal não derruba a conexão");

        // O agente responde ao fechamento: o descarte termina sem esperar a graça inteira e sem abortar.
        socket.PeerClosesOutput();
        await session.DisposeAsync().AsTask().WaitAsync(Patience, TestContext.Current.CancellationToken);
    }

    [Fact]
    public async Task Close_WithAnAlreadyCancelledToken_StillClosesTheSocket_AndALaterCloseIsSafe()
    {
        var socket = new FakeWebSocket(sendHangs: false, abortUnblocksSend: false);
        await using var session = new WebSocketAgentSession("pc-casa", socket, GraceBeyondPatience);
        using var cancelled = new CancellationTokenSource();
        await cancelled.CancelAsync();

        await session.CloseAsync(AgentCloseReason.Revoked, cancelled.Token).WaitAsync(Patience, TestContext.Current.CancellationToken);
        await session.CloseAsync(AgentCloseReason.Revoked, CancellationToken.None).WaitAsync(Patience, TestContext.Current.CancellationToken);

        socket.PeerClosesOutput();
        socket.Closes.Should().ContainSingle("a revogação já gravada não pode deixar a conexão aberta por causa de um cancelamento");
    }

    [Fact]
    public async Task Close_WithAZeroGrace_StillWritesTheCloseFrame()
    {
        FakeWebSocket socket;
        TimeSpan elapsed;
        do
        {
            // A machine that stalls for the whole minimum cancels the frame by itself. That attempt proves nothing, so only a
            // written frame or a quick close decides: a token that is born cancelled still fails in the quick one.
            TestContext.Current.CancellationToken.ThrowIfCancellationRequested();
            socket = new FakeWebSocket(sendHangs: false, abortUnblocksSend: false);
            await using var session = new WebSocketAgentSession("pc-casa", socket, NoGrace);
            var clock = Stopwatch.StartNew();
            await session.CloseAsync(AgentCloseReason.Revoked, CancellationToken.None).WaitAsync(Patience, TestContext.Current.CancellationToken);
            elapsed = clock.Elapsed;
        }
        while (socket.Closes.Count == 0 && elapsed >= WithinTheFrameMinimum);

        socket.Closes.Should().ContainSingle("graça zero não pode cancelar o quadro de fechamento antes de sair");
    }
}
