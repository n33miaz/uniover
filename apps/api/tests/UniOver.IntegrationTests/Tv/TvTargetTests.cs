using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv.Domain;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// A request that makes a TV ask something names the TV it is for (<c>tv.target.v1</c>), by the opaque id of the one a person chose.
/// The PC that drives another TV refuses it, and the wrong TV asks nothing.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TvTargetTests(PostgresFixture postgres)
{
    private const string Chosen = "a1b2c3d4e5f60718";
    private const string Other = "f0e1d2c3b4a59687";
    private const string PermissionUrl = "/api/v1/tv/permission/request";
    private const string PairUrl = "/api/v1/tv/pair";

    private static readonly string[] _knowsTarget =
        ["tv.remote", "tv.kind.samsung", "tv.discovery.v1", "tv.select.v1", "tv.permission.v1", "tv.pair.v1", "tv.target.v1"];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static Task<HttpResponseMessage> Within(Task<HttpResponseMessage> task) => TvSharedPc.Within(task);

    /// <summary>The person picks the TV in the list; the agent answers what <paramref name="result"/> says.</summary>
    private static async Task<string?> SelectAsync(
        TvApp app, FakeAgent agent, string slug, string tvId, JsonObject? result = null, string? bearer = "")
    {
        var request = app.PostAsync(TvSharedPc.SelectUrl, new { agentSlug = slug, tvId }, bearer);
        await TvSharedPc.AnswerAsync(agent, "tv.select.v1", result);
        using var response = await Within(request);
        return (await TvApp.JsonAsync(response)).GetProperty("status").GetString();
    }

    /// <summary>What the agent receives for the request, which it then answers with <paramref name="result"/>.</summary>
    private static async Task<(JsonElement Body, HttpStatusCode Status, string? AgentError)> AskAsync(
        TvApp app, FakeAgent agent, string url, object? body = null, JsonObject? result = null, string? bearer = "")
    {
        var request = app.PostAsync(url, body ?? new { }, bearer);
        var command = await TvSharedPc.Within(TvApp.NextCommandAsync(agent));
        await TvApp.ReplyAsync(agent, command, result);
        using var response = await Within(request);
        var answer = await TvApp.JsonAsync(response);
        return (
            command.GetProperty("body"), response.StatusCode,
            answer.TryGetProperty("agentError", out var code) ? code.GetString() : null);
    }

    private static async Task ShouldNameAsync(TvApp app, FakeAgent agent, string url, string? tvId)
    {
        var (body, status, _) = await AskAsync(app, agent, url);
        status.Should().Be(HttpStatusCode.OK);
        body.GetRawText().Should().Be(tvId is null ? "{}" : $$"""{"tvId":"{{tvId}}"}""");
    }

    private static async Task SearchAsync(TvApp app, FakeAgent agent, string slug, string controlled, string? bearer = "")
    {
        var request = app.GetAsync($"{TvSharedPc.NearbyUrl}?agent={slug}", bearer);
        var command = await TvSharedPc.Within(TvApp.NextCommandAsync(agent));
        await agent.SendTextAsync(agent.Envelope(
            "tv.discovery.v1",
            new JsonObject
            {
                ["requestId"] = command.GetProperty("body").GetProperty("requestId").GetGuid(),
                ["tvs"] = new JsonArray(
                    new JsonObject { ["id"] = controlled, ["kind"] = "samsung", ["name"] = "Sala", ["controlled"] = true },
                    new JsonObject { ["id"] = "0011223344556677", ["kind"] = "samsung", ["name"] = "Quarto", ["controlled"] = false }),
                ["at"] = "2026-12-31T12:00:00Z",
            },
            command.GetProperty("id").GetGuid()));
        await TvApp.ReplyAsync(agent, command);
        using var response = await Within(request);
        (await TvApp.JsonAsync(response)).GetProperty("status").GetString().Should().Be("ok");
    }

    private static async Task<string?> StoredAsync(TvApp app, string slug)
    {
        await using var db = app.Db();
        return await db.Database.SqlQuery<string?>($"""SELECT nearby_id AS "Value" FROM tv.tvs WHERE agent_slug = {slug}""").SingleAsync(Ct);
    }

    private static Task StoreAsync(TvApp app, string slug, string id) =>
        app.ExecuteSqlAsync($"UPDATE tv.tvs SET nearby_id = '{id}' WHERE agent_slug = '{slug}'");

    [Theory]
    [InlineData(PermissionUrl)]
    [InlineData(PairUrl)]
    public async Task APcThatMovedToAnotherTvByItself_RefusesTheRequest_AndTheReasonArrives(string url)
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await TvSharedPc.ConnectAsync(app, app.Agent, _knowsTarget);
        var tv = await TvSharedPc.TvOnAsync(app, app.Agent.Slug);
        (await SelectAsync(app, agent, app.Agent.Slug, Chosen)).Should().Be("ok");
        await ShouldNameAsync(app, agent, $"{PermissionUrl}?tvId={tv}", Chosen);
        // The PC now drives another TV and a search says so: what the person chose is still what the request is for.
        await SearchAsync(app, agent, app.Agent.Slug, controlled: Other);

        var (body, status, reason) = await AskAsync(app, agent, $"{url}?tvId={tv}", result: TvApp.Failed("tv_not_selected"));

        body.GetRawText().Should().Be($$"""{"tvId":"{{Chosen}}"}""");
        status.Should().Be(HttpStatusCode.BadGateway);
        reason.Should().Be("tv_not_selected");
    }

    [Theory]
    [InlineData(PermissionUrl)]
    [InlineData(PairUrl)]
    public async Task ASwitchThroughTheApi_IsFollowedByTheNextRequest(string url)
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await TvSharedPc.ConnectAsync(app, app.Agent, _knowsTarget);
        var tv = await TvSharedPc.TvOnAsync(app, app.Agent.Slug);
        (await SelectAsync(app, agent, app.Agent.Slug, Chosen)).Should().Be("ok");
        (await SelectAsync(app, agent, app.Agent.Slug, Other)).Should().Be("ok");

        await ShouldNameAsync(app, agent, $"{url}?tvId={tv}", Other);
    }

    [Theory]
    [InlineData(PermissionUrl, "old-agent")]
    [InlineData(PairUrl, "old-agent")]
    [InlineData(PermissionUrl, "no-id")]
    [InlineData(PairUrl, "no-id")]
    [InlineData(PermissionUrl, "other-pattern")]
    [InlineData(PairUrl, "other-pattern")]
    public async Task WithoutTheCapability_OrAnIdThatServes_TheFieldIsAbsent(string url, string why)
    {
        await using var app = await TvApp.StartAsync(postgres);
        string[] capabilities = why == "old-agent" ? [.. _knowsTarget.Where(c => c != "tv.target.v1")] : _knowsTarget;
        await using var agent = await TvSharedPc.ConnectAsync(app, app.Agent, capabilities);
        if (why != "no-id") await StoreAsync(app, app.Agent.Slug, why == "old-agent" ? Chosen : "TV-da-Sala");

        await ShouldNameAsync(app, agent, url, null);
    }

    [Fact]
    public async Task ThePairingCode_NamesTheTv_AndGivingUpDoesNot()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await TvSharedPc.ConnectAsync(app, app.Agent, _knowsTarget);
        await StoreAsync(app, app.Agent.Slug, Chosen);

        var (finish, _, _) = await AskAsync(app, agent, PairUrl, new { code = "A1B2C3" });
        finish.GetProperty("tvId").GetString().Should().Be(Chosen);
        var (cancel, _, _) = await AskAsync(app, agent, PairUrl, new { cancel = true });
        cancel.GetRawText().Should().Be("""{"cancel":true}""");
    }

    [Theory]
    [InlineData(PermissionUrl, "tv_not_selected")]
    [InlineData(PermissionUrl, "tv_standby")]
    [InlineData(PermissionUrl, "permission_refused")]
    [InlineData(PermissionUrl, "agent_stopping")]
    [InlineData(PairUrl, "tv_not_selected")]
    [InlineData(PairUrl, "agent_stopping")]
    public async Task EachReasonOfTheAgent_ReachesTheClientAsItsOwnCode(string url, string code)
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await TvSharedPc.ConnectAsync(app, app.Agent, _knowsTarget);

        var (_, status, reason) = await AskAsync(app, agent, url, result: TvApp.Failed(code));

        (status, reason).Should().Be((HttpStatusCode.BadGateway, code));
    }

    [Theory]
    [InlineData("tv_not_found", Chosen)]
    [InlineData("select_failed", null)]
    public async Task ASwitchThatFailed_KeepsTheIdOnlyWhenThePcSurelyStayed(string code, string? expected)
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await TvSharedPc.ConnectAsync(app, app.Agent, _knowsTarget);
        var tv = await TvSharedPc.TvOnAsync(app, app.Agent.Slug);
        (await SelectAsync(app, agent, app.Agent.Slug, Chosen)).Should().Be("ok");

        await SelectAsync(app, agent, app.Agent.Slug, Other, TvApp.Failed(code));

        if (expected is not null)
        {
            await ShouldNameAsync(app, agent, $"{PermissionUrl}?tvId={tv}", expected);
            return;
        }

        // In doubt the saved TV has no PC, and the request goes nowhere.
        using var refused = await Within(app.PostAsync($"{PermissionUrl}?tvId={tv}", new { }));
        refused.StatusCode.Should().Be(HttpStatusCode.UnprocessableEntity);
    }

    [Fact]
    public async Task ASwitchWhoseAnswerIsLost_LeavesThePcWithoutATv()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await TvSharedPc.ConnectAsync(app, app.Agent, _knowsTarget);
        (await SelectAsync(app, agent, app.Agent.Slug, Chosen)).Should().Be("ok");

        var request = app.PostAsync(TvSharedPc.SelectUrl, new { agentSlug = app.Agent.Slug, tvId = Other });
        (await TvSharedPc.Within(TvApp.NextCommandAsync(agent))).GetProperty("type").GetString().Should().Be("tv.select.v1");
        // Before the answer, so a request that is dropped or an API that stops here leaves no TV on a PC that may be on another.
        (await IsOnATvAsync()).Should().BeFalse();
        using var response = await app.AdvanceWhilePendingAsync(request);

        (await TvApp.JsonAsync(response)).GetProperty("status").GetString().Should().Be("failed");
        (await IsOnATvAsync()).Should().BeFalse();

        async Task<bool> IsOnATvAsync()
        {
            await using var db = app.Db();
            return await db.Tvs.AnyAsync(t => t.AgentSlug == app.Agent.Slug, Ct);
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ANewTv_KeepsTheIdOfTheOneChosenInTheSearch(bool switched)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await TvSharedPc.PersonAsync(app, "Prima", 61);
        var bearer = person.Login.AccessToken;
        var pc = await TvRouteOwnership.PcOfAsync(app, person.UserId, "PC da Prima");
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, person);
        await using var agent = await TvSharedPc.ConnectAsync(app, pc, _knowsTarget);
        if (switched) (await SelectAsync(app, agent, pc.Slug, Chosen, bearer: bearer)).Should().Be("ok");
        else await SearchAsync(app, agent, pc.Slug, controlled: Chosen, bearer);

        using (var created = await TvSharedPc.CreateAsync(app, pc.Slug, bearer))
        {
            created.StatusCode.Should().Be(HttpStatusCode.OK);
            (await created.Content.ReadAsStringAsync(Ct)).Should().NotContain(Chosen, "no screen needs the id");
        }

        (await StoredAsync(app, pc.Slug)).Should().Be(Chosen);
        await using var db = app.Db();
        (await db.CommandAudit.AnyAsync(a => a.Detail != null && a.Detail.Contains(Chosen), Ct)).Should().BeFalse();
    }

    [Fact]
    public async Task ASearchAlone_NeverGivesAnIdToATvThatExists()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await TvSharedPc.ConnectAsync(app, app.Agent, _knowsTarget);

        await SearchAsync(app, agent, app.Agent.Slug, controlled: Chosen);

        await ShouldNameAsync(app, agent, PermissionUrl, null);
    }

    [Fact]
    public async Task AnotherPc_ForgetsTheId()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await TvSharedPc.PersonAsync(app, "Prima", 62);
        var tv = await TvRouteOwnership.TvOfAsync(app, person.UserId);
        var former = (await TvRouteOwnership.ReadAsync(app, tv))!.AgentSlug;
        await StoreAsync(app, former, Chosen);
        var next = await TvRouteOwnership.PcOfAsync(app, person.UserId, "PC novo");
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, person);

        using var moved = await app.SendAsync(
            HttpMethod.Patch, $"{TvRouteOwnership.TvsUrl}/{tv}", new { agentSlug = next.Slug }, person.Login.AccessToken);

        moved.StatusCode.Should().Be(HttpStatusCode.OK);
        (await StoredAsync(app, next.Slug)).Should().BeNull();
    }

    [Fact]
    public async Task OfTwoAccounts_OneNeverSetsNorReadsTheIdOfTheTvOfTheOther()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await TvSharedPc.PersonAsync(app, "Prima", 63);
        var stranger = await TvSharedPc.PersonAsync(app, "Vizinho", 64);
        var pc = await TvRouteOwnership.PcOfAsync(app, person.UserId, "PC da Prima");
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, person);
        await using var agent = await TvSharedPc.ConnectAsync(app, pc, _knowsTarget);
        (await SelectAsync(app, agent, pc.Slug, Chosen, bearer: person.Login.AccessToken)).Should().Be("ok");
        (await TvSharedPc.CreateAsync(app, pc.Slug, person.Login.AccessToken)).StatusCode.Should().Be(HttpStatusCode.OK);
        var tv = await TvSharedPc.TvOnAsync(app, pc.Slug);

        using (var select = await Within(app.PostAsync(
            TvSharedPc.SelectUrl, new { agentSlug = pc.Slug, tvId = Other }, stranger.Login.AccessToken)))
        {
            select.StatusCode.Should().Be(HttpStatusCode.NotFound);
        }

        foreach (var url in new[] { PermissionUrl, PairUrl })
        {
            using var ask = await Within(app.PostAsync($"{url}?tvId={tv}", new { }, stranger.Login.AccessToken));
            ask.StatusCode.Should().Be(HttpStatusCode.NotFound);
            (await ask.Content.ReadAsStringAsync(Ct)).Should().NotContain(Chosen);
        }

        (await StoredAsync(app, pc.Slug)).Should().Be(Chosen);
        // The first command the agent sees since then is the one of the owner.
        var (body, _, _) = await AskAsync(app, agent, $"{PermissionUrl}?tvId={tv}", bearer: person.Login.AccessToken);
        body.GetProperty("tvId").GetString().Should().Be(Chosen);
    }

    [Fact]
    public async Task WhatOneAccountChose_IsNotGivenToTheTvThatAnotherRegisters()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var member = await TvSharedPc.PersonAsync(app, "Prima", 65);
        var owner = await TvSharedPc.PersonAsync(app, "Sogro", 66);
        var pc = await TvRouteOwnership.PcOfAsync(app, owner.UserId, "PC da Varanda");
        await TvSharedPc.ShareAsync(app, pc, member.UserId);
        await using var agent = await TvSharedPc.ConnectAsync(app, pc, [.. TvSharedPc.Free, "tv.target.v1"]);
        (await SelectAsync(app, agent, pc.Slug, Chosen, bearer: member.Login.AccessToken)).Should().Be("ok");
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, owner);

        (await TvSharedPc.CreateAsync(app, pc.Slug, owner.Login.AccessToken)).StatusCode.Should().Be(HttpStatusCode.OK);

        (await StoredAsync(app, pc.Slug)).Should().BeNull();
    }
}
