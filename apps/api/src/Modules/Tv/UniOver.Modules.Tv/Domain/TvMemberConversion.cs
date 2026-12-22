namespace UniOver.Modules.Tv.Domain;

/// <summary>
/// A membership the conversion of implicit access created (ADR 0043, step b), and when. <see cref="CreatedAt"/> is the same
/// instant as <see cref="TvMember.AddedAt"/>: the undo compares both, so a membership a person created later for the same
/// account and TV is never taken for a converted one.
/// </summary>
public sealed class TvMemberConversion
{
    private TvMemberConversion()
    {
    }

    public Guid TvId { get; private set; }

    public Guid UserId { get; private set; }

    public DateTimeOffset CreatedAt { get; private set; }

    public static TvMemberConversion Of(TvMember member)
    {
        ArgumentNullException.ThrowIfNull(member);
        return new TvMemberConversion { TvId = member.TvId, UserId = member.UserId, CreatedAt = member.AddedAt };
    }
}
