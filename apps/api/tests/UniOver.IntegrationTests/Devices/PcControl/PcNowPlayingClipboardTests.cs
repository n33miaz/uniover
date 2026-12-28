using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices;
using UniOver.Modules.Devices.Features.PcControl;
using static UniOver.IntegrationTests.Devices.PcControl.PcControlTests;

namespace UniOver.IntegrationTests.Devices.PcControl;

/// <summary>
/// Tocando agora e área de transferência do PC: as rotas <c>/api/v1/pc/now-playing</c> e <c>/api/v1/pc/clipboard</c> com um agente
/// simulado do outro lado do canal.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class PcNowPlayingClipboardTests(PostgresFixture postgres)
{
    private const string MediaState = "pc.media.state.v1";
    private const string Clipboard = "pc.clipboard.v1";
    private static readonly DevicesAppOptions ClipboardReadEnabled = new()
    {
        ConfigureServices = services => services.PostConfigure<DevicesModuleOptions>(options => options.PcClipboardRead = true),
    };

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
}
