using System.Net;
using AwesomeAssertions;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;

namespace UniOver.IntegrationTests.Devices.PcControl;

public sealed partial class PcFilesTests
{
    // ---- a sessão de arquivos ----

    [Fact]
    public async Task TheFirstCall_NeedsThePasskey_AndTheSessionOutlivesIt()
    {
        await using var app = await StartAsync();
        await using var agent = await ConnectAsync(app);

        foreach (var (method, path, body) in EveryRoute)
        {
            using var blocked = await SendAsync(app, method, path, body);
            (await ExpectProblemAsync(blocked, HttpStatusCode.Forbidden, "step-up-required")).GetProperty("action").GetString().Should().Be(StepUpAction);
        }

        await NothingReachedAsync(app, agent);
        await OpenSessionAsync(app, agent);

        // A confirmação já venceu (5 min), mas a sessão em uso segue: o pedido passa da conferência. O agente simulado ficou mudo com o
        // salto do relógio, e é isso que a resposta diz. O fim por falta de uso está em PcFilesUnitTests.
        app.App.Time.Advance(TimeSpan.FromMinutes(14));
        using var used = await RootsAsync(app, await RefreshAsync(app));
        await ExpectProblemAsync(used, HttpStatusCode.ServiceUnavailable, "agent-reconnecting");
        (await FilesTrailAsync(app)).Should().Equal("pc_files_session_opened");
    }

    [Fact]
    public async Task AfterTheIdleTime_ThePasskeyIsAskedAgain()
    {
        await using var app = await StartAsync();
        await using var agent = await ConnectAsync(app);
        await OpenSessionAsync(app, agent);

        app.App.Time.Advance(TimeSpan.FromMinutes(15));

        using var idle = await RootsAsync(app, await RefreshAsync(app));
        await ExpectProblemAsync(idle, HttpStatusCode.Forbidden, "step-up-required");
    }

    [Fact]
    public async Task AnotherLoginOfTheSamePerson_DoesNotShareTheSession()
    {
        await using var app = await StartAsync();
        await using var agent = await ConnectAsync(app);
        await OpenSessionAsync(app, agent);
        var other = await app.App.LoginAsync();

        using var response = await RootsAsync(app, other.AccessToken);

        await ExpectProblemAsync(response, HttpStatusCode.Forbidden, "step-up-required");
    }

    [Fact]
    public async Task ALoginThatEnded_LosesTheSession()
    {
        await using var app = await StartAsync();
        await using var agent = await ConnectAsync(app);
        await OpenSessionAsync(app, agent);
        var other = await app.App.LoginAsync();

        using (var logout = await app.App.SendAsync(HttpMethod.Post, "/api/v1/identity/sessions/others/revoke", bearer: (await app.App.LoginAsync()).AccessToken))
        {
            logout.IsSuccessStatusCode.Should().BeTrue();
        }

        // O token de acesso ainda vale por alguns minutos: a sessão de arquivos não.
        using var response = await RootsAsync(app);

        response.StatusCode.Should().BeOneOf(HttpStatusCode.Forbidden, HttpStatusCode.Unauthorized);
        await NothingReachedAsync(app, agent, (await app.App.LoginAsync()).AccessToken);
    }

    /// <summary>O token de acesso novo do mesmo login (o anterior vence em 10 min).</summary>
    private static async Task<string> RefreshAsync(TransportApp app)
    {
        using var response = await app.App.RefreshRawAsync(app.Login.RefreshSecret);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await DevicesApp.JsonAsync(response)).GetProperty("accessToken").GetString()!;
    }
}
