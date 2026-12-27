namespace UniOver.Modules.Identity.Contracts;

/// <param name="HouseholdId">The household the account is in.</param>
/// <param name="UserIds">Every account in it today, the one asked about included.</param>
public sealed record HouseholdCircle(Guid HouseholdId, IReadOnlyList<Guid> UserIds);

/// <summary>
/// Who shares a household with whom, neither paused nor ended. It is only the list of people who accepted each other: being in it gives no access, and
/// each module decides what its owner may share with these accounts. Always reads the database.
/// </summary>
public interface IHouseholdDirectory
{
    /// <summary>Whether two different accounts are in the same household now.</summary>
    Task<bool> SharesHouseholdAsync(Guid userId, Guid otherUserId, CancellationToken cancellationToken = default);

    /// <summary>The households the account is in, its own and the ones of other people; empty when it is in none.</summary>
    Task<IReadOnlyList<HouseholdCircle>> MembersOfAsync(Guid userId, CancellationToken cancellationToken = default);
}
