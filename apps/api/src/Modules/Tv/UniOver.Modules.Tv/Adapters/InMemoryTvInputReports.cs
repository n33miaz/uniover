using System.Collections.Concurrent;
using UniOver.Modules.Tv.Ports;
using UniOver.SharedKernel;

namespace UniOver.Modules.Tv.Adapters;

/// <summary>
/// As listas de entradas à espera, por computador e pedido. É da instância (singleton do módulo) e nada fica guardado: a
/// lista vale para o pedido que a trouxe.
/// </summary>
internal sealed class InMemoryTvInputReports(TimeProvider time) : ITvInputReports
{
    private readonly ConcurrentDictionary<(string Agent, Guid Request), TaskCompletionSource<TvInputList>> _waiting = new();

    public async Task<(TvSendOutcome Outcome, TvInputList? List)> RequestAsync(
        string agentId, Func<Guid, Task<TvSendOutcome>> request, TimeSpan grace, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        var key = (agentId, IdGenerator.NewId());
        var list = new TaskCompletionSource<TvInputList>(TaskCreationOptions.RunContinuationsAsynchronously);
        _waiting[key] = list;
        try
        {
            var outcome = await request(key.Item2);
            return (outcome, outcome.IsDelivered ? await list.Task.WaitAsync(grace, time, cancellationToken) : null);
        }
        catch (TimeoutException)
        {
            return (TvSendOutcome.Failed(TvSendStatus.AgentTimeout), null);
        }
        finally
        {
            _waiting.TryRemove(key, out _);
        }
    }

    public void Complete(string agentId, Guid requestId, TvInputList list)
    {
        if (_waiting.TryGetValue((agentId, requestId), out var waiting))
        {
            waiting.TrySetResult(list);
        }
    }
}
