using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Guards;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv;

namespace UniOver.IntegrationTests.Tv;

public sealed partial class CommandTests
{
    [Fact]
    public async Task Commands_PastTheConfiguredLimit_Return429WithRetryAfter()
    {
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions { CommandsPermitted = 3 });
        app.PassReconnectGrace();

        for (var i = 0; i < 3; i++)
        {
            using var allowed = await app.PostAsync("/api/v1/tv/keys", new { key = "HOME" });
            allowed.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable, "o agente está fora, mas o limite ainda não estourou");
        }

        using var limited = await app.PostAsync("/api/v1/tv/keys", new { key = "HOME" });

        limited.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
        limited.Headers.RetryAfter.Should().NotBeNull();
    }

    [Fact]
    public async Task CommandsLimit_IsPerUser_SoTwoUsersDoNotShareABucket()
    {
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions { CommandsPermitted = 3 });
        app.PassReconnectGrace();
        var otherId = Guid.NewGuid();
        await app.ShareDefaultTvAsync(otherId);
        var other = app.OtherUserToken(otherId);

        for (var i = 0; i < 3; i++)
        {
            using var allowed = await app.PostAsync("/api/v1/tv/keys", new { key = "HOME" });
            allowed.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        }

        using var first = await app.PostAsync("/api/v1/tv/keys", new { key = "HOME" });
        first.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);

        // Mesmo IP, outro usuário: balde próprio, ainda com as três chamadas inteiras.
        for (var i = 0; i < 3; i++)
        {
            using var second = await app.PostAsync("/api/v1/tv/keys", new { key = "HOME" }, bearer: other);
            second.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable, $"o usuário novo está na chamada {i + 1} de 3");
        }

        using var secondLimited = await app.PostAsync("/api/v1/tv/keys", new { key = "HOME" }, bearer: other);
        secondLimited.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
    }

    [Fact]
    public async Task RecentCommands_ListsTheLatestFirst_AndValidatesTheLimit()
    {
        await using var app = await TvApp.StartAsync(postgres);
        app.PassReconnectGrace();
        foreach (var key in new[] { "HOME", "BACK", "MENU" })
        {
            (await app.PostAsync("/api/v1/tv/keys", new { key })).Dispose();
            app.Time.Advance(TimeSpan.FromSeconds(1));
        }

        using var response = await app.GetAsync("/api/v1/tv/commands/recent?limit=2");

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var items = await TvApp.JsonAsync(response);
        items.GetArrayLength().Should().Be(2);
        items[0].GetProperty("detail").GetString().Should().Be("MENU");
        items[1].GetProperty("detail").GetString().Should().Be("BACK");
        items[0].GetProperty("command").GetString().Should().Be("tv.key");
        items[0].TryGetProperty("ip", out _).Should().BeFalse();

        using var bad = await app.GetAsync("/api/v1/tv/commands/recent?limit=0");
        bad.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task CommandAudit_IsOnlyAppendedByTheApplication_AndTheRetentionIsTheDatabaseFunction()
    {
        await using var app = await TvApp.StartAsync(postgres);
        app.PassReconnectGrace();
        await app.ExecuteSqlAsync(
            "INSERT INTO tv.command_audit (id, tv_id, user_id, command, ok, occurred_at) " +
            "SELECT gen_random_uuid(), '00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'tv.key', true, now() - interval '40 days' FROM generate_series(1, 20)");
        await app.ExecuteSqlAsync(
            "INSERT INTO tv.command_audit (id, tv_id, user_id, command, ok, occurred_at) " +
            "SELECT gen_random_uuid(), '00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'tv.key', true, now() - (g * interval '1 second') - interval '1 hour' FROM generate_series(1, 5010) g");

        (await app.PostAsync("/api/v1/tv/keys", new { key = "HOME" })).Dispose();

        // Gravar um comando não apaga nada: a aplicação não tem DELETE, e a trilha também não tem mais teto de linhas.
        await using (var db = app.Db())
        {
            (await db.CommandAudit.CountAsync(a => a.OccurredAt < DateTimeOffset.UtcNow.AddDays(-30), Ct)).Should().Be(20, "só a função de retenção apaga");
            (await db.CommandAudit.CountAsync(Ct)).Should().Be(20 + 5010 + 1);
            (await db.CommandAudit.CountAsync(a => a.Detail == "HOME", Ct)).Should().Be(1);
        }

        // A função (chamada pelo serviço de retenção, com o papel da aplicação) apaga só o que passou do prazo.
        var removed = await UniOver.IntegrationTests.Audit.AuditKit.ScalarAsync(app.Database.RuntimeConnection, "SELECT tv.purge_audit(30)");

        removed.Should().Be(20);
        await using var after = app.Db();
        (await after.CommandAudit.CountAsync(a => a.OccurredAt < DateTimeOffset.UtcNow.AddDays(-30), Ct)).Should().Be(0);
        (await after.CommandAudit.CountAsync(Ct)).Should().Be(5010 + 1, "o recente fica, sem teto de linhas");
    }

}
