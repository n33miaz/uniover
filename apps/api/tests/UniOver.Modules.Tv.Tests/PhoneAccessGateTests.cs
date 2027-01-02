using AwesomeAssertions;
using UniOver.Modules.Tv.Features.PhoneAccess;

namespace UniOver.Modules.Tv.Tests;

public sealed class PhoneAccessGateTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task A_lock_is_kept_only_while_somebody_holds_it_or_waits_for_it()
    {
        var gate = new PhoneAccessGate();
        var first = await gate.EnterAsync("pc-a", Ct);
        var second = gate.EnterAsync("pc-a", Ct);
        using var leaving = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        var third = gate.EnterAsync("pc-a", leaving.Token);
        await leaving.CancelAsync();

        await third.Invoking(t => t).Should().ThrowAsync<OperationCanceledException>();
        second.IsCompleted.Should().BeFalse();
        gate.Count.Should().Be(1);

        first.Dispose();
        (await second).Dispose();

        gate.Count.Should().Be(0);
    }
}
