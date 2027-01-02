using System.Net;
using System.Net.Http.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Tv;
using UniOver.Modules.Tv.Domain;

namespace UniOver.IntegrationTests.Tv;

public sealed partial class SiriTests
{
    // ---- credencial: ausente, falsa, revogada, vencida ----

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    public async Task AMissingKey_Returns400_WithoutAuditOrCommand(string? token)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        await using var agent = await app.ConnectAndWaitAsync();

        using var response = await TriggerAsync(app, token, new { tv = setup.TvId, action = "volume_up" });

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        await using var db = app.Db();
        (await db.CommandAudit.CountAsync(Ct)).Should().Be(0, "sem conta reconhecida não há de quem registrar");
    }

    [Theory]
    [InlineData("lixo")]
    [InlineData("atalho_")]
    [InlineData("atalho_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")]
    [InlineData("uo_dev_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")]
    public async Task AWrongKey_Returns401_WithoutAuditOrCommand(string token)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        await using var agent = await app.ConnectAndWaitAsync();

        using var response = await TriggerAsync(app, token, new { tv = setup.TvId, action = "volume_up" });

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        await using var db = app.Db();
        (await db.CommandAudit.CountAsync(Ct)).Should().Be(0, "sem conta reconhecida não há de quem registrar");
    }

    [Fact]
    public async Task ARevokedKey_StopsWorkingAtOnce_IsAudited_AndLeavesTheList()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        var token = await NewTokenAsync(app, setup);
        await using var agent = await app.ConnectAndWaitAsync();
        Guid id;
        await using (var db = app.Db())
        {
            id = (await db.SiriTokens.AsNoTracking().SingleAsync(Ct)).Id;
        }

        using var revoke = await app.SendAsync(HttpMethod.Delete, $"{TokensUrl}/{id}");
        revoke.StatusCode.Should().Be(HttpStatusCode.NoContent);
        using var again = await app.SendAsync(HttpMethod.Delete, $"{TokensUrl}/{id}");
        again.StatusCode.Should().Be(HttpStatusCode.NoContent, "revogar de novo é inofensivo");

        using var response = await TriggerAsync(app, token, new { tv = setup.TvId, action = "volume_up" });
        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        using var list = await app.GetAsync(TokensUrl);
        (await TvApp.JsonAsync(list)).GetProperty("items").GetArrayLength().Should().Be(0);

        await using var db2 = app.Db();
        var row = await db2.CommandAudit.AsNoTracking().SingleAsync(a => a.Command == TvCommandNames.SiriTokenRevoke, Ct);
        row.UserId.Should().Be(setup.OwnerId);
        row.Detail.Should().Be("iPhone do dono");
        (await db2.CommandAudit.CountAsync(a => a.Command == TvCommandNames.SiriTokenRevoke, Ct)).Should().Be(1, "só a primeira revogação deixa rastro");
        (await db2.SiriTokens.AsNoTracking().SingleAsync(Ct)).RevokedAt.Should().NotBeNull();
    }

    [Fact]
    public async Task RevokingAKeyThatDoesNotExist_Returns404()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await SetUpAsync(app);

        using var response = await app.SendAsync(HttpMethod.Delete, $"{TokensUrl}/{Guid.NewGuid()}");

        response.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task AKeyWithAnExpiry_StopsWorkingWhenItPasses()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        var token = await NewTokenAsync(app, setup, new { name = "30 dias", tvId = setup.TvId, actions = VolumeOnly, expiresInDays = 30 });
        await using var agent = await app.ConnectAndWaitAsync();

        await using (var db = app.Db())
        {
            (await db.SiriTokens.AsNoTracking().SingleAsync(Ct)).ExpiresAt.Should().Be(app.Time.GetUtcNow().AddDays(30));
        }

        var request = TriggerAsync(app, token, new { tv = setup.TvId, action = "volume_up" });
        var command = await TvApp.NextCommandAsync(agent);
        await TvApp.ReplyAsync(agent, command);
        using var inTime = await Within(request);
        inTime.StatusCode.Should().Be(HttpStatusCode.OK);

        app.Time.Advance(TimeSpan.FromDays(30) + TimeSpan.FromSeconds(1));

        using var expired = await TriggerAsync(app, token, new { tv = setup.TvId, action = "volume_up" });
        expired.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        using var list = await app.GetAsync(TokensUrl, bearer: await RefreshedBearerAsync(app));
        (await TvApp.JsonAsync(list)).GetProperty("items").GetArrayLength().Should().Be(0, "a chave vencida sai da lista");
    }

    /// <summary>O relógio falso andou 30 dias: o JWT do dono venceu, então entra de novo.</summary>
    private static async Task<string> RefreshedBearerAsync(TvApp app)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/v1/identity/auth/login")
        {
            Content = JsonContent.Create(new { email = app.OwnerEmail, password = app.OwnerPassword }),
        };
        request.Headers.Add(UniOver.IntegrationTests.Identity.IdentityApp.ClientHeader, "web");
        using var response = await app.Client.SendAsync(request, Ct);
        response.EnsureSuccessStatusCode();
        return (await TvApp.JsonAsync(response)).GetProperty("accessToken").GetString()!;
    }
}
