using System.Reflection;
using AwesomeAssertions;
using UniOver.Modules.Devices.Audit;
using UniOver.Modules.Devices.Domain;
using UniOver.SharedKernel.Audit;

namespace UniOver.Modules.Devices.Tests.Audit;

public class DevicesAuditNormalizerTests
{
    private static readonly DateTimeOffset At = new(2026, 10, 21, 12, 0, 0, TimeSpan.Zero);
    private static readonly Guid Admin = Guid.Parse("11111111-1111-7111-8111-111111111111");
    private static readonly Guid Agent = Guid.Parse("22222222-2222-7222-8222-222222222222");
    private static readonly Guid Pairing = Guid.Parse("33333333-3333-7333-8333-333333333333");

    [Theory]
    [InlineData(PairingEvents.Started, "pairing_started", AuditOutcome.Success)]
    [InlineData(PairingEvents.Approved, "pairing_approved", AuditOutcome.Success)]
    [InlineData(PairingEvents.Denied, "pairing_denied", AuditOutcome.Denied)]
    [InlineData(PairingEvents.Expired, "pairing_expired", AuditOutcome.Failure)]
    [InlineData(PairingEvents.TokenIssued, "pairing_token_issued", AuditOutcome.Success)]
    [InlineData(PairingEvents.AgentRevoked, "agent_revoked", AuditOutcome.Success)]
    [InlineData(PairingEvents.AgentRenamed, "agent_renamed", AuditOutcome.Success)]
    [InlineData(PairingEvents.PresenceTokenIssued, "presence_token_issued", AuditOutcome.Success)]
    [InlineData(PairingEvents.PresenceTokenRevoked, "presence_token_revoked", AuditOutcome.Success)]
    [InlineData(PairingEvents.AgentLogsViewed, "agent_logs_viewed", AuditOutcome.Success)]
    [InlineData(PairingEvents.AgentUpdateRequested, "agent_update_requested", AuditOutcome.Success)]
    [InlineData(PairingEvents.AgentRestartRequested, "agent_restart_requested", AuditOutcome.Success)]
    [InlineData(PairingEvents.AgentRollbackRequested, "agent_rollback_requested", AuditOutcome.Success)]
    [InlineData(PairingEvents.PcLock, "pc_lock", AuditOutcome.Success)]
    [InlineData(PairingEvents.PcSleep, "pc_sleep", AuditOutcome.Success)]
    [InlineData(PairingEvents.PcShutdown, "pc_shutdown", AuditOutcome.Success)]
    [InlineData(PairingEvents.PcShutdownCancelled, "pc_shutdown_cancelled", AuditOutcome.Success)]
    [InlineData(PairingEvents.PcRestart, "pc_restart", AuditOutcome.Success)]
    [InlineData(PairingEvents.PcLogoff, "pc_logoff", AuditOutcome.Success)]
    [InlineData(PairingEvents.PcHibernate, "pc_hibernate", AuditOutcome.Success)]
    [InlineData(PairingEvents.PcMonitorOff, "pc_monitor_off", AuditOutcome.Success)]
    [InlineData(PairingEvents.PcLidChanged, "pc_lid_changed", AuditOutcome.Success)]
    [InlineData(PairingEvents.PcClipboardRead, "pc_clipboard_read", AuditOutcome.Success)]
    [InlineData(PairingEvents.PcClipboardWrite, "pc_clipboard_write", AuditOutcome.Success)]
    [InlineData(PairingEvents.PcAppLaunch, "pc_app_launch", AuditOutcome.Success)]
    [InlineData(PairingEvents.PcScreenOpened, "pc_screen_opened", AuditOutcome.Success)]
    [InlineData(PairingEvents.PcScreenClosed, "pc_screen_closed", AuditOutcome.Success)]
    [InlineData(PairingEvents.PcLockFailed, "pc_lock_failed", AuditOutcome.Failure)]
    [InlineData(PairingEvents.PcSleepFailed, "pc_sleep_failed", AuditOutcome.Failure)]
    [InlineData(PairingEvents.PcShutdownFailed, "pc_shutdown_failed", AuditOutcome.Failure)]
    [InlineData(PairingEvents.PcShutdownCancelFailed, "pc_shutdown_cancel_failed", AuditOutcome.Failure)]
    [InlineData(PairingEvents.PcRestartFailed, "pc_restart_failed", AuditOutcome.Failure)]
    [InlineData(PairingEvents.PcLogoffFailed, "pc_logoff_failed", AuditOutcome.Failure)]
    [InlineData(PairingEvents.PcHibernateFailed, "pc_hibernate_failed", AuditOutcome.Failure)]
    [InlineData(PairingEvents.PcMonitorOffFailed, "pc_monitor_off_failed", AuditOutcome.Failure)]
    [InlineData(PairingEvents.PcLidChangeFailed, "pc_lid_change_failed", AuditOutcome.Failure)]
    [InlineData(PairingEvents.PcClipboardReadFailed, "pc_clipboard_read_failed", AuditOutcome.Failure)]
    [InlineData(PairingEvents.PcClipboardWriteFailed, "pc_clipboard_write_failed", AuditOutcome.Failure)]
    [InlineData(PairingEvents.PcAppLaunchFailed, "pc_app_launch_failed", AuditOutcome.Failure)]
    [InlineData(PairingEvents.PcWake, "pc_wake", AuditOutcome.Success)]
    [InlineData(PairingEvents.PcWakeFailed, "pc_wake_failed", AuditOutcome.Failure)]
    public void EachStoredEvent_BecomesAnUnambiguousActionWithAnOutcome(string stored, string action, AuditOutcome outcome)
    {
        var record = DevicesAuditNormalizer.Normalize(
            PairingAuditEntry.Create(stored, Agent, Pairing, Admin, "203.0.113.7", "agente/1.0", At), "Computador da sala");

        record.Module.Should().Be("devices");
        record.Action.Should().Be(action);
        record.Outcome.Should().Be(outcome);
        DevicesAuditActions.ToStored(action).Should().Be(stored, "o filtro por ação volta ao valor gravado");
    }

