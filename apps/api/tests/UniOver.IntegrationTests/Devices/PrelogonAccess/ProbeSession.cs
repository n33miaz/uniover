using System.Collections;
using System.Text.Json;
using System.Threading.Channels;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.Modules.Devices.Features.PrelogonAccess;
using UniOver.Modules.Devices.Ports;

namespace UniOver.IntegrationTests.Devices.PrelogonAccess;

/// <summary>
/// The channel of the component without a socket: the test decides when a frame that waits in the queue gets its turn, and answers
/// straight to the registry of the real API.
/// </summary>
internal sealed class ProbeSession : IAgentSession
{
    private readonly Channel<JsonElement> _written = Channel.CreateUnbounded<JsonElement>();
    private readonly TaskCompletionSource _queued = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource _turn = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly PrelogonConnections _connections;
    private volatile bool _holding;
    private volatile bool _failing;

    private ProbeSession(string slug, PrelogonConnections connections)
    {
        AgentId = slug;
        _connections = connections;
    }

    public string AgentId { get; }

    /// <summary>Completes when a frame is waiting in the queue, after <see cref="Hold"/>.</summary>
    public Task Queued => _queued.Task;

    /// <summary>Whether the API closed this channel, and how.</summary>
    public AgentCloseReason? Closed { get; private set; }

    /// <summary>How many frames left and were not read by the test.</summary>
    public int Written => _written.Reader.Count;

    public static ProbeSession Ready(TransportApp app)
    {
        var connections = app.App.Services.GetRequiredService<PrelogonConnections>();
        var probe = new ProbeSession(app.Agent.Slug, connections);
        if (!connections.TryAttach(probe, connections.BeginAdmission(), out _))
        {
            throw new InvalidOperationException("The probe did not take the place of the PC.");
        }

        probe.Report("ready");
        return probe;
    }

    public void Report(string state) => _connections.RecordState(this, state);

    public void Hold() => _holding = true;

    /// <summary>From now on a frame starts to leave and the sending fails: nobody knows whether the PC received it.</summary>
    public void FailSending() => _failing = true;

    /// <summary>The queue moves: the frames that wait reach their turn.</summary>
    public void Release() => _turn.TrySetResult();

    public async Task<JsonElement> NextAsync() =>
        await _written.Reader.ReadAsync(TestContext.Current.CancellationToken).AsTask().WaitAsync(FakeAgent.Patience);

    /// <summary>Answers the offer as the PC does.</summary>
    public void Answer(JsonElement offer, string sdp, IReadOnlyList<string> keyIds)
    {
        var id = offer.GetProperty("id").GetGuid();
        var setup = Guid.Parse(FakePrelogonService.SessionOf(offer));
        _connections.Answer(this, setup, id, sdp);
        _connections.Challenge(this, setup, id, new PrelogonChallenge(1, keyIds, Convert.FromHexString(PrelogonApp.NewCode())));
    }

    public ValueTask<byte[]?> ReceiveAsync(CancellationToken cancellationToken) => ValueTask.FromResult<byte[]?>(null);

    public ValueTask<bool> SendAsync(ReadOnlyMemory<byte> envelope, CancellationToken cancellationToken)
    {
        _written.Writer.TryWrite(JsonSerializer.Deserialize<JsonElement>(envelope.Span));
        return ValueTask.FromResult(true);
    }

    public async ValueTask<bool> SendWhileAsync(
        ReadOnlyMemory<byte> envelope, Func<Action, bool> permit, CancellationToken cancellationToken)
    {
        if (_holding)
        {
            _queued.TrySetResult();
            await _turn.Task.WaitAsync(FakeAgent.Patience, cancellationToken);
        }

        return permit(() => _written.Writer.TryWrite(JsonSerializer.Deserialize<JsonElement>(envelope.Span))) && !_failing;
    }

    public Task CloseAsync(AgentCloseReason reason, CancellationToken cancellationToken)
    {
        Closed = reason;
        return Task.CompletedTask;
    }

    public ValueTask DisposeAsync() => ValueTask.CompletedTask;
}

/// <summary>The keys of a challenge. Reading them is the last thing the API does before it answers the app: it runs the action there.</summary>
internal sealed class KeyIdsReadWith(string keyId, Action whenRead) : IReadOnlyList<string>
{
    public int Count => 1;

    public string this[int index] => keyId;

    public IEnumerator<string> GetEnumerator()
    {
        whenRead();
        yield return keyId;
    }

    IEnumerator IEnumerable.GetEnumerator() => GetEnumerator();
}
