namespace UniOver.Modules.Tv.Domain;

/// <summary>
/// The record <see cref="FromId"/>, which had no PC, is now <see cref="IntoId"/>. It gives no access: it is only told to who sees
/// the TV that stayed, and it goes away with that TV.
/// </summary>
public sealed class TvJoin
{
    private TvJoin()
    {
    }

    public Guid FromId { get; private set; }

    public Guid IntoId { get; private set; }

    /// <summary>The name the joined record had, by which the owner recognizes what was shared with that id.</summary>
    public string Name { get; private set; } = string.Empty;

    public DateTimeOffset JoinedAt { get; private set; }

    public static TvJoin Create(Guid fromId, Guid intoId, string name, DateTimeOffset now) => new()
    {
        FromId = fromId,
        IntoId = intoId,
        Name = name,
        JoinedAt = now,
    };
}
