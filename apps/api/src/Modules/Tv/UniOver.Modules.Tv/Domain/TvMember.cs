namespace UniOver.Modules.Tv.Domain;

/// <summary>Where a membership came from. The text is stored and goes into the audit trail.</summary>
public static class TvMemberSources
{
    /// <summary>Picked in the list of people of the TV. Also every row older than this record.</summary>
    public const string Manual = "manual";

    /// <summary>A share link of the TV was accepted.</summary>
    public const string Link = "link";

    /// <summary>An invite for a new account that named the TV was accepted.</summary>
    public const string Invite = "invite";

    /// <summary>Chosen while the PC of the TV was approved.</summary>
    public const string Pairing = "pairing";

    /// <summary>The account connected the TV itself, through a PC shared with it (ADR 0043, step a).</summary>
    public const string Connection = "connection";

    /// <summary>The conversion of implicit access (ADR 0043, step d). No person granted it.</summary>
    public const string Conversion = "conversion";
}

/// <summary>
/// Liga uma conta à TV que ela pode usar. Não há chave estrangeira para a conta: ela pertence ao módulo Identity e esta
/// tabela guarda somente o identificador necessário para decidir a visibilidade.
/// </summary>
public sealed class TvMember
{
    private TvMember()
    {
    }

    public Guid TvId { get; private set; }

    public Guid UserId { get; private set; }

    public DateTimeOffset AddedAt { get; private set; }

    /// <summary>One of <see cref="TvMemberSources"/>.</summary>
    public string Source { get; private set; } = TvMemberSources.Manual;

    /// <summary>The account that gave the access; null when nobody did or when it was not recorded.</summary>
    public Guid? GrantedBy { get; private set; }

    /// <summary>The household the access came through; null for every source that exists today.</summary>
    public Guid? HouseholdId { get; private set; }

    /// <summary>
    /// The PC through which this account connected the TV; null for every other source. It allows pairing the TV again while the PC
    /// still drives it, and nothing else.
    /// </summary>
    public string? ConnectedOn { get; private set; }

    public static TvMember CreateConnected(Guid tvId, Guid userId, string agentSlug, DateTimeOffset now)
    {
        var member = Create(tvId, userId, now, TvMemberSources.Connection);
        member.ConnectedOn = agentSlug;
        return member;
    }

    public static TvMember Create(
        Guid tvId, Guid userId, DateTimeOffset now, string source = TvMemberSources.Manual, Guid? grantedBy = null) => new()
    {
        TvId = tvId,
        UserId = userId,
        AddedAt = now,
        Source = source,
        GrantedBy = grantedBy,
    };
}
