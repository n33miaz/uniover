using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Tv;
using UniOver.Modules.Tv.Domain;

namespace UniOver.IntegrationTests.Tv;

public sealed partial class SiriTests
{
    // ---- criar, mostrar uma vez, guardar só o hash ----

    [Fact]
    public async Task AKeyOfATvWithoutPc_SaysItOnlyWorksFromTheApp()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        var tv = ConfiguredTv.CreateWithoutPc("Varanda", "roku", new string('a', 64), setup.OwnerId, app.Time.GetUtcNow());
        await using (var db = app.Db())
        {
            db.Tvs.Add(tv);
            await db.SaveChangesAsync(Ct);
        }

        var token = await NewTokenAsync(app, setup, new { name = "iPhone", tvId = tv.Id, actions = DefaultActions });
        using var response = await TriggerAsync(app, token, new { action = "power_off" });

        response.StatusCode.Should().Be(HttpStatusCode.UnprocessableEntity);
        (await TvApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("tv-app-only");
    }

    [Fact]
    public async Task Create_WithoutThePasskeyConfirmation_Returns403_AndNothingIsStored()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);

        using var response = await CreateAsync(app, setup, confirm: false);

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        await using var db = app.Db();
        (await db.SiriTokens.CountAsync(Ct)).Should().Be(0);
    }

    [Fact]
    public async Task Create_ShowsTheSecretOnce_AndTheDatabaseKeepsOnlyItsHash()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);

        using var response = await CreateAsync(app, setup);

        response.StatusCode.Should().Be(HttpStatusCode.Created);
        var created = await TvApp.JsonAsync(response);
        var token = created.GetProperty("token").GetString()!;
        token.Should().StartWith(SiriSecrets.Prefix);
        created.GetProperty("actions").EnumerateArray().Select(a => a.GetString()).Should().Equal("volume_up", "power_off", "key:HOME");

        await using var db = app.Db();
        var row = await db.SiriTokens.AsNoTracking().SingleAsync(Ct);
        row.TokenHash.Should().Equal(SiriSecrets.Hash(token));
        row.UserId.Should().Be(setup.OwnerId);
        row.TvId.Should().Be(setup.TvId);
        row.ExpiresAt.Should().BeNull();

        // Nenhuma coluna de texto do banco guarda o segredo (nem pedaço dele).
        var secretPart = token[SiriSecrets.Prefix.Length..];
        var texts = $"{row.Name} {string.Join(' ', row.Actions)}";
        texts.Should().NotContain(secretPart);

        // A lista nunca devolve o segredo, nem o hash.
        using var list = await app.GetAsync(TokensUrl);
        list.StatusCode.Should().Be(HttpStatusCode.OK);
        var raw = await list.Content.ReadAsStringAsync(Ct);
        raw.Should().NotContain(secretPart).And.NotContainEquivalentOf("token");
        var item = JsonDocument.Parse(raw).RootElement.GetProperty("items").EnumerateArray().Single();
        item.GetProperty("name").GetString().Should().Be("iPhone do dono");
        item.GetProperty("tvName").GetString().Should().Be(setup.TvName);
    }

    [Fact]
    public async Task Create_IsAudited_WithTheOwner_AndNeverWithTheSecret()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);

        var token = await NewTokenAsync(app, setup);

        await using var db = app.Db();
        var row = await db.CommandAudit.AsNoTracking().SingleAsync(a => a.Command == TvCommandNames.SiriTokenCreate, Ct);
        row.UserId.Should().Be(setup.OwnerId);
        row.TvId.Should().Be(setup.TvId);
        row.Ok.Should().BeTrue();
        row.Detail.Should().Be("iPhone do dono");
        (row.Detail + row.UserAgent + row.Ip).Should().NotContain(token);
    }

    public static TheoryData<string> InvalidCreations => new()
    {
        """{"name":"","tvId":"TV","actions":["volume_up"]}""",
        """{"name":"x","tvId":"TV","actions":[]}""",
        """{"name":"x","tvId":"TV","actions":["volume_up","ligar"]}""",
        """{"name":"x","tvId":"TV","actions":["key:POWER"]}""",
        """{"name":"x","tvId":"TV","actions":["POWER"]}""",
        """{"name":"x","tvId":"TV","actions":["key:"]}""",
        """{"name":"x","tvId":"TV","actions":["app:not-a-guid"]}""",
        """{"name":"x","tvId":"TV","actions":["app:00000000-0000-0000-0000-000000000001"]}""",
        """{"name":"x","tvId":"TV","actions":["volume_up"],"expiresInDays":0}""",
        """{"name":"x","tvId":"TV","actions":["volume_up"],"expiresInDays":366}""",
        """{"name":"a‮b","tvId":"TV","actions":["volume_up"]}""",
        """{"name":"nome comprido demais para uma chave de atalho","tvId":"TV","actions":["volume_up"]}""",
        """{"name":"x","actions":["volume_up"]}""",
    };

    [Theory]
    [MemberData(nameof(InvalidCreations))]
    public async Task Create_WithAnInvalidBody_Returns400_AndStoresNothing(string json)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        var body = JsonSerializer.Deserialize<JsonElement>(json.Replace("\"TV\"", $"\"{setup.TvId}\"", StringComparison.Ordinal));

        using var response = await CreateAsync(app, setup, body);

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        await using var db = app.Db();
        (await db.SiriTokens.CountAsync(Ct)).Should().Be(0);
    }

    [Fact]
    public async Task Create_WithAnAppOfAnotherTv_IsRefused()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        Guid otherApp;
        await using (var db = app.Db())
        {
            var other = ConfiguredTv.Create("Outra", "pc-outro", isDefault: false, setup.OwnerId, app.Time.GetUtcNow());
            db.Tvs.Add(other);
            var shortcut = Shortcut.Create(other.Id, "com.exemplo.outro", "Outro", 1, app.Time.GetUtcNow());
            db.Shortcuts.Add(shortcut);
            await db.SaveChangesAsync(Ct);
            otherApp = shortcut.Id;
        }

        using var response = await CreateAsync(app, setup, new { name = "x", tvId = setup.TvId, actions = new[] { $"app:{otherApp}" } });

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Create_ForATvThatDoesNotExist_Returns404()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);

        using var response = await CreateAsync(app, setup, new { name = "x", tvId = Guid.NewGuid(), actions = VolumeOnly });

        response.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Create_NormalizesTheActions_AndCapsTheActiveKeys()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);

        using var first = await CreateAsync(app, setup, new
        {
            name = "  iPhone  ", tvId = setup.TvId, actions = new[] { "volume_up", "volume_up", $"app:{setup.AppId.ToString().ToUpperInvariant()}" },
        });
        first.StatusCode.Should().Be(HttpStatusCode.Created);
        var body = await TvApp.JsonAsync(first);
        body.GetProperty("name").GetString().Should().Be("iPhone");
        body.GetProperty("actions").EnumerateArray().Select(a => a.GetString()).Should().Equal("volume_up", $"app:{setup.AppId}");

        for (var i = 1; i < SiriToken.MaxActivePerUser; i++)
        {
            await NewTokenAsync(app, setup);
        }

        using var tooMany = await CreateAsync(app, setup);
        tooMany.StatusCode.Should().Be(HttpStatusCode.Conflict);
    }
}
