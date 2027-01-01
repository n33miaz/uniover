using System.Diagnostics;
using System.Net.WebSockets;
using System.Threading.Channels;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Ports;

namespace UniOver.Modules.Devices.Transport.WebSocket;

/// <summary>
/// Códigos de fechamento que o adaptador usa. Os de aplicação ficam na faixa 4000-4999; o agente decide pelo
/// motivo (texto) e pelo código: <c>revoked</c> (4403) para de reconectar, <c>replaced</c> (4409) espera antes de tentar de novo,
/// <c>server-restart</c> (4411) reconecta na hora (só vai a quem declarou <c>transport.restart.v1</c>).
/// <c>handover</c> (4410) encerra sem reconectar (uma versão nova do mesmo agente assumiu a conexão).
/// </summary>
internal static class CloseCodes
{
    public const WebSocketCloseStatus Replaced = (WebSocketCloseStatus)4409;
    public const WebSocketCloseStatus Handover = (WebSocketCloseStatus)4410;
    public const WebSocketCloseStatus Revoked = (WebSocketCloseStatus)4403;
    public const WebSocketCloseStatus QueueFull = (WebSocketCloseStatus)1013;
    public const WebSocketCloseStatus ServerRestart = (WebSocketCloseStatus)4411;

    public static (WebSocketCloseStatus Status, string Reason) For(AgentCloseReason reason) => reason switch
    {
        AgentCloseReason.Replaced => (Replaced, "replaced"),
        AgentCloseReason.Handover => (Handover, "handover"),
        AgentCloseReason.Revoked => (Revoked, "revoked"),
        AgentCloseReason.PolicyViolation => (WebSocketCloseStatus.PolicyViolation, "policy_violation"),
        AgentCloseReason.Shutdown => ((WebSocketCloseStatus)1012, "service_restart"),
        AgentCloseReason.ServerRestart => (ServerRestart, "server-restart"),
        AgentCloseReason.InternalError => (WebSocketCloseStatus.InternalServerError, "internal_error"),
        _ => (WebSocketCloseStatus.NormalClosure, "closed"),
    };
}

/// <summary>
/// Uma conexão WebSocket de agente. Um leitor (o núcleo, por <see cref="ReceiveAsync"/>) e um escritor (a tarefa
/// de saída, alimentada por uma fila limitada); o fechamento passa pelo mesmo cadeado do escritor porque o
/// WebSocket não aceita duas escritas ao mesmo tempo. Só quadros de texto, até o tamanho máximo.
/// </summary>
internal sealed class WebSocketAgentSession : IAgentSession
{
    private readonly System.Net.WebSockets.WebSocket _socket;
    private readonly DevicesTransportOptions _options;
    private readonly Channel<OutboundFrame> _outbound;
    private readonly SemaphoreSlim _sendLock = new(1, 1);
    private readonly CancellationTokenSource _stop = new();
    private readonly TaskCompletionSource _completion = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly byte[] _buffer = new byte[8192];
    private readonly Task _writer;
    private int _closing;
    private int _disposed;
    private int _droppableQueued;

    public WebSocketAgentSession(
        string agentId, System.Net.WebSockets.WebSocket socket, DevicesTransportOptions options, bool handoverCandidate = false,
        string? remoteIp = null)
    {
        AgentId = agentId;
        IsHandoverCandidate = handoverCandidate;
        RemoteIp = remoteIp;
        _socket = socket;
        _options = options;
        _outbound = Channel.CreateBounded<OutboundFrame>(new BoundedChannelOptions(options.QueueCapacity)
        {
            SingleReader = true,
            SingleWriter = false,
            FullMode = BoundedChannelFullMode.Wait,
        });
        _writer = Task.Run(WriteLoopAsync);
    }

    public string AgentId { get; }

    public bool IsHandoverCandidate { get; }

    public string? RemoteIp { get; }

    /// <summary>Termina quando a sessão foi descartada: o endpoint HTTP só devolve a requisição depois disso.</summary>
    public Task Completion => _completion.Task;

