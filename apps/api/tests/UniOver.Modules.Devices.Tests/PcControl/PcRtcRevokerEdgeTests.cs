using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Logging.Abstractions;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Security;
using UniOver.Modules.Identity.Contracts;
using UniOver.SharedKernel;
using Xunit;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>Limites do fechamento dos canais: plano vazio, aviso que não chega, aviso que estoura, sessão repetida ou já fora do registro.</summary>
public sealed class PcRtcRevokerEdgeTests
{
    private const string SlugA = "pc-a";
    private const string SlugB = "pc-b";
    private static readonly Guid User = Guid.Parse("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e11");
    private static readonly Guid Other = Guid.Parse("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e99");
    private static readonly Guid Tv = Guid.Parse("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e22");
    private static readonly Guid Family = Guid.Parse("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e33");

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static PcRtcSession Loose(PcRtcScopes scopes, Guid? family = null) =>
        new(Guid.CreateVersion7(), User, Guid.NewGuid(), SlugA, DateTimeOffset.UnixEpoch, family, false, scopes, scopes.HasFlag(PcRtcScopes.Tv) ? Tv : null);

    // ---- CloseAsync ----

    [Fact]
    public async Task CloseAsync_WithAnEmptyPlan_SendsAndWritesNothing()
    {
        using var rig = new Rig();

        await rig.Revoker.CloseAsync([], Ct);

        rig.Gateway.Sent.Should().BeEmpty();
        rig.Saves.SaveCalls.Should().Be(0);
        rig.Saves.Written.Should().BeEmpty();
    }

    [Fact]
    public async Task CloseAsync_WhenTheAgentIsNotReached_KeepsTheSessionMarkedAndWritesNoTrail()
    {
        using var rig = new Rig();
        var session = rig.Open(SlugA);
        rig.Gateway.Failing.Add(SlugA);

        await rig.Revoker.CloseAsync([(session, PcRtcCloseV1BodyReason.Revoked)], Ct);

        rig.Sessions.RevokePendingForAgent(SlugA).Select(s => s.Id).Should().Equal(session.Id);
        rig.Sessions.ForAgent(SlugA).Should().HaveCount(1);
        rig.Saves.Written.Should().BeEmpty();
        rig.Saves.SaveCalls.Should().Be(0);
    }

    [Fact]
    public async Task CloseAsync_WhenTheSendThrows_TreatsItAsNotReached_AndStillClosesTheOthers()
    {
        using var rig = new Rig();
        var broken = rig.Open(SlugA);
        var healthy = rig.Open(SlugB);
        rig.Gateway.Throwing.Add(SlugA);

        await rig.Revoker.CloseAsync(
            [(broken, PcRtcCloseV1BodyReason.Revoked), (healthy, PcRtcCloseV1BodyReason.Revoked)], Ct);

        rig.Sessions.RevokePendingForAgent(SlugA).Should().ContainSingle();
        rig.Sessions.ForAgent(SlugB).Should().BeEmpty();
        rig.Saves.Written.Should().Equal(PairingEvents.PcDirectClosed);
    }

    [Fact]
    public async Task CloseAsync_WhenTheSendIsCancelled_Propagates_ButTheTrailOfWhatWasClosedIsStillSaved()
    {
        using var rig = new Rig();
        var first = rig.Open(SlugA);
        var second = rig.Open(SlugB);
        rig.Gateway.Cancelling.Add(SlugB);

        await FluentActions.Awaiting(() => rig.Revoker.CloseAsync(
                [(first, PcRtcCloseV1BodyReason.Revoked), (second, PcRtcCloseV1BodyReason.Revoked)], Ct))
            .Should().ThrowAsync<OperationCanceledException>();

        rig.Saves.Written.Should().Equal(PairingEvents.PcDirectClosed);
        rig.Sessions.ForAgent(SlugA).Should().BeEmpty();
        rig.Sessions.ForAgent(SlugB).Should().ContainSingle();
        rig.Sessions.RevokePendingForAgent(SlugB).Should().BeEmpty();
    }

    [Fact]
    public async Task CloseAsync_SendsEachSessionToItsOwnAgent_WithItsOwnReason()
    {
        using var rig = new Rig();
        var a = rig.Open(SlugA, PcRtcScopes.Pc | PcRtcScopes.Tv);
        var b = rig.Open(SlugB);

        await rig.Revoker.CloseAsync([(a, PcRtcCloseV1BodyReason.Rescoped), (b, PcRtcCloseV1BodyReason.Revoked)], Ct);

        rig.Gateway.Sent.Select(s => s.Slug).Should().Equal(SlugA, SlugB);
        rig.Saves.Written.Should().Equal(PairingEvents.PcDirectClosed, PairingEvents.PcDirectClosed);
    }

