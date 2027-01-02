using AwesomeAssertions;
using UniOver.Modules.Vacuum.Features;

namespace UniOver.Modules.Vacuum.Tests;

public sealed class VacuumPcTurnsTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task A_turn_is_kept_only_while_somebody_holds_it_or_waits_for_it()
    {
        var turns = new VacuumPcTurns();
        var first = await turns.EnterAsync("pc-a", Ct);
        var second = turns.EnterAsync("pc-a", Ct);
        using var leaving = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        var third = turns.EnterAsync("pc-a", leaving.Token);
        await leaving.CancelAsync();

        await third.Invoking(t => t).Should().ThrowAsync<OperationCanceledException>();
        second.IsCompleted.Should().BeFalse();
        turns.Count.Should().Be(1);

        first.Dispose();
        (await second).Dispose();

        turns.Count.Should().Be(0);
    }
}
