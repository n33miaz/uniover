namespace UniOver.Modules.Tv.Features.Nearby;

/// <summary>
/// Which of the TVs found by a PC an account chose, until the TV is registered, and which attempt to switch a PC is the last one. It
/// lives in this process, as the session of the agent does. Kept apart from <c>SharedPcHolds</c>, which ends when the TV is created.
/// </summary>
internal sealed class NearbyTvChoices(TimeProvider time)
{
    /// <summary>The same time a PC is held for who is connecting a TV.</summary>
    public static readonly TimeSpan Lifetime = TimeSpan.FromMinutes(15);

    private readonly object _gate = new();
    private readonly Dictionary<string, Pc> _pcs = new(StringComparer.Ordinal);
    private long _last;

    /// <summary>A switch is about to be sent: what was known of the PC is in doubt, and an earlier attempt no longer counts.</summary>
    public Attempt Begin(string slug, Guid userId)
    {
        lock (_gate)
        {
            var before = _pcs.GetValueOrDefault(slug);
            var attempt = new Attempt(slug, userId, ++_last, before);
            _pcs[slug] = new Pc(attempt.Number, Switching: true, null, null, before?.Left);
            return attempt;
        }
    }

    public bool IsCurrent(Attempt attempt)
    {
        lock (_gate)
        {
            return IsLast(attempt);
        }
    }

    /// <summary>
    /// The saved TV <paramref name="tvId"/> is losing the PC to the one chosen, which has no record. It is remembered until the PC has a
    /// saved TV again (<see cref="Settle"/>), through lost answers too.
    /// </summary>
    public void Leaves(Attempt attempt, Guid tvId)
    {
        lock (_gate)
        {
            if (IsLast(attempt))
            {
                _pcs[attempt.Slug] = _pcs[attempt.Slug] with { Left = new Left(attempt.UserId, tvId) };
            }
        }
    }

    /// <summary>The PC has a saved TV: the one that lost it no longer takes the place of what was chosen.</summary>
    public void Settle(string slug)
    {
        lock (_gate)
        {
            if (_pcs.GetValueOrDefault(slug) is { } pc)
            {
                _pcs[slug] = pc with { Left = null };
            }
        }
    }

    /// <summary>
    /// The TV that the account chose for the PC and that the saved TV <paramref name="tvId"/>, which lost the PC to it, may become. Null:
    /// there was no such choice, or which TV the PC drives is in doubt.
    /// </summary>
    public string? ReplacementOf(string slug, Guid userId, Guid tvId)
    {
        lock (_gate)
        {
            return _pcs.GetValueOrDefault(slug) is { Selected: { } selected, Left: { } left } && selected.UserId == userId
                && left == new Left(userId, tvId) && Of(slug, userId) == selected.TvId ? selected.TvId : null;
        }
    }

    /// <summary>The PC drives <paramref name="tvId"/> now.</summary>
    public void Switched(Attempt attempt, string tvId) =>
        End(attempt, last => new Pc(0, Switching: false, new Selected(attempt.UserId, tvId, Until()), null, last.Left));

    /// <summary>The PC surely stayed on the TV it had.</summary>
    public void Stayed(Attempt attempt) =>
        End(attempt, _ => attempt.Before is { Switching: false } before ? before : Pc.Unknown with { Left = attempt.Before?.Left });

    /// <summary>Nobody knows which TV the PC drives. Does nothing after <see cref="Switched"/> or <see cref="Stayed"/>.</summary>
    public void Forget(Attempt attempt) => End(attempt, last => Pc.Unknown with { Left = last.Left });

    /// <summary>Taken before a search, for <see cref="Saw"/> to tell whether a switch happened during it. Null: one is under way.</summary>
    public long? Mark(string slug)
    {
        lock (_gate)
        {
            return _pcs.GetValueOrDefault(slug) is { } pc ? pc.Switching ? null : pc.Number : 0;
        }
    }

    /// <summary>A search of the account listed these TVs as the ones the PC drives.</summary>
    public void Saw(string slug, Guid userId, long? mark, IReadOnlyList<string> controlled)
    {
        lock (_gate)
        {
            var pc = _pcs.GetValueOrDefault(slug) ?? Pc.Unknown;
            if (mark is null || pc.Switching || pc.Number != mark)
            {
                return;
            }

            _pcs[slug] = pc with { Seen = new Seen(userId, controlled, Until()) };
        }
    }

    /// <summary>
    /// The TV the account is connecting through the PC: the one it selected, unless a later search saw the PC on another, or, with no
    /// selection, the only one its last search saw the PC driving.
    /// </summary>
    public string? Of(string slug, Guid userId)
    {
        lock (_gate)
        {
            if (_pcs.GetValueOrDefault(slug) is not { } pc)
            {
                return null;
            }

            var now = time.GetUtcNow();
            var seen = pc.Seen is { } s && s.Until > now ? s : null;
            if (pc.Selected is { } selected && selected.Until > now && selected.UserId == userId)
            {
                return seen is null || seen.Controlled.All(id => id == selected.TvId) ? selected.TvId : null;
            }

            return seen is { Controlled: [var only] } && seen.UserId == userId ? only : null;
        }
    }

    private void End(Attempt attempt, Func<Pc, Pc> next)
    {
        lock (_gate)
        {
            if (IsLast(attempt))
            {
                // A new number, so that a search that began before the switch says nothing about after it.
                _pcs[attempt.Slug] = next(_pcs[attempt.Slug]) with { Number = ++_last };
            }
        }
    }

    private bool IsLast(Attempt attempt) => _pcs.GetValueOrDefault(attempt.Slug) is { Switching: true } pc && pc.Number == attempt.Number;

    private DateTimeOffset Until() => time.GetUtcNow() + Lifetime;

    internal sealed record Attempt(string Slug, Guid UserId, long Number, Pc? Before);

    internal sealed record Selected(Guid UserId, string TvId, DateTimeOffset Until);

    internal sealed record Seen(Guid UserId, IReadOnlyList<string> Controlled, DateTimeOffset Until);

    /// <summary>The saved TV from which the account took the PC.</summary>
    internal sealed record Left(Guid UserId, Guid TvId);

    /// <param name="Number">Changes at the start and at the end of each switch.</param>
    internal sealed record Pc(long Number, bool Switching, Selected? Selected, Seen? Seen, Left? Left)
    {
        public static readonly Pc Unknown = new(0, false, null, null, null);
    }
}
