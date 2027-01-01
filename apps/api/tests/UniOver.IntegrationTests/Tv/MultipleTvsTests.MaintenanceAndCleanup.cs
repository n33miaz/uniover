using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv.Domain;


namespace UniOver.IntegrationTests.Tv;

public sealed partial class MultipleTvsTests
{
    [Fact]
    public async Task BackgroundAppClosing_IsOffByDefault_AuditsTheChange_AndReachesTheAgent()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        await BindDefaultAsync(app);
        var agent = await app.PairAsync("PC Sala");
        var tvId = await CreateTvAsync(app, agent.Slug, "TV Sala");

        await using var connection = await app.ConnectAsync(agent);
        await connection.SendHelloAsync("2.0.0", "tv.remote", "tv.cleanup.automatic.v1");
        // Ao conectar, o agente recebe a configuração com o fechamento de apps desligado.
        var first = await TvApp.NextCommandAsync(connection);
        first.GetProperty("type").GetString().Should().Be("tv.cleanup.config.v1");
        first.GetProperty("body").GetProperty("closeBackgroundApps").GetBoolean().Should().BeFalse();

        using (var list = await app.GetAsync("/api/v1/tv/tvs"))
        {
            var item = (await TvApp.JsonAsync(list)).GetProperty("items").EnumerateArray()
                .Single(i => i.GetProperty("id").GetGuid() == tvId);
            item.GetProperty("allowBackgroundAppClosing").GetBoolean().Should().BeFalse();
        }

