namespace UniOver.Modules.Tv.Domain;

/// <summary>
/// A person took this account out of this TV. <see cref="TvMemberOptOut"/> is one mark per account and only exists when the
/// last membership goes, so it cannot tell which TV was left by an account that still has others. The conversion of implicit
/// access reads this to never bring such an account back. It decides nothing about what an account sees.
/// </summary>
public sealed class TvMemberRemoval
{
    private TvMemberRemoval()
    {
    }

    public Guid TvId { get; private set; }

    public Guid UserId { get; private set; }

    public DateTimeOffset RemovedAt { get; private set; }

    public static TvMemberRemoval Create(Guid tvId, Guid userId, DateTimeOffset now) => new()
    {
        TvId = tvId,
        UserId = userId,
        RemovedAt = now,
    };
}
