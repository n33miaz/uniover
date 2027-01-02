namespace UniOver.Modules.Tv.Domain;

/// <summary>
/// The last icon a TV of the account sent for an app. It is apart from the TV, so it outlives the record of it: one added again, or
/// one whose list comes without icons, shows what the account already had.
/// </summary>
public sealed class TvAppIcon
{
    private TvAppIcon()
    {
    }

    /// <summary>The account that owns the TV. It belongs to Identity: only its id, with no foreign key between schemas.</summary>
    public Guid OwnerId { get; private set; }

    public string Package { get; private set; } = string.Empty;

    public string IconMime { get; private set; } = string.Empty;

    public byte[] IconData { get; private set; } = [];

    public string IconSha256 { get; private set; } = string.Empty;

    public DateTimeOffset UpdatedAt { get; private set; }

    public ShortcutIcon ToIcon() => new(IconMime, IconData);
}
