using AwesomeAssertions;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests;

/// <summary>Retention of the accepted use: capacity, pruning and what is reported for it.</summary>
public sealed class PcRtcUsageTrackerTests
{
    private static readonly Guid User = Guid.NewGuid();
    private static readonly DateTimeOffset Start = new(2026, 1, 1, 12, 0, 0, TimeSpan.Zero);
    private static readonly Dictionary<Guid, PcRtcSession> NoSessions = [];

    private readonly PcRtcUsageTracker _tracker = new();

    [Fact]
    public void Remember_AtCapacity_KeepsEveryClosedSession()
    {
        var first = Session();
        _tracker.Remember(first, NoSessions, Start);

        for (var i = 1; i < PcRtcSessions.MaxTombstones; i++)
        {
            _tracker.Remember(Session(), NoSessions, Start.AddTicks(i));
        }

        _tracker.Accepts(first.Id, User, live: null, Start.AddSeconds(1)).Should().BeTrue();
    }

    [Fact]
    public void Remember_PastCapacity_ForgetsTheOldestSessionAndItsUse()
    {
        var first = Session();
        var second = Session();
        var sessions = new Dictionary<Guid, PcRtcSession> { [first.Id] = first, [second.Id] = second };
        _tracker.Record(first.Id, User, 10, sessions, Start.AddMinutes(1));
        _tracker.Record(second.Id, User, 10, sessions, Start.AddMinutes(1));
        sessions.Remove(first.Id);
        _tracker.Remember(first, sessions, Start.AddMinutes(1));
        sessions.Remove(second.Id);
        _tracker.Remember(second, sessions, Start.AddMinutes(1).AddTicks(1));

        var now = Start.AddMinutes(1).AddTicks(1);
        for (var i = 2; i <= PcRtcSessions.MaxTombstones; i++)
        {
            now = now.AddTicks(1);
            _tracker.Remember(Session(), NoSessions, now);
        }

        _tracker.Accepts(first.Id, User, live: null, now).Should().BeFalse();
        _tracker.UseOf(first.Id, first, now).Should().BeNull();
        _tracker.Accepts(second.Id, User, live: null, now).Should().BeTrue();
        _tracker.UseOf(second.Id, live: null, now)!.Actions.Should().Be(10);
    }

    [Fact]
    public void Record_ForASessionThatLeftWithoutBeingRemembered_DropsItsUse()
    {
        var session = Session();
        var sessions = new Dictionary<Guid, PcRtcSession> { [session.Id] = session };
        _tracker.Record(session.Id, User, 10, sessions, Start.AddMinutes(1));

        _tracker.Record(Guid.NewGuid(), User, 10, NoSessions, Start.AddMinutes(1)).Should().BeNull();

        _tracker.UseOf(session.Id, session, Start.AddMinutes(1)).Should().BeNull();
    }

    [Fact]
    public void UseOf_AfterTheClosedMemoryIsPruned_IsNull()
    {
        var session = Session();
        var sessions = new Dictionary<Guid, PcRtcSession> { [session.Id] = session };
        _tracker.Record(session.Id, User, 10, sessions, Start.AddMinutes(1));
        _tracker.Remember(session, NoSessions, Start.AddMinutes(1));

        _tracker.Remember(Session(), NoSessions, Start.AddMinutes(1) + PcRtcSessions.ClosedUsageMemory);

        _tracker.UseOf(session.Id, live: null, Start.AddMinutes(4)).Should().BeNull();
    }

    [Fact]
    public void AFilesChannel_ReceivesNoUse_LiveOrClosed()
    {
        var files = Session(PcRtcScopes.Files);
        var sessions = new Dictionary<Guid, PcRtcSession> { [files.Id] = files };

        _tracker.Accepts(files.Id, User, files, Start).Should().BeFalse();
        _tracker.Record(files.Id, User, 5, sessions, Start).Should().BeNull();
        _tracker.UseOf(files.Id, files, Start).Should().BeNull();
    }

    private static PcRtcSession Session(PcRtcScopes scopes = PcRtcScopes.Pc) =>
        new(Guid.NewGuid(), User, Guid.NewGuid(), "pc-casa", Start, Scopes: scopes);
}
