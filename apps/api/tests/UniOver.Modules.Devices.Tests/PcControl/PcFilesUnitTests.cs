using System.Text.Json;
using AwesomeAssertions;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Audit;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Identity.Contracts;
using UniOver.SharedKernel.Audit;
using UniOver.Tests.Support;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>As partes dos arquivos do PC que decidem sem banco nem agente: a sessão, a espera da resposta, os nomes e o canal.</summary>
public class PcFilesUnitTests
{
    private static readonly Guid Alice = Guid.NewGuid();
    private static readonly Guid Login = Guid.NewGuid();
    private static readonly Guid Pc = Guid.NewGuid();

    private readonly FakeTimeProvider _time = new(DateTimeOffset.UnixEpoch);

    private PcFilesSessions NewSessions(int idleMinutes = 15) =>
        new(_time, Options.Create(new DevicesModuleOptions { PcFilesIdleMinutes = idleMinutes }));

    // ---- a sessão ----

    [Fact]
    public void UsingTheSession_KeepsIt_AndTheIdleTimeEndsIt()
    {
        var sessions = NewSessions();
        sessions.Renew(Alice, Login, Pc).Should().BeFalse("ninguém a abriu");
        sessions.Open(Alice, Login, Pc);

        for (var i = 0; i < 4; i++)
        {
            _time.Advance(TimeSpan.FromMinutes(14));
            sessions.Renew(Alice, Login, Pc).Should().BeTrue("cada uso adia o fim");
        }

        _time.Advance(TimeSpan.FromMinutes(15));
        sessions.Renew(Alice, Login, Pc).Should().BeFalse();
        sessions.Renew(Alice, Login, Pc).Should().BeFalse("perguntar não a reabre");
    }

    [Fact]
    public void ASession_IsOfOnePersonOneLoginAndOnePc()
    {
        var sessions = NewSessions();
        sessions.Open(Alice, Login, Pc);

        sessions.Renew(Guid.NewGuid(), Login, Pc).Should().BeFalse();
        sessions.Renew(Alice, Guid.NewGuid(), Pc).Should().BeFalse();
        sessions.Renew(Alice, Login, Guid.NewGuid()).Should().BeFalse();
        sessions.Renew(Alice, null, Pc).Should().BeFalse();
        sessions.Renew(Alice, Login, Pc).Should().BeTrue();
    }

    [Theory]
    [InlineData(UserAccessChangeKind.SessionEnded, true, null, null, false)]
    [InlineData(UserAccessChangeKind.SessionEnded, false, null, null, true)]
    [InlineData(UserAccessChangeKind.SessionsEnded, true, null, null, true)]
    [InlineData(UserAccessChangeKind.SessionsEnded, false, null, null, false)]
    [InlineData(UserAccessChangeKind.AccountDisabled, false, null, null, false)]
    [InlineData(UserAccessChangeKind.ModuleRemoved, false, "module:pc", null, false)]
    [InlineData(UserAccessChangeKind.ModuleRemoved, false, "module:tv", null, true)]
    [InlineData(UserAccessChangeKind.PermissionRemoved, false, null, "pc:files", false)]
    [InlineData(UserAccessChangeKind.PermissionRemoved, false, null, "pc:screen", true)]
    public async Task AnAccessChange_EndsTheSessionItAffects(
        UserAccessChangeKind kind, bool ofThisLogin, string? module, string? permission, bool stays)
    {
        var sessions = NewSessions();
        sessions.Open(Alice, Login, Pc);
        var listener = new PcFilesAccessListener(sessions);
        var login = ofThisLogin ? Login : Guid.NewGuid();

        await listener.ChangedAsync(new UserAccessChange(Guid.NewGuid(), UserAccessChangeKind.AccountDisabled), TestContext.Current.CancellationToken);
        await listener.ChangedAsync(new UserAccessChange(Alice, kind, login, module, permission), TestContext.Current.CancellationToken);

        sessions.Renew(Alice, Login, Pc).Should().Be(stays);
    }

    [Theory]
    [InlineData(0, false)]
    [InlineData(1, true)]
    [InlineData(60, true)]
    [InlineData(61, false)]
    public void TheIdleTime_IsAnOptionWithLimits(int minutes, bool valid) =>
        DevicesModuleOptions.IsValid(new DevicesModuleOptions { PcFilesIdleMinutes = minutes }).Should().Be(valid);

    // ---- a resposta com dados ----

    [Fact]
    public void AnAnswer_IsKeptOnlyForTheRequestTheAgentAndTheTypeThatWait()
    {
        var inbox = new PcFilesInbox();
        var request = Guid.NewGuid();
        var body = JsonSerializer.SerializeToElement(new { at = "agora" });
        using var pending = inbox.Expect("pc-casa", request, AgentMessageTypes.PcFilesListV1);

        inbox.Set("outro-pc", request, AgentMessageTypes.PcFilesListV1, body);
        inbox.Set("pc-casa", Guid.NewGuid(), AgentMessageTypes.PcFilesListV1, body);
        inbox.Set("pc-casa", request, AgentMessageTypes.PcFilesRootsV1, body);
        pending.Take().Should().BeNull();

        inbox.Set("pc-casa", request, AgentMessageTypes.PcFilesListV1, body);
        pending.Take().Should().NotBeNull();
    }

