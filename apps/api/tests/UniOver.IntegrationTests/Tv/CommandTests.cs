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

[Collection(PostgresGroup.Name)]
public sealed partial class CommandTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<T> Within<T>(Task<T> task) => await task.WaitAsync(FakeAgent.Patience, Ct);

    private static async Task<Guid> UserIdAsync(TvApp app)
    {
        using var response = await app.GetAsync("/api/v1/identity/me");
        response.EnsureSuccessStatusCode();
        return (await TvApp.JsonAsync(response)).GetProperty("id").GetGuid();
    }

    private static async Task DeclarePowerOffAsync(TvApp app, FakeAgent agent)
    {
        await agent.SendHelloAsync("1.0.0", "tv.remote", "tv.kind.android", "tv.power.off.v1");
        await TvApp.WaitUntilAsync(
            () => app.Presence.Get(TvApp.AgentSlug)?.Capabilities.Contains("tv.power.off.v1") == true, "capacidades do agente");
    }
}