    public async ValueTask<byte[]?> ReceiveAsync(CancellationToken cancellationToken)
    {
        // O cancelamento da leitura é o desligamento da API. Passá-lo ao WebSocket derrubaria a conexão sem quadro de
        // fechamento (o .NET aborta o soquete quando cancelam uma leitura pendente), e o agente nunca veria o 1012 que
        // o manda voltar na hora. Em vez disso o pedido vira um fechamento com educação: a leitura continua até o
        // agente responder, ou até a graça de fechamento derrubar a conexão (ver AbortAfterGraceAsync).
        using var shutdown = cancellationToken.Register(
            static state => _ = ((WebSocketAgentSession)state!).CloseOnShutdownAsync(), this);

        using var message = new MemoryStream();
        while (true)
        {
            ValueWebSocketReceiveResult result;
            try
            {
                result = await _socket.ReceiveAsync(_buffer.AsMemory(), CancellationToken.None);
            }
            catch (Exception ex) when (ex is WebSocketException or ObjectDisposedException)
            {
                // Conexão derrubada sem o aperto de mão de fechamento.
                cancellationToken.ThrowIfCancellationRequested();
                return null;
            }

            switch (result.MessageType)
            {
                case WebSocketMessageType.Close:
                    await AnswerCloseAsync();
                    // Quem pediu o desligamento continua sabendo que foi ele (o fechamento 1012 já saiu).
                    cancellationToken.ThrowIfCancellationRequested();
                    return null;

                case WebSocketMessageType.Binary:
                    await CloseWithAsync(WebSocketCloseStatus.InvalidMessageType, "text_only", CancellationToken.None);
                    return null;
            }

            message.Write(_buffer, 0, result.Count);
            if (message.Length > _options.MaxMessageBytes)
            {
                await CloseWithAsync(WebSocketCloseStatus.MessageTooBig, "message_too_big", CancellationToken.None);
                return null;
            }

            if (result.EndOfMessage)
            {
                return message.ToArray();
            }
        }
    }

    private async Task CloseOnShutdownAsync()
    {
        try
        {
            await CloseAsync(AgentCloseReason.Shutdown, CancellationToken.None);
        }
        catch (Exception ex) when (ex is WebSocketException or OperationCanceledException or ObjectDisposedException)
        {
            // Já caiu: a leitura percebe e termina.
        }
    }

    public ValueTask<bool> SendAsync(ReadOnlyMemory<byte> envelope, CancellationToken cancellationToken) =>
        SendAsync(envelope, droppable: false, cancellationToken);

    /// <summary>
    /// Um movimento puro do mouse (<paramref name="droppable"/>) nunca derruba a conexão: com a fila tomada por movimentos (três
    /// quartos dela) o novo é descartado, e o que envelhece na fila não sai (ver <see cref="WriteLoopAsync"/>). Os demais
    /// envelopes têm sempre o quarto restante; se nem ele basta, o agente não acompanha e a conexão fecha como antes.
    /// </summary>
    public ValueTask<bool> SendAsync(ReadOnlyMemory<byte> envelope, bool droppable, CancellationToken cancellationToken)
    {
        if (Volatile.Read(ref _closing) != 0)
        {
            return ValueTask.FromResult(false);
        }

        if (droppable)
        {
            if (Interlocked.Increment(ref _droppableQueued) > _options.DroppableQueueLimit)
            {
                Interlocked.Decrement(ref _droppableQueued);
                return ValueTask.FromResult(true);
            }

            if (_outbound.Writer.TryWrite(new OutboundFrame(envelope.ToArray(), true, Stopwatch.GetTimestamp())))
            {
                return ValueTask.FromResult(true);
            }

            Interlocked.Decrement(ref _droppableQueued);
            // Fila completa (fechando, ou tomada pelos outros envelopes): o movimento é só descartado.
            return ValueTask.FromResult(Volatile.Read(ref _closing) == 0);
        }

        return ValueTask.FromResult(Enqueue(new OutboundFrame(envelope.ToArray(), false, 0)));
    }

    public async ValueTask<bool> SendWhileAsync(
        ReadOnlyMemory<byte> envelope, Func<Action, bool> permit, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(permit);
        var condition = new SendCondition(permit);
        if (Volatile.Read(ref _closing) != 0 || !Enqueue(new OutboundFrame(envelope.ToArray(), false, 0, condition)))
        {
            return false;
        }

        // The writer may end with the frame still in the queue: then it never leaves.
        await Task.WhenAny(condition.Left.Task, _writer).WaitAsync(cancellationToken);
        return condition.Left.Task.IsCompletedSuccessfully && await condition.Left.Task;
    }

