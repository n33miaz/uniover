using AwesomeAssertions;
using UniOver.Modules.Devices.Features.PcControl;
using static UniOver.Modules.Devices.Tests.PcControl.PcRtcSessionsEdgeKit;

namespace UniOver.Modules.Devices.Tests.PcControl;

public sealed class PcRtcSessionsReplacementEdgeTests
{
    // ---------- TryOpen / replacement ----------

    [Fact]
    public void TryOpen_RefusesANonOwnerWhileAnotherPersonHoldsTheLivePc_AndReportsNothingToReplace()
    {
        var (sessions, _) = Build();
        var bruno = sessions.Open(Bruno, Guid.NewGuid(), "pc-casa");

        var opened = sessions.TryOpen(Alice, false, Guid.NewGuid(), "pc-casa", null, PcRtcScopes.Pc, null, out var previous);

        opened.Should().BeNull();
        previous.Should().BeEmpty();
        sessions.Get(bruno.Id, Bruno, negotiating: false).Should().Be(bruno, "a recusa não mexe em nada");
        sessions.ForAgent("pc-casa").Should().ContainSingle();
    }

    [Fact]
    public void TryOpen_TheOwnerTakesAnyonesPc_AndGetsTheirSessionsAsPrevious()
    {
        var (sessions, _) = Build();
        var bruno = sessions.Open(Bruno, Guid.NewGuid(), "pc-casa");

        var opened = sessions.TryOpen(Alice, true, Guid.NewGuid(), "pc-casa", null, PcRtcScopes.Pc, null, out var previous);

        opened.Should().NotBeNull();
        previous.Should().BeEquivalentTo([bruno]);
        sessions.Get(bruno.Id, Bruno, negotiating: false).Should().NotBeNull("quem substitui é que tira, depois de o agente aceitar");
    }

    [Fact]
    public void TryOpen_ThePersonsOwnSessionNeverBlocksThem_AndIsReportedAsPrevious()
    {
        var (sessions, _) = Build();
        var first = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");

        var second = sessions.TryOpen(Alice, false, Guid.NewGuid(), "pc-casa", null, PcRtcScopes.Pc, null, out var previous);

        second.Should().NotBeNull();
        previous.Should().BeEquivalentTo([first]);
    }

    [Fact]
    public void TryOpen_AnotherPcOrADifferentlyCasedSlugDoesNotBlock_AndIsNotPrevious()
    {
        var (sessions, _) = Build();
        sessions.Open(Bruno, Guid.NewGuid(), "pc-bruno");
        sessions.Open(Bruno, Guid.NewGuid(), "PC-CASA");

        var opened = sessions.TryOpen(Alice, false, Guid.NewGuid(), "pc-casa", null, PcRtcScopes.Pc, null, out var previous);

        opened.Should().NotBeNull("o PC é comparado sem normalizar a caixa");
        previous.Should().BeEmpty();
    }

    [Fact]
    public void TryOpen_ALiveChannelBlocksUpToTheExactLimit_AndAFarOlderOneNoLonger()
    {
        var (sessions, time) = Build();
        sessions.Open(Bruno, Guid.NewGuid(), "pc-casa");

        time.Advance(LiveWindow);
        sessions.HasLiveSessionOfAnother("pc-casa", Alice).Should().BeTrue("no limite exato ainda é vivo");
        sessions.TryOpen(Alice, false, Guid.NewGuid(), "pc-casa", null, PcRtcScopes.Pc, null, out _).Should().BeNull();

        time.Advance(TimeSpan.FromTicks(1));
        sessions.HasLiveSessionOfAnother("pc-casa", Alice).Should().BeFalse("o agente caiu sem avisar");
        sessions.TryOpen(Alice, false, Guid.NewGuid(), "pc-casa", null, PcRtcScopes.Pc, null, out var previous).Should().NotBeNull();
        previous.Should().ContainSingle("a velha ainda está no registro, só deixou de segurar o PC");
    }

    [Fact]
    public void TryOpen_AScreenSessionIsNeverReportedAsPrevious_AndAScreenAloneDoesNotBlockAnotherPerson()
    {
        var (sessions, _) = Build();
        var (parent, screen, _, _) = OpenScreenPair(sessions, Bruno);

        sessions.TryOpen(Alice, true, Guid.NewGuid(), "pc-casa", null, PcRtcScopes.Pc, null, out var previous);
        previous.Select(s => s.Id).Should().BeEquivalentTo([parent.Id]);
        previous.Should().NotContain(s => s.Id == screen.Id);

        var (sessions2, _) = Build();
        var (parent2, _, family2, _) = OpenScreenPair(sessions2, Bruno);
        sessions2.TakeOwned(parent2.Id, Bruno, family2).Should().NotBeNull();
        sessions2.HasLiveSessionOfAnother("pc-casa", Alice).Should().BeFalse("sobrou só a tela, que não segura o PC");
    }

    [Fact]
    public void HasLiveSessionOfAnother_IsFalseForAnEmptyRegistry_AndForTheOwnSession()
    {
        var (sessions, _) = Build();
        sessions.HasLiveSessionOfAnother("pc-casa", Alice).Should().BeFalse();

        sessions.Open(Alice, Guid.NewGuid(), "pc-casa");
        sessions.HasLiveSessionOfAnother("pc-casa", Alice).Should().BeFalse();
        sessions.HasLiveSessionOfAnother("pc-casa", Bruno).Should().BeTrue();
        sessions.HasLiveSessionOfAnother("outro-pc", Bruno).Should().BeFalse();
    }
}
