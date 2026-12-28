using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.AgentProtocol;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.BuildingBlocks.Persistence;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.GetModuleInfo;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Persistence;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>As contagens de energia: tomadas uma vez, só a mais recente vigora; canceladas e velhas são esquecidas.</summary>
public sealed class PcPowerCountdownsTests
{
    private static readonly DateTimeOffset T0 = DateTimeOffset.Parse("2026-11-21T14:00:00Z", System.Globalization.CultureInfo.InvariantCulture);
    private static readonly Guid Agent = Guid.Parse("0192f1e4-0000-7000-8000-000000000001");
    private static readonly Guid Owner = Guid.Parse("0192f1e4-0000-7000-8000-000000000002");
    private static readonly Guid First = Guid.Parse("0192f1e4-0000-7000-8000-0000000000a1");
    private static readonly Guid Second = Guid.Parse("0192f1e4-0000-7000-8000-0000000000a2");

    private static PcPowerCountdown Countdown(string action) =>
        new(Agent, Owner, new Security.ClientInfo("203.0.113.9", "painel/1.0"), action);

    [Fact]
    public void TheApi_ListsTheOutcomeOfTheCountdown_AndTakesItFromTheAgent()
    {
        GetModuleInfoHandler.AgentFeatures.Should().Contain("pc.power.outcome.v1");
        AgentMessageDirections.FromAgent.Should().Contain(AgentMessageTypes.PcPowerOutcomeV1);
        new PcAgentMessageHandler(null!, null!, null!, null!, null!).HandledTypes.Should().Contain(AgentMessageTypes.PcPowerOutcomeV1);
        GetModuleInfoHandler.AgentFeatures.Should().Contain("pc.power.outcome.ack.v1");
        AgentMessageDirections.ToAgent.Should().Contain(AgentMessageTypes.PcPowerOutcomeAckV1);
    }

    [Fact]
    public void TheCountdown_IsTakenOnce_ByItsId_AndOnlyForItsAgent()
    {
        var countdowns = new PcPowerCountdowns(new FakeTimeProvider(T0));
        countdowns.Scheduled("pc-casa", First, Countdown("RESTART"));

        countdowns.Take("outro-pc", First).Should().BeNull();
        countdowns.Take("pc-casa", Second).Should().BeNull("outra contagem");
        var taken = countdowns.Take("pc-casa", First);

        taken.Should().NotBeNull();
        taken!.UserId.Should().Be(Owner);
        taken.Action.Should().Be("RESTART");
        countdowns.Take("pc-casa", First).Should().BeNull("o desfecho só é gravado uma vez");
    }

    [Fact]
    public void OnlyTheLatestCountdown_IsCurrent_AndAnUnknownAgentLetsTheOutcomeThrough()
    {
        var countdowns = new PcPowerCountdowns(new FakeTimeProvider(T0));
        countdowns.IsCurrent("pc-casa", First).Should().BeTrue("a instância não conhece nenhuma contagem");
        countdowns.Scheduled("pc-casa", First, Countdown("SHUTDOWN"));
        countdowns.Scheduled("pc-casa", Second, Countdown("SHUTDOWN"));

        countdowns.IsCurrent("pc-casa", First).Should().BeFalse();
        countdowns.IsCurrent("pc-casa", Second).Should().BeTrue();
        countdowns.Take("pc-casa", First).Should().NotBeNull("a pessoa da contagem antiga continua sendo a dela");
    }

    [Fact]
    public void OnlyTheLatestRememberedCountdown_IsLive()
    {
        var time = new FakeTimeProvider(T0);
        var countdowns = new PcPowerCountdowns(time);
        countdowns.IsLive("pc-casa", First).Should().BeFalse("a instância não sabe de nenhuma");
        countdowns.Scheduled("pc-casa", First, Countdown("SHUTDOWN"));
        countdowns.IsLive("pc-casa", First).Should().BeTrue();
        countdowns.IsLive("outro-pc", First).Should().BeFalse();

        countdowns.Take("pc-casa", First);
        countdowns.IsLive("pc-casa", First).Should().BeFalse("o desfecho dela já chegou");
        countdowns.Scheduled("pc-casa", Second, Countdown("SHUTDOWN"));
        countdowns.IsLive("pc-casa", First).Should().BeFalse();
        countdowns.IsLive("pc-casa", Second).Should().BeTrue();
        time.Advance(PcPowerCountdowns.Lifetime + TimeSpan.FromSeconds(1));
        countdowns.IsLive("pc-casa", Second).Should().BeFalse();
    }

    [Fact]
    public void PeekingAtTheCountdown_KeepsIt_AndOnlyForItsAgent()
    {
        var countdowns = new PcPowerCountdowns(new FakeTimeProvider(T0));
        countdowns.Scheduled("pc-casa", First, Countdown("SHUTDOWN"));
        countdowns.Peek("pc-casa", First).Should().NotBeNull();

        countdowns.Peek("pc-casa", First)!.UserId.Should().Be(Owner, "olhar não tira a contagem");
        countdowns.Peek("outro-pc", First).Should().BeNull();
    }

