using System.Text.Json.Nodes;
using AwesomeAssertions;
using UniOver.BuildingBlocks.AgentProtocol;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.GetModuleInfo;
using UniOver.Modules.Devices.Ports;
using static UniOver.Modules.Devices.Tests.Transport.AgentHubHandoverKit;

namespace UniOver.Modules.Devices.Tests.Transport;

/// <summary>
/// A passagem de uma versão do agente para outra: a candidata (rota própria) só assume a conexão com o <c>hello</c> de passagem
/// válido, e a antiga sai com o motivo certo (<c>Handover</c> se ela declarou entendê-lo, <c>Replaced</c> nos demais casos).
/// </summary>
public sealed partial class AgentHubHandoverTests
{
    [Fact]
    public async Task ACandidate_WithAValidHandoverHello_IsPromoted_AndTheOldGetsHandover_WithoutADrop()
    {
        var rig = new Rig();
        var (old, oldRun, fresh, freshRun) = await ConnectAsync(rig, candidate: true);

        fresh.Push(Hello(handover: true));
        await oldRun.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);

        old.Closed.Should().Equal(AgentCloseReason.Handover);
        rig.Connections.IsCurrent(fresh).Should().BeTrue();
        rig.Connected.Should().BeTrue("a saída da antiga não derruba a presença");
        rig.Connections.IsInGrace(Slug).Should().BeFalse("nenhuma queda foi aberta");

