namespace UniOver.Modules.Identity.Contracts;

/// <summary>An account that uses a module.</summary>
/// <param name="UserId">The account.</param>
/// <param name="IsOwner">Whether it is an administrator.</param>
/// <param name="InvitedWithTvs">
/// Whether the invite that created it says which TVs are shared. True from the moment the account exists, even while
/// <see cref="GuestInviteTvsShared"/> is still on its way.
/// </param>
public sealed record ModuleAccount(Guid UserId, bool IsOwner, bool InvitedWithTvs);

/// <summary>
/// O papel e a origem das contas, para quem não conhece a persistência do Identity. O administrador (papel <c>owner</c>)
/// enxerga todas as TVs, qualquer que seja a filiação dele.
/// </summary>
public interface IAccountRoleDirectory
{
    /// <summary>
    /// Every account that uses the module today: the administrators, those that existed before the access to modules was
    /// granted account by account and those that hold <paramref name="modulePermission"/> now. A removed account is left
    /// out; a paused one is in, since it comes back with what it had.
    /// </summary>
    Task<IReadOnlyList<ModuleAccount>> ListWithModuleAsync(string modulePermission, CancellationToken cancellationToken = default);

    /// <summary>
    /// Whether the account has the access to the module now: an administrator, or a guest that holds <paramref name="modulePermission"/>
    /// now. Unlike <see cref="ListWithModuleAsync"/>, an account from before the modules were granted one by one has to hold it too. A
    /// removed account never does, and a paused one does not until it is resumed.
    /// </summary>
    Task<bool> KeepsModuleAsync(Guid userId, string modulePermission, CancellationToken cancellationToken = default);

    /// <summary>Whether the account was removed, and not only paused: <see cref="UserAccessChangeKind.AccountDisabled"/> says both.</summary>
    Task<bool> IsRemovedAsync(Guid userId, CancellationToken cancellationToken = default);
}