    [Fact]
    public void AnAnswerAfterTheRequestEnded_IsDropped()
    {
        var inbox = new PcFilesInbox();
        var request = Guid.NewGuid();
        var pending = inbox.Expect("pc-casa", request, AgentMessageTypes.PcFilesListV1);
        pending.Dispose();

        inbox.Set("pc-casa", request, AgentMessageTypes.PcFilesListV1, JsonSerializer.SerializeToElement(new { }));

        pending.Take().Should().BeNull();
    }

    // ---- os nomes ----

    [Theory]
    [InlineData("nota.txt", true)]
    [InlineData("Águas de março (2).pdf", true)]
    [InlineData(".config", true)]
    [InlineData("console.log", true)]
    [InlineData("com10", true)]
    [InlineData("", false)]
    [InlineData(null, false)]
    [InlineData(".", false)]
    [InlineData("..", false)]
    [InlineData("a/b", false)]
    [InlineData("a\\b", false)]
    [InlineData("nota.txt:oculto", false)]
    [InlineData("a*", false)]
    [InlineData("a\u0007", false)]
    [InlineData("a\u0085", false)]
    [InlineData("fim ", false)]
    [InlineData("fim.", false)]
    [InlineData("fim.\n", false)]
    [InlineData("CON", false)]
    [InlineData("nul.txt", false)]
    [InlineData("Lpt1 .doc", false)]
    [InlineData("com¹", false)]
    [InlineData("conout$", false)]
    public void AName_FollowsTheContract(string? name, bool expected) => PcFilesValidator.IsName(name).Should().Be(expected);

    [Fact]
    public void AName_HasTheLimitOfTheContract()
    {
        PcFilesValidator.IsName(new string('a', PcFilesValidator.MaxNameUnits)).Should().BeTrue();
        PcFilesValidator.IsName(new string('a', PcFilesValidator.MaxNameUnits + 1)).Should().BeFalse();
    }

    // ---- a trilha e o canal ----

    [Fact]
    public void EveryFilesEvent_FitsTheColumn_IsInTheTrail_AndTheFailuresReadAsFailures()
    {
        string[] done = [PairingEvents.PcFilesSessionOpened, PairingEvents.PcFilesSent, PairingEvents.PcFilesReceived, PairingEvents.PcFilesChanged];
        PairingEvents.PcFilesFailures.Should().BeEquivalentTo(done.SelectMany(e => new[] { e + "_failed", e + "_refused" }));
        foreach (var stored in done.Concat(PairingEvents.PcFilesFailures))
        {
            stored.Length.Should().BeLessThanOrEqualTo(40);
            DevicesAuditActions.ToStored(DevicesAuditActions.ToAction(stored)).Should().Be(stored);
            DevicesAuditNormalizer.OutcomeOf(stored).Should().Be(done.Contains(stored) ? AuditOutcome.Success : AuditOutcome.Failure);
        }
    }

    [Fact]
    public void TheFilesChannel_LivesBesideTheControlAndTheScreen_AndReplacesOnlyItself()
    {
        var sessions = new PcRtcSessions(_time);
        var parent = sessions.Open(Alice, Pc, "pc-casa", Login);
        sessions.FinishNegotiation(parent.Id, Alice, _time.GetUtcNow() + TimeSpan.FromMinutes(10)).Should().BeTrue();
        var screen = sessions.TryOpenScreen(Alice, Pc, "pc-casa", Login, parent.Id, out _)!;

        var files = sessions.TryOpenScreen(Alice, Pc, "pc-casa", Login, parent.Id, out var none, PcRtcScopes.Files)!;
        none.Should().BeEmpty("a tela não é trocada pelos arquivos");
        files.Scopes.Should().Be(PcRtcScopes.Files);
        files.ParentSessionId.Should().Be(parent.Id);
        sessions.TryOpenScreen(Alice, Pc, "pc-casa", Login, parent.Id, out var replaced, PcRtcScopes.Files).Should().NotBeNull();
        replaced.Should().ContainSingle().Which.Id.Should().Be(files.Id);

        // Uma oferta nova de controle troca o controle, e só ele; e o canal dos arquivos não aceita a conta de uso do controle.
        sessions.TryOpen(Alice, true, Pc, "pc-casa", Login, PcRtcScopes.Pc, null, out var previous).Should().NotBeNull();
        previous.Select(s => s.Id).Should().Equal(parent.Id);
        sessions.AcceptsUsage(files.Id, Alice).Should().BeFalse();
        sessions.AcceptsUsage(screen.Id, Alice).Should().BeFalse();
        sessions.IsOnAnotherPc(files.Id, Alice, Guid.NewGuid()).Should().BeTrue();
        sessions.TakeOwned(files.Id, Alice, Guid.NewGuid()).Should().BeNull("só o login que o abriu o fecha");
    }

    [Fact]
    public void AControlChannelRestoredAfterARestart_IsReopened_WhenTheFilesAreTakenAway()
    {
        var restored = new PcRtcSession(Guid.NewGuid(), Alice, Pc, "pc-casa", DateTimeOffset.UnixEpoch, Login, Restored: true);

        PcRtcAccessListener.ReasonFor(new UserAccessChange(Alice, UserAccessChangeKind.PermissionRemoved, Permission: "pc:files"), restored)
            .Should().Be(PcRtcCloseV1BodyReason.Rescoped);
    }
}
