using UniOver.SharedKernel;

namespace UniOver.Modules.Devices.Domain;

/// <summary>
/// A single-use link by which the owner of a PC gives it to whoever accepts (ADR 0050). Only the hash of the secret is kept. It is used
/// up by a conditional UPDATE, never through this object, so two people can never use the same link.
/// </summary>
public sealed class PcShareLink
{
    private PcShareLink()
    {
    }

    public Guid Id { get; private set; }

    public Guid AgentId { get; private set; }

    public Guid CreatedBy { get; private set; }

    public PcMemberScopes Scopes { get; private set; }

    /// <summary>SHA-256 of the secret. The secret itself only exists in the answer of the creation.</summary>
    public byte[] SecretHash { get; private set; } = [];

    public DateTimeOffset CreatedAt { get; private set; }

    public DateTimeOffset ExpiresAt { get; private set; }

    public DateTimeOffset? UsedAt { get; private set; }

    public Guid? UsedBy { get; private set; }

    public DateTimeOffset? RevokedAt { get; private set; }

    public static PcShareLink Create(
        Guid agentId, Guid createdBy, PcMemberScopes scopes, byte[] secretHash, DateTimeOffset now, TimeSpan lifetime) => new()
    {
        Id = IdGenerator.NewId(),
        AgentId = agentId,
        CreatedBy = createdBy,
        Scopes = scopes | PcMemberScopes.Control,
        SecretHash = secretHash,
        CreatedAt = now,
        ExpiresAt = now + lifetime,
    };
}