    [Fact]
    public void TheCancelOfAGivenCountdown_ForgetsOnlyThatOne_AndOnlyForItsAgent()
    {
        var countdowns = new PcPowerCountdowns(new FakeTimeProvider(T0));
        countdowns.Scheduled("pc-casa", First, Countdown("SHUTDOWN"));
        countdowns.Scheduled("pc-casa", Second, Countdown("RESTART"));

        countdowns.Cancelled("outro-pc", Second);
        countdowns.Cancelled("pc-casa", First);

        countdowns.Take("pc-casa", First).Should().BeNull();
        countdowns.Take("pc-casa", Second).Should().NotBeNull("a contagem de agora não foi a cancelada");
    }

    [Fact]
    public void ACancelledOrOldCountdown_IsForgotten()
    {
        var time = new FakeTimeProvider(T0);
        var countdowns = new PcPowerCountdowns(time);
        countdowns.Scheduled("pc-casa", First, Countdown("SHUTDOWN"));
        countdowns.Cancelled("pc-casa");
        countdowns.Take("pc-casa", First).Should().BeNull();

        countdowns.Scheduled("pc-casa", Second, Countdown("SHUTDOWN"));
        time.Advance(PcPowerCountdowns.Lifetime + TimeSpan.FromSeconds(1));
        countdowns.Take("pc-casa", Second).Should().BeNull();
    }
}

/// <summary>O recibo do desfecho: retenção maior que o reenvio do agente, chave única no schema e limpeza diária.</summary>
public sealed class PcPowerOutcomeReceiptTests
{
    [Fact]
    public void TheReceipt_OutlivesTheDayTheAgentKeepsResending()
    {
        PcPowerOutcomeReceipt.Retention.Should().BeGreaterThan(TimeSpan.FromHours(24), "o agente reenvia por até um dia");
        PcPowerOutcomeReceipt.Retention.Should().BeLessThanOrEqualTo(TimeSpan.FromHours(25), "o banco gratuito tem pouco espaço");
    }

    [Fact]
    public void TheReceipt_IsUniqueByAgentCountdownAndOutcome_InTheDevicesSchema()
    {
        // Só monta o modelo: nenhuma conexão é aberta.
        using var db = new DevicesDbContext(new DbContextOptionsBuilder<DevicesDbContext>()
            .UseNpgsql("Host=modelo.invalid;Database=modelo").Options);
        var entity = db.Model.FindEntityType(typeof(PcPowerOutcomeReceipt))!;

        entity.GetSchema().Should().Be(DevicesDbContext.SchemaName);
        entity.GetTableName().Should().Be("pc_power_outcome_receipts");
        entity.FindPrimaryKey()!.Properties.Select(p => p.Name).Should()
            .Equal(nameof(PcPowerOutcomeReceipt.AgentId), nameof(PcPowerOutcomeReceipt.CountdownId), nameof(PcPowerOutcomeReceipt.Outcome));
        entity.GetIndexes().Should().Contain(i => i.Properties.Single().Name == nameof(PcPowerOutcomeReceipt.RecordedAt));
        entity.GetForeignKeys().Should().OnlyContain(f => f.PrincipalEntityType.ClrType == typeof(UniOver.Modules.Devices.Domain.Agent), "nada fora do schema");
    }

    [Fact]
    public void TheExpiredReceipts_AreCleanedByTheDailyRetentionService()
    {
        var jobs = new ServiceCollection().AddPcPowerOutcomeRetention().BuildServiceProvider().GetServices<AuditPurgeJob>();

        jobs.Should().ContainSingle(j => j.Name == PcPowerOutcomeRetention.JobName);
    }
}

/// <summary>O aviso do último desfecho: mostrado com a hora em que aconteceu até ser esquecido ou vencer.</summary>
public sealed class PcPowerNoticesTests
{
    private static readonly DateTimeOffset T0 = DateTimeOffset.Parse("2026-11-21T14:00:00Z", System.Globalization.CultureInfo.InvariantCulture);
    private static readonly DateTimeOffset Happened = T0.AddSeconds(-40);

    [Fact]
    public void TheLastOutcome_IsShownWithTheTimeItHappened_UntilItIsForgottenOrOld()
    {
        var time = new FakeTimeProvider(T0);
        var notices = new PcPowerNotices(time);
        notices.Get("pc-casa").Should().BeNull();

        var lost = new PcPowerNotice(Guid.CreateVersion7(), "RESTART", "lost", Happened);
        notices.Set("pc-casa", lost);
        notices.Get("pc-casa").Should().Be(lost);
        notices.Get("outro-pc").Should().BeNull();

        notices.Forget("pc-casa");
        notices.Get("pc-casa").Should().BeNull("uma contagem nova apaga o desfecho da anterior");

        notices.Set("pc-casa", lost with { Outcome = "refused" });
        time.Advance(PcPowerNotices.Lifetime + TimeSpan.FromSeconds(1));
        notices.Get("pc-casa").Should().BeNull();
    }
}
