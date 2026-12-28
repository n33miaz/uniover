using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;

namespace UniOver.IntegrationTests.Tv;

public sealed partial class TvLivreTests
{
    // ---- aplicar ----

    [Fact]
    public async Task Apply_WithoutAPhoto_SendsTheLauncherConfigWithARevision_AndTheRevisionOnlyGrows()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app);
        await SaveConfigAsync(app, Config());

        var first = app.PostAsync($"{Base}/apply");
        var one = await NextAsync(agent, "tv.livre.v1");
        await StateThenReplyAsync(agent, one);
        using var firstResponse = await Within(first);

        ActionOf(one).Should().Be("apply");
        one.GetProperty("body").GetProperty("revision").GetInt32().Should().Be(1);
        one.GetProperty("body").TryGetProperty("photoId", out _).Should().BeFalse("o fundo é degradê");
        var launcher = JsonNode.Parse(one.GetProperty("body").GetProperty("configJson").GetString()!)!.AsObject();
        launcher.Select(p => p.Key).Should().Equal("clock", "wallpaper", "apps", "icons", "builtin", "sleep");
        launcher["apps"]!["hidden"]!.AsArray().Select(n => n!.GetValue<string>()).Should().Equal("com.exemplo.oculto");
        launcher["sleep"]!["maxMinutes"]!.GetValue<int>().Should().Be(30);
        firstResponse.StatusCode.Should().Be(HttpStatusCode.OK);
        (await TvApp.JsonAsync(firstResponse)).GetProperty("revision").GetInt32().Should().Be(1);

        var second = app.PostAsync($"{Base}/apply");
        var two = await NextAsync(agent, "tv.livre.v1");
        await StateThenReplyAsync(agent, two);
        using var secondResponse = await Within(second);

        two.GetProperty("body").GetProperty("revision").GetInt32().Should().Be(2);
        (await TvApp.JsonAsync(secondResponse)).GetProperty("revision").GetInt32().Should().Be(2);
        await using var db = app.Db();
        var rows = await db.CommandAudit.OrderBy(a => a.OccurredAt).ToListAsync(Ct);
        rows.Select(r => r.Command).Should().OnlyContain(c => c == "tv.livre.apply").And.HaveCount(2);
        rows.Select(r => r.Detail).Should().BeEquivalentTo(["revision=1", "revision=2"]);
    }

    [Fact]
    public async Task Apply_WithoutAStoredConfig_AppliesTheDefault()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app);

        var request = app.PostAsync($"{Base}/apply");
        var command = await NextAsync(agent, "tv.livre.v1");
        await StateThenReplyAsync(agent, command);
        (await Within(request)).Dispose();

        var launcher = JsonNode.Parse(command.GetProperty("body").GetProperty("configJson").GetString()!)!.AsObject();
        launcher["apps"]!["mode"]!.GetValue<string>().Should().Be("all");
        launcher["apps"]!["showFactory"]!.GetValue<bool>().Should().BeFalse();
        launcher["wallpaper"]!["colors"]!.AsArray().Select(n => n!.GetValue<string>()).Should().Equal("#1B2440", "#3A2D5C");
        launcher["builtin"]!["sleep"]!.GetValue<bool>().Should().BeTrue("o círculo Dormir vem ligado por padrão");
    }

    [Fact]
    public async Task Apply_WithAPhotoBackground_SendsTheChunksFirst_ThenTheApplyWithTheSamePhotoId()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app);
        await SaveConfigAsync(app, Config(wallpaperType: "photo"));
        var photo = Jpeg(70_000);
        using (var put = await PutPhotoAsync(app, photo))
        {
            put.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        var request = app.PostAsync($"{Base}/apply");
        var chunks = new List<JsonElement>();
        JsonElement apply;
        while (true)
        {
            var command = await TvApp.NextCommandAsync(agent);
            if (command.GetProperty("type").GetString() == "tv.livre.v1")
            {
                apply = command;
                break;
            }

            command.GetProperty("type").GetString().Should().Be("tv.livre.photo.v1");
            chunks.Add(command);
            await TvApp.ReplyAsync(agent, command);
        }

        await StateThenReplyAsync(agent, apply);
        using var response = await Within(request);

        chunks.Should().HaveCount(3, "70000 bytes em pedaços de 30000");
        var bodies = chunks.Select(c => c.GetProperty("body")).ToList();
        bodies.Select(b => b.GetProperty("index").GetInt32()).Should().Equal(0, 1, 2);
        bodies.Select(b => b.GetProperty("total").GetInt32()).Should().OnlyContain(t => t == 3);
        var photoId = bodies[0].GetProperty("photoId").GetGuid();
        bodies.Select(b => b.GetProperty("photoId").GetGuid()).Should().OnlyContain(id => id == photoId);
        var sha = Convert.ToHexStringLower(SHA256.HashData(photo));
        bodies.Select(b => b.GetProperty("sha256").GetString()).Should().OnlyContain(s => s == sha);
        var joined = bodies.SelectMany(b => Convert.FromBase64String(b.GetProperty("data").GetString()!)).ToArray();
        joined.Should().Equal(photo);
        bodies.Take(2).Select(b => Convert.FromBase64String(b.GetProperty("data").GetString()!).Length).Should().OnlyContain(n => n == 30000);

        apply.GetProperty("body").GetProperty("photoId").GetGuid().Should().Be(photoId);
        apply.GetProperty("body").GetProperty("revision").GetInt32().Should().Be(1);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        await using var db = app.Db();
        (await db.CommandAudit.SingleAsync(Ct)).Command.Should().Be("tv.livre.apply", "os pedaços não deixam linha própria");
    }

    [Fact]
    public async Task Apply_AgainWithThePhoto_UsesANewPhotoId()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app);
        await SaveConfigAsync(app, Config(wallpaperType: "photo"));
        (await PutPhotoAsync(app, Jpeg(5000))).Dispose();

        var ids = new List<Guid>();
        for (var round = 0; round < 2; round++)
        {
            var request = app.PostAsync($"{Base}/apply");
            var chunk = await NextAsync(agent, "tv.livre.photo.v1");
            ids.Add(chunk.GetProperty("body").GetProperty("photoId").GetGuid());
            await TvApp.ReplyAsync(agent, chunk);
            var apply = await NextAsync(agent, "tv.livre.v1");
            await StateThenReplyAsync(agent, apply);
            (await Within(request)).Dispose();
        }

        ids[0].Should().NotBe(ids[1], "cada aplicação leva a foto com um identificador novo");
    }

    [Fact]
    public async Task Apply_WithAGradientBackground_NeverSendsTheStoredPhoto()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app);
        await SaveConfigAsync(app, Config(wallpaperType: "gradient"));
        (await PutPhotoAsync(app, Jpeg(5000))).Dispose();

        var request = app.PostAsync($"{Base}/apply");
        var command = await NextAsync(agent, "tv.livre.v1");
        await StateThenReplyAsync(agent, command);
        (await Within(request)).Dispose();

        command.GetProperty("body").TryGetProperty("photoId", out _).Should().BeFalse();
    }

    [Fact]
    public async Task Apply_WhenAChunkIsRefused_Returns502_SendsNoApply_KeepsTheRevision_AndAuditsTheFailure()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app);
        await SaveConfigAsync(app, Config(wallpaperType: "photo"));
        (await PutPhotoAsync(app, Jpeg(40_000))).Dispose();

        var request = app.PostAsync($"{Base}/apply");
        var chunk = await NextAsync(agent, "tv.livre.photo.v1");
        await TvApp.ReplyAsync(agent, chunk, TvApp.Failed("invalid_photo"));
        using var response = await Within(request);

        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        (await TvApp.JsonAsync(response)).GetProperty("agentError").GetString().Should().Be("invalid_photo");
        await using var db = app.Db();
        (await db.TvLivre.SingleAsync(Ct)).Revision.Should().Be(0, "o apply nem saiu");
        var row = await db.CommandAudit.SingleAsync(Ct);
        row.Command.Should().Be("tv.livre.apply");
        row.Detail.Should().Be("photo");
        row.ErrorCode.Should().Be("invalid_photo");
        row.Ok.Should().BeFalse();

        // A vez foi devolvida e o pedido seguinte recomeça pela primeira peça, e termina.
        var retry = app.PostAsync($"{Base}/apply");
        var first = await NextAsync(agent, "tv.livre.photo.v1");
        first.GetProperty("body").GetProperty("index").GetInt32().Should().Be(0);
        await TvApp.ReplyAsync(agent, first);
        await TvApp.ReplyAsync(agent, await NextAsync(agent, "tv.livre.photo.v1"));
        var apply = await NextAsync(agent, "tv.livre.v1");
        apply.GetProperty("body").GetProperty("revision").GetInt32().Should().Be(1);
        await StateThenReplyAsync(agent, apply);
        (await Within(retry)).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Apply_ThatTheAgentFails_Returns502_AndStillSpendsTheRevision()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app);

        var request = app.PostAsync($"{Base}/apply");
        var command = await NextAsync(agent, "tv.livre.v1");
        await StateThenReplyAsync(agent, command, result: TvApp.Failed("not_installed"));
        using var response = await Within(request);

        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        (await TvApp.JsonAsync(response)).GetProperty("agentError").GetString().Should().Be("not_installed");
        using var view = await app.GetAsync(Base);
        (await TvApp.JsonAsync(view)).GetProperty("revision").GetInt32().Should().Be(1,
            "o launcher só aceita revisão maior; um comando que pode ter chegado nunca devolve o número");
    }
}
