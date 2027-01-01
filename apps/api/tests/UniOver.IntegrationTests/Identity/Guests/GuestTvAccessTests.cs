using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Tv;

namespace UniOver.IntegrationTests.Identity.Guests;

[Collection(PostgresGroup.Name)]
public sealed class GuestTvAccessTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<T> Within<T>(Task<T> task) => await task.WaitAsync(FakeAgent.Patience, Ct);


    private static async Task<HttpResponseMessage> OpenStreamAsync(HttpClient client, string path, string ticket)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, path);
        request.Headers.Add("Cookie", $"uo_st={ticket}");
        return await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, Ct);
    }

    private static async Task<string> TicketAsync(TvApp app, string bearer)
    {
        using var response = await app.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/stream-ticket", bearer: bearer);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return IdentityApp.Cookies(response).Single(c => c.Name == "uo_st").Value;
    }

    [Fact]
    public async Task Guest_UsesTheWholeTv_PowerOffIncluded_WithoutAnyPasskey()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await app.DeclareLegacyAgentAsync(agent);
        var guest = await GuestSeed.CreateGuestAsync(app.Client, app.Database, app.Time.GetUtcNow());
        await app.ShareDefaultTvAsync(guest.UserId);
        var token = guest.Login.AccessToken;

        var key = app.SendAsync(HttpMethod.Post, "/api/v1/tv/keys", new { key = "VOLUME_UP" }, bearer: token);
        var keyCommand = await TvApp.NextCommandAsync(agent);
        await TvApp.ReplyAsync(agent, keyCommand);
        using var keyResponse = await Within(key);

        var text = app.SendAsync(HttpMethod.Post, "/api/v1/tv/text", new { text = "filme" }, bearer: token);
        var textCommand = await TvApp.NextCommandAsync(agent);
        await TvApp.ReplyAsync(agent, textCommand);
        using var textResponse = await Within(text);

        var off = app.SendAsync(HttpMethod.Post, "/api/v1/tv/power/off", bearer: token);
        var offCommand = await TvApp.NextCommandAsync(agent);
        await TvApp.ReplyAsync(agent, offCommand);
        using var offResponse = await Within(off);

        keyResponse.StatusCode.Should().Be(HttpStatusCode.OK);
        textResponse.StatusCode.Should().Be(HttpStatusCode.OK);
        offResponse.StatusCode.Should().Be(HttpStatusCode.OK);
        keyCommand.GetProperty("type").GetString().Should().Be("tv.key.v2");
        offCommand.GetProperty("type").GetString().Should().Be("tv.key.v2");

        // Cada comando grava QUEM mandou: o id do convidado, nunca o do dono.
        await using var db = app.Db();
        var rows = await db.CommandAudit.ToListAsync(Ct);
        rows.Should().HaveCount(3).And.OnlyContain(r => r.UserId == guest.UserId);
    }

    [Fact]
    public async Task RecentCommands_TheGuestIsRefused_TheOwnerSeesAllAndWhichAreHis()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        var guest = await GuestSeed.CreateGuestAsync(app.Client, app.Database, app.Time.GetUtcNow());
        await app.ShareDefaultTvAsync(guest.UserId);

        async Task SendAsOwnerOrGuestAsync(string? bearer, string key)
        {
            var request = app.SendAsync(HttpMethod.Post, "/api/v1/tv/keys", new { key }, bearer: bearer);
            var command = await TvApp.NextCommandAsync(agent);
            await TvApp.ReplyAsync(agent, command);
            (await Within(request)).Dispose();
        }

        await SendAsOwnerOrGuestAsync(string.Empty, "HOME");
        await SendAsOwnerOrGuestAsync(guest.Login.AccessToken, "VOLUME_UP");
        await SendAsOwnerOrGuestAsync(string.Empty, "BACK");
        await SendAsOwnerOrGuestAsync(guest.Login.AccessToken, "MUTE");

        using var asGuest = await app.GetAsync("/api/v1/tv/commands/recent", bearer: guest.Login.AccessToken);
        using var asOwner = await app.GetAsync("/api/v1/tv/commands/recent");

        // O histórico é só do administrador: nem o próprio convidado vê o que ele mandou, e a recusa não diz nada sobre a rota.
        asGuest.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await asGuest.Content.ReadAsStringAsync(Ct)).Should().NotContain(guest.UserId.ToString());

        var ownerRows = (await TvApp.JsonAsync(asOwner)).EnumerateArray().ToList();
        ownerRows.Select(r => r.GetProperty("detail").GetString()).Should().Equal("MUTE", "BACK", "VOLUME_UP", "HOME");
        ownerRows.Select(r => r.GetProperty("byMe").GetBoolean()).Should().Equal(false, true, false, true);
        ownerRows.Select(r => r.GetProperty("userId").GetGuid()).Should().Contain(guest.UserId);
    }

    [Fact]
    public async Task Stream_TheGuestTicketOpensTheTvFlow_ButNeverTheDevicesFlow()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var guest = await GuestSeed.CreateGuestAsync(app.Client, app.Database, app.Time.GetUtcNow());
        await app.ShareDefaultTvAsync(guest.UserId);
        var guestTicket = await TicketAsync(app, guest.Login.AccessToken);
        var ownerTicket = await TicketAsync(app, app.Login.AccessToken);

        using var guestTv = await OpenStreamAsync(app.Client, "/api/v1/tv/events", guestTicket);
        using var guestDevices = await OpenStreamAsync(app.Client, "/api/v1/devices/events", guestTicket);
        using var ownerTv = await OpenStreamAsync(app.Client, "/api/v1/tv/events", ownerTicket);
        using var ownerDevices = await OpenStreamAsync(app.Client, "/api/v1/devices/events", ownerTicket);

        guestTv.StatusCode.Should().Be(HttpStatusCode.OK);
        guestTv.Content.Headers.ContentType!.MediaType.Should().Be("text/event-stream");
        guestDevices.StatusCode.Should().Be(HttpStatusCode.Forbidden, "o bilhete de convidado não abre o fluxo de Aparelhos");
        ownerTv.StatusCode.Should().Be(HttpStatusCode.OK);
        ownerDevices.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Stream_TheTicketCarriesTheRole()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var guest = await GuestSeed.CreateGuestAsync(app.Client, app.Database, app.Time.GetUtcNow());

        var ticket = await TicketAsync(app, guest.Login.AccessToken);

        new Microsoft.IdentityModel.JsonWebTokens.JsonWebTokenHandler().ReadJsonWebToken(ticket)
            .GetClaim("role").Value.Should().Be("guest");
    }
}