    [Fact]
    public void TheStoredEventsOfTheTable_AreAllMapped()
    {
        var stored = typeof(PairingEvents)
            .GetFields(BindingFlags.Public | BindingFlags.Static)
            .Where(f => f.IsLiteral)
            .Select(f => (string)f.GetRawConstantValue()!)
            .ToList();

        stored.Select(DevicesAuditActions.ToAction).Should().BeEquivalentTo(DevicesAuditActions.All);
        DevicesAuditActions.All.Should().OnlyHaveUniqueItems();
    }

    [Fact]
    public void Normalize_CarriesActorDeviceNameIpAndPairing()
    {
        var entry = PairingAuditEntry.Create(PairingEvents.Approved, Agent, Pairing, Admin, "203.0.113.7", "agente/1.0", At);

        var record = DevicesAuditNormalizer.Normalize(entry, "Computador da sala");

        record.Id.Should().Be(entry.Id);
        record.OccurredAt.Should().Be(At);
        record.ActorId.Should().Be(Admin);
        record.Target.Should().Be("Computador da sala");
        record.Detail.Should().Be(Pairing.ToString("N"));
        record.Ip.Should().Be("203.0.113.7");
        record.UserAgent.Should().Be("agente/1.0");
        record.TargetUserId.Should().BeNull();
    }

    [Fact]
    public void AgentSteps_HaveNoActor_AndAnUnknownAgentHasNoName()
    {
        var record = DevicesAuditNormalizer.Normalize(
            PairingAuditEntry.Create(PairingEvents.Started, null, Pairing, null, null, null, At), null);

        record.ActorId.Should().BeNull();
        record.Target.Should().BeNull();
        record.Ip.Should().BeNull();
    }

    [Fact]
    public void AStoredValueTheCodeDoesNotKnow_PassesThroughInsteadOfVanishing()
    {
        DevicesAuditActions.ToAction("algo_novo").Should().Be("algo_novo");
        DevicesAuditActions.ToStored("algo_novo").Should().BeNull();
    }

    [Theory]
    [InlineData(PairingEvents.PcLock, PairingEvents.PcLockFailed)]
    [InlineData(PairingEvents.PcSleep, PairingEvents.PcSleepFailed)]
    [InlineData(PairingEvents.PcShutdown, PairingEvents.PcShutdownFailed)]
    [InlineData(PairingEvents.PcShutdownCancelled, PairingEvents.PcShutdownCancelFailed)]
    [InlineData(PairingEvents.PcClipboardRead, PairingEvents.PcClipboardReadFailed)]
    [InlineData(PairingEvents.PcClipboardWrite, PairingEvents.PcClipboardWriteFailed)]
    [InlineData(PairingEvents.PcAppLaunch, PairingEvents.PcAppLaunchFailed)]
    [InlineData(PairingEvents.PcWake, PairingEvents.PcWakeFailed)]
    public void EveryAuditedPcAction_HasATryThatFailedCounterpart_ThatFitsTheColumn(string succeeded, string failed)
    {
        PairingEvents.PcFailureOf(succeeded).Should().Be(failed);
        PairingEvents.PcFailures.Should().Contain(failed);
        failed.Length.Should().BeLessThanOrEqualTo(40, "a coluna do evento tem 40 caracteres");
    }

    [Fact]
    public void ActionsThatAreNotAuditedOnSuccess_HaveNoFailedCounterpart()
    {
        PairingEvents.PcFailureOf(PairingEvents.Approved).Should().BeNull();
        PairingEvents.PcFailureOf("pc_text").Should().BeNull();
        PairingEvents.PcFailures.Should().HaveCount(13).And.OnlyHaveUniqueItems();
    }
}
