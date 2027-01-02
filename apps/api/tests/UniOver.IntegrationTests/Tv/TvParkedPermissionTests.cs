using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// The acceptance that a PC said its TV needs is about that PC on that TV: it ends when the PC goes to another TV, and so does
/// everything else that was known of the TV through the PC.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TvParkedPermissionTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task ATvWithAPcThatNeedsTheAcceptance_IsStillPending()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        await using var agent = await scene.Phone.ConnectAsync();

        await SayNeededAsync(scene, agent, scene.Other!.Value);

        (await PendingAsync(scene)).Should().Equal(scene.Other.Value);
        (await IsNeededInTheListAsync(scene, scene.Other.Value)).Should().BeTrue();
    }

    [Fact]
    public async Task AParkedTv_IsNotPending()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        var other = scene.Other!.Value;
        await using var agent = await scene.Phone.ConnectAsync();
        await SayNeededAsync(scene, agent, other);

        await scene.OpenAndSelectAsync(agent);

        (await PendingAsync(scene)).Should().BeEmpty();
        (await IsNeededInTheListAsync(scene, other)).Should().BeFalse();
        (await TvRouteOwnership.ReadAsync(app, other))!.PermissionNeeded.Should().BeFalse("the PC that said it is on another TV");
    }

    [Fact]
    public async Task ATvParkedBeforeThisVersion_IsNotPending()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        await using var agent = await scene.Phone.ConnectAsync();
        await ParkAsBeforeAsync(scene, agent);

        (await PendingAsync(scene)).Should().BeEmpty();
        (await IsNeededInTheListAsync(scene, scene.Other!.Value)).Should().BeFalse();
    }

    [Fact]
    public async Task APcThatTakesATvBack_DoesNotInheritTheOldNeed_AndItsOwnReportMarksItAgain()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        var other = scene.Other!.Value;
        await using var agent = await scene.Phone.ConnectAsync();
        await ParkAsBeforeAsync(scene, agent);

        await scene.OpenAndSelectAsync(agent, other, TvOpenScene.OtherTv);

        (await PendingAsync(scene)).Should().BeEmpty();
        (await IsNeededInTheListAsync(scene, other)).Should().BeFalse();

        await SayNeededAsync(scene, agent, other);

        (await PendingAsync(scene)).Should().Equal(other);
    }

    [Fact]
    public async Task AParkedTv_DoesNotShowTheStateOfItsFormerPc()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        var other = scene.Other!.Value;
        await using var agent = await scene.Phone.ConnectAsync();
        await ReportAsync(scene, agent, other, "com.exemplo.antes");

        await scene.OpenAndSelectAsync(agent);
        ShouldBeOfNoPc(await scene.StateAsync(other));

        // What the PC says from here on is about the TV it has now.
        await ReportAsync(scene, agent, scene.Phone.Tv, "com.exemplo.depois");
        ShouldBeOfNoPc(await scene.StateAsync(other));
        ShouldBeOfNoPc(await FirstStateOfTheStreamAsync(scene, other));
        var listed = await scene.ListedAsync(other);
        listed.GetProperty("online").GetBoolean().Should().BeFalse();
        listed.GetProperty("capabilities").GetArrayLength().Should().Be(0);
        listed.GetProperty("agentSlug").ValueKind.Should().Be(JsonValueKind.Null);
        listed.GetProperty("link").ValueKind.Should().Be(JsonValueKind.Null);
    }

    private static void ShouldBeOfNoPc(JsonElement state)
    {
        state.GetProperty("agentLinked").GetBoolean().Should().BeFalse();
        state.GetProperty("agentOnline").GetBoolean().Should().BeFalse();
        state.GetProperty("power").GetString().Should().Be("unknown");
        state.GetProperty("connection").GetString().Should().Be("disconnected");
        state.GetProperty("app").ValueKind.Should().Be(JsonValueKind.Null);
        state.GetProperty("volume").ValueKind.Should().Be(JsonValueKind.Null);
        state.GetProperty("link").GetProperty("state").GetString().Should().Be("pc_offline");
    }

    private static async Task<JsonElement> FirstStateOfTheStreamAsync(TvOpenScene scene, Guid tv)
    {
        using var response = await scene.App.OpenEventsAsync(await scene.App.StreamTicketAsync(scene.Bearer), $"?tvId={tv}");
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        using var reader = new SseReader(await response.Content.ReadAsStreamAsync(Ct));
        var frame = (await reader.NextAsync())!;
        frame.EventType.Should().Be("tv.state");
        return frame.Data!.Value;
    }

    private static async Task ReportAsync(TvOpenScene scene, FakeAgent agent, Guid tv, string package)
    {
        await agent.SendTextAsync(agent.Envelope("tv.state.v1", TvApp.StateBody(app: package)));
        await TvApp.WaitUntilAsync(async () => (await scene.StateAsync(tv)).GetProperty("app").GetString() == package, "state");
    }

    private static async Task SayNeededAsync(TvOpenScene scene, FakeAgent agent, Guid tv)
    {
        await agent.SendTextAsync(agent.Envelope("tv.permission.v1", new JsonObject { ["state"] = "needed", ["at"] = "2026-12-31T12:00:00Z" }));
        await TvApp.WaitUntilAsync(async () => (await TvRouteOwnership.ReadAsync(scene.App, tv))!.PermissionNeeded, "need");
    }

    /// <summary>The PC leaves the other TV, whose record keeps the need, as the versions that did not clear it left it.</summary>
    private static async Task ParkAsBeforeAsync(TvOpenScene scene, FakeAgent agent)
    {
        await scene.OpenAndSelectAsync(agent);
        await scene.App.ExecuteSqlAsync($"UPDATE tv.tvs SET permission_needed = true, permission_changed_at = now() WHERE id = '{scene.Other}'");
    }

    private static async Task<List<Guid>> PendingAsync(TvOpenScene scene)
    {
        using var response = await scene.App.GetAsync("/api/v1/tv/permission", scene.Bearer);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return [.. (await TvApp.JsonAsync(response)).GetProperty("items").EnumerateArray().Select(item => item.GetProperty("tvId").GetGuid())];
    }

    private static async Task<bool> IsNeededInTheListAsync(TvOpenScene scene, Guid tv) =>
        (await scene.ListedAsync(tv)).GetProperty("permissionNeeded").GetBoolean();
}
