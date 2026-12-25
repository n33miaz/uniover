using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Devices.UnlockApproval;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices;
using UniOver.Modules.Devices.Domain;
using UniOver.SharedKernel;

namespace UniOver.IntegrationTests.Devices;

/// <summary>
/// Duas contas comuns com todas as permissões, cada uma com o próprio PC conectado: nenhuma lê nem comanda o que é da outra.
/// Cobre o que os testes de cada rota (sessão de conexão, desfazer, canal direto, desbloqueio, token do agente) ainda não cobriam.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class DevicesCrossAccountTests(PostgresFixture postgres)
{
    private const string PowerCancel = "pc.power.cancel.v1";
    private const string OtherApp = "atalho-do-bruno";

    private static readonly string[] BaseCapabilities = ["transport.keepalive.v1", "pc.control.v1"];

    private static readonly string[] AllPcCapabilities =
    [
        .. BaseCapabilities, "pc.key.v2", "pc.text.v2", "pc.click.v2", "pc.pointer.zoom.v1", "pc.volume.v1", "pc.power.v2",
        "pc.media.state.v1", "pc.clipboard.v1", "pc.power.lid.v1",
    ];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private sealed record Account(GuestSession Guest, Guid AgentId, string Slug, string Token, string UserCode, FakeAgent Agent) : IAsyncDisposable
    {
        public string Bearer => Guest.Login.AccessToken;

        public ValueTask DisposeAsync() => Agent.DisposeAsync();
    }

    private Task<TransportApp> StartAsync() => TransportApp.StartAsync(postgres, new DevicesAppOptions
    {
        ConfigureServices = services => services.PostConfigure<DevicesModuleOptions>(options => options.PcClipboardRead = true),
    });

    private static async Task<Account> AccountAsync(TransportApp app, string label, params string[] capabilities)
    {
        var guest = await app.App.NewGuestAsync(AccessPermissions.Grantable, label);
        var started = await app.App.StartAsync($"PC de {label}");
        using var approved = await app.App.ApproveOwnRawAsync(guest.Login, new { userCode = started.UserCode });
        approved.StatusCode.Should().Be(HttpStatusCode.OK);
        var agentId = (await DevicesApp.JsonAsync(approved)).GetProperty("id").GetGuid();
        using var poll = await app.App.PollRawAsync(started.PairingId, started.DeviceCode);
        var credentials = await DevicesApp.JsonAsync(poll);
        var slug = credentials.GetProperty("agentId").GetString()!;
        var token = credentials.GetProperty("deviceToken").GetString()!;
        var agent = await FakeAgent.ConnectAsync(app.Server, slug, token);
        await agent.SendHelloAsync("0.1.0+3f2a9c1d4e5b", capabilities);
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(slug)?.AgentVersion is not null, $"hello do PC de {label}");
        return new Account(guest, agentId, slug, token, started.UserCode, agent);
    }

    private static Task<HttpResponseMessage> PostAsync(TransportApp app, Account account, string url, object? body) =>
        app.App.SendAsync(HttpMethod.Post, url, body, account.Bearer);

    /// <summary>O agente recebe o próximo comando e o responde; devolve o comando.</summary>
    private static async Task<JsonElement> AnswerAsync(FakeAgent agent, string? failure = null)
    {
        var command = (await agent.ReceiveAsync())!.Value;
        var result = failure is null
            ? new JsonObject { ["ok"] = true }
            : new JsonObject { ["ok"] = false, ["error"] = new JsonObject { ["code"] = failure, ["message"] = "recusado" } };
        await agent.SendTextAsync(agent.Envelope("command.result.v1", result, command.GetProperty("id").GetGuid()));
        return command;
    }

    /// <summary>Se algo tivesse ido ao PC da outra conta, chegaria antes do comando que ela mesma manda agora.</summary>
    private static async Task NothingReachedAsync(TransportApp app, Account other)
    {
        var own = PostAsync(app, other, "/api/v1/pc/media", new { action = "MUTE" });
        var first = await AnswerAsync(other.Agent);
        using var response = await own.WaitAsync(FakeAgent.Patience, Ct);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        first.GetProperty("type").GetString().Should().Be("pc.media.v1", "nada de outra conta chega a este PC");
        first.GetProperty("body").GetProperty("action").GetString().Should().Be("MUTE");
    }

    /// <summary>O PC, o pareamento, os avisos e a trilha de uma conta, como estão gravados.</summary>
    private static async Task<string> StateOfAsync(TransportApp app, Account account)
    {
        await using var db = app.App.Db();
        var agent = await db.Agents.AsNoTracking().SingleAsync(a => a.Id == account.AgentId, Ct);
        var pairings = await db.Pairings.AsNoTracking().CountAsync(p => p.ApprovedBy == account.Guest.UserId, Ct);
        var history = await db.PairingAudit.AsNoTracking()
            .CountAsync(a => a.UserId == account.Guest.UserId || a.AgentId == account.AgentId, Ct);
        var seen = await db.AgentOutages.AsNoTracking().CountAsync(o => o.AgentId == account.AgentId && o.SeenAt != null, Ct);
        return $"{agent.PairedBy}|{agent.Name}|{agent.RevokedAt}|{pairings}|{history}|{seen}";
    }

    [Fact]
    public async Task EveryPcRoute_ActsOnlyOnTheCallersPc()
    {
        await using var app = await StartAsync();
        await using var alice = await AccountAsync(app, "Alice", AllPcCapabilities);
        await using var bruno = await AccountAsync(app, "Bruno", AllPcCapabilities);
        await bruno.Agent.SendTextAsync(bruno.Agent.Envelope("pc.apps.v1", new JsonObject
        {
            ["apps"] = new JsonArray(new JsonObject { ["id"] = OtherApp, ["label"] = "Atalho do Bruno" }),
            ["at"] = "2026-11-01T14:00:00Z",
        }));
        await TransportApp.WaitUntilAsync(
            async () =>
            {
                using var mine = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: bruno.Bearer);
                return (await DevicesApp.JsonAsync(mine)).GetProperty("apps").GetArrayLength() == 1;
            },
            "atalhos do PC do Bruno");
        var before = await StateOfAsync(app, bruno);

        using (var status = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: alice.Bearer))
        {
            status.StatusCode.Should().Be(HttpStatusCode.OK);
            (await status.Content.ReadAsStringAsync(Ct)).Should().NotContain(OtherApp).And.NotContain("PC de Bruno").And.NotContain(bruno.Slug);
        }

        (HttpMethod Method, string Route, object? Body)[] routes =
        [
            (HttpMethod.Get, "now-playing", null),
            (HttpMethod.Post, "clipboard/read", null),
            (HttpMethod.Post, "clipboard/write", new { text = "texto" }),
            (HttpMethod.Post, "pointer", new { dx = 3, dy = 1 }),
            (HttpMethod.Post, "click", new { button = "LEFT" }),
            (HttpMethod.Post, "key", new { key = "ENTER" }),
            (HttpMethod.Post, "key/release", new { key = "ALT" }),
            (HttpMethod.Post, "text", new { text = "abc" }),
            (HttpMethod.Post, "media", new { action = "PLAY_PAUSE" }),
            (HttpMethod.Post, "zoom", new { steps = 1 }),
            (HttpMethod.Post, "volume", new { level = 10 }),
            (HttpMethod.Post, "power", new { action = "LOCK" }),
            (HttpMethod.Get, "power/lid", null),
            (HttpMethod.Post, "power/lid", new { ac = "sleep" }),
        ];
        foreach (var (method, route, body) in routes)
        {
            var calling = app.App.SendAsync(method, $"/api/v1/pc/{route}", body, alice.Bearer);
            var command = await AnswerAsync(alice.Agent);
            using var response = await calling.WaitAsync(FakeAgent.Patience, Ct);

            command.GetProperty("target").GetString().Should().Be($"agent:{alice.Slug}", route);
        }

        using var foreign = await PostAsync(app, alice, $"/api/v1/pc/apps/{OtherApp}/launch", null);
        using var unknown = await PostAsync(app, alice, "/api/v1/pc/apps/atalho-inexistente/launch", null);
        foreign.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await UnlockTrustTests.ShapeAsync(foreign)).Should().Be(await UnlockTrustTests.ShapeAsync(unknown));

        (await StateOfAsync(app, bruno)).Should().Be(before);
        await NothingReachedAsync(app, bruno);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CancellingWithTheCountdownOfAnotherAccount_LeavesItRunning(bool callerAgentChecksTheCountdown)
    {
        await using var app = await StartAsync();
        string[] ofAlice = callerAgentChecksTheCountdown ? [.. BaseCapabilities, PowerCancel] : BaseCapabilities;
        await using var alice = await AccountAsync(app, "Alice", ofAlice);
        await using var bruno = await AccountAsync(app, "Bruno", BaseCapabilities);
        var countdown = await ShutDownAsync(app, bruno);
        await ShutDownAsync(app, alice);
        var before = await StateOfAsync(app, bruno);

        using (var foreign = await CancelByAliceAsync(countdown))
        using (var unknown = await CancelByAliceAsync(Guid.NewGuid()))
        {
            foreign.IsSuccessStatusCode.Should().BeFalse();
            (await UnlockTrustTests.ShapeAsync(foreign)).Should().Be(await UnlockTrustTests.ShapeAsync(unknown));
        }

        if (callerAgentChecksTheCountdown)
        {
            // Mesmo que o PC de quem pediu diga que cancelou, a contagem do outro segue lembrada.
            var claiming = PostAsync(app, alice, "/api/v1/pc/power", new { action = "CANCEL_SHUTDOWN", countdownId = countdown });
            await AnswerAsync(alice.Agent);
            using var claimed = await claiming.WaitAsync(FakeAgent.Patience, Ct);
            claimed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        (await StateOfAsync(app, bruno)).Should().Be(before);

        // Este PC é antigo: a API só lhe manda o cancelamento da contagem que sabe estar correndo, e é o primeiro que ele recebe.
        var own = PostAsync(app, bruno, "/api/v1/pc/power", new { action = "CANCEL_SHUTDOWN", countdownId = countdown });
        var command = await AnswerAsync(bruno.Agent);
        using var cancelled = await own.WaitAsync(FakeAgent.Patience, Ct);
        cancelled.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("body").GetProperty("action").GetString().Should().Be("CANCEL_SHUTDOWN");

        async Task<HttpResponseMessage> CancelByAliceAsync(Guid id)
        {
            var calling = PostAsync(app, alice, "/api/v1/pc/power", new { action = "CANCEL_SHUTDOWN", countdownId = id });
            if (callerAgentChecksTheCountdown)
            {
                await AnswerAsync(alice.Agent, "power_countdown_gone");
            }

            return await calling.WaitAsync(FakeAgent.Patience, Ct);
        }
    }

    private static async Task<Guid> ShutDownAsync(TransportApp app, Account account)
    {
        var calling = PostAsync(app, account, "/api/v1/pc/power", new { action = "SHUTDOWN", confirm = true });
        await AnswerAsync(account.Agent);
        using var response = await calling.WaitAsync(FakeAgent.Patience, Ct);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await DevicesApp.JsonAsync(response)).GetProperty("countdownId").GetGuid();
    }

    [Fact]
    public async Task AdministratorRoutes_RefuseAnotherAccountsItemLikeAMissingOne()
    {
        await using var app = await StartAsync();
        await using var alice = await AccountAsync(app, "Alice", AllPcCapabilities);
        await using var bruno = await AccountAsync(app, "Bruno", AllPcCapabilities);
        var alert = IdGenerator.NewId();
        await using (var db = app.App.Db())
        {
            db.AgentOutages.Add(AgentOutage.Open(alert, bruno.AgentId, app.App.Time.GetUtcNow(), app.App.Time.GetUtcNow()));
            await db.SaveChangesAsync(Ct);
        }

        var before = await StateOfAsync(app, bruno);
        (string Route, Guid Id, object? Body)[] routes =
        [
            ("agents/{0}/revoke", bruno.AgentId, new { }),
            ("agents/{0}/logs", bruno.AgentId, new { lines = 10 }),
            ("agents/{0}/maintenance", bruno.AgentId, new { action = "restart" }),
            ("agents/{0}/wake", bruno.AgentId, new { helperId = alice.AgentId }),
            ("agent-alerts/{0}/seen", alert, null),
        ];
        foreach (var (route, id, body) in routes)
        {
            using var foreign = await PostAsync(app, alice, "/api/v1/devices/" + string.Format(null, route, id), body);
            using var unknown = await PostAsync(app, alice, "/api/v1/devices/" + string.Format(null, route, Guid.NewGuid()), body);

            foreign.StatusCode.Should().Be(HttpStatusCode.Forbidden, route);
            (await UnlockTrustTests.ShapeAsync(foreign)).Should().Be(await UnlockTrustTests.ShapeAsync(unknown), route);
        }

        (await StateOfAsync(app, bruno)).Should().Be(before);
        await NothingReachedAsync(app, bruno);
    }

    [Theory]
    [InlineData("pairing/connect")]
    [InlineData("pairing/approve-own")]
    [InlineData("pairing/deny")]
    public async Task ThePairingCodeOfAnotherAccount_AnswersLikeAnUnknownOne(string route)
    {
        await using var app = await StartAsync();
        await using var alice = await AccountAsync(app, "Alice", BaseCapabilities);
        await using var bruno = await AccountAsync(app, "Bruno", BaseCapabilities);
        var before = await StateOfAsync(app, bruno);
        var unknownCode = bruno.UserCode.Replace("-", string.Empty, StringComparison.Ordinal) == "BCDFGHJK" ? "KJHGFDCB" : "BCDFGHJK";

        using var foreign = await PostAsync(app, alice, $"/api/v1/devices/{route}", new { userCode = bruno.UserCode });
        using var unknown = await PostAsync(app, alice, $"/api/v1/devices/{route}", new { userCode = unknownCode });

        foreign.IsSuccessStatusCode.Should().BeFalse();
        (await UnlockTrustTests.ShapeAsync(foreign)).Should().Be(await UnlockTrustTests.ShapeAsync(unknown));
        (await StateOfAsync(app, bruno)).Should().Be(before);
        await NothingReachedAsync(app, bruno);
    }

    [Fact]
    public async Task TheHandoverChannel_RefusesTheTokenOfAnotherAccountsAgent()
    {
        await using var app = await StartAsync();
        await using var alice = await AccountAsync(app, "Alice", BaseCapabilities);
        await using var bruno = await AccountAsync(app, "Bruno", BaseCapabilities);
        var before = await StateOfAsync(app, bruno);

        using var foreign = await app.App.SendAsync(HttpMethod.Get, $"/api/v1/devices/agents/{bruno.Slug}/ws/handover", bearer: alice.Token);
        using var unknown = await app.App.SendAsync(HttpMethod.Get, "/api/v1/devices/agents/nao-existe/ws/handover", bearer: alice.Token);

        foreign.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await UnlockTrustTests.ShapeAsync(foreign)).Should().Be(await UnlockTrustTests.ShapeAsync(unknown));
        (await StateOfAsync(app, bruno)).Should().Be(before);
        await NothingReachedAsync(app, bruno);
    }
}
