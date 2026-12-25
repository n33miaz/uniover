using AwesomeAssertions;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Persistence;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Security;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>Os limites e as entradas estranhas das contagens de energia, dos avisos e do gravador de desfechos.</summary>
public sealed class PcPowerOutcomesEdgeTests
{
    private static readonly DateTimeOffset T0 = new(2026, 3, 1, 12, 0, 0, TimeSpan.Zero);
    private static readonly Guid Agent = Guid.Parse("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e01");
    private static readonly Guid Owner = Guid.Parse("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e02");
    private static readonly Guid Id1 = Guid.Parse("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e11");
    private static readonly Guid Id2 = Guid.Parse("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e12");

    private static PcPowerCountdown Countdown(string action = "SHUTDOWN") =>
        new(Agent, Owner, new ClientInfo("203.0.113.9", "painel/1.0"), action);

    private static PcPowerNotice Notice(Guid id, string outcome = "refused", string action = "SHUTDOWN") =>
        new(id, action, outcome, T0);

    // ---- PcPowerCountdowns ----

    [Fact]
    public void TheLifetimes_AreTheDocumentedOnes()
    {
        PcPowerCountdowns.Lifetime.Should().Be(TimeSpan.FromMinutes(15));
        PcPowerNotices.Lifetime.Should().Be(TimeSpan.FromMinutes(10));
    }

    [Fact]
    public void Scheduling_StampsTheSlugAndTheTime_OverWhatTheCallerSent()
    {
        var countdowns = new PcPowerCountdowns(new FakeTimeProvider(T0));
        countdowns.Scheduled("pc-casa", Id1, Countdown() with { Slug = "outro", At = T0.AddDays(-9) });

        var kept = countdowns.Peek("pc-casa", Id1);
        kept.Should().NotBeNull();
        kept!.Slug.Should().Be("pc-casa");
        kept.At.Should().Be(T0);
        countdowns.Peek("outro", Id1).Should().BeNull();
    }

    [Fact]
    public void ScheduledAgain_WithTheSameId_ReplacesTheEntry()
    {
        var time = new FakeTimeProvider(T0);
        var countdowns = new PcPowerCountdowns(time);
        countdowns.Scheduled("pc-casa", Id1, Countdown("SHUTDOWN"));
        time.Advance(TimeSpan.FromMinutes(5));
        countdowns.Scheduled("pc-casa", Id1, Countdown("RESTART"));

        var kept = countdowns.Peek("pc-casa", Id1);
        kept!.Action.Should().Be("RESTART");
        kept.At.Should().Be(T0.AddMinutes(5));
    }

    [Fact]
    public void TheSlug_IsComparedByOrdinalCase()
    {
        var countdowns = new PcPowerCountdowns(new FakeTimeProvider(T0));
        countdowns.Scheduled("pc-casa", Id1, Countdown());

        countdowns.Peek("PC-CASA", Id1).Should().BeNull();
        countdowns.IsLive("PC-CASA", Id1).Should().BeFalse();
        countdowns.Take("PC-CASA", Id1).Should().BeNull();
        countdowns.Peek("pc-casa", Id1).Should().NotBeNull();
    }

    [Fact]
    public void AnEmptySlug_IsJustAnotherKey()
    {
        var countdowns = new PcPowerCountdowns(new FakeTimeProvider(T0));
        countdowns.Scheduled("", Id1, Countdown());

        countdowns.IsLive("", Id1).Should().BeTrue();
        countdowns.IsLive("pc-casa", Id1).Should().BeFalse();
        countdowns.Take("", Id1).Should().NotBeNull();
    }

    [Fact]
    public void TheEmptyGuid_IsAValidId()
    {
        var countdowns = new PcPowerCountdowns(new FakeTimeProvider(T0));
        countdowns.Scheduled("pc-casa", Guid.Empty, Countdown());

        countdowns.IsLive("pc-casa", Guid.Empty).Should().BeTrue();
        countdowns.Take("pc-casa", Guid.Empty).Should().NotBeNull();
    }