        using (var on = await app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/tvs/{tvId}", new { allowBackgroundAppClosing = true }))
        {
            on.StatusCode.Should().Be(HttpStatusCode.OK);
            (await TvApp.JsonAsync(on)).GetProperty("allowBackgroundAppClosing").GetBoolean().Should().BeTrue();
        }

        var changed = await TvApp.NextCommandAsync(connection);
        changed.GetProperty("type").GetString().Should().Be("tv.cleanup.config.v1");
        changed.GetProperty("body").GetProperty("closeBackgroundApps").GetBoolean().Should().BeTrue();

        // Repetir o mesmo valor não grava de novo nem republica.
        using (var same = await app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/tvs/{tvId}", new { allowBackgroundAppClosing = true }))
        {
            same.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        using (var off = await app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/tvs/{tvId}", new { allowBackgroundAppClosing = false }))
        {
            off.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        await using var db = app.Db();
        var trail = await db.CommandAudit.AsNoTracking()
            .Where(a => a.Command == TvCommandNames.CleanupSetting && a.TvId == tvId)
            .OrderBy(a => a.OccurredAt).Select(a => a.Detail).ToListAsync(Ct);
        trail.Should().Equal("background-app-closing=on", "background-app-closing=off");
        (await db.Tvs.AsNoTracking().SingleAsync(t => t.Id == tvId, Ct)).AllowBackgroundAppClosing.Should().BeFalse();
    }

    [Fact]
    public async Task LightSettings_StartOff_AreAuditedWithoutThePackageList_ReachTheAgent_AndRefuseTooManyApps()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        await BindDefaultAsync(app);
        var agent = await app.PairAsync("PC Sala");
        var tvId = await CreateTvAsync(app, agent.Slug, "TV Sala");

        await using var connection = await app.ConnectAsync(agent);
        await connection.SendHelloAsync("2.0.0", "tv.remote", "tv.cleanup.automatic.v1", "tv.light-settings.v1");
        var first = (await TvApp.NextCommandAsync(connection)).GetProperty("body");
        (first.GetProperty("focusEnabled").GetBoolean(), first.GetProperty("shortAnimationsEnabled").GetBoolean(),
            first.GetProperty("restrictedPackages").GetArrayLength()).Should().Be((false, false, 0));

        using (var on = await app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/tvs/{tvId}", new
        {
            focusModeEnabled = true,
            shortAnimationsEnabled = true,
            restrictedBackgroundPackages = RestrictedApps,
        }))
        {
            on.StatusCode.Should().Be(HttpStatusCode.OK);
            (await TvApp.JsonAsync(on)).GetProperty("restrictedBackgroundPackages").EnumerateArray()
                .Select(p => p.GetString()).Should().Equal("com.exemplo.video");
        }

        var changed = (await TvApp.NextCommandAsync(connection)).GetProperty("body");
        (changed.GetProperty("focusEnabled").GetBoolean(), changed.GetProperty("shortAnimationsEnabled").GetBoolean())
            .Should().Be((true, true));
        changed.GetProperty("restrictedPackages").EnumerateArray().Select(p => p.GetString()).Should().Equal("com.exemplo.video");

        using (var tooMany = await app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/tvs/{tvId}", new
        {
            restrictedBackgroundPackages = Enumerable.Range(0, 101).Select(i => $"com.exemplo.app{i}").ToArray(),
        }))
        {
            tooMany.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        }

        using (var apps = await app.GetAsync($"/api/v1/tv/tvs/{tvId}/apps"))
        {
            apps.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        await using var db = app.Db();
        var trail = await db.CommandAudit.AsNoTracking()
            .Where(a => a.Command == TvCommandNames.CleanupSetting && a.TvId == tvId).Select(a => a.Detail).ToListAsync(Ct);
        trail.Should().Equal("light-settings");
    }

    [Fact]
    public async Task AutoMaintenance_IsOnByDefault_ReachesOnlyAgentsThatAnnounceIt_AndFollowsTheSwitch()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        await BindDefaultAsync(app);
        var samsung = await app.PairAsync("PC Raphael");
        var android = await app.PairAsync("PC Sala");
        var samsungTv = await CreateTvAsync(app, samsung.Slug, "TV Raphael");
        var androidTv = await CreateTvAsync(app, android.Slug, "TV Sala");

        // A Samsung anuncia só a manutenção: a configuração chega mesmo sem a limpeza do Android.
        await using var samsungConnection = await app.ConnectAsync(samsung);
        await samsungConnection.SendHelloAsync("2.0.0", "tv.remote", "tv.kind.samsung", "tv.maintenance.v1");
        var first = (await TvApp.NextCommandAsync(samsungConnection)).GetProperty("body");
        first.GetProperty("maintenanceEnabled").GetBoolean().Should().BeTrue();

        await using var androidConnection = await app.ConnectAsync(android);
        await androidConnection.SendHelloAsync("2.0.0", "tv.remote", "tv.cleanup.automatic.v1");
        (await TvApp.NextCommandAsync(androidConnection)).GetProperty("body")
            .TryGetProperty("maintenanceEnabled", out _).Should().BeFalse();

        using (var off = await app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/tvs/{samsungTv}", new { autoMaintenanceEnabled = false }))
        {
            off.StatusCode.Should().Be(HttpStatusCode.OK);
            (await TvApp.JsonAsync(off)).GetProperty("autoMaintenanceEnabled").GetBoolean().Should().BeFalse();
        }

        (await TvApp.NextCommandAsync(samsungConnection)).GetProperty("body").GetProperty("maintenanceEnabled")
            .GetBoolean().Should().BeFalse();

        await using var db = app.Db();
        (await db.Tvs.AsNoTracking().SingleAsync(t => t.Id == samsungTv, Ct)).AutoMaintenanceEnabled.Should().BeFalse();
        (await db.Tvs.AsNoTracking().SingleAsync(t => t.Id == androidTv, Ct)).AutoMaintenanceEnabled.Should().BeTrue();
        (await db.CommandAudit.AsNoTracking().Where(a => a.TvId == samsungTv).Select(a => a.Detail).ToListAsync(Ct))
            .Should().Contain("auto-maintenance=off");
    }

    [Fact]
    public async Task AutoMaintenance_StopsOnTheOldAgent_AndStartsOnTheNewOne_WhenTheTvChangesComputer_OrIsRemoved()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        await BindDefaultAsync(app);
        var oldAgent = await app.PairAsync("PC Antigo");
        var newAgent = await app.PairAsync("PC Novo");
        var tvId = await CreateTvAsync(app, oldAgent.Slug, "TV Raphael");

        await using var oldConnection = await app.ConnectAsync(oldAgent);
        await oldConnection.SendHelloAsync("2.0.0", "tv.remote", "tv.kind.samsung", "tv.maintenance.v1");
        (await TvApp.NextCommandAsync(oldConnection)).GetProperty("body").GetProperty("maintenanceEnabled")
            .GetBoolean().Should().BeTrue();
        await using var newConnection = await app.ConnectAsync(newAgent);
        await newConnection.SendHelloAsync("2.0.0", "tv.remote", "tv.kind.samsung", "tv.maintenance.v1");
        (await TvApp.NextCommandAsync(newConnection)).GetProperty("body").GetProperty("maintenanceEnabled").GetBoolean().Should().BeFalse();

        using (var moved = await app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/tvs/{tvId}", new { agentSlug = newAgent.Slug }))
        {
            moved.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        // O antigo é mandado parar (um agendamento pendente não pode agir numa TV que deixou de ser dele) e o novo
        // recebe as preferências da TV mesmo sem nenhuma delas ter mudado.
        (await TvApp.NextCommandAsync(oldConnection)).GetProperty("body").GetProperty("maintenanceEnabled")
            .GetBoolean().Should().BeFalse();
        (await TvApp.NextCommandAsync(newConnection)).GetProperty("body").GetProperty("maintenanceEnabled")
            .GetBoolean().Should().BeTrue();

        using (var removed = await app.SendAsync(HttpMethod.Delete, $"/api/v1/tv/tvs/{tvId}"))
        {
            removed.StatusCode.Should().BeOneOf(HttpStatusCode.OK, HttpStatusCode.NoContent);
        }

        (await TvApp.NextCommandAsync(newConnection)).GetProperty("body").GetProperty("maintenanceEnabled")
            .GetBoolean().Should().BeFalse();
    }

    [Fact]
    public async Task CleanupConfig_ForAnAgentWithoutLightSettings_KeepsExactlyTheOldBody()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        await BindDefaultAsync(app);
        var agent = await app.PairAsync("PC Raphael");
        var tvId = await CreateTvAsync(app, agent.Slug, "TV Raphael");

        await using var connection = await app.ConnectAsync(agent);
        await connection.SendHelloAsync("2.0.0", "tv.remote", "tv.cleanup.automatic.v1");
        var first = (await TvApp.NextCommandAsync(connection)).GetProperty("body");
        // O schema antigo tem additionalProperties:false: qualquer campo a mais derrubaria a mensagem inteira.
        first.EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal)
            .Should().Equal("closeBackgroundApps", "deepEnabled", "deepThresholdMb", "lightEnabled");

        using (var on = await app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/tvs/{tvId}", new { focusModeEnabled = true, allowBackgroundAppClosing = true }))
        {
            on.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        var changed = (await TvApp.NextCommandAsync(connection)).GetProperty("body");
        changed.EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal)
            .Should().Equal("closeBackgroundApps", "deepEnabled", "deepThresholdMb", "lightEnabled");
        changed.GetProperty("closeBackgroundApps").GetBoolean().Should().BeTrue();
    }

    [Fact]
    public async Task LightSettings_RefuseAnInvalidAppList_WithAFieldError()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        await BindDefaultAsync(app);
        var agent = await app.PairAsync("PC Sala");
        var tvId = await CreateTvAsync(app, agent.Slug, "TV Sala");

        var invalid = new object?[]
        {
            new string?[] { "com.exemplo.a", null },
            new[] { "semponto" },
            new[] { "com.exemplo; reboot" },
            new[] { "com.exemplo.a", "com.exemplo.a" },
            new[] { "com.android.vending" },
            new[] { "com.google.android.tv.remote.service" },
            Enumerable.Range(0, 101).Select(i => $"com.exemplo.app{i}").ToArray(),
        };
        foreach (var list in invalid)
        {
            using var response = await app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/tvs/{tvId}", new { restrictedBackgroundPackages = list });
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
            (await TvApp.JsonAsync(response)).GetProperty("errors").TryGetProperty("restrictedBackgroundPackages", out _).Should().BeTrue();
        }

        await using var db = app.Db();
        (await db.Tvs.AsNoTracking().SingleAsync(t => t.Id == tvId, Ct)).BackgroundPackages().Should().BeEmpty();
    }

    [Theory]
    [InlineData("tv.kind.samsung")]
    [InlineData("tv.kind.roku")]
    public async Task LightSettings_AreRefusedForANonAndroidTv_ButTurningThemOffIsAccepted(string kind)
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        await BindDefaultAsync(app);
        var agent = await app.PairAsync("PC Raphael");
        var tvId = await CreateTvAsync(app, agent.Slug, "TV Raphael");

        await using var connection = await app.ConnectAsync(agent);
        await connection.SendHelloAsync("2.0.0", "tv.remote", kind);
        await TvApp.WaitUntilAsync(
            () => app.Presence.Get(agent.Slug)?.Capabilities.Contains(kind, StringComparer.Ordinal) == true,
            "capacidade do tipo anunciada");

        using (var on = await app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/tvs/{tvId}", new { shortAnimationsEnabled = true }))
        {
            on.StatusCode.Should().Be(HttpStatusCode.Conflict);
            // Código estável: a tela não pode confundir esta recusa com "computador já em uso" (também 409).
            (await TvApp.JsonAsync(on)).GetProperty("type").GetString().Should().EndWith("/tv-light-settings-unsupported");
        }

        using (var off = await app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/tvs/{tvId}", new { shortAnimationsEnabled = false }))
        {
            off.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        await using var db = app.Db();
        (await db.Tvs.AsNoTracking().SingleAsync(t => t.Id == tvId, Ct)).ShortAnimationsEnabled.Should().BeFalse();
    }

    [Fact]
    public async Task AutomaticCleanupReports_AreStored_AndListedForTheAdministratorWithTheReasonItSkipped()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        var tvId = await BindDefaultAsync(app);
        await using var agent = await app.ConnectAndWaitAsync();

        var requestId = Guid.NewGuid();
        await agent.SendTextAsync(agent.Envelope("tv.cleanup.result.v1", new System.Text.Json.Nodes.JsonObject
        {
            ["requestId"] = requestId.ToString(),
            ["closedApps"] = 0,
            ["closedPackages"] = new System.Text.Json.Nodes.JsonArray(),
            ["memoryBeforeMb"] = null,
            ["memoryAfterMb"] = null,
            ["freedMb"] = null,
            ["failedSteps"] = new System.Text.Json.Nodes.JsonArray(),
            ["at"] = "2026-10-27T12:00:00Z",
            ["kind"] = "deep",
            ["trigger"] = "automatic",
            ["result"] = "skipped",
            ["reason"] = "media-in-use",
            ["durationMs"] = 0,
        }, requestId));

        await TvApp.WaitUntilAsync(() =>
        {
            using var db = app.Db();
            return db.CleanupReports.Any(r => r.TvId == tvId);
        }, "relatório automático gravado");

        using var response = await app.GetAsync($"/api/v1/tv/tvs/{tvId}/cleanup-reports");
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var item = (await TvApp.JsonAsync(response)).GetProperty("items").EnumerateArray().Should().ContainSingle().Subject;
        (item.GetProperty("kind").GetString(), item.GetProperty("trigger").GetString(), item.GetProperty("result").GetString(),
            item.GetProperty("reason").GetString(), item.GetProperty("closedApps").GetInt32())
            .Should().Be(("deep", "automatic", "skipped", "media-in-use", 0));

        using var missing = await app.GetAsync($"/api/v1/tv/tvs/{Guid.NewGuid()}/cleanup-reports");
        missing.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task BackgroundAppClosing_IsChangedOnlyByTheAccountThatOwnsTheTv()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var guest = await app.NewGuestAsync("Convidado", ["module:tv"], 85);

        using (var withoutConfirmation = await app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/tvs/{Guid.NewGuid()}", new { allowBackgroundAppClosing = true }))
        {
            withoutConfirmation.StatusCode.Should().Be(HttpStatusCode.NotFound);
        }

        using var authenticator = await ConfirmedOwnerAsync(app);
        var defaultTvId = await BindDefaultAsync(app);
        using (var asGuest = await app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/tvs/{defaultTvId}", new { allowBackgroundAppClosing = true }, guest.Login.AccessToken))
        {
            asGuest.StatusCode.Should().Be(HttpStatusCode.NotFound);
        }

        await using var db = app.Db();
        (await db.Tvs.AsNoTracking().SingleAsync(t => t.Id == defaultTvId, Ct)).AllowBackgroundAppClosing.Should().BeFalse();
    }

}
