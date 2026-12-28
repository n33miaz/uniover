using System.Net;
using System.Net.Http;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;

namespace UniOver.IntegrationTests.Tv;

public sealed partial class TvLivreTests
{
    // ---- porta fechada ----

    private static readonly (string Method, string Path, object? Body)[] AllRoutes =
    [
        ("GET", Base, null),
        ("POST", $"{Base}/refresh", null),
        ("PUT", $"{Base}/config", new { }),
        ("PUT", $"{Base}/photo", null),
        ("GET", $"{Base}/photo", null),
        ("DELETE", $"{Base}/photo", null),
        ("POST", $"{Base}/apply", null),
        ("POST", $"{Base}/install", null),
        ("POST", $"{Base}/set-home", new { disableFactory = false }),
        ("POST", $"{Base}/restore", new { uninstall = true }),
        ("POST", $"{Base}/apps/visibility", new { disable = new[] { "com.exemplo.app" } }),
    ];

    /// <summary>As rotas do Modo Dormir: de quem tem o controle da TV, não só do dono.</summary>
    private static readonly (string Method, string Path, object? Body)[] SleepRoutes =
    [
        ("GET", $"{Base}/sleep", null),
        ("POST", $"{Base}/sleep", new { minutes = 30 }),
    ];

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Sleep_IsOpenToAGuestWhoCanControlTheTv_AndOnlyToThem(bool stillInstalled)
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, extended: true, sleepNoInstall: true);
        var controller = await app.NewHouseGuestAsync("Sala", ["module:tv", "tv:control"], 62);
        var viewer = await app.NewHouseGuestAsync("Sala", ["module:tv", "tv:power", "tv:launch"], 63);

        foreach (var (method, path, body) in SleepRoutes)
        {
            using var denied = await app.SendAsync(new HttpMethod(method), path, body, bearer: viewer.Login.AccessToken);
            denied.StatusCode.Should().Be(HttpStatusCode.Forbidden, $"{method} {path} sem a permissão de controlar");
        }

        using var read = await app.SendAsync(HttpMethod.Get, $"{Base}/sleep", null, bearer: controller.Login.AccessToken);
        read.StatusCode.Should().Be(HttpStatusCode.OK);

        // Para quem não é o dono o pedido confere antes que o launcher está na TV; com ele lá, dorme. Se ele some entre a
        // leitura e o dormir, o agente recusa (`skipInstall`) em vez de instalar, e a resposta é a mesma de sem launcher.
        var request = app.SendAsync(HttpMethod.Post, $"{Base}/sleep", new { minutes = 30 }, bearer: controller.Login.AccessToken);
        var check = await NextAsync(agent, "tv.livre.v1");
        ActionOf(check).Should().Be("status");
        await StateThenReplyAsync(agent, check, StateBody(check, installed: true));
        var command = await NextAsync(agent, "tv.livre.v1");
        await TvApp.ReplyAsync(agent, command, stillInstalled ? null : TvApp.Failed("launcher_required"));
        using var sent = await Within(request);

        sent.StatusCode.Should().Be(stillInstalled ? HttpStatusCode.NoContent : HttpStatusCode.Conflict);
        if (!stillInstalled)
        {
            (await TvApp.JsonAsync(sent)).GetProperty("type").GetString().Should().EndWith("tv-livre-owner-required");
        }
        ActionOf(command).Should().Be("sleep");
        command.GetProperty("body").GetProperty("minutes").GetInt32().Should().Be(30);
        command.GetProperty("body").GetProperty("skipInstall").GetBoolean().Should().BeTrue();
        await using var db = app.Db();
        (await db.CommandAudit.SingleAsync(Ct)).Command.Should().Be("tv.livre.sleep");
    }

    [Fact]
    public async Task Sleep_WithoutTheLauncher_NeverReachesTheTvForAGuest_AndAnswersThatTheOwnerPreparesIt()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, extended: true, sleepNoInstall: true);
        var controller = await app.NewHouseGuestAsync("Sala", ["module:tv", "tv:control"], 64);

        var request = app.SendAsync(HttpMethod.Post, $"{Base}/sleep", null, bearer: controller.Login.AccessToken);
        var check = await NextAsync(agent, "tv.livre.v1");
        ActionOf(check).Should().Be("status");
        await StateThenReplyAsync(agent, check, StateBody(check, installed: false));
        using var refused = await Within(request);

        refused.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await TvApp.JsonAsync(refused)).GetProperty("type").GetString().Should().EndWith("tv-livre-owner-required");
        // Nada além da leitura chegou ao agente: a mensagem seguinte é a do próximo pedido (do dono), não um dormir que
        // instalaria o launcher.
        var next = app.PostAsync($"{Base}/refresh");
        var after = await NextAsync(agent, "tv.livre.v1");
        ActionOf(after).Should().Be("status");
        await StateThenReplyAsync(agent, after, StateBody(after, installed: false));
        (await Within(next)).Dispose();
        await using var db = app.Db();
        (await db.CommandAudit.Select(a => a.Command).ToListAsync(Ct)).Should().NotContain("tv.livre.sleep");
    }

    [Fact]
    public async Task GuestSleep_OnAnOlderAgent_IsRefusedWithoutSendingACommand()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, extended: true);
        var controller = await app.NewHouseGuestAsync("Sala", ["module:tv", "tv:control"], 65);

        using var refused = await Within(app.SendAsync(
            HttpMethod.Post, $"{Base}/sleep", null, bearer: controller.Login.AccessToken));
        refused.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await TvApp.JsonAsync(refused)).GetProperty("type").GetString()
            .Should().EndWith("tv-livre-sleep-agent-update-required");
        await using var db = app.Db();
        (await db.CommandAudit.ToListAsync(Ct)).Should().BeEmpty();

        var next = app.PostAsync($"{Base}/sleep");
        var command = await NextAsync(agent, "tv.livre.v1");
        ActionOf(command).Should().Be("sleep");
        command.GetProperty("body").TryGetProperty("skipInstall", out _).Should().BeFalse();
        await TvApp.ReplyAsync(agent, command);
        using var sent = await Within(next);
        sent.StatusCode.Should().Be(HttpStatusCode.NoContent);
    }

    [Fact]
    public async Task GuestSleep_WithTheAgentOffline_Returns503_AndLeavesTheFailedCheckInTheTrail()
    {
        await using var app = await TvApp.StartAsync(postgres);
        app.PassReconnectGrace();
        var controller = await app.NewHouseGuestAsync("Sala", ["module:tv", "tv:control"], 66);

        using var refused = await Within(app.SendAsync(
            HttpMethod.Post, $"{Base}/sleep", null, bearer: controller.Login.AccessToken));

        refused.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        (await TvApp.JsonAsync(refused)).GetProperty("type").GetString().Should().EndWith("/agent-offline");
        await using var db = app.Db();
        var row = await db.CommandAudit.SingleAsync(Ct);
        row.Command.Should().Be("tv.livre.refresh", "fica a conferência que falhou, não um dormir que nem saiu");
        row.Detail.Should().StartWith("sleep-check");
        row.ErrorCode.Should().Be("agent_offline");
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Sleep_WithoutTheLauncher_GoesStraightToTheAgentForTheOwner_WhoMayInstallIt(bool sleepNoInstall)
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, extended: true, sleepNoInstall: sleepNoInstall);
        var refresh = app.PostAsync($"{Base}/refresh");
        var status = await NextAsync(agent, "tv.livre.v1");
        await StateThenReplyAsync(agent, status, StateBody(status, installed: false));
        (await Within(refresh)).Dispose();

        var request = app.PostAsync($"{Base}/sleep");
        var command = await NextAsync(agent, "tv.livre.v1");
        ActionOf(command).Should().Be("sleep", "o dono pode instalar o launcher que falta, então o pedido vai direto ao agente");
        command.GetProperty("body").TryGetProperty("skipInstall", out _).Should().BeFalse();
        await TvApp.ReplyAsync(agent, command);
        using var sent = await Within(request);
        sent.StatusCode.Should().Be(HttpStatusCode.NoContent);
    }

    [Fact]
    public async Task Sleep_DeniedToAnAnonymousCaller_With401()
    {
        await using var app = await TvApp.StartAsync(postgres);

        foreach (var (method, path, body) in SleepRoutes)
        {
            using var response = await app.SendAsync(new HttpMethod(method), path, body, bearer: null);
            response.StatusCode.Should().Be(HttpStatusCode.Unauthorized, $"{method} {path}");
        }
    }

    [Fact]
    public async Task EveryRoute_IsDeniedToAGuestWithEveryTvPermission_AndNothingReachesTheTv()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app);
        string[] everything = ["module:tv", "tv:control", "tv:power", "tv:launch", "tv:edit-shortcuts", "tv:history"];
        var guest = await app.NewHouseGuestAsync("Sala", everything, 61);

        var refusals = new List<string>();
        foreach (var (method, path, body) in AllRoutes)
        {
            using var response = await app.SendAsync(new HttpMethod(method), path, body, bearer: guest.Login.AccessToken);
            refusals.Add($"{method} {path} => {(int)response.StatusCode}");
        }

        refusals.Should().OnlyContain(line => line.EndsWith("=> 404", StringComparison.Ordinal));
        await using var db = app.Db();
        (await db.CommandAudit.CountAsync(Ct)).Should().Be(0);
        (await db.TvLivre.CountAsync(Ct)).Should().Be(0);
    }

    [Fact]
    public async Task EveryRoute_IsDeniedToAnAnonymousCaller_With401()
    {
        await using var app = await TvApp.StartAsync(postgres);

        var results = new List<string>();
        foreach (var (method, path, body) in AllRoutes)
        {
            using var response = await app.SendAsync(new HttpMethod(method), path, body, bearer: null);
            results.Add($"{method} {path} => {(int)response.StatusCode}");
        }

        results.Should().OnlyContain(line => line.EndsWith("=> 401", StringComparison.Ordinal));
    }

    [Fact]
    public async Task TheOwner_ReachesEveryRoute()
    {
        await using var app = await TvApp.StartAsync(postgres);
        // Sem agente conectado o comando falha na hora com 503 em vez de esperar a sessão voltar.
        app.PassReconnectGrace();

        foreach (var (method, path, body) in AllRoutes.Where(r => r.Path != $"{Base}/photo" || r.Method != "PUT"))
        {
            using var response = await app.SendAsync(new HttpMethod(method), path, body);
            TvPermissionMap.Reached(response.StatusCode).Should().BeTrue($"{method} {path} para o dono (respondeu {(int)response.StatusCode})");
        }
    }

    [Fact]
    public async Task APhotoUpload_ByAGuest_IsDeniedBeforeReadingTheBody()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var guest = await app.NewHouseGuestAsync("Sala", ["module:tv", "tv:control"], 62);

        using var response = await PutPhotoAsync(app, Jpeg(1000), bearer: guest.Login.AccessToken);

        response.StatusCode.Should().Be(HttpStatusCode.NotFound);
        await using var db = app.Db();
        (await db.TvLivre.CountAsync(Ct)).Should().Be(0);
    }
}
