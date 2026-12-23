namespace UniOver.Modules.Tv.Domain;

/// <summary>
/// The TV an account chose to open on, one row per account. No row means the account never chose. It gives no access: a row whose
/// TV the account no longer sees is ignored.
/// </summary>
public sealed class TvAccountDefault
{
    private TvAccountDefault()
    {
    }

    /// <summary>The account belongs to Identity: only its id, with no foreign key between schemas.</summary>
    public Guid UserId { get; private set; }

    public Guid TvId { get; private set; }

    public static TvAccountDefault Create(Guid userId, Guid tvId) => new() { UserId = userId, TvId = tvId };

    public void ChangeTo(Guid tvId) => TvId = tvId;
}
