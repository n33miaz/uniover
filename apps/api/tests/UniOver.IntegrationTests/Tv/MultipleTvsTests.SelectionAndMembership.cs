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
    public async Task SelectedTv_RestrictsStateCommandsEventsAndShortcutsToTheVisibleTv()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        var defaultTvId = await BindDefaultAsync(app);
        var raphaelAgent = await app.PairAsync("PC Raphael");
        var raphaelTvId = await CreateTvAsync(app, raphaelAgent.Slug, "TV Raphael");
        var member = await app.NewGuestAsync("Raphael", ["module:tv", "tv:control"], 83);
        await SetMembersAsync(app, raphaelTvId, member.UserId);

        await using var defaultConnection = await app.ConnectAndWaitAsync();
        await using var raphaelConnection = await app.ConnectAsync(raphaelAgent);
        await TvApp.WaitUntilAsync(() => app.Presence.Get(raphaelAgent.Slug)?.Connected == true, "agente da TV do membro conectado");

        await defaultConnection.SendTextAsync(defaultConnection.Envelope("tv.apps.v1", TvApp.AppsBody(("com.sala", "Sala"))));
        await raphaelConnection.SendTextAsync(raphaelConnection.Envelope("tv.apps.v1", TvApp.AppsBody(("com.raphael", "Raphael"))));
        await TvApp.WaitUntilAsync(async () =>
        {
            using var response = await app.GetAsync($"/api/v1/tv/shortcuts?tvId={raphaelTvId}");
            return response.StatusCode == HttpStatusCode.OK
                && (await TvApp.JsonAsync(response)).EnumerateArray().Any(shortcut => shortcut.GetProperty("package").GetString() == "com.raphael");
        }, "atalho isolado da TV do membro");

        using (var selected = await app.GetAsync($"/api/v1/tv/shortcuts?tvId={raphaelTvId}", member.Login.AccessToken))
        {
            selected.StatusCode.Should().Be(HttpStatusCode.OK);
            (await TvApp.JsonAsync(selected)).EnumerateArray().Select(shortcut => shortcut.GetProperty("package").GetString()).Should().Equal("com.raphael");
        }

        foreach (var response in new[]
        {
            await app.GetAsync($"/api/v1/tv/state?tvId={defaultTvId}", member.Login.AccessToken),
            await app.SendAsync(HttpMethod.Post, $"/api/v1/tv/keys?tvId={defaultTvId}", new { key = "HOME" }, member.Login.AccessToken),
        })
        {
            using (response)
            {
                response.StatusCode.Should().Be(HttpStatusCode.NotFound, "a TV sem filiação não pode ser distinguida de uma inexistente");
            }
        }

        var ticket = await app.StreamTicketAsync(member.Login.AccessToken);
        using (var events = await app.OpenEventsAsync(ticket, $"?tvId={defaultTvId}"))
        {
            events.StatusCode.Should().Be(HttpStatusCode.NotFound);
        }

        var commandRequest = app.SendAsync(
            HttpMethod.Post, $"/api/v1/tv/keys?tvId={raphaelTvId}", new { key = "HOME" }, member.Login.AccessToken);
        var command = await TvApp.NextCommandAsync(raphaelConnection);
        command.GetProperty("target").GetString().Should().Be($"agent:{raphaelAgent.Slug}");
        await TvApp.ReplyAsync(raphaelConnection, command);
        using (var delivered = await commandRequest.WaitAsync(FakeAgent.Patience, Ct))
        {
            delivered.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        await using var db = app.Db();
        var audit = await db.CommandAudit.AsNoTracking().SingleAsync(entry => entry.Command == TvCommandNames.Key, Ct);
        audit.TvId.Should().Be(raphaelTvId);
        (await db.Shortcuts.AsNoTracking().Where(shortcut => shortcut.TvId == defaultTvId).Select(shortcut => shortcut.Package).ToListAsync(Ct)).Should().Equal("com.sala");
        (await db.Shortcuts.AsNoTracking().Where(shortcut => shortcut.TvId == raphaelTvId).Select(shortcut => shortcut.Package).ToListAsync(Ct)).Should().Equal("com.raphael");
    }

    [Fact]
    public async Task Members_RequireTheOwnerOfTheTvWithARecentConfirmation()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var guest = await app.NewGuestAsync("Convidado", ["module:tv"], 84);

        var house = await TvRouteOwnership.HouseTvAsync(app);
        using (var withoutConfirmation = await app.SendAsync(HttpMethod.Put, $"/api/v1/tv/tvs/{house}/members", new { userIds = new[] { guest.UserId } }))
        {
            withoutConfirmation.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }

        using var authenticator = await ConfirmedOwnerAsync(app);
        var defaultTvId = await BindDefaultAsync(app);
        using (var asGuest = await app.SendAsync(HttpMethod.Put, $"/api/v1/tv/tvs/{defaultTvId}/members", new { userIds = new[] { guest.UserId } }, guest.Login.AccessToken))
        {
            asGuest.StatusCode.Should().Be(HttpStatusCode.NotFound);
        }
    }

    [Fact]
    public async Task WithoutTvId_EachAccountLandsOnItsOwnTv_AndADeletedTvIsGone()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        await BindDefaultAsync(app);
        var raphaelAgent = await app.PairAsync("PC Raphael");
        var raphaelTvId = await CreateTvAsync(app, raphaelAgent.Slug, "TV Raphael");
        var member = await app.NewGuestAsync("Raphael", ["module:tv", "tv:control"], 85);
        await SetMembersAsync(app, raphaelTvId, member.UserId);

        await using var defaultConnection = await app.ConnectAndWaitAsync();
        await using var raphaelConnection = await app.ConnectAsync(raphaelAgent);
        await TvApp.WaitUntilAsync(() => app.Presence.Get(raphaelAgent.Slug)?.Connected == true, "agente da TV do membro conectado");
        await defaultConnection.SendTextAsync(defaultConnection.Envelope("tv.apps.v1", TvApp.AppsBody(("com.sala", "Sala"))));
        await raphaelConnection.SendTextAsync(raphaelConnection.Envelope("tv.apps.v1", TvApp.AppsBody(("com.raphael", "Raphael"))));
        await TvApp.WaitUntilAsync(async () =>
        {
            using var response = await app.GetAsync($"/api/v1/tv/shortcuts?tvId={raphaelTvId}");
            return response.StatusCode == HttpStatusCode.OK && (await TvApp.JsonAsync(response)).GetArrayLength() > 0;
        }, "atalhos das duas TVs gravados");

        // Sem tvId o membro cai na única TV visível para ele e o administrador, na padrão.
        using (var asMember = await app.GetAsync("/api/v1/tv/shortcuts", member.Login.AccessToken))
        {
            (await TvApp.JsonAsync(asMember)).EnumerateArray().Select(shortcut => shortcut.GetProperty("package").GetString()).Should().Equal("com.raphael");
        }

        using (var asOwner = await app.GetAsync("/api/v1/tv/shortcuts"))
        {
            (await TvApp.JsonAsync(asOwner)).EnumerateArray().Select(shortcut => shortcut.GetProperty("package").GetString()).Should().Equal("com.sala");
        }

        using (var removed = await app.SendAsync(HttpMethod.Delete, $"/api/v1/tv/tvs/{raphaelTvId}"))
        {
            removed.StatusCode.Should().BeOneOf(HttpStatusCode.OK, HttpStatusCode.NoContent);
        }

        using var afterRemoval = await app.GetAsync($"/api/v1/tv/shortcuts?tvId={raphaelTvId}");
        afterRemoval.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }
}
