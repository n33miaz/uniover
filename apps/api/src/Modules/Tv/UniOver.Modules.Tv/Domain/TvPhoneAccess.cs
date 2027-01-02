using UniOver.SharedKernel;

namespace UniOver.Modules.Tv.Domain;

/// <summary>
/// One delivery of the permission that a phone has on a Samsung TV to one PC (ADR 0062), and what is left of it: that the PC may have the
/// permission, that it proved the TV is the one of the phone, or that it still has to drop it. Never the sealed text, a key or a code.
/// There is no foreign key: the row outlives the TV, because the PC may still have the permission.
/// </summary>
public sealed class TvPhoneAccess
{
    private TvPhoneAccess()
    {
    }

    public Guid Id { get; private set; }

    public Guid TvId { get; private set; }

    /// <summary>The person who gave it.</summary>
    public Guid OwnerId { get; private set; }

    public string AgentSlug { get; private set; } = string.Empty;

    /// <summary>The opaque id that the PC gives to the TV. Like <see cref="ConfiguredTv.NearbyId"/>, it never goes to a log or to the trail.</summary>
    public string NearbyId { get; private set; } = string.Empty;

    /// <summary>
    /// The delivery, for good: the PC keeps it with the permission that it installed, and a drop names it. A row of the previous version
    /// gets one that no PC knows, because that version never began a delivery.
    /// </summary>
    public Guid DeliveryId { get; private set; }

    /// <summary>The same id, while nobody took the delivery. Whoever clears it is the only one who sends.</summary>
    public Guid? TransferId { get; private set; }

    /// <summary>The connection of the PC on which the delivery began. The PC forgets the delivery with it.</summary>
    public Guid SessionId { get; private set; }

    public DateTimeOffset BegunAt { get; private set; }

    /// <summary>The permission left for the PC and nothing says that it did not stay there.</summary>
    public bool MayHold { get; private set; }

    /// <summary>When the PC confirmed the id and the certificate of the TV and that the TV accepted: the record and the TV of the PC are one.</summary>
    public DateTimeOffset? ProvenAt { get; private set; }

    /// <summary>Since when the PC has to drop the permission. The row stays until the PC confirms it.</summary>
    public DateTimeOffset? DropAt { get; private set; }

    public static TvPhoneAccess Begin(Guid tvId, Guid ownerId, string agentSlug, string nearbyId, Guid sessionId, DateTimeOffset now)
    {
        var delivery = Guid.NewGuid();
        return new()
        {
            Id = IdGenerator.NewId(),
            TvId = tvId,
            OwnerId = ownerId,
            AgentSlug = agentSlug,
            NearbyId = nearbyId,
            DeliveryId = delivery,
            TransferId = delivery,
            SessionId = sessionId,
            BegunAt = now,
        };
    }
}
