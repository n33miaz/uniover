using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.JsonWebTokens;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.IntegrationTests.Devices.PcControl;

/// <summary>
/// Os arquivos do PC (<c>/api/v1/pc/files</c>) e o canal direto <c>files</c>: a conta com <c>pc:files</c>, só no PC que ela pareou, com a chave da API
/// ligada, a passkey de há pouco e um agente que declara a capacidade. Nome e caminho nunca vão ao registro nem à trilha.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class PcFilesTests(PostgresFixture postgres)
{
    private const string FilesSetting = "Modules:Devices:PcFiles";
    private const string StepUpAction = "devices.pc-files";
    private const string FakeSdp =
        "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 AA:BB\r\n";

    private const string SecretFolder = "Pasta Reservada Zeta";
    private const string SecretName = "contrato-sigiloso-zeta.pdf";

    private static readonly string[] BaseCapabilities =
        ["transport.keepalive.v1", "pc.control.v1", "pc.rtc.v1", "pc.device.v1", "pc.op.v1", "pc.rtc.reconcile.v1", "pc.screen.v1"];

    private static readonly string[] FilesCapabilities = [.. BaseCapabilities, "pc.files.v1"];

    private static readonly string[] NoDeviceCapabilities = ["transport.keepalive.v1", "pc.control.v1", "pc.files.v1"];

    private static readonly string[] FilesScopes = ["files"];

    private static readonly string[] PcWithoutFiles = ["module:pc", "pc:screen"];

    private static readonly string[] PcWithFiles = ["module:pc", "pc:files"];

    private static readonly string[] OnlyPc = ["module:pc"];

    private static readonly string[] MixedScopes = ["pc", "files"];

    private static readonly string[] SecretPath = [SecretFolder];

    private static readonly string[] SecretNames = [SecretName];

    private static readonly Guid TransferId = Guid.Parse("0192f1e4-0000-7000-8000-00000000f001");

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static object Folder => new { root = "inbox", path = SecretPath };

    private static object PutBody => new { transferId = TransferId, folder = Folder, name = SecretName, size = 5_000_000_000L };

    /// <summary>Um pedido válido de cada rota de controle.</summary>
    private static (HttpMethod Method, string Path, object? Body)[] EveryRoute =>
    [
        (HttpMethod.Get, "roots", null),
        (HttpMethod.Post, "list", new { folder = Folder }),
        (HttpMethod.Post, "change", new { changeId = TransferId, kind = "recycle", folder = Folder, names = SecretNames }),
        (HttpMethod.Post, "put", PutBody),
        (HttpMethod.Post, "get", new { transferId = TransferId, folder = Folder, name = SecretName, offset = 0 }),
        (HttpMethod.Post, "cancel", new { targetId = TransferId }),
    ];

    // ---- apoio ----

    private Task<TransportApp> StartAsync(params (string Key, string Value)[] settings) => TransportApp.StartAsync(
        postgres,
        new DevicesAppOptions
        {
            ExtraSettings = settings.Append((Key: FilesSetting, Value: "true"))
                .GroupBy(s => s.Key).ToDictionary(g => g.Key, g => (string?)g.First().Value),
        });

    private static async Task<FakeAgent> ConnectAsync(TransportApp app, string slug, string token, params string[] capabilities)
    {
        var agent = await FakeAgent.ConnectAsync(app.Server, slug, token);
        await agent.SendHelloAsync("0.1.0+3f2a9c1d4e5b", capabilities);
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(slug)?.AgentVersion is not null, $"hello de {slug}");
        return agent;
    }

    private static Task<FakeAgent> ConnectAsync(TransportApp app, params string[] capabilities) =>
        ConnectAsync(app, app.Agent.Slug, app.Agent.Token, capabilities.Length == 0 ? FilesCapabilities : capabilities);

    private static async Task<T> Within<T>(Task<T> task) => await task.WaitAsync(FakeAgent.Patience, Ct);

    private static Task<HttpResponseMessage> SendAsync(
        TransportApp app, HttpMethod method, string path, object? body = null, string? token = null, string query = "") =>
        app.App.SendAsync(method, $"/api/v1/pc/files/{path}{query}", body, token ?? app.Login.AccessToken);

    private static Task<HttpResponseMessage> PostAsync(TransportApp app, string path, object? body, string? token = null) =>
        SendAsync(app, HttpMethod.Post, path, body, token);

    private static Task<HttpResponseMessage> RootsAsync(TransportApp app, string? token = null) =>
        SendAsync(app, HttpMethod.Get, "roots", token: token);

    /// <summary>A confirmação com a passkey, gravada direto como nos testes da energia do PC.</summary>
    private static async Task ConfirmAsync(TransportApp app, string? accessToken = null, string action = StepUpAction)
    {
        var token = new JsonWebTokenHandler().ReadJsonWebToken(accessToken ?? app.Login.AccessToken);
        await using var scope = app.App.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<IdentityDbContext>();
        db.StepUpConfirmations.Add(StepUpConfirmation.Create(
            Guid.Parse(token.Subject), Guid.Parse(token.GetClaim("sid").Value), action, app.App.Time.GetUtcNow(), TimeSpan.FromMinutes(5)));
        await db.SaveChangesAsync(Ct);
    }

    /// <summary>Cadastra uma passkey na conta convidada e confirma com ela a troca de arquivos, pelas rotas de verdade.</summary>
    private static async Task ConfirmWithPasskeyAsync(TransportApp app, GuestSession guest, VirtualAuthenticator authenticator)
    {
        using var begin = await app.App.SendAsync(
            HttpMethod.Post, "/api/v1/identity/passkeys/registration/options", new { password = guest.Password }, guest.Login.AccessToken);
        begin.StatusCode.Should().Be(HttpStatusCode.OK);
        var opened = await DevicesApp.JsonAsync(begin);
        using var done = await app.App.SendAsync(
            HttpMethod.Post, "/api/v1/identity/passkeys/registration/complete",
            new
            {
                challengeId = opened.GetProperty("challengeId").GetGuid(),
                name = "Celular",
                credential = authenticator.CreateAttestation(opened.GetProperty("options")),
            },
            guest.Login.AccessToken);
        done.StatusCode.Should().Be(HttpStatusCode.Created);
        await app.App.ConfirmStepUpAsync(guest.Login, authenticator, StepUpAction);
    }

    /// <summary>O administrador troca as permissões do convidado pela rota; a confirmação dele é gravada direto.</summary>
    private static async Task SetPermissionsAsync(TransportApp app, GuestSession guest, string[] permissions)
    {
        await ConfirmAsync(app, action: StepUpActions.PermissionsChange);
        using var put = await app.App.SendAsync(
            HttpMethod.Put, $"/api/v1/identity/guests/{guest.UserId}/permissions", new { permissions }, app.Login.AccessToken);
        put.StatusCode.Should().Be(HttpStatusCode.OK, await put.Content.ReadAsStringAsync(Ct));
    }

    /// <summary>O agente responde como o de verdade: os dados primeiro (se houver), depois o resultado.</summary>
    private static async Task<JsonElement> AnswerAsync(FakeAgent agent, string? dataType = null, JsonNode? data = null, string? failure = null)
    {
        var command = (await agent.ReceiveAsync())!.Value;
        var id = command.GetProperty("id").GetGuid();
        if (dataType is not null)
        {
            await agent.SendTextAsync(agent.Envelope(dataType, data!, id));
        }

        var result = failure is null
            ? new JsonObject { ["ok"] = true }
            : new JsonObject { ["ok"] = false, ["error"] = new JsonObject { ["code"] = failure, ["message"] = $"texto livre {SecretName}" } };
        await agent.SendTextAsync(agent.Envelope("command.result.v1", result, id));
        return command;
    }

    private static JsonObject RootsData() => new()
    {
        ["roots"] = new JsonArray(new JsonObject { ["id"] = "inbox", ["label"] = "Recebidos" }),
        ["at"] = "2026-11-01T14:00:00Z",
    };

    private static JsonObject PutReady(long offset, long? missing = null)
    {
        var body = new JsonObject { ["transferId"] = TransferId.ToString(), ["offset"] = offset, ["at"] = "2026-11-01T14:00:00Z" };
        if (missing is not null)
        {
            body["missingBytes"] = missing;
        }

        return body;
    }

    /// <summary>Confirma a passkey e abre a sessão de arquivos com a leitura das raízes.</summary>
    private static async Task<JsonElement> OpenSessionAsync(TransportApp app, FakeAgent agent)
    {
        await ConfirmAsync(app);
        return await ReadRootsAsync(app, agent);
    }

    /// <summary>Lê as raízes com a confirmação ou a sessão que já existe.</summary>
    private static async Task<JsonElement> ReadRootsAsync(TransportApp app, FakeAgent agent, string? token = null)
    {
        var asking = RootsAsync(app, token);
        var command = await AnswerAsync(agent, "pc.files.roots.v1", RootsData());
        using var response = await Within(asking);
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync(Ct));
        return command;
    }

    private static async Task<JsonElement> ExpectProblemAsync(HttpResponseMessage response, HttpStatusCode status, string type)
    {
        var text = await response.Content.ReadAsStringAsync(Ct);
        response.StatusCode.Should().Be(status, text);
        var problem = JsonSerializer.Deserialize<JsonElement>(text);
        problem.GetProperty("type").GetString().Should().EndWith("/" + type);
        return problem;
    }

    /// <summary>Se algo tivesse ido ao PC, chegaria antes da tecla que o dono dele aperta agora.</summary>
    private static async Task NothingReachedAsync(TransportApp app, FakeAgent agent, string? token = null)
    {
        var press = app.App.SendAsync(HttpMethod.Post, "/api/v1/pc/media", new { action = "MUTE" }, token ?? app.Login.AccessToken);
        var next = await AnswerAsync(agent);
        using var response = await Within(press);
        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        next.GetProperty("type").GetString().Should().Be("pc.media.v1", "nada dos arquivos chegou a este PC");
    }

    private static async Task<string[]> FilesTrailAsync(TransportApp app)
    {
        await using var db = app.App.Db();
        return await db.PairingAudit.Where(a => a.Event.StartsWith("pc_files_"))
            .OrderBy(a => a.OccurredAt).ThenBy(a => a.Id).Select(a => a.Event).ToArrayAsync(Ct);
    }

    private static async Task<(GuestSession Guest, Guid AgentId, FakeAgent Agent)> GuestWithPcAsync(
        TransportApp app, string label, string[] permissions)
    {
        var guest = await app.App.NewGuestAsync(permissions, label);
        var started = await app.App.StartAsync($"PC de {label}");
        await app.App.ConfirmWithPasswordAsync(guest);
        using var approved = await app.App.ApproveOwnRawAsync(guest.Login, new { userCode = started.UserCode });
        approved.StatusCode.Should().Be(HttpStatusCode.OK);
        var id = (await DevicesApp.JsonAsync(approved)).GetProperty("id").GetGuid();
        using var poll = await app.App.PollRawAsync(started.PairingId, started.DeviceCode);
        var credentials = await DevicesApp.JsonAsync(poll);
        var agent = await ConnectAsync(
            app, credentials.GetProperty("agentId").GetString()!, credentials.GetProperty("deviceToken").GetString()!, FilesCapabilities);
        return (guest, id, agent);
    }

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
    public async Task TheSwitchIsOffByDefault_AndOnItOffersTheFeatureToTheAgents()
    {
        await using var app = await StartAsync();
        (await FeaturesAsync(app)).Should().Contain("pc.files.v1");

        await using var normal = await TransportApp.StartAsync(postgres);
        (await FeaturesAsync(normal)).Should().NotContain("pc.files.v1");
        using var response = await RootsAsync(normal);
        await ExpectProblemAsync(response, HttpStatusCode.Forbidden, "pc-files-disabled");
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

    /// <summary>O token de acesso novo do mesmo login (o anterior vence em 10 min).</summary>
    private static async Task<string> RefreshAsync(TransportApp app)
    {
        using var response = await app.App.RefreshRawAsync(app.Login.RefreshSecret);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await DevicesApp.JsonAsync(response)).GetProperty("accessToken").GetString()!;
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
        using (var logout = await app.App.SendAsync(HttpMethod.Post, "/api/v1/identity/sessions/others/revoke", bearer: (await app.App.LoginAsync()).AccessToken))
        {
            logout.IsSuccessStatusCode.Should().BeTrue();
        }

        // O token de acesso ainda vale por alguns minutos: a sessão de arquivos não.
        using var response = await RootsAsync(app);

        response.StatusCode.Should().BeOneOf(HttpStatusCode.Forbidden, HttpStatusCode.Unauthorized);
        await NothingReachedAsync(app, agent, (await app.App.LoginAsync()).AccessToken);
    }

    // ---- os pedidos ----

    [Fact]
    public async Task TheRoots_ComeFromTheAgent_WithTheDeviceOfTheRequest_AndAreNeverCached()
    {
        await using var app = await StartAsync();
        await using var agent = await ConnectAsync(app);
        await ConfirmAsync(app);

        var asking = RootsAsync(app);
        var command = await AnswerAsync(agent, "pc.files.roots.v1", RootsData());
        using var response = await Within(asking);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Headers.CacheControl!.NoStore.Should().BeTrue();
        var root = (await DevicesApp.JsonAsync(response)).GetProperty("roots").EnumerateArray().Should().ContainSingle().Subject;
        root.GetProperty("id").GetString().Should().Be("inbox");
        root.GetProperty("label").GetString().Should().Be("Recebidos");
        command.GetProperty("type").GetString().Should().Be("pc.files.roots.query.v1");
        command.GetProperty("deviceId").GetString().Should().MatchRegex("^[0-9a-f]{32}$", "o PC pergunta ao dono por aparelho");
    }

    [Fact]
    public async Task AList_CarriesTheFolderTheOrderAndTheCursor_AndReturnsThePage()
    {
        await using var app = await StartAsync();
        await using var agent = await ConnectAsync(app);
        await OpenSessionAsync(app, agent);

        var asking = PostAsync(app, "list", new { folder = Folder, order = "recent", cursor = "abc_1" });
        var command = await AnswerAsync(agent, "pc.files.list.v1", new JsonObject
        {
            ["folder"] = new JsonObject { ["root"] = "inbox", ["path"] = new JsonArray(SecretFolder) },
            ["items"] = new JsonArray(new JsonObject
            {
                ["name"] = SecretName, ["kind"] = "file", ["size"] = 3_000_000_000, ["modifiedAt"] = "2026-11-01T10:00:00Z", ["onPc"] = true,
            }),
            ["cursor"] = "abc_2",
            ["at"] = "2026-11-01T14:00:00Z",
        });
        using var response = await Within(asking);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var sent = command.GetProperty("body");
        sent.GetProperty("folder").GetProperty("path")[0].GetString().Should().Be(SecretFolder);
        sent.GetProperty("order").GetString().Should().Be("recent");
        sent.GetProperty("cursor").GetString().Should().Be("abc_1");
        var page = await DevicesApp.JsonAsync(response);
        page.GetProperty("cursor").GetString().Should().Be("abc_2");
        page.GetProperty("items")[0].GetProperty("name").GetString().Should().Be(SecretName);
        page.GetProperty("items")[0].GetProperty("size").GetInt64().Should().Be(3_000_000_000);
    }

    [Fact]
    public async Task EveryKindOfChange_ReachesTheAgent_AndLeavesOneLine()
    {
        await using var app = await StartAsync();
        await using var agent = await ConnectAsync(app);
        await OpenSessionAsync(app, agent);
        object[] changes =
        [
            new { changeId = TransferId, kind = "folder", folder = Folder, newName = "Nova" },
            new { changeId = TransferId, kind = "rename", folder = Folder, names = SecretNames, newName = "outro.pdf" },
            new { changeId = TransferId, kind = "move", folder = Folder, names = SecretNames, to = new { root = "documents", path = Array.Empty<string>() }, conflict = "replace" },
            new { changeId = TransferId, kind = "copy", folder = Folder, names = SecretNames, to = Folder },
            new { changeId = TransferId, kind = "recycle", folder = Folder, names = SecretNames },
        ];

        foreach (var change in changes)
        {
            var posting = PostAsync(app, "change", change);
            var command = await AnswerAsync(agent);
            using var response = await Within(posting);
            response.StatusCode.Should().Be(HttpStatusCode.NoContent);
            command.GetProperty("type").GetString().Should().Be("pc.files.change.v1");
            JsonNode.DeepEquals(JsonNode.Parse(command.GetProperty("body").GetRawText()), JsonSerializer.SerializeToNode(change)).Should().BeTrue();
        }

        (await FilesTrailAsync(app)).Should().Equal(["pc_files_session_opened", .. Enumerable.Repeat("pc_files_changed", changes.Length)]);
    }

    [Fact]
    public async Task PutGetAndCancel_AnswerWhatTheAgentSaid_AndTheTrailHasNoName()
    {
        await using var app = await StartAsync();
        await using var agent = await ConnectAsync(app);
        await OpenSessionAsync(app, agent);

        var putting = PostAsync(app, "put", PutBody);
        var put = await AnswerAsync(agent, "pc.files.put.ready.v1", PutReady(1_048_576));
        using (var response = await Within(putting))
        {
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            (await DevicesApp.JsonAsync(response)).GetProperty("offset").GetInt64().Should().Be(1_048_576, "retoma do que já está no PC");
        }

        put.GetProperty("type").GetString().Should().Be("pc.files.put.begin.v1");
        put.GetProperty("body").GetProperty("size").GetInt64().Should().Be(5_000_000_000);

        var getting = PostAsync(app, "get", new { transferId = TransferId, folder = Folder, name = SecretName, offset = 7 });
        var get = await AnswerAsync(agent, "pc.files.get.ready.v1", new JsonObject
        {
            ["transferId"] = TransferId.ToString(), ["size"] = 90, ["offset"] = 0, ["at"] = "2026-11-01T14:00:00Z",
        });
        using (var response = await Within(getting))
        {
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            var ready = await DevicesApp.JsonAsync(response);
            ready.GetProperty("size").GetInt64().Should().Be(90);
            ready.GetProperty("offset").GetInt64().Should().Be(0, "o arquivo mudou: o app descarta o que tinha");
        }

        get.GetProperty("type").GetString().Should().Be("pc.files.get.begin.v1");

        var cancelling = PostAsync(app, "cancel", new { targetId = TransferId });
        var cancel = await AnswerAsync(agent);
        using (var response = await Within(cancelling))
        {
            response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        cancel.GetProperty("type").GetString().Should().Be("pc.files.cancel.v1");
        (await FilesTrailAsync(app)).Should().Equal("pc_files_session_opened", "pc_files_sent", "pc_files_received");
        await using var db = app.App.Db();
        var row = await db.PairingAudit.AsNoTracking().SingleAsync(a => a.Event == "pc_files_sent", Ct);
        row.AgentId.Should().Be(app.Agent.Id);
        row.UserId.Should().NotBeNull();
    }

    [Fact]
    public async Task FilesOrManagerOffOnThePc_IsARefusalTheAppCanExplain()
    {
        await using var app = await StartAsync();
        await using var agent = await ConnectAsync(app);
        await OpenSessionAsync(app, agent);

        var posting = PostAsync(app, "change", new { changeId = TransferId, kind = "folder", folder = Folder, newName = "Nova" });
        await AnswerAsync(agent, failure: "unsupported");
        using var response = await Within(posting);

        (await ExpectProblemAsync(response, HttpStatusCode.Conflict, "pc-files-refused")).GetProperty("reason").GetString().Should().Be("unsupported");
        (await FilesTrailAsync(app)).Should().Equal("pc_files_session_opened", "pc_files_changed_refused");
    }

    [Fact]
    public async Task ARefusalOfTheAgent_IsAConflictWithTheReason_AndNoSpaceSaysHowMuchIsMissing()
    {
        await using var app = await StartAsync();
        await using var agent = await ConnectAsync(app);
        await OpenSessionAsync(app, agent);

        var renaming = PostAsync(app, "change", new { changeId = TransferId, kind = "folder", folder = Folder, newName = "Nova" });
        await AnswerAsync(agent, failure: "exists");
        using var exists = await Within(renaming);
        (await ExpectProblemAsync(exists, HttpStatusCode.Conflict, "pc-files-refused")).GetProperty("reason").GetString().Should().Be("exists");

        var putting = PostAsync(app, "put", PutBody);
        await AnswerAsync(agent, "pc.files.put.ready.v1", PutReady(0, missing: 4_096), failure: "no_space");
        using var full = await Within(putting);
        (await ExpectProblemAsync(full, HttpStatusCode.Conflict, "pc-files-refused")).GetProperty("missingBytes").GetInt64().Should().Be(4_096);

        // Um código que a API não conhece é texto que vem do fio: nem a resposta nem o registro o repetem.
        var getting = PostAsync(app, "get", new { transferId = TransferId, folder = Folder, name = SecretName, offset = 0 });
        await AnswerAsync(agent, failure: SecretName);
        using var failed = await Within(getting);
        await ExpectProblemAsync(failed, HttpStatusCode.BadGateway, "command-failed");
        (await failed.Content.ReadAsStringAsync(Ct)).Should().NotContain(SecretName);

        (await FilesTrailAsync(app)).Should().Equal(
            "pc_files_session_opened", "pc_files_changed_refused", "pc_files_sent_refused", "pc_files_received_failed");
        ExpectNoNameInTheLog(app);
    }

    [Theory]
    [InlineData("device_pending", "pc-device-pending", false)]
    [InlineData("device_denied", "pc-device-denied", true)]
    public async Task ADeviceTheOwnerDidNotAllow_OpensNoSession(string code, string type, bool audited)
    {
        await using var app = await StartAsync();
        await using var agent = await ConnectAsync(app);
        await ConfirmAsync(app);

        var asking = RootsAsync(app);
        await AnswerAsync(agent, failure: code);
        using var response = await Within(asking);

        await ExpectProblemAsync(response, HttpStatusCode.Forbidden, type);
        (await FilesTrailAsync(app)).Should().Equal(audited ? ["pc_files_session_opened_refused"] : []);
        app.App.Time.Advance(TimeSpan.FromMinutes(6));
        using var again = await RootsAsync(app);
        await ExpectProblemAsync(again, HttpStatusCode.Forbidden, "step-up-required");
    }

    [Fact]
    public async Task AnAnswerForAnotherRequest_IsNeverHandedOver()
    {
        await using var app = await StartAsync();
        await using var agent = await ConnectAsync(app);
        await OpenSessionAsync(app, agent);

        var asking = RootsAsync(app);
        var command = (await agent.ReceiveAsync())!.Value;
        await agent.SendTextAsync(agent.Envelope("pc.files.roots.v1", RootsData(), Guid.CreateVersion7()));
        await agent.SendTextAsync(agent.Envelope("command.result.v1", new JsonObject { ["ok"] = true }, command.GetProperty("id").GetGuid()));
        using var response = await Within(asking);

        await ExpectProblemAsync(response, HttpStatusCode.BadGateway, "command-failed");
    }

    // ---- o que não passa da API ----

    public static TheoryData<string, string> InvalidBodies => new()
    {
        { "list", """{}""" },
        { "list", """{"folder":{"root":"inbox"}}""" },
        { "list", """{"folder":{"root":"C:\\","path":[]}}""" },
        { "list", """{"folder":{"root":"inbox","path":[".."]}}""" },
        { "list", """{"folder":{"root":"inbox","path":["a/b"]}}""" },
        { "list", """{"folder":{"root":"inbox","path":["a\\b"]}}""" },
        { "list", """{"folder":{"root":"inbox","path":["a:b"]}}""" },
        { "list", """{"folder":{"root":"inbox","path":["NUL.txt"]}}""" },
        { "list", """{"folder":{"root":"inbox","path":["fim."]}}""" },
        { "list", """{"folder":{"root":"inbox","path":["a\u0000b"]}}""" },
        { "list", """{"folder":{"root":"inbox","path":[null]}}""" },
        { "list", """{"folder":{"root":"inbox","path":[]},"order":"size"}""" },
        { "list", """{"folder":{"root":"inbox","path":[]},"cursor":"a b"}""" },
        { "change", """{"kind":"recycle","folder":{"root":"inbox","path":[]},"names":["a"]}""" },
        { "change", """{"changeId":"0192f1e4-0000-7000-8000-00000000f001","kind":"delete","folder":{"root":"inbox","path":[]},"names":["a"]}""" },
        { "change", """{"changeId":"0192f1e4-0000-7000-8000-00000000f001","kind":"recycle","folder":{"root":"inbox","path":[]},"names":[]}""" },
        { "change", """{"changeId":"0192f1e4-0000-7000-8000-00000000f001","kind":"recycle","folder":{"root":"inbox","path":[]},"names":["a","a"]}""" },
        { "change", """{"changeId":"0192f1e4-0000-7000-8000-00000000f001","kind":"move","folder":{"root":"inbox","path":[]},"names":["a"]}""" },
        { "change", """{"changeId":"0192f1e4-0000-7000-8000-00000000f001","kind":"rename","folder":{"root":"inbox","path":[]},"names":["a","b"],"newName":"c"}""" },
        { "change", """{"changeId":"0192f1e4-0000-7000-8000-00000000f001","kind":"folder","folder":{"root":"inbox","path":[]},"newName":"c","conflict":"replace"}""" },
        { "put", """{"transferId":"0192f1e4-0000-7000-8000-00000000f001","folder":{"root":"inbox","path":[]},"name":"a","size":-1}""" },
        { "put", """{"transferId":"0192f1e4-0000-7000-8000-00000000f001","folder":{"root":"inbox","path":[]},"name":"a","size":9007199254740992}""" },
        { "put", """{"transferId":"0192f1e4-0000-7000-8000-00000000f001","folder":{"root":"inbox","path":[]},"size":1}""" },
        { "get", """{"transferId":"0192f1e4-0000-7000-8000-00000000f001","folder":{"root":"inbox","path":[]},"name":"a"}""" },
        { "cancel", """{"targetId":"00000000-0000-0000-0000-000000000000"}""" },
    };

    [Fact]
    public async Task ABodyOutsideTheContract_IsA400_AndNeverReachesTheAgent()
    {
        await using var app = await StartAsync();
        await using var agent = await ConnectAsync(app);
        await OpenSessionAsync(app, agent);

        foreach (var (path, body) in InvalidBodies.Select(row => row.Data))
        {
            using var response = await PostAsync(app, path, JsonNode.Parse(body));
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest, $"{path} {body}");
        }

        await NothingReachedAsync(app, agent);
    }

    [Fact]
    public async Task TheLargestAcceptedChange_FitsOneMessage()
    {
        await using var app = await StartAsync();
        await using var agent = await ConnectAsync(app);
        await OpenSessionAsync(app, agent);

        // 100 nomes de 240 caracteres de três bytes passariam dos 64 KB de uma mensagem: recusado aqui, e não um 500 no envio.
        var names = Enumerable.Range(0, 100).Select(i => $"{i:000}" + new string('字', 237)).ToArray();
        using var refused = await PostAsync(app, "change", new { changeId = TransferId, kind = "recycle", folder = Folder, names });
        refused.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        names = [.. Enumerable.Range(0, 100).Select(i => $"{i:000}" + new string('字', 100))];
        var posting = PostAsync(app, "change", new { changeId = TransferId, kind = "recycle", folder = Folder, names });
        await AnswerAsync(agent);
        using var accepted = await Within(posting);
        accepted.StatusCode.Should().Be(HttpStatusCode.NoContent);
    }

    [Fact]
    public async Task NamesAndPaths_NeverReachTheLog()
    {
        await using var app = await StartAsync();
        await using var agent = await ConnectAsync(app);
        await OpenSessionAsync(app, agent);

        foreach (var (method, path, body) in EveryRoute)
        {
            var sending = SendAsync(app, method, path, body);
            await AnswerAsync(agent);
            using var response = await Within(sending);
        }

        using var invalid = await PostAsync(app, "list", new { folder = new { root = "inbox", path = new[] { SecretName + ":x" } } });
        (await invalid.Content.ReadAsStringAsync(Ct)).Should().NotContain(SecretName);
        ExpectNoNameInTheLog(app);
        app.App.Logs.Lines.Should().Contain(line => line.Contains("pc.files.put.begin.v1", StringComparison.Ordinal), "a operação em si fica no registro");
    }

    private static void ExpectNoNameInTheLog(TransportApp app) =>
        string.Join('\n', app.App.Logs.Lines).Should().NotContain(SecretName).And.NotContain(SecretFolder).And.NotContain("texto livre");

    [Fact]
    public async Task TheControlRoutes_HaveTheirOwnRateLimit()
    {
        await using var app = await StartAsync(("RateLimiting:pc-files:Permitted", "2"));
        await using var agent = await ConnectAsync(app);

        for (var i = 0; i < 2; i++)
        {
            using var allowed = await PostAsync(app, "cancel", new { targetId = TransferId });
            allowed.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }

        using var limited = await RootsAsync(app);
        limited.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
        await NothingReachedAsync(app, agent);
    }

    // ---- o canal direto dos arquivos ----

    private static Task<HttpResponseMessage> OfferAsync(TransportApp app, object body, string? token = null) =>
        app.App.SendAsync(HttpMethod.Post, "/api/v1/pc/rtc/offer", body, token ?? app.Login.AccessToken);

    private static async Task<JsonElement> AnswerOfferAsync(FakeAgent agent)
    {
        var offer = (await agent.ReceiveAsync())!.Value;
        offer.GetProperty("type").GetString().Should().Be("pc.rtc.offer.v1");
        var id = offer.GetProperty("id").GetGuid();
        await agent.SendTextAsync(agent.Envelope(
            "pc.rtc.answer.v1",
            new JsonObject { ["sessionId"] = offer.GetProperty("body").GetProperty("sessionId").GetGuid(), ["sdp"] = "ANSWER-SDP" },
            id));
        await agent.SendTextAsync(agent.Envelope("command.result.v1", new JsonObject { ["ok"] = true }, id));
        return offer;
    }

    private static async Task<Guid> OpenDirectAsync(TransportApp app, FakeAgent agent, string? token = null)
    {
        var posting = OfferAsync(app, new { sdp = FakeSdp }, token);
        await AnswerOfferAsync(agent);
        using var response = await Within(posting);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await DevicesApp.JsonAsync(response)).GetProperty("sessionId").GetGuid();
    }

    private static async Task<(JsonElement Answer, JsonElement Offer)> OpenFilesChannelAsync(
        TransportApp app, FakeAgent agent, Guid parent, string? token = null)
    {
        var posting = OfferAsync(app, new { sdp = FakeSdp, scopes = FilesScopes, parentSessionId = parent }, token);
        var offer = await AnswerOfferAsync(agent);
        using var response = await Within(posting);
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync(Ct));
        return (await DevicesApp.JsonAsync(response), offer);
    }

    [Fact]
    public async Task TheFilesChannel_OpensBesideTheControlOne_WithItsOwnScope()
    {
        await using var app = await StartAsync();
        await using var agent = await ConnectAsync(app);
        await OpenSessionAsync(app, agent);
        var parent = await OpenDirectAsync(app, agent);

        var (answer, offer) = await OpenFilesChannelAsync(app, agent, parent);

        answer.GetProperty("scopes").EnumerateArray().Select(s => s.GetString()).Should().Equal("files");
        answer.GetProperty("agentId").GetGuid().Should().Be(app.Agent.Id);
        var body = offer.GetProperty("body");
        body.GetProperty("scopes").EnumerateArray().Select(s => s.GetString()).Should().Equal("files");
        body.GetProperty("parentSessionId").GetGuid().Should().Be(parent);
        body.TryGetProperty("ticket", out _).Should().BeFalse("o canal de arquivos não se reconcilia: o app o reabre");
        body.GetProperty("maxLifetimeSeconds").GetInt32().Should().BeGreaterThan(90, "não há prorrogação para os arquivos");
        offer.GetProperty("deviceId").GetString().Should().NotBeNullOrEmpty();

        // O canal de controle segue aberto: o próximo aviso ao agente é o fechamento pedido agora.
        using var close = await app.App.SendAsync(HttpMethod.Post, $"/api/v1/pc/rtc/{parent}/close", bearer: app.Login.AccessToken);
        close.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await agent.ReceiveAsync())!.Value.GetProperty("body").GetProperty("reason").GetString().Should().Be("requested");
    }

    [Fact]
    public async Task TheFilesChannel_NeedsAnOpenFilesSession()
    {
        await using var app = await StartAsync();
        await using var agent = await ConnectAsync(app);
        await ConfirmAsync(app);
        var parent = await OpenDirectAsync(app, agent);

        using var refused = await OfferAsync(app, new { sdp = FakeSdp, scopes = FilesScopes, parentSessionId = parent });

        await ExpectProblemAsync(refused, HttpStatusCode.Forbidden, "pc-direct-forbidden");
        await NothingReachedAsync(app, agent);
    }

    [Fact]
    public async Task TheFilesChannel_IsNotOfferedToAnAgentWithoutTheCapability()
    {
        await using var app = await StartAsync();
        await using var agent = await ConnectAsync(app, BaseCapabilities);
        var parent = await OpenDirectAsync(app, agent);

        using var refused = await OfferAsync(app, new { sdp = FakeSdp, scopes = FilesScopes, parentSessionId = parent });

        await ExpectProblemAsync(refused, HttpStatusCode.Conflict, "pc-direct-unavailable");
        await NothingReachedAsync(app, agent);
    }

    [Fact]
    public async Task TheFilesChannel_IsRefusedWithoutItsParent_OrMixedWithAnotherScope()
    {
        await using var app = await StartAsync();
        await using var agent = await ConnectAsync(app);
        await OpenSessionAsync(app, agent);

        using var orphan = await OfferAsync(app, new { sdp = FakeSdp, scopes = FilesScopes, parentSessionId = Guid.CreateVersion7() });
        await ExpectProblemAsync(orphan, HttpStatusCode.Forbidden, "pc-direct-forbidden");
        using var alone = await OfferAsync(app, new { sdp = FakeSdp, scopes = FilesScopes });
        alone.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        using var mixed = await OfferAsync(app, new { sdp = FakeSdp, scopes = MixedScopes, parentSessionId = Guid.CreateVersion7() });
        mixed.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        await NothingReachedAsync(app, agent);
    }

    [Fact]
    public async Task LosingTheGrant_ClosesOnlyTheFilesChannel_AndEndsTheSession()
    {
        await using var app = await StartAsync();
        await using var agent = await ConnectAsync(app);
        await OpenSessionAsync(app, agent);
        var parent = await OpenDirectAsync(app, agent);
        var (answer, _) = await OpenFilesChannelAsync(app, agent, parent);
        var owner = Guid.Parse(new JsonWebTokenHandler().ReadJsonWebToken(app.Login.AccessToken).Subject);

        await using (var scope = app.App.Services.CreateAsyncScope())
        {
            foreach (var listener in scope.ServiceProvider.GetServices<IUserAccessListener>())
            {
                await listener.ChangedAsync(new UserAccessChange(owner, UserAccessChangeKind.PermissionRemoved, Permission: "pc:files"), Ct);
            }
        }

        var told = (await agent.ReceiveAsync())!.Value;
        told.GetProperty("type").GetString().Should().Be("pc.rtc.close.v1");
        told.GetProperty("body").GetProperty("sessionId").GetGuid().Should().Be(answer.GetProperty("sessionId").GetGuid());
        told.GetProperty("body").GetProperty("reason").GetString().Should().Be("revoked");
        await NothingReachedAsync(app, agent);
        app.App.Time.Advance(TimeSpan.FromMinutes(6));
        using var ended = await RootsAsync(app);
        await ExpectProblemAsync(ended, HttpStatusCode.Forbidden, "step-up-required");
    }
}
