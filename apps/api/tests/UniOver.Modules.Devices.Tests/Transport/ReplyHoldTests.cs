using AwesomeAssertions;
using Microsoft.Extensions.Options;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Ports;

namespace UniOver.Modules.Devices.Tests.Transport;

public sealed class ReplyHoldTests
{
    [Fact]
    public async Task AnAgentThatDropsAndComesBackInsideTheHold_StillDeliversTheResultOfThePendingCommand()
    {
        var rig = new RestartRig();
        var first = new RecordingSession("pc-casa");
        var running = rig.Hub.RunSessionAsync(first, TestContext.Current.CancellationToken);
        await RestartRig.SettleAsync();
        var commandId = Guid.CreateVersion7();
        using var pending = rig.Correlator.Expect("pc-casa", commandId);
        pending.TryBeginSend(first).Should().BeTrue("o comando saiu pela sessão que vai cair");

        first.End();
        await running.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        rig.Time.Advance(TimeSpan.FromSeconds(2));
        pending.Reply.IsCompleted.Should().BeFalse("a conexão caiu, mas o agente costuma voltar em segundos: o comando espera");

        var second = new RecordingSession("pc-casa");
        var resumed = rig.Hub.RunSessionAsync(second, TestContext.Current.CancellationToken);
        await RestartRig.SettleAsync();
        rig.Time.Advance(TimeSpan.FromSeconds(10));
        pending.Reply.IsCompleted.Should().BeFalse("voltou: o prazo da queda já não vale para este comando");
        rig.Correlator.TryComplete("pc-casa", commandId, new AgentReply(commandId, true, null)).Should().BeTrue();
        (await pending.Reply).Ok.Should().BeTrue();

        second.End();
        await resumed.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
    }

    [Fact]
    public async Task AnAgentThatDoesNotComeBackInTheHold_FailsTheCommandAsOffline()
    {
        var rig = new RestartRig();
        var session = new RecordingSession("pc-casa");
        var running = rig.Hub.RunSessionAsync(session, TestContext.Current.CancellationToken);
        await RestartRig.SettleAsync();
        using var pending = rig.Correlator.Expect("pc-casa", Guid.CreateVersion7());
        pending.TryBeginSend(session).Should().BeTrue();

        session.End();
        await running.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        rig.Time.Advance(TimeSpan.FromSeconds(4));
        pending.Reply.IsCompleted.Should().BeFalse();
        rig.Time.Advance(TimeSpan.FromSeconds(2));

        await pending.Invoking(p => p.Reply).Should().ThrowAsync<AgentDisconnectedException>();
    }

    [Fact]
    public async Task ARevokedAgent_FailsItsCommandsAtOnce_ItWillNotComeBack()
    {
        var rig = new RestartRig();
        var session = new RecordingSession("pc-casa");
        var running = rig.Hub.RunSessionAsync(session, TestContext.Current.CancellationToken);
        await RestartRig.SettleAsync();
        using var pending = rig.Correlator.Expect("pc-casa", Guid.CreateVersion7());

        await rig.Connections.CloseAsync("pc-casa", AgentCloseReason.Revoked, TestContext.Current.CancellationToken);
        session.End();
        await running.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);