    [Fact]
    public async Task CloseAsync_WithTheSameSessionTwice_RecordsItOnce()
    {
        using var rig = new Rig();
        var session = rig.Open(SlugA);

        await rig.Revoker.CloseAsync(
            [(session, PcRtcCloseV1BodyReason.Revoked), (session, PcRtcCloseV1BodyReason.Revoked)], Ct);

        rig.Saves.Written.Should().Equal(PairingEvents.PcDirectClosed);
        rig.Sessions.ForAgent(SlugA).Should().BeEmpty();
    }

    [Fact]
    public async Task CloseAsync_OfASessionAlreadyOutOfTheRegistry_WritesNoTrail()
    {
        using var rig = new Rig();
        var session = rig.Open(SlugA);
        rig.Sessions.TakeOwned(session.Id, User);

        await rig.Revoker.CloseAsync([(session, PcRtcCloseV1BodyReason.Revoked)], Ct);

        rig.Gateway.Sent.Should().ContainSingle();
        rig.Saves.Written.Should().BeEmpty();
        rig.Saves.SaveCalls.Should().Be(0);
    }

    [Fact]
    public async Task CloseAsync_OfASessionNeverRegistered_IsHarmless()
    {
        using var rig = new Rig();

        await rig.Revoker.CloseAsync([(Loose(PcRtcScopes.Pc), PcRtcCloseV1BodyReason.Revoked)], Ct);

        rig.Saves.Written.Should().BeEmpty();
    }

    [Fact]
    public async Task CloseAsync_WhenTheSaveFails_ReleasesTheSessionMarkedForTheRetry()
    {
        using var rig = new Rig();
        var session = rig.Open(SlugA);
        rig.Saves.FailNext = true;

        await FluentActions.Awaiting(() => rig.Revoker.CloseAsync([(session, PcRtcCloseV1BodyReason.Revoked)], Ct))
            .Should().ThrowAsync<DbUpdateException>();

        rig.Sessions.RevokePendingForAgent(SlugA).Select(s => s.Id).Should().Equal(session.Id);
    }

    // ---- CloseSafelyAsync ----

    [Fact]
    public async Task CloseSafely_WithAnEmptyPlan_DoesNotThrow()
    {
        using var rig = new Rig();

        await FluentActions.Awaiting(() => rig.Revoker.CloseSafelyAsync([], "SessionEnded")).Should().NotThrowAsync();
        rig.Gateway.Sent.Should().BeEmpty();
    }

    [Fact]
    public async Task CloseSafely_WhenTheSaveFails_SwallowsTheFailure_AndKeepsTheSessionPending()
    {
        using var rig = new Rig();
        var session = rig.Open(SlugA);
        rig.Saves.FailNext = true;

        await FluentActions.Awaiting(() => rig.Revoker.CloseSafelyAsync([(session, PcRtcCloseV1BodyReason.Revoked)], "AccountDisabled"))
            .Should().NotThrowAsync();

        rig.Sessions.RevokePendingForAgent(SlugA).Should().ContainSingle();
    }

    [Fact]
    public async Task CloseSafely_WhenTheAgentIsOffline_DoesNotThrow_AndMarksTheSession()
    {
        using var rig = new Rig();
        var session = rig.Open(SlugA);
        rig.Gateway.Failing.Add(SlugA);

        await FluentActions.Awaiting(() => rig.Revoker.CloseSafelyAsync([(session, PcRtcCloseV1BodyReason.Revoked)], "SessionEnded"))
            .Should().NotThrowAsync();

        rig.Sessions.RevokePendingForAgent(SlugA).Should().ContainSingle();
    }

    [Fact]
    public async Task CloseSafely_WhenTheSendIsCancelled_IsSwallowed()
    {
        using var rig = new Rig();
        var session = rig.Open(SlugA);
        rig.Gateway.Cancelling.Add(SlugA);

        await FluentActions.Awaiting(() => rig.Revoker.CloseSafelyAsync([(session, PcRtcCloseV1BodyReason.Revoked)], "SessionEnded"))
            .Should().NotThrowAsync();
    }

    // ---- o ouvinte: o que cada mudança fecha ----

    [Fact]
    public async Task Listener_WithANullChange_Throws()
    {
        using var rig = new Rig();

        await FluentActions.Awaiting(() => rig.Listener.ChangedAsync(null!, Ct)).Should().ThrowAsync<ArgumentNullException>();
    }

    [Fact]
    public async Task Listener_WithNoSessionsOfTheUser_SendsNothing()
    {
        using var rig = new Rig();
        rig.Open(SlugA);

        await rig.Listener.ChangedAsync(new UserAccessChange(Other, UserAccessChangeKind.AccountDisabled), Ct);

        rig.Gateway.Sent.Should().BeEmpty();
        rig.Sessions.ForAgent(SlugA).Should().ContainSingle();
    }