        await Finish(freshRun, fresh);
    }

    [Fact]
    public async Task ACandidate_WhenTheOldNeverDeclaredTheHandoverCapability_ReplacesItWithReplaced_NotHandover()
    {
        // A antiga que não declarou entender o 4410 sairia sem sentido dele (reconectaria e tiraria a nova do lugar): com
        // "replaced", que qualquer versão entende, ela espera antes de voltar.
        var rig = new Rig();
        var (old, oldRun, fresh, freshRun) = await ConnectAsync(rig, candidate: true, oldKnowsHandover: false);

        fresh.Push(Hello(handover: true));
        await oldRun.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);

        old.Closed.Should().Equal(AgentCloseReason.Replaced);
        rig.Connections.IsCurrent(fresh).Should().BeTrue();
        await WaitUntil(() => fresh.Sent.Count > 0, "a confirmação enviada");

        await Finish(freshRun, fresh);
    }

    [Fact]
    public async Task TheOldThatLeavesByHandover_IsClosedOnlyAfterItsPendingCommandsAnswer_AndTheAnswerIsDelivered()
    {
        var rig = new Rig();
        var (old, oldRun, fresh, freshRun) = await ConnectAsync(rig, candidate: true);
        var commandId = Guid.CreateVersion7();
        using var pending = rig.Correlator.Expect(Slug, commandId);
        pending.TryBeginSend(old).Should().BeTrue();

        fresh.Push(Hello(handover: true));
        await WaitUntil(() => rig.Connections.IsCurrent(fresh), "a nova ser a atual");
        await Task.Delay(100, TestContext.Current.CancellationToken);
        old.Closed.Should().BeEmpty("a antiga ainda tem um comando em curso e a nova não a derruba antes da resposta");

        // A sessão que saiu por passagem ainda entrega a resposta (a de uma substituída seria descartada).
        old.Push(CommandResult(commandId));
        var reply = await pending.Reply.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        reply.CorrelationId.Should().Be(commandId);
        reply.Ok.Should().BeTrue();

        await AdvanceUntil(rig, oldRun);
        old.Closed.Should().Equal(AgentCloseReason.Handover);

        await Finish(freshRun, fresh);
    }

    [Fact]
    public async Task TheOldThatLeavesByHandover_IsClosedAnywayWhenItsCommandNeverAnswers()
    {
        var rig = new Rig();
        var (old, oldRun, fresh, freshRun) = await ConnectAsync(rig, candidate: true);
        using var pending = rig.Correlator.Expect(Slug, Guid.CreateVersion7());
        pending.TryBeginSend(old).Should().BeTrue();

        fresh.Push(Hello(handover: true));
        await WaitUntil(() => rig.Connections.IsCurrent(fresh), "a nova ser a atual");

        await AdvanceUntil(rig, oldRun);

        old.Closed.Should().Equal([AgentCloseReason.Handover], "passado o prazo a antiga sai mesmo sem a resposta");
        await Finish(freshRun, fresh);
    }

    [Fact]
    public async Task APromotedCandidate_GetsTheConfirmation_First_WithTheInstanceIdAndTheHelloId()
    {
        var rig = new Rig();
        var (old, oldRun, fresh, freshRun) = await ConnectAsync(rig, candidate: true);

        var hello = Hello(handover: true);
        fresh.Push(hello);
        await oldRun.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        await WaitUntil(() => fresh.Sent.Count > 0, "a confirmação enviada");

        var helloJson = JsonNode.Parse(hello)!;
        var ack = JsonNode.Parse(fresh.Sent[0])!;
        ack["type"]!.GetValue<string>().Should().Be("agent.handover.accepted.v1");
        ack["source"]!.GetValue<string>().Should().Be("api");
        ack["target"]!.GetValue<string>().Should().Be($"agent:{Slug}");
        ack["body"]!["instanceId"]!.GetValue<string>().Should().Be(helloJson["body"]!["instanceId"]!.GetValue<string>());
        ack["correlationId"]!.GetValue<string>().Should().Be(helloJson["id"]!.GetValue<string>());
        old.Closed.Should().Equal(AgentCloseReason.Handover);

        await Finish(freshRun, fresh);
    }

    [Fact]
    public async Task ACandidate_ThatReconnectsAfterALostConfirmation_IsPromotedAgain_WithoutClosingAnyoneElse()
    {
        // A 1ª conexão da versão nova foi promovida (a antiga saiu), mas a confirmação se perdeu e a conexão caiu: a reconexão volta
        // como candidata (o agente só deixa de ser candidato com a confirmação) e entra de novo, sem derrubar mais nada.
        var rig = new Rig();
        var (old, oldRun, first, firstRun) = await ConnectAsync(rig, candidate: true);
        first.Push(Hello(handover: true));
        await oldRun.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        await Finish(firstRun, first);

        var again = new ScriptedSession(candidate: true);
        var againRun = rig.Run(again);
        again.Push(Hello(handover: true));
        await WaitUntil(() => rig.Connections.IsCurrent(again), "a reconexão candidata ser a atual");
        await WaitUntil(() => again.Sent.Count > 0, "a confirmação da reconexão");

        old.Closed.Should().Equal(AgentCloseReason.Handover);
        again.Closed.Should().BeEmpty();

        await Finish(againRun, again);
    }

    [Fact]
    public async Task ACandidate_WhoseConfirmationCannotBeSent_IsToldToTryAgain_AndTheOldLinkStaysAsItWas()
    {
        var rig = new Rig();
        var (old, oldRun, fresh, freshRun) = await ConnectAsync(rig, candidate: true, newSends: false);
        var before = rig.Presence.Get(Slug)!;
        rig.Time.Advance(TimeSpan.FromSeconds(1));

        fresh.Push(Hello(handover: true));
        await freshRun.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);

        fresh.Closed.Should().Equal(AgentCloseReason.Shutdown);
        old.Closed.Should().BeEmpty("the agent never learned that the new link was accepted");
        oldRun.IsCompleted.Should().BeFalse();
        rig.Connections.IsCurrent(old).Should().BeTrue();
        rig.Connections.IsInGrace(Slug).Should().BeFalse();
        rig.Presence.Get(Slug)!.ConnectedSince.Should().Be(before.ConnectedSince);
        rig.Presence.Get(Slug)!.Capabilities.Should().Equal(before.Capabilities);

        var again = new ScriptedSession(candidate: true);
        var againRun = rig.Run(again);
        again.Push(Hello(handover: true));
        await oldRun.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        old.Closed.Should().Equal(AgentCloseReason.Handover);
        rig.Connections.IsCurrent(again).Should().BeTrue();

        await Finish(againRun, again);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ACandidate_ThatLeavesThisServer_IsToldToTryAgain_AndOneThatLeavesAnotherIsPromoted(bool reachedTheOneItLeaves)
    {
        var rig = new Rig();
        var (old, oldRun, fresh, freshRun) = await ConnectAsync(rig, candidate: true);

        fresh.Push(HandoverHello(Guid.CreateVersion7().ToString(), reachedTheOneItLeaves ? rig.Hub.InstanceId : "outra-instancia"));

        if (reachedTheOneItLeaves)
        {
            await freshRun.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
            fresh.Closed.Should().Equal([AgentCloseReason.Shutdown], "é o código de quem deve tentar de novo");
            fresh.Sent.Should().BeEmpty("sem confirmação o agente segue na conexão atual");
            old.Closed.Should().BeEmpty();
            rig.Connections.IsCurrent(old).Should().BeTrue();
            await Finish(oldRun, old);
            return;
        }

        await WaitUntil(() => rig.Connections.IsCurrent(fresh), "a nova ser a atual");
        await WaitUntil(() => fresh.Sent.Count > 0, "a confirmação");
        fresh.Sent[0].Should().Contain("agent.handover.accepted.v1");
        await AdvanceUntil(rig, oldRun);
        await Finish(freshRun, fresh);
    }

    [Fact]
    public async Task ACandidate_WithNothingToReplace_BecomesTheCurrentOneWithAValidHello()
    {
        var rig = new Rig();
        var fresh = new ScriptedSession(candidate: true);
        var freshRun = rig.Run(fresh);

        fresh.Push(Hello(handover: true));
        await WaitUntil(() => rig.Connections.IsCurrent(fresh), "a candidata ser a atual");

        fresh.Closed.Should().BeEmpty();
        await Finish(freshRun, fresh);
    }

    [Fact]
    public void TheModuleInfo_ListsTheHandoverFeature()
    {
        new GetModuleInfoHandler("1.2.3").Handle().Features.Should().Contain("agent.handover.v1");
    }
}