        await pending.Invoking(p => p.Reply).Should().ThrowAsync<AgentDisconnectedException>();
    }

    [Fact]
    public void OnlyTheCommandsSentByTheSessionThatDropped_AreHeld()
    {
        var time = new FakeTimeProvider(RestartRig.Start);
        var correlator = new ReplyCorrelator(time, Options.Create(new DevicesTransportOptions()));
        var dropped = new object();
        var other = new object();
        using var sent = correlator.Expect("pc-casa", Guid.CreateVersion7());
        sent.TryBeginSend(dropped).Should().BeTrue();
        using var sentElsewhere = correlator.Expect("pc-casa", Guid.CreateVersion7());
        sentElsewhere.TryBeginSend(other).Should().BeTrue();
        using var notSentYet = correlator.Expect("pc-casa", Guid.CreateVersion7());

        correlator.Hold("pc-casa", dropped);
        using var createdAfter = correlator.Expect("pc-casa", Guid.CreateVersion7());
        time.Advance(TimeSpan.FromSeconds(6));

        sent.Reply.IsFaulted.Should().BeTrue("o prazo da queda acabou sem o agente voltar");
        sentElsewhere.Reply.IsCompleted.Should().BeFalse("saiu por outra sessão: a queda desta não é dele");
        notSentYet.Reply.IsCompleted.Should().BeFalse("ainda espera uma sessão para sair: segue o prazo da entrega");
        createdAfter.Reply.IsCompleted.Should().BeFalse("nasceu depois da queda: nunca entra no hold");
    }

    [Fact]
    public async Task AFailedWait_NeverLetsTheCommandBeSentAfterwards()
    {
        var correlator = new ReplyCorrelator(new FakeTimeProvider(RestartRig.Start), Options.Create(new DevicesTransportOptions()));
        using var pending = correlator.Expect("pc-casa", Guid.CreateVersion7());

        correlator.FailAll("pc-casa");

        pending.TryBeginSend(new object()).Should().BeFalse("a API já respondeu falha: o comando não pode sair depois");
        await pending.Invoking(p => p.Reply).Should().ThrowAsync<AgentDisconnectedException>();
    }

    [Fact]
    public async Task AfterAFail_TheCommandCannotBeSentNorCompleted_AndAReplyThatWonStays()
    {
        var correlator = new ReplyCorrelator(new FakeTimeProvider(RestartRig.Start), Options.Create(new DevicesTransportOptions()));
        var failed = Guid.CreateVersion7();
        var answered = Guid.CreateVersion7();
        using var failing = correlator.Expect("pc-casa", failed);
        using var replied = correlator.Expect("pc-casa", answered);
        correlator.TryComplete("pc-casa", answered, new AgentReply(answered, true, null)).Should().BeTrue();

        correlator.FailAll("pc-casa");

        failing.TryBeginSend(new object()).Should().BeFalse();
        correlator.TryComplete("pc-casa", failed, new AgentReply(failed, true, null)).Should().BeFalse("falhou: nenhuma resposta tardia vira sucesso");
        await failing.Invoking(p => p.Reply).Should().ThrowAsync<AgentDisconnectedException>();
        (await replied.Reply).Ok.Should().BeTrue("a resposta que chegou antes não é sobrescrita pela falha");
    }

    [Fact]
    public async Task TheFailureIsMarkedBeforeTheWaitLeavesTheCorrelator_SoAReconnectionCannotSqueezeASendInBetween()
    {
        // Interleaving controlado: o lock da espera é segurado pelo teste (por reflexão, é o ponto exato em que a reconexão
        // chamaria TryBeginSend). O FailAll tem de ficar parado AQUI, com a espera ainda no correlator, e só tirá-la depois de
        // marcar a falha; se removesse primeiro, haveria uma janela com a espera fora do dicionário e ainda enviável.
        var correlator = new ReplyCorrelator(new FakeTimeProvider(RestartRig.Start), Options.Create(new DevicesTransportOptions()));
        using var pending = correlator.Expect("pc-casa", Guid.CreateVersion7());
        var gate = pending.GetType().GetField("_gate", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)!.GetValue(pending)!;

        Task failing;
        bool stillThere;
        bool finishedEarly;
        Monitor.Enter(gate);
        try
        {
            failing = Task.Run(() => correlator.FailAll("pc-casa"), TestContext.Current.CancellationToken);
            Thread.Sleep(300);
            finishedEarly = failing.IsCompleted;
            stillThere = !IsEmpty(correlator);
        }
        finally
        {
            Monitor.Exit(gate);
        }

        finishedEarly.Should().BeFalse("o FailAll espera a transição da espera, que o teste está segurando");
        stillThere.Should().BeTrue("a espera só sai do correlator depois de marcada como falha");
        await failing.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        pending.TryBeginSend(new object()).Should().BeFalse("a reconexão que liberasse o envio agora encontraria a falha já marcada");
        IsEmpty(correlator).Should().BeTrue();
    }

    /// <summary>O pedido com prazo zero termina na hora: verdadeiro se não há nenhuma espera no correlator.</summary>
    private static bool IsEmpty(ReplyCorrelator correlator)
    {
        var idle = correlator.WaitForIdleAsync(TimeSpan.Zero, CancellationToken.None);
        idle.IsCompletedSuccessfully.Should().BeTrue();
#pragma warning disable xUnit1031 // Já concluído de forma síncrona (prazo zero): não bloqueia.
        return idle.Result;
#pragma warning restore xUnit1031
    }

    [Fact]
    public async Task ZeroHold_FailsAtOnce_TheCommandsOfTheDroppedSession_LikeBefore()
    {
        var correlator = new ReplyCorrelator(new FakeTimeProvider(RestartRig.Start), Options.Create(new DevicesTransportOptions { ReplyHoldSeconds = 0 }));
        var session = new object();
        using var pending = correlator.Expect("pc-casa", Guid.CreateVersion7());
        pending.TryBeginSend(session);
        using var waiting = correlator.Expect("pc-casa", Guid.CreateVersion7());

        correlator.Hold("pc-casa", session);

        await pending.Invoking(p => p.Reply).Should().ThrowAsync<AgentDisconnectedException>();
        waiting.Reply.IsCompleted.Should().BeFalse("este ainda não saiu");
    }

    [Fact]
    public async Task WaitForIdle_ReturnsTrueWhenTheLastWaitEnds_AndFalseOnTimeout()
    {
        var time = new FakeTimeProvider(RestartRig.Start);
        var correlator = new ReplyCorrelator(time, Options.Create(new DevicesTransportOptions()));
        (await correlator.WaitForIdleAsync(TimeSpan.FromSeconds(1), TestContext.Current.CancellationToken)).Should().BeTrue("nada esperando");

        var pending = correlator.Expect("pc-casa", Guid.CreateVersion7());
        var timedOut = correlator.WaitForIdleAsync(TimeSpan.FromSeconds(1), TestContext.Current.CancellationToken);
        for (var i = 0; i < 30 && !timedOut.IsCompleted; i++)
        {
            time.Advance(TimeSpan.FromMilliseconds(50));
            await RestartRig.SettleAsync();
        }

        (await timedOut.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken)).Should().BeFalse();

        var done = correlator.WaitForIdleAsync(TimeSpan.FromSeconds(1), TestContext.Current.CancellationToken);
        pending.Dispose();
        for (var i = 0; i < 5 && !done.IsCompleted; i++)
        {
            time.Advance(TimeSpan.FromMilliseconds(50));
            await RestartRig.SettleAsync();
        }

        (await done.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken)).Should().BeTrue();
    }
}
