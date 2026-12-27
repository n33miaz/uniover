using AwesomeAssertions;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>A sessão do canal direto e os resultados do registro: os padrões do contrato e a semântica de valor que o registro usa ao trocar e ao reconstruir sessões.</summary>
public sealed class PcRtcSessionTests
{
    private static readonly Guid Alice = Guid.Parse("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e11");

    private static PcRtcSession Opened() =>
        new(Guid.CreateVersion7(), Alice, Guid.NewGuid(), "pc-casa", DateTimeOffset.UnixEpoch);

    [Fact]
    public void ASessionOpenedWithoutScopesIsThePcChannelOfAlways()
    {
        var session = Opened();

        session.Scopes.Should().Be(PcRtcScopes.Pc);
        session.SessionFamily.Should().BeNull();
        session.TvId.Should().BeNull();
        session.ParentSessionId.Should().BeNull();
        session.NegotiatedUntil.Should().BeNull();
    }

    [Fact]
    public void ASessionStartsCleanAndNotRestored()
    {
        var session = Opened();

        session.RevokePending.Should().BeFalse("a revogação só é marcada depois, quando o aviso não alcança o agente");
        session.Restored.Should().BeFalse("só uma reconstrução depois de a API reiniciar entra marcada");
    }

    [Fact]
    public void SessionsAreEqualByValueSoTheRegistryCanCompareWhatItStored()
    {
        var session = Opened();

        session.Should().Be(Opened() with { Id = session.Id, AgentId = session.AgentId });
        session.Should().NotBe(session with { UserId = Guid.NewGuid() });
        session.Should().NotBe(session with { AgentSlug = "outro-pc" });
    }

    [Fact]
    public void MarkingTheRevocationOrTheRebuildKeepsTheOtherFieldsOfTheCopy()
    {
        var session = Opened() with { SessionFamily = Guid.NewGuid(), Scopes = PcRtcScopes.Pc | PcRtcScopes.Tv, TvId = Guid.NewGuid() };

        var pending = session with { RevokePending = true };
        var restored = session with { Restored = true };

        pending.Should().BeEquivalentTo(session, o => o.Excluding(s => s.RevokePending));
        pending.RevokePending.Should().BeTrue();
        restored.Should().BeEquivalentTo(session, o => o.Excluding(s => s.Restored));
        restored.Restored.Should().BeTrue();
        session.RevokePending.Should().BeFalse("a troca no registro é por cópia: a sessão original não muda");
    }

    [Fact]
    public void ARestoreIsEqualByOutcomeAndSessionSoCallersCanCompareTheWholeResult()
    {
        var session = Opened();

        new PcRtcRestore(PcRtcRestoreOutcome.Closed, null).Should().Be(new PcRtcRestore(PcRtcRestoreOutcome.Closed, null));
        new PcRtcRestore(PcRtcRestoreOutcome.Restored, session).Should().Be(new PcRtcRestore(PcRtcRestoreOutcome.Restored, session));
        new PcRtcRestore(PcRtcRestoreOutcome.Known, session).Should().NotBe(new PcRtcRestore(PcRtcRestoreOutcome.Replaced, session));
    }
}