    private bool Enqueue(OutboundFrame frame)
    {
        if (_outbound.Writer.TryWrite(frame))
        {
            return true;
        }

        // Fila cheia: o agente não acompanha. Fecha em vez de acumular memória.
        _ = CloseWithAsync(CloseCodes.QueueFull, "queue_full", CancellationToken.None);
        return false;
    }

    public Task CloseAsync(AgentCloseReason reason, CancellationToken cancellationToken)
    {
        var (status, text) = CloseCodes.For(reason);
        return CloseWithAsync(status, text, cancellationToken);
    }

    public async ValueTask DisposeAsync()
    {
        if (Interlocked.Exchange(ref _disposed, 1) != 0)
        {
            return;
        }

        await CloseWithAsync(WebSocketCloseStatus.NormalClosure, "closed", CancellationToken.None);
        await AwaitPeerCloseAsync();
        await _stop.CancelAsync();
        _socket.Abort();
        _socket.Dispose();
        _completion.TrySetResult();
    }

    /// <summary>
    /// Depois de fechar do nosso lado, espera o agente responder ao fechamento (até o prazo, em tempo real: é prazo de
    /// E/S, não regra de negócio). Derrubar a conexão antes disso faria o agente ver uma queda em vez do código de fechamento.
    /// </summary>
    private async Task AwaitPeerCloseAsync()
    {
        if (_socket.State != WebSocketState.CloseSent)
        {
            return;
        }

        using var grace = new CancellationTokenSource(_options.CloseGrace);
        try
        {
            while (_socket.State == WebSocketState.CloseSent)
            {
                var result = await _socket.ReceiveAsync(_buffer.AsMemory(), grace.Token);
                if (result.MessageType == WebSocketMessageType.Close)
                {
                    break;
                }
            }
        }
        catch (Exception ex) when (ex is OperationCanceledException or WebSocketException or ObjectDisposedException)
        {
            // Sem resposta no prazo ou já caiu: segue para derrubar.
        }
    }

    private async Task WriteLoopAsync()
    {
        try
        {
            await foreach (var frame in _outbound.Reader.ReadAllAsync(_stop.Token))
            {
                if (frame.Droppable)
                {
                    Interlocked.Decrement(ref _droppableQueued);
                    // Um movimento puro que esperou demais (o agente parou de ler) não sai: chegaria em rajada atrasada. Ele é
                    // relativo, então a posição final muda; a troca é aceita, e por isso a rolagem nunca é descartável.
                    if (Stopwatch.GetElapsedTime(frame.EnqueuedAt) > _options.StaleInput)
                    {
                        continue;
                    }
                }

                await _sendLock.WaitAsync(_stop.Token);
                try
                {
                    if (_socket.State != WebSocketState.Open)
                    {
                        return;
                    }

                    if (frame.Condition is { } condition)
                    {
                        await WriteWhileAsync(frame.Json, condition);
                        continue;
                    }

                    await _socket.SendAsync(frame.Json, WebSocketMessageType.Text, true, _stop.Token);
                }
                finally
                {
                    _sendLock.Release();
                }
            }
        }
        catch (Exception ex) when (ex is OperationCanceledException or WebSocketException or ObjectDisposedException)
        {
            // Conexão caiu ou a sessão foi descartada: o leitor percebe e encerra.
        }
    }

    private async Task WriteWhileAsync(ReadOnlyMemory<byte> json, SendCondition condition)
    {
        var sending = ValueTask.CompletedTask;
        var permitted = condition.Permit(() => sending = _socket.SendAsync(json, WebSocketMessageType.Text, true, _stop.Token));
        await sending;
        condition.Left.TrySetResult(permitted);
    }

    private static readonly TimeSpan MinimumCloseFrameWait = TimeSpan.FromMilliseconds(250);