    [Fact]
    public void ALifetimeExactlyAtTheLimit_StillCounts_AndOneTickMoreDoesNot()
    {
        var time = new FakeTimeProvider(T0);
        var countdowns = new PcPowerCountdowns(time);
        countdowns.Scheduled("pc-casa", Id1, Countdown());

        time.Advance(PcPowerCountdowns.Lifetime);
        countdowns.IsLive("pc-casa", Id1).Should().BeTrue();
        countdowns.Peek("pc-casa", Id1).Should().NotBeNull();

        time.Advance(TimeSpan.FromTicks(1));
        countdowns.IsLive("pc-casa", Id1).Should().BeFalse();
        countdowns.Peek("pc-casa", Id1).Should().BeNull();
    }

    [Fact]
    public void AScheduledCountdown_IsRememberedUntilItsHourPlusTheMargin()
    {
        var time = new FakeTimeProvider(T0);
        var countdowns = new PcPowerCountdowns(time);
        countdowns.Scheduled("pc-casa", Id1, Countdown() with { Due = T0.AddHours(8) });

        time.Advance(TimeSpan.FromHours(8) + PcPowerCountdowns.Lifetime);
        countdowns.IsLive("pc-casa", Id1).Should().BeTrue();
        countdowns.Peek("pc-casa", Id1).Should().NotBeNull();
        time.Advance(TimeSpan.FromTicks(1));
        countdowns.Peek("pc-casa", Id1).Should().BeNull();
    }

    [Fact]
    public void TheScheduleOfAnAgent_IsTheLatest_WithTheHourTheAgentSaid_AndOnlyWhileItIsAhead()
    {
        var time = new FakeTimeProvider(T0);
        var countdowns = new PcPowerCountdowns(time);
        countdowns.ScheduleOf("pc-casa").Should().BeNull();

        // O aviso do agente pode chegar antes da resposta do pedido: a hora dele fica.
        countdowns.Waiting("pc-casa", Id1, T0.AddMinutes(61));
        countdowns.Scheduled("pc-casa", Id1, Countdown() with { Due = T0.AddHours(1) });
        countdowns.ScheduleOf("pc-casa").Should().Be(new PcPowerSchedule(Id1, T0.AddMinutes(61)));
        countdowns.ScheduleOf("PC-CASA").Should().BeNull();

        countdowns.Scheduled("pc-casa", Id2, Countdown() with { Due = T0.AddHours(2) });
        countdowns.NotWaiting("pc-casa", Id1);
        countdowns.Cancelled("pc-casa", Id1);
        countdowns.ScheduleOf("pc-casa").Should().Be(new PcPowerSchedule(Id2, T0.AddHours(2)));

        time.Advance(TimeSpan.FromHours(2));
        countdowns.ScheduleOf("pc-casa").Should().BeNull("a hora chegou");
    }

    [Fact]
    public void AnImmediateCountdown_TakesThePlaceOfTheSchedule()
    {
        var countdowns = new PcPowerCountdowns(new FakeTimeProvider(T0));
        countdowns.Scheduled("pc-casa", Id1, Countdown() with { Due = T0.AddHours(1) });
        countdowns.Scheduled("pc-casa", Id2, Countdown("RESTART"));

        countdowns.ScheduleOf("pc-casa").Should().BeNull();
    }

    [Fact]
    public void CancellingWithoutAnId_EndsTheSchedule()
    {
        var countdowns = new PcPowerCountdowns(new FakeTimeProvider(T0));
        countdowns.Scheduled("pc-casa", Id1, Countdown() with { Due = T0.AddHours(1) });
        countdowns.Cancelled("pc-casa");

        countdowns.ScheduleOf("pc-casa").Should().BeNull();
    }

