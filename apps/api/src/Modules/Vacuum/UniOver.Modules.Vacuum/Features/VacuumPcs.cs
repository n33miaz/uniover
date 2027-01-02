using System.Collections.Concurrent;
using System.Collections.Frozen;
using System.Text.Json;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;

namespace UniOver.Modules.Vacuum.Features;

/// <summary>How a command ended. A refusal has the code of who refused.</summary>
internal static class VacuumOutcomes
{
    public const string Done = "done";

    /// <summary>The command may have run. Nothing is sent again by itself.</summary>
    public const string Uncertain = "uncertain";
}

/// <summary>The codes of a refusal: the ones of <c>contracts/README.md</c>, the ones of the gateway and one of this module.</summary>
internal static class VacuumCodes
{
    public const string AgentOutdated = "agent_outdated";
    public const string Busy = "busy";
    public const string Expired = "expired";
    public const string Invalid = "invalid";
    public const string NotPaired = "not_paired";
    public const string Failed = "failed";

    /// <summary>Said by an agent that is still taking the PC over, before any handler reads the message.</summary>
    public const string AgentStarting = "agent_starting";

    /// <summary>The codes of the agent that say that the robot received no command.</summary>
    public static readonly FrozenSet<string> NothingSent = new[]
    {
        Busy, Expired, "no_screen", "sealed_invalid", "unreachable", NotPaired, "not_known", "unknown_robot", Invalid, Failed,
        AgentStarting, AgentErrors.InvalidMessageCode,
    }.ToFrozenSet(StringComparer.Ordinal);

    /// <summary>The codes of the agent that say that it may have received it.</summary>
    public static readonly FrozenSet<string> PerhapsSent = new[] { VacuumOutcomes.Uncertain, "agent_stopping" }.ToFrozenSet(StringComparer.Ordinal);
}

/// <summary>What a PC answered to one message.</summary>
/// <param name="Refusal">Null when the PC did it.</param>
/// <param name="Body">The body of the message that came with the answer, when one was expected and came.</param>
/// <param name="PerhapsSent">Whether the PC may have done it in spite of the refusal.</param>
/// <param name="SessionId">The connection that answered.</param>
internal sealed record VacuumPcAnswer(string? Refusal, JsonElement? Body = null, bool PerhapsSent = false, Guid? SessionId = null);

/// <summary>
/// One message to one PC, once. The message only goes by the connection that is up when it is asked for: when it falls, the gateway does
/// not send the message again by the next one.
/// </summary>
internal sealed class VacuumPcs(IAgentGateway gateway, IAgentPresenceReader presence, VacuumReplies replies)
{
    public const string Capability = "vacuum.v1";

    /// <summary>The agent takes at most 12 seconds: it connects, reads, sends and reads again.</summary>
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(20);

    /// <summary>Connected and with its <c>hello</c> received: before that nobody knows what it can do.</summary>
    public static bool IsConnected(AgentPresenceInfo? pc) => pc is { Connected: true, HelloAt: not null, SessionId: not null };

    public static bool Speaks(AgentPresenceInfo? pc) => IsConnected(pc) && pc!.Capabilities.Contains(Capability, StringComparer.Ordinal);

    public bool IsConnected(string slug) => IsConnected(presence.Get(slug));

    /// <summary>The connection that is up now.</summary>
    public Guid? SessionOf(string slug) => presence.Get(slug)?.SessionId;

    /// <summary>Why nothing can be sent to this PC now; null when it can.</summary>
    public string? WhyNot(string slug) => WhyNot(presence.Get(slug));

    private static string? WhyNot(AgentPresenceInfo? pc) =>
        !IsConnected(pc) ? AgentErrors.OfflineCode : Speaks(pc) ? null : VacuumCodes.AgentOutdated;

