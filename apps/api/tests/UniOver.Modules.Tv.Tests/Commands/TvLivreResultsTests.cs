using System.Text.Json;
using AwesomeAssertions;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.HttpResults;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Audit;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.TvLivre;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Tests.Commands;

/// <summary>O TV Livre sem banco nem HTTP: como cada resultado vira problema, a tela montada do estado e o encontro do estado com o pedido.</summary>
public class TvLivreResultsTests
{
    private static readonly JsonSerializerOptions WebOptions = new(JsonSerializerDefaults.Web);

    private static ProblemHttpResult Problem(IResult? result) => result.Should().BeOfType<ProblemHttpResult>().Subject;

    // ---- passo → problema ----

    [Fact]
    public void ADoneStep_HasNoProblem() => TvLivreEndpoint.ToProblem(LivreStep.Done).Should().BeNull();

    [Fact]
    public void ASucceededStep_KeepsTheAgentNotice_AndHasNoProblem()
    {
        var step = LivreStep.Succeeded("Restaurei o pacote.");

        TvLivreEndpoint.ToProblem(step).Should().BeNull();
        step.Notice.Should().Be("Restaurei o pacote.");
        LivreStep.Succeeded(null).Should().BeSameAs(LivreStep.Done);
        LivreStep.Succeeded("").Notice.Should().BeNull();
    }

    [Fact]
    public void ADeliveredOutcome_CarriesTheNoticeOnlyWhenTheAgentSentOne()
    {
        TvSendOutcome.Ok(TimeSpan.Zero, "aviso").Notice.Should().Be("aviso");
        TvSendOutcome.Ok(TimeSpan.Zero).Notice.Should().BeNull();
        TvSendOutcome.Failed(TvSendStatus.CommandFailed, "x", "y").Notice.Should().BeNull();
    }

    [Fact]
    public void ATvWithoutTheCapability_Is409WithItsOwnType()
    {
        var problem = Problem(TvLivreEndpoint.ToProblem(LivreStep.Unsupported));

        problem.StatusCode.Should().Be(StatusCodes.Status409Conflict);
        problem.ProblemDetails.Type.Should().EndWith("/tv-livre-unsupported");
    }

    [Fact]
    public void GuestSleepRequiringAnAgentUpdate_Is409WithItsOwnType()
    {
        var problem = Problem(TvLivreEndpoint.ToProblem(LivreStep.SleepAgentUpdateRequired));

        problem.StatusCode.Should().Be(StatusCodes.Status409Conflict);
        problem.ProblemDetails.Type.Should().EndWith("/tv-livre-sleep-agent-update-required");
    }

    [Fact]
    public void AStepWhileAnotherRuns_Is409WithADifferentType()
    {
        var problem = Problem(TvLivreEndpoint.ToProblem(LivreStep.Busy));

        problem.StatusCode.Should().Be(StatusCodes.Status409Conflict);
        problem.ProblemDetails.Type.Should().EndWith("/tv-livre-busy");
    }

    [Fact]
    public void TheAgentSayingUnsupported_BecomesTheUnsupportedProblem_KeepingItsCode()
    {
        var step = LivreStep.Failed(TvSendOutcome.Failed(TvSendStatus.CommandFailed, "unsupported"));

        var problem = Problem(TvLivreEndpoint.ToProblem(step));

        problem.StatusCode.Should().Be(StatusCodes.Status409Conflict);
        problem.ProblemDetails.Type.Should().EndWith("/tv-livre-unsupported");
        problem.ProblemDetails.Extensions["agentError"].Should().Be("unsupported");
    }

    /// <summary>Todos os códigos de falha que o agente documenta no contrato, menos o que faz o módulo sumir.</summary>
    public static TheoryData<string> AgentCodes =>
    [
        "not_installed", "invalid_config", "photo_missing", "invalid_photo", "no_files_dir", "push_failed",
        "no_factory_launcher", "signature_mismatch", "install_failed", "apk_unavailable", "apk_hash_mismatch",
        "apk_invalid", "set_home_failed", "verify_failed", "disable_failed", "enable_failed", "uninstall_failed",
        "protected_package", "invalid_package", "sleep_failed", "unknown_action", "livre_failed", "send_failed",
        "adb_unreachable", "adb_timeout", "launcher_not_running",
    ];

