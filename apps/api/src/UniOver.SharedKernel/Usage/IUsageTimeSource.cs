namespace UniOver.SharedKernel.Usage;

/// <summary>
/// Something a person did in a module that takes time. A single action has the same instant in <paramref name="From"/> and
/// <paramref name="To"/>; a channel that reports only a sum has when it opened, when it closed and how many actions it carried.
/// Whoever reads decides how many minutes that is worth: the source never does, and never adds the time of an open screen.
/// </summary>
/// <param name="Actions">How many actions happened in the stretch (at least one).</param>
/// <param name="DeviceName">The name its owner gave to the device (the TV, the computer); null when it is not known any more.</param>
public sealed record UsageStretch(Guid UserId, DateTimeOffset From, DateTimeOffset To, int Actions, string? DeviceName);

/// <summary>
/// Port that READS when each person used a module, beside <see cref="IPersonUsageSource"/> and with the same rule: instants, sums
/// and the name of the device, never a key, a text, an address of the network or the content of anything. The limits of time and
/// the panel of each person are counted from it. A module without a source has its hours enforced, but no minutes are counted.
/// </summary>
public interface IUsageTimeSource
{
    /// <summary>The permission of the module this time belongs to (<c>module:tv</c>, <c>module:pc</c>).</summary>
    string ModulePermission { get; }

    /// <summary>
    /// What <paramref name="userId"/> did between <paramref name="since"/> (inclusive) and <paramref name="until"/> (exclusive), in any
    /// order. Close actions may come joined in one stretch. What ran without the person (a schedule) stays out.
    /// </summary>
    /// <param name="things">Only the use of these things of the module (the TVs, the PCs), by id; null = all. An empty list gives nothing
    /// and makes no query. What does not say which thing it was is left out of a list.</param>
    Task<IReadOnlyList<UsageStretch>> ReadAsync(
        Guid userId, DateTimeOffset since, DateTimeOffset until, IReadOnlyCollection<Guid>? things, CancellationToken cancellationToken);
}
