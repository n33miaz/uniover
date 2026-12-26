using AwesomeAssertions;
using Microsoft.AspNetCore.Http;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Identity.Contracts;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>A tela aberta que segue por mais um período: quais sessões do registro o prazo novo alcança, também depois de a API reiniciar.</summary>
public sealed class PcRtcExtendTests
{
    private const string Slug = "pc-casa";
    private static readonly Guid _alice = Guid.CreateVersion7();
    private static readonly Guid _bruno = Guid.CreateVersion7();
    private static readonly Guid _agent = Guid.CreateVersion7();
    private static readonly Guid _family = Guid.CreateVersion7();

    private readonly FakeTimeProvider _time = new(DateTimeOffset.UnixEpoch.AddYears(56));
    private readonly PcRtcSessions _sessions;

    public PcRtcExtendTests() => _sessions = new PcRtcSessions(_time);

    private PcRtcSession Parent()
    {
        var parent = _sessions.Open(_alice, _agent, Slug, _family);
        _sessions.FinishNegotiation(parent.Id, _alice, _time.GetUtcNow() + PcRtcHandler.MaxLifetime).Should().BeTrue();
        return parent;
    }

    /// <summary>O canal de controle que o agente devolveu depois de a API reiniciar: a tela ligada a ele não está no registro.</summary>
    private PcRtcSession RestoredParent()
    {
        var now = _time.GetUtcNow();
        var claimed = new PcRtcSession(
            Guid.CreateVersion7(), _alice, _agent, Slug, now, _family, NegotiatedUntil: now + PcRtcHandler.MaxLifetime);
        return _sessions.Restore(claimed).Session!;
    }

    private PcRtcSession? Extend(
        Guid screen, Guid parent, Guid? user = null, Guid? agent = null, Guid? family = null) =>
        _sessions.ScreenToExtend(screen, user ?? _alice, agent ?? _agent, Slug, family ?? _family, parent, out _);

    [Fact]
    public void TheOpenScreenOfThisLoginAndChannel_IsTheOneExtended()
    {
        var parent = Parent();
        var screen = _sessions.TryOpenScreen(_alice, _agent, Slug, _family, parent.Id, out _)!;

        _sessions.ScreenToExtend(screen.Id, _alice, _agent, Slug, _family, parent.Id, out var adopted)!.Id.Should().Be(screen.Id);
        adopted.Should().BeFalse();

        Extend(screen.Id, parent.Id, user: _bruno).Should().BeNull();
        Extend(screen.Id, parent.Id, agent: Guid.CreateVersion7()).Should().BeNull();
        Extend(screen.Id, parent.Id, family: Guid.CreateVersion7()).Should().BeNull();
        Extend(screen.Id, Guid.CreateVersion7()).Should().BeNull();
        Extend(parent.Id, parent.Id).Should().BeNull("o canal de controle não é uma tela");
    }

    [Fact]
    public void AScreenMarkedForRevocation_OrAlreadyClosed_IsNotExtended()
    {
        var parent = Parent();
        var screen = _sessions.TryOpenScreen(_alice, _agent, Slug, _family, parent.Id, out _)!;
        _sessions.MarkRevokePending(screen.Id);
        Extend(screen.Id, parent.Id).Should().BeNull();

        _sessions.TakeOwned(screen.Id, _alice);
        Extend(screen.Id, parent.Id).Should().BeNull();
    }

    [Fact]
    public void AScreenIsNotExtendedPastItsControlChannel()
    {
        var parent = Parent();
        var screen = _sessions.TryOpenScreen(_alice, _agent, Slug, _family, parent.Id, out _)!;
        _time.Advance(PcRtcHandler.MaxLifetime);
        Extend(screen.Id, parent.Id).Should().BeNull();
    }

    [Fact]
    public void AScreenIsExtendedOnlyBeforeItsOwnDeadline()
    {
        var parent = Parent();
        var screen = _sessions.TryOpenScreen(_alice, _agent, Slug, _family, parent.Id, out _)!;
        var period = TimeSpan.FromSeconds(90);
        _sessions.FinishNegotiation(screen.Id, _alice, _time.GetUtcNow() + period).Should().BeTrue();

        _time.Advance(period - TimeSpan.FromSeconds(1));
        Extend(screen.Id, parent.Id).Should().NotBeNull();
        _time.Advance(TimeSpan.FromSeconds(1));
        Extend(screen.Id, parent.Id).Should().BeNull("o período confirmado acabou");
    }

    [Fact]
    public void ALateAnswerOfTheReplacedChannel_DoesNotChangeTheScreenOfThePresentOne()
    {
        var replaced = Parent();
        var screen = _sessions.TryOpenScreen(_alice, _agent, Slug, _family, replaced.Id, out _)!;
        var present = Parent();
        var until = _time.GetUtcNow() + TimeSpan.FromSeconds(90);
        _sessions.FinishExtension(screen.Id, _alice, until, present.Id).Should().Be(PcRtcExtension.Extended);

        // O fechamento do canal trocado ainda não foi gravado: ele segue no registro, marcado.
        _sessions.MarkRevokePending(replaced.Id);
        _sessions.FinishExtension(screen.Id, _alice, until.AddSeconds(45), replaced.Id).Should().Be(PcRtcExtension.ChannelGone);
        _sessions.FindWhere(_alice, s => s.Id == screen.Id).Should().ContainSingle()
            .Which.Should().Match<PcRtcSession>(s => s.ParentSessionId == present.Id && s.NegotiatedUntil == until);

        // A ordem de fim do canal de agora continua valendo.
        _sessions.MarkRevokePending(present.Id);
        _sessions.FinishExtension(screen.Id, _alice, until, replaced.Id).Should().Be(PcRtcExtension.Refused);
    }

