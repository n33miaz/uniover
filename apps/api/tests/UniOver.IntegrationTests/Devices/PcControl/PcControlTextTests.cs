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
public sealed class PcControlTextTests(PostgresFixture postgres)
{
    internal const string Capability = "pc.control.v1";
    private const string KeyV2 = "pc.key.v2";
    private const string TextV2 = "pc.text.v2";
    private const string TextV3 = "pc.text.v3";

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

    // ---- text ----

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
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, TextV2, TextV3);

        var pasted = PostAsync(app, "text", new { erase = 1, text = "- item\n\tdetalhe\n" });
        var command = await AnswerAsync(agent);
        using var response = await Within(pasted);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.text.v3");
        SameJson(command.GetProperty("body"), "{\"erase\":1,\"text\":\"- item\\n\\tdetalhe\\n\"}");

        using var invalid = await PostAsync(app, "text", new { text = "a\r\nb" });
        invalid.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Theory]
    [InlineData("{\"erase\":3,\"text\":\"a\"}")]
    [InlineData("{\"text\":\"a\",\"key\":\"ENTER\"}")]
    [InlineData("{\"erase\":1}")]
    [InlineData("{\"text\":\"a\\nb\"}")]
    public async Task Text_ThatNeedsTheV2_Returns409Unsupported_ForAnOlderAgent_AndNothingIsSent(string json)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));

        using var response = await PostAsync(app, "text", JsonNode.Parse(json));

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-key-unsupported");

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

        var within = PostAsync(app, "text", new { erase = 200, key = "ENTER" });
        await AnswerAsync(agent);
        using var okResponse = await Within(within);
        using var over = await PostAsync(app, "text", new { erase = 1 });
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
        var agent = await ConnectPcAsync(app);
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
    public async Task Text_LongerThanTheContract_Returns400()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        using var response = await PostAsync(app, "text", new { text = new string('x', 201) });

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    /// <summary>Compara o JSON pelo conteúdo: a ordem das propriedades é a do gerador, não do contrato.</summary>
    private static void SameJson(JsonElement actual, string expected) =>
        System.Text.Json.Nodes.JsonNode.DeepEquals(System.Text.Json.Nodes.JsonNode.Parse(actual.GetRawText()), System.Text.Json.Nodes.JsonNode.Parse(expected))
            .Should().BeTrue($"o corpo devia ser {expected} e foi {actual.GetRawText()}");
}
