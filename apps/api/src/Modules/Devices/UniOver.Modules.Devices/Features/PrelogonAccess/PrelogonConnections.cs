using Microsoft.Extensions.Options;
using UniOver.Modules.Devices.Features.PresenceService;
using UniOver.Modules.Devices.Ports;
using UniOver.SharedKernel;

namespace UniOver.Modules.Devices.Features.PrelogonAccess;

/// <summary>What the PC asked to be signed for one connection. Not a <c>record</c>: the code cannot leave in a <c>ToString</c>.</summary>
internal sealed class PrelogonChallenge(uint windowsSession, IReadOnlyList<string> keyIds, byte[] code)
{
    public uint WindowsSession { get; } = windowsSession;

    public IReadOnlyList<string> KeyIds { get; } = keyIds;

    public byte[] Code { get; } = code;
}

/// <summary>How a step of a connection ended. <paramref name="Reason"/> is one of the contract, or <see cref="Gone"/>.</summary>
internal sealed record PrelogonOutcome(bool Accepted, string? Reason = null)
{
    /// <summary>The channel closed, or the PC stopped accepting connections, before the answer.</summary>
    public const string Gone = "gone";

    public const string NotReady = "not_ready";
    public const string Busy = "busy";
}

/// <summary>One connection being set up: from the offer of the app to the result of the proof. Only in memory, never logged.</summary>
internal sealed class PrelogonSetup(Guid id, Guid userId, Guid signInId, IAgentSession session, DateTimeOffset expiresAt)
{
    public Guid Id { get; } = id;

    public Guid UserId { get; } = userId;

    /// <summary>The sign-in to the app that asked for it: another one of the same account does not approve it.</summary>
    public Guid SignInId { get; } = signInId;

    /// <summary>The channel that received the offer: only it receives the proof.</summary>
    public IAgentSession Session { get; } = session;

    public DateTimeOffset ExpiresAt { get; set; } = expiresAt;

    public Guid OfferId { get; } = IdGenerator.NewId();

    public Guid ProofId { get; } = IdGenerator.NewId();

    public string? Sdp { get; set; }

    public PrelogonChallenge? Challenge { get; set; }

    /// <summary>A request is using it now: the offer waiting for the PC, or an approval.</summary>
    public bool Claimed { get; set; } = true;

    /// <summary>The PC accepted the proof: nobody approves it again, and it keeps the PC busy until it ends or expires.</summary>
    public bool Approved { get; set; }

