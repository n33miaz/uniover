using System.Net;
using AwesomeAssertions;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.IntegrationTests.Devices.PcControl;

public sealed partial class PcFilesTests
{
    // ---- quem entra ----

    [Fact]
    public async Task AGuestWithTheGrant_PassesThePermissionOnEveryRoute_AndIsAskedForThePasskey()
    {
        await using var app = await StartAsync();
        var (guest, _, agent) = await GuestWithPcAsync(app, "Alice", PcWithFiles);
        await using var _ = agent;

        // A permissão não dispensa a passkey: sem a sessão de arquivos aberta por ela, nada chega ao PC.
        foreach (var (method, path, body) in EveryRoute)
        {
            using var asked = await SendAsync(app, method, path, body, guest.Login.AccessToken);
            (await ExpectProblemAsync(asked, HttpStatusCode.Forbidden, "step-up-required")).GetProperty("action").GetString().Should().Be(StepUpAction);
        }

        await NothingReachedAsync(app, agent, guest.Login.AccessToken);
        (await FilesTrailAsync(app)).Should().BeEmpty();
    }

    [Fact]
    public async Task AGuestWithTheGrant_ConfirmsWithThePasskey_AndGetsTheRootsAndTheFilesScope()
    {
        await using var app = await StartAsync();
        var (guest, agentId, agent) = await GuestWithPcAsync(app, "Alice", PcWithFiles);
        await using var _ = agent;
        using var authenticator = new VirtualAuthenticator();
        await ConfirmWithPasskeyAsync(app, guest, authenticator);

        var command = await ReadRootsAsync(app, agent, guest.Login.AccessToken);
        var parent = await OpenDirectAsync(app, agent, guest.Login.AccessToken);
        var (answer, _) = await OpenFilesChannelAsync(app, agent, parent, guest.Login.AccessToken);

        command.GetProperty("type").GetString().Should().Be("pc.files.roots.query.v1");
        answer.GetProperty("scopes").EnumerateArray().Select(s => s.GetString()).Should().Equal("files");
        answer.GetProperty("agentId").GetGuid().Should().Be(agentId);
        (await FilesTrailAsync(app)).Should().Equal("pc_files_session_opened");
    }

    [Fact]
    public async Task TakingOnlyTheFilesAwayFromTheGuest_EndsTheSessionAndTheScope_AndKeepsTheControl()
    {
        await using var app = await StartAsync();
        var (guest, _, agent) = await GuestWithPcAsync(app, "Bruno", PcWithFiles);
        await using var _ = agent;
        var token = guest.Login.AccessToken;
        await ConfirmAsync(app, token);
        await ReadRootsAsync(app, agent, token);
        var parent = await OpenDirectAsync(app, agent, token);
        var (answer, _) = await OpenFilesChannelAsync(app, agent, parent, token);

        await SetPermissionsAsync(app, guest, OnlyPc);

        var told = (await agent.ReceiveAsync())!.Value;
        told.GetProperty("type").GetString().Should().Be("pc.rtc.close.v1");
        told.GetProperty("body").GetProperty("sessionId").GetGuid().Should().Be(answer.GetProperty("sessionId").GetGuid());
        told.GetProperty("body").GetProperty("reason").GetString().Should().Be("revoked");
        using var refused = await RootsAsync(app, token);
        refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);

