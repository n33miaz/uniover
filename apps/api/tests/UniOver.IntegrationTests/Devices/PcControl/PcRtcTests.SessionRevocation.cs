using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.Tokens;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Identity.Contracts;
using UniOver.SharedKernel;

namespace UniOver.IntegrationTests.Devices.PcControl;

public sealed partial class PcRtcTests
{
    // ---- o canal não sobrevive à sessão que o autorizou ----

    private static readonly string[] OnlyTv = ["module:tv"];

    private static readonly string[] OnlyPc = ["module:pc"];

    private static Guid SessionOf(LoggedIn login) =>
        Guid.Parse(new Microsoft.IdentityModel.JsonWebTokens.JsonWebTokenHandler().ReadJsonWebToken(login.AccessToken).GetClaim("sid").Value);

    private static async Task ExpectRevokedCloseAsync(FakeAgent agent, Guid sessionId)
    {
        var told = (await agent.ReceiveAsync())!.Value;
        told.GetProperty("type").GetString().Should().Be("pc.rtc.close.v1");
        told.GetProperty("body").GetProperty("sessionId").GetGuid().Should().Be(sessionId);
        told.GetProperty("body").GetProperty("reason").GetString().Should().Be("revoked");
    }

    /// <summary>
    /// Prova que o canal NÃO foi fechado pela API: o próximo aviso que o agente recebe é o fechamento pedido agora pelo dono
    /// (<c>requested</c>), e não um <c>revoked</c> antes dele. Sem esperar por "nada chegar" (que não prova nada).
    /// </summary>
    private static async Task ExpectStillOpenAsync(TransportApp app, FakeAgent agent, Guid sessionId)
    {
        using var close = await PostAsync(app, $"{sessionId}/close", null, app.Login.AccessToken);
        close.StatusCode.Should().Be(HttpStatusCode.NoContent, "a sessão seguia aberta para o dono");
        var told = (await agent.ReceiveAsync())!.Value;
        told.GetProperty("body").GetProperty("sessionId").GetGuid().Should().Be(sessionId);
        told.GetProperty("body").GetProperty("reason").GetString().Should().Be("requested");
    }

    /// <summary>O convidado pareia o PRÓPRIO PC (com o canal direto) e abre um canal com a sessão dele.</summary>
    private static Task<(FakeAgent Agent, GuestSession Guest, Guid ChannelId)> GuestWithChannelAsync(
        TransportApp app, string label, params string[] moreCapabilities) =>
        GuestWithChannelAsync(app, label, OnlyPc, moreCapabilities);

    /// <summary>O mesmo, com as permissões do convidado além de <c>module:tv</c> (a que deixa parear o próprio PC).</summary>
    private static async Task<(FakeAgent Agent, GuestSession Guest, Guid ChannelId)> GuestWithChannelAsync(
        TransportApp app, string label, string[] pcPermissions, params string[] moreCapabilities)
    {
        var guest = await app.App.NewGuestAsync(["module:tv", .. pcPermissions], label);
        await app.App.ConfirmWithPasswordAsync(guest);
        var started = await app.App.StartAsync($"PC de {label}");
        using var approved = await app.App.ApproveOwnRawAsync(guest.Login, new { userCode = started.UserCode, tvName = $"TV de {label}" });
        approved.StatusCode.Should().Be(HttpStatusCode.OK);
        using var poll = await app.App.PollRawAsync(started.PairingId, started.DeviceCode);
        var credentials = await DevicesApp.JsonAsync(poll);
        var slug = credentials.GetProperty("agentId").GetString()!;
        var agent = await FakeAgent.ConnectAsync(app.Server, slug, credentials.GetProperty("deviceToken").GetString()!);
        await agent.SendHelloAsync("0.1.0+3f2a9c1d4e5b", ["transport.keepalive.v1", Control, Rtc, .. moreCapabilities]);
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(slug)?.AgentVersion is not null, $"hello do PC de {label}");

