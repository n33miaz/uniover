using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Logging.Abstractions;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.BuildingBlocks.Messaging;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Contracts.PcControl;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Security;
using UniOver.SharedKernel;
using Xunit;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>A sessão só sai do registro depois de a trilha do fechamento estar gravada, e a trilha sai uma vez só.</summary>
public sealed class PcRtcClosingAuditTests
{
    private const string Slug = "pc-casa";
    private static readonly Guid User = Guid.CreateVersion7();
    private static readonly Guid AgentId = Guid.CreateVersion7();
    private static readonly Guid Tv = Guid.CreateVersion7();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task AgentClosed_ThatFailsToSave_KeepsTheSession_AndTheRetryRecordsItOnce()
    {
        using var rig = new Rig();
        var session = rig.Open();
        rig.Saves.FailNext = true;

        await FluentActions.Awaiting(() => rig.AgentClosedAsync(session)).Should().ThrowAsync<DbUpdateException>();
        await rig.AgentClosedAsync(session);

        rig.Saves.Written.Should().Equal(PairingEvents.PcDirectClosed);
        rig.Sessions.ForAgent(Slug).Should().BeEmpty();
    }

    [Fact]
    public async Task AgentClosed_OfAnAlreadyClosedTvChannel_ThatFailsToSave_CanBeRetried()
    {
        using var rig = new Rig();
        var session = rig.Open(PcRtcScopes.Tv);
        rig.Sessions.TakeOwned(session.Id, User);
        rig.Saves.FailNext = true;

        await FluentActions.Awaiting(() => rig.AgentClosedAsync(session, keys: 5)).Should().ThrowAsync<DbUpdateException>();
        await rig.AgentClosedAsync(session, keys: 5);
        await rig.AgentClosedAsync(session, keys: 5);

        rig.Events.Saved.Should().Be(1);
    }

    [Fact]
    public async Task AgentClosed_OfATvChannelWithZeroKeysAndTexts_PublishesNothing()
    {
        using var rig = new Rig();
        var session = rig.Open(PcRtcScopes.Tv);

        await rig.AgentClosedAsync(session, keys: 0);

        rig.Events.Saved.Should().Be(0);
        rig.Events.Published.Should().Be(0);
    }

    [Fact]
    public async Task AgentClosed_OfATvChannelWithOnlyTexts_StillPublishes()
    {
        using var rig = new Rig();
        var session = rig.Open(PcRtcScopes.Tv);

        await rig.Closures.AgentClosedAsync(Slug, session.Id, "idle", 0, 3, Ct);

        rig.Events.Saved.Should().Be(1);
    }

    [Theory]
    [InlineData(TvDirectUsed.OpenedReason)]
    [InlineData(null)]
    [InlineData("")]
    public async Task AgentClosed_WithTheReservedOpeningReason_IsStillPublishedAsAClose_WithItsCounts(string? reason)
    {
        using var rig = new Rig();
        var session = rig.Open(PcRtcScopes.Tv);

        await rig.Closures.AgentClosedAsync(Slug, session.Id, reason, 5, 2, Ct);

        var use = rig.Events.Last.Should().BeOfType<TvDirectUsed>().Subject;
        use.Reason.Should().Be("closed");
        use.Keys.Should().Be(5);
        use.Texts.Should().Be(2);
    }

    [Fact]
    public async Task AgentClosed_WithAnOrdinaryReason_KeepsIt()
    {
        using var rig = new Rig();
        var session = rig.Open(PcRtcScopes.Tv);

        await rig.Closures.AgentClosedAsync(Slug, session.Id, "idle", 1, 0, Ct);

        rig.Events.Last.Should().BeOfType<TvDirectUsed>().Which.Reason.Should().Be("idle");
    }

    [Fact]
    public async Task Revocation_ThatFailsToSave_KeepsTheSessionForRetry_AndRecordsItOnce()
    {
        using var rig = new Rig();
        var session = rig.Open();
        rig.Saves.FailNext = true;

        await FluentActions.Awaiting(() => rig.RevokeAsync(session)).Should().ThrowAsync<DbUpdateException>();
        rig.Sessions.RevokePendingForAgent(Slug).Select(s => s.Id).Should().Equal(session.Id);
        await rig.Closures.RetryRevocationsAsync(Slug, Ct);

        rig.Saves.Written.Should().Equal(PairingEvents.PcDirectClosed);
        rig.Sessions.ForAgent(Slug).Should().BeEmpty();
    }

    [Fact]
    public async Task RevocationRetry_ThatFailsToSave_StaysPending()
    {
        using var rig = new Rig();
        var session = rig.Open();
        rig.Sessions.MarkRevokePending(session.Id);
        rig.Saves.FailNext = true;

        await FluentActions.Awaiting(() => rig.Closures.RetryRevocationsAsync(Slug, Ct)).Should().ThrowAsync<DbUpdateException>();
        await rig.Closures.RetryRevocationsAsync(Slug, Ct);

        rig.Saves.Written.Should().Equal(PairingEvents.PcDirectClosed);
        rig.Sessions.ForAgent(Slug).Should().BeEmpty();
    }

