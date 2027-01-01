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
    public async Task Presence_FollowsTheSelectedTv_AndNeverReachesATvTheMemberDoesNotBelongTo()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        var defaultTvId = await BindDefaultAsync(app);
        var raphaelAgent = await app.PairAsync("PC Raphael");
        var raphaelTvId = await CreateTvAsync(app, raphaelAgent.Slug, "TV Raphael");
        var member = await app.NewGuestAsync("Raphael", ["module:tv", "tv:control"], 96);
        await SetMembersAsync(app, raphaelTvId, member.UserId);

        await using var defaultConnection = await app.ConnectAndWaitAsync();
        await using var raphaelConnection = await app.ConnectAsync(raphaelAgent);
        await defaultConnection.SendHelloAsync("2.0.0", "tv.remote", "tv.presence.v1");
        await raphaelConnection.SendHelloAsync("2.0.0", "tv.remote", "tv.presence.v1");
        await TvApp.WaitUntilAsync(
            () => app.Presence.Get(app.Agent.Slug)?.Capabilities.Contains("tv.presence.v1", StringComparer.Ordinal) == true
                && app.Presence.Get(raphaelAgent.Slug)?.Capabilities.Contains("tv.presence.v1", StringComparer.Ordinal) == true,
            "capacidades de presença dos dois agentes");

        // A TV de outra pessoa não se distingue de uma inexistente...
        using (var foreign = await app.SendAsync(
            HttpMethod.Post, $"/api/v1/tv/presence?tvId={defaultTvId}", bearer: member.Login.AccessToken))
        {
            foreign.StatusCode.Should().Be(HttpStatusCode.NotFound);
        }

        // ...e nada chegou ao agente dela: o primeiro comando que ele recebe é o `wake` pedido a seguir, não um sinal.
        var wake = app.PostAsync($"/api/v1/tv/wake?tvId={defaultTvId}");
        var first = await TvApp.NextCommandAsync(defaultConnection);
        first.GetProperty("type").GetString().Should().Be("tv.wake.v1", "o sinal do membro nunca foi para esta TV");
        await TvApp.ReplyAsync(defaultConnection, first);
        (await wake.WaitAsync(FakeAgent.Patience, Ct)).Dispose();

        // Na própria TV o sinal chega ao agente da própria TV.
        using (var own = await app.SendAsync(
            HttpMethod.Post, $"/api/v1/tv/presence?tvId={raphaelTvId}", bearer: member.Login.AccessToken))
        {
            own.StatusCode.Should().Be(HttpStatusCode.Accepted);
        }

        (await TvApp.NextCommandAsync(raphaelConnection)).GetProperty("type").GetString().Should().Be("tv.presence.v1");

        // O intervalo da TV padrão segue livre (o sinal do membro não o gastou): o do dono passa e chega a ela.
        using (var owner = await app.SendAsync(HttpMethod.Post, $"/api/v1/tv/presence?tvId={defaultTvId}"))
        {
            owner.StatusCode.Should().Be(HttpStatusCode.Accepted);
        }

        (await TvApp.NextCommandAsync(defaultConnection)).GetProperty("type").GetString().Should().Be("tv.presence.v1");
    }

    [Fact]
    public async Task Presence_ForAGuestWithoutControl_Returns403()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        await BindDefaultAsync(app);
        var viewer = await app.NewGuestAsync("Leitor", ["module:tv"], 97);

        using var response = await app.SendAsync(HttpMethod.Post, "/api/v1/tv/presence", bearer: viewer.Login.AccessToken);

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

}
