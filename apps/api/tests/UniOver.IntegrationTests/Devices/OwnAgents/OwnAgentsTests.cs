using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Devices.UnlockApproval;
using UniOver.IntegrationTests.Identity;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.UnlockApproval;

namespace UniOver.IntegrationTests.Devices.OwnAgents;

/// <summary>Cada conta vê e remove os PCs que ela mesma pareou, sem depender do administrador e sem alcançar os de outra conta.</summary>
[Collection(PostgresGroup.Name)]
public sealed class OwnAgentsTests(PostgresFixture postgres)
{
    private const string ListUrl = "/api/v1/devices/agents/own";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static string RevokeUrl(Guid id) => $"/api/v1/devices/agents/{id}/revoke-own";

    // Sem a reconfirmação da senha ao parear (só vale em Development): aqui o pareamento é só o meio.
    private Task<DevicesApp> StartAsync() => DevicesApp.StartAsync(postgres, new DevicesAppOptions { RequireStepUp = false });

    private static Task<GuestSession> PcGuestAsync(DevicesApp app, string label = "Raphael") => app.NewGuestAsync(["module:pc"], label);

    private static async Task<Guid> PairOwnAsync(DevicesApp app, GuestSession guest, string name)
    {
        var started = await app.StartAsync(name);
        using var response = await app.ApproveOwnRawAsync(guest.Login, new { userCode = started.UserCode, createTv = false });
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await DevicesApp.JsonAsync(response)).GetProperty("id").GetGuid();
    }

    private static Task<HttpResponseMessage> ListRawAsync(DevicesApp app, string? bearer) => app.SendAsync(HttpMethod.Get, ListUrl, bearer: bearer);

    private static Task<HttpResponseMessage> RevokeRawAsync(DevicesApp app, Guid id, string? bearer, object? body = null) =>
        app.SendAsync(HttpMethod.Post, RevokeUrl(id), body, bearer);

    private static Task<HttpResponseMessage> RenameRawAsync(DevicesApp app, Guid id, string? name, string? bearer) =>
        app.SendAsync(HttpMethod.Post, $"/api/v1/devices/agents/{id}/rename-own", new { name }, bearer);

    private static async Task<string> NameAsync(DevicesApp app, Guid id)
    {
        await using var db = app.Db();
        return (await db.Agents.SingleAsync(a => a.Id == id, Ct)).Name;
    }

    private static async Task<PairingAuditEntry[]> RenamesAsync(DevicesApp app)
    {
        await using var db = app.Db();
        return await db.PairingAudit.Where(a => a.Event == "agent_renamed").ToArrayAsync(Ct);
    }

    private static async Task<JsonElement[]> ListAsync(DevicesApp app, string bearer)
    {
        using var response = await ListRawAsync(app, bearer);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (response.Headers.CacheControl?.NoStore).Should().BeTrue();
        return [.. (await DevicesApp.JsonAsync(response)).EnumerateArray()];
    }

    private static async Task<Guid[]> IdsAsync(DevicesApp app, string bearer) =>
        [.. (await ListAsync(app, bearer)).Select(a => a.GetProperty("id").GetGuid())];

    private static async Task<bool> IsRevokedAsync(DevicesApp app, Guid id)
    {
        await using var db = app.Db();
        return (await db.Agents.SingleAsync(a => a.Id == id, Ct)).IsRevoked;
    }

    [Fact]
    public async Task EachAccount_SeesOnlyThePcsItPaired()
    {
        await using var app = await StartAsync();
        var (raphael, bia) = (await PcGuestAsync(app), await PcGuestAsync(app, "Bia"));
        var owner = await app.LoginAsync();
        var first = await PairOwnAsync(app, raphael, "PC 1");
        var second = await PairOwnAsync(app, raphael, "PC 2");
        var other = await PairOwnAsync(app, bia, "PC da Bia");
        var administrator = await app.PairAsync(owner, "PC do dono");

        var own = await ListAsync(app, raphael.Login.AccessToken);
        own.Select(a => a.GetProperty("id").GetGuid()).Should().Equal(first, second);
        own.Should().OnlyContain(a => !a.GetProperty("connected").GetBoolean()
            && !a.GetProperty("updatePending").GetBoolean()
            && !a.GetProperty("canUnlock").GetBoolean());
        (await IdsAsync(app, bia.Login.AccessToken)).Should().Equal(other);
        (await IdsAsync(app, owner.AccessToken)).Should().Equal([administrator.AgentId], "a lista própria do administrador não mostra o PC do convidado");
    }

    [Fact]
    public async Task RemovingAPc_FreesTheLimit_AndIsIdempotent()
    {
        await using var app = await StartAsync();
        var guest = await PcGuestAsync(app);
        var first = await PairOwnAsync(app, guest, "PC 1");
        var second = await PairOwnAsync(app, guest, "PC 2");
        var third = await app.StartAsync("PC 3");
        using (var refused = await app.ApproveOwnRawAsync(guest.Login, new { userCode = third.UserCode, createTv = false }))
        {
            refused.StatusCode.Should().Be(HttpStatusCode.Conflict);
        }

        for (var attempt = 1; attempt <= 2; attempt++)
        {
            using var removed = await RevokeRawAsync(app, first, guest.Login.AccessToken, new { reason = "Vendi o PC" });
            removed.StatusCode.Should().Be(HttpStatusCode.OK, $"tentativa {attempt}");
        }

        (await IdsAsync(app, guest.Login.AccessToken)).Should().Equal(second);
        await using (var db = app.Db())
        {
            var agent = await db.Agents.SingleAsync(a => a.Id == first, Ct);
            agent.RevokedBy.Should().Be(guest.UserId);
            agent.RevokeReason.Should().Be("Vendi o PC");
            var line = await db.PairingAudit.SingleAsync(a => a.Event == PairingEvents.AgentRevoked, Ct);
            (line.AgentId, line.UserId).Should().Be((first, guest.UserId));
        }

        using var allowed = await app.ApproveOwnRawAsync(guest.Login, new { userCode = third.UserCode, createTv = false });
        allowed.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task ThePcOfAnotherAccount_AnswersLikeOneThatDoesNotExist_AndStaysPaired()
    {
        await using var app = await StartAsync();
        var (raphael, bia) = (await PcGuestAsync(app), await PcGuestAsync(app, "Bia"));
        var owner = await app.LoginAsync();
        var ofBia = await PairOwnAsync(app, bia, "PC da Bia");
        var (ofTheOwner, _, _, _) = await app.PairAsync(owner, "PC do dono");

        foreach (var (target, bearer) in new[]
        {
            (ofBia, raphael.Login.AccessToken),
            (ofTheOwner, raphael.Login.AccessToken),
            (ofBia, owner.AccessToken),
        })
        {
            using var other = await RevokeRawAsync(app, target, bearer);
            using var unknown = await RevokeRawAsync(app, Guid.NewGuid(), bearer);

            other.StatusCode.Should().Be(HttpStatusCode.NotFound);
            (await UnlockTrustTests.ShapeAsync(other)).Should().Be(await UnlockTrustTests.ShapeAsync(unknown));
            (await IsRevokedAsync(app, target)).Should().BeFalse();
        }

        // A rota do administrador não mudou: por ela, ele ainda remove o PC de qualquer conta.
        using var byAdministrator = await app.RevokeRawAsync(owner, ofBia);
        byAdministrator.StatusCode.Should().Be(HttpStatusCode.OK);
        (await IsRevokedAsync(app, ofBia)).Should().BeTrue();
    }

    [Fact]
    public async Task AGuestWithoutThePcModule_ListsAndRemovesOnlyTheOwnPcs()
    {
        await using var app = await StartAsync();
        var (guest, bia) = (await app.NewGuestAsync(["module:tv"]), await PcGuestAsync(app, "Bia"));
        var own = await PairOwnAsync(app, guest, "PC 1");
        var other = await PairOwnAsync(app, bia, "PC da Bia");

        (await IdsAsync(app, guest.Login.AccessToken)).Should().Equal(own);
        using (var refused = await RevokeRawAsync(app, other, guest.Login.AccessToken))
        {
            refused.StatusCode.Should().Be(HttpStatusCode.NotFound);
        }

        using var removed = await RevokeRawAsync(app, own, guest.Login.AccessToken);

        removed.StatusCode.Should().Be(HttpStatusCode.OK);
        (await IsRevokedAsync(app, own)).Should().BeTrue();
        (await IsRevokedAsync(app, other)).Should().BeFalse();
    }

    [Fact]
    public async Task RenamingAPc_ShowsTheNewNameAtOnce_AndRepeatingItRecordsNothingMore()
    {
        await using var app = await StartAsync();
        var guest = await PcGuestAsync(app);
        var own = await PairOwnAsync(app, guest, "PC 1");
        var other = await PairOwnAsync(app, guest, "PC 2");

        for (var attempt = 1; attempt <= 2; attempt++)
        {
            using var renamed = await RenameRawAsync(app, own, "  PC da sala ", guest.Login.AccessToken);
            renamed.StatusCode.Should().Be(HttpStatusCode.OK, $"tentativa {attempt}");
            (await DevicesApp.JsonAsync(renamed)).GetProperty("name").GetString().Should().Be("PC da sala");
        }

        (await ListAsync(app, guest.Login.AccessToken)).Select(a => a.GetProperty("name").GetString())
            .Should().BeEquivalentTo("PC da sala", "PC 2");
        (await NameAsync(app, other)).Should().Be("PC 2");
        var line = (await RenamesAsync(app)).Should().ContainSingle().Subject;
        (line.AgentId, line.UserId).Should().Be((own, guest.UserId));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("   ")]
    [InlineData("-PC")]
    [InlineData("PC <1>")]
    [InlineData("1234567890123456789012345678901234567890123456789012345678901")]
    public async Task AnInvalidName_IsRefused_AndTheOldOneStays(string? name)
    {
        await using var app = await StartAsync();
        var guest = await PcGuestAsync(app);
        var own = await PairOwnAsync(app, guest, "PC 1");

        using var response = await RenameRawAsync(app, own, name, guest.Login.AccessToken);

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await NameAsync(app, own)).Should().Be("PC 1");
        (await RenamesAsync(app)).Should().BeEmpty();
    }

    [Fact]
    public async Task RenamingAPcThatIsNotTheCallers_AnswersLikeOneThatDoesNotExist()
    {
        await using var app = await StartAsync();
        var (raphael, bia) = (await PcGuestAsync(app), await PcGuestAsync(app, "Bia"));
        var owner = await app.LoginAsync();
        var ofBia = await PairOwnAsync(app, bia, "PC da Bia");
        var removed = await PairOwnAsync(app, raphael, "PC vendido");
        using (var revoked = await RevokeRawAsync(app, removed, raphael.Login.AccessToken))
        {
            revoked.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        // O administrador também não renomeia o PC de um convidado.
        foreach (var (target, name, bearer) in new[]
        {
            (ofBia, "PC da Bia", raphael.Login.AccessToken),
            (ofBia, "PC da Bia", owner.AccessToken),
            (removed, "PC vendido", raphael.Login.AccessToken),
        })
        {
            using var other = await RenameRawAsync(app, target, "Meu PC", bearer);
            using var unknown = await RenameRawAsync(app, Guid.NewGuid(), "Meu PC", bearer);

            other.StatusCode.Should().Be(HttpStatusCode.NotFound);
            (await UnlockTrustTests.ShapeAsync(other)).Should().Be(await UnlockTrustTests.ShapeAsync(unknown));
            (await NameAsync(app, target)).Should().Be(name);
        }

        (await RenamesAsync(app)).Should().BeEmpty();
    }

    [Fact]
    public async Task TheAdministratorList_SaysOnlyWhetherEachPcIsTheCallersOwn()
    {
        await using var app = await StartAsync();
        var owner = await app.LoginAsync();
        var ofGuest = await PairOwnAsync(app, await PcGuestAsync(app), "PC do convidado");
        var (mine, _, _, _) = await app.PairAsync(owner, "PC do dono");

        using var response = await app.SendAsync(HttpMethod.Get, "/api/v1/devices/agents", bearer: owner.AccessToken);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var listed = (await DevicesApp.JsonAsync(response)).EnumerateArray().ToArray();

        listed.ToDictionary(a => a.GetProperty("id").GetGuid(), a => a.GetProperty("own").GetBoolean())
            .Should().BeEquivalentTo(new Dictionary<Guid, bool> { [ofGuest] = false, [mine] = true });
        listed.Should().OnlyContain(a => !a.EnumerateObject().Any(p => p.Name.StartsWith("pairedBy", StringComparison.OrdinalIgnoreCase)));
    }

    [Fact]
    public async Task WithoutLogin_BothRoutesRefuse()
    {
        await using var app = await StartAsync();
        var own = await PairOwnAsync(app, await PcGuestAsync(app), "PC 1");

        using var list = await ListRawAsync(app, null);
        using var revoke = await RevokeRawAsync(app, own, null);

        list.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        revoke.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await IsRevokedAsync(app, own)).Should().BeFalse();
    }

    [Fact]
    public async Task APausedAccount_IsRefused_EvenWithALiveToken()
    {
        await using var app = await StartAsync();
        var guest = await PcGuestAsync(app);
        var own = await PairOwnAsync(app, guest, "PC 1");
        await using (var identity = IdentityApp.CreateContext(app.Database.OwnerConnection))
        {
            var changed = await identity.Users.Where(u => u.Id == guest.UserId)
                .ExecuteUpdateAsync(s => s.SetProperty(u => u.PausedAt, app.Time.GetUtcNow()), Ct);
            changed.Should().Be(1);
        }

        // Passa do cache curto da situação da conta; o token de acesso segue válido.
        app.Time.Advance(TimeSpan.FromMinutes(1));
        using var list = await ListRawAsync(app, guest.Login.AccessToken);
        using var revoke = await RevokeRawAsync(app, own, guest.Login.AccessToken);

        list.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        revoke.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await IsRevokedAsync(app, own)).Should().BeFalse();
    }

    [Fact]
    public async Task AConnectedPc_ShowsOnlyWhatThePersonNeeds_AndRemovingItClosesTheConnection()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await app.ConnectAsync();
        await agent.SendTextAsync(agent.Envelope("agent.hello.v1", new JsonObject
        {
            ["agentVersion"] = "1.2.3+3f2a9c1d4e5b",
            ["capabilities"] = new JsonArray("agent.logs.v1", "agent.maintenance.v1"),
            ["os"] = "Windows 11 (10.0.26200)",
            ["uptimeSeconds"] = 3600,
            ["tv"] = new JsonObject { ["kind"] = "android", ["host"] = "192.168.0.20" },
            ["update"] = new JsonObject { ["outcome"] = "up_to_date", ["installedSha"] = new string('a', 40), ["latestSha"] = new string('b', 40) },
        }));
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.AgentVersion is not null, "o hello do agente");

        var listed = (await ListAsync(app.App, app.Login.AccessToken)).Should().ContainSingle().Subject;

        // Lista fechada (ADR 0027): endereço da TV, tempo ligado, serviço de presença, registro e manutenção são do administrador.
        listed.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo(
            ["id", "slug", "name", "platform", "createdAt", "lastSeenAt", "connected", "agentVersion", "updatePending", "canUnlock"]);
        listed.GetProperty("id").GetGuid().Should().Be(app.Agent.Id);
        listed.GetProperty("slug").GetString().Should().Be(app.Agent.Slug);
        listed.GetProperty("connected").GetBoolean().Should().BeTrue();
        listed.GetProperty("agentVersion").GetString().Should().Be("1.2.3", "o commit instalado é da manutenção");
        listed.GetProperty("lastSeenAt").ValueKind.Should().Be(JsonValueKind.String);
        listed.GetProperty("updatePending").GetBoolean().Should().BeTrue();
        listed.GetProperty("canUnlock").GetBoolean().Should().BeFalse("o agente não declarou o destrave");

        using var removed = await RevokeRawAsync(app.App, app.Agent.Id, app.Login.AccessToken);

        removed.StatusCode.Should().Be(HttpStatusCode.OK);
        await agent.WaitForCloseAsync();
        (await app.HandshakeStatusAsync(app.Agent.Slug, app.Agent.Token)).Should().NotBe(HttpStatusCode.SwitchingProtocols);
        (await ListAsync(app.App, app.Login.AccessToken)).Should().BeEmpty();
    }

    [Fact]
    public async Task CanUnlock_FollowsTheLiveConnectionOfEachPc()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var other = await app.PairAnotherAsync("PC 2");
        var agent = await ConnectWithAsync(app, app.Agent.Slug, app.Agent.Token, UnlockApprovalHandler.Capability);
        await using var second = await ConnectWithAsync(app, other.Slug, other.Token, "agent.logs.v1");

        (await CanUnlockAsync(app)).Should().BeEquivalentTo(
            new Dictionary<Guid, bool> { [app.Agent.Id] = true, [other.Id] = false });

        await agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug) is not { Connected: true }, "a desconexão do agente");

        (await CanUnlockAsync(app)).Should().BeEquivalentTo(
            new Dictionary<Guid, bool> { [app.Agent.Id] = false, [other.Id] = false });
    }

    private static async Task<FakeAgent> ConnectWithAsync(TransportApp app, string slug, string token, string capability)
    {
        var agent = await FakeAgent.ConnectAsync(app.Server, slug, token);
        await agent.SendHelloAsync("1.2.3", [capability]);
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(slug) is { HelloAt: not null }, "o hello do agente");
        return agent;
    }

    private static async Task<Dictionary<Guid, bool>> CanUnlockAsync(TransportApp app) =>
        (await ListAsync(app.App, app.Login.AccessToken))
            .ToDictionary(a => a.GetProperty("id").GetGuid(), a => a.GetProperty("canUnlock").GetBoolean());
}
