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
    public async Task CreatingATv_RecordsTheActorOriginAndConfiguredTv()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        var agent = await app.PairAsync("PC Auditoria");
        await using var connection = await app.ConnectAsync(agent);
        await connection.SendHelloAsync("2.0.0", "tv.remote", "tv.kind.samsung");
        await TvApp.WaitUntilAsync(
            () => app.Presence.Get(agent.Slug)?.Capabilities.Contains("tv.kind.samsung", StringComparer.Ordinal) == true,
            "capacidades Samsung do agente");

        using var response = await app.SendAsync(HttpMethod.Post, "/api/v1/tv/tvs", new { agentSlug = agent.Slug, name = "TV Auditoria" },
            forwardedFor: "203.0.113.27", userAgent: "navegador-auditoria/1.0");
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var tvId = (await TvApp.JsonAsync(response)).GetProperty("id").GetGuid();

        await using var db = app.Db();
        var audit = await db.CommandAudit.AsNoTracking().SingleAsync(a => a.Command == TvCommandNames.Add, Ct);
        audit.UserId.Should().Be(await OwnerIdAsync(app));
        audit.TvId.Should().Be(tvId);
        audit.AgentId.Should().Be(agent.Slug);
        audit.Detail.Should().Be($"kind=samsung agent={agent.Slug}");
        audit.Ip.Should().Be("203.0.113.27");
        audit.UserAgent.Should().Be("navegador-auditoria/1.0");
    }

    [Fact]
    public async Task List_ReportsRokuKind_WhenTheAgentDeclaresIt()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        await BindDefaultAsync(app);
        var rokuAgent = await app.PairAsync("PC Casa Nova");
        var rokuTvId = await CreateTvAsync(app, rokuAgent.Slug, "TV Casa Nova");

        await using var connection = await app.ConnectAsync(rokuAgent);
        await connection.SendHelloAsync("2.0.0", "tv.remote", "tv.kind.roku", "tv.key.INFO");
        await TvApp.WaitUntilAsync(
            () => app.Presence.Get(rokuAgent.Slug)?.Capabilities.Contains("tv.kind.roku", StringComparer.Ordinal) == true,
            "capacidades Roku do agente");

        using var response = await app.GetAsync("/api/v1/tv/tvs");
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var roku = (await TvApp.JsonAsync(response)).GetProperty("items").EnumerateArray()
            .Single(item => item.GetProperty("id").GetGuid() == rokuTvId);
        roku.GetProperty("kind").GetString().Should().Be("roku");
        roku.GetProperty("online").GetBoolean().Should().BeTrue();
    }

    [Fact]
    public async Task List_ShowsEachMemberOnlyTheirTvs_AndIncludesTheConnectedAgentsKind()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        var defaultTvId = await BindDefaultAsync(app);
        var raphaelAgent = await app.PairAsync("PC Raphael");
        var raphaelTvId = await CreateTvAsync(app, raphaelAgent.Slug, "TV Raphael");
        var member = await app.NewGuestAsync("Raphael", ["module:tv", "tv:control"], 81);
        var stranger = await app.NewGuestAsync("Sem filiação", ["module:tv"], 82);
        await SetMembersAsync(app, raphaelTvId, member.UserId);

        await using var raphaelConnection = await app.ConnectAsync(raphaelAgent);
        await raphaelConnection.SendHelloAsync("2.0.0", "tv.remote", "tv.kind.samsung");
        await TvApp.WaitUntilAsync(
            () => app.Presence.Get(raphaelAgent.Slug)?.Capabilities.Contains("tv.kind.samsung", StringComparer.Ordinal) == true,
            "capacidades Samsung do agente");

        using (var owner = await app.GetAsync("/api/v1/tv/tvs"))
        {
            owner.StatusCode.Should().Be(HttpStatusCode.OK);
            var items = (await TvApp.JsonAsync(owner)).GetProperty("items").EnumerateArray().ToList();
            items.Select(item => item.GetProperty("id").GetGuid()).Should().BeEquivalentTo(new[] { defaultTvId, raphaelTvId });
            var raphael = items.Single(item => item.GetProperty("id").GetGuid() == raphaelTvId);
            raphael.GetProperty("agentSlug").GetString().Should().Be(raphaelAgent.Slug);
            raphael.GetProperty("kind").GetString().Should().Be("samsung");
            raphael.GetProperty("online").GetBoolean().Should().BeTrue();
            raphael.GetProperty("capabilities").EnumerateArray().Select(value => value.GetString()).Should().Contain("tv.kind.samsung");
        }

        using (var members = await app.GetAsync($"/api/v1/tv/tvs/{raphaelTvId}/members"))
        {
            members.StatusCode.Should().Be(HttpStatusCode.OK);
            (await TvApp.JsonAsync(members)).GetProperty("userIds").EnumerateArray().Select(value => value.GetGuid()).Should().Equal(member.UserId);
        }

        using (var memberList = await app.GetAsync("/api/v1/tv/tvs", member.Login.AccessToken))
        {
            memberList.StatusCode.Should().Be(HttpStatusCode.OK);
            var item = (await TvApp.JsonAsync(memberList)).GetProperty("items").EnumerateArray().Should().ContainSingle().Subject;
            item.GetProperty("id").GetGuid().Should().Be(raphaelTvId);
            item.GetProperty("agentSlug").ValueKind.Should().Be(JsonValueKind.Null, "só o administrador recebe o identificador do agente");
        }

        using (var strangerList = await app.GetAsync("/api/v1/tv/tvs", stranger.Login.AccessToken))
        {
            strangerList.StatusCode.Should().Be(HttpStatusCode.OK);
            (await TvApp.JsonAsync(strangerList)).GetProperty("items").EnumerateArray().Should().BeEmpty("ninguém compartilhou uma TV com a conta");
        }

        using var repeated = await app.PostAsync("/api/v1/tv/tvs", new { agentSlug = raphaelAgent.Slug, name = "Duplicada" });
        repeated.StatusCode.Should().Be(HttpStatusCode.Conflict);
    }

}