    [Fact]
    public void TakingAnExpiredCountdown_ReturnsNull()
    {
        var time = new FakeTimeProvider(T0);
        var countdowns = new PcPowerCountdowns(time);
        countdowns.Scheduled("pc-casa", Id1, Countdown());
        time.Advance(PcPowerCountdowns.Lifetime + TimeSpan.FromTicks(1));

        countdowns.Take("pc-casa", Id1).Should().BeNull();
        countdowns.Peek("pc-casa", Id1).Should().BeNull();
    }

    [Fact]
    public void TakingWithTheWrongSlug_LeavesTheCountdown()
    {
        var countdowns = new PcPowerCountdowns(new FakeTimeProvider(T0));
        countdowns.Scheduled("pc-casa", Id1, Countdown());

        countdowns.Take("outro", Id1).Should().BeNull();
        countdowns.Peek("pc-casa", Id1).Should().NotBeNull();
    }

    [Fact]
    public void TakingTwice_ReturnsItOnlyTheFirstTime()
    {
        var countdowns = new PcPowerCountdowns(new FakeTimeProvider(T0));
        countdowns.Scheduled("pc-casa", Id1, Countdown());

        countdowns.Take("pc-casa", Id1).Should().NotBeNull();
        countdowns.Take("pc-casa", Id1).Should().BeNull();
    }

    [Fact]
    public void ScheduleAnotherOne_PrunesTheExpired_ButNotTheOnesAtTheLimit()
    {
        var time = new FakeTimeProvider(T0);
        var countdowns = new PcPowerCountdowns(time);
        countdowns.Scheduled("pc-casa", Id1, Countdown());
        time.Advance(PcPowerCountdowns.Lifetime);
        countdowns.Scheduled("pc-casa", Id2, Countdown());
        // Id1 está exatamente no limite: não é podada.
        countdowns.Peek("pc-casa", Id1).Should().NotBeNull();

        time.Advance(TimeSpan.FromTicks(1));
        countdowns.Scheduled("outro", Guid.NewGuid(), Countdown());
        // Id1 passou do limite e foi podada; Id2 segue.
        countdowns.Peek("pc-casa", Id1).Should().BeNull();
        countdowns.Peek("pc-casa", Id2).Should().NotBeNull();
    }

    [Fact]
    public void CancelOfAnUnknownAgentOrId_DoesNothing()
    {
        var countdowns = new PcPowerCountdowns(new FakeTimeProvider(T0));
        countdowns.Scheduled("pc-casa", Id1, Countdown());

        countdowns.Cancelled("ninguem");
        countdowns.Cancelled("pc-casa", Id2);
        countdowns.Cancelled("outro", Id1);

        countdowns.Peek("pc-casa", Id1).Should().NotBeNull();
    }

    [Fact]
    public void CancelWithoutId_ForgetsTheLatest_AndAfterItTheAgentHasNoCurrentCountdownToCancel()
    {
        var countdowns = new PcPowerCountdowns(new FakeTimeProvider(T0));
        countdowns.Scheduled("pc-casa", Id1, Countdown());
        countdowns.Scheduled("pc-casa", Id2, Countdown());

        countdowns.Cancelled("pc-casa");
        countdowns.Peek("pc-casa", Id2).Should().BeNull();
        countdowns.Peek("pc-casa", Id1).Should().NotBeNull();

        // O "mais recente" segue apontando para a cancelada: um segundo cancelamento sem id não leva a anterior.
        countdowns.Cancelled("pc-casa");
        countdowns.Peek("pc-casa", Id1).Should().NotBeNull();
    }

    [Fact]
    public void ACancelledCountdown_IsNoLongerLive_ButStaysTheLatestOfTheAgent()
    {
        var countdowns = new PcPowerCountdowns(new FakeTimeProvider(T0));
        countdowns.Scheduled("pc-casa", Id1, Countdown());
        countdowns.Cancelled("pc-casa", Id1);

        countdowns.IsLive("pc-casa", Id1).Should().BeFalse();
        countdowns.IsCurrent("pc-casa", Id1).Should().BeTrue();
        countdowns.IsCurrent("pc-casa", Id2).Should().BeFalse();
    }

