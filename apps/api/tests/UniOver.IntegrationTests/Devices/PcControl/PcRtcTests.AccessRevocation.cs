using System.Net;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Identity.Contracts;

namespace UniOver.IntegrationTests.Devices.PcControl;

public sealed partial class PcRtcTests
{
    // ---- as mudanças de acesso da conta fecham o canal que a sessão dela autorizou ----

    private static async Task<Guid> OwnerIdAsync(TransportApp app)
    {
        await using var db = app.App.Db();
        return await db.PairingAudit.Where(a => a.Event == "pc_direct_opened").Select(a => a.UserId!.Value).FirstAsync(Ct);
    }

    [Fact]
    public async Task TheOffer_CarriesTheLifetimeOfTheAccessTokenThatAuthorizedIt()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);

        var (_, offer) = await OpenAsync(app, agent);

        var lifetime = offer.GetProperty("body").GetProperty("maxLifetimeSeconds").GetInt32();
        lifetime.Should().BeInRange(60, 600, "o que resta do token de acesso (uns 10 min), não o teto de quando a claim some");
    }

    [Fact]
    public async Task LoggingOutTheSessionThatOpenedTheChannel_ClosesItAtOnce_WithTheRevokedReasonAndTheTrail()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var (answer, _) = await OpenAsync(app, agent);
        var sessionId = answer.GetProperty("sessionId").GetGuid();

        using var logout = await app.App.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/logout", bearer: app.Login.AccessToken);

        logout.StatusCode.Should().Be(HttpStatusCode.NoContent);
        await ExpectRevokedCloseAsync(agent, sessionId);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_direct_closed", Ct)).Should().Be(1);
    }

    [Fact]
    public async Task ARevocationThatFoundTheAgentOffline_IsRepeatedAsSoonAsItComesBack()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var first = await ConnectDirectAsync(app);
        var (answer, _) = await OpenAsync(app, first);
        var sessionId = answer.GetProperty("sessionId").GetGuid();
        // O canal direto sobrevive a uma queda curta da conexão do agente com a API: a revogação que acontece NESSE meio não pode se perder.
        await first.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "queda registrada");

        using var logout = await app.App.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/logout", bearer: app.Login.AccessToken);
        logout.StatusCode.Should().Be(HttpStatusCode.NoContent);
        await using (var db = app.App.Db())
        {
            (await db.PairingAudit.CountAsync(a => a.Event == "pc_direct_closed", Ct)).Should().Be(0, "o aviso não alcançou o agente");
        }

        await using var back = await ConnectDirectAsync(app);
        // O agente manda a lista de favoritos a cada conexão: é o sinal de que voltou.
        await back.SendTextAsync(back.Envelope("pc.apps.v1", new JsonObject
        {
            ["apps"] = new JsonArray(),
            ["at"] = "2026-11-01T14:00:00Z",
        }));

        await ExpectRevokedCloseAsync(back, sessionId);
        // A trilha é gravada logo depois do aviso (a mesma rotina): espera ela aparecer.
        await TransportApp.WaitUntilAsync(
            async () =>
            {
                await using var after = app.App.Db();
                return await after.PairingAudit.CountAsync(a => a.Event == "pc_direct_closed", Ct) == 1;
            },
            "trilha do fechamento");
    }

    [Fact]
    public async Task LoggingOutAnotherSession_LeavesTheChannelAlone()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var other = await app.App.LoginAsync();
        var (answer, _) = await OpenAsync(app, agent);

        using var logout = await app.App.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/logout", bearer: other.AccessToken);

        logout.StatusCode.Should().Be(HttpStatusCode.NoContent);
        await ExpectStillOpenAsync(app, agent, answer.GetProperty("sessionId").GetGuid());
    }

    [Fact]
    public async Task ChangingThePassword_ClosesTheChannelsOfTheOtherSessions_ButNotTheOneThatChangedIt()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var changer = await app.App.LoginAsync();
        var (answer, _) = await OpenAsync(app, agent);

        using var changed = await app.App.SendAsync(
            HttpMethod.Post, "/api/v1/identity/me/password",
            new { currentPassword = app.App.OwnerPassword, newPassword = "pw-" + Guid.NewGuid().ToString("N") },
            bearer: changer.AccessToken);

        changed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        await ExpectRevokedCloseAsync(agent, answer.GetProperty("sessionId").GetGuid());
    }

    [Fact]
    public async Task ChangingThePasswordFromTheSessionThatOpenedTheChannel_KeepsTheChannel()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var (answer, _) = await OpenAsync(app, agent);

        using var changed = await app.App.SendAsync(
            HttpMethod.Post, "/api/v1/identity/me/password",
            new { currentPassword = app.App.OwnerPassword, newPassword = "pw-" + Guid.NewGuid().ToString("N") },
            bearer: app.Login.AccessToken);

        changed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        await ExpectStillOpenAsync(app, agent, answer.GetProperty("sessionId").GetGuid());
    }

    [Theory]
    [InlineData(UserAccessChangeKind.AccountDisabled, null)]
    [InlineData(UserAccessChangeKind.ModuleRemoved, "module:pc")]
    [InlineData(UserAccessChangeKind.SessionsEnded, null)]
    public async Task TheListener_ClosesTheChannelWhenTheAccountIsDisabledTheModuleIsRemovedOrAllSessionsEnd(
        UserAccessChangeKind kind, string? module)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var (answer, _) = await OpenAsync(app, agent);
        var userId = await OwnerIdAsync(app);

        await using (var scope = app.App.Services.CreateAsyncScope())
        {
            var listener = scope.ServiceProvider.GetServices<IUserAccessListener>().OfType<PcRtcAccessListener>().Single();
            await listener.ChangedAsync(new UserAccessChange(userId, kind, Module: module), Ct);
        }

        await ExpectRevokedCloseAsync(agent, answer.GetProperty("sessionId").GetGuid());
    }

    [Fact]
    public async Task TheListener_IgnoresAnotherModule_AndAnotherPerson()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var (answer, _) = await OpenAsync(app, agent);
        var userId = await OwnerIdAsync(app);

        await using (var scope = app.App.Services.CreateAsyncScope())
        {
            var listener = scope.ServiceProvider.GetServices<IUserAccessListener>().OfType<PcRtcAccessListener>().Single();
            await listener.ChangedAsync(new UserAccessChange(userId, UserAccessChangeKind.ModuleRemoved, Module: "module:tv"), Ct);
            await listener.ChangedAsync(new UserAccessChange(Guid.NewGuid(), UserAccessChangeKind.AccountDisabled), Ct);
        }

        await ExpectStillOpenAsync(app, agent, answer.GetProperty("sessionId").GetGuid());
    }

    // ---- as mesmas mudanças de acesso, pelas rotas de verdade do Identity (não só pelo ouvinte) ----

    [Fact]
    public async Task SigningOutOfAllOtherSessions_ThroughTheRoute_ClosesTheirChannels_ButNotTheCurrentOne()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var keeper = await app.App.LoginAsync();
        var (answer, _) = await OpenAsync(app, agent);
        var sessionId = answer.GetProperty("sessionId").GetGuid();

        using var revoked = await app.App.SendAsync(HttpMethod.Post, "/api/v1/identity/sessions/others/revoke", bearer: keeper.AccessToken);

        revoked.StatusCode.Should().BeOneOf(HttpStatusCode.NoContent, HttpStatusCode.OK);
        await ExpectRevokedCloseAsync(agent, sessionId);
    }

    [Fact]
    public async Task RevokingJustThatSession_ThroughTheRoute_ClosesItsChannel()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var other = await app.App.LoginAsync();
        var (answer, _) = await OpenAsync(app, agent);
        var openingSession = SessionOf(app.Login);

        using var revoked = await app.App.SendAsync(
            HttpMethod.Post, $"/api/v1/identity/sessions/{openingSession}/revoke", bearer: other.AccessToken);

        revoked.StatusCode.Should().BeOneOf(HttpStatusCode.NoContent, HttpStatusCode.OK);
        await ExpectRevokedCloseAsync(agent, answer.GetProperty("sessionId").GetGuid());
    }
}