        // O controle do PC segue: a tecla chega ao agente, e o canal dele só fecha quando a pessoa pede.
        await NothingReachedAsync(app, agent, token);
        using var close = await app.App.SendAsync(HttpMethod.Post, $"/api/v1/pc/rtc/{parent}/close", bearer: token);
        close.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await agent.ReceiveAsync())!.Value.GetProperty("body").GetProperty("reason").GetString().Should().Be("requested");

        // A sessão acabou de verdade: com a permissão de volta e a confirmação antiga vencida, a passkey é pedida de novo.
        app.App.Time.Advance(TimeSpan.FromMinutes(6));
        await SetPermissionsAsync(app, guest, PcWithFiles);
        using var again = await RootsAsync(app, token);
        await ExpectProblemAsync(again, HttpStatusCode.Forbidden, "step-up-required");
    }

    [Fact]
    public async Task ThePcOfAnotherPerson_IsStillA404_AfterTheGuestConfirms()
    {
        await using var app = await StartAsync();
        await using var other = await ConnectAsync(app);
        var (guest, _, own) = await GuestWithPcAsync(app, "Carla", PcWithFiles);
        await using var _ = own;
        using var authenticator = new VirtualAuthenticator();
        await ConfirmWithPasskeyAsync(app, guest, authenticator);

        foreach (var (method, path, body) in EveryRoute)
        {
            using var response = await SendAsync(app, method, path, body, guest.Login.AccessToken, $"?pcId={app.Agent.Id}");
            response.StatusCode.Should().Be(HttpStatusCode.NotFound, path);
        }

        await NothingReachedAsync(app, other);
        await ReadRootsAsync(app, own, guest.Login.AccessToken);
    }

    [Fact]
    public async Task AGuestWithoutTheGrant_IsRefusedOnEveryRoute_OnTheirOwnPc()
    {
        await using var app = await StartAsync();
        var (guest, _, agent) = await GuestWithPcAsync(app, "Alice", PcWithoutFiles);
        await using var _ = agent;

        foreach (var (method, path, body) in EveryRoute)
        {
            using var refused = await SendAsync(app, method, path, body, guest.Login.AccessToken);
            refused.StatusCode.Should().Be(HttpStatusCode.Forbidden, path);
            (await refused.Content.ReadAsStringAsync(Ct)).Should().NotContain("step-up", "não há o que o convidado confirme");
        }

        await NothingReachedAsync(app, agent, guest.Login.AccessToken);
        (await FilesTrailAsync(app)).Should().BeEmpty();
    }

    [Fact]
    public async Task AGuestWithoutTheGrant_DoesNotGetTheFilesScope_OnTheirOwnPc()
    {
        await using var app = await StartAsync();
        var (guest, _, agent) = await GuestWithPcAsync(app, "Bruno", PcWithoutFiles);
        await using var _ = agent;
        var parent = await OpenDirectAsync(app, agent, guest.Login.AccessToken);

        using var refused = await OfferAsync(app, new { sdp = FakeSdp, scopes = FilesScopes, parentSessionId = parent }, guest.Login.AccessToken);

        await ExpectProblemAsync(refused, HttpStatusCode.Forbidden, "pc-direct-forbidden");
        await NothingReachedAsync(app, agent, guest.Login.AccessToken);
    }

    [Fact]
    public async Task ThePcOfAnotherPerson_IsA404_AndNothingReachesIt()
    {
        await using var app = await StartAsync();
        await using var own = await ConnectAsync(app);
        var (guest, otherId, other) = await GuestWithPcAsync(app, "Carla", PcWithFiles);
        await using var _ = other;
        await OpenSessionAsync(app, own);

        // Nos dois sentidos, com a permissão dos dois lados: o PC de outra conta não existe para ninguém.
        foreach (var (method, path, body) in EveryRoute)
        {
            using var response = await SendAsync(app, method, path, body, query: $"?pcId={otherId}");
            response.StatusCode.Should().Be(HttpStatusCode.NotFound, path);
            using var fromGuest = await SendAsync(app, method, path, body, guest.Login.AccessToken, $"?pcId={app.Agent.Id}");
            fromGuest.StatusCode.Should().Be(HttpStatusCode.NotFound, path);
        }

        await NothingReachedAsync(app, other, guest.Login.AccessToken);
        await NothingReachedAsync(app, own);
    }

    [Fact]
    public async Task WithTheSwitchOff_EveryRouteAndTheScopeAreRefused_AndTheFeatureIsNotOffered()
    {
        await using var app = await StartAsync((FilesSetting, "false"));
        await using var agent = await ConnectAsync(app);
        await ConfirmAsync(app);
        var parent = await OpenDirectAsync(app, agent);

        foreach (var (method, path, body) in EveryRoute)
        {
            using var response = await SendAsync(app, method, path, body);
            await ExpectProblemAsync(response, HttpStatusCode.Forbidden, "pc-files-disabled");
        }

        using var offer = await OfferAsync(app, new { sdp = FakeSdp, scopes = FilesScopes, parentSessionId = parent });
        await ExpectProblemAsync(offer, HttpStatusCode.Forbidden, "pc-direct-forbidden");
        await NothingReachedAsync(app, agent);
        (await FeaturesAsync(app)).Should().NotContain("pc.files.v1");
    }

    [Fact]
    public async Task WithNoSetting_TheFeatureIsOfferedToTheAgents()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        (await FeaturesAsync(app)).Should().Contain("pc.files.v1");
    }

    private static async Task<string?[]> FeaturesAsync(TransportApp app)
    {
        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/devices/info");
        return [.. (await DevicesApp.JsonAsync(response)).GetProperty("features").EnumerateArray().Select(f => f.GetString())];
    }

    [Fact]
    public async Task AnAgentWithoutTheCapability_AnswersAsTheOtherUnsupportedFeatures()
    {
        await using var app = await StartAsync();
        await using var agent = await ConnectAsync(app, BaseCapabilities);
        await ConfirmAsync(app);

        using var settling = await RootsAsync(app);
        await ExpectProblemAsync(settling, HttpStatusCode.ServiceUnavailable, "agent-reconnecting");
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));
        foreach (var (method, path, body) in EveryRoute)
        {
            using var response = await SendAsync(app, method, path, body);
            await ExpectProblemAsync(response, HttpStatusCode.Conflict, "pc-key-unsupported");
        }

        await NothingReachedAsync(app, agent);
        (await FilesTrailAsync(app)).Should().BeEmpty();
    }

    [Fact]
    public async Task AnAgentThatDoesNotAskForTheDevice_IsNotSentAnything()
    {
        await using var app = await StartAsync();
        await using var agent = await ConnectAsync(app, NoDeviceCapabilities);
        await ConfirmAsync(app);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));

        using var response = await RootsAsync(app);

        await ExpectProblemAsync(response, HttpStatusCode.Conflict, "pc-key-unsupported");
        await NothingReachedAsync(app, agent);
    }
}