    /// <summary>Completes with the answer and the challenge, or with the refusal.</summary>
    public TaskCompletionSource<PrelogonOutcome> Offered { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

    public TaskCompletionSource<PrelogonOutcome> Proved { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
}

/// <summary>
/// The live channels of the network components, one per PC, what each one last said and the connection it is setting up. The
/// registration, and the refusal of a channel whose PC was revoked while it opened, are those of <see cref="PresenceServiceStates"/>,
/// in an instance of its own: the two channels never mix.
/// </summary>
internal sealed class PrelogonConnections(TimeProvider time, IOptions<DevicesModuleOptions> options)
{
    /// <summary>How long a connection waits for the approval, and the token of the offer lives.</summary>
    public static readonly TimeSpan SetupLifetime = TimeSpan.FromSeconds(120);

    private readonly PresenceServiceStates _sessions = new();
    private readonly Lock _gate = new();
    private readonly Dictionary<string, Live> _live = new(StringComparer.Ordinal);

    public PresenceAdmission BeginAdmission() => _sessions.BeginAdmission();

    public bool TryAttach(IAgentSession session, PresenceAdmission admission, out IAgentSession? replaced)
    {
        ArgumentNullException.ThrowIfNull(session);
        lock (_gate)
        {
            if (!_sessions.TryAttach(session, admission, out replaced))
            {
                return false;
            }

            Remove(session.AgentId);
            _live[session.AgentId] = new Live(session);
            return true;
        }
    }

    public void Detach(IAgentSession session)
    {
        ArgumentNullException.ThrowIfNull(session);
        lock (_gate)
        {
            _sessions.Detach(session);
            if (Of(session) is not null)
            {
                Remove(session.AgentId);
            }
        }
    }

    /// <summary>Closes the channel of a revoked PC and ends what was being set up on it.</summary>
    public Task CloseRevokedAsync(string slug, CancellationToken cancellationToken)
    {
        lock (_gate)
        {
            Remove(slug);
        }

        return _sessions.CloseAsync(slug, AgentCloseReason.Revoked, cancellationToken);
    }

    /// <summary>
    /// Closes the channels that carry a connection asked for by these sign-ins of the account. The close is what makes the PC drop the
    /// phone; it is a normal one, so the PC comes back with the same credential.
    /// </summary>
    public Task CloseAskedByAsync(Guid userId, Func<Guid, bool> ofSignIn, CancellationToken cancellationToken)
    {
        List<Live> ended;
        lock (_gate)
        {
            ended = [.. _live.Values.Where(l => l.Setup is { } setup && setup.UserId == userId && ofSignIn(setup.SignInId))];
            foreach (var live in ended)
            {
                Remove(live.Session.AgentId);
            }
        }

        return Task.WhenAll(ended.Select(l => l.Session.CloseAsync(AgentCloseReason.Normal, cancellationToken)));
    }

    /// <summary>
    /// Closes the channel of this connection, if the connection is still the one of the PC. Nothing more leaves for it, and it stays tied to
    /// its sign-in until the channel is closed.
    /// </summary>
    public async Task CloseAsync(PrelogonSetup setup)
    {
        lock (_gate)
        {
            if (!ReferenceEquals(Of(setup.Session)?.Setup, setup))
            {
                return;
            }

            setup.ExpiresAt = time.GetUtcNow();
        }

        await setup.Session.CloseAsync(AgentCloseReason.Normal, CancellationToken.None);
        lock (_gate)
        {
            if (Of(setup.Session) is not null)
            {
                Remove(setup.Session.AgentId);
            }
        }
    }

    /// <summary>What the PC last said: null without a channel or before its first state.</summary>
    public string? StateOf(string slug)
    {
        lock (_gate)
        {
            return _live.GetValueOrDefault(slug)?.State;
        }
    }

    /// <summary>Keeps what the PC said; false when the channel is no longer the current one of the PC.</summary>
    public bool RecordState(IAgentSession session, string state)
    {
        lock (_gate)
        {
            if (Of(session) is not { } live)
            {
                return false;
            }

            live.State = state;

            // Ready after its answer means that the phone left. Before it, it is only the periodic report crossing with the offer.
            if (state == PrelogonStates.Closed || (state == PrelogonStates.Ready && live.Setup is { Offered.Task.IsCompleted: true }))
            {
                End(live);
            }

            return true;
        }
    }

    /// <summary>
    /// Starts a connection, already claimed. The one before it, approved or not, keeps its place until it ends or expires. Null with the reason:
    /// <c>gone</c> without a channel, <c>busy</c> or <c>not_ready</c>.
    /// </summary>
    public (PrelogonSetup? Setup, string? Reason) Begin(string slug, Guid userId, Guid signInId)
    {
        lock (_gate)
        {
            if (_live.GetValueOrDefault(slug) is not { } live)
            {
                return (null, PrelogonOutcome.Gone);
            }

            var now = time.GetUtcNow();
            if (live.State == PrelogonStates.Connected || (live.Setup is { } current && (current.Claimed || current.ExpiresAt > now)))
            {
                return (null, PrelogonOutcome.Busy);
            }

            if (live.State != PrelogonStates.Ready)
            {
                return (null, PrelogonOutcome.NotReady);
            }

            live.Setup = new PrelogonSetup(IdGenerator.NewId(), userId, signInId, live.Session, now + SetupLifetime);
            return (live.Setup, null);
        }
    }

    /// <summary>The connection that waits for its approval, now claimed by the caller; null if it ended, expired or is in use.</summary>
    public PrelogonSetup? Claim(string slug, Guid setupId, Guid userId, Guid signInId)
    {
        lock (_gate)
        {
            if (_live.GetValueOrDefault(slug)?.Setup is not { Claimed: false, Approved: false } setup
                || setup.Id != setupId || setup.UserId != userId || setup.SignInId != signInId
                || setup.ExpiresAt <= time.GetUtcNow())
            {
                return null;
            }

            setup.Claimed = true;
            return setup;
        }
    }

    /// <summary>Whether the connection the caller claimed is still the one of the PC: it did not end nor expire in the meantime.</summary>
    public bool IsLive(PrelogonSetup setup)
    {
        lock (_gate)
        {
            return IsCurrent(setup);
        }
    }

    /// <summary>The approved connection of this channel while it is in use: the PC says so, or the time it has to say it did not pass.</summary>
    public PrelogonSetup? InUse(IAgentSession session)
    {
        lock (_gate)
        {
            return Of(session) is { Setup: { Approved: true } setup } live
                && (live.State == PrelogonStates.Connected || setup.ExpiresAt > time.GetUtcNow()) ? setup : null;
        }
    }

    /// <summary>Runs the action in step with the end of the connection: only if it is still live, and it cannot end meanwhile.</summary>
    public bool WhileLive(PrelogonSetup setup, Action action)
    {
        lock (_gate)
        {
            if (!IsCurrent(setup))
            {
                return false;
            }

            action();
            return true;
        }
    }

    /// <summary>The connection was answered and now waits for an approval; false, and nothing changes, if it already ended.</summary>
    public bool TryKeep(PrelogonSetup setup) => WhileLive(setup, () => setup.Claimed = false);

    /// <summary>
    /// The caller finished: with <paramref name="keep"/> the connection waits for an approval. Without it it ends, except an approved
    /// one, which is in use.
    /// </summary>
    public void Release(PrelogonSetup setup, bool keep)
    {
        lock (_gate)
        {
            setup.Claimed = false;
            if (!keep && !setup.Approved && Of(setup.Session) is { } live && ReferenceEquals(live.Setup, setup))
            {
                live.Setup = null;
            }
        }
    }

    public bool Answer(IAgentSession session, Guid setupId, Guid? offerId, string sdp) =>
        Offered(session, setupId, offerId, setup => setup.Sdp ??= sdp);

    public bool Challenge(IAgentSession session, Guid setupId, Guid? offerId, PrelogonChallenge challenge) =>
        Offered(session, setupId, offerId, setup => setup.Challenge ??= challenge);

    /// <summary>The result of the proof or, before it, the refusal of the offer: which one, the correlation says.</summary>
    public bool Result(IAgentSession session, Guid setupId, Guid? correlationId, PrelogonOutcome outcome)
    {
        lock (_gate)
        {
            if (Of(session)?.Setup is not { } setup || setup.Id != setupId)
            {
                return false;
            }

            if (correlationId != setup.ProofId)
            {
                return correlationId == setup.OfferId && !outcome.Accepted && setup.Offered.TrySetResult(outcome);
            }

            if (!setup.Proved.TrySetResult(outcome))
            {
                return false;
            }

            if (outcome.Accepted)
            {
                setup.Approved = true;
                setup.ExpiresAt = time.GetUtcNow() + TimeSpan.FromSeconds(options.Value.PrelogonAccess.BusyAfterApprovalSeconds);
            }

            return true;
        }
    }

    private bool Offered(IAgentSession session, Guid setupId, Guid? offerId, Action<PrelogonSetup> keep)
    {
        lock (_gate)
        {
            if (Of(session)?.Setup is not { } setup || setup.Id != setupId || setup.OfferId != offerId || setup.Offered.Task.IsCompleted)
            {
                return false;
            }

            keep(setup);
            if (setup is { Sdp: not null, Challenge: not null })
            {
                setup.Offered.TrySetResult(new PrelogonOutcome(true));
            }

            return true;
        }
    }

    // The ones below run with the gate taken.
    private Live? Of(IAgentSession session) =>
        _live.GetValueOrDefault(session.AgentId) is { } live && ReferenceEquals(live.Session, session) ? live : null;

    private bool IsCurrent(PrelogonSetup setup) =>
        ReferenceEquals(Of(setup.Session)?.Setup, setup) && setup.ExpiresAt > time.GetUtcNow();

    private void Remove(string slug)
    {
        if (_live.Remove(slug, out var live))
        {
            End(live);
        }
    }

    private static void End(Live live)
    {
        live.Setup?.Offered.TrySetResult(new PrelogonOutcome(false, PrelogonOutcome.Gone));
        live.Setup?.Proved.TrySetResult(new PrelogonOutcome(false, PrelogonOutcome.Gone));
        live.Setup = null;
    }

    private sealed class Live(IAgentSession session)
    {
        public IAgentSession Session { get; } = session;

        public string? State { get; set; }

        public PrelogonSetup? Setup { get; set; }
    }
}

/// <summary>The values of <c>state</c> in <c>prelogon.state.v1</c>.</summary>
internal static class PrelogonStates
{
    public const string Ready = "ready";
    public const string Connected = "connected";
    public const string Closed = "closed";

    /// <summary>The <c>reason</c> of a closed PC whose lock is missing or not valid: the only one that ends the access.</summary>
    public const string LockInvalid = "lock_invalid";
}
