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
    public async Task Text_IsSentToTheAgent_AndTheAuditKeepsOnlyItsLength()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        const string secret = "senha-super-secreta-123";

        var request = app.PostAsync("/api/v1/tv/text", new { text = secret });
        var command = await TvApp.NextCommandAsync(agent);
        command.GetProperty("type").GetString().Should().Be("tv.text.v1");
        command.GetProperty("body").GetProperty("text").GetString().Should().Be(secret);
        await TvApp.ReplyAsync(agent, command);
        using var response = await Within(request);
        response.StatusCode.Should().Be(HttpStatusCode.OK);

        await using var db = app.Db();
        var row = await db.CommandAudit.SingleAsync(Ct);
        row.Command.Should().Be("tv.text");
        row.Detail.Should().Be($"length={secret.Length}");

        // Nem na tabela inteira, nem no histórico curto, nem nos logs da API.
        var dump = JsonSerializer.Serialize(await db.CommandAudit.AsNoTracking().ToListAsync(Ct));
        dump.Should().NotContain(secret);
        using var recent = await app.GetAsync("/api/v1/tv/commands/recent");
        (await recent.Content.ReadAsStringAsync(Ct)).Should().NotContain(secret);
        app.Logs.Lines.Should().NotContain(l => l.Contains(secret, StringComparison.Ordinal));
    }

    [Fact]
    public async Task Text_Empty_IsSentToTheAgent_ToClearWhatWasTyped()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();

        var request = app.PostAsync("/api/v1/tv/text", new { text = string.Empty });
        var command = await TvApp.NextCommandAsync(agent);
        command.GetProperty("type").GetString().Should().Be("tv.text.v1");
        command.GetProperty("body").GetProperty("text").GetString().Should().BeEmpty();
        await TvApp.ReplyAsync(agent, command);
        using var response = await Within(request);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Theory]
    [InlineData("""{"text":"linha\nnova"}""")]
    [InlineData("""{}""")]
    public async Task Text_Invalid_Returns400(string json)
    {
        await using var app = await TvApp.StartAsync(postgres);

        using var response = await app.PostAsync("/api/v1/tv/text", JsonNode.Parse(json));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Text_Above200Characters_Returns400()
    {
        await using var app = await TvApp.StartAsync(postgres);

        using var response = await app.PostAsync("/api/v1/tv/text", new { text = new string('a', 201) });

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }
}
