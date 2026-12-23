using UniOver.SharedKernel;

namespace UniOver.Modules.Tv.Domain;

/// <summary>
/// A single-use link by which the owner of a TV gives it to whoever accepts (ADR 0043, step e). Only the hash of the secret is
/// kept. It is used up by a conditional UPDATE, never through this object, so two people can never use the same link.
/// </summary>
public sealed class TvShareLink
{
    private TvShareLink()
    {
    }

    public Guid Id { get; private set; }

    public Guid TvId { get; private set; }

    public Guid CreatedBy { get; private set; }

    /// <summary>SHA-256 of the secret. The secret itself only exists in the answer of the creation.</summary>
    public byte[] SecretHash { get; private set; } = [];

    public DateTimeOffset CreatedAt { get; private set; }

    public DateTimeOffset ExpiresAt { get; private set; }

    public DateTimeOffset? UsedAt { get; private set; }

    public Guid? UsedBy { get; private set; }

    public DateTimeOffset? RevokedAt { get; private set; }

    public static TvShareLink Create(Guid tvId, Guid createdBy, byte[] secretHash, DateTimeOffset now, TimeSpan lifetime) => new()
    {
        Id = IdGenerator.NewId(),
        TvId = tvId,
        CreatedBy = createdBy,
        SecretHash = secretHash,
        CreatedAt = now,
        ExpiresAt = now + lifetime,
    };
}