    [Fact]
    public void ASupersededCountdown_IsNotLive_EvenIfStillRemembered()
    {
        var countdowns = new PcPowerCountdowns(new FakeTimeProvider(T0));
        countdowns.Scheduled("pc-casa", Id1, Countdown());
        countdowns.Scheduled("pc-casa", Id2, Countdown());

        countdowns.IsLive("pc-casa", Id1).Should().BeFalse();
        countdowns.Peek("pc-casa", Id1).Should().NotBeNull();
        countdowns.IsCurrent("pc-casa", Id1).Should().BeFalse();
        countdowns.IsLive("pc-casa", Id2).Should().BeTrue();
    }

    [Fact]
    public void AnAgentThatNeverScheduled_HasNothingLive_AndEveryIdIsCurrent()
    {
        var countdowns = new PcPowerCountdowns(new FakeTimeProvider(T0));

        countdowns.IsLive("pc-casa", Id1).Should().BeFalse();
        countdowns.IsCurrent("pc-casa", Id1).Should().BeTrue();
        countdowns.IsCurrent("pc-casa", Guid.Empty).Should().BeTrue();
        countdowns.Peek("pc-casa", Id1).Should().BeNull();
        countdowns.Take("pc-casa", Id1).Should().BeNull();
    }

    [Fact]
    public void TheLatestOfEachAgent_IsIndependent()
    {
        var countdowns = new PcPowerCountdowns(new FakeTimeProvider(T0));
        countdowns.Scheduled("a", Id1, Countdown());
        countdowns.Scheduled("b", Id2, Countdown());

        countdowns.IsLive("a", Id1).Should().BeTrue();
        countdowns.IsLive("b", Id2).Should().BeTrue();
        countdowns.IsCurrent("a", Id2).Should().BeFalse();
        countdowns.IsCurrent("b", Id1).Should().BeFalse();
    }

    // ---- PcPowerNotices ----

    [Fact]
    public void ANotice_ExactlyAtTheLifetime_IsStillShown_AndOneTickMoreIsNot()
    {
        var time = new FakeTimeProvider(T0);
        var notices = new PcPowerNotices(time);
        var notice = Notice(Id1);
        notices.Set("pc-casa", notice);

        time.Advance(PcPowerNotices.Lifetime);
        notices.Get("pc-casa").Should().Be(notice);

        time.Advance(TimeSpan.FromTicks(1));
        notices.Get("pc-casa").Should().BeNull();
    }

    [Fact]
    public void SettingANoticeAgain_ReplacesTheOldOne_AndRestartsTheClock()
    {
        var time = new FakeTimeProvider(T0);
        var notices = new PcPowerNotices(time);
        notices.Set("pc-casa", Notice(Id1));
        time.Advance(TimeSpan.FromMinutes(9));
        var newer = Notice(Id2, "lost");
        notices.Set("pc-casa", newer);
        time.Advance(TimeSpan.FromMinutes(9));

        notices.Get("pc-casa").Should().Be(newer);
    }

    [Fact]
    public void NoticesOfDifferentAgents_AreIndependent_AndTheSlugIsOrdinalCase()
    {
        var notices = new PcPowerNotices(new FakeTimeProvider(T0));
        notices.Set("a", Notice(Id1));

        notices.Get("A").Should().BeNull();
        notices.Get("b").Should().BeNull();
        notices.Get("").Should().BeNull();
        notices.Forget("b");
        notices.Get("a").Should().NotBeNull();
    }

    [Fact]
    public void ForgettingAnUnknownAgent_IsHarmless_AndForgettingTwiceToo()
    {
        var notices = new PcPowerNotices(new FakeTimeProvider(T0));
        notices.Forget("nunca");
        notices.Set("a", Notice(Id1));
        notices.Forget("a");
        notices.Forget("a");

        notices.Get("a").Should().BeNull();
    }

    // ---- PcPowerOutcomeRecorder: o que resolve antes de tocar o banco ----