    [Fact]
    public void AfterARestart_TheScreenOfTheRestoredChannelComesBack_AndARevocationFindsIt()
    {
        var parent = RestoredParent();
        var screenId = Guid.CreateVersion7();

        var screen = _sessions.ScreenToExtend(screenId, _alice, _agent, Slug, _family, parent.Id, out var adopted)!;
        adopted.Should().BeTrue();
        screen.Scopes.Should().Be(PcRtcScopes.Screen);
        screen.ParentSessionId.Should().Be(parent.Id);
        _sessions.FindWhere(_alice, s => s.Scopes == PcRtcScopes.Screen).Should().ContainSingle(s => s.Id == screenId);

        Extend(Guid.CreateVersion7(), parent.Id).Should().BeNull("o PC tem uma tela só");
    }

    [Fact]
    public void AnExtensionWhoseOnlyLossIsTheChannel_LeavesTheScreenInTheRegistry_AsItWas()
    {
        var parent = RestoredParent();
        var until = _time.GetUtcNow() + TimeSpan.FromSeconds(90);
        var screen = Extend(Guid.CreateVersion7(), parent.Id)!;
        _sessions.FinishExtension(screen.Id, _alice, until, parent.Id).Should().Be(PcRtcExtension.Extended);

        _sessions.TakeForAgent(Slug, parent.Id);
        _sessions.FinishExtension(screen.Id, _alice, until.AddSeconds(45), parent.Id).Should().Be(PcRtcExtension.ChannelGone);
        _sessions.FindWhere(_alice, s => s.Id == screen.Id).Should().ContainSingle().Which.NegotiatedUntil.Should().Be(until);

        _sessions.MarkRevokePending(screen.Id);
        _sessions.FinishExtension(screen.Id, _alice, until, parent.Id).Should().Be(PcRtcExtension.Refused, "a ordem de fim vale mais que a queda");
        _sessions.TakeOwned(screen.Id, _alice);
        _sessions.FinishExtension(screen.Id, _alice, until, parent.Id).Should().Be(PcRtcExtension.Refused);
    }

    [Fact]
    public void AChannelMarkedForRevocation_OrAScreenOfAnotherPerson_IsNotADrop()
    {
        var parent = Parent();
        var screen = _sessions.TryOpenScreen(_alice, _agent, Slug, _family, parent.Id, out _)!;
        var until = _time.GetUtcNow() + TimeSpan.FromSeconds(90);
        _sessions.FinishExtension(screen.Id, _bruno, until, parent.Id).Should().Be(PcRtcExtension.Refused);

        _sessions.MarkRevokePending(parent.Id);
        _sessions.FinishExtension(screen.Id, _alice, until, parent.Id).Should().Be(PcRtcExtension.Refused);
    }

    [Fact]
    public void AnUnknownScreen_NeverComesBackOnAChannelThisApiOpened_NorAfterBeingClosed()
    {
        Extend(Guid.CreateVersion7(), Parent().Id).Should().BeNull();

        var restored = new PcRtcSessions(_time);
        var now = _time.GetUtcNow();
        var parent = restored.Restore(new PcRtcSession(
            Guid.CreateVersion7(), _alice, _agent, Slug, now, _family, NegotiatedUntil: now + PcRtcHandler.MaxLifetime)).Session!;
        var screenId = Guid.CreateVersion7();
        restored.ScreenToExtend(screenId, _alice, _agent, Slug, _family, parent.Id, out _).Should().NotBeNull();
        restored.TakeOwned(screenId, _alice);
        restored.ScreenToExtend(screenId, _alice, _agent, Slug, _family, parent.Id, out _).Should().BeNull();
    }

    [Fact]
    public void LosingTheScreenPermission_ReopensTheRestoredChannel_WhichEndsAScreenTheRegistryDoesNotKnow()
    {
        var change = new UserAccessChange(_alice, UserAccessChangeKind.PermissionRemoved, Permission: AccessPermissions.PcScreen);

        var restored = RestoredParent();
        PcRtcAccessListener.ReasonFor(change, restored).Should().Be(PcRtcCloseV1BodyReason.Rescoped);
        PcRtcAccessListener.ReasonFor(change, restored with { Restored = false }).Should().BeNull();
    }

    [Theory]
    [InlineData("invalid_message", StatusCodes.Status409Conflict)]
    [InlineData("device_denied", StatusCodes.Status403Forbidden)]
    [InlineData("device_pending", StatusCodes.Status403Forbidden)]
    [InlineData("rtc_closed", StatusCodes.Status410Gone)]
    [InlineData(null, StatusCodes.Status410Gone)]
    public void TheRefusalOfTheAgent_TellsTheAppWhatToDo(string? code, int status) =>
        PcRtcHandler.ExtendRefused(code).Should().BeAssignableTo<IStatusCodeHttpResult>()
            .Which.StatusCode.Should().Be(status);
}
