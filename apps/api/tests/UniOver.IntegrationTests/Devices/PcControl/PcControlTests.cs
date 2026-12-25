using System.Data.Common;
using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.JsonWebTokens;
using UniOver.BuildingBlocks.Persistence;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.IntegrationTests.Devices.PcControl;

/// <summary>
/// Controle do PC pelo app: as rotas <c>/api/v1/pc</c> com um agente simulado do outro lado do canal. Cobre o caminho
/// feliz de cada comando, a permissão <c>module:pc</c> (o dono tem por padrão, o convidado só se concedida), a
/// confirmação de suspender e desligar, a auditoria da energia e o limite de taxa do movimento do mouse.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class PcControlTests(PostgresFixture postgres)
{
    private const string Capability = "pc.control.v1";
    private const string KeyV2 = "pc.key.v2";
    private const string TextV2 = "pc.text.v2";
    private const string ClickV2 = "pc.click.v2";
    private const string Zoom = "pc.pointer.zoom.v1";
    private const string Volume = "pc.volume.v1";
    private const string PowerV2 = "pc.power.v2";
    private const string Hibernate = "pc.power.hibernate.v1";
    private const string PowerCancel = "pc.power.cancel.v1";
    private const string OutcomeAck = "pc.power.outcome.ack.v1";
    private const string MediaState = "pc.media.state.v1";
    private const string Clipboard = "pc.clipboard.v1";

    private static readonly string[] Ctrl = ["CTRL"];
    private static readonly string[] CtrlShift = ["CTRL", "SHIFT"];
    private static readonly DevicesAppOptions ClipboardReadEnabled = new()
    {
        ConfigureServices = services => services.PostConfigure<DevicesModuleOptions>(options => options.PcClipboardRead = true),
    };

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>Compara o JSON pelo conteúdo: a ordem das propriedades é a do gerador, não do contrato.</summary>
    private static void SameJson(JsonElement actual, string expected) =>
        System.Text.Json.Nodes.JsonNode.DeepEquals(System.Text.Json.Nodes.JsonNode.Parse(actual.GetRawText()), System.Text.Json.Nodes.JsonNode.Parse(expected))
            .Should().BeTrue($"o corpo devia ser {expected} e foi {actual.GetRawText()}");

    private static async Task<T> Within<T>(Task<T> task) => await task.WaitAsync(FakeAgent.Patience, Ct);

    private static async Task<FakeAgent> ConnectAsync(TransportApp app, params string[] capabilities)
    {
        var agent = await app.ConnectAsync();
        await agent.SendHelloAsync("0.1.0+3f2a9c1d4e5b", capabilities);
        await TransportApp.WaitUntilAsync(
            () => app.Presence.Get(app.Agent.Slug)?.AgentVersion is not null, "hello processado");
        return agent;
    }

    private static Task<FakeAgent> ConnectPcAsync(TransportApp app) => ConnectAsync(app, "transport.keepalive.v1", Capability);

    /// <summary>O agente simulado atende o próximo comando como o de verdade: recebe e responde com o resultado.</summary>
    private static async Task<JsonElement> AnswerAsync(FakeAgent agent, JsonNode? result = null)
    {
        var command = (await agent.ReceiveAsync())!.Value;
        await agent.SendTextAsync(agent.Envelope("command.result.v1", result ?? new JsonObject { ["ok"] = true }, command.GetProperty("id").GetGuid()));
        return command;
    }

    private static JsonObject Failed(string code) =>
        new() { ["ok"] = false, ["error"] = new JsonObject { ["code"] = code, ["message"] = "texto livre do agente" } };

    private static Task<HttpResponseMessage> PostAsync(
        TransportApp app, string path, object? body, string? token = null, string? operationId = null, string? userAgent = null) =>
        app.App.SendAsync(
            HttpMethod.Post, $"/api/v1/pc/{path}", body, token ?? app.Login.AccessToken, userAgent: userAgent, operationId: operationId);

    /// <summary>O PC anuncia o favorito "navegador", como o agente faz ao conectar.</summary>
    internal static async Task AnnounceAppAsync(TransportApp app, FakeAgent agent)
    {
        await agent.SendTextAsync(agent.Envelope("pc.apps.v1", new JsonObject
        {
            ["apps"] = new JsonArray(new JsonObject { ["id"] = "navegador", ["label"] = "Navegador" }),
            ["at"] = "2026-11-01T14:00:00Z",
        }));
        await TransportApp.WaitUntilAsync(async () => await StatusAppsAsync(app) == 1, "favoritos recebidos");
    }

    /// <summary>O relógio é falso: sem resposta do agente, a espera só acaba quando o teste o avança além do prazo.</summary>
    private static async Task AdvanceUntilDoneAsync(TransportApp app, Task pending)
    {
        for (var i = 0; i < 200 && !pending.IsCompleted; i++)
        {
            app.App.Time.Advance(TimeSpan.FromSeconds(11));
            await Task.Delay(25, Ct);
        }

        pending.IsCompleted.Should().BeTrue("o prazo do comando já devia ter estourado");
    }

    private static Task AnnounceVolumeAsync(FakeAgent agent, int level, bool muted) =>
        agent.SendTextAsync(agent.Envelope("pc.volume.state.v1", new JsonObject
        {
            ["level"] = level,
            ["muted"] = muted,
            ["at"] = "2026-11-09T14:00:00Z",
        }));

    private static async Task<(int Level, bool Muted)?> VolumeOfStatusAsync(TransportApp app)
    {
        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        var volume = (await DevicesApp.JsonAsync(response)).GetProperty("volume");
        return volume.ValueKind == JsonValueKind.Null ? null : (volume.GetProperty("level").GetInt32(), volume.GetProperty("muted").GetBoolean());
    }

    private static async Task<bool> StatusOnlineAsync(TransportApp app)
    {
        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        return (await DevicesApp.JsonAsync(response)).GetProperty("online").GetBoolean();
    }

    // ---- estado ----

    [Fact]
    public async Task Status_WithNoPcAgent_SaysNotAvailable()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", "tv.remote");

        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await DevicesApp.JsonAsync(response);
        body.GetProperty("available").GetBoolean().Should().BeFalse();
        body.GetProperty("online").GetBoolean().Should().BeFalse();
        body.GetProperty("apps").GetArrayLength().Should().Be(0);
    }

    [Fact]
    public async Task Status_WithAPcAgent_ListsOnlyTheIdsAndNamesOfItsFavorites()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);
        await agent.SendTextAsync(agent.Envelope("pc.apps.v1", new JsonObject
        {
            ["apps"] = new JsonArray(new JsonObject { ["id"] = "navegador", ["label"] = "Navegador" }),
            ["at"] = "2026-11-01T14:00:00Z",
        }));
        await TransportApp.WaitUntilAsync(async () => await StatusAppsAsync(app) == 1, "favoritos recebidos");

        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        var body = await DevicesApp.JsonAsync(response);

        body.GetProperty("available").GetBoolean().Should().BeTrue();
        body.GetProperty("online").GetBoolean().Should().BeTrue();
        body.GetProperty("apps")[0].EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo("id", "label");
    }

    [Fact]
    public async Task Status_CarriesTheNameOfThePc_AndTheListForTheSwitcher()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        var body = await DevicesApp.JsonAsync(response);

        var name = body.GetProperty("name").GetString();
        name.Should().NotBeNullOrWhiteSpace();
        var pc = body.GetProperty("pcs").EnumerateArray().Should().ContainSingle().Subject;
        pc.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo("agentId", "name", "online", "current", "shared", "ownerName", "scopes");
        pc.GetProperty("name").GetString().Should().Be(name);
        pc.GetProperty("online").GetBoolean().Should().BeTrue();
        pc.GetProperty("current").GetBoolean().Should().BeTrue();
    }

    private static async Task<int> StatusAppsAsync(TransportApp app)
    {
        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        return (await DevicesApp.JsonAsync(response)).GetProperty("apps").GetArrayLength();
    }

    [Fact]
    public async Task Status_OfAPcThatWentOffline_IsStillAvailableButNotOnline()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var agent = await ConnectPcAsync(app);
        await agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "queda registrada");

        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        var body = await DevicesApp.JsonAsync(response);

        body.GetProperty("available").GetBoolean().Should().BeTrue();
        body.GetProperty("online").GetBoolean().Should().BeFalse();
    }

    [Fact]
    public async Task Status_ListsTheOptionalPcCapabilitiesTheAgentDeclared_AndNeverTheBaseOne()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2);

        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        var body = await DevicesApp.JsonAsync(response);

        body.GetProperty("capabilities").EnumerateArray().Select(c => c.GetString()).Should().Equal(KeyV2);
    }

    [Theory]
    [InlineData("Windows 11 (10.0.26200)", "windows")]
    [InlineData("Darwin 24.0.0", "macos")]
    [InlineData("Linux 6.12.0", "linux")]
    public async Task Status_ReportsOnlyTheSystemFamilyFromHello(string os, string family)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await app.ConnectAsync();
        await agent.SendTextAsync(agent.Envelope("agent.hello.v1", new System.Text.Json.Nodes.JsonObject
        {
            ["agentVersion"] = "0.1.0",
            ["capabilities"] = new System.Text.Json.Nodes.JsonArray(Capability),
            ["os"] = os,
        }));
        await TransportApp.WaitUntilAsync(
            () => app.Presence.Get(app.Agent.Slug)?.Host?.Os == os, "sistema recebido no hello");

        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        var body = await DevicesApp.JsonAsync(response);

        body.GetProperty("system").GetString().Should().Be(family);
    }


    [Fact]
    public async Task Status_HasNoVolume_UntilTheAgentAnnouncesIt_AndThenShowsTheLastOne()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, Volume);

        using var before = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        (await DevicesApp.JsonAsync(before)).GetProperty("volume").ValueKind.Should().Be(JsonValueKind.Null, "sem leitura nada se afirma");

        await AnnounceVolumeAsync(agent, 40, false);
        await TransportApp.WaitUntilAsync(async () => await VolumeOfStatusAsync(app) is not null, "volume recebido");
        (await VolumeOfStatusAsync(app))!.Value.Should().Be((40, false));

        await AnnounceVolumeAsync(agent, 65, true);
        await TransportApp.WaitUntilAsync(async () => await VolumeOfStatusAsync(app) is (65, true), "volume novo recebido");
    }

    [Fact]
    public async Task Status_NeverShowsAVolumeOfAnAgentThatIsOffline()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, Volume);
        await AnnounceVolumeAsync(agent, 40, false);
        await TransportApp.WaitUntilAsync(async () => await VolumeOfStatusAsync(app) is not null, "volume recebido");

        await agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(async () => !await StatusOnlineAsync(app), "agente desconectado");

        (await VolumeOfStatusAsync(app)).Should().BeNull("o nível de antes da queda não é leitura de agora");
    }

    [Fact]
    public async Task Status_NeverShowsTheVolumeOfAPreviousSession_UntilTheReconnectedAgentAnnouncesAgain()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var first = await ConnectAsync(app, "transport.keepalive.v1", Capability, Volume);
        await AnnounceVolumeAsync(first, 20, false);
        await TransportApp.WaitUntilAsync(async () => await VolumeOfStatusAsync(app) is (20, false), "volume da primeira sessão");

        await first.DisposeAsync();
        await TransportApp.WaitUntilAsync(async () => !await StatusOnlineAsync(app), "agente desconectado");

        await using var second = await ConnectAsync(app, "transport.keepalive.v1", Capability, Volume);
        await TransportApp.WaitUntilAsync(async () => await StatusOnlineAsync(app), "agente de volta");
        (await VolumeOfStatusAsync(app)).Should().BeNull("o 20 era da sessão anterior: o PC pode ter mudado de volume enquanto caiu");

        await AnnounceVolumeAsync(second, 80, false);
        await TransportApp.WaitUntilAsync(async () => await VolumeOfStatusAsync(app) is (80, false), "volume da sessão nova");
    }

    [Fact]
    public async Task Status_OfAnAgentFromBeforeTheV2_HasNoCapabilities()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);

        (await DevicesApp.JsonAsync(response)).GetProperty("capabilities").GetArrayLength().Should().Be(0);
    }

    // ---- comandos ----

    [Fact]
    public async Task Pointer_IsSentToTheAgentWithoutWaitingForItsReply_AndNeverAudited()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        using var response = await PostAsync(app, "pointer", new { dx = 12, dy = -4, scrollY = 120 });
        var command = (await Within(agent.ReceiveAsync()))!.Value;

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.pointer.v1");
        command.GetProperty("target").GetString().Should().Be($"agent:{app.Agent.Slug}");
        var body = command.GetProperty("body");
        (body.GetProperty("dx").GetInt32(), body.GetProperty("dy").GetInt32(), body.GetProperty("scrollY").GetInt32())
            .Should().Be((12, -4, 120));
        body.TryGetProperty("scrollX", out _).Should().BeFalse();

        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("pc_"), Ct)).Should().Be(0);
    }

    [Fact]
    public async Task Pointer_ThatDoesNotMove_IsStillForwardedToTheAgent_AsTheKeepAliveOfAHeldButton()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        using var response = await PostAsync(app, "pointer", new { dx = 0, dy = 0 });
        var command = (await Within(agent.ReceiveAsync()))!.Value;

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.pointer.v1");
        var body = command.GetProperty("body");
        (body.GetProperty("dx").GetInt32(), body.GetProperty("dy").GetInt32()).Should().Be((0, 0));
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("pc_"), Ct)).Should().Be(0);
    }

    [Fact]
    public async Task Pointer_AcceptsTheSequenceButDoesNotForwardItToAnAgentWithoutTheDirectChannel()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        // Um agente anterior tem o esquema fechado e recusaria a mensagem com `seq`: o campo não sai da API.
        using var numbered = await PostAsync(app, "pointer", new { dx = 3, dy = 1, seq = 4821 });
        var body = (await Within(agent.ReceiveAsync()))!.Value.GetProperty("body");

        numbered.StatusCode.Should().Be(HttpStatusCode.NoContent);
        body.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo(["dx", "dy"]);
    }

    [Fact]
    public async Task EveryInput_CarriesItsSequenceToAnAgentThatDeclaresTheDirectChannel()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, "pc.rtc.v1");

        using var pointer = await PostAsync(app, "pointer", new { dx = 3, dy = 1, seq = 11 });
        pointer.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await Within(agent.ReceiveAsync()))!.Value.GetProperty("body").GetProperty("seq").GetInt32().Should().Be(11);

        const string page = "3fa9c10d7be2465a";
        var sent = new (string Path, object Body, string Type)[]
        {
            ("click", new { button = "LEFT", seq = 12, epoch = page }, "pc.click.v1"),
            ("key", new { key = "C", modifiers = Ctrl, seq = 13, epoch = page }, "pc.key.v1"),
            ("key", new { key = "BACKSPACE", repeat = 3, seq = 14, epoch = page }, "pc.key.v2"),
            ("key/release", new { key = "CTRL", seq = 15, epoch = page }, "pc.key.v2"),
            ("text", new { text = "olá", seq = 16, epoch = page }, "pc.text.v1"),
            ("media", new { action = "MUTE", seq = 17, epoch = page }, "pc.media.v1"),
        };
        var expected = 12;
        foreach (var (path, body, type) in sent)
        {
            var posting = PostAsync(app, path, body);
            var command = await AnswerAsync(agent);
            using var response = await Within(posting);

            response.StatusCode.Should().Be(HttpStatusCode.NoContent, path);
            command.GetProperty("type").GetString().Should().Be(type);
            command.GetProperty("body").GetProperty("seq").GetInt32().Should().Be(expected++, path);
            command.GetProperty("body").GetProperty("epoch").GetString().Should().Be(page, path);
        }
    }

    [Fact]
    public async Task EveryInput_WithoutASequence_GoesAsBefore_EvenToAnAgentWithTheDirectChannel()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, "pc.rtc.v1");

        var posting = PostAsync(app, "click", new { button = "LEFT" });
        var command = await AnswerAsync(agent);
        using var response = await Within(posting);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("body").EnumerateObject().Select(p => p.Name).Should().NotContain(["seq", "epoch"]);
    }

    [Fact]
    public async Task EveryInput_DoesNotForwardTheSequenceToAnAgentWithoutTheDirectChannel()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2);

        var posting = PostAsync(app, "text", new { text = "abc", seq = 9, epoch = "3fa9c10d7be2465a" });
        var command = await AnswerAsync(agent);
        using var response = await Within(posting);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("body").EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo(["text"]);
    }

    [Theory]
    [InlineData("click", "{\"button\":\"LEFT\",\"seq\":-1}")]
    [InlineData("key", "{\"key\":\"C\",\"seq\":-1}")]
    [InlineData("key/release", "{\"key\":\"CTRL\",\"seq\":-1}")]
    [InlineData("text", "{\"text\":\"a\",\"seq\":-1}")]
    [InlineData("media", "{\"action\":\"MUTE\",\"seq\":-1}")]
    [InlineData("click", "{\"button\":\"LEFT\",\"epoch\":\"ZZ-nao-e-hex\"}")]
    [InlineData("key", "{\"key\":\"C\",\"seq\":1,\"epoch\":\"3FA9C10D7BE2465A\"}")]
    [InlineData("key/release", "{\"key\":\"CTRL\",\"epoch\":\"3fa9c10d7be2465\"}")]
    [InlineData("text", "{\"text\":\"a\",\"epoch\":\"3fa9c10d7be2465a0\"}")]
    [InlineData("media", "{\"action\":\"MUTE\",\"epoch\":\"\"}")]
    public async Task AnInput_WithANegativeSequenceOrAMalformedEpoch_Returns400(string path, string json)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, "pc.rtc.v1");

        using var response = await PostAsync(app, path, JsonNode.Parse(json));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Pointer_ManyRequestsAtOnce_AllReachTheAgent()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        var responses = await Task.WhenAll(Enumerable.Range(1, 20)
            .Select(i => PostAsync(app, "pointer", new { dx = i, dy = 0, seq = i })));
        var received = new List<int>();
        for (var i = 0; i < 20; i++)
        {
            received.Add((await Within(agent.ReceiveAsync()))!.Value.GetProperty("body").GetProperty("dx").GetInt32());
        }

        responses.Should().OnlyContain(r => r.StatusCode == HttpStatusCode.NoContent);
        received.Should().BeEquivalentTo(Enumerable.Range(1, 20));
        foreach (var response in responses)
        {
            response.Dispose();
        }
    }

    [Fact]
    public async Task PointerLimit_AllowsTwoDevicesOfTheSameAccountDrivingAtFullRate()
    {
        await using var app = await TransportApp.StartAsync(postgres);

        // Dois aparelhos a ~31 pedidos por segundo cada somam ~3 700 por minuto: o teto precisa passar disso com folga.
        var policy = app.App.Services.GetRequiredService<IOptionsMonitor<RateLimitPolicyOptions>>().Get(RateLimitPolicies.PcPointer);

        policy.Permitted.Should().BeGreaterThanOrEqualTo(6000);
        policy.WindowSeconds.Should().Be(60);
        policy.Partition.Should().Be("user");
    }

    [Fact]
    public async Task Pointer_AfterTheAgentIsRevoked_IsNeverDelivered_EvenWithTheCacheWarm()
    {
        var outbox = new OutboxClaimBarrier();
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions { CommandInterceptor = outbox });
        await using var agent = await ConnectPcAsync(app);
        await app.App.WaitForOutboxAsync(expectedProcessed: 1);
        using var warm = await PostAsync(app, "pointer", new { dx = 1, dy = 1 });
        (await Within(agent.ReceiveAsync()))!.Value.GetProperty("type").GetString().Should().Be("pc.pointer.v1");
        warm.StatusCode.Should().Be(HttpStatusCode.NoContent);

        // A sessão é fechada pelo próprio pedido de revogação, antes do evento: o evento só é tratado depois que a barreira
        // solta. Com ele travado, a sessão já caiu (e o cache ainda está quente); depois de solto, o cache é esquecido.
        outbox.Arm();
        using var revoke = await app.App.RevokeRawAsync(app.Login, app.Agent.Id, "teste");
        revoke.StatusCode.Should().Be(HttpStatusCode.OK);
        await outbox.WaitForClaimAsync(Ct);

        // Com o evento ainda travado (o cache segue quente), um movimento não pode ser entregue nem dado como enviado: a
        // sessão já caiu, e é isso que o barra.
        using var whileBlocked = await PostAsync(app, "pointer", new { dx = 3, dy = 3 });
        whileBlocked.StatusCode.Should().NotBe(HttpStatusCode.NoContent);

        // Nada chegou ao agente depois da revogação: só o fechamento da sessão, sem nenhuma mensagem de movimento.
        var leftovers = new List<string>();
        while (await agent.ReceiveAsync() is { } message)
        {
            leftovers.Add(message.GetProperty("type").GetString()!);
        }

        leftovers.Should().NotContain("pc.pointer.v1");
        agent.Closed!.Description.Should().Be("revoked");

        outbox.Release();
        await app.App.WaitForOutboxAsync(expectedProcessed: 2);

        // O evento de revogação foi tratado: o invalidador esqueceu o cache, então o resolvedor lê o banco e não acha o
        // agente. Sem a invalidação a resposta seria "desconectado" (a lista guardada ainda o traria), e não "nenhum PC".
        using var after = await PostAsync(app, "pointer", new { dx = 2, dy = 2 });

        after.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(after)).GetProperty("type").GetString().Should().EndWith("/pc-unavailable");
    }

    [Theory]
    [InlineData("{\"dx\":2001,\"dy\":0}")]
    [InlineData("{\"dx\":1,\"dy\":1,\"seq\":-1}")]
    [InlineData("{\"dx\":0,\"dy\":-2001}")]
    [InlineData("{\"dx\":1}")]
    [InlineData("{\"dx\":1,\"dy\":1,\"scrollY\":1201}")]
    [InlineData("{\"dx\":1.5,\"dy\":1}")]
    public async Task Pointer_OutsideTheContractLimits_Returns400(string json)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        using var response = await PostAsync(app, "pointer", JsonNode.Parse(json));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Click_Key_Text_Media_AreEachOneCommandAndTheAgentReplyDecidesTheAnswer()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        var click = PostAsync(app, "click", new { button = "RIGHT" });
        var clickCommand = await AnswerAsync(agent);
        using var clicked = await Within(click);

        var key = PostAsync(app, "key", new { key = "C", modifiers = Ctrl });
        var keyCommand = await AnswerAsync(agent);
        using var pressed = await Within(key);

        var text = PostAsync(app, "text", new { text = "olá, mundo" });
        var textCommand = await AnswerAsync(agent);
        using var typed = await Within(text);

        var media = PostAsync(app, "media", new { action = "VOLUME_UP", steps = 3 });
        var mediaCommand = await AnswerAsync(agent);
        using var played = await Within(media);

        new[] { clicked, pressed, typed, played }.Should().OnlyContain(r => r.StatusCode == HttpStatusCode.NoContent);
        clickCommand.GetProperty("type").GetString().Should().Be("pc.click.v1");
        clickCommand.GetProperty("body").GetProperty("button").GetString().Should().Be("RIGHT");
        keyCommand.GetProperty("body").GetProperty("key").GetString().Should().Be("C");
        keyCommand.GetProperty("body").GetProperty("modifiers")[0].GetString().Should().Be("CTRL");
        textCommand.GetProperty("body").GetProperty("text").GetString().Should().Be("olá, mundo");
        mediaCommand.GetProperty("body").GetProperty("steps").GetInt32().Should().Be(3);
    }

    [Fact]
    public async Task Key_ThatFitsTheV1_GoesAsV1_EvenToAnAgentThatKnowsTheV2()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2);

        var http = PostAsync(app, "key", new { key = "C", modifiers = Ctrl, repeat = 1, action = "PRESS" });
        var command = await AnswerAsync(agent);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.key.v1");
        SameJson(command.GetProperty("body"), "{\"key\":\"C\",\"modifiers\":[\"CTRL\"]}");
    }

    [Fact]
    public async Task Key_ThatNeedsTheV2_GoesAsV2_ToAnAgentThatDeclaredIt()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2);

        var repeated = PostAsync(app, "key", new { key = "BACKSPACE", repeat = 12 });
        var repeatedCommand = await AnswerAsync(agent);
        using var repeatedResponse = await Within(repeated);

        var held = PostAsync(app, "key", new { key = "ALT", action = "DOWN" });
        var heldCommand = await AnswerAsync(agent);
        using var heldResponse = await Within(held);

        var digit = PostAsync(app, "key", new { key = "D0", modifiers = Ctrl });
        var digitCommand = await AnswerAsync(agent);
        using var digitResponse = await Within(digit);

        new[] { repeatedResponse, heldResponse, digitResponse }.Should().OnlyContain(r => r.StatusCode == HttpStatusCode.NoContent);
        repeatedCommand.GetProperty("type").GetString().Should().Be("pc.key.v2");
        SameJson(repeatedCommand.GetProperty("body"), "{\"key\":\"BACKSPACE\",\"repeat\":12}");
        heldCommand.GetProperty("type").GetString().Should().Be("pc.key.v2");
        SameJson(heldCommand.GetProperty("body"), "{\"key\":\"ALT\",\"action\":\"DOWN\"}");
        SameJson(digitCommand.GetProperty("body"), "{\"key\":\"D0\",\"modifiers\":[\"CTRL\"]}");
    }

    [Theory]
    [InlineData("{\"key\":\"BACKSPACE\",\"repeat\":5}")]
    [InlineData("{\"key\":\"ALT\",\"action\":\"DOWN\"}")]
    [InlineData("{\"key\":\"PRINT_SCREEN\"}")]
    [InlineData("{\"key\":\"D1\"}")]
    public async Task Key_ThatNeedsTheV2_Returns409KeyUnsupported_ForAnOlderAgent_AndNothingIsSent(string json)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));

        using var response = await PostAsync(app, "key", JsonNode.Parse(json));

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-key-unsupported");

        // O agente antigo segue servido pela v1: a primeira coisa que ele recebe é a próxima tecla, e não a recusada.
        var next = PostAsync(app, "key", new { key = "ENTER" });
        var command = await AnswerAsync(agent);
        using var nextResponse = await Within(next);
        nextResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.key.v1");
    }

    [Fact]
    public async Task Key_ThatNeedsTheV2_JustAfterTheHelloWithoutIt_AsksToTryAgain_NotToUpdateTheAgent()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        // O agente novo manda um segundo `hello` com a capacidade assim que a API a lista: nos primeiros segundos a falta dela
        // não quer dizer agente antigo.
        using var early = await PostAsync(app, "key", new { key = "BACKSPACE", repeat = 5 });

        early.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        (await DevicesApp.JsonAsync(early)).GetProperty("type").GetString().Should().EndWith("/agent-reconnecting");

        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));
        using var late = await PostAsync(app, "key", new { key = "BACKSPACE", repeat = 5 });
        late.StatusCode.Should().Be(HttpStatusCode.Conflict);
    }

    [Fact]
    public async Task Key_ThatNeedsTheV2_NeverUsesTheCapabilitiesOfAPreviousHello_WhileTheAgentIsOnlyExpectedBack()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2);
        await agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "queda registrada");
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));
        // A presença o dá como esperado de volta, com as capacidades do `hello` de antes (que podem não ser as de agora).
        var presence = app.App.Services.GetRequiredService<UniOver.Modules.Devices.Ports.IPresenceStore>();
        presence.MarkExpectedBack(app.Agent.Slug, app.App.Time.GetUtcNow(), "0.1.0+3f2a9c1d4e5b");
        app.Presence.Get(app.Agent.Slug)!.Capabilities.Should().Contain(KeyV2, "é o que a presença guardou");

        using var v2 = await PostAsync(app, "key", new { key = "BACKSPACE", repeat = 5 });
        using var status = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);

        v2.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        (await DevicesApp.JsonAsync(v2)).GetProperty("type").GetString().Should().EndWith("/agent-reconnecting");
        (await DevicesApp.JsonAsync(status)).GetProperty("capabilities").GetArrayLength().Should().Be(0, "capacidade de outra sessão não vale");
    }

    [Fact]
    public async Task Key_Repeat_MustBeAJsonInteger_NotText()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2);

        using var asText = await PostAsync(app, "key", JsonNode.Parse("{\"key\":\"BACKSPACE\",\"repeat\":\"5\"}"));
        using var asFraction = await PostAsync(app, "key", JsonNode.Parse("{\"key\":\"BACKSPACE\",\"repeat\":5.5}"));

        asText.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        asFraction.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Key_Repeat_CountsEveryPress_AgainstAPerAccountBudget_AndReleasingIsNeverCharged()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));

        // Cada pedido aperta 50 vezes: 120 pedidos são 6000 apertos, o teto do minuto; o 121º passa do teto.
        var budget = app.App.Services.GetRequiredService<PcKeyBudget>();
        budget.TryTake(await UserIdAsync(app), PcKeyBudget.PressesPerMinute - 50).Should().BeTrue();

        var within = PostAsync(app, "key", new { key = "BACKSPACE", repeat = 50 });
        await AnswerAsync(agent);
        using var okResponse = await Within(within);
        using var over = await PostAsync(app, "key", new { key = "BACKSPACE", repeat = 2 });

        okResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);
        over.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);

        // Soltar um modificador segurado nunca entra na conta, nem pela rota própria nem como `action: UP`.
        var release = PostAsync(app, "key/release", new { key = "ALT" });
        var releaseCommand = await AnswerAsync(agent);
        using var released = await Within(release);
        var up = PostAsync(app, "key", new { key = "ALT", action = "UP" });
        await AnswerAsync(agent);
        using var upResponse = await Within(up);

        released.StatusCode.Should().Be(HttpStatusCode.NoContent);
        upResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);
        releaseCommand.GetProperty("type").GetString().Should().Be("pc.key.v2");
        SameJson(releaseCommand.GetProperty("body"), "{\"key\":\"ALT\",\"action\":\"UP\"}");
    }

    [Fact]
    public async Task Key_Budget_IsOnlyChargedForWhatWasSent_AndRefundedOnA409Or503()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var agent = await ConnectPcAsync(app); // agente sem a v2
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));
        var budget = app.App.Services.GetRequiredService<PcKeyBudget>();
        var user = await UserIdAsync(app);

        // 409 (agente antigo): nada saiu, o gasto volta; muitas recusas seguidas nunca esgotam o teto.
        for (var i = 0; i < 130; i++)
        {
            using var refused = await PostAsync(app, "key", new { key = "BACKSPACE", repeat = 50 });
            refused.StatusCode.Should().Be(HttpStatusCode.Conflict);
        }

        await agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "queda registrada");
        for (var i = 0; i < 130; i++)
        {
            using var offline = await PostAsync(app, "key", new { key = "BACKSPACE", repeat = 50 });
            offline.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        }

        budget.TryTake(user, PcKeyBudget.PressesPerMinute).Should().BeTrue("nenhum aperto saiu: o teto está inteiro");
    }

    [Fact]
    public async Task Text_ThatFitsTheV1_GoesAsV1_EvenToAnAgentThatKnowsTheV2()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, TextV2);

        var http = PostAsync(app, "text", new { text = "olá", erase = 0 });
        var command = await AnswerAsync(agent);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.text.v1");
        SameJson(command.GetProperty("body"), "{\"text\":\"olá\"}");
    }

    [Fact]
    public async Task Text_ThatErasesOrPressesAKey_GoesAsV2_ToAnAgentThatDeclaredIt()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, TextV2);

        var edit = PostAsync(app, "text", new { erase = 4, text = "olá", key = "ENTER" });
        var editCommand = await AnswerAsync(agent);
        using var editResponse = await Within(edit);
        var eraseOnly = PostAsync(app, "text", new { erase = 12 });
        var eraseCommand = await AnswerAsync(agent);
        using var eraseResponse = await Within(eraseOnly);
        var keyOnly = PostAsync(app, "text", new { key = "TAB" });
        var keyCommand = await AnswerAsync(agent);
        using var keyResponse = await Within(keyOnly);

        new[] { editResponse, eraseResponse, keyResponse }.Should().OnlyContain(r => r.StatusCode == HttpStatusCode.NoContent);
        editCommand.GetProperty("type").GetString().Should().Be("pc.text.v2");
        SameJson(editCommand.GetProperty("body"), "{\"erase\":4,\"text\":\"olá\",\"key\":\"ENTER\"}");
        SameJson(eraseCommand.GetProperty("body"), "{\"erase\":12}");
        SameJson(keyCommand.GetProperty("body"), "{\"key\":\"TAB\"}");
    }

    [Fact]
    public async Task Text_WithLinesAndTabs_GoesAsV3_ToAnAgentThatDeclaredIt()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, TextV2, "pc.text.v3");

        // O texto colado com várias linhas vai inteiro, com as quebras e as tabulações no lugar.
        var pasted = PostAsync(app, "text", new { erase = 1, text = "- item\n\tdetalhe\n" });
        var command = await AnswerAsync(agent);
        using var response = await Within(pasted);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.text.v3");
        SameJson(command.GetProperty("body"), "{\"erase\":1,\"text\":\"- item\\n\\tdetalhe\\n\"}");

        // CR continua proibido: o app troca CRLF por LF antes de mandar.
        using var invalid = await PostAsync(app, "text", new { text = "a\r\nb" });
        invalid.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Theory]
    [InlineData("{\"erase\":3,\"text\":\"a\"}")]
    [InlineData("{\"text\":\"a\",\"key\":\"ENTER\"}")]
    [InlineData("{\"erase\":1}")]
    // Quebra de linha no texto só vai pela v3: o agente sem ela recebe a recusa, e o app manda a quebra como tecla.
    [InlineData("{\"text\":\"a\\nb\"}")]
    public async Task Text_ThatNeedsTheV2_Returns409Unsupported_ForAnOlderAgent_AndNothingIsSent(string json)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));

        using var response = await PostAsync(app, "text", JsonNode.Parse(json));

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-key-unsupported");

        // O agente anterior à v2 segue servido pela v1: a primeira coisa que ele recebe é o próximo texto, e não o recusado.
        var next = PostAsync(app, "text", new { text = "ok" });
        var command = await AnswerAsync(agent);
        using var nextResponse = await Within(next);
        nextResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.text.v1");
    }

    [Fact]
    public async Task Text_Erase_CountsEveryBackspaceAgainstTheKeyBudget_AndIsRefundedWhenNothingWasSent()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, TextV2);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));
        var budget = app.App.Services.GetRequiredService<PcKeyBudget>();
        var user = await UserIdAsync(app);
        budget.TryTake(user, PcKeyBudget.PressesPerMinute - 201).Should().BeTrue();

        // 200 Backspaces e a tecla do fim são 201 apertos: cabem exatamente; o seguinte passa do teto.
        var within = PostAsync(app, "text", new { erase = 200, key = "ENTER" });
        await AnswerAsync(agent);
        using var okResponse = await Within(within);
        using var over = await PostAsync(app, "text", new { erase = 1 });
        // O texto puro nunca paga: segue passando mesmo com o teto cheio.
        var plain = PostAsync(app, "text", new { text = "abc" });
        await AnswerAsync(agent);
        using var plainResponse = await Within(plain);

        okResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);
        over.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
        plainResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);
    }

    [Fact]
    public async Task Text_Erase_IsRefunded_OnA409OrA503_BecauseNothingWasSent()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var agent = await ConnectPcAsync(app); // agente sem a v2
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));
        var budget = app.App.Services.GetRequiredService<PcKeyBudget>();
        var user = await UserIdAsync(app);

        for (var i = 0; i < 60; i++)
        {
            using var refused = await PostAsync(app, "text", new { erase = 200 });
            refused.StatusCode.Should().Be(HttpStatusCode.Conflict);
        }

        await agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "queda registrada");
        for (var i = 0; i < 60; i++)
        {
            using var offline = await PostAsync(app, "text", new { erase = 200 });
            offline.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        }

        budget.TryTake(user, PcKeyBudget.PressesPerMinute).Should().BeTrue("nenhum aperto saiu: o teto está inteiro");
    }

    [Fact]
    public async Task Click_ThatFitsTheV1_GoesAsV1_EvenToAnAgentThatKnowsTheV2()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, ClickV2);

        var http = PostAsync(app, "click", new { button = "LEFT", action = "DOUBLE", modifiers = Array.Empty<string>(), gapMs = 0 });
        var command = await AnswerAsync(agent);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.click.v1");
        SameJson(command.GetProperty("body"), "{\"button\":\"LEFT\",\"action\":\"DOUBLE\"}");
    }

    [Fact]
    public async Task Click_WithModifiersOrAGap_GoesAsV2_ToAnAgentThatDeclaredIt()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, ClickV2);

        var withModifiers = PostAsync(app, "click", new { button = "LEFT", modifiers = CtrlShift });
        var modifiersCommand = await AnswerAsync(agent);
        using var modifiersResponse = await Within(withModifiers);
        var withGap = PostAsync(app, "click", new { button = "LEFT", gapMs = 140 });
        var gapCommand = await AnswerAsync(agent);
        using var gapResponse = await Within(withGap);

        new[] { modifiersResponse, gapResponse }.Should().OnlyContain(r => r.StatusCode == HttpStatusCode.NoContent);
        modifiersCommand.GetProperty("type").GetString().Should().Be("pc.click.v2");
        SameJson(modifiersCommand.GetProperty("body"), "{\"button\":\"LEFT\",\"modifiers\":[\"CTRL\",\"SHIFT\"]}");
        SameJson(gapCommand.GetProperty("body"), "{\"button\":\"LEFT\",\"gapMs\":140}");
    }

    [Theory]
    [InlineData("{\"button\":\"LEFT\",\"modifiers\":[\"CTRL\"]}")]
    [InlineData("{\"button\":\"LEFT\",\"gapMs\":120}")]
    public async Task Click_ThatNeedsTheV2_Returns409Unsupported_ForAnOlderAgent_AndNothingIsSent(string json)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));

        using var response = await PostAsync(app, "click", JsonNode.Parse(json));

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-key-unsupported");

        var next = PostAsync(app, "click", new { button = "LEFT" });
        var command = await AnswerAsync(agent);
        using var nextResponse = await Within(next);
        nextResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.click.v1");
    }

    [Fact]
    public async Task Zoom_GoesAsItsOwnMessage_ToAnAgentThatDeclaredIt()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, Zoom);

        var posting = PostAsync(app, "zoom", new { steps = -3 });
        var command = await AnswerAsync(agent);
        using var response = await Within(posting);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.pointer.zoom.v1");
        SameJson(command.GetProperty("body"), "{\"steps\":-3}");
    }

    [Fact]
    public async Task Volume_GoesAsItsOwnMessage_ToAnAgentThatDeclaredIt_WithOnlyWhatWasAsked()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, Volume);

        var level = PostAsync(app, "volume", new { level = 35 });
        var levelCommand = await AnswerAsync(agent);
        using var levelResponse = await Within(level);
        var both = PostAsync(app, "volume", new { level = 0, muted = true });
        var bothCommand = await AnswerAsync(agent);
        using var bothResponse = await Within(both);

        new[] { levelResponse, bothResponse }.Should().OnlyContain(r => r.StatusCode == HttpStatusCode.NoContent);
        levelCommand.GetProperty("type").GetString().Should().Be("pc.volume.v1");
        SameJson(levelCommand.GetProperty("body"), "{\"level\":35}");
        SameJson(bothCommand.GetProperty("body"), "{\"level\":0,\"muted\":true}");
    }

    [Theory]
    [InlineData("zoom", "{\"steps\":2}")]
    [InlineData("volume", "{\"level\":20}")]
    [InlineData("volume", "{\"muted\":true}")]
    public async Task ZoomAndVolume_Return409Unsupported_ForAnAgentThatDidNotDeclareThem_AndNothingIsSent(string path, string json)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        // O agente declara só o que tinha antes: o esquema fechado dele recusaria a mensagem nova, e o toque ficaria morto.
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, TextV2, ClickV2);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));

        using var response = await PostAsync(app, path, JsonNode.Parse(json));

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-key-unsupported");

        // Nada chegou ao agente: o próximo comando que ele recebe é o de uma tecla comum.
        var next = PostAsync(app, "key", new { key = "A" });
        var command = await AnswerAsync(agent);
        using var nextResponse = await Within(next);
        nextResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.key.v1");
    }

    [Theory]
    [InlineData("zoom", "{\"steps\":2}")]
    [InlineData("volume", "{\"level\":20}")]
    public async Task ZoomAndVolume_JustAfterTheHelloWithoutThem_AskToTryAgain_NotToUpdateTheAgent(string path, string json)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2);

        using var response = await PostAsync(app, path, JsonNode.Parse(json));

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/agent-reconnecting");
    }

    [Fact]
    public async Task ZoomAndVolume_CarryTheirSequenceAndEpoch_OnlyToAnAgentThatDeclaresTheDirectChannel()
    {
        const string page = "3fa9c10d7be2465a";
        await using (var app = await TransportApp.StartAsync(postgres))
        {
            await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, Zoom, Volume, "pc.rtc.v1");
            var sent = new (string Path, object Body, string Type)[]
            {
                ("zoom", new { steps = 2, seq = 41, epoch = page }, "pc.pointer.zoom.v1"),
                ("volume", new { level = 12, seq = 42, epoch = page }, "pc.volume.v1"),
            };
            var expected = 41;
            foreach (var (path, body, type) in sent)
            {
                var posting = PostAsync(app, path, body);
                var command = await AnswerAsync(agent);
                using var response = await Within(posting);

                response.StatusCode.Should().Be(HttpStatusCode.NoContent, path);
                command.GetProperty("type").GetString().Should().Be(type);
                command.GetProperty("body").GetProperty("seq").GetInt32().Should().Be(expected++, path);
                command.GetProperty("body").GetProperty("epoch").GetString().Should().Be(page, path);
            }
        }

        await using var older = await TransportApp.StartAsync(postgres);
        await using var withoutDirect = await ConnectAsync(older, "transport.keepalive.v1", Capability, Zoom, Volume);
        var zoom = PostAsync(older, "zoom", new { steps = 1, seq = 9, epoch = page });
        var zoomCommand = await AnswerAsync(withoutDirect);
        using var zoomResponse = await Within(zoom);
        zoomResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);
        zoomCommand.GetProperty("body").EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo(["steps"]);
    }

    [Theory]
    [InlineData("zoom", "{}")]
    [InlineData("zoom", "{\"steps\":0}")]
    [InlineData("zoom", "{\"steps\":13}")]
    [InlineData("zoom", "{\"steps\":-13}")]
    [InlineData("zoom", "{\"steps\":\"2\"}")]
    [InlineData("zoom", "{\"steps\":1.5}")]
    [InlineData("zoom", "{\"steps\":1,\"seq\":-1}")]
    [InlineData("zoom", "{\"steps\":1,\"seq\":\"7\"}")]
    [InlineData("zoom", "{\"steps\":1,\"seq\":7.5}")]
    [InlineData("zoom", "{\"steps\":1,\"epoch\":\"nao-e-hex\"}")]
    [InlineData("volume", "{}")]
    [InlineData("volume", "{\"level\":101}")]
    [InlineData("volume", "{\"level\":-1}")]
    [InlineData("volume", "{\"level\":\"20\"}")]
    [InlineData("volume", "{\"level\":40.5}")]
    [InlineData("volume", "{\"level\":10,\"seq\":-1}")]
    [InlineData("volume", "{\"level\":10,\"seq\":\"7\"}")]
    [InlineData("volume", "{\"level\":10,\"seq\":7.5}")]
    [InlineData("volume", "{\"muted\":true,\"epoch\":\"3FA9C10D7BE2465A\"}")]
    public async Task AZoomOrVolumeBodyOutsideTheContract_Returns400_AndAsksTheAgentNothing(string path, string json)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, Zoom, Volume, "pc.rtc.v1");

        using var response = await PostAsync(app, path, JsonNode.Parse(json));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task ZoomAndVolume_ToAnOfflineAgent_StillAnswerOffline_NotUnsupported()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, Zoom, Volume);
        await agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(async () => !await StatusOnlineAsync(app), "agente desconectado");

        using var zoom = await PostAsync(app, "zoom", new { steps = 1 });
        using var volume = await PostAsync(app, "volume", new { level = 10 });

        zoom.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        volume.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
    }

    [Fact]
    public async Task TheV2Inputs_CarryTheirSequenceAndEpoch_ToAnAgentThatDeclaresTheDirectChannel()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, TextV2, ClickV2, "pc.rtc.v1");

        const string page = "3fa9c10d7be2465a";
        var sent = new (string Path, object Body, string Type)[]
        {
            ("click", new { button = "LEFT", modifiers = Ctrl, gapMs = 100, seq = 31, epoch = page }, "pc.click.v2"),
            ("text", new { erase = 2, text = "ab", key = "ENTER", seq = 32, epoch = page }, "pc.text.v2"),
        };
        var expected = 31;
        foreach (var (path, body, type) in sent)
        {
            var posting = PostAsync(app, path, body);
            var command = await AnswerAsync(agent);
            using var response = await Within(posting);

            response.StatusCode.Should().Be(HttpStatusCode.NoContent, path);
            command.GetProperty("type").GetString().Should().Be(type);
            command.GetProperty("body").GetProperty("seq").GetInt32().Should().Be(expected++, path);
            command.GetProperty("body").GetProperty("epoch").GetString().Should().Be(page, path);
        }
    }

    [Theory]
    [InlineData("click", "{\"button\":\"LEFT\",\"modifiers\":[\"CTRL\",\"CTRL\"]}")]
    [InlineData("click", "{\"button\":\"LEFT\",\"modifiers\":[\"META\"]}")]
    [InlineData("click", "{\"button\":\"LEFT\",\"modifiers\":[\"WIN\"]}")]
    [InlineData("click", "{\"button\":\"LEFT\",\"gapMs\":401}")]
    [InlineData("click", "{\"button\":\"LEFT\",\"gapMs\":-1}")]
    [InlineData("click", "{\"button\":\"LEFT\",\"gapMs\":\"120\"}")]
    [InlineData("click", "{\"button\":\"LEFT\",\"action\":\"DOWN\",\"modifiers\":[\"CTRL\"]}")]
    [InlineData("click", "{\"button\":\"LEFT\",\"action\":\"UP\",\"gapMs\":50}")]
    [InlineData("text", "{\"erase\":201}")]
    [InlineData("text", "{\"erase\":-1,\"text\":\"a\"}")]
    [InlineData("text", "{\"erase\":\"3\"}")]
    [InlineData("text", "{\"text\":\"a\",\"key\":\"ESCAPE\"}")]
    [InlineData("text", "{\"erase\":0}")]
    [InlineData("text", "{\"erase\":2,\"text\":\"a\\rb\"}")]
    public async Task AV2BodyOutsideTheContract_Returns400_AndAsksTheAgentNothing(string path, string json)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, TextV2, ClickV2);

        using var response = await PostAsync(app, path, JsonNode.Parse(json));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Key_Settle_CountsFromTheFirstHelloOfTheConnection_NotFromEveryReHello()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));

        // O agente repete o `hello` (a capacidade nova só vem depois da API listá-la): isso não reabre a espera.
        await agent.SendHelloAsync("0.1.0+3f2a9c1d4e5b", "transport.keepalive.v1", Capability);
        await TransportApp.WaitUntilAsync(
            () => app.Presence.Get(app.Agent.Slug)?.LastMessageAt >= app.App.Time.GetUtcNow(), "segundo hello processado");

        using var response = await PostAsync(app, "key", new { key = "BACKSPACE", repeat = 5 });

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
    }

    private static async Task<Guid> UserIdAsync(TransportApp app)
    {
        await using var db = app.App.Db();
        return await db.Agents.Where(a => a.Slug == app.Agent.Slug).Select(a => a.PairedBy).SingleAsync(Ct);
    }

    [Theory]
    [InlineData("{\"key\":\"A\"}")]
    [InlineData("{\"key\":\"TAB\"}")]
    [InlineData("{}")]
    public async Task KeyRelease_OnlyReleasesAModifier(string json)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2);

        using var response = await PostAsync(app, "key/release", JsonNode.Parse(json));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task KeyRelease_ToAnOlderAgent_IsRefusedLikeAnyV2Key()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));

        using var response = await PostAsync(app, "key/release", new { key = "ALT" });

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
    }

    [Fact]
    public async Task Key_ThatNeedsTheV2_ToAnOfflineAgent_StillAnswersOfflineNotUnsupported()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var agent = await ConnectPcAsync(app);
        await agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "queda registrada");

        using var response = await PostAsync(app, "key", new { key = "BACKSPACE", repeat = 5 });

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
    }

    [Theory]
    [InlineData("click", "{\"button\":\"BACK\"}")]
    [InlineData("click", "{\"button\":\"LEFT\",\"action\":\"TRIPLE\"}")]
    [InlineData("key", "{\"key\":\"F13\"}")]
    [InlineData("key", "{\"key\":\"BACKSPACE\",\"repeat\":0}")]
    [InlineData("key", "{\"key\":\"BACKSPACE\",\"repeat\":51}")]
    [InlineData("key", "{\"key\":\"ALT\",\"action\":\"HOLD\"}")]
    [InlineData("key", "{\"key\":\"A\",\"action\":\"DOWN\"}")]
    [InlineData("key", "{\"key\":\"ALT\",\"action\":\"DOWN\",\"modifiers\":[\"SHIFT\"]}")]
    [InlineData("key", "{\"key\":\"C\",\"modifiers\":[\"CTRL\",\"CTRL\"]}")]
    [InlineData("key", "{\"key\":\"C\",\"modifiers\":[\"META\"]}")]
    [InlineData("text", "{\"text\":\"\"}")]
    [InlineData("text", "{\"text\":\"linha1\\rlinha2\"}")]
    [InlineData("media", "{\"action\":\"EJECT\"}")]
    [InlineData("media", "{\"action\":\"VOLUME_UP\",\"steps\":11}")]
    [InlineData("power", "{\"action\":\"REBOOT\"}")]
    [InlineData("power", "{\"action\":\"restart\",\"confirm\":true}")]
    public async Task ABodyOutsideTheClosedLists_Returns400_AndAsksTheAgentNothing(string path, string json)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        using var response = await PostAsync(app, path, JsonNode.Parse(json));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Text_LongerThanTheContract_Returns400()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        using var response = await PostAsync(app, "text", new { text = new string('x', 201) });

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task AFailureOfTheAgent_Returns502_WithOnlyItsStableCode()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        var http = PostAsync(app, "key", new { key = "ENTER" });
        await AnswerAsync(agent, Failed("failed"));
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        var body = await DevicesApp.JsonAsync(response);
        body.GetProperty("agentError").GetString().Should().Be("failed");
        body.GetRawText().Should().NotContain("texto livre do agente");
    }

    // ---- programa na frente (`target`) ----

    private const string TargetCapability = "pc.target.v1";

    [Fact]
    public async Task KeyAndText_CarryTheProgramThatMustBeInFront_ToAnAgentThatDeclaredIt()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, TargetCapability);

        var key = PostAsync(app, "key", new { key = "W", modifiers = Ctrl, target = "browser" });
        var keyCommand = await AnswerAsync(agent);
        using var keyResponse = await Within(key);

        var text = PostAsync(app, "text", new { text = "+", target = "vlc" });
        var textCommand = await AnswerAsync(agent);
        using var textResponse = await Within(text);

        keyResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);
        textResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);
        keyCommand.GetProperty("type").GetString().Should().Be("pc.key.v1");
        SameJson(keyCommand.GetProperty("body"), "{\"key\":\"W\",\"modifiers\":[\"CTRL\"],\"target\":\"browser\"}");
        SameJson(textCommand.GetProperty("body"), "{\"text\":\"+\",\"target\":\"vlc\"}");
    }

    [Fact]
    public async Task AKeyWithAProgram_ToAnAgentThatDoesNotCheckTheWindow_Returns409_AndNothingIsSent()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));

        using var response = await PostAsync(app, "key", new { key = "W", modifiers = Ctrl, target = "browser" });

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-key-unsupported");
        // O que chega depois é a próxima tecla, sem programa: a recusada nunca saiu sem a proteção.
        var next = PostAsync(app, "key", new { key = "ENTER" });
        var command = await AnswerAsync(agent);
        using var nextResponse = await Within(next);
        nextResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);
        SameJson(command.GetProperty("body"), "{\"key\":\"ENTER\"}");
    }

    [Theory]
    [InlineData("key", "{\"key\":\"W\",\"modifiers\":[\"CTRL\"],\"target\":\"youtube\"}")]
    [InlineData("text", "{\"text\":\"+\",\"target\":\"\"}")]
    public async Task AProgramOutsideTheList_Returns400_AndAsksTheAgentNothing(string path, string json)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, TargetCapability);

        using var response = await PostAsync(app, path, JsonNode.Parse(json));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await DevicesApp.JsonAsync(response)).GetProperty("errors").TryGetProperty("target", out _).Should().BeTrue();
    }

    [Fact]
    public async Task TheAgentRefusingBecauseAnotherProgramIsInFront_Returns502_WithItsCode()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, TargetCapability);

        var http = PostAsync(app, "key", new { key = "K", target = "browser" });
        await AnswerAsync(agent, Failed("app_not_in_front"));
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        (await DevicesApp.JsonAsync(response)).GetProperty("agentError").GetString().Should().Be("app_not_in_front");
    }

    // ---- operação e aparelho (envelope) ----

    private const string OperationCapability = "pc.op.v1";
    private const string DeviceCapability = "pc.device.v1";

    [Fact]
    public async Task ACommandCarriesTheOperationOfTheRequestAndTheDevice_ToAnAgentThatDeclaresThem()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, OperationCapability, DeviceCapability);

        var http = PostAsync(
            app, "key", new { key = "ENTER" }, operationId: "0192f1e47b3a7c2e",
            userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1");
        var command = await AnswerAsync(agent);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("operationId").GetString().Should().Be("0192f1e47b3a7c2e");
        command.GetProperty("deviceName").GetString().Should().Be("iPhone (Safari)");
        command.GetProperty("deviceId").GetString().Should().MatchRegex("^[0-9a-f]{32}$");
        command.GetRawText().Should().NotContain("Mozilla");
    }

    [Fact]
    public async Task WithoutAValidOperationHeader_TheApiMakesUpTheCode_AndNeverRepeatsTheText()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, OperationCapability);

        var http = PostAsync(app, "key", new { key = "ENTER" }, operationId: "tecla A agora");
        var command = await AnswerAsync(agent);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("operationId").GetString().Should().MatchRegex("^[0-9a-f]{16}$");
        command.TryGetProperty("deviceId", out _).Should().BeFalse("o agente não declarou a aprovação de aparelho");
    }

    [Fact]
    public async Task AnOlderAgentGetsAnEnvelopeWithoutTheNewFields()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        var http = PostAsync(app, "key", new { key = "ENTER" }, operationId: "0192f1e47b3a7c2e");
        var command = await AnswerAsync(agent);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.EnumerateObject().Select(p => p.Name).Should().NotContain(["operationId", "deviceId", "deviceName"]);
    }

    [Fact]
    public async Task ThePointer_CarriesTheDeviceButNeverAnOperation()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, OperationCapability, DeviceCapability);

        using var response = await PostAsync(app, "pointer", new { dx = 3, dy = 1 }, operationId: "0192f1e47b3a7c2e");
        var envelope = (await Within(agent.ReceiveAsync()))!.Value;

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        envelope.TryGetProperty("operationId", out _).Should().BeFalse("o movimento é alta taxa e não entra no registro");
        envelope.TryGetProperty("deviceId", out _).Should().BeTrue();
    }

    [Fact]
    public async Task ThePointerOfADeviceThePcHasNotApproved_Gets403Too_FromTheStateTheAgentReported_WithoutAMessagePerMove()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, DeviceCapability);

        // O primeiro movimento chega ao agente (a API ainda não sabe nada do aparelho) e o agente avisa o estado.
        using var first = await PostAsync(app, "pointer", new { dx = 1, dy = 1 });
        var envelope = (await Within(agent.ReceiveAsync()))!.Value;
        var device = envelope.GetProperty("deviceId").GetString()!;
        first.StatusCode.Should().Be(HttpStatusCode.NoContent);
        await agent.SendTextAsync(agent.Envelope("pc.device.state.v1", new JsonObject
        {
            ["deviceId"] = device,
            ["state"] = "pending",
            ["at"] = "2026-11-01T14:00:00Z",
        }));

        await TransportApp.WaitUntilAsync(
            async () => (await PostAsync(app, "pointer", new { dx = 1, dy = 1 })).StatusCode == HttpStatusCode.Forbidden,
            "movimento recusado com 403");
        using var refused = await PostAsync(app, "pointer", new { dx = 2, dy = 2 });
        refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await DevicesApp.JsonAsync(refused)).GetProperty("type").GetString().Should().EndWith("pc-device-pending");

        // Negado vale o mesmo, com o outro tipo; aprovado limpa e o movimento volta a passar.
        await agent.SendTextAsync(agent.Envelope("pc.device.state.v1", new JsonObject
        {
            ["deviceId"] = device,
            ["state"] = "denied",
            ["at"] = "2026-11-01T14:00:01Z",
        }));
        await TransportApp.WaitUntilAsync(
            async () => (await DevicesApp.JsonAsync(await PostAsync(app, "pointer", new { dx = 1, dy = 1 })))
                .GetProperty("type").GetString()!.EndsWith("pc-device-denied", StringComparison.Ordinal),
            "negado");
        await agent.SendTextAsync(agent.Envelope("pc.device.state.v1", new JsonObject
        {
            ["deviceId"] = device,
            ["state"] = "approved",
            ["at"] = "2026-11-01T14:00:02Z",
        }));
        await TransportApp.WaitUntilAsync(
            async () => (await PostAsync(app, "pointer", new { dx = 1, dy = 1 })).StatusCode == HttpStatusCode.NoContent,
            "aprovado limpa o aviso");
    }

    [Theory]
    [InlineData("device_pending", "pc-device-pending")]
    [InlineData("device_denied", "pc-device-denied")]
    [InlineData("device_unknown", "pc-device-unknown")]
    public async Task ADeviceTheOwnerHasNotApproved_Returns403WithAClearType(string agentCode, string problemType)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, DeviceCapability);

        var http = PostAsync(app, "key", new { key = "ENTER" });
        await AnswerAsync(agent, Failed(agentCode));
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        var body = await DevicesApp.JsonAsync(response);
        body.GetProperty("type").GetString().Should().EndWith(problemType);
        body.GetRawText().Should().NotContain("texto livre do agente");
    }

    // ---- tocando agora e área de transferência ----

    /// <summary>
    /// O agente simulado atende um comando que devolve dados como o de verdade: manda a mensagem com o dado (com o <c>correlationId</c> do
    /// pedido, ou outro, para simular um texto que não é deste pedido) e só depois o resultado.
    /// </summary>
    private static async Task<JsonElement> AnswerWithDataAsync(FakeAgent agent, string type, JsonObject body, Guid? correlationId = null)
    {
        var command = (await agent.ReceiveAsync())!.Value;
        var id = command.GetProperty("id").GetGuid();
        await agent.SendTextAsync(agent.Envelope(type, body, correlationId ?? id));
        await agent.SendTextAsync(agent.Envelope("command.result.v1", new JsonObject { ["ok"] = true }, id));
        return command;
    }

    private static JsonObject NowPlaying(string status, string title) => new()
    {
        ["status"] = status,
        ["title"] = title,
        ["artist"] = "Elis Regina",
        ["app"] = "Spotify.exe",
        ["at"] = "2026-11-14T12:00:00Z",
    };

    private static JsonObject ClipboardText(string text) => new() { ["text"] = text, ["at"] = "2026-11-14T12:00:00Z" };

    [Fact]
    public async Task NowPlaying_AsksTheAgent_AndReturnsWhatItSent_WithoutCacheOrAudit()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, MediaState);

        var http = app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/now-playing", bearer: app.Login.AccessToken);
        var command = await AnswerWithDataAsync(agent, "pc.media.state.v1", NowPlaying("playing", "Águas de Março"));
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        command.GetProperty("type").GetString().Should().Be("pc.media.query.v1");
        response.Headers.CacheControl!.NoStore.Should().BeTrue();
        var body = await DevicesApp.JsonAsync(response);
        body.GetProperty("status").GetString().Should().Be("playing");
        body.GetProperty("title").GetString().Should().Be("Águas de Março");
        body.GetProperty("artist").GetString().Should().Be("Elis Regina");
        body.GetProperty("app").GetString().Should().Be("Spotify.exe");
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("pc_"), Ct)).Should().Be(0, "só leitura: fora da trilha");
    }

    [Fact]
    public async Task NowPlaying_Returns409Unsupported_ForAnAgentWithoutTheCapability_AndNothingIsSent()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));

        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/now-playing", bearer: app.Login.AccessToken);

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-key-unsupported");
    }

    [Fact]
    public async Task NowPlaying_ReadFailedOnThePc_Returns502_WithTheAgentCode()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, MediaState);

        var http = app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/now-playing", bearer: app.Login.AccessToken);
        await AnswerAsync(agent, Failed("failed"));
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
    }

    [Fact]
    public async Task ClipboardRead_ReturnsTheTextOnce_AndAuditsTheReadWithoutTheText()
    {
        await using var app = await TransportApp.StartAsync(postgres, ClipboardReadEnabled);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, Clipboard);

        var http = PostAsync(app, "clipboard/read", null, userAgent: "painel/1.0");
        var command = await AnswerWithDataAsync(agent, "pc.clipboard.v1", ClipboardText("senha-super-secreta"));
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        command.GetProperty("type").GetString().Should().Be("pc.clipboard.query.v1");
        response.Headers.CacheControl!.NoStore.Should().BeTrue();
        (await DevicesApp.JsonAsync(response)).GetProperty("text").GetString().Should().Be("senha-super-secreta");
        app.App.Services.GetRequiredService<PcClipboardInbox>().Count.Should().Be(0, "entregue uma vez e esquecido");
        await using var db = app.App.Db();
        var audit = await db.PairingAudit.SingleAsync(a => a.Event == "pc_clipboard_read", Ct);
        audit.AgentId.Should().Be(app.Agent.Id);
        audit.UserAgent.Should().Be("painel/1.0");
    }

    [Fact]
    public async Task ClipboardRead_NeverHandsOverATextSentForAnotherRequest()
    {
        await using var app = await TransportApp.StartAsync(postgres, ClipboardReadEnabled);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, Clipboard);

        var http = PostAsync(app, "clipboard/read", null);
        await AnswerWithDataAsync(agent, "pc.clipboard.v1", ClipboardText("de outro pedido"), correlationId: Guid.CreateVersion7());
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await DevicesApp.JsonAsync(response)).GetProperty("text").GetString().Should().BeEmpty();
    }

    [Fact]
    public async Task ClipboardRead_RefusedByTheAgent_IsAuditedAsAFailedAttempt()
    {
        await using var app = await TransportApp.StartAsync(postgres, ClipboardReadEnabled);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, Clipboard);

        var http = PostAsync(app, "clipboard/read", null);
        await AnswerAsync(agent, Failed("failed"));
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_clipboard_read", Ct)).Should().Be(0);
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_clipboard_read_failed", Ct)).Should().Be(1);
    }

    [Fact]
    public async Task ClipboardRead_IsDisabledByDefault()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, Clipboard);

        using var response = await Within(PostAsync(app, "clipboard/read", null));

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task ClipboardWrite_SendsTheText_AndAuditsTheWriteAfterTheAgentConfirmed()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, Clipboard);

        var http = PostAsync(app, "clipboard/write", new { text = "linha 1\r\nlinha 2\tfim" });
        var command = await AnswerAsync(agent);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.clipboard.set.v1");
        command.GetProperty("body").GetProperty("text").GetString().Should().Be("linha 1\r\nlinha 2\tfim");
        await using var db = app.App.Db();
        (await db.PairingAudit.SingleAsync(a => a.Event == "pc_clipboard_write", Ct)).AgentId.Should().Be(app.Agent.Id);
    }

    [Theory]
    [InlineData(null, 1)]
    [InlineData("", 1)]
    [InlineData("a\u0000b", 1)]
    [InlineData("a\u001bb", 1)]
    [InlineData("x", 5001)]
    public async Task ClipboardWrite_OutsideTheContract_Returns400_AndNothingIsSent(string? piece, int times)
    {
        // `times` repete o pedaço: o texto longo demais não cabe num atributo.
        var text = piece is null ? null : string.Concat(Enumerable.Repeat(piece, times));
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, Clipboard);

        using var response = await PostAsync(app, "clipboard/write", new { text });

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("pc_"), Ct)).Should().Be(0);

        // Nada saiu: o próximo comando é o primeiro que o agente recebe.
        var next = PostAsync(app, "key", new { key = "A" });
        var command = await AnswerAsync(agent);
        using var nextResponse = await Within(next);
        command.GetProperty("type").GetString().Should().Be("pc.key.v1");
    }

    [Theory]
    [InlineData("clipboard/read")]
    [InlineData("clipboard/write")]
    public async Task Clipboard_Returns409Unsupported_ForAnAgentWithoutTheCapability(string path)
    {
        // A leitura ligada na API: o que se confere aqui é a capacidade do agente (desligada, a leitura é 403 antes de tudo).
        await using var app = await TransportApp.StartAsync(postgres, ClipboardReadEnabled);
        await using var agent = await ConnectPcAsync(app);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));

        using var response = await PostAsync(app, path, path.EndsWith("write", StringComparison.Ordinal) ? new { text = "x" } : null);

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("pc_"), Ct)).Should().Be(0);
    }

    // ---- energia ----

    internal static async Task ConfirmPcPowerAsync(TransportApp app, string action, TimeSpan? lifetime = null)
    {
        if (action is not ("SHUTDOWN" or "RESTART" or "LOGOFF"))
        {
            return;
        }

        var token = new JsonWebTokenHandler().ReadJsonWebToken(app.Login.AccessToken);
        await using var scope = app.App.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<IdentityDbContext>();
        db.StepUpConfirmations.Add(StepUpConfirmation.Create(
            Guid.Parse(token.Subject), Guid.Parse(token.GetClaim("sid").Value), "devices.pc-power",
            app.App.Time.GetUtcNow(), lifetime ?? TimeSpan.FromMinutes(5)));
        await db.SaveChangesAsync(Ct);
    }

    [Theory]
    [InlineData("SHUTDOWN")]
    [InlineData("RESTART")]
    [InlineData("LOGOFF")]
    public async Task Power_WithoutRecentPasskey_Returns403BeforeSending(string action)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, PowerV2);

        using var response = await Within(PostAsync(app, "power", new { action, confirm = true }));
        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        var details = await DevicesApp.JsonAsync(response);
        details.GetProperty("type").GetString().Should().EndWith("/step-up-required");
        details.GetProperty("action").GetString().Should().Be("devices.pc-power");

        // Uma confirmação vencida vale tanto quanto nenhuma.
        await ConfirmPcPowerAsync(app, action, TimeSpan.FromSeconds(1));
        app.App.Time.Advance(TimeSpan.FromSeconds(2));
        using var expired = await Within(PostAsync(app, "power", new { action, confirm = true }));
        expired.StatusCode.Should().Be(HttpStatusCode.Forbidden);

        var next = PostAsync(app, "key", new { key = "A" });
        var command = await AnswerAsync(agent);
        using var nextResponse = await Within(next);
        nextResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.key.v1");
    }

    [Theory]
    [InlineData("SLEEP")]
    [InlineData("SHUTDOWN")]
    [InlineData("RESTART")]
    [InlineData("LOGOFF")]
    [InlineData("HIBERNATE")]
    public async Task EveryActionThatLosesWorkOrDropsTheConnection_WithoutTheConfirmation_Return400_AndNothingIsSentOrAudited(string action)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        using var response = await PostAsync(app, "power", new { action });
        using var explicitlyFalse = await PostAsync(app, "power", new { action, confirm = false });

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        explicitlyFalse.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("pc_"), Ct)).Should().Be(0);
    }

    [Theory]
    [InlineData("LOCK", false, "pc_lock")]
    [InlineData("SLEEP", true, "pc_sleep")]
    [InlineData("SHUTDOWN", true, "pc_shutdown")]
    [InlineData("CANCEL_SHUTDOWN", false, "pc_shutdown_cancelled")]
    public async Task Power_IsAuditedOnlyAfterTheAgentConfirmed(string action, bool confirm, string expectedEvent)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        await ConfirmPcPowerAsync(app, action);
        var http = app.App.SendAsync(
            HttpMethod.Post, "/api/v1/pc/power", new { action, confirm }, app.Login.AccessToken, userAgent: "painel/1.0");
        var command = await AnswerAsync(agent);
        using var response = await Within(http);

        // Desligar devolve a contagem aceita (o id do comando que o agente recebeu); as outras ações, nada.
        if (action == "SHUTDOWN")
        {
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            (await DevicesApp.JsonAsync(response)).GetProperty("countdownId").GetGuid().Should().Be(command.GetProperty("id").GetGuid());
        }
        else
        {
            response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        command.GetProperty("type").GetString().Should().Be("pc.power.v1");
        command.GetProperty("body").GetProperty("action").GetString().Should().Be(action);
        await using var db = app.App.Db();
        var audit = await db.PairingAudit.SingleAsync(a => a.Event == expectedEvent, Ct);
        audit.AgentId.Should().Be(app.Agent.Id);
        audit.UserId.Should().NotBeNull();
        audit.UserAgent.Should().Be("painel/1.0");
    }

    [Theory]
    [InlineData("RESTART", true, "pc_restart")]
    [InlineData("LOGOFF", true, "pc_logoff")]
    [InlineData("HIBERNATE", true, "pc_hibernate")]
    [InlineData("MONITOR_OFF", false, "pc_monitor_off")]
    public async Task NewPowerActions_GoAsTheV2_ToAnAgentThatDeclaredIt_AndAreAuditedAfterTheAgentConfirmed(
        string action, bool confirm, string expectedEvent)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, PowerV2, Hibernate);

        await ConfirmPcPowerAsync(app, action);
        var http = app.App.SendAsync(
            HttpMethod.Post, "/api/v1/pc/power", confirm ? new { action, confirm } : new { action }, app.Login.AccessToken, userAgent: "painel/1.0");
        var command = await AnswerAsync(agent);
        using var response = await Within(http);

        response.StatusCode.Should().Be(action == "RESTART" ? HttpStatusCode.OK : HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.power.v2");
        command.GetProperty("body").GetProperty("action").GetString().Should().Be(action);
        await using var db = app.App.Db();
        (await db.PairingAudit.SingleAsync(a => a.Event == expectedEvent, Ct)).AgentId.Should().Be(app.Agent.Id);
    }

    [Theory]
    [InlineData("LOCK", "pc.power.v1")]
    [InlineData("CANCEL_SHUTDOWN", "pc.power.v1")]
    public async Task TheOldPowerActions_KeepGoingAsTheV1_EvenToAnAgentThatKnowsTheV2(string action, string type)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, PowerV2);

        var http = PostAsync(app, "power", new { action });
        var command = await AnswerAsync(agent);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be(type);
    }

    [Theory]
    [InlineData("RESTART")]
    [InlineData("LOGOFF")]
    [InlineData("HIBERNATE")]
    [InlineData("MONITOR_OFF")]
    public async Task NewPowerActions_Return409Unsupported_ForAnOlderAgent_AndNothingIsSentOrAudited(string action)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        // O esquema fechado da v1 do agente antigo recusaria a ação: a API barra na borda e o site esconde o botão.
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));

        await ConfirmPcPowerAsync(app, action);
        using var response = await PostAsync(app, "power", new { action, confirm = true });

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-key-unsupported");
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("pc_"), Ct)).Should().Be(0);

        var next = PostAsync(app, "key", new { key = "A" });
        var command = await AnswerAsync(agent);
        using var nextResponse = await Within(next);
        nextResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.key.v1");
    }

    [Fact]
    public async Task Hibernate_Returns409Unsupported_ForAnAgentWithTheV2ButHibernationOff_AndNothingIsSentOrAudited()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        // O agente só declara a capacidade de hibernar com a hibernação ligada no PC: sem ela o pedido nem sai.
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, PowerV2);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));

        using var response = await PostAsync(app, "power", new { action = "HIBERNATE", confirm = true });

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-key-unsupported");
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("pc_"), Ct)).Should().Be(0);

        // As outras ações da v2 seguem valendo para o mesmo agente.
        var next = PostAsync(app, "power", new { action = "MONITOR_OFF" });
        var command = await AnswerAsync(agent);
        using var nextResponse = await Within(next);
        nextResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("body").GetProperty("action").GetString().Should().Be("MONITOR_OFF");
    }

    [Fact]
    public async Task TheStatus_ListsTheHibernateCapability_OnlyWhenTheAgentDeclaredIt()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, PowerV2, Hibernate);

        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);

        var capabilities = (await DevicesApp.JsonAsync(response)).GetProperty("capabilities").EnumerateArray().Select(c => c.GetString()).ToList();
        capabilities.Should().Contain([PowerV2, Hibernate]);
    }

    [Fact]
    public async Task ARestartRefusedByTheAgent_IsAuditedAsAFailedAttempt_NotAsDone()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, PowerV2, Hibernate);

        var http = PostAsync(app, "power", new { action = "HIBERNATE", confirm = true });
        await AnswerAsync(agent, Failed("hibernation_unavailable"));
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        (await DevicesApp.JsonAsync(response)).GetProperty("agentError").GetString().Should().Be("hibernation_unavailable");
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_hibernate", Ct)).Should().Be(0, "não foi feito");
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_hibernate_failed", Ct)).Should().Be(1);
    }

    [Fact]
    public async Task Power_RefusedByTheAgent_IsAuditedAsAFailedAttempt_NotAsDone()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        var http = PostAsync(app, "power", new { action = "LOCK" });
        await AnswerAsync(agent, Failed("failed"));
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_lock", Ct)).Should().Be(0, "não foi feito");
        var attempt = await db.PairingAudit.SingleAsync(a => a.Event == "pc_lock_failed", Ct);
        attempt.AgentId.Should().Be(app.Agent.Id);
        attempt.UserId.Should().NotBeNull();
    }

    [Fact]
    public async Task Power_WithoutAnAnswerInTime_Returns504_AndTheAttemptIsAuditedBecauseTheAgentMayHaveActed()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        await ConfirmPcPowerAsync(app, "SHUTDOWN");
        var http = PostAsync(app, "power", new { action = "SHUTDOWN", confirm = true });
        await Within(agent.ReceiveAsync());
        await AdvanceUntilDoneAsync(app, http);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.GatewayTimeout);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown", Ct)).Should().Be(0);
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_failed", Ct)).Should().Be(1);
    }

    [Theory]
    [InlineData(true, "pc_shutdown")]
    [InlineData(false, "pc_shutdown_failed")]
    public async Task Power_WhenTheAppDisconnectsAfterTheCommandLeft_IsStillAudited(bool accepted, string expectedEvent)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        await ConfirmPcPowerAsync(app, "SHUTDOWN");
        using var page = new CancellationTokenSource();
        var http = app.App.SendAsync(
            HttpMethod.Post, "/api/v1/pc/power", new { action = "SHUTDOWN", confirm = true }, app.Login.AccessToken, abandon: page.Token);
        var command = (await agent.ReceiveAsync())!.Value;
        await page.CancelAsync();
        // Dá ao servidor tempo de ver o pedido abandonado antes de o agente responder.
        await Task.Delay(250, Ct);
        await agent.SendTextAsync(agent.Envelope(
            "command.result.v1", accepted ? new JsonObject { ["ok"] = true } : Failed("failed"), command.GetProperty("id").GetGuid()));

        await TransportApp.WaitUntilAsync(
            async () =>
            {
                await using var db = app.App.Db();
                return await db.PairingAudit.AnyAsync(a => a.Event == expectedEvent && a.UserId != null, Ct);
            },
            "linha de auditoria do desligamento");
        // Só termina depois que o servidor conclui o pedido abandonado, por isso vem no fim.
        await FluentActions.Awaiting(() => http).Should().ThrowAsync<OperationCanceledException>();
    }

    private static Task SendPowerOutcomeAsync(
        FakeAgent agent, Guid countdownId, string action, string outcome, string at = "2026-11-21T14:00:00Z") =>
        agent.SendTextAsync(agent.Envelope("pc.power.outcome.v1", new JsonObject
        {
            ["countdownId"] = countdownId,
            ["action"] = action,
            ["outcome"] = outcome,
            ["code"] = 5,
            ["at"] = at,
        }));

    /// <summary>Agenda a contagem pelo app e devolve o identificador dela (o id do comando que o agente recebeu).</summary>
    private static async Task<Guid> ScheduleAsync(TransportApp app, FakeAgent agent, string action, string? userAgent = null)
    {
        await ConfirmPcPowerAsync(app, action);
        var http = app.App.SendAsync(
            HttpMethod.Post, "/api/v1/pc/power", new { action, confirm = true }, app.Login.AccessToken, userAgent: userAgent);
        var command = await AnswerAsync(agent);
        using var response = await Within(http);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var countdown = command.GetProperty("id").GetGuid();
        (await DevicesApp.JsonAsync(response)).GetProperty("countdownId").GetGuid().Should().Be(countdown);
        return countdown;
    }

    [Theory]
    [InlineData("SHUTDOWN")]
    [InlineData("RESTART")]
    public async Task Power_AForcedCloseTheSheetDidNotWarnOf_IsRefused_AndNothingIsSentOrAudited(string action)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        // A folha foi montada com um agente que não força; quem recebe o pedido não declara isso.
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, PowerV2);
        await ConfirmPcPowerAsync(app, action);

        using var response = await Within(PostAsync(app, "power", new { action, confirm = true, forcedCloseWarned = false }));

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-power-forced-close");
        // Nada foi ao agente: o próximo comando é o primeiro que ele recebe.
        var next = PostAsync(app, "key", new { key = "A" });
        var command = await AnswerAsync(agent);
        (await Within(next)).Dispose();
        command.GetProperty("type").GetString().Should().Be("pc.key.v1");
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("pc_shutdown") || a.Event.StartsWith("pc_restart"), Ct)).Should().Be(0);
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(null, false)]
    [InlineData(false, true)]
    public async Task Power_AShutdownTheSheetCovers_GoesToTheAgent(bool? warned, bool closesWithoutForce)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(
            app, ["transport.keepalive.v1", Capability, .. closesWithoutForce ? new[] { PowerCancel } : []]);
        await ConfirmPcPowerAsync(app, "SHUTDOWN");

        var http = PostAsync(app, "power", new { action = "SHUTDOWN", confirm = true, forcedCloseWarned = warned });
        var command = await AnswerAsync(agent);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        command.GetProperty("type").GetString().Should().Be("pc.power.v1");
    }

    [Fact]
    public async Task Power_TheCancelCarriesTheCountdownOnScreen_ToAnAgentThatChecksIt()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, PowerCancel);
        var countdown = await ScheduleAsync(app, agent, "SHUTDOWN");

        var http = PostAsync(app, "power", new { action = "CANCEL_SHUTDOWN", countdownId = countdown });
        var command = await AnswerAsync(agent);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.power.v1");
        command.GetProperty("body").GetProperty("countdownId").GetGuid().Should().Be(countdown);
    }

    [Fact]
    public async Task Power_TheCancelGoesWithoutTheCountdown_ToAnOlderAgent_WhoseBodyIsClosed()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);
        var countdown = await ScheduleAsync(app, agent, "SHUTDOWN");

        var http = PostAsync(app, "power", new { action = "CANCEL_SHUTDOWN", countdownId = countdown });
        var command = await AnswerAsync(agent);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("body").TryGetProperty("countdownId", out _).Should().BeFalse();
    }

    [Fact]
    public async Task Power_ACancelOfAnotherCountdown_KeepsWhoAskedForTheCurrentOne()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, PowerCancel);
        var older = await ScheduleAsync(app, agent, "SHUTDOWN");
        await SendPowerOutcomeAsync(agent, older, "SHUTDOWN", "cancelled");
        var current = await ScheduleAsync(app, agent, "SHUTDOWN", "painel/1.0");

        // O botão ainda aberto de outro celular cancela a contagem que ele mostrava: o agente confere e diz que ela já acabou.
        var cancel = PostAsync(app, "power", new { action = "CANCEL_SHUTDOWN", countdownId = older });
        await AnswerAsync(agent, Failed("power_countdown_gone"));
        using (var response = await Within(cancel))
        {
            response.StatusCode.Should().Be(HttpStatusCode.Conflict);
            (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-power-countdown-gone");
        }

        await SendPowerOutcomeAsync(agent, current, "SHUTDOWN", "refused");

        await using var db = app.App.Db();
        await TransportApp.WaitUntilAsync(
            async () => await db.PairingAudit.AnyAsync(a => a.Event == "pc_shutdown_failed", Ct), "falha gravada");
        (await db.PairingAudit.SingleAsync(a => a.Event == "pc_shutdown_failed", Ct)).UserAgent.Should().Be("painel/1.0");
        // Nada foi cancelado por quem apertou: nenhuma linha de cancelamento além da do PC.
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_cancelled" && a.UserId != null, Ct)).Should().Be(0);
    }

    [Fact]
    public async Task Power_AnOlderAgent_NeverGetsABlindCancelForACountdownThatAlreadyEnded()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));
        // A foi cancelada no aviso do PC; B foi agendada em outro celular; a primeira tela ainda mostra A.
        var shown = await ScheduleAsync(app, agent, "SHUTDOWN");
        await SendPowerOutcomeAsync(agent, shown, "SHUTDOWN", "cancelled");
        await using var db = app.App.Db();
        await TransportApp.WaitUntilAsync(
            async () => await db.PairingAudit.AnyAsync(a => a.Event == "pc_shutdown_cancelled", Ct), "cancelamento no PC gravado");
        var live = await ScheduleAsync(app, agent, "SHUTDOWN", "painel/1.0");

        using var response = await PostAsync(app, "power", new { action = "CANCEL_SHUTDOWN", countdownId = shown });

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-power-countdown-gone");
        // Nada foi ao agente: o próximo comando é o primeiro que ele recebe.
        var next = PostAsync(app, "key", new { key = "A" });
        var command = await AnswerAsync(agent);
        (await Within(next)).Dispose();
        command.GetProperty("type").GetString().Should().Be("pc.key.v1");
        // B segue lembrada, com quem a pediu.
        await SendPowerOutcomeAsync(agent, live, "SHUTDOWN", "refused");
        await TransportApp.WaitUntilAsync(
            async () => await db.PairingAudit.AnyAsync(a => a.Event == "pc_shutdown_failed", Ct), "falha gravada");
        (await db.PairingAudit.SingleAsync(a => a.Event == "pc_shutdown_failed", Ct)).UserAgent.Should().Be("painel/1.0");
    }

    [Fact]
    public async Task Power_AResendTwentyMinutesAfterALostAck_IsConfirmedWithoutASecondLine()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, OutcomeAck);
        var countdown = await ScheduleAsync(app, agent, "SHUTDOWN");

        await SendPowerOutcomeAsync(agent, countdown, "SHUTDOWN", "refused");
        (await Within(agent.ReceiveAsync()))!.Value.GetProperty("type").GetString().Should().Be("pc.power.outcome.ack.v1");

        // A confirmação se perdeu e o agente só volta 20 minutos depois (a lembrança da contagem já venceu).
        app.App.Time.Advance(TimeSpan.FromMinutes(20));
        await SendPowerOutcomeAsync(agent, countdown, "SHUTDOWN", "refused");
        (await Within(agent.ReceiveAsync()))!.Value.GetProperty("type").GetString().Should().Be("pc.power.outcome.ack.v1");

        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_failed", Ct)).Should().Be(1);
    }

    [Theory]
    [InlineData("SHUTDOWN", "pc_shutdown", "pc_shutdown_failed")]
    [InlineData("RESTART", "pc_restart", "pc_restart_failed")]
    public async Task Power_ThatWindowsRefusesAtTheEndOfTheCountdown_IsAuditedOnceAsAFailure_ForWhoAskedForIt(
        string action, string doneEvent, string failedEvent)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, PowerV2);
        var countdown = await ScheduleAsync(app, agent, action, "painel/1.0");

        await SendPowerOutcomeAsync(agent, countdown, action, "refused");
        // O agente reenvia (conexão nova): a linha não se repete.
        await SendPowerOutcomeAsync(agent, countdown, action, "refused");

        await using var db = app.App.Db();
        await TransportApp.WaitUntilAsync(
            async () => await db.PairingAudit.AnyAsync(a => a.Event == failedEvent, Ct), "falha gravada");
        await Task.Delay(200, Ct);
        var done = await db.PairingAudit.SingleAsync(a => a.Event == doneEvent, Ct);
        var failed = await db.PairingAudit.SingleAsync(a => a.Event == failedEvent, Ct);
        failed.AgentId.Should().Be(app.Agent.Id);
        failed.UserId.Should().Be(done.UserId, "quem pediu");
        failed.UserAgent.Should().Be("painel/1.0");
    }

    [Fact]
    public async Task Power_TheOutcomeIsConfirmedToAnAgentThatWaitsForIt_AndAResendIsConfirmedAgainWithoutASecondLine()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, OutcomeAck);
        var countdown = await ScheduleAsync(app, agent, "SHUTDOWN");

        await SendPowerOutcomeAsync(agent, countdown, "SHUTDOWN", "lost");
        var ack = (await Within(agent.ReceiveAsync()))!.Value;
        ack.GetProperty("type").GetString().Should().Be("pc.power.outcome.ack.v1");
        ack.GetProperty("body").GetProperty("countdownId").GetGuid().Should().Be(countdown);
        ack.GetProperty("body").GetProperty("outcome").GetString().Should().Be("lost");

        // A confirmação se perdeu com a conexão: o agente reenvia, a API confirma de novo e não grava outra linha.
        await SendPowerOutcomeAsync(agent, countdown, "SHUTDOWN", "lost");
        var again = (await Within(agent.ReceiveAsync()))!.Value;
        again.GetProperty("type").GetString().Should().Be("pc.power.outcome.ack.v1");
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_failed", Ct)).Should().Be(1);
    }

    [Fact]
    public async Task Power_AnOutcomeWhoseAuditFailed_IsNotConfirmed_AndTheResendIsRecordedOnceForWhoAsked()
    {
        var failing = new FailFirstOutcomeAudit();
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions { CommandInterceptor = failing });
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, OutcomeAck);
        var countdown = await ScheduleAsync(app, agent, "SHUTDOWN", "painel/1.0");

        failing.Armed = true;
        await SendPowerOutcomeAsync(agent, countdown, "SHUTDOWN", "refused");
        await TransportApp.WaitUntilAsync(() => Task.FromResult(failing.Failed), "gravação recusada");
        await Task.Delay(300, Ct);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_failed", Ct)).Should().Be(0);
        (await PowerOfStatusAsync(app)).ValueKind.Should().Be(JsonValueKind.Null, "o app só sabe do desfecho gravado");

        // O agente não recebeu a confirmação e reenvia: agora grava, com quem pediu, e confirma.
        await SendPowerOutcomeAsync(agent, countdown, "SHUTDOWN", "refused");
        var ack = (await Within(agent.ReceiveAsync()))!.Value;
        ack.GetProperty("type").GetString().Should().Be("pc.power.outcome.ack.v1");
        var failed = await db.PairingAudit.SingleAsync(a => a.Event == "pc_shutdown_failed", Ct);
        failed.UserAgent.Should().Be("painel/1.0");
        (await PowerOfStatusAsync(app)).GetProperty("countdownId").GetGuid().Should().Be(countdown);
    }

    /// <summary>Quando armado, recusa a primeira gravação da linha de falha do desligamento (o banco caiu no meio).</summary>
    private sealed class FailFirstOutcomeAudit : DbCommandInterceptor
    {
        public volatile bool Armed;

        public volatile bool Failed;

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            Refuse(command);
            return base.ReaderExecutingAsync(command, eventData, result, cancellationToken);
        }

        public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            Refuse(command);
            return base.NonQueryExecutingAsync(command, eventData, result, cancellationToken);
        }

        private void Refuse(DbCommand command)
        {
            if (Armed && command.CommandText.Contains("pairing_audit", StringComparison.OrdinalIgnoreCase)
                && command.CommandText.Contains("INSERT", StringComparison.OrdinalIgnoreCase))
            {
                Armed = false;
                Failed = true;
                throw new InvalidOperationException("gravação recusada no teste");
            }
        }
    }

    /// <summary>
    /// Grava o desfecho como outra instância da API faria (ou esta mesma depois de reiniciar): memória vazia, escopo e conexão próprios,
    /// o mesmo banco. <paramref name="notices"/> é o estado de avisos dessa outra instância (um novo, se omitido).
    /// </summary>
    private static async Task RecordOnAnotherInstanceAsync(
        TransportApp app, Guid countdownId, string action, string outcome, PcPowerNotices? notices = null)
    {
        await using var scope = app.App.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<DevicesDbContext>();
        var time = app.App.Time;
        var recorder = new PcPowerOutcomeRecorder(
            new PcPowerCountdowns(time), new UniOver.Modules.Devices.Security.PairingAuditWriter(db, time), db, time,
            notices ?? new PcPowerNotices(time));
        await recorder.RecordAsync(app.Agent.Slug, new PcPowerNotice(countdownId, action, outcome, time.GetUtcNow()), Ct);
    }

    [Fact]
    public async Task Power_AResendAfterTheApiRestarted_IsConfirmed_WithoutASecondLineNorANotice()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, OutcomeAck);
        var countdown = await ScheduleAsync(app, agent, "SHUTDOWN");

        // A instância que gravou o desfecho publicou o aviso e caiu antes de a confirmação chegar ao agente.
        var firstNotices = new PcPowerNotices(app.App.Time);
        await RecordOnAnotherInstanceAsync(app, countdown, "SHUTDOWN", "refused", firstNotices);
        var published = firstNotices.Get(app.Agent.Slug);
        published.Should().NotBeNull("a instância que gravou avisa o app");
        published!.CountdownId.Should().Be(countdown);
        published.Outcome.Should().Be("refused");
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_failed", Ct)).Should().Be(1);

        // A instância de agora não sabe nada desse desfecho na memória: o agente reenvia, ela confirma e não grava de novo.
        await SendPowerOutcomeAsync(agent, countdown, "SHUTDOWN", "refused");
        var ack = (await Within(agent.ReceiveAsync()))!.Value;
        ack.GetProperty("type").GetString().Should().Be("pc.power.outcome.ack.v1");
        ack.GetProperty("body").GetProperty("countdownId").GetGuid().Should().Be(countdown);
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_failed", Ct)).Should().Be(1);
        (await PowerOfStatusAsync(app)).ValueKind.Should().Be(JsonValueKind.Null, "o aviso já saiu na instância que gravou");

        // Mais um reinício: de novo nada.
        await RecordOnAnotherInstanceAsync(app, countdown, "SHUTDOWN", "refused");
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_failed", Ct)).Should().Be(1);
        (await db.PcPowerOutcomeReceipts.CountAsync(Ct)).Should().Be(1);
    }

    [Fact]
    public async Task Power_TheSameOutcomeArrivingTwiceAtOnce_IsAuditedOnce()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var countdown = Guid.CreateVersion7();

        // Instâncias distintas, cada uma com a sua conexão: só o banco decide quem grava.
        await Race.RunTogetherAsync(
            4,
            async _ =>
            {
                await RecordOnAnotherInstanceAsync(app, countdown, "RESTART", "lost");
                return true;
            },
            Ct);

        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_restart_failed", Ct)).Should().Be(1);
        (await db.PcPowerOutcomeReceipts.CountAsync(Ct)).Should().Be(1);
    }

    [Fact]
    public async Task Power_TheDailyCleanup_RemovesOnlyTheReceiptsOlderThanTwentyFiveHours()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var old = Guid.CreateVersion7();
        var recent = Guid.CreateVersion7();
        await RecordOnAnotherInstanceAsync(app, old, "SHUTDOWN", "lost");
        app.App.Time.Advance(TimeSpan.FromMinutes(2));
        await RecordOnAnotherInstanceAsync(app, recent, "SHUTDOWN", "lost");

        // O primeiro recibo passa das 25 h por um segundo; o segundo ainda tem um minuto e pouco.
        app.App.Time.Advance(UniOver.Modules.Devices.Domain.PcPowerOutcomeReceipt.Retention - TimeSpan.FromMinutes(2) + TimeSpan.FromSeconds(1));
        var results = await app.App.Services.GetRequiredService<AuditPurgeService>().RunOnceAsync(Ct);

        // O laço do serviço também pode ter rodado com o relógio adiantado: vale o que sobrou na tabela.
        results.Single(r => r.Name == PcPowerOutcomeRetention.JobName).Succeeded.Should().BeTrue();
        await using var db = app.App.Db();
        (await db.PcPowerOutcomeReceipts.Select(r => r.CountdownId).ToListAsync(Ct)).Should().Equal(recent);
        // A trilha de auditoria não é tocada por esta limpeza.
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_failed", Ct)).Should().Be(2);

        // O recibo que ficou segue barrando o reenvio.
        await RecordOnAnotherInstanceAsync(app, recent, "SHUTDOWN", "lost");
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_failed", Ct)).Should().Be(2);
    }

    [Fact]
    public async Task Power_OutcomeOfACountdownTheApiDoesNotKnow_IsStillAuditedForTheAgent_WithoutAPerson()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        await SendPowerOutcomeAsync(agent, Guid.CreateVersion7(), "SHUTDOWN", "lost");

        await using var db = app.App.Db();
        await TransportApp.WaitUntilAsync(
            async () => await db.PairingAudit.AnyAsync(a => a.Event == "pc_shutdown_failed", Ct), "falha gravada");
        var failed = await db.PairingAudit.SingleAsync(a => a.Event == "pc_shutdown_failed", Ct);
        failed.AgentId.Should().Be(app.Agent.Id);
        failed.UserId.Should().BeNull();
    }

    private static async Task<JsonElement> PowerOfStatusAsync(TransportApp app)
    {
        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        return (await DevicesApp.JsonAsync(response)).GetProperty("power").Clone();
    }

    [Fact]
    public async Task Status_ShowsTheLostCountdown_WithItsIdAndTheTimeItHappened_UntilANewCountdownStarts()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);
        (await PowerOfStatusAsync(app)).ValueKind.Should().Be(JsonValueKind.Null);

        var lost = Guid.CreateVersion7();
        await SendPowerOutcomeAsync(agent, lost, "RESTART", "lost", "2026-11-21T13:59:00Z");
        await TransportApp.WaitUntilAsync(
            async () => (await PowerOfStatusAsync(app)).ValueKind == JsonValueKind.Object, "desfecho no estado");
        var power = await PowerOfStatusAsync(app);
        power.GetProperty("countdownId").GetGuid().Should().Be(lost);
        power.GetProperty("action").GetString().Should().Be("RESTART");
        power.GetProperty("outcome").GetString().Should().Be("lost");
        power.GetProperty("at").GetDateTimeOffset().Should().Be(DateTimeOffset.Parse("2026-11-21T13:59:00Z", System.Globalization.CultureInfo.InvariantCulture), "a hora do evento");

        await ScheduleAsync(app, agent, "SHUTDOWN");
        (await PowerOfStatusAsync(app)).ValueKind.Should().Be(JsonValueKind.Null, "o desfecho era da contagem anterior");
    }

    [Fact]
    public async Task Power_LateOutcomeOfAnOlderCountdown_NeverHidesTheCurrentOne_NorTakesItsPerson()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);
        var older = await ScheduleAsync(app, agent, "SHUTDOWN");
        var cancel = PostAsync(app, "power", new { action = "CANCEL_SHUTDOWN" });
        await AnswerAsync(agent);
        (await Within(cancel)).Dispose();
        var current = await ScheduleAsync(app, agent, "SHUTDOWN");

        await SendPowerOutcomeAsync(agent, older, "SHUTDOWN", "refused");

        await using var db = app.App.Db();
        await TransportApp.WaitUntilAsync(
            async () => await db.PairingAudit.AnyAsync(a => a.Event == "pc_shutdown_failed", Ct), "falha gravada");
        (await db.PairingAudit.SingleAsync(a => a.Event == "pc_shutdown_failed", Ct)).UserId.Should().BeNull("a contagem antiga foi cancelada");
        (await PowerOfStatusAsync(app)).ValueKind.Should().Be(JsonValueKind.Null, "a contagem de agora segue viva");

        // O desfecho da contagem de agora, sim, chega ao app e leva quem pediu.
        await SendPowerOutcomeAsync(agent, current, "SHUTDOWN", "refused");
        await TransportApp.WaitUntilAsync(
            async () => (await PowerOfStatusAsync(app)).ValueKind == JsonValueKind.Object, "desfecho no estado");
        (await PowerOfStatusAsync(app)).GetProperty("countdownId").GetGuid().Should().Be(current);
        await TransportApp.WaitUntilAsync(
            async () => await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_failed", Ct) == 2, "segunda falha");
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_failed" && a.UserId != null, Ct)).Should().Be(1);
    }

    [Fact]
    public async Task Power_CancelledOnThePc_IsAuditedAsACancel_WithoutAPerson_AndReachesTheApp()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);
        var countdown = await ScheduleAsync(app, agent, "SHUTDOWN");

        await SendPowerOutcomeAsync(agent, countdown, "SHUTDOWN", "cancelled");

        await TransportApp.WaitUntilAsync(
            async () => (await PowerOfStatusAsync(app)).ValueKind == JsonValueKind.Object, "desfecho no estado");
        (await PowerOfStatusAsync(app)).GetProperty("outcome").GetString().Should().Be("cancelled");
        await using var db = app.App.Db();
        await TransportApp.WaitUntilAsync(
            async () => await db.PairingAudit.AnyAsync(a => a.Event == "pc_shutdown_cancelled", Ct), "cancelamento gravado");
        (await db.PairingAudit.SingleAsync(a => a.Event == "pc_shutdown_cancelled", Ct)).UserId.Should().BeNull();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_failed", Ct)).Should().Be(0);
    }

    [Fact]
    public async Task Launch_RefusedByTheAgent_IsAuditedAsAFailedAttempt()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);
        await AnnounceAppAsync(app, agent);

        var http = PostAsync(app, "apps/navegador/launch", null);
        await AnswerAsync(agent, Failed("unknown_app"));
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_app_launch", Ct)).Should().Be(0);
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_app_launch_failed", Ct)).Should().Be(1);
    }

    [Fact]
    public async Task APowerCommandWithNoLiveSession_SentNothing_SoLeavesNoAuditLine()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var agent = await ConnectPcAsync(app);
        await agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "queda registrada");

        await ConfirmPcPowerAsync(app, "SHUTDOWN");
        using var response = await PostAsync(app, "power", new { action = "SHUTDOWN", confirm = true });

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("pc_"), Ct)).Should().Be(0);
    }

    [Fact]
    public async Task KeysRefusedByTheAgent_NeverEnterTheAuditTrail()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        var http = PostAsync(app, "key", new { key = "ENTER" });
        await AnswerAsync(agent, Failed("failed"));
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("pc_"), Ct)).Should().Be(0);
    }

    [Fact]
    public async Task Power_IsLimitedPerAccountToAFewPerMinute()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        // O limite é de 20 por minuto; o PC fora do ar responde 503 sem esperar, então dá para esgotá-lo depressa.
        await agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "queda registrada");
        for (var i = 0; i < 20; i++)
        {
            using var response = await PostAsync(app, "power", new { action = "LOCK" });
            response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        }

        using var limited = await PostAsync(app, "power", new { action = "LOCK" });
        limited.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
    }

    // ---- favoritos ----

    [Fact]
    public async Task Launch_OnlyOpensWhatThePcAnnounced_AndAuditsIt()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);
        await AnnounceAppAsync(app, agent);

        using var unknown = await PostAsync(app, "apps/cmd/launch", null);
        var http = PostAsync(app, "apps/navegador/launch", null);
        var command = await AnswerAsync(agent);
        using var launched = await Within(http);

        unknown.StatusCode.Should().Be(HttpStatusCode.NotFound);
        launched.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.app.launch.v1");
        command.GetProperty("body").GetProperty("appId").GetString().Should().Be("navegador");
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_app_launch", Ct)).Should().Be(1);
    }

    // ---- sem PC ----

    [Fact]
    public async Task WithoutAPcAgent_EveryCommandReturns409Unavailable()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", "tv.remote");

        using var pointer = await PostAsync(app, "pointer", new { dx = 1, dy = 1 });
        using var key = await PostAsync(app, "key", new { key = "ENTER" });

        pointer.StatusCode.Should().Be(HttpStatusCode.Conflict);
        key.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(key)).GetProperty("type").GetString().Should().EndWith("/pc-unavailable");
    }

    [Fact]
    public async Task WithTheAgentOffline_CommandsReturn503WithoutWaiting()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var agent = await ConnectPcAsync(app);
        await agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "queda registrada");

        using var response = await PostAsync(app, "key", new { key = "ENTER" });

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/agent-offline", "a presença já mostra a queda: é desconectado, não reconectando");
    }

    // ---- permissão ----

    [Fact]
    public async Task AGuestWithoutTheModulePermission_Gets403_AndAnonymousGets401()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);
        var guest = await GuestSeed.CreateGuestAsync(app.App.Client, app.App.Database, app.App.Time.GetUtcNow());
        var onlyTraining = await GuestSeed.CreateGuestAsync(
            app.App.Client, app.App.Database, app.App.Time.GetUtcNow(), "Raphael", ["module:training"]);

        using var status = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: guest.Login.AccessToken);
        using var power = await PostAsync(app, "power", new { action = "LOCK" }, onlyTraining.Login.AccessToken);
        using var anonymous = await app.App.SendAsync(HttpMethod.Post, "/api/v1/pc/pointer", new { dx = 1, dy = 1 });

        status.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        power.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        anonymous.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task AGuestWithTheModulePermissionButNoPcOfHisOwn_ReachesNoPc_NotEvenTheHouseOne()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var house = await ConnectPcAsync(app);
        var guest = await GuestSeed.CreateGuestAsync(
            app.App.Client, app.App.Database, app.App.Time.GetUtcNow(), "Raphael", ["module:pc"]);

        using var status = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: guest.Login.AccessToken);
        using var media = await PostAsync(app, "media", new { action = "PLAY_PAUSE" }, guest.Login.AccessToken);
        using var pointer = await PostAsync(app, "pointer", new { dx = 5, dy = 5 }, guest.Login.AccessToken);
        using var power = await PostAsync(app, "power", new { action = "LOCK" }, guest.Login.AccessToken);

        status.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await DevicesApp.JsonAsync(status);
        body.GetProperty("available").GetBoolean().Should().BeFalse("o PC da casa não é dele");
        body.GetProperty("apps").GetArrayLength().Should().Be(0);
        media.StatusCode.Should().Be(HttpStatusCode.Conflict);
        pointer.StatusCode.Should().Be(HttpStatusCode.Conflict);
        power.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(media)).GetProperty("type").GetString().Should().EndWith("/pc-unavailable");
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("pc_"), Ct)).Should().Be(0);
    }

    /// <summary>Pareia um PC para a convidada, pela aprovação dela mesma, e o conecta já com o controle do PC ligado.</summary>
    internal static async Task<(FakeAgent Agent, string Slug, GuestSession Guest)> GuestWithOwnPcAsync(
        TransportApp app, string label, bool connected = true)
    {
        var guest = await app.App.NewGuestAsync(["module:tv", "module:pc"], label);
        await app.App.ConfirmWithPasswordAsync(guest);
        var started = await app.App.StartAsync($"PC de {label}");
        using var approved = await app.App.ApproveOwnRawAsync(guest.Login, new { userCode = started.UserCode, tvName = $"TV de {label}" });
        approved.StatusCode.Should().Be(HttpStatusCode.OK);
        using var poll = await app.App.PollRawAsync(started.PairingId, started.DeviceCode);
        var credentials = await DevicesApp.JsonAsync(poll);
        var slug = credentials.GetProperty("agentId").GetString()!;
        var agent = await FakeAgent.ConnectAsync(app.Server, slug, credentials.GetProperty("deviceToken").GetString()!);
        await agent.SendHelloAsync("0.1.0+3f2a9c1d4e5b", "transport.keepalive.v1", Capability);
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(slug)?.AgentVersion is not null, $"hello do PC de {label}");
        if (!connected)
        {
            await agent.DisposeAsync();
            await TransportApp.WaitUntilAsync(() => app.Presence.Get(slug)?.Connected == false, "queda registrada");
        }

        return (agent, slug, guest);
    }

    /// <summary>O convidado não tem passkey: no próprio PC, desligar segue só com a confirmação da folha.</summary>
    [Fact]
    public async Task AGuestShutsDownHisOwnPc_WithoutPasskey()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var (pc, _, guest) = await GuestWithOwnPcAsync(app, "Alice");
        await using var agent = pc;

        var http = PostAsync(app, "power", new { action = "SHUTDOWN", confirm = true }, guest.Login.AccessToken);
        var command = await AnswerAsync(agent);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        command.GetProperty("body").GetProperty("action").GetString().Should().Be("SHUTDOWN");
    }

    // ---- qual PC ----

    /// <summary>Cada pessoa só comanda o PC que ela mesma pareou: a convidada A não alcança o de B nem o do dono, e o dono não alcança os delas.</summary>
    [Fact]
    public async Task EachPersonOnlyDrivesHerOwnPc_NobodyReachesAnotherPersonsPc()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var house = await ConnectPcAsync(app);
        var (alice, aliceSlug, aliceGuest) = await GuestWithOwnPcAsync(app, "Alice");
        await using var aliceAgent = alice;
        var (bruno, brunoSlug, brunoGuest) = await GuestWithOwnPcAsync(app, "Bruno");
        await using var brunoAgent = bruno;

        var aliceCall = PostAsync(app, "media", new { action = "PLAY_PAUSE" }, aliceGuest.Login.AccessToken);
        var aliceCommand = await AnswerAsync(aliceAgent);
        using var aliceResponse = await Within(aliceCall);
        var brunoCall = PostAsync(app, "key", new { key = "ENTER" }, brunoGuest.Login.AccessToken);
        var brunoCommand = await AnswerAsync(brunoAgent);
        using var brunoResponse = await Within(brunoCall);
        var ownerCall = PostAsync(app, "media", new { action = "MUTE" });
        var ownerCommand = await AnswerAsync(house);
        using var ownerResponse = await Within(ownerCall);

        new[] { aliceResponse, brunoResponse, ownerResponse }.Should().OnlyContain(r => r.StatusCode == HttpStatusCode.NoContent);
        aliceCommand.GetProperty("target").GetString().Should().Be($"agent:{aliceSlug}");
        brunoCommand.GetProperty("target").GetString().Should().Be($"agent:{brunoSlug}");
        ownerCommand.GetProperty("target").GetString().Should().Be($"agent:{app.Agent.Slug}");
    }

    [Fact]
    public async Task TheOwnerWithoutAPcOfHisOwn_NeverReachesAGuestsPc()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        // O PC do dono está conectado mas sem o controle do PC ligado: só o da convidada o tem.
        await using var house = await ConnectAsync(app, "transport.keepalive.v1", "tv.remote");
        var (alice, _, _) = await GuestWithOwnPcAsync(app, "Alice");
        await using var aliceAgent = alice;

        using var key = await PostAsync(app, "key", new { key = "ENTER" });
        using var status = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);

        key.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(status)).GetProperty("available").GetBoolean().Should().BeFalse();
    }

    /// <summary>
    /// A segunda pessoa da casa abre o app com o celular na mesma rede do PC de outra conta. O PC continua fora do alcance dela
    /// (não é dela e ninguém o liberou), mas a resposta não é um "nenhum PC" mudo: o estado diz que há um PC da casa nesta rede, com o
    /// nome, para a tela explicar o próximo passo. Em outra rede nada é revelado.
    /// </summary>
    [Fact]
    public async Task ASecondPersonOnTheSameNetworkAsAnotherAccountsPc_IsToldThePcIsNearby_ButCannotDriveIt()
    {
        const string homeIp = "198.51.100.7";
        // Como em produção: a borda repassa o endereço público de cada um.
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions { ForwardedHeaders = true });
        await using var house = await FakeAgent.ConnectAsync(app.Server, app.Agent.Slug, app.Agent.Token, forwardedFor: homeIp);
        await house.SendHelloAsync("0.1.0+3f2a9c1d4e5b", "transport.keepalive.v1", Capability);
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.AgentVersion is not null, "hello do PC da casa");
        var alice = await GuestSeed.CreateGuestAsync(
            app.App.Client, app.App.Database, app.App.Time.GetUtcNow(), "Alice", ["module:pc"]);
        string pcName;
        await using (var db = app.App.Db())
        {
            pcName = (await db.Agents.SingleAsync(a => a.Slug == app.Agent.Slug, Ct)).Name;
        }

        using var near = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: alice.Login.AccessToken, forwardedFor: homeIp);
        using var away = await app.App.SendAsync(
            HttpMethod.Get, "/api/v1/pc/status", bearer: alice.Login.AccessToken, forwardedFor: "203.0.113.9");
        using var key = await PostAsync(app, "key", new { key = "ENTER" }, alice.Login.AccessToken);

        var nearBody = await DevicesApp.JsonAsync(near);
        nearBody.GetProperty("available").GetBoolean().Should().BeFalse("o PC não é dela e ninguém o liberou");
        nearBody.TryGetProperty("nearby", out var nearby).Should().BeTrue("o celular está na rede do PC: dizer nada é o defeito");
        nearby.GetArrayLength().Should().Be(1);
        nearby[0].GetProperty("name").GetString().Should().Be(pcName);
        var awayBody = await DevicesApp.JsonAsync(away);
        (awayBody.TryGetProperty("nearby", out var far) && far.ValueKind == JsonValueKind.Array && far.GetArrayLength() > 0)
            .Should().BeFalse("em outra rede o PC de outra conta nunca aparece");
        key.StatusCode.Should().Be(HttpStatusCode.Conflict, "saber que o PC existe não libera o controle");
    }

    /// <summary>Com o PC dela desligado a resposta é "desconectado": nada vai ao PC da casa, conectado.</summary>
    [Fact]
    public async Task WhenHerOwnPcIsOff_TheAnswerIs503_AndTheHousePcReceivesNothing()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var house = await ConnectPcAsync(app);
        var (own, _, guest) = await GuestWithOwnPcAsync(app, "Raphael", connected: false);
        await using var ownAgent = own;

        using var offline = await PostAsync(app, "media", new { action = "PLAY_PAUSE" }, guest.Login.AccessToken);
        using var status = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: guest.Login.AccessToken);

        offline.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        var body = await DevicesApp.JsonAsync(status);
        body.GetProperty("available").GetBoolean().Should().BeTrue();
        body.GetProperty("online").GetBoolean().Should().BeFalse();

        // O dono, que pareou o PC da casa, segue mandando nele.
        var mine = PostAsync(app, "media", new { action = "MUTE" });
        var houseCommand = await AnswerAsync(house);
        using var ok = await Within(mine);
        ok.StatusCode.Should().Be(HttpStatusCode.NoContent);
        houseCommand.GetProperty("target").GetString().Should().Be($"agent:{app.Agent.Slug}");
    }

    [Fact]
    public async Task AmongSeveralPcsOfTheSamePerson_TheConnectedOneWins()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var first = await ConnectPcAsync(app);
        await first.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "queda registrada");

        var second = await app.PairAnotherAsync("Segundo PC");
        await using var secondAgent = await FakeAgent.ConnectAsync(app.Server, second.Slug, second.Token);
        await secondAgent.SendHelloAsync("0.1.0+3f2a9c1d4e5b", "transport.keepalive.v1", Capability);
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(second.Slug)?.AgentVersion is not null, "hello do segundo PC");

        var http = PostAsync(app, "key", new { key = "ENTER" });
        var command = await AnswerAsync(secondAgent);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("target").GetString().Should().Be($"agent:{second.Slug}");
    }

    // ---- limite de taxa do movimento ----

    [Fact]
    public async Task Pointer_HasItsOwnWideLimit_NotTheOneOfOrdinaryCommands()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        // Passa muito do teto dos comandos comuns (300 por minuto) sem ser barrado: o touchpad manda dezenas por segundo.
        for (var i = 0; i < 350; i++)
        {
            using var response = await PostAsync(app, "pointer", new { dx = 1, dy = 1 });
            response.StatusCode.Should().Be(HttpStatusCode.NoContent, $"o pedido {i} cabe no balde do movimento");
        }
    }

    // ---- queda do canal: o comando ao vivo espera só uma volta muito curta e nunca chega atrasado depois dela ----

    /// <summary>Espera o servidor perder a sessão (sem mandar comando: um pedido ao vivo logo depois da queda esperaria a volta do agente).</summary>
    private static async Task WaitUntilTheServerLostTheSessionAsync(TransportApp app)
    {
        var connections = app.App.Services.GetRequiredService<UniOver.Modules.Devices.Features.Agents.AgentConnections>();
        await TransportApp.WaitUntilAsync(() => !connections.TryGet(app.Agent.Slug, out _), "sessão encerrada no servidor");
    }

    /// <summary>
    /// Um comando ao vivo logo depois da queda (presença ainda na graça) espera a volta do agente por alguns segundos do relógio
    /// falso: o relógio anda até o pedido responder, e o que se confere é o que ele responde depois da espera.
    /// </summary>
    private static async Task<HttpResponseMessage> PostAcrossTheShortWaitAsync(TransportApp app, string path, object? body)
    {
        var post = PostAsync(app, path, body);
        using var giveUp = new CancellationTokenSource(FakeAgent.Patience);
        while (!post.IsCompleted)
        {
            app.App.Time.Advance(TimeSpan.FromSeconds(1));
            await Task.Delay(20, giveUp.Token);
        }

        return await post;
    }

    [Fact]
    public async Task InsideThePresenceGrace_EveryCommandFailsAs503AfterTheShortWait_AndNothingArrivesWhenThePcComesBack()
    {
        // Graça de presença ligada: o PC segue "verde" na tela depois da queda, que é quando o comando antigo ficava esperando.
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions { PresenceGraceSeconds = 150 });
        var agent = await ConnectPcAsync(app);
        await AnnounceAppAsync(app, agent);
        await agent.DisposeAsync();
        await WaitUntilTheServerLostTheSessionAsync(app);
        app.Presence.Get(app.Agent.Slug)!.Connected.Should().BeTrue("a presença segue verde durante a graça");

        (string Path, object? Body)[] commands =
        [
            ("pointer", new { dx = 5, dy = 5 }),
            ("click", new { button = "LEFT" }),
            ("key", new { key = "ENTER" }),
            ("text", new { text = "olá" }),
            ("media", new { action = "VOLUME_UP" }),
            ("power", new { action = "SLEEP", confirm = true }),
            ("apps/navegador/launch", null),
        ];
        foreach (var (path, body) in commands)
        {
            // Espera só a volta curta (alguns segundos de relógio falso), não a janela de 25 s dos comandos da TV.
            using var response = await Within(PostAcrossTheShortWaitAsync(app, path, body));

            response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable, path);
            (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/agent-reconnecting", path);
        }

        await using var back = await ConnectPcAsync(app);
        // A graça de presença já mostra o PC conectado, então se espera a sessão nova de verdade: o pedido só passa (204) quando ela existe.
        await TransportApp.WaitUntilAsync(
            async () =>
            {
                using var afterwards = await PostAsync(app, "pointer", new { dx = 77, dy = 0 });
                return afterwards.StatusCode == HttpStatusCode.NoContent;
            },
            "sessão nova aceitando comandos");
        var first = (await Within(back.ReceiveAsync()))!.Value;

        first.GetProperty("type").GetString().Should().Be("pc.pointer.v1");
        first.GetProperty("body").GetProperty("dx").GetInt32().Should().Be(77, "nada do que foi pedido durante a queda é entregue depois");
    }

    [Fact]
    public async Task Pointer_WithNoLiveSession_FailsAs503_AfterOnlyTheShortWait()
    {
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions { PresenceGraceSeconds = 150 });
        var agent = await ConnectPcAsync(app);
        await agent.DisposeAsync();
        await WaitUntilTheServerLostTheSessionAsync(app);

        using var zero = await Within(PostAcrossTheShortWaitAsync(app, "pointer", new { dx = 0, dy = 0 }));
        zero.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable, "o sinal de vida também falha, depois da espera curta");
        using var response = await Within(PostAcrossTheShortWaitAsync(app, "pointer", new { dx = 9, dy = 9, scrollY = 120 }));

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/agent-reconnecting");
    }

    // ---- o texto digitado nunca vai a log nem a auditoria ----

    [Fact]
    public async Task TheTypedText_NeverReachesAnyLogLineOrAuditRow_WhateverHappensToTheCommand()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var agent = await ConnectPcAsync(app);
        var secret = "segredo-" + Guid.NewGuid().ToString("N");
        var bodies = new List<string>();

        // 1. O agente executa: o texto chega a ele (e só a ele).
        var done = PostAsync(app, "text", new { text = secret });
        var delivered = await AnswerAsync(agent);
        using var okResponse = await Within(done);
        delivered.GetProperty("body").GetProperty("text").GetString().Should().Be(secret);
        okResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);

        // 2. O agente recusa.
        var refused = PostAsync(app, "text", new { text = secret });
        await AnswerAsync(agent, Failed("failed"));
        using var refusedResponse = await Within(refused);
        bodies.Add(await refusedResponse.Content.ReadAsStringAsync(Ct));

        // 3. O agente não responde no prazo.
        var silent = PostAsync(app, "text", new { text = secret });
        await Within(agent.ReceiveAsync());
        await AdvanceUntilDoneAsync(app, silent);
        using var timedOut = await Within(silent);
        bodies.Add(await timedOut.Content.ReadAsStringAsync(Ct));

        // 4. O pedido é inválido (retorno de carro, CR): recusado antes de sair da API.
        using var invalid = await PostAsync(app, "text", new { text = secret + "\r" });
        invalid.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        bodies.Add(await invalid.Content.ReadAsStringAsync(Ct));

        // 5. O PC está fora do ar.
        await agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "queda registrada");
        using var offline = await PostAsync(app, "text", new { text = secret });
        offline.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        bodies.Add(await offline.Content.ReadAsStringAsync(Ct));

        refusedResponse.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        timedOut.StatusCode.Should().Be(HttpStatusCode.GatewayTimeout);
        bodies.Should().NotContain(b => b.Contains(secret, StringComparison.Ordinal), "nem a resposta devolve o texto");
        app.App.Logs.Lines.Should().NotBeEmpty("a captura de log estava ligada");
        app.App.Logs.Lines.Should().NotContain(l => l.Contains(secret, StringComparison.Ordinal), "o texto pode ser senha");

        await using var db = app.App.Db();
        var rows = await db.PairingAudit.AsNoTracking().ToListAsync(Ct);
        rows.Should().NotContain(r => r.Event.StartsWith("pc_", StringComparison.Ordinal), "texto não entra na trilha");
        JsonSerializer.Serialize(rows).Should().NotContain(secret);
    }

    // ---- limite de taxa: clique, tecla, texto e mídia têm balde próprio, acima dos 300 por minuto dos comandos comuns ----
    [Fact]
    public async Task ClickKeyTextAndMedia_ShareOneBucketOfSixHundredPerMinute_SeparateFromTheOrdinaryCommands()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var agent = await ConnectPcAsync(app);
        using var stop = new CancellationTokenSource();

        // O agente simulado atende todos os comandos, como o de verdade: o limite é provado com o PC no ar.
        var pump = Task.Run(
            async () =>
            {
                try
                {
                    while (!stop.IsCancellationRequested)
                    {
                        await AnswerAsync(agent);
                    }
                }
                catch (Exception ex) when (ex is OperationCanceledException or TimeoutException or InvalidOperationException or System.Net.WebSockets.WebSocketException or ObjectDisposedException)
                {
                    // Fim do teste: o servidor fechou o canal junto com o app.
                }
            },
            Ct);

        // 600 pedidos misturados passam do teto de 300 dos comandos comuns sem um 429: o volume segurado (uns 316 por minuto)
        // e as teclas repetidas moram todos neste balde.
        (string Path, object Body)[] inputs =
        [
            ("click", new { button = "LEFT" }),
            ("key", new { key = "ENTER" }),
            ("text", new { text = "a" }),
            ("media", new { action = "VOLUME_UP" }),
        ];
        for (var i = 0; i < 600; i++)
        {
            var (path, body) = inputs[i % inputs.Length];
            using var response = await PostAsync(app, path, body);
            response.StatusCode.Should().Be(HttpStatusCode.NoContent, $"o pedido {i} ({path}) cabe no balde de entrada do PC");
        }

        // O 601º, de qualquer um dos quatro, bate no teto: o balde é um só.
        using var limited = await PostAsync(app, "key", new { key = "ENTER" });
        limited.StatusCode.Should().Be(HttpStatusCode.TooManyRequests, "o balde de entrada tem teto: 600 por minuto");

        // E o balde dos comandos comuns segue intacto: o estado ainda responde.
        using var status = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        status.StatusCode.Should().Be(HttpStatusCode.OK);

        // O agente e a bomba de respostas terminam com o app, que fecha o canal: fechar o agente aqui disputaria a leitura.
        await stop.CancelAsync();
    }
}
