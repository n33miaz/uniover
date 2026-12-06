using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using UniOver.BuildingBlocks.Messaging;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Tv;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PresenceService;
using UniOver.Modules.Devices.Ports;
using UniOver.SharedKernel;

namespace UniOver.IntegrationTests.Devices.Pairing;

/// <summary>
/// Reinstalar o agente no mesmo PC (ADR 0030): na aprovação do dono, o agente novo substitui o antigo da mesma conta, desligado,
/// pelo mesmo hash do PC ou, no antigo sem hash, pelo mesmo nome; a TV passa ao novo pelo evento entre os módulos. O
/// <see cref="TvApp"/> já começa com "PC Casa" pareado sem hash (como um agente anterior) e com a TV dele.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class SamePcTakeoverTests(PostgresFixture postgres)
{
    private static readonly string Hash = new('a', 64);
    private static readonly string OtherHash = new('b', 64);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task LegacyAgentOffline_WithTheSameName_IsReplaced_AndItsTvAnswersThroughTheNewAgent()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var tvId = await TvIdAsync(app, app.Agent.Slug);
        app.PassReconnectGrace();

        var (agent, approved) = await PairAsync(app, "PC Casa", Hash);

        approved.GetProperty("replacedAgentId").GetGuid().Should().Be(app.Agent.Id);
        await using (var devices = DevicesApp.CreateContext(app.Database.OwnerConnection))
        {
            var old = await devices.Agents.SingleAsync(a => a.Id == app.Agent.Id, Ct);
            old.IsRevoked.Should().BeTrue();
            old.RevokeReason.Should().Be("replaced");
            (await devices.Agents.SingleAsync(a => a.Id == agent.Id, Ct)).MachineHash.Should().Be(Hash);
            var trail = await devices.PairingAudit.Where(e => e.AgentId == app.Agent.Id && e.Event == PairingEvents.AgentRevoked).SingleAsync(Ct);
            trail.PairingId.Should().NotBeNull("a revogação fica ligada ao pareamento que a causou");
            trail.UserId.Should().NotBeNull();
        }

        await TvApp.WaitUntilAsync(async () => await SlugOfAsync(app, tvId) == agent.Slug, "TV passada ao agente novo");
        await using (var tv = app.Db())
        {
            (await tv.Tvs.CountAsync(Ct)).Should().Be(1, "a substituição não cria uma segunda TV");
        }

        // A TV responde pelo agente novo: o comando chega a ele, não ao revogado.
        await using var fake = await app.ConnectAsync(agent);
        await TvApp.WaitUntilAsync(() => app.Presence.Get(agent.Slug)?.Connected == true, "agente novo conectado");
        await fake.SendHelloAsync("1.0.0", "tv.remote", "tv.kind.android");
        await TvApp.WaitUntilAsync(() => app.Presence.Get(agent.Slug)?.Capabilities.Contains("tv.remote") == true, "capacidades");
        var key = app.PostAsync("/api/v1/tv/keys", new { key = "VOLUME_UP" });
        var command = await TvApp.NextCommandAsync(fake);
        await TvApp.ReplyAsync(fake, command);
        using var response = await key.WaitAsync(TimeSpan.FromSeconds(10), Ct);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        command.GetProperty("target").GetString().Should().Be("agent:" + agent.Slug);
    }

    [Fact]
    public async Task OfflineAgentWithTheSameHash_IsReplaced_EvenWithAnotherName()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (old, _) = await PairAsync(app, "PC Sala", Hash);
        var tvId = await TvIdAsync(app, old.Slug);
        app.PassReconnectGrace();

        var (agent, approved) = await PairAsync(app, "DESKTOP-NOVO", Hash);

        approved.GetProperty("replacedAgentId").GetGuid().Should().Be(old.Id);
        await TvApp.WaitUntilAsync(async () => await SlugOfAsync(app, tvId) == agent.Slug, "TV passada ao agente novo");
    }

    [Fact]
    public async Task ConnectedLegacyAgent_WithTheSameName_IsNeverReplaced()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var connected = await app.ConnectAndWaitAsync();

        var (_, approved) = await PairAsync(app, "PC Casa", Hash);

        await ExpectNoTakeoverAsync(app, approved, app.Agent);
    }

    [Fact]
    public async Task ConnectedAgentWithTheSameHash_IsNeverReplaced()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (old, _) = await PairAsync(app, "PC Sala", Hash);
        await using var connected = await app.ConnectAsync(old);
        await TvApp.WaitUntilAsync(() => app.Presence.Get(old.Slug)?.Connected == true, "agente antigo conectado");

        var (_, approved) = await PairAsync(app, "PC Sala", Hash);

        await ExpectNoTakeoverAsync(app, approved, old);
    }

    [Fact]
    public async Task AgentThatJustDisconnected_IsNotReplacedWithinTheReconnectGrace()
    {
        await using var app = await TvApp.StartAsync(postgres);
        app.PassReconnectGrace();
        await using (await app.ConnectAndWaitAsync())
        {
        }

        await TvApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "agente antigo desligado");

        var (_, approved) = await PairAsync(app, "PC Casa", Hash);

        await ExpectNoTakeoverAsync(app, approved, app.Agent);
    }

    [Fact]
    public async Task GuestAtTheComputerLimit_ReplacesTheOwnPc_ButStillCannotAddAnother()
    {
        await using var app = await DevicesApp.StartAsync(postgres);
        var guest = await app.NewGuestAsync();
        await app.ConfirmWithPasswordAsync(guest);
        var first = await GuestApproveAsync(app, guest, "PC 1", Hash);
        await GuestApproveAsync(app, guest, "PC 2", OtherHash);
        app.Time.Advance(TimeSpan.FromSeconds(30));

        var replacing = await GuestApproveAsync(app, guest, "PC 1", Hash);
        using var refused = await StartAndApproveOwnAsync(app, guest, "PC 3", new string('c', 64));

        replacing.GetProperty("replacedAgentId").GetGuid().Should().Be(first.GetProperty("id").GetGuid());
        refused.StatusCode.Should().Be(HttpStatusCode.Conflict, "sem substituição o teto de computadores continua valendo");
        await using var devices = app.Db();
        (await devices.Agents.CountAsync(a => a.RevokedAt == null, Ct)).Should().Be(2);
    }

    [Fact]
    public async Task AgentOfAnotherAccount_IsNeverReplaced()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using (var devices = DevicesApp.CreateContext(app.Database.OwnerConnection))
        {
            // O mesmo PC, mas pareado por outra conta: quem aprova agora não é o dono dele.
            await devices.Database.ExecuteSqlAsync(
                $"update devices.agents set paired_by = {Guid.NewGuid()}, machine_hash = {Hash} where id = {app.Agent.Id}", Ct);
        }

        var (_, approved) = await PairAsync(app, "PC Casa", Hash);

        await ExpectNoTakeoverAsync(app, approved, app.Agent);
    }

    [Fact]
    public async Task NewAgentWithoutHash_NeverReplacesAnything()
    {
        await using var app = await TvApp.StartAsync(postgres);

        var (_, approved) = await PairAsync(app, "PC Casa", machineHash: null);

        await ExpectNoTakeoverAsync(app, approved, app.Agent);
    }

    [Fact]
    public async Task OldAgentWithAnotherHash_IsNotReplacedByName()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (old, _) = await PairAsync(app, "PC Sala", OtherHash);

        var (_, approved) = await PairAsync(app, "PC Sala", Hash);

        await ExpectNoTakeoverAsync(app, approved, old);
    }

    [Fact]
    public async Task DevicesModel_MatchesTheLastMigrationSnapshot()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var devices = DevicesApp.CreateContext(app.Database.OwnerConnection);

        devices.Database.HasPendingModelChanges().Should().BeFalse("o modelo do código e o último snapshot de migration precisam coincidir");
        (await devices.Database.GetPendingMigrationsAsync(Ct)).Should().BeEmpty();
    }

    [Theory]
    [InlineData("ABC")]
    [InlineData("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")]
    public async Task Start_WithAMalformedHash_Returns400(string machineHash)
    {
        await using var app = await TvApp.StartAsync(postgres);

        using var response = await app.SendAsync(
            HttpMethod.Post, "/api/v1/devices/pairing/start",
            new { agentName = "PC Casa", platform = "windows", agentVersion = "0.1.0", machineHash }, bearer: null);

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await TvApp.JsonAsync(response)).GetProperty("errors").TryGetProperty("machineHash", out _).Should().BeTrue();
    }

    [Fact]
    public async Task Takeover_ClosesTheReplacedAgentsLivePresenceConnectionImmediately()
    {
        await using var app = await DevicesApp.StartAsync(postgres, new DevicesAppOptions
        {
            RequireStepUp = false,
            ConfigureServices = services => services.Replace(ServiceDescriptor.Scoped<IEventBus, NoOpEventBus>()),
        });
        var owner = await app.LoginAsync();
        var first = await PairWithHashAsync(app, owner, "PC Casa", Hash);
        app.Time.Advance(TimeSpan.FromSeconds(30));

        var states = app.Services.GetRequiredService<PresenceServiceStates>();
        using var admission = states.BeginAdmission();
        var session = new RecordingPresenceSession(first.Slug);
        states.TryAttach(session, admission, out _).Should().BeTrue();

        var second = await PairWithHashAsync(app, owner, "PC Casa", Hash);

        second.Approved.GetProperty("replacedAgentId").GetGuid().Should().Be(first.Id);
        session.Closes.Should().Equal(AgentCloseReason.Revoked);
    }

    private static async Task<(Guid Id, string Slug, JsonElement Approved)> PairWithHashAsync(
        DevicesApp app, LoggedIn owner, string name, string machineHash)
    {
        using var start = await app.SendAsync(
            HttpMethod.Post, "/api/v1/devices/pairing/start",
            new { agentName = name, platform = "windows", agentVersion = "0.2.0", machineHash });
        start.StatusCode.Should().Be(HttpStatusCode.OK);
        var started = await DevicesApp.JsonAsync(start);
        var approved = await app.ApproveAsync(owner, started.GetProperty("userCode").GetString()!);
        return (approved.GetProperty("id").GetGuid(), approved.GetProperty("slug").GetString()!, approved);
    }

    private sealed class NoOpEventBus : IEventBus
    {
        public Task PublishAsync(IIntegrationEvent integrationEvent, CancellationToken cancellationToken = default) =>
            Task.CompletedTask;
    }

    private sealed class RecordingPresenceSession(string agentId) : IAgentSession
    {
        public string AgentId { get; } = agentId;

        public List<AgentCloseReason> Closes { get; } = [];

        public ValueTask<byte[]?> ReceiveAsync(CancellationToken cancellationToken) => ValueTask.FromResult<byte[]?>(null);

        public ValueTask<bool> SendAsync(ReadOnlyMemory<byte> envelope, CancellationToken cancellationToken) =>
            ValueTask.FromResult(true);

        public Task CloseAsync(AgentCloseReason reason, CancellationToken cancellationToken)
        {
            Closes.Add(reason);
            return Task.CompletedTask;
        }

        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }

    private static async Task<JsonElement> GuestApproveAsync(DevicesApp app, GuestSession guest, string name, string hash)
    {
        using var response = await StartAndApproveOwnAsync(app, guest, name, hash);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return await DevicesApp.JsonAsync(response);
    }

    private static async Task<HttpResponseMessage> StartAndApproveOwnAsync(
        DevicesApp app, GuestSession guest, string name, string machineHash)
    {
        using var start = await app.SendAsync(
            HttpMethod.Post, "/api/v1/devices/pairing/start", new { agentName = name, platform = "windows", agentVersion = "0.2.0", machineHash });
        start.StatusCode.Should().Be(HttpStatusCode.OK);
        var userCode = (await DevicesApp.JsonAsync(start)).GetProperty("userCode").GetString();
        return await app.ApproveOwnRawAsync(guest.Login, new { userCode });
    }

    /// <summary>O pareamento segue normal: nada revogado, a TV antiga fica com o antigo e o novo ganha a TV dele.</summary>
    private static async Task ExpectNoTakeoverAsync(TvApp app, JsonElement approved, PairedAgent old)
    {
        approved.GetProperty("replacedAgentId").ValueKind.Should().Be(JsonValueKind.Null);
        await using (var devices = DevicesApp.CreateContext(app.Database.OwnerConnection))
        {
            (await devices.Agents.SingleAsync(a => a.Id == old.Id, Ct)).IsRevoked.Should().BeFalse();
        }

        await using var tv = app.Db();
        (await tv.Tvs.CountAsync(t => t.AgentSlug == old.Slug, Ct)).Should().Be(1);
        var slug = approved.GetProperty("slug").GetString();
        (await tv.Tvs.CountAsync(t => t.AgentSlug == slug, Ct)).Should().Be(1);
    }

    private static async Task<Guid> TvIdAsync(TvApp app, string slug)
    {
        await using var tv = app.Db();
        return await tv.Tvs.Where(t => t.AgentSlug == slug).Select(t => t.Id).SingleAsync(Ct);
    }

    private static async Task<string> SlugOfAsync(TvApp app, Guid tvId)
    {
        await using var tv = app.Db();
        return await tv.Tvs.AsNoTracking().Where(t => t.Id == tvId).Select(t => t.AgentSlug).SingleAsync(Ct);
    }

    /// <summary>Pareamento completo (start com o hash, aprovação do dono, consulta), mantendo a TV que a aprovação cria.</summary>
    private static async Task<(PairedAgent Agent, JsonElement Approved)> PairAsync(TvApp app, string name, string? machineHash)
    {
        using var start = await app.SendAsync(
            HttpMethod.Post, "/api/v1/devices/pairing/start",
            new { agentName = name, platform = "windows", agentVersion = "0.2.0", machineHash }, bearer: null);
        start.StatusCode.Should().Be(HttpStatusCode.OK);
        var started = await TvApp.JsonAsync(start);

        using var approve = await app.PostAsync("/api/v1/devices/pairing/approve", new { userCode = started.GetProperty("userCode").GetString() });
        approve.StatusCode.Should().Be(HttpStatusCode.OK);
        var approved = await TvApp.JsonAsync(approve);

        using var poll = await app.SendAsync(
            HttpMethod.Post, "/api/v1/devices/pairing/poll",
            new { pairingId = started.GetProperty("pairingId").GetGuid(), deviceCode = started.GetProperty("deviceCode").GetString() },
            bearer: null);
        poll.StatusCode.Should().Be(HttpStatusCode.OK);
        var polled = await TvApp.JsonAsync(poll);
        var agent = new PairedAgent(
            approved.GetProperty("id").GetGuid(), polled.GetProperty("agentId").GetString()!, polled.GetProperty("deviceToken").GetString()!);
        return (agent, approved);
    }
}
