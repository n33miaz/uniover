using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.JsonWebTokens;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.IntegrationTests.Devices.PcControl;

/// <summary>
/// Controle do PC pelo app: as rotas <c>/api/v1/pc</c> com um agente simulado do outro lado do canal. Cobre o caminho
/// feliz de cada comando, a permissão <c>module:pc</c> (o dono tem por padrão, o convidado só se concedida), a
/// confirmação de suspender e desligar, a auditoria da energia e o limite de taxa do movimento do mouse.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed partial class PcControlTests(PostgresFixture postgres)
{
    internal const string Capability = "pc.control.v1";
    private const string KeyV2 = "pc.key.v2";
    private const string TextV2 = "pc.text.v2";
    private const string ClickV2 = "pc.click.v2";
    private const string Zoom = "pc.pointer.zoom.v1";
    private const string Volume = "pc.volume.v1";
    private const string PowerV2 = "pc.power.v2";
    private const string Hibernate = "pc.power.hibernate.v1";
    private const string PowerCancel = "pc.power.cancel.v1";
    private const string OutcomeAck = "pc.power.outcome.ack.v1";

    private static readonly string[] Ctrl = ["CTRL"];
    private static readonly string[] CtrlShift = ["CTRL", "SHIFT"];

    internal static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>Compara o JSON pelo conteúdo: a ordem das propriedades é a do gerador, não do contrato.</summary>
    private static void SameJson(JsonElement actual, string expected) =>
        System.Text.Json.Nodes.JsonNode.DeepEquals(System.Text.Json.Nodes.JsonNode.Parse(actual.GetRawText()), System.Text.Json.Nodes.JsonNode.Parse(expected))
            .Should().BeTrue($"o corpo devia ser {expected} e foi {actual.GetRawText()}");

    internal static async Task<T> Within<T>(Task<T> task) => await task.WaitAsync(FakeAgent.Patience, Ct);

    internal static async Task<FakeAgent> ConnectAsync(TransportApp app, params string[] capabilities)
    {
        var agent = await app.ConnectAsync();
        await agent.SendHelloAsync("0.1.0+3f2a9c1d4e5b", capabilities);
        await TransportApp.WaitUntilAsync(
            () => app.Presence.Get(app.Agent.Slug)?.AgentVersion is not null, "hello processado");
        return agent;
    }

    internal static Task<FakeAgent> ConnectPcAsync(TransportApp app) => ConnectAsync(app, "transport.keepalive.v1", Capability);

    /// <summary>O agente simulado atende o próximo comando como o de verdade: recebe e responde com o resultado.</summary>
    internal static async Task<JsonElement> AnswerAsync(FakeAgent agent, JsonNode? result = null)
    {
        var command = (await agent.ReceiveAsync())!.Value;
        await agent.SendTextAsync(agent.Envelope("command.result.v1", result ?? new JsonObject { ["ok"] = true }, command.GetProperty("id").GetGuid()));
        return command;
    }

    internal static JsonObject Failed(string code) =>
        new() { ["ok"] = false, ["error"] = new JsonObject { ["code"] = code, ["message"] = "texto livre do agente" } };

    internal static Task<HttpResponseMessage> PostAsync(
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

    // ---- comandos ----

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