    private async Task CloseWithAsync(WebSocketCloseStatus status, string reason, CancellationToken cancellationToken)
    {
        if (Interlocked.Exchange(ref _closing, 1) != 0)
        {
            return;
        }

        // Deixa a fila de saída esvaziar antes de fechar: a resposta de erro precede o fechamento. Esvaziar a fila e tomar o
        // cadeado de escrita dividem UM prazo (a graça de fechamento): quem chama espera no máximo isso, mesmo com o
        // escritor preso.
        var clock = Stopwatch.StartNew();
        _outbound.Writer.TryComplete();
        try
        {
            await _writer.WaitAsync(_options.CloseGrace, cancellationToken);
        }
        catch (Exception ex) when (ex is TimeoutException or OperationCanceledException)
        {
            // Agente sem ler, ou quem chamou desistiu de esperar: fecha mesmo assim. Já travado em _closing, sair daqui
            // deixaria a conexão aberta para sempre.
        }

        var remaining = _options.CloseGrace - clock.Elapsed;
        if (!await TryTakeSendLockAsync(remaining > TimeSpan.Zero ? remaining : TimeSpan.Zero))
        {
            return;
        }

        try
        {
            if (_socket.State is WebSocketState.Open or WebSocketState.CloseReceived)
            {
                // O prazo é o que sobra da graça de fechamento, não o token de quem chamou: um cancelamento depois de
                // gravar a revogação não pode impedir o fechamento, e a espera total segue sendo uma graça. Com graça
                // zero ou esgotada fica um mínimo, senão o token nasce cancelado e o quadro de fechamento nunca sai.
                var closeRemaining = _options.CloseGrace - clock.Elapsed;
                using var closeBound = new CancellationTokenSource(closeRemaining > MinimumCloseFrameWait ? closeRemaining : MinimumCloseFrameWait);
                await _socket.CloseOutputAsync(status, reason, closeBound.Token);
            }
        }
        catch (Exception ex) when (ex is WebSocketException or OperationCanceledException or ObjectDisposedException)
        {
            // Já caiu: nada a fechar.
        }
        finally
        {
            _sendLock.Release();
        }

        _ = AbortAfterGraceAsync();
    }

    /// <summary>
    /// Toma o cadeado de escrita por no máximo <paramref name="wait"/>. O escritor o segura enquanto espera o envio, e um
    /// agente que parou de ler deixa esse envio pendurado sem falhar; esperar sem prazo faria a revogação ou a substituição
    /// da sessão nunca terminar. Esgotado o prazo, derruba a conexão e cancela o escritor e devolve falso: quem chamou
    /// segue sem escrever, porque já não há como fechar com educação. O cadeado pode continuar preso até o envio reagir ao
    /// abortamento, mas não pode mais atrasar quem está liberando a sessão. O cadeado só é solto por quem o tomou, então no
    /// falso não há nada a soltar.
    /// </summary>
    private async Task<bool> TryTakeSendLockAsync(TimeSpan wait)
    {
        if (await _sendLock.WaitAsync(wait))
        {
            return true;
        }

        _socket.Abort();
        await _stop.CancelAsync();
        return false;
    }

    /// <summary>O agente que não responde ao fechamento é derrubado depois do prazo.</summary>
    private async Task AbortAfterGraceAsync()
    {
        try
        {
            await Task.Delay(_options.CloseGrace, _stop.Token);
            if (_socket.State != WebSocketState.Closed)
            {
                _socket.Abort();
            }
        }
        catch (Exception ex) when (ex is OperationCanceledException or ObjectDisposedException)
        {
            // Sessão descartada antes do prazo.
        }
    }

    private async Task AnswerCloseAsync()
    {
        if (Interlocked.Exchange(ref _closing, 1) != 0)
        {
            return;
        }

        _outbound.Writer.TryComplete();

        // O leitor é quem está aqui: preso no cadeado de um escritor pendurado, a sessão nunca seria concluída.
        if (!await TryTakeSendLockAsync(_options.CloseGrace))
        {
            return;
        }

        try
        {
            if (_socket.State == WebSocketState.CloseReceived)
            {
                await _socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "closed", CancellationToken.None);
            }
        }
        catch (Exception ex) when (ex is WebSocketException or ObjectDisposedException)
        {
            // Já caiu.
        }
        finally
        {
            _sendLock.Release();
        }
    }
}

/// <summary>Um envelope na fila de saída: <c>Droppable</c> é o movimento do mouse, com o instante em que entrou (para a idade).</summary>
/// <remarks>With a <c>Condition</c>, the frame is written only if it allows it when the turn of the frame comes.</remarks>
internal readonly record struct OutboundFrame(
    ReadOnlyMemory<byte> Json, bool Droppable, long EnqueuedAt, SendCondition? Condition = null);

/// <summary>The condition of a frame, and whether it left.</summary>
internal sealed class SendCondition(Func<Action, bool> permit)
{
    public Func<Action, bool> Permit { get; } = permit;

    public TaskCompletionSource<bool> Left { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
}