    /// <param name="reply">The type of the message that comes before the result; null when there is none.</param>
    /// <param name="session">The only connection that it may go by; null is the one that is up now.</param>
    public async Task<VacuumPcAnswer> AskAsync<TBody>(
        string slug, string type, TBody body, string? reply, CancellationToken cancellationToken, Guid? session = null)
    {
        var pc = presence.Get(slug);
        if (WhyNot(pc) is { } reason)
        {
            return new VacuumPcAnswer(reason);
        }

        if (session is not null && session != pc!.SessionId)
        {
            return new VacuumPcAnswer(VacuumCodes.Expired);
        }

        var message = new OutboundMessage(type, JsonSerializer.SerializeToElement(body, JsonSerializerOptions.Web), AgentDelivery.Immediate)
        {
            RequestId = Guid.CreateVersion7(),
            RequiredSessionId = pc!.SessionId,
        };
        using var expected = replies.Expect(slug, message.RequestId.Value, reply);
        var result = await gateway.RequestAsync(slug, message, Timeout, cancellationToken);
        if (result.IsFailure)
        {
            return new VacuumPcAnswer(
                result.Error.Code, PerhapsSent: result.Error.Code is AgentErrors.OfflineCode or AgentErrors.TimeoutCode);
        }

        if (result.Value.Ok)
        {
            // Done without what the contract sends before the result: there is nothing to show.
            var answer = expected.Body;
            return reply is not null && answer is null
                ? new VacuumPcAnswer(VacuumCodes.Failed, PerhapsSent: true)
                : new VacuumPcAnswer(null, answer, SessionId: pc.SessionId);
        }

        // The code is free text in the contract: only the known ones go on. The message of the agent never does.
        var code = result.Value.Error?.Code ?? VacuumCodes.Failed;
        return VacuumCodes.NothingSent.Contains(code) ? new VacuumPcAnswer(code)
            : new VacuumPcAnswer(VacuumCodes.PerhapsSent.Contains(code) ? code : VacuumCodes.Failed, PerhapsSent: true);
    }
}

/// <summary>
/// One key or one list for each PC at a time, in this instance, which is the one with its connection. A list read before a key was given
/// does not have its robot: if it arrived after the key, the PC would erase it.
/// </summary>
internal sealed class VacuumPcTurns
{
    private readonly Lock _lock = new();
    private readonly Dictionary<string, Turn> _turns = new(StringComparer.Ordinal);

    internal int Count
    {
        get
        {
            lock (_lock)
            {
                return _turns.Count;
            }
        }
    }

    /// <summary>Waits for the turn of this PC, which ends with the <c>Dispose</c> of the result. Cancelled, it leaves the line.</summary>
    public async Task<IDisposable> EnterAsync(string slug, CancellationToken cancellationToken)
    {
        Turn? turn;
        lock (_lock)
        {
            if (!_turns.TryGetValue(slug, out turn))
            {
                _turns[slug] = turn = new Turn(slug, this);
            }

            turn.Users++;
        }

        try
        {
            await turn.Gate.WaitAsync(cancellationToken);
            return turn;
        }
        catch
        {
            Leave(turn);
            throw;
        }
    }

    private void Leave(Turn turn)
    {
        lock (_lock)
        {
            if (--turn.Users == 0)
            {
                _turns.Remove(turn.Slug);
                turn.Gate.Dispose();
            }
        }
    }

    private sealed class Turn(string slug, VacuumPcTurns owner) : IDisposable
    {
        public string Slug { get; } = slug;

        public SemaphoreSlim Gate { get; } = new(1, 1);

        public int Users { get; set; }

        public void Dispose()
        {
            Gate.Release();
            owner.Leave(this);
        }
    }
}

/// <summary>
/// The offer of a delivery and the state of a robot, which arrive before the result of the request that asked for them. Only in memory,
/// only while the request waits, and only from the PC that received it.
/// </summary>
internal sealed class VacuumReplies : IAgentMessageHandler
{
    private readonly ConcurrentDictionary<(string Agent, Guid Request), Expected> _expected = new();

    public IReadOnlyCollection<string> HandledTypes { get; } = [AgentMessageTypes.VacuumKeyOfferV1, AgentMessageTypes.VacuumStateV1];

    public Expected Expect(string slug, Guid requestId, string? type) =>
        _expected.GetOrAdd((slug, requestId), key => new Expected(type, () => _expected.TryRemove(key, out _)));

    public Task HandleAsync(InboundMessage message, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(message);
        if (message.CorrelationId is { } request
            && _expected.TryGetValue((message.AgentId, request), out var expected)
            && expected.Type == message.Type)
        {
            expected.Keep(message.Body.Clone());
        }

        return Task.CompletedTask;
    }

    internal sealed class Expected(string? type, Action forget) : IDisposable
    {
        /// <summary>Boxed, so that the connection writes it and the request reads it whole.</summary>
        private object? _body;

        public string? Type { get; } = type;

        public JsonElement? Body => Volatile.Read(ref _body) as JsonElement?;

        /// <summary>Only the first one counts.</summary>
        public void Keep(JsonElement body) => Interlocked.CompareExchange(ref _body, body, null);

        public void Dispose() => forget();
    }
}