    [Fact]
    public async Task ASecondClosure_WhileTheFirstIsSaving_RecordsNothing_AndTheSessionIsNoLongerUsable()
    {
        using var rig = new Rig();
        var session = rig.Open();
        var release = rig.Saves.HoldNext();

        var first = rig.RevokeAsync(session);
        using var other = rig.NewScope();
        await other.RevokeAsync(session);
        await other.AgentClosedAsync(session);
        rig.Sessions.TakeOwned(session.Id, User).Should().BeNull();
        rig.Sessions.IsLiveAndClean(session.Id, User).Should().BeFalse();
        rig.Sessions.FinishNegotiation(session.Id, User, DateTimeOffset.MaxValue).Should().BeFalse();
        release.SetResult();
        await first;

        rig.Saves.Written.Should().Equal(PairingEvents.PcDirectClosed);
    }

    [Fact]
    public async Task TheTvSum_ThatArrivesWhileTheRevocationIsSaving_IsStillRecordedOnce()
    {
        using var rig = new Rig();
        var session = rig.Open(PcRtcScopes.Tv);
        var release = rig.Saves.HoldNext();

        var first = rig.RevokeAsync(session);
        using var other = rig.NewScope();
        await other.AgentClosedAsync(session, keys: 5);
        release.SetResult();
        await first;
        await other.AgentClosedAsync(session, keys: 5);

        rig.Events.Saved.Should().Be(1);
        rig.Saves.Written.Should().Equal(PairingEvents.PcDirectClosed);
    }

    /// <summary>Um escopo de requisição: o seu contexto de banco, sobre o registro e a gravação comuns.</summary>
    private sealed class Scope : IDisposable
    {
        private readonly DevicesDbContext _db;
        private readonly PcRtcRevoker _revoker;

        public Scope(PcRtcSessions sessions, RecordingSaves saves, CountingEvents events)
        {
            // A gravação é interceptada antes de qualquer conexão.
            _db = new DevicesDbContext(new DbContextOptionsBuilder<DevicesDbContext>()
                .UseNpgsql("Host=modelo.invalid;Database=modelo").AddInterceptors(saves).Options);
            var audit = new PairingAuditWriter(_db, TimeProvider.System);
            var gateway = new OkGateway();
            _revoker = new PcRtcRevoker(sessions, gateway, audit, _db, NullLogger<PcRtcRevoker>.Instance);
            Closures = new PcRtcClosures(sessions, audit, _db, gateway, events, TimeProvider.System);
        }

        public PcRtcClosures Closures { get; }

        public Task RevokeAsync(PcRtcSession session) => _revoker.CloseAsync([(session, PcRtcCloseV1BodyReason.Revoked)], Ct);

        public Task AgentClosedAsync(PcRtcSession session, int? keys = null) =>
            Closures.AgentClosedAsync(Slug, session.Id, "idle", keys, keys, Ct);

        public void Dispose() => _db.Dispose();
    }

    private sealed class Rig : IDisposable
    {
        private readonly Scope _scope;

        public Rig()
        {
            Events = new CountingEvents(Saves);
            _scope = NewScope();
        }

        public PcRtcSessions Sessions { get; } = new(TimeProvider.System);

        public RecordingSaves Saves { get; } = new();

        public CountingEvents Events { get; }

        public PcRtcClosures Closures => _scope.Closures;

        public Scope NewScope() => new(Sessions, Saves, Events);

        public PcRtcSession Open(PcRtcScopes scopes = PcRtcScopes.Pc) =>
            Sessions.TryOpen(User, true, AgentId, Slug, null, scopes, scopes.HasFlag(PcRtcScopes.Tv) ? Tv : null, out _)!;

        public Task RevokeAsync(PcRtcSession session) => _scope.RevokeAsync(session);

        public Task AgentClosedAsync(PcRtcSession session, int? keys = null) => _scope.AgentClosedAsync(session, keys);

        public void Dispose() => _scope.Dispose();
    }

    private sealed class RecordingSaves : SaveChangesInterceptor
    {
        private TaskCompletionSource? _hold;

        public bool FailNext { get; set; }

        public List<string> Written { get; } = [];

        public int Events { get; set; }

        public int PendingEvents { get; set; }

        public TaskCompletionSource HoldNext() => _hold = new TaskCompletionSource();

        public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (_hold is { } hold)
            {
                _hold = null;
                await hold.Task;
            }

            var published = PendingEvents;
            PendingEvents = 0;
            if (FailNext)
            {
                FailNext = false;
                throw new DbUpdateException("falha simulada");
            }

            var added = eventData.Context!.ChangeTracker.Entries<PairingAuditEntry>().Where(e => e.State == EntityState.Added).ToList();
            Written.AddRange(added.Select(e => e.Entity.Event));
            added.ForEach(e => e.State = EntityState.Unchanged);
            Events += published;
            return InterceptionResult<int>.SuppressWithResult(added.Count);
        }
    }

    private sealed class CountingEvents(RecordingSaves saves) : IEventBus
    {
        public int Saved => saves.Events;

        public int Published { get; private set; }

        public IIntegrationEvent? Last { get; private set; }

        public Task PublishAsync(IIntegrationEvent integrationEvent, CancellationToken cancellationToken = default)
        {
            Published++;
            Last = integrationEvent;
            saves.PendingEvents++;
            return Task.CompletedTask;
        }
    }

    private sealed class OkGateway : IAgentGateway
    {
        public Task<Result> SendAsync(string agentId, OutboundMessage message, CancellationToken cancellationToken = default) =>
            Task.FromResult(Result.Success());

        public Task<Result<AgentReply>> RequestAsync(string agentId, OutboundMessage message, TimeSpan timeout, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();
    }
}
