using System.Collections.Concurrent;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Adapters;

/// <summary>
/// The public keys that a <c>begin</c> waits for, by PC and delivery. In memory, of this instance, and never written anywhere: a key is
/// worth only the request that waits for it.
/// </summary>
internal sealed class TvAccessOffers(TimeProvider time)
{
    private readonly ConcurrentDictionary<(string Agent, Guid Transfer), TaskCompletionSource<string>> _waiting = new();

    /// <summary>Waits for the offer while <paramref name="begin"/> delivers the request; null when it did not come.</summary>
    public async Task<(TvSendOutcome Outcome, string? PublicKey)> RequestAsync(
        string agentId, Guid transferId, Func<Task<TvSendOutcome>> begin, TimeSpan grace, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(begin);

        var offer = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        _waiting[(agentId, transferId)] = offer;
        try
        {
            var outcome = await begin();
            return (outcome, outcome.IsDelivered ? await offer.Task.WaitAsync(grace, time, cancellationToken) : null);
        }
        catch (TimeoutException)
        {
            return (TvSendOutcome.Failed(TvSendStatus.AgentTimeout), null);
        }
        finally
        {
            _waiting.TryRemove((agentId, transferId), out _);
        }
    }

    public void Complete(string agentId, Guid transferId, string publicKey)
    {
        if (_waiting.TryGetValue((agentId, transferId), out var waiting))
        {
            waiting.TrySetResult(publicKey);
        }
    }
}
