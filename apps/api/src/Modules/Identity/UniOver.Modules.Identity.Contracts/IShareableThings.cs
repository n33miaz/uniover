namespace UniOver.Modules.Identity.Contracts;

/// <summary>A thing an account holds, by the name it gave to it.</summary>
public sealed record ShareableThing(Guid Id, string Name);

/// <summary>
/// What an account can give to its family in one module. Each module that shares something registers its own; a module without one is not
/// offered, and nothing stored for it is received.
/// </summary>
public interface IShareableThings
{
    /// <summary>The permission of the module, as in the catalog (<c>module:tv</c>). Always the same.</summary>
    string ModulePermission { get; }

    /// <summary>Only what the account itself holds: never what it receives from someone else.</summary>
    Task<IReadOnlyList<ShareableThing>> ListAsync(Guid holderId, CancellationToken cancellationToken = default);
}