    [Theory]
    [MemberData(nameof(AgentCodes))]
    public void AnAgentFailure_Is502_AndTheStableCodeTravelsInTheProblem(string code)
    {
        var problem = Problem(TvLivreEndpoint.ToProblem(LivreStep.Failed(TvSendOutcome.Failed(TvSendStatus.CommandFailed, code))));

        problem.StatusCode.Should().Be(StatusCodes.Status502BadGateway);
        problem.ProblemDetails.Type.Should().EndWith("/command-failed");
        problem.ProblemDetails.Extensions["agentError"].Should().Be(code, "a tela traduz por este código");
    }

    [Theory]
    [InlineData(TvSendStatus.AgentOffline, StatusCodes.Status503ServiceUnavailable)]
    [InlineData(TvSendStatus.NotConfigured, StatusCodes.Status503ServiceUnavailable)]
    [InlineData(TvSendStatus.AgentTimeout, StatusCodes.Status504GatewayTimeout)]
    public void DeliveryFailures_UseTheSameProblemsAsTheOtherCommands(TvSendStatus status, int expected) =>
        Problem(TvLivreEndpoint.ToProblem(LivreStep.Failed(TvSendOutcome.Failed(status)))).StatusCode.Should().Be(expected);

    [Fact]
    public void ThePhotoProblems_AreTheStatusesTheScreenExpects()
    {
        Problem(LivreProblems.PhotoTooLarge()).StatusCode.Should().Be(StatusCodes.Status413PayloadTooLarge);
        Problem(LivreProblems.NotJpeg()).StatusCode.Should().Be(StatusCodes.Status415UnsupportedMediaType);
        var dimensions = Problem(LivreProblems.PhotoDimensions());
        dimensions.StatusCode.Should().Be(StatusCodes.Status400BadRequest);
        dimensions.ProblemDetails.Type.Should().EndWith("/tv-livre-photo-dimensions");
    }

    // ---- a resposta da tela ----

    [Fact]
    public void TheView_WithoutAnyRow_IsTheDefaultConfig_NeverAppliedAndWithoutState()
    {
        var view = TvLivreView.From(null, available: true);

        view.Available.Should().BeTrue();
        view.Supported.Should().BeNull();
        view.StateAt.Should().BeNull();
        view.Installed.Should().BeFalse();
        view.IsHome.Should().BeFalse();
        view.DisabledPackages.Should().BeEmpty();
        view.Apps.Should().BeEmpty();
        view.HasPhoto.Should().BeFalse();
        view.Revision.Should().Be(0);
        view.Config.Should().BeSameAs(LivreConfig.Default);
    }

    [Theory]
    [InlineData("{\"supported\":true,\"installed\":true,\"isHome\":false,\"version\":\"1.0.0\",\"publishedVersion\":\"1.2.0\"}", "1.2.0")]
    [InlineData("{\"supported\":true,\"installed\":true,\"isHome\":false,\"version\":\"1.0.0\"}", null)]
    public void TheView_RepeatsThePublishedVersionTheAgentTold_AndAnOldAgentTellsNone(string stateJson, string? expected)
    {
        var entry = TvLivreEntry.Create(Guid.NewGuid(), DateTimeOffset.UnixEpoch);
        entry.SaveState(stateJson, Guid.NewGuid(), DateTimeOffset.UnixEpoch, DateTimeOffset.UnixEpoch);

        var view = TvLivreView.From(entry, available: true);

        view.Version.Should().Be("1.0.0");
        view.PublishedVersion.Should().Be(expected);
    }

    [Fact]
    public void TheView_SerializesWithTheNamesTheScreenReads()
    {
        var json = JsonSerializer.Serialize(TvLivreView.From(null, available: false), WebOptions);
        using var document = JsonDocument.Parse(json);

        document.RootElement.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo(
            "available", "supported", "installed", "version", "isHome", "factoryLauncher", "disabledPackages", "apps",
            "stateAt", "config", "hasPhoto", "revision", "extended", "launcherLevel", "applyDeferred", "notice",
            "publishedVersion");
        document.RootElement.GetProperty("extended").GetBoolean().Should().BeFalse();
        document.RootElement.GetProperty("launcherLevel").ValueKind.Should().Be(JsonValueKind.Null);
        document.RootElement.GetProperty("applyDeferred").GetBoolean().Should().BeFalse();
        document.RootElement.GetProperty("notice").ValueKind.Should().Be(JsonValueKind.Null);
        document.RootElement.GetProperty("publishedVersion").ValueKind.Should().Be(JsonValueKind.Null);
        document.RootElement.GetProperty("config").GetProperty("builtin").EnumerateObject().Select(p => p.Name)
            .Should().BeEquivalentTo("settings", "sleep", "network", "inputs", "brand");
        document.RootElement.GetProperty("config").EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo(
            "clock", "wallpaper", "apps", "icons", "builtin", "sleep");
        document.RootElement.GetProperty("supported").ValueKind.Should().Be(JsonValueKind.Null);
        document.RootElement.GetProperty("revision").ValueKind.Should().Be(JsonValueKind.Number);
    }

