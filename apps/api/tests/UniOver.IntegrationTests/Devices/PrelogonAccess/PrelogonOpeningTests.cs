using AwesomeAssertions;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Features.PrelogonAccess;
using static UniOver.IntegrationTests.Devices.PrelogonAccess.PrelogonApp;
using static UniOver.IntegrationTests.Devices.PrelogonAccess.PrelogonChannelTests;

namespace UniOver.IntegrationTests.Devices.PrelogonAccess;

/// <summary>The opening of the channel: one step for each PC, which does not wait for the others and ends with who asked for it.</summary>
[Collection(PostgresGroup.Name)]
public sealed class PrelogonOpeningTests(PostgresFixture postgres)
{
    private const int ServiceRestart = 1012;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>The API with a PC whose credential is in use, and the next opening with it about to stop inside its step.</summary>
    private async Task<(TransportApp App, HeldCredentialRead Held, string Credential, FakePrelogonService Installed)> StartHeldAsync()
    {
        var held = new HeldCredentialRead(2);
        var app = await StartAsync(postgres, NewSeed(), options: new DevicesAppOptions { CommandInterceptor = held });
        var credential = await CredentialAsync(app);
        var installed = await FakePrelogonService.ConnectAsync(app, credential);
        await installed.SendStateAsync("ready");
        await TransportApp.WaitUntilAsync(() => AvailableAsync(app), "the credential is in use");
        return (app, held, credential, installed);
    }

    [Fact]
    public async Task APc_OpensItsChannel_WhileTheOpeningOfAnotherOneIsHeld()
    {
        var (app, held, credential, installed) = await StartHeldAsync();
        await using var _ = app;
        await using var __ = installed;
        var other = await app.PairAnotherAsync("Outro PC");
        var otherCredential = await CredentialAsync(app, other);

        held.Arm();
        var opening = FakePrelogonService.ConnectAsync(app, credential);
        await held.Reached.WaitAsync(FakeAgent.Patience, Ct);
        await using var service = await FakePrelogonService.ConnectAsync(app, otherCredential, other.Slug);
        await service.SendStateAsync("ready");

        await TransportApp.WaitUntilAsync(() => AvailableAsync(app, agent: other), "the other PC did not wait");
        held.Release();
        await using var late = await opening;
        (await installed.WaitForCloseAsync()).Should().Be(4409, "the held opening went on afterwards");
    }

    [Fact]
    public async Task AnOpeningWhoseRequestEnded_NeverTakesThePlaceLater()
    {
        var (app, held, credential, installed) = await StartHeldAsync();
        await using var _ = app;
        await using var __ = installed;

        HttpContext? request = null;
        held.Arm();
        var opening = FakePrelogonService.ConnectAsync(app, credential, configure: r => request = r.HttpContext);
        await held.Reached.WaitAsync(FakeAgent.Patience, Ct);
        request!.Abort();
        held.Release();

        for (var i = 0; i < 10; i++)
        {
            (await AvailableAsync(app)).Should().BeTrue("the installed channel keeps its place");
            await Task.Delay(100, Ct);
        }

        await installed.SendStateAsync("closed", "signed_in");
        await TransportApp.WaitUntilAsync(async () => !await AvailableAsync(app), "the installed channel is still heard");
        await using var late = await opening;
    }

    [Fact]
    public async Task AnOpeningInProgress_EndsWithTheApi()
    {
        var (app, held, credential, installed) = await StartHeldAsync();
        await using var _ = app;
        await using var __ = installed;

        held.Arm();
        await using var late = await FakePrelogonService.ConnectAsync(app, credential);
        await held.Reached.WaitAsync(FakeAgent.Patience, Ct);
        app.App.Services.GetRequiredService<IHostApplicationLifetime>().StopApplication();

        (await late.WaitForCloseAsync()).Should().Be(ServiceRestart, "the component comes back by itself");
        held.Release();
    }

    [Fact]
    public async Task TheGateOfAPc_ExistsOnlyWhileSomebodyUsesIt()
    {
        var gates = new PcGates();
        var first = await gates.EnterAsync("a", Ct);
        using var other = await gates.EnterAsync("b", Ct);
        using var gaveUp = new CancellationTokenSource();
        var cancelled = gates.EnterAsync("a", gaveUp.Token);
        var second = gates.EnterAsync("a", Ct);

        await gaveUp.CancelAsync();
        await FluentActions.Awaiting(() => cancelled).Should().ThrowAsync<OperationCanceledException>();
        second.IsCompleted.Should().BeFalse("the first one is still inside");
        gates.Count.Should().Be(2);

        first.Dispose();
        (await second.WaitAsync(FakeAgent.Patience, Ct)).Dispose();
        gates.Count.Should().Be(1, "nobody uses the first one any more");
    }
}
