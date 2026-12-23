namespace UniOver.Modules.Tv.Domain;

/// <summary>
/// The record that the last conversion of implicit access finished (ADR 0043, step d). There is at most one row, written in
/// the transaction of the conversion itself: while it is missing nobody may be answered by the rule "own and shared TVs", and
/// once it exists no start converts again.
/// </summary>
public sealed class TvImplicitAccessEnd
{
    /// <summary>The only key the table accepts.</summary>
    public const short OnlyId = 1;

    private TvImplicitAccessEnd()
    {
    }

    public short Id { get; private set; }

    public DateTimeOffset FinishedAt { get; private set; }

    public static TvImplicitAccessEnd At(DateTimeOffset now) => new() { Id = OnlyId, FinishedAt = now };
}
