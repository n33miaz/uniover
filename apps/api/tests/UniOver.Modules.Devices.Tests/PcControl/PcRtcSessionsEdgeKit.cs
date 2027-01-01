using AwesomeAssertions;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

internal static class PcRtcSessionsEdgeKit
{
    internal static readonly Guid Alice = Guid.Parse("22222222-2222-7222-8222-222222222222");
    internal static readonly Guid Bruno = Guid.Parse("33333333-3333-7333-8333-333333333333");
    internal static readonly TimeSpan LiveWindow = PcRtcHandler.MaxLifetime + PcRtcSessions.TokenLifetime;

    internal static (PcRtcSessions Sessions, FakeTimeProvider Time) Build()
    {
        var time = new FakeTimeProvider(DateTimeOffset.Parse("2026-11-08T12:00:00Z", System.Globalization.CultureInfo.InvariantCulture));
        return (new PcRtcSessions(time), time);
    }

    internal static PcRtcSession Claimed(Guid userId, string slug, bool revokePending = false, PcRtcScopes scopes = PcRtcScopes.Pc) =>
        new(Guid.CreateVersion7(), userId, Guid.NewGuid(), slug, DateTimeOffset.UnixEpoch, RevokePending: revokePending, Scopes: scopes);

    internal static (PcRtcSession Parent, PcRtcSession Screen, Guid Family, Guid AgentId) OpenScreenPair(PcRtcSessions sessions, Guid userId)
    {
        var family = Guid.NewGuid();
        var agentId = Guid.NewGuid();
        var parent = sessions.TryOpen(userId, true, agentId, "pc-casa", family, PcRtcScopes.Pc, null, out _)!;
        sessions.FinishNegotiation(parent.Id, userId, DateTimeOffset.MaxValue).Should().BeTrue();
        var screen = sessions.TryOpenScreen(userId, agentId, "pc-casa", family, parent.Id, out _)!;
        return (parent, screen, family, agentId);
    }
}
