namespace UniOver.Modules.Tv.Adapters;

/// <summary>
/// Who is connecting a TV through a PC that has none yet. One account holds a PC at a time, so two members never point it at two TVs,
/// and the one who chose the TV still finds the PC free after the connector restarts driving it. It lives in this process, as the
/// session of the agent does: after a restart of the API a PC that drives a TV without a saved one is in use for every member.
/// </summary>
internal sealed class SharedPcHolds(TimeProvider time)
{
    /// <summary>Accepting the connection on the TV and naming it fit with room to spare.</summary>
    public static readonly TimeSpan Lifetime = TimeSpan.FromMinutes(15);

    private readonly object _gate = new();
    private readonly Dictionary<string, Hold> _holds = new(StringComparer.Ordinal);
    private readonly Dictionary<string, Guid?> _driving = new(StringComparer.Ordinal);

    /// <summary>Null when nobody holds the PC now.</summary>
    public Hold? Of(string slug)
    {
        lock (_gate)
        {
            return Live(slug);
        }
    }

    /// <summary>False when another account holds the PC.</summary>
    public bool TryTake(string slug, Guid userId)
    {
        lock (_gate)
        {
            var hold = Live(slug);
            if (hold is not null && hold.UserId != userId)
            {
                return false;
            }

            _holds[slug] = new Hold(userId, hold?.ChoseTv == true, time.GetUtcNow() + Lifetime);
            return true;
        }
    }

    /// <summary>The account is about to point the PC at a TV. Its owner takes it from whoever holds it.</summary>
    public Hold Choose(string slug, Guid userId)
    {
        lock (_gate)
        {
            return _holds[slug] = new Hold(userId, ChoseTv: true, time.GetUtcNow() + Lifetime);
        }
    }

    /// <summary>Puts back what the account had before an attempt that changed nothing on the PC.</summary>
    public void Restore(string slug, Guid userId, Hold? before)
    {
        lock (_gate)
        {
            if (Live(slug)?.UserId != userId)
            {
                return;
            }

            if (before is { ChoseTv: true } && before.UserId == userId)
            {
                _holds[slug] = before;
                return;
            }

            _holds.Remove(slug);
        }
    }

    /// <summary>The PC has a saved TV now, which is what says it is in use.</summary>
    public void End(string slug)
    {
        lock (_gate)
        {
            _holds.Remove(slug);
        }
    }

    /// <summary>A search showed that the connector drives a TV, in this session of it.</summary>
    public void NoteDriving(string slug, Guid? session)
    {
        lock (_gate)
        {
            _driving[slug] = session;
        }
    }

    public bool IsDriving(string slug, Guid? session)
    {
        lock (_gate)
        {
            return _driving.TryGetValue(slug, out var noted) && noted == session;
        }
    }

    private Hold? Live(string slug) => _holds.TryGetValue(slug, out var hold) && hold.Until > time.GetUtcNow() ? hold : null;

    /// <param name="ChoseTv">The account already told the connector which TV to drive.</param>
    internal sealed record Hold(Guid UserId, bool ChoseTv, DateTimeOffset Until);
}