        var posting = PostAsync(app, "offer", new { sdp = FakeSdp }, guest.Login.AccessToken);
        await AnswerOfferAsync(agent);
        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (agent, guest, (await DevicesApp.JsonAsync(response)).GetProperty("sessionId").GetGuid());
    }

    [Fact]
    public async Task PausingTheGuest_ThroughTheRoute_ClosesTheChannelOfHisOwnPc()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var (agent, guest, channel) = await GuestWithChannelAsync(app, "Alice");
        await using var _ = agent;

        using var paused = await app.App.SendAsync(
            HttpMethod.Post, $"/api/v1/identity/guests/{guest.UserId}/pause", bearer: app.Login.AccessToken);

        paused.StatusCode.Should().BeOneOf(HttpStatusCode.NoContent, HttpStatusCode.OK);
        await ExpectRevokedCloseAsync(agent, channel);
    }

    [Fact]
    public async Task RevokingTheGuest_ThroughTheRoute_ClosesTheChannelOfHisOwnPc()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var (agent, guest, channel) = await GuestWithChannelAsync(app, "Bruno");
        await using var _ = agent;

        using var revoked = await app.App.SendAsync(
            HttpMethod.Post, $"/api/v1/identity/guests/{guest.UserId}/revoke", bearer: app.Login.AccessToken);

        revoked.StatusCode.Should().BeOneOf(HttpStatusCode.NoContent, HttpStatusCode.OK);
        await ExpectRevokedCloseAsync(agent, channel);
    }

    private static async Task AllowPermissionsChangeAsync(TransportApp app)
    {
        // A confirmação (passkey) da troca de permissões: gravada direto, como os outros testes do Identity fazem.
        var ownerId = Guid.Parse(new Microsoft.IdentityModel.JsonWebTokens.JsonWebTokenHandler().ReadJsonWebToken(app.Login.AccessToken).Subject);
        await using var scope = app.App.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<UniOver.Modules.Identity.Persistence.IdentityDbContext>();
        db.StepUpConfirmations.Add(UniOver.Modules.Identity.Domain.StepUpConfirmation.Create(
            ownerId,
            SessionOf(app.Login),
            UniOver.Modules.Identity.Domain.StepUpActions.PermissionsChange,
            app.App.Time.GetUtcNow(),
            TimeSpan.FromMinutes(5)));
        await db.SaveChangesAsync(Ct);
    }

    [Fact]
    public async Task TakingTheModulePcAwayFromTheGuest_ThroughTheRoute_ClosesTheChannel()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var (agent, guest, channel) = await GuestWithChannelAsync(app, "Carla");
        await using var _ = agent;
        await AllowPermissionsChangeAsync(app);

        using var put = await app.App.SendAsync(
            HttpMethod.Put, $"/api/v1/identity/guests/{guest.UserId}/permissions", new { permissions = OnlyTv },
            bearer: app.Login.AccessToken);

        put.StatusCode.Should().Be(HttpStatusCode.OK, await put.Content.ReadAsStringAsync(Ct));
        await ExpectRevokedCloseAsync(agent, channel);
    }

    [Fact]
    public async Task TakingAnotherModuleAwayFromTheGuest_LeavesTheChannelAlone()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var (agent, guest, channel) = await GuestWithChannelAsync(app, "Davi");
        await using var _ = agent;
        await AllowPermissionsChangeAsync(app);

        using var put = await app.App.SendAsync(
            HttpMethod.Put, $"/api/v1/identity/guests/{guest.UserId}/permissions", new { permissions = OnlyPc },
            bearer: app.Login.AccessToken);

        put.StatusCode.Should().Be(HttpStatusCode.OK, await put.Content.ReadAsStringAsync(Ct));
        using var close = await PostAsync(app, $"{channel}/close", null, guest.Login.AccessToken);
        close.StatusCode.Should().Be(HttpStatusCode.NoContent, "a sessão seguia aberta para o convidado");
        var told = (await agent.ReceiveAsync())!.Value;
        told.GetProperty("body").GetProperty("reason").GetString().Should().Be("requested");
    }

    // ---- a rodada de revisão: oferta perdida na corrida, piso do token, aviso depois do commit ----

    private static async Task ReplyToOfferAsync(FakeAgent agent, JsonElement offer)
    {
        var id = offer.GetProperty("id").GetGuid();
        await agent.SendTextAsync(agent.Envelope(
            "pc.rtc.answer.v1",
            new JsonObject { ["sessionId"] = offer.GetProperty("body").GetProperty("sessionId").GetGuid(), ["sdp"] = "ANSWER-SDP" },
            id));
        await agent.SendTextAsync(agent.Envelope("command.result.v1", new JsonObject { ["ok"] = true }, id));
    }

    [Fact]
    public async Task AnOffer_WhoseSessionIsRevokedWhileItIsAnswered_Gets409_AndTheAgentIsToldToCloseItAgain()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var other = await app.App.LoginAsync();

        var posting = PostAsync(app, "offer", new { sdp = FakeSdp });
        var offer = (await agent.ReceiveAsync())!.Value;
        var sessionId = offer.GetProperty("body").GetProperty("sessionId").GetGuid();

        // A pessoa perde a sessão que pediu o canal enquanto o agente ainda atende a oferta.
        using var revoked = await app.App.SendAsync(
            HttpMethod.Post, $"/api/v1/identity/sessions/{SessionOf(app.Login)}/revoke", bearer: other.AccessToken);
        revoked.StatusCode.Should().BeOneOf(HttpStatusCode.NoContent, HttpStatusCode.OK);
        await ExpectRevokedCloseAsync(agent, sessionId);

        await ReplyToOfferAsync(agent, offer);
        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-direct-revoked");
        (await response.Content.ReadAsStringAsync(Ct)).Should().NotContain("ANSWER-SDP", "nada do canal chega a quem perdeu o acesso");
        await ExpectRevokedCloseAsync(agent, sessionId);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_direct_opened", Ct)).Should().Be(0);
    }

    private static Task<Guid> OwnerIdAsyncFromToken(TransportApp app) =>
        Task.FromResult(Guid.Parse(new Microsoft.IdentityModel.JsonWebTokens.JsonWebTokenHandler().ReadJsonWebToken(app.Login.AccessToken).Subject));

    [Fact]
    public async Task TheListener_KeepsInTheRegistryWhatTheCloseDidNotReach_AndNeverThrows()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var (answer, _) = await OpenAsync(app, agent);
        var reached = answer.GetProperty("sessionId").GetGuid();
        var userId = await OwnerIdAsyncFromToken(app);
        var registry = app.App.Services.GetRequiredService<PcRtcSessions>();
        var unreachable = registry.Open(userId, Guid.NewGuid(), "pc-fora-do-ar");

        await using (var scope = app.App.Services.CreateAsyncScope())
        {
            var listener = scope.ServiceProvider.GetServices<IUserAccessListener>().OfType<PcRtcAccessListener>().Single();
            var act = () => listener.ChangedAsync(new UserAccessChange(userId, UserAccessChangeKind.AccountDisabled), Ct);
            await act.Should().NotThrowAsync();
        }

        await ExpectRevokedCloseAsync(agent, reached);
        registry.Get(reached, userId, negotiating: false).Should().BeNull("o aviso saiu: sai do registro");
        registry.Get(unreachable.Id, userId, negotiating: false).Should().NotBeNull("o aviso não o alcançou: a sessão fica");
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_direct_closed", Ct)).Should().Be(1, "só a que foi avisada entra na trilha");
    }

    private sealed class AccessProbe : IUserAccessListener
    {
        private int _calls;

        public string Connection { get; set; } = string.Empty;

        public int Calls => Volatile.Read(ref _calls);

        public bool? FamilyLockFree { get; private set; }

        public long? ActiveTokensOfFamily { get; private set; }

        public async Task ChangedAsync(UserAccessChange change, CancellationToken cancellationToken = default)
        {
            if (change.Kind != UserAccessChangeKind.SessionEnded || change.SessionId is not { } family)
            {
                return;
            }

            // Uma conexão nova, como a de qualquer outra requisição: só vê o que já foi gravado, e a trava da família só está livre
            // se a transação que revogou já acabou.
            await using var connection = new Npgsql.NpgsqlConnection(Connection);
            await connection.OpenAsync(cancellationToken);
            await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
            await using var command = new Npgsql.NpgsqlCommand(
                "SELECT pg_try_advisory_xact_lock(hashtextextended(@key, 0)), "
                + "(SELECT count(*) FROM identity.refresh_tokens WHERE family_id = @family AND revoked_at IS NULL)",
                connection,
                transaction);
            command.Parameters.AddWithValue("key", family.ToString("N"));
            command.Parameters.AddWithValue("family", family);
            await using var reader = await command.ExecuteReaderAsync(cancellationToken);
            await reader.ReadAsync(cancellationToken);
            FamilyLockFree = reader.GetBoolean(0);
            ActiveTokensOfFamily = reader.GetInt64(1);
            Interlocked.Increment(ref _calls);
        }
    }

    [Fact]
    public async Task AReusedRefreshToken_ClosesTheChannel_OnlyAfterTheCommit_AndOutsideTheFamilyLock()
    {
        var probe = new AccessProbe();
        await using var app = await TransportApp.StartAsync(
            postgres, new DevicesAppOptions { ConfigureServices = services => services.AddSingleton<IUserAccessListener>(probe) });
        probe.Connection = app.App.Database.OwnerConnection;
        await using var agent = await ConnectDirectAsync(app);
        var (answer, _) = await OpenAsync(app, agent);

        // Rotaciona uma vez e reapresenta o token antigo depois da folga de reuso: a família inteira cai.
        using var rotated = await app.App.RefreshRawAsync(app.Login.RefreshSecret);
        rotated.StatusCode.Should().Be(HttpStatusCode.OK);
        app.App.Time.Advance(TimeSpan.FromSeconds(4));
        using var replay = await app.App.RefreshRawAsync(app.Login.RefreshSecret);
        replay.StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        await ExpectRevokedCloseAsync(agent, answer.GetProperty("sessionId").GetGuid());
        probe.Calls.Should().Be(1);
        probe.FamilyLockFree.Should().BeTrue("o aviso corre depois do commit, sem a trava da família");
        probe.ActiveTokensOfFamily.Should().Be(0, "a revogação já estava gravada quando o aviso saiu");
    }
}
