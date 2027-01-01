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
    public async Task OnlyTheComputerSwitch_AsksForAPasskeyConfirmation_NoTvCommandDoes()
    {
        await using var app = await TvApp.StartAsync(postgres);

        var tvRoutes = app.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>()
            .Where(r => (r.RoutePattern.RawText ?? string.Empty).StartsWith("/api/v1/tv/", StringComparison.Ordinal))
            .ToList();

        tvRoutes.Should().NotBeEmpty();

        // Comandar a TV nunca pede a passkey; trocar o computador ou a filiação de uma TV é administração perigosa.
        var adminPatterns = TvPermissionMap.AdminRoutes.Select(r => r.Pattern).ToHashSet(StringComparer.Ordinal);
        tvRoutes.Where(r => !adminPatterns.Contains(r.RoutePattern.RawText!))
            .SelectMany(r => r.Metadata.GetOrderedMetadata<IAuthorizeData>())
            .Should().NotContain(a => a.Policy != null && a.Policy.StartsWith(StepUp.PolicyPrefix, StringComparison.Ordinal));
        tvRoutes.SelectMany(r => r.Metadata.GetOrderedMetadata<IAuthorizeData>())
            .Where(a => a.Policy != null && a.Policy.StartsWith(StepUp.PolicyPrefix, StringComparison.Ordinal))
            .Select(a => a.Policy)
            .Should().OnlyContain(policy => policy == StepUp.Policy(TvAuth.BindAgentAction) || policy == StepUp.Policy(TvAuth.SiriTokenAction));
        RouteInspector.Violations(tvRoutes).Should().BeEmpty();
    }

    [Fact]
    public async Task Wake_IsAccepted_WithoutWaitingForAReply_AndDoesNotCreateAuditWhileKeysDo()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();

        using var response = await Within(app.PostAsync("/api/v1/tv/wake"));

        response.StatusCode.Should().Be(HttpStatusCode.Accepted);
        var command = await TvApp.NextCommandAsync(agent);
        command.GetProperty("type").GetString().Should().Be("tv.wake.v1");

        await using var db = app.Db();
        (await db.CommandAudit.CountAsync(Ct)).Should().Be(0);

        var keyRequest = app.PostAsync("/api/v1/tv/keys", new { key = "HOME" });
        var key = await TvApp.NextCommandAsync(agent);
        key.GetProperty("type").GetString().Should().Be("tv.key.v2");
        await TvApp.ReplyAsync(agent, key);
        using var keyResponse = await Within(keyRequest);

        keyResponse.StatusCode.Should().Be(HttpStatusCode.OK);
        (await db.CommandAudit.SingleAsync(Ct)).Command.Should().Be("tv.key");
    }

    [Fact]
    public async Task Wake_WithTheAgentOffline_Returns503()
    {
        await using var app = await TvApp.StartAsync(postgres);
        app.PassReconnectGrace();

        using var response = await app.PostAsync("/api/v1/tv/wake");

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
    }

    [Fact]
    public async Task WakeAuditMigration_RemovesOnlyTechnicalPrewarmRows()
    {
        var database = await postgres.CreateDatabaseAsync();
        await using var db = TvApp.CreateContext(database.OwnerConnection);
        await db.Database.MigrateAsync("20261031221403_AddTvFocusPackages", Ct);

        await db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO tv.command_audit (id, tv_id, user_id, command, ok, occurred_at)
            VALUES ({Guid.NewGuid()}, {Guid.NewGuid()}, {Guid.NewGuid()}, {"tv.wake"}, {true}, now()),
                   ({Guid.NewGuid()}, {Guid.NewGuid()}, {Guid.NewGuid()}, {"tv.key"}, {true}, now())
            """, Ct);

        await db.Database.MigrateAsync(Ct);

        var commands = await db.CommandAudit.AsNoTracking().Select(entry => entry.Command).ToListAsync(Ct);
        commands.Should().Equal("tv.key");
    }

    [Fact]
    public async Task EveryCommandRoute_WithoutLogin_Returns401()
    {
        await using var app = await TvApp.StartAsync(postgres);

        foreach (var (method, url) in new[]
        {
            (HttpMethod.Post, "/api/v1/tv/keys"), (HttpMethod.Post, "/api/v1/tv/text"), (HttpMethod.Post, "/api/v1/tv/power/off"),
            (HttpMethod.Post, "/api/v1/tv/wake"), (HttpMethod.Post, "/api/v1/tv/shortcuts/refresh"), (HttpMethod.Post, "/api/v1/tv/cleanup"),
            (HttpMethod.Post, $"/api/v1/tv/shortcuts/{Guid.NewGuid()}/launch"), (HttpMethod.Patch, $"/api/v1/tv/shortcuts/{Guid.NewGuid()}"),
            (HttpMethod.Get, "/api/v1/tv/state"), (HttpMethod.Get, "/api/v1/tv/shortcuts"), (HttpMethod.Get, "/api/v1/tv/commands/recent"),
        })
        {
            using var response = await app.SendAsync(method, url, bearer: null);
            response.StatusCode.Should().Be(HttpStatusCode.Unauthorized, $"{method} {url}");
        }
    }
}
