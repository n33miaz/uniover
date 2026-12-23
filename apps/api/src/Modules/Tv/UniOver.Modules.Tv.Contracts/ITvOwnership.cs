namespace UniOver.Modules.Tv.Contracts;

/// <summary>
/// Which TVs belong to an account (ADR 0043, point 1), for a module that stores TV ids chosen by a person and knows nothing
/// else about TVs.
/// </summary>
public interface ITvOwnership
{
    /// <summary>
    /// Among <paramref name="tvIds"/>, the TVs of <paramref name="userId"/>. A TV of another account, a removed one and one that
    /// never existed are all just missing from the answer: nothing tells them apart.
    /// </summary>
    Task<IReadOnlyCollection<Guid>> OwnedAmongAsync(
        Guid userId, IReadOnlyCollection<Guid> tvIds, CancellationToken cancellationToken = default);
}
