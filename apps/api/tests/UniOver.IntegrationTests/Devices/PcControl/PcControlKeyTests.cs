using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.IntegrationTests.Devices.PcControl;

[Collection(PostgresGroup.Name)]
public sealed class PcControlKeyTests(PostgresFixture postgres)
{
    internal const string Capability = "pc.control.v1";
    private const string KeyV2 = "pc.key.v2";

    private static readonly string[] Ctrl = ["CTRL"];

    internal static CancellationToken Ct => TestContext.Current.CancellationToken;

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

    private static async Task<Guid> UserIdAsync(TransportApp app)
    {
        await using var db = app.App.Db();
        return await db.Agents.Where(a => a.Slug == app.Agent.Slug).Select(a => a.PairedBy).SingleAsync(Ct);
    }

    // ---- comandos básicos ----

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

    // ---- key ----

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

        var budget = app.App.Services.GetRequiredService<PcKeyBudget>();
        budget.TryTake(await UserIdAsync(app), PcKeyBudget.PressesPerMinute - 50).Should().BeTrue();

        var within = PostAsync(app, "key", new { key = "BACKSPACE", repeat = 50 });
        await AnswerAsync(agent);
        using var okResponse = await Within(within);
        using var over = await PostAsync(app, "key", new { key = "BACKSPACE", repeat = 2 });

        okResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);
        over.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);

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
        var agent = await ConnectPcAsync(app);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));
        var budget = app.App.Services.GetRequiredService<PcKeyBudget>();
        var user = await UserIdAsync(app);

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
    public async Task Key_Settle_CountsFromTheFirstHelloOfTheConnection_NotFromEveryReHello()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));

        await agent.SendHelloAsync("0.1.0+3f2a9c1d4e5b", "transport.keepalive.v1", Capability);
        await TransportApp.WaitUntilAsync(
            () => app.Presence.Get(app.Agent.Slug)?.LastMessageAt >= app.App.Time.GetUtcNow(), "segundo hello processado");

        using var response = await PostAsync(app, "key", new { key = "BACKSPACE", repeat = 5 });

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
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

    /// <summary>Compara o JSON pelo conteúdo: a ordem das propriedades é a do gerador, não do contrato.</summary>
    private static void SameJson(JsonElement actual, string expected) =>
        System.Text.Json.Nodes.JsonNode.DeepEquals(System.Text.Json.Nodes.JsonNode.Parse(actual.GetRawText()), System.Text.Json.Nodes.JsonNode.Parse(expected))
            .Should().BeTrue($"o corpo devia ser {expected} e foi {actual.GetRawText()}");
}