    private static PcPowerOutcomeRecorder RecorderWithoutDatabase(
        PcPowerCountdowns countdowns, PcPowerNotices notices, TimeProvider time) =>
        // Os caminhos testados abaixo voltam antes de usar o banco ou a auditoria.
        new(countdowns, null!, null!, time, notices);

    [Fact]
    public async Task ANullOutcome_IsRejected()
    {
        var time = new FakeTimeProvider(T0);
        var recorder = RecorderWithoutDatabase(new PcPowerCountdowns(time), new PcPowerNotices(time), time);

        var act = () => recorder.RecordAsync("pc-casa", null!, CancellationToken.None);

        await act.Should().ThrowAsync<ArgumentNullException>();
    }

    [Theory]
    [InlineData("", "refused")]
    [InlineData("shutdown", "refused")]
    [InlineData("Restart", "lost")]
    [InlineData("HIBERNATE", "refused")]
    [InlineData(" SHUTDOWN", "lost")]
    [InlineData("SHUTDOWN ", "refused")]
    public async Task AnUnknownAction_IsResolvedWithoutRecordingOrNotifying(string action, string outcome)
    {
        var time = new FakeTimeProvider(T0);
        var countdowns = new PcPowerCountdowns(time);
        var notices = new PcPowerNotices(time);
        countdowns.Scheduled("pc-casa", Id1, Countdown());
        var recorder = RecorderWithoutDatabase(countdowns, notices, time);

        await recorder.RecordAsync("pc-casa", Notice(Id1, outcome, action), CancellationToken.None);

        notices.Get("pc-casa").Should().BeNull();
        countdowns.Peek("pc-casa", Id1).Should().NotBeNull();
    }

    [Fact]
    public async Task AnActionWithTheWrongCase_DoesNotConsumeTheCountdown()
    {
        var time = new FakeTimeProvider(T0);
        var countdowns = new PcPowerCountdowns(time);
        var notices = new PcPowerNotices(time);
        countdowns.Scheduled("pc-casa", Id1, Countdown("RESTART"));
        var recorder = RecorderWithoutDatabase(countdowns, notices, time);

        await recorder.RecordAsync("pc-casa", Notice(Id1, "refused", "restart"), CancellationToken.None);

        countdowns.IsLive("pc-casa", Id1).Should().BeTrue();
    }

    // ---- PcPowerOutcomeRetention ----

    [Fact]
    public async Task ThePurge_RejectsNullArguments()
    {
        var time = new FakeTimeProvider(T0);

        var noDb = () => PcPowerOutcomeRetention.PurgeExpiredAsync(null!, time, CancellationToken.None);
        await noDb.Should().ThrowAsync<ArgumentNullException>();
    }

    [Fact]
    public void TheRetentionRegistration_RejectsNullServices()
    {
        var act = () => PcPowerOutcomeRetention.AddPcPowerOutcomeRetention(null!);

        act.Should().Throw<ArgumentNullException>();
    }

    [Fact]
    public void TheRetentionRegistration_AddsOneNamedJob_AndReturnsTheSameCollection()
    {
        var services = new ServiceCollection();

        var returned = services.AddPcPowerOutcomeRetention();

        returned.Should().BeSameAs(services);
        using var provider = services.BuildServiceProvider();
        var jobs = provider.GetServices<AuditPurgeJob>().ToList();
        jobs.Should().ContainSingle().Which.Name.Should().Be(PcPowerOutcomeRetention.JobName);
        PcPowerOutcomeRetention.JobName.Should().Be("devices_pc_power_outcomes");
    }

    [Fact]
    public void RegisteringTwice_AddsTwoJobs_BecauseTheRegistrationIsNotIdempotent()
    {
        var services = new ServiceCollection();
        services.AddPcPowerOutcomeRetention().AddPcPowerOutcomeRetention();

        services.Count(s => s.ServiceType == typeof(AuditPurgeJob)).Should().Be(2);
    }
}
