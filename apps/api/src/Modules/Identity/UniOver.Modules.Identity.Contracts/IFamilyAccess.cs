namespace UniOver.Modules.Identity.Contracts;

/// <summary>Something another account shares with this one, in force at the instant of the question.</summary>
/// <param name="HolderId">Who holds it. The module confirms, in its own tables, that the thing still belongs to this account.</param>
/// <param name="ItemId">The thing; null = everything of the holder in the module, also what comes later.</param>
/// <param name="Scopes">What may be done with it (<see cref="ShareScopes"/>); never empty.</param>
/// <param name="Until">The first instant without the access; null = no end.</param>
public sealed record ReceivedAccess(Guid HolderId, Guid? ItemId, IReadOnlyList<string> Scopes, DateTimeOffset? Until);

/// <summary>The names of what a share allows. Which ones a module has is a closed list of the Identity.</summary>
public static class ShareScopes
{
    /// <summary>TV and PC: the commands. In a PC, mouse, keyboard and media.</summary>
    public const string Control = "control";

    /// <summary>TV and PC: turn off and the other actions of power.</summary>
    public const string Power = "power";

    /// <summary>TV: open apps.</summary>
    public const string Launch = "launch";

    /// <summary>PC: see the screen.</summary>
    public const string Screen = "screen";

    /// <summary>The modules whose things are used as a whole: the shopping list and the air conditioner.</summary>
    public const string Use = "use";
}

/// <summary>
/// What an account receives from the families it is in. It comes from the same reading, and the same memory, as the permissions, so it
/// costs no query of its own; the end is compared with the clock of the server at each question. A failed reading gives nothing.
/// The limits of use are not here: they stay in the check of the permission, which a module makes before.
/// </summary>
public interface IFamilyAccess
{
    /// <param name="userId">The account that receives.</param>
    /// <param name="modulePermission">The permission of the module, as in the catalog (<c>module:tv</c>).</param>
    /// <param name="cancellationToken">Cancels the reading.</param>
    Task<IReadOnlyList<ReceivedAccess>> ReceivedAsync(Guid userId, string modulePermission, CancellationToken cancellationToken = default);
}
