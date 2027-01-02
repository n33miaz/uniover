using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Tv.Domain;

namespace UniOver.IntegrationTests.Tv;

public sealed partial class SiriTests
{
    [Fact]
    public async Task PowerOff_OfATvItsPcHasLeft_IsRefused_AndThePcGetsNothing()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        var setup = await SetUpAsync(app);
        var token = await NewTokenAsync(app, setup);
        await agent.SendHelloAsync("1.0.0", "tv.remote", "tv.kind.android", "tv.power.off.v1", "tv.power.off.target.v1");
        await TvApp.WaitUntilAsync(
            () => app.Presence.Get(TvApp.AgentSlug)?.Capabilities.Contains("tv.power.off.target.v1") == true, "agent capabilities");
        await app.ExecuteSqlAsync(
            $"UPDATE tv.tvs SET owner_id = '{setup.OwnerId}', parked_on = agent_slug, agent_slug = NULL, nearby_id = '0f1e2d3c4b5a6978' WHERE id = '{setup.TvId}'");

        using var response = await Within(TriggerAsync(app, token, new { action = "power_off" }));

        response.StatusCode.Should().Be(HttpStatusCode.UnprocessableEntity);
        await using var db = app.Db();
        (await db.CommandAudit.AnyAsync(a => a.Command == TvCommandNames.PowerOff, TestContext.Current.CancellationToken)).Should().BeFalse("nothing was sent");
    }
}