    [Fact]
    public async Task Listener_AccountDisabled_ClosesEverySessionOfTheUser_AndOnlyHis()
    {
        using var rig = new Rig();
        rig.Open(SlugA);
        rig.Open(SlugB, user: Other);

        await rig.Listener.ChangedAsync(new UserAccessChange(User, UserAccessChangeKind.AccountDisabled), Ct);

        rig.Sessions.ForAgent(SlugA).Should().BeEmpty();
        rig.Sessions.ForAgent(SlugB).Should().ContainSingle();
    }

    [Fact]
    public async Task Listener_AModuleThatDoesNotConcernTheChannel_KeepsTheSession()
    {
        using var rig = new Rig();
        rig.Open(SlugA);

        await rig.Listener.ChangedAsync(new UserAccessChange(User, UserAccessChangeKind.ModuleRemoved, Module: "module:other"), Ct);

        rig.Gateway.Sent.Should().BeEmpty();
        rig.Sessions.ForAgent(SlugA).Should().ContainSingle();
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("MODULE:PC")]
    public void ReasonFor_ModuleRemoved_WithANullEmptyOrDifferentlyCasedModule_IsNull(string? module) =>
        PcRtcAccessListener.ReasonFor(new UserAccessChange(User, UserAccessChangeKind.ModuleRemoved, Module: module), Loose(PcRtcScopes.Pc))
            .Should().BeNull();

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("pc:other")]
    public void ReasonFor_PermissionRemoved_WithAnUnknownPermission_IsNull(string? permission) =>
        PcRtcAccessListener.ReasonFor(
                new UserAccessChange(User, UserAccessChangeKind.PermissionRemoved, Permission: permission), Loose(PcRtcScopes.Pc | PcRtcScopes.Tv))
            .Should().BeNull();

    [Fact]
    public void ReasonFor_ASessionWithNoScopes_IsNeverClosedByAScopeLoss()
    {
        var session = Loose(PcRtcScopes.None);

        PcRtcAccessListener.ReasonFor(
                new UserAccessChange(User, UserAccessChangeKind.ModuleRemoved, Module: AccessPermissions.PcModule), session)
            .Should().BeNull();
        PcRtcAccessListener.ReasonFor(
                new UserAccessChange(User, UserAccessChangeKind.PermissionRemoved, Permission: AccessPermissions.TvControl), session)
            .Should().BeNull();
    }

    [Fact]
    public void ReasonFor_LosingThePcModule_RevokesPcOnly_AndRescopesPcWithTv()
    {
        var change = new UserAccessChange(User, UserAccessChangeKind.ModuleRemoved, Module: AccessPermissions.PcModule);

        PcRtcAccessListener.ReasonFor(change, Loose(PcRtcScopes.Pc)).Should().Be(PcRtcCloseV1BodyReason.Revoked);
        PcRtcAccessListener.ReasonFor(change, Loose(PcRtcScopes.Screen)).Should().Be(PcRtcCloseV1BodyReason.Revoked);
        PcRtcAccessListener.ReasonFor(change, Loose(PcRtcScopes.Pc | PcRtcScopes.Tv)).Should().Be(PcRtcCloseV1BodyReason.Rescoped);
        PcRtcAccessListener.ReasonFor(change, Loose(PcRtcScopes.Tv)).Should().BeNull();
    }

    [Fact]
    public void ReasonFor_LosingTheTvControl_RevokesTvOnly_AndRescopesPcWithTv()
    {
        var change = new UserAccessChange(User, UserAccessChangeKind.PermissionRemoved, Permission: AccessPermissions.TvControl);

        PcRtcAccessListener.ReasonFor(change, Loose(PcRtcScopes.Tv)).Should().Be(PcRtcCloseV1BodyReason.Revoked);
        PcRtcAccessListener.ReasonFor(change, Loose(PcRtcScopes.Pc | PcRtcScopes.Tv)).Should().Be(PcRtcCloseV1BodyReason.Rescoped);
        PcRtcAccessListener.ReasonFor(change, Loose(PcRtcScopes.Pc)).Should().BeNull();
    }

    [Fact]
    public void ReasonFor_LosingTheScreenPermission_AffectsOnlyTheScreenChannel()
    {
        var change = new UserAccessChange(User, UserAccessChangeKind.PermissionRemoved, Permission: AccessPermissions.PcScreen);

        PcRtcAccessListener.ReasonFor(change, Loose(PcRtcScopes.Screen)).Should().Be(PcRtcCloseV1BodyReason.Revoked);
        PcRtcAccessListener.ReasonFor(change, Loose(PcRtcScopes.Pc)).Should().BeNull();
    }

    [Fact]
    public void ReasonFor_SessionEnded_OnlyClosesTheSessionsOfThatFamily()
    {
        var change = new UserAccessChange(User, UserAccessChangeKind.SessionEnded, SessionId: Family);

        PcRtcAccessListener.ReasonFor(change, Loose(PcRtcScopes.Pc, Family)).Should().Be(PcRtcCloseV1BodyReason.Revoked);
        PcRtcAccessListener.ReasonFor(change, Loose(PcRtcScopes.Pc, Guid.NewGuid())).Should().BeNull();
        PcRtcAccessListener.ReasonFor(change, Loose(PcRtcScopes.Pc, null)).Should().BeNull();
    }

    [Fact]
    public void ReasonFor_SessionsEnded_KeepsOnlyTheFamilyThatMadeTheChange()
    {
        var keep = new UserAccessChange(User, UserAccessChangeKind.SessionsEnded, SessionId: Family);
        var all = new UserAccessChange(User, UserAccessChangeKind.SessionsEnded);

        PcRtcAccessListener.ReasonFor(keep, Loose(PcRtcScopes.Pc, Family)).Should().BeNull();
        PcRtcAccessListener.ReasonFor(keep, Loose(PcRtcScopes.Pc, Guid.NewGuid())).Should().Be(PcRtcCloseV1BodyReason.Revoked);
        PcRtcAccessListener.ReasonFor(keep, Loose(PcRtcScopes.Pc, null)).Should().Be(PcRtcCloseV1BodyReason.Revoked);
        PcRtcAccessListener.ReasonFor(all, Loose(PcRtcScopes.Pc, Family)).Should().Be(PcRtcCloseV1BodyReason.Revoked);
    }

    [Fact]
    public void ReasonFor_AnUndefinedKind_IsNull() =>
        PcRtcAccessListener.ReasonFor(new UserAccessChange(User, (UserAccessChangeKind)999), Loose(PcRtcScopes.Pc)).Should().BeNull();

    [Fact]
    public void Timeout_IsTenSeconds() => PcRtcAccessListener.Timeout.Should().Be(TimeSpan.FromSeconds(10));

    // ---- apoio ----

    private sealed class Rig : IDisposable
    {
        private readonly DevicesDbContext _db;

        public Rig()
        {
            _db = new DevicesDbContext(new DbContextOptionsBuilder<DevicesDbContext>()
                .UseNpgsql("Host=modelo.invalid;Database=modelo").AddInterceptors(Saves).Options);
            Revoker = new PcRtcRevoker(
                Sessions, Gateway, new PairingAuditWriter(_db, TimeProvider.System), _db, NullLogger<PcRtcRevoker>.Instance);
            Listener = new PcRtcAccessListener(Sessions, Revoker);
        }

        public PcRtcSessions Sessions { get; } = new(TimeProvider.System);

        public RecordingSaves Saves { get; } = new();

        public ScriptedGateway Gateway { get; } = new();

        public PcRtcRevoker Revoker { get; }

        public PcRtcAccessListener Listener { get; }

        public PcRtcSession Open(string slug, PcRtcScopes scopes = PcRtcScopes.Pc, Guid? user = null) =>
            Sessions.Open(user ?? User, Guid.NewGuid(), slug, null, scopes, scopes.HasFlag(PcRtcScopes.Tv) ? Tv : null);

        public void Dispose() => _db.Dispose();
    }

    private sealed class RecordingSaves : SaveChangesInterceptor
    {
        public bool FailNext { get; set; }

        public int SaveCalls { get; private set; }

        public List<string> Written { get; } = [];

        public override ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            SaveCalls++;
            if (FailNext)
            {
                FailNext = false;
                throw new DbUpdateException("falha simulada");
            }

            var added = eventData.Context!.ChangeTracker.Entries<PairingAuditEntry>().Where(e => e.State == EntityState.Added).ToList();
            Written.AddRange(added.Select(e => e.Entity.Event));
            added.ForEach(e => e.State = EntityState.Unchanged);
            return ValueTask.FromResult(InterceptionResult<int>.SuppressWithResult(added.Count));
        }
    }

    private sealed class ScriptedGateway : IAgentGateway
    {
        public List<(string Slug, OutboundMessage Message)> Sent { get; } = [];

        public HashSet<string> Failing { get; } = [];

        public HashSet<string> Throwing { get; } = [];

        public HashSet<string> Cancelling { get; } = [];

        public Task<Result> SendAsync(string agentId, OutboundMessage message, CancellationToken cancellationToken = default)
        {
            Sent.Add((agentId, message));
            if (Cancelling.Contains(agentId))
            {
                throw new OperationCanceledException();
            }

            if (Throwing.Contains(agentId))
            {
                throw new InvalidOperationException("queda");
            }

            return Task.FromResult(Failing.Contains(agentId) ? Result.Failure(new Error("agent.offline", "offline")) : Result.Success());
        }

        public Task<Result<AgentReply>> RequestAsync(string agentId, OutboundMessage message, TimeSpan timeout, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();
    }
}
