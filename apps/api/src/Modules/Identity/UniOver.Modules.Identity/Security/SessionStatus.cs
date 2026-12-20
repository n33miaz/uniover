using System.Collections.Concurrent;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.Modules.Identity.Security;

/// <summary>
/// Says whether the login session of an access token (the refresh family in the <c>sid</c> claim) is still open, so a
/// token stops working as soon as its session ends instead of living until it expires. The session is open while the
/// family has a refresh token that nobody revoked: rotation keeps it open, and expiry is not checked here, so this never
/// shortens the life of an active session. Answers are cached in memory per session for
/// <see cref="IdentityModuleOptions.SessionCheckCacheSeconds"/> (default 15 s); a session ended on this instance is
/// refused at once (<see cref="SessionStatusListener"/>), on another instance within the cache window. A database
/// failure is not cached and propagates (the API answers 503), so an outage never signs anyone out.
/// </summary>
internal sealed class SessionStatus(
    IServiceScopeFactory scopes,
    TimeProvider time,
    IOptions<IdentityModuleOptions> options)
{
    private const int PruneAbove = 4096;

    private readonly ConcurrentDictionary<(Guid UserId, Guid SessionId), Entry> _cache = new();

    public async Task<bool> IsOpenAsync(Guid userId, Guid sessionId, CancellationToken cancellationToken = default)
    {
        var now = time.GetUtcNow();
        var key = (userId, sessionId);
        if (_cache.TryGetValue(key, out var cached) && (!cached.Open || cached.Expires > now))
        {
            return cached.Open;
        }

        bool open;
        await using (var scope = scopes.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<IdentityDbContext>();

            // The user filter keeps a forged token with someone else's family from passing.
            open = await db.RefreshTokens.AsNoTracking()
                .AnyAsync(t => t.FamilyId == sessionId && t.UserId == userId && t.RevokedAt == null, cancellationToken);
        }

        Store(key, open, now);
        return open;
    }

    /// <summary>The session ended here: refuse its tokens now. A revoked family never reopens, so this is kept.</summary>
    public void MarkEnded(Guid userId, Guid sessionId) => Store((userId, sessionId), open: false, time.GetUtcNow());

    /// <summary>Several sessions of the person ended: forget their open answers (except <paramref name="keep"/>), the next request reads the database.</summary>
    public void ForgetUser(Guid userId, Guid? keep = null)
    {
        foreach (var key in _cache.Keys)
        {
            if (key.UserId == userId && key.SessionId != keep)
            {
                _cache.TryRemove(key, out _);
            }
        }
    }

    private void Store((Guid UserId, Guid SessionId) key, bool open, DateTimeOffset now)
    {
        if (_cache.Count > PruneAbove)
        {
            foreach (var (staleKey, stale) in _cache)
            {
                if (stale.Expires <= now)
                {
                    _cache.TryRemove(staleKey, out _);
                }
            }
        }

        // Closed entries live as long as an access token can, so the map does not keep them forever.
        var lifetime = open ? options.Value.SessionCheckCacheLifetime : options.Value.AccessLifetime;
        var fresh = new Entry(open, now + lifetime);

        // A read that started before the logout must not turn an ended session back into an open one.
        _cache.AddOrUpdate(key, fresh, (_, current) => current.Open || !fresh.Open ? fresh : current);
    }

    private sealed record Entry(bool Open, DateTimeOffset Expires);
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
                break;
            case UserAccessChangeKind.SessionEnded:
            case UserAccessChangeKind.SessionsEnded:
                status.ForgetUser(change.UserId, change.SessionId);
                break;
            case UserAccessChangeKind.AccountDisabled:
                status.ForgetUser(change.UserId);
                break;
        }

        return Task.CompletedTask;
    }
}