    [Fact]
    public void TheNames_OfEveryCommandThatTheTrailKeeps_AreListedForTheAudit()
    {
        string[] names =
        [
            TvCommandNames.LivreRefresh, TvCommandNames.LivreInstall, TvCommandNames.LivreApply, TvCommandNames.LivreSetHome,
            TvCommandNames.LivreRestore, TvCommandNames.LivreSetApps, TvCommandNames.LivreSleep,
        ];
        TvAuditNormalizer.Actions.Should().Contain(names);
        names.Should().OnlyContain(name => name.Length <= CommandAuditEntry.CommandMax);
    }

    // ---- as opções ----

    [Fact]
    public void Options_TheLivreTimeoutDefaultsTo90Seconds_AndIsLongerThanTheCleanup()
    {
        var options = new TvModuleOptions();

        options.LivreTimeout.Should().Be(TimeSpan.FromSeconds(90));
        options.LivreTimeout.Should().BeGreaterThan(options.CleanupTimeout);
        TvModuleOptions.IsValid(options).Should().BeTrue();
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-1)]
    public void Options_ANonPositiveLivreTimeoutIsInvalid(int seconds) =>
        TvModuleOptions.IsValid(new TvModuleOptions { LivreTimeoutSeconds = seconds }).Should().BeFalse();

    // ---- um passo por TV ----

    [Fact]
    public async Task OnlyOneStepRunsPerTv_AndDisposingFreesTheTurn()
    {
        var requests = new InMemoryTvLivreRequests();

        var first = await requests.TryBeginAsync(Guid.Empty, CancellationToken.None);
        first.Should().NotBeNull();
        (await requests.TryBeginAsync(Guid.Empty, CancellationToken.None)).Should().BeNull();

        await first!.DisposeAsync();
        await using var second = await requests.TryBeginAsync(Guid.Empty, CancellationToken.None);
        second.Should().NotBeNull();
        second!.RequestId.Should().NotBe(first.RequestId);
    }

    [Fact]
    public async Task TwoTvs_DoNotShareTheTurn()
    {
        var requests = new InMemoryTvLivreRequests();

        await using var first = await requests.TryBeginAsync(Guid.NewGuid(), CancellationToken.None);
        await using var second = await requests.TryBeginAsync(Guid.NewGuid(), CancellationToken.None);

        first.Should().NotBeNull();
        second.Should().NotBeNull();
    }

    [Fact]
    public async Task DisposingAStaleTicket_NeverFreesTheTurnOfANewerOne()
    {
        var requests = new InMemoryTvLivreRequests();
        var first = await requests.TryBeginAsync(Guid.Empty, CancellationToken.None);
        await first!.DisposeAsync();
        await using var second = await requests.TryBeginAsync(Guid.Empty, CancellationToken.None);

        await first.DisposeAsync();

        (await requests.TryBeginAsync(Guid.Empty, CancellationToken.None)).Should().BeNull("o passo novo segue ocupando a vez");
    }

    [Fact]
    public void TheAdvisoryLockKey_IsStablePerTv_AndDiffersBetweenTvs()
    {
        var tv = Guid.Parse("018f0000-0000-7000-8000-0000000000aa");

        TvLivreRequests.KeyOf(tv).Should().Be(TvLivreRequests.KeyOf(tv));
        TvLivreRequests.KeyOf(tv).Should().NotBe(TvLivreRequests.KeyOf(Guid.Parse("018f0000-0000-7000-8000-0000000000ab")));
        TvLivreRequests.KeyOf(Guid.Empty).Should().NotBe(0);
    }
}
