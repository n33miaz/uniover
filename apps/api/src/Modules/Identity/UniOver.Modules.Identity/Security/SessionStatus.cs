using System.Collections.Concurrent;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.Modules.Identity.Security;

/// <summary>
/// Says whether the login session of a token (the refresh family in the <c>sid</c> claim) ended, so a token stops working
/// as soon as its session ends instead of living until it expires. Kept in memory, so authenticated requests never read
/// the database: the set of ended sessions is fed by the access-change notices (<see cref="SessionStatusListener"/>) and
/// loaded once per process with the sessions that ended in the last <see cref="IdentityModuleOptions.SessionTokenLifetime"/>
/// (a restart does not reopen them). An entry lives as long as a token of that session can, then it is dropped: by then
/// every token it could refuse has expired. Like the other Identity caches, this assumes one API instance; a session
/// ended on another instance would only be seen after a restart.
/// </summary>
internal sealed class SessionStatus(
    IServiceScopeFactory scopes,
    TimeProvider time,
    IOptions<IdentityModuleOptions> options) : IDisposable
{
    private const int PruneAbove = 4096;

    private readonly ConcurrentDictionary<(Guid UserId, Guid SessionId), DateTimeOffset> _ended = new();
    private readonly SemaphoreSlim _loading = new(1, 1);
    private volatile bool _loaded;

    public async ValueTask<bool> HasEndedAsync(Guid userId, Guid sessionId, CancellationToken cancellationToken = default)
    {
        if (!_loaded)
        {
            await LoadAsync(cancellationToken);
        }

        return _ended.TryGetValue((userId, sessionId), out var until) && until > time.GetUtcNow();
    }

    /// <summary>The session ended: refuse its tokens from now on.</summary>
    public void MarkEnded(Guid userId, Guid sessionId) => Store([(userId, sessionId)]);

    /// <summary>Several sessions of the person ended: refuse the tokens of each ended one, except <paramref name="keep"/>.</summary>
    public async Task MarkUserEndedAsync(Guid userId, Guid? keep, CancellationToken cancellationToken = default)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<IdentityDbContext>();
        var ended = await EndedQuery(db, userId, keep).ToListAsync(cancellationToken);
        Store(ended.Select(s => (s.UserId, s.FamilyId)));
    }

    // A failed load is not remembered: the request fails (503) and the next one tries again, so an outage never lets an
    // ended session back in.
    private async Task LoadAsync(CancellationToken cancellationToken)
    {
        await _loading.WaitAsync(cancellationToken);
        try
        {
            if (_loaded)
            {
                return;
            }

            await using var scope = scopes.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<IdentityDbContext>();
            var ended = await EndedQuery(db, userId: null, keep: null).ToListAsync(cancellationToken);
            Store(ended.Select(s => (s.UserId, s.FamilyId)));
            _loaded = true;
        }
        finally
        {
            _loading.Release();
        }
    }

    // Sessions that may still have a live token (a refresh token created within the token lifetime: every access token is
    // issued with one, and a stream ticket comes from a live access token) and no refresh token left unrevoked.
    private IQueryable<EndedSession> EndedQuery(IdentityDbContext db, Guid? userId, Guid? keep)
    {
        var since = time.GetUtcNow() - options.Value.AccessLifetime - options.Value.StreamTicketLifetime;
        var tokens = db.RefreshTokens.AsNoTracking().Where(t => t.CreatedAt >= since && t.RevokedAt != null);
        if (userId is { } user)
        {
            tokens = tokens.Where(t => t.UserId == user);
        }

        if (keep is { } kept)
        {
            tokens = tokens.Where(t => t.FamilyId != kept);
        }

        return tokens
            .Where(t => !db.RefreshTokens.Any(o => o.FamilyId == t.FamilyId && o.UserId == t.UserId && o.RevokedAt == null))
            .Select(t => new EndedSession { UserId = t.UserId, FamilyId = t.FamilyId })
            .Distinct();
    }

    private void Store(IEnumerable<(Guid UserId, Guid SessionId)> sessions)
    {
        var now = time.GetUtcNow();
        if (_ended.Count > PruneAbove)
        {
            foreach (var (key, expires) in _ended)
            {
                if (expires <= now)
                {
                    _ended.TryRemove(key, out _);
                }
            }
        }

        var until = now + options.Value.SessionTokenLifetime;
        foreach (var key in sessions)
        {
            _ended.AddOrUpdate(key, until, (_, current) => current > until ? current : until);
        }
    }

    public void Dispose() => _loading.Dispose();

    private sealed record EndedSession
    {
        public Guid UserId { get; init; }

        public Guid FamilyId { get; init; }
    }
}

/// <summary>Applies session ends announced in this process to <see cref="SessionStatus"/> right after they are committed.</summary>
internal sealed class SessionStatusListener(SessionStatus status) : IUserAccessListener
{
    public Task ChangedAsync(UserAccessChange change, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(change);
        switch (change.Kind)
        {
            case UserAccessChangeKind.SessionEnded when change.SessionId is { } sessionId:
                status.MarkEnded(change.UserId, sessionId);
                return Task.CompletedTask;
            case UserAccessChangeKind.SessionEnded:
            case UserAccessChangeKind.SessionsEnded:
            case UserAccessChangeKind.AccountDisabled:
                return status.MarkUserEndedAsync(
                    change.UserId, change.Kind == UserAccessChangeKind.SessionsEnded ? change.SessionId : null, cancellationToken);
            default:
                return Task.CompletedTask;
        }
    }
}
