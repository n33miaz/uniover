using AwesomeAssertions;
using Npgsql;
using UniOver.Modules.Training.Persistence;

namespace UniOver.Modules.Training.Tests.Persistence;

public sealed class WriteGateTests
{
    private static readonly TimeSpan Long = TimeSpan.FromSeconds(30);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task TheCrowdWaits_TheNextEntersWhenOneLeaves_AndOtherRowsDoNotWait()
    {
        var gate = new WriteGate();
        var first = await gate.EnterAsync("a", Long, Ct);
        using var second = await gate.EnterAsync("a", Long, Ct);

        var third = gate.EnterAsync("a", Long, Ct);
        using var other = await gate.EnterAsync("b", Long, Ct);

        third.IsCompleted.Should().BeFalse();
        first.Dispose();
        first.Dispose();
        using var entered = await third.WaitAsync(Long, Ct);
        gate.EnterAsync("a", TimeSpan.Zero, Ct).IsFaulted.Should().BeTrue("soltar duas vezes não abre uma vaga a mais");
    }

    [Fact]
    public async Task ACancelledWait_LeavesNothingBehind()
    {
        var gate = new WriteGate();
        var first = await gate.EnterAsync("a", Long, Ct);
        var second = await gate.EnterAsync("a", Long, Ct);
        using var cancel = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        var waiting = gate.EnterAsync("a", Long, cancel.Token);

        await cancel.CancelAsync();

        await FluentActions.Awaiting(() => waiting).Should().ThrowAsync<OperationCanceledException>();
        first.Dispose();
        second.Dispose();
        gate.Count.Should().Be(0);
    }

    [Fact]
    public async Task AWaitPastItsTimeout_FailsAsATransientDatabaseError()
    {
        var gate = new WriteGate();
        using var first = await gate.EnterAsync("a", Long, Ct);
        using var second = await gate.EnterAsync("a", Long, Ct);

        var failure = await FluentActions.Awaiting(() => gate.EnterAsync("a", TimeSpan.Zero, Ct))
            .Should().ThrowAsync<NpgsqlException>();

        failure.Which.IsTransient.Should().BeTrue("a resposta é 503 com Retry-After, não 500");
    }
}
