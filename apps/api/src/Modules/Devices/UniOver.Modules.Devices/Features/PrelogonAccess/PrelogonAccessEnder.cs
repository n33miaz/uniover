using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Identity.Contracts;

namespace UniOver.Modules.Devices.Features.PrelogonAccess;

/// <summary>
/// Ends the access before the sign-in of a PC (ADR 0046) without revoking the PC: both credentials stop being worth, an opening in
/// progress is refused and the channel closes. To have it again, the PC asks for a new credential.
/// </summary>
internal sealed class PrelogonAccessEnder(DevicesDbContext db, PrelogonConnections connections)
{
    public Task EndAsync(string slug, CancellationToken cancellationToken) => EndAsync([slug], cancellationToken);

    /// <summary>The same, for every PC that the account paired.</summary>
    public async Task EndForAccountAsync(Guid userId, CancellationToken cancellationToken) => await EndAsync(
        await db.Agents.Where(a => a.PairedBy == userId && a.RevokedAt == null).Select(a => a.Slug).ToListAsync(cancellationToken),
        cancellationToken);

    private async Task EndAsync(List<string> slugs, CancellationToken cancellationToken)
    {
        // The database first: an opening that still finds the credential there began before the mark the closing leaves, which refuses it.
        await db.Agents.Where(a => slugs.Contains(a.Slug)).ExecuteUpdateAsync(
            s => s.SetProperty(a => a.PrelogonCredentialHash, (byte[]?)null).SetProperty(a => a.PrelogonPendingHash, (byte[]?)null),
            cancellationToken);
        await Task.WhenAll(slugs.Select(slug => connections.CloseRevokedAsync(slug, CancellationToken.None)));
    }
}

/// <summary>
/// The account was paused or removed: the access of the PCs it paired ends right away. A sign-in to the app that ended, or the PC module
/// that was lost, ends only the live connection it asked for; the access stays.
/// </summary>
internal sealed class PrelogonAccountListener(PrelogonAccessEnder ender, PrelogonConnections connections) : IUserAccessListener
{
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(10);

    public async Task ChangedAsync(UserAccessChange change, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(change);
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        limit.CancelAfter(Timeout);
        if (change.Kind == UserAccessChangeKind.AccountDisabled)
        {
            await ender.EndForAccountAsync(change.UserId, limit.Token);
            return;
        }

        Func<Guid, bool>? ended = change.Kind switch
        {
            UserAccessChangeKind.SessionEnded => signIn => signIn == change.SessionId,
            UserAccessChangeKind.SessionsEnded => signIn => signIn != change.SessionId,
            UserAccessChangeKind.ModuleRemoved when change.Module == AccessPermissions.PcModule => _ => true,
            _ => null,
        };
        if (ended is not null)
        {
            await connections.CloseAskedByAsync(change.UserId, ended, limit.Token);
        }
    }
}
