using AwesomeAssertions;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

public sealed class PcKeyBudgetTests
{
    private static readonly Guid Alice = Guid.Parse("22222222-2222-7222-8222-222222222222");
    private static readonly Guid Bruno = Guid.Parse("33333333-3333-7333-8333-333333333333");

    [Fact]
    public void EveryRepeatCountsAsAPress_AndThePerMinuteCeilingIsPerAccount()
    {
        var budget = new PcKeyBudget(new FakeTimeProvider(DateTimeOffset.UnixEpoch));

        budget.TryTake(Alice, PcKeyBudget.PressesPerMinute - 1).Should().BeTrue();
        budget.TryTake(Alice, 1).Should().BeTrue();
        budget.TryTake(Alice, 1).Should().BeFalse();
        budget.TryTake(Bruno, 50).Should().BeTrue("o teto é de cada conta");
    }

    [Fact]
    public void ARefundGivesBackWhatWasNeverSent_NeverBelowZero_AndOnlyInTheCurrentWindow()
    {
        var time = new FakeTimeProvider(DateTimeOffset.UnixEpoch);
        var budget = new PcKeyBudget(time);
        budget.TryTake(Alice, PcKeyBudget.PressesPerMinute).Should().BeTrue();
        budget.TryTake(Alice, 1).Should().BeFalse();

        budget.Refund(Alice, 50);
        budget.TryTake(Alice, 50).Should().BeTrue("os 50 que não saíram voltaram");
        budget.TryTake(Alice, 1).Should().BeFalse();

        budget.Refund(Bruno, 10); // sem janela: nada acontece
        budget.TryTake(Bruno, PcKeyBudget.PressesPerMinute).Should().BeTrue();
        budget.Refund(Bruno, PcKeyBudget.PressesPerMinute * 3);
        budget.TryTake(Bruno, PcKeyBudget.PressesPerMinute).Should().BeTrue("devolver demais não cria crédito negativo, só zera");
        budget.TryTake(Bruno, 1).Should().BeFalse();

        time.Advance(TimeSpan.FromMinutes(2));
        budget.Refund(Alice, 100); // janela vencida: ignorado
        budget.TryTake(Alice, PcKeyBudget.PressesPerMinute).Should().BeTrue();
        budget.TryTake(Alice, 1).Should().BeFalse("a devolução tardia não aumentou o teto");
    }

    [Fact]
    public void TheWindowOfOneAccountRestartsWithoutAnyoneElseNeedingAScan()
    {
        var time = new FakeTimeProvider(DateTimeOffset.UnixEpoch);
        var budget = new PcKeyBudget(time);
        budget.TryTake(Alice, PcKeyBudget.PressesPerMinute).Should().BeTrue();
        budget.TryTake(Bruno, 5).Should().BeTrue();

        time.Advance(TimeSpan.FromSeconds(61));

        budget.TryTake(Alice, PcKeyBudget.PressesPerMinute).Should().BeTrue("a janela de Alice venceu");
        budget.TryTake(Alice, 1).Should().BeFalse();
    }

    [Fact]
    public void ARefusedRequestSpendsNothing_AndTheWindowOpensAgainAfterAMinute()
    {
        var time = new FakeTimeProvider(DateTimeOffset.UnixEpoch);
        var budget = new PcKeyBudget(time);
        budget.TryTake(Alice, PcKeyBudget.PressesPerMinute - 10).Should().BeTrue();

        budget.TryTake(Alice, 11).Should().BeFalse();
        budget.TryTake(Alice, 10).Should().BeTrue("o pedido recusado não gastou nada");

        time.Advance(TimeSpan.FromMinutes(1));
        budget.TryTake(Alice, PcKeyBudget.PressesPerMinute).Should().BeTrue();
    }
}
