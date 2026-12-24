using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// As entradas da TV: a lista que o agente leu nela volta na própria resposta, a troca leva só um id, e o agente sem
/// <c>tv.inputs.v1</c> não recebe nada.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TvInputsTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<T> Within<T>(Task<T> task) => await task.WaitAsync(FakeAgent.Patience, Ct);

    private static async Task AnnounceAsync(TvApp app, FakeAgent agent, params string[] capabilities)
    {
        await agent.SendHelloAsync("2.0.0", capabilities);
        await TvApp.WaitUntilAsync(
            () => app.Presence.Get(app.Agent.Slug)?.Capabilities.Contains(capabilities[^1], StringComparer.Ordinal) == true,
            "capacidades do agente");
    }

    [Fact]
    public async Task Refresh_AnswersWithTheListTheTvGave_AndLeavesNoAuditRow()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await AnnounceAsync(app, agent, "tv.remote", "tv.inputs.v1");

        var request = app.PostAsync("/api/v1/tv/inputs/refresh");
        var command = await TvApp.NextCommandAsync(agent);
        command.GetProperty("type").GetString().Should().Be("tv.inputs.refresh.v1");
        await SendInputsAsync(agent, command, Guid.NewGuid(), "de-outro-pedido");
        await SendInputsAsync(agent, command, command.GetProperty("body").GetProperty("requestId").GetGuid(), "tvinput.hdmi1");
        await TvApp.ReplyAsync(agent, command);

        using var response = await Within(request);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await TvApp.JsonAsync(response)).GetRawText().Should().Be(
            """{"inputs":[{"id":"tvinput.hdmi1","kind":"hdmi","number":1,"name":"Videogame"}],"current":"tvinput.hdmi1"}""");
        await using var db = app.Db();
        (await db.CommandAudit.CountAsync(Ct)).Should().Be(0, "ler as entradas não muda a TV");
    }

    [Fact]
    public async Task Refresh_WhenTheTvFails_Returns502WithTheCode()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await AnnounceAsync(app, agent, "tv.remote", "tv.inputs.v1");

        var request = app.PostAsync("/api/v1/tv/inputs/refresh");
        await TvApp.ReplyAsync(agent, await TvApp.NextCommandAsync(agent), TvApp.Failed("adb_unauthorized"));

        using var response = await Within(request);
        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        (await TvApp.JsonAsync(response)).GetProperty("agentError").GetString().Should().Be("adb_unauthorized");
    }

    [Fact]
    public async Task Select_SendsTheId_AndTheAuditKeepsIt()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await AnnounceAsync(app, agent, "tv.remote", "tv.inputs.v1");

        var request = app.PostAsync("/api/v1/tv/inputs/select", new { inputId = "tvinput.hdmi1" });
        var command = await TvApp.NextCommandAsync(agent);
        command.GetProperty("type").GetString().Should().Be("tv.input.select.v1");
        command.GetProperty("body").GetRawText().Should().Be("""{"inputId":"tvinput.hdmi1"}""");
        await TvApp.ReplyAsync(agent, command);

        using var response = await Within(request);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        await using var db = app.Db();
        var row = await db.CommandAudit.SingleAsync(Ct);
        (row.Command, row.Detail, row.Ok).Should().Be(("tv.input.select", "tvinput.hdmi1", true));
    }

    [Theory]
    [InlineData("""{"inputId":"HW1; reboot"}""")]
    [InlineData("""{"inputId":""}""")]
    [InlineData("""{"inputId":"HW1\n"}""")]
    [InlineData("""{}""")]
    public async Task Select_WithAnIdThatNoTvGives_Returns400(string json)
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await AnnounceAsync(app, agent, "tv.remote", "tv.inputs.v1");

        using var response = await Within(app.PostAsync("/api/v1/tv/inputs/select", JsonNode.Parse(json)));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Theory]
    [InlineData("inputs/refresh")]
    [InlineData("inputs/select")]
    public async Task AnOlderAgent_ReceivesNothing(string path)
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await AnnounceAsync(app, agent, "tv.remote", "tv.kind.samsung");

        using var response = await Within(app.PostAsync($"/api/v1/tv/{path}", new { inputId = "tvinput.hdmi1" }));

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await TvApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/inputs-unsupported");
        var wake = app.PostAsync("/api/v1/tv/wake");
        var next = await TvApp.NextCommandAsync(agent);
        next.GetProperty("type").GetString().Should().Be("tv.wake.v1");
        await TvApp.ReplyAsync(agent, next);
        (await Within(wake)).Dispose();
    }

    private static Task SendInputsAsync(FakeAgent agent, JsonElement command, Guid requestId, string inputId) =>
        agent.SendTextAsync(agent.Envelope(
            "tv.inputs.v1",
            new JsonObject
            {
                ["requestId"] = requestId,
                ["inputs"] = new JsonArray(new JsonObject
                {
                    ["id"] = inputId, ["kind"] = "hdmi", ["number"] = 1, ["name"] = "Videogame",
                }),
                ["current"] = inputId,
                ["at"] = "2026-12-24T14:00:00Z",
            },
            command.GetProperty("id").GetGuid()));
}
