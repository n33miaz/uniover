using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv.Domain;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// The PC of a TV was given another one in the search, and the record of the first TV stays without a PC. Only a valid request that names
/// that record gives it the chosen TV.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TvReplacementTests(PostgresFixture postgres)
{
    private const string Chosen = "1111222233334444";
    private const string Permission = "permission/request";
    private const string Lease = "permission/lease";
    private const string Pair = "pair";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static object Valid(string route) => route == Lease ? new { leaseId = Guid.NewGuid(), active = true } : new { };

    private static Task<HttpResponseMessage> AskAsync(TvOpenScene scene, string route, object body, Guid? tv) =>
        scene.App.PostAsync($"/api/v1/tv/{route}{(tv is null ? "" : $"?tvId={tv}")}", body, scene.Bearer);

    /// <summary>
    /// The PC tells none of the capabilities of the three routes, so each one answers at once when it has the PC: 200 for the lease and 409
    /// for the others.
    /// </summary>
    private static async Task<FakeAgent> ChosenAsync(TvOpenScene scene)
    {
        var agent = await TvSharedPc.ConnectAsync(
            scene.App, scene.Phone.Pc, "tv.remote", "tv.kind.samsung", "tv.discovery.v1", "tv.select.v1", "tv.target.v1");
        await TvOpenScene.SelectedAsync(
            agent, scene.App.PostAsync(TvSharedPc.SelectUrl, new { agentSlug = scene.Phone.Pc.Slug, tvId = Chosen }, scene.Bearer), Chosen);
        await scene.ShouldBeParkedAsync();
        return agent;
    }

    private static async Task<List<CommandAuditEntry>> ReplacementsAsync(TvApp app)
    {
        await using var db = app.Db();
        return await db.CommandAudit.AsNoTracking().Where(a => a.Command == TvCommandNames.ConfigBind).ToListAsync(Ct);
    }

    private static async Task ShouldBeReplacedOnceAsync(TvOpenScene scene)
    {
        var tv = (await TvRouteOwnership.ReadAsync(scene.App, scene.Other!.Value))!;
        (tv.AgentSlug, tv.NearbyId, tv.ParkedOn).Should().Be((scene.Phone.Pc.Slug, Chosen, null));
        var entry = (await ReplacementsAsync(scene.App)).Should().ContainSingle().Subject;
        (entry.UserId, entry.AgentId, entry.TvId, entry.Detail, entry.Ok)
            .Should().Be((scene.Phone.Owner.UserId, scene.Phone.Pc.Slug, scene.Other.Value, scene.Phone.Pc.Slug, true));
    }

    [Theory]
    [InlineData(Permission)]
    [InlineData(Lease)]
    [InlineData(Pair)]
    public async Task ARequestThatNamesNoTv_LeavesTheRecordAsItIs_AlsoWhenItIsTheDefaultTv(string route)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        using (var opensOn = await app.SendAsync(HttpMethod.Put, $"/api/v1/tv/tvs/{scene.Other}/default", bearer: scene.Bearer))
        {
            opensOn.IsSuccessStatusCode.Should().BeTrue();
        }

        await using var agent = await ChosenAsync(scene);

        using var refused = await TvSharedPc.Within(AskAsync(scene, route, Valid(route), tv: null));

        refused.StatusCode.Should().Be(HttpStatusCode.UnprocessableEntity);
        await scene.ShouldBeParkedAsync();
        (await ReplacementsAsync(app)).Should().BeEmpty();
    }

    public static TheoryData<string, object> Malformed => new()
    {
        { Pair, new { code = "12" } },
        { Pair, new { code = "A1B2C3", cancel = true } },
        { Lease, new { leaseId = Guid.Empty, active = true } },
    };

    [Theory]
    [MemberData(nameof(Malformed), DisableDiscoveryEnumeration = true)]
    public async Task AMalformedRequest_IsRefused_AndLeavesTheRecordAsItIs(string route, object body)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        await using var agent = await ChosenAsync(scene);

        using var refused = await TvSharedPc.Within(AskAsync(scene, route, body, scene.Other));

        refused.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        await scene.ShouldBeParkedAsync();
        (await ReplacementsAsync(app)).Should().BeEmpty();
    }

    [Theory]
    [InlineData(Permission, HttpStatusCode.Conflict)]
    [InlineData(Lease, HttpStatusCode.OK)]
    [InlineData(Pair, HttpStatusCode.Conflict)]
    public async Task AValidRequestThatNamesTheRecord_ReplacesItsTvOnce_WithOneAuditEntry(string route, HttpStatusCode onThePc)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        await using var agent = await ChosenAsync(scene);

        for (var turn = 0; turn < 2; turn++)
        {
            using var answer = await TvSharedPc.Within(AskAsync(scene, route, Valid(route), scene.Other));
            answer.StatusCode.Should().Be(onThePc);
        }

        await ShouldBeReplacedOnceAsync(scene);
    }

    [Fact]
    public async Task TwoRequestsTogether_ReplaceTheTvOnce()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        await using var agent = await ChosenAsync(scene);

        var answers = await TvSharedPc.Within(Task.WhenAll(
            AskAsync(scene, Lease, Valid(Lease), scene.Other), AskAsync(scene, Lease, Valid(Lease), scene.Other)));

        answers.Should().OnlyContain(a => a.StatusCode == HttpStatusCode.OK);
        foreach (var answer in answers)
        {
            answer.Dispose();
        }

        await ShouldBeReplacedOnceAsync(scene);
    }
}
