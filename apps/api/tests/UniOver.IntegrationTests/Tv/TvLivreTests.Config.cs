using System.Net;
using System.Net.Http;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;

namespace UniOver.IntegrationTests.Tv;

public sealed partial class TvLivreTests
{
    // ---- a configuração ----

    [Fact]
    public async Task PutConfig_SavesWithoutApplying_AndTheViewReturnsIt()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app);

        using var response = await app.SendAsync(HttpMethod.Put, $"{Base}/config", Config(size: "small", angle: 90));

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var config = (await TvApp.JsonAsync(response)).GetProperty("config");
        config.GetProperty("clock").GetProperty("size").GetString().Should().Be("small");
        config.GetProperty("wallpaper").GetProperty("angle").GetInt32().Should().Be(90);
        config.GetProperty("apps").GetProperty("hidden").EnumerateArray().Select(p => p.GetString()).Should().Equal("com.exemplo.oculto");
        config.GetProperty("sleep").GetProperty("maxMinutes").GetInt32().Should().Be(30);

        using var again = await app.GetAsync(Base);
        var view = await TvApp.JsonAsync(again);
        view.GetProperty("config").GetProperty("clock").GetProperty("size").GetString().Should().Be("small");
        view.GetProperty("revision").GetInt32().Should().Be(0, "guardar não aplica");
        await using var db = app.Db();
        (await db.CommandAudit.CountAsync(Ct)).Should().Be(0, "nada foi à TV");
    }

    [Fact]
    public async Task PutConfig_WithTheAppListsOmitted_StoresThemAsEmptyLists()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var sparse = new
        {
            clock = new { },
            wallpaper = new { colors = new[] { "#000000" } },
            apps = new { mode = "all", showFactory = true },
            icons = new { },
            builtin = new { },
            sleep = new { },
        };

        using var response = await app.SendAsync(HttpMethod.Put, $"{Base}/config", sparse);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var config = (await TvApp.JsonAsync(response)).GetProperty("config");
        config.GetProperty("apps").GetProperty("items").ValueKind.Should().Be(JsonValueKind.Array);
        config.GetProperty("apps").GetProperty("hidden").GetArrayLength().Should().Be(0);
        config.GetProperty("apps").GetProperty("showFactory").GetBoolean().Should().BeTrue();
        config.GetProperty("clock").GetProperty("size").GetString().Should().Be("large", "o que se omite vale o padrão");
        config.GetProperty("wallpaper").GetProperty("angle").GetInt32().Should().Be(315);
        config.GetProperty("builtin").GetProperty("sleep").GetBoolean().Should().BeTrue("Dormir omitido vale o padrão, ligado");
    }

    [Fact]
    public async Task PutConfig_WithInvalidValues_Returns400WithOneMessagePerField_AndSavesNothing()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var invalid = new
        {
            clock = new { enabled = true, size = "enorme", format = "24h", seconds = false, date = true },
            wallpaper = new { type = "gradient", colors = new[] { "azul" }, angle = 44, dim = 0.9 },
            apps = new { mode = "all", items = new[] { "nome ruim" }, hidden = Array.Empty<string>(), showFactory = false },
            icons = new { size = "medium", labels = "always" },
            builtin = new { settings = true, sleep = false },
            sleep = new { maxMinutes = 721 },
        };

        using var response = await app.SendAsync(HttpMethod.Put, $"{Base}/config", invalid);

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        var errors = (await TvApp.JsonAsync(response)).GetProperty("errors");
        errors.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo(
            "clock.size", "wallpaper.colors", "wallpaper.angle", "wallpaper.dim", "apps.items", "sleep.maxMinutes");
        await using var db = app.Db();
        (await db.TvLivre.CountAsync(Ct)).Should().Be(0);
    }

    [Fact]
    public async Task PutConfig_WithAnUnknownField_OrAMissingSection_Returns400()
    {
        await using var app = await TvApp.StartAsync(postgres);

        using var extra = await app.SendAsync(HttpMethod.Put, $"{Base}/config", new
        {
            clock = new { enabled = true, size = "large", format = "24h", seconds = false, date = true, cor = "azul" },
        });
        using var missing = await app.SendAsync(HttpMethod.Put, $"{Base}/config", new { clock = new { size = "large" } });
        using var empty = await app.SendAsync(HttpMethod.Put, $"{Base}/config", new { });

        extra.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        missing.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        empty.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await TvApp.JsonAsync(empty)).GetProperty("errors").EnumerateObject().Select(p => p.Name)
            .Should().Contain(["wallpaper", "apps", "icons", "builtin", "sleep"]);
    }
}
