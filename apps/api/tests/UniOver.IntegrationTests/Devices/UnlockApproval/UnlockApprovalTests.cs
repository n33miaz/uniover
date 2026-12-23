using System.Data.Common;
using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using NSec.Cryptography;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Messaging;
using UniOver.Modules.Devices.Features.UnlockApproval;

namespace UniOver.IntegrationTests.Devices.UnlockApproval;

/// <summary>
/// A aprovação para agir na tela de bloqueio (ADR 0041), com um agente simulado do outro lado. As chaves são criadas a
/// cada teste.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class UnlockApprovalTests(PostgresFixture postgres)
{
    private const string Capability = "pc.unlock.v1";
    private const string StepUpAction = "devices.pc-unlock";
    private const string Section = "Modules:Devices:UnlockApproval:";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static string Url(Guid agentId) => $"/api/v1/devices/agents/{agentId}/unlock-approval";

    private static async Task<T> Within<T>(Task<T> task) => await task.WaitAsync(FakeAgent.Patience, Ct);

    private static string NewSeed() => Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));

    private static string NewCode() => Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));

    private static PublicKey PublicOf(string seed)
    {
        using var key = Key.Import(SignatureAlgorithm.Ed25519, Convert.FromBase64String(seed), KeyBlobFormat.RawPrivateKey);
        return key.PublicKey;
    }

    private static string IdOf(string seed) => UnlockSigningKey.IdOf(PublicOf(seed).Export(KeyBlobFormat.RawPublicKey));

    private Task<TransportApp> StartAsync(string? seed, string? previous = null, bool enabled = true, params (string Key, string Value)[] more)
    {
        var settings = new Dictionary<string, string?>
        {
            [Section + "Enabled"] = enabled ? "true" : "false",
            [Section + "SigningKey"] = seed ?? "",
            [Section + "PreviousSigningKey"] = previous ?? "",
        };
        foreach (var (key, value) in more)
        {
            settings[Section + key] = value;
        }

        return TransportApp.StartAsync(postgres, new DevicesAppOptions { ExtraSettings = settings });
    }

    private static async Task<FakeAgent> ConnectAsync(TransportApp app, PairedAgent? paired = null, params string[] capabilities)
    {
        var target = paired ?? app.Agent;
        var before = app.Presence.Get(target.Slug)?.SessionId;
        var agent = await FakeAgent.ConnectAsync(app.Server, target.Slug, target.Token);
        await agent.SendHelloAsync("1.2.3", capabilities.Length == 0 ? [Capability] : capabilities);

        // Só o hello desta conexão conta: o de uma anterior ainda pode estar na presença.
        await TransportApp.WaitUntilAsync(
            () => app.Presence.Get(target.Slug) is { HelloAt: not null } info && info.SessionId != before, "hello processado");
        return agent;
    }

    private static async Task<VirtualAuthenticator> PasskeyAsync(TransportApp app)
    {
        var authenticator = new VirtualAuthenticator();
        await app.App.RegisterPasskeyAsync(app.Login, authenticator);
        return authenticator;
    }

    private static Task ConfirmAsync(TransportApp app, VirtualAuthenticator authenticator) =>
        app.App.ConfirmStepUpAsync(app.Login, authenticator, StepUpAction);

    private static Task<HttpResponseMessage> ApproveAsync(TransportApp app, Guid? agentId = null, string? bearer = null) =>
        app.App.SendAsync(HttpMethod.Post, Url(agentId ?? app.Agent.Id), bearer: bearer ?? app.Login.AccessToken);

    private static JsonObject CodesBody(string requestId, string[] keyIds, string[] codes, uint session = 2) => new()
    {
        ["requestId"] = requestId,
        ["session"] = session,
        ["keyIds"] = new JsonArray([.. keyIds.Select(k => (JsonNode)k)]),
        ["codes"] = new JsonArray([.. codes.Select(c => (JsonNode)c)]),
    };

    private static JsonObject FailedResult() => new()
    {
        ["ok"] = false,
        ["error"] = new JsonObject { ["code"] = "unlock_unavailable", ["message"] = "texto livre do agente" },
    };

    /// <summary>Recebe a mensagem do tipo esperado, manda a resposta (se houver) e o resultado do comando.</summary>
    private static async Task<JsonElement> AnswerAsync(FakeAgent agent, string expected, string? type, Func<string, JsonObject>? body, bool ok = true)
    {
        var command = (await agent.ReceiveAsync())!.Value;
        command.GetProperty("type").GetString().Should().Be(expected);
        var id = command.GetProperty("id").GetGuid();
        if (type is not null)
        {
            await agent.SendTextAsync(agent.Envelope(type, body!(command.GetProperty("body").GetProperty("requestId").GetString()!), id));
        }

        await agent.SendTextAsync(agent.Envelope("command.result.v1", ok ? new JsonObject { ["ok"] = true } : FailedResult(), id));
        return command;
    }

    private static Task<JsonElement> AnswerCodesAsync(FakeAgent agent, string keyId, params string[] codes) =>
        AnswerAsync(agent, "pc.unlock.request.v1", "pc.unlock.codes.v1", id => CodesBody(id, [keyId], codes));

    private static Task<JsonElement> AnswerProofsAsync(FakeAgent agent, params bool[] accepted) =>
        AnswerAsync(agent, "pc.unlock.proofs.v1", "pc.unlock.result.v1", id => new JsonObject
        {
            ["requestId"] = id,
            ["accepted"] = new JsonArray([.. accepted.Select(a => (JsonNode)a)]),
        });

    private static async Task<string[]> AuditAsync(TransportApp app)
    {
        await using var db = app.App.Db();
        return await db.PairingAudit.Where(a => a.Event.StartsWith("pc_unlock")).OrderBy(a => a.OccurredAt).ThenBy(a => a.Id)
            .Select(a => a.Event).ToArrayAsync(Ct);
    }

    private static async Task<string> TypeAsync(HttpResponseMessage response) =>
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString()!.Split('/')[^1];

    /// <summary>O agente não pode ter recebido nada da aprovação: a próxima coisa que chega é um comando comum.</summary>
    private static async Task NothingWasSentAsync(TransportApp app, FakeAgent agent)
    {
        await SendCommonAsync(app, agent.Slug);
        (await agent.ReceiveAsync())!.Value.GetProperty("type").GetString().Should().Be("tv.key.v1");
    }

    private static async Task SendCommonAsync(TransportApp app, string slug) =>
        await app.Gateway.SendAsync(slug, new("tv.key.v1", JsonSerializer.SerializeToElement(TransportApp.TvKeyBody())), Ct);

    [Fact]
    public async Task Approval_SignsOneProofPerCode_ForTheRegisteredPc_AndLeavesNoSecretBehind()
    {
        var seed = NewSeed();
        string[] codes = [NewCode(), NewCode(), NewCode()];
        await using var app = await StartAsync(seed, more: ("ProofSeconds", "90"));
        await using var agent = await ConnectAsync(app);
        await ConfirmAsync(app, await PasskeyAsync(app));

        var http = ApproveAsync(app);
        var request = await AnswerCodesAsync(agent, IdOf(seed), codes);
        var delivered = await AnswerProofsAsync(agent, true, true, true);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var text = await response.Content.ReadAsStringAsync(Ct);
        using var document = JsonDocument.Parse(text);
        document.RootElement.GetProperty("opened").GetInt32().Should().Be(3);
        document.RootElement.GetProperty("requested").GetInt32().Should().Be(3);
        document.RootElement.GetProperty("seconds").GetInt32().Should().Be(90);

        request.GetProperty("body").EnumerateObject().Select(p => p.Name).Should().Equal("requestId");
        var proofs = delivered.GetProperty("body").GetProperty("proofs").EnumerateArray().Select(p => p.GetString()!).ToArray();
        proofs.Should().HaveCount(3);
        for (var i = 0; i < codes.Length; i++)
        {
            var proof = Convert.FromHexString(proofs[i]);
            var message = UnlockProof.Message(app.Agent.Slug, 2, Convert.FromHexString(codes[i]), 90);
            proof[1..33].Should().Equal(Convert.FromHexString(codes[i]));
            SignatureAlgorithm.Ed25519.Verify(PublicOf(seed), message, proof.AsSpan(35)).Should().BeTrue();
        }

        (await AuditAsync(app)).Should().Equal("pc_unlock_approved");
        foreach (var secret in codes.Concat(proofs).Append(seed))
        {
            text.Should().NotContain(secret);
            app.App.Logs.Lines.Should().NotContain(l => l.Contains(secret, StringComparison.OrdinalIgnoreCase));
        }
    }

    [Fact]
    public async Task EachApproval_NeedsItsOwnPasskeyConfirmation()
    {
        var seed = NewSeed();
        await using var app = await StartAsync(seed);
        await using var agent = await ConnectAsync(app);
        var authenticator = await PasskeyAsync(app);

        using var before = await ApproveAsync(app);
        before.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        var problem = await DevicesApp.JsonAsync(before);
        problem.GetProperty("code").GetString().Should().Be("step_up_required");
        problem.GetProperty("action").GetString().Should().Be(StepUpAction);
        await NothingWasSentAsync(app, agent);

        await ConfirmAsync(app, authenticator);
        var http = ApproveAsync(app);
        await AnswerCodesAsync(agent, IdOf(seed), NewCode());
        await AnswerProofsAsync(agent, true);
        (await Within(http)).StatusCode.Should().Be(HttpStatusCode.OK);

        using var again = await Within(ApproveAsync(app));
        again.StatusCode.Should().Be(HttpStatusCode.Forbidden, "a confirmação já foi gasta");
        (await AuditAsync(app)).Should().Equal("pc_unlock_refused_passkey", "pc_unlock_approved", "pc_unlock_refused_passkey");
    }

    [Fact]
    public async Task OneConfirmation_UsedOnTwoPcsAtOnce_ApprovesOnlyOne()
    {
        await using var app = await StartAsync(NewSeed());
        var other = await app.PairAnotherAsync("Outro PC");
        await using var first = await ConnectAsync(app);
        await using var second = await ConnectAsync(app, other);
        await ConfirmAsync(app, await PasskeyAsync(app));

        var received = new[] { first.ReceiveAsync(), second.ReceiveAsync() };
        var responses = Task.WhenAll(ApproveAsync(app), ApproveAsync(app, other.Id));
        var asked = await Task.WhenAny(received);
        var (winner, loser, silent) = asked == received[0] ? (first, second, received[1]) : (second, first, received[0]);

        // O agente recusa o pedido de códigos: aqui só importa quantos pedidos passaram da passkey.
        var command = (await asked)!.Value;
        command.GetProperty("type").GetString().Should().Be("pc.unlock.request.v1");
        await winner.SendTextAsync(winner.Envelope("command.result.v1", FailedResult(), command.GetProperty("id").GetGuid()));
        var statuses = (await Within(responses)).Select(r => r.StatusCode).ToArray();

        statuses.Should().BeEquivalentTo([HttpStatusCode.BadGateway, HttpStatusCode.Forbidden]);
        await SendCommonAsync(app, loser.Slug);
        (await silent)!.Value.GetProperty("type").GetString().Should().Be("tv.key.v1", "o outro PC não recebeu pedido nenhum");
    }

    [Fact]
    public async Task ConfirmationsOfOtherActions_DoNotCount_AndStayReusable()
    {
        await using var app = await StartAsync(NewSeed());
        await using var agent = await ConnectAsync(app, null, Capability, "agent.maintenance.v1");
        var authenticator = await PasskeyAsync(app);
        await app.App.ConfirmStepUpAsync(app.Login, authenticator, "devices.agent-maintenance");

        using var response = await ApproveAsync(app);
        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);

        for (var i = 0; i < 2; i++)
        {
            var http = app.App.SendAsync(
                HttpMethod.Post, $"/api/v1/devices/agents/{app.Agent.Id}/maintenance", new { action = "restart" }, app.Login.AccessToken);
            await AnswerAsync(agent, "agent.maintenance.v1", null, null);
            (await Within(http)).IsSuccessStatusCode.Should().BeTrue("só a ação de desbloqueio é de uso único");
        }
    }

    [Fact]
    public async Task AnExpiredConfirmation_IsNotAccepted()
    {
        await using var app = await StartAsync(NewSeed());
        await using var agent = await ConnectAsync(app);
        await ConfirmAsync(app, await PasskeyAsync(app));

        app.App.Time.Advance(TimeSpan.FromMinutes(5) + TimeSpan.FromSeconds(1));
        using var response = await ApproveAsync(app);

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task OtherIdentities_NeverGetASignature()
    {
        await using var app = await StartAsync(NewSeed());
        await using var agent = await ConnectAsync(app);
        await ConfirmAsync(app, await PasskeyAsync(app));
        var guest = await app.App.NewGuestAsync(["module:pc", "pc:screen"]);

        using var anonymous = await app.App.SendAsync(HttpMethod.Post, Url(app.Agent.Id));
        using var agentToken = await ApproveAsync(app, bearer: app.Agent.Token);
        using var asGuest = await ApproveAsync(app, bearer: guest.Login.AccessToken);
        using var cookieRequest = new HttpRequestMessage(HttpMethod.Post, Url(app.Agent.Id));
        cookieRequest.Headers.Add("Cookie", $"uo_st={await app.StreamTicketAsync()}");
        using var cookie = await app.App.Client.SendAsync(cookieRequest, Ct);

        // Administrador, com a passkey confirmada, mas o PC é de um convidado.
        await SetOwnerAsync(app, guest.UserId);
        using var administrator = await ApproveAsync(app);
        using var unknown = await ApproveAsync(app, Guid.NewGuid());

        anonymous.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        agentToken.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        cookie.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        asGuest.StatusCode.Should().Be(HttpStatusCode.NotFound);
        administrator.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await UnlockTrustTests.ShapeAsync(administrator)).Should().Be(await UnlockTrustTests.ShapeAsync(unknown));
        await NothingWasSentAsync(app, agent);
        (await AuditAsync(app)).Should().Equal(
            "pc_unlock_refused_owner", "pc_unlock_refused_owner", "pc_unlock_refused_owner");
    }

    [Fact]
    public async Task AGuest_ApprovesTheirOwnPc_OncePerPasskeyConfirmation()
    {
        var seed = NewSeed();
        await using var app = await StartAsync(seed);
        await using var agent = await ConnectAsync(app);
        var (guest, authenticator) = await GuestOwnerAsync(app);

        using var before = await ApproveAsync(app, bearer: guest.Login.AccessToken);
        before.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await DevicesApp.JsonAsync(before)).GetProperty("code").GetString().Should().Be("step_up_required");
        await NothingWasSentAsync(app, agent);

        await app.App.ConfirmStepUpAsync(guest.Login, authenticator, StepUpAction);
        var http = ApproveAsync(app, bearer: guest.Login.AccessToken);
        await AnswerCodesAsync(agent, IdOf(seed), NewCode());
        await AnswerProofsAsync(agent, true);
        using var approved = await Within(http);
        using var again = await Within(ApproveAsync(app, bearer: guest.Login.AccessToken));

        approved.StatusCode.Should().Be(HttpStatusCode.OK);
        again.StatusCode.Should().Be(HttpStatusCode.Forbidden, "a confirmação já foi gasta");
        (await AuditAsync(app)).Should().Equal("pc_unlock_refused_passkey", "pc_unlock_approved", "pc_unlock_refused_passkey");
        await using var db = app.App.Db();
        (await db.PairingAudit.Where(a => a.Event == "pc_unlock_approved").Select(a => a.UserId).SingleAsync(Ct)).Should().Be(guest.UserId);
    }

    [Fact]
    public async Task AGuestPassword_DoesNotReplaceThePasskey()
    {
        await using var app = await StartAsync(NewSeed());
        await using var agent = await ConnectAsync(app);
        var (guest, _) = await GuestOwnerAsync(app);

        using var password = await app.App.ConfirmWithPasswordRawAsync(guest.Login, guest.Password, StepUpAction);
        using var response = await ApproveAsync(app, bearer: guest.Login.AccessToken);

        password.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        await NothingWasSentAsync(app, agent);
        (await AuditAsync(app)).Should().Equal("pc_unlock_refused_passkey");
    }

    [Fact]
    public async Task AGuestWithoutThePcModule_IsRefused_EvenOnTheirOwnPcWithAConfirmation()
    {
        await using var app = await StartAsync(NewSeed());
        await using var agent = await ConnectAsync(app);
        var (guest, authenticator) = await GuestOwnerAsync(app, "module:tv");
        await app.App.ConfirmStepUpAsync(guest.Login, authenticator, StepUpAction);

        using var own = await ApproveAsync(app, bearer: guest.Login.AccessToken);
        using var unknown = await ApproveAsync(app, Guid.NewGuid(), guest.Login.AccessToken);

        own.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await own.Content.ReadAsStringAsync(Ct)).Should().NotContain("step_up_required", "a recusa é da permissão, não da passkey");
        (await UnlockTrustTests.ShapeAsync(own)).Should().Be(await UnlockTrustTests.ShapeAsync(unknown));
        await NothingWasSentAsync(app, agent);
        (await AuditAsync(app)).Should().Equal("pc_unlock_refused_role", "pc_unlock_refused_role");
    }

    [Fact]
    public async Task APausedGuest_IsRefused_EvenWithALiveTokenAndConfirmation()
    {
        await using var app = await StartAsync(NewSeed());
        await using var agent = await ConnectAsync(app);
        var (guest, authenticator) = await GuestOwnerAsync(app);
        await app.App.ConfirmStepUpAsync(guest.Login, authenticator, StepUpAction);
        await using (var identity = IdentityApp.CreateContext(app.App.Database.OwnerConnection))
        {
            var changed = await identity.Users.Where(u => u.Id == guest.UserId)
                .ExecuteUpdateAsync(s => s.SetProperty(u => u.PausedAt, app.App.Time.GetUtcNow()), Ct);
            changed.Should().Be(1);
        }

        // Passa do cache curto da situação da conta; o token de acesso e a confirmação seguem válidos.
        app.App.Time.Advance(TimeSpan.FromMinutes(1));
        using var response = await ApproveAsync(app, bearer: guest.Login.AccessToken);

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        await NothingWasSentAsync(app, agent);
        (await AuditAsync(app)).Should().NotContain("pc_unlock_approved");
    }

    [Fact]
    public async Task AGuest_OnThePcOfAnotherAccount_GetsTheAnswerOfAPcThatDoesNotExist()
    {
        await using var app = await StartAsync(NewSeed());
        await using var agent = await ConnectAsync(app);
        var guest = await app.App.NewGuestAsync(["module:pc"]);
        using var authenticator = new VirtualAuthenticator();
        await RegisterGuestPasskeyAsync(app, guest, authenticator);
        await app.App.ConfirmStepUpAsync(guest.Login, authenticator, StepUpAction);

        using var other = await ApproveAsync(app, bearer: guest.Login.AccessToken);
        using var unknown = await ApproveAsync(app, Guid.NewGuid(), guest.Login.AccessToken);

        other.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await UnlockTrustTests.ShapeAsync(other)).Should().Be(await UnlockTrustTests.ShapeAsync(unknown));
        await NothingWasSentAsync(app, agent);
        (await AuditAsync(app)).Should().Equal("pc_unlock_refused_owner", "pc_unlock_refused_owner");
    }

    /// <summary>Um convidado com passkey que passa a ser quem pareou o PC do teste.</summary>
    private static async Task<(GuestSession Guest, VirtualAuthenticator Authenticator)> GuestOwnerAsync(
        TransportApp app, string permission = "module:pc")
    {
        var guest = await app.App.NewGuestAsync([permission]);
        var authenticator = new VirtualAuthenticator();
        await RegisterGuestPasskeyAsync(app, guest, authenticator);
        await SetOwnerAsync(app, guest.UserId);
        return (guest, authenticator);
    }

    private static async Task RegisterGuestPasskeyAsync(TransportApp app, GuestSession guest, VirtualAuthenticator authenticator)
    {
        const string route = "/api/v1/identity/passkeys/registration/";
        using var begin = await app.App.SendAsync(
            HttpMethod.Post, route + "options", new { password = guest.Password }, guest.Login.AccessToken);
        begin.StatusCode.Should().Be(HttpStatusCode.OK);
        var opened = await DevicesApp.JsonAsync(begin);
        var credential = authenticator.CreateAttestation(opened.GetProperty("options"));
        using var done = await app.App.SendAsync(
            HttpMethod.Post, route + "complete",
            new { challengeId = opened.GetProperty("challengeId").GetGuid(), name = "teste", credential }, guest.Login.AccessToken);
        done.StatusCode.Should().Be(HttpStatusCode.Created);
    }

    [Fact]
    public async Task ARevokedPc_IsNotFound()
    {
        await using var app = await StartAsync(NewSeed());
        await ConfirmAsync(app, await PasskeyAsync(app));
        (await app.App.RevokeRawAsync(app.Login, app.Agent.Id)).Dispose();

        using var response = await ApproveAsync(app);

        response.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await AuditAsync(app)).Should().Equal("pc_unlock_refused_owner");
    }

    [Theory]
    [InlineData(false, "valid")]
    [InlineData(true, "")]
    [InlineData(true, "chave-fora-do-formato")]
    public async Task TurnedOffOrWithoutAKey_TheRouteDoesNotExist(bool enabled, string key)
    {
        await using var app = await StartAsync(key == "valid" ? NewSeed() : key, enabled: enabled);
        await ConfirmAsync(app, await PasskeyAsync(app));

        using var response = await ApproveAsync(app);
        using var madeUp = await app.App.SendAsync(
            HttpMethod.Post, Url(app.Agent.Id).Replace("unlock-approval", "rota-inventada", StringComparison.Ordinal), bearer: app.Login.AccessToken);
        using var info = await app.App.SendAsync(HttpMethod.Get, "/api/v1/devices/info");

        ((int)madeUp.StatusCode).Should().BeInRange(400, 499);
        response.StatusCode.Should().Be(madeUp.StatusCode, "a resposta é a de uma rota desconhecida");
        response.Content.Headers.ContentType.Should().Be(madeUp.Content.Headers.ContentType);
        (await info.Content.ReadAsStringAsync(Ct)).Should().NotContain(Capability);
        (await AuditAsync(app)).Should().BeEmpty();
        app.App.Logs.Lines.Should().NotContain(l => l.Contains("chave-fora-do-formato", StringComparison.Ordinal));
    }

    [Fact]
    public async Task TurnedOn_TheCapabilityIsListedForAgents()
    {
        await using var app = await StartAsync(NewSeed());

        using var info = await app.App.SendAsync(HttpMethod.Get, "/api/v1/devices/info");

        (await info.Content.ReadAsStringAsync(Ct)).Should().Contain($"\"{Capability}\"");
    }

    [Fact]
    public async Task AnAgentWithoutTheCapability_IsNeverAsked_AndTheConfirmationIsKept()
    {
        var seed = NewSeed();
        await using var app = await StartAsync(seed);
        await ConfirmAsync(app, await PasskeyAsync(app));
        using var offline = await ApproveAsync(app);
        offline.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        await using (var old = await ConnectAsync(app, null, "pc.control.v1"))
        {
            using var outdated = await ApproveAsync(app);

            outdated.StatusCode.Should().Be(HttpStatusCode.Conflict);
            (await TypeAsync(outdated)).Should().Be("agent-outdated");
            await NothingWasSentAsync(app, old);
        }

        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected != true, "agente antigo fora");
        await using var agent = await ConnectAsync(app);
        var http = ApproveAsync(app);
        await AnswerCodesAsync(agent, IdOf(seed), NewCode());
        await AnswerProofsAsync(agent, true);
        (await Within(http)).StatusCode.Should().Be(HttpStatusCode.OK, "as recusas anteriores não gastaram o toque");
        (await AuditAsync(app)).Should().Equal("pc_unlock_refused_offline", "pc_unlock_refused_outdated", "pc_unlock_approved");
    }

    [Fact]
    public async Task AnAgentReplacedDuringTheApproval_DoesNotGetTheProofs()
    {
        var seed = NewSeed();
        await using var app = await StartAsync(seed);
        await using var agent = await ConnectAsync(app);
        await ConfirmAsync(app, await PasskeyAsync(app));

        var http = ApproveAsync(app);
        var command = (await agent.ReceiveAsync())!.Value;
        var id = command.GetProperty("id").GetGuid();
        var requestId = command.GetProperty("body").GetProperty("requestId").GetString()!;
        await agent.SendTextAsync(agent.Envelope("pc.unlock.codes.v1", CodesBody(requestId, [IdOf(seed)], [NewCode()]), id));

        // Outra conexão do mesmo agente, sem a capacidade, toma o lugar antes de o comando terminar: ele vence no prazo.
        await using var replacement = await ConnectAsync(app, null, "pc.control.v1");
        app.App.Time.Advance(UnlockApprovalHandler.RequestTimeout + TimeSpan.FromSeconds(1));
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.GatewayTimeout);
        (await agent.ReceiveAsync()).Should().BeNull("a conexão trocada fecha sem receber as provas");
        await NothingWasSentAsync(app, replacement);
        (await AuditAsync(app)).Should().Equal("pc_unlock_refused_codes");
    }

    [Fact]
    public async Task AnAgentReplacedBetweenTheCodesAndTheProofs_DoesNotGetTheProofs()
    {
        var seed = NewSeed();
        var step = new ClockStepAfterApprovalLine();
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions
        {
            CommandInterceptor = step,
            ExtraSettings = new Dictionary<string, string?> { [Section + "Enabled"] = "true", [Section + "SigningKey"] = seed },
        });
        step.Time = app.App.Time;
        await using var agent = await ConnectAsync(app);
        await ConfirmAsync(app, await PasskeyAsync(app));

        // A primeira conexão conclui o comando sem mandar os códigos: a API fica esperando por eles.
        var http = ApproveAsync(app);
        var command = await AnswerAsync(agent, "pc.unlock.request.v1", null, null);
        var requestId = command.GetProperty("body").GetProperty("requestId").GetString()!;
        await agent.SendHelloAsync("1.2.4", Capability);
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(agent.Slug)?.AgentVersion == "1.2.4", "resultado do comando processado");

        // Outra, sem a capacidade, toma o lugar e manda os códigos: a prova é só da sessão conferida no começo.
        await using var replacement = await ConnectAsync(app, null, "pc.control.v1");
        await replacement.SendTextAsync(
            replacement.Envelope("pc.unlock.codes.v1", CodesBody(requestId, [IdOf(seed)], [NewCode()]), command.GetProperty("id").GetGuid()));
        using var response = await Within(http);

        response.IsSuccessStatusCode.Should().BeFalse();
        (await agent.ReceiveAsync()).Should().BeNull("a conexão trocada fecha sem receber as provas");
        await NothingWasSentAsync(app, replacement);
        (await AuditAsync(app)).Should().Equal("pc_unlock_approved", "pc_unlock_failed");
        // Com o mesmo instante nas duas linhas, a ordem dependeria do id, que não é sequencial no mesmo milissegundo.
        await using var db = app.App.Db();
        var at = await db.PairingAudit.Where(a => a.Event.StartsWith("pc_unlock")).ToDictionaryAsync(a => a.Event, a => a.OccurredAt, Ct);
        at["pc_unlock_failed"].Should().BeAfter(at["pc_unlock_approved"]);
    }

    [Fact]
    public async Task DuringAKeyChange_ThePreviousKeySigns_AndAnUnknownKeyIsRefused()
    {
        var (current, previous) = (NewSeed(), NewSeed());
        await using var app = await StartAsync(current, previous);
        await using var agent = await ConnectAsync(app);
        var authenticator = await PasskeyAsync(app);

        await ConfirmAsync(app, authenticator);
        var code = NewCode();
        var http = ApproveAsync(app);
        await AnswerCodesAsync(agent, IdOf(previous), code);
        var delivered = await AnswerProofsAsync(agent, true);
        (await Within(http)).StatusCode.Should().Be(HttpStatusCode.OK);
        var proof = Convert.FromHexString(delivered.GetProperty("body").GetProperty("proofs")[0].GetString()!);
        SignatureAlgorithm.Ed25519.Verify(
            PublicOf(previous), UnlockProof.Message(app.Agent.Slug, 2, Convert.FromHexString(code), 120), proof.AsSpan(35)).Should().BeTrue();

        await ConfirmAsync(app, authenticator);
        http = ApproveAsync(app);
        await AnswerCodesAsync(agent, IdOf(NewSeed()), NewCode());
        using var refused = await Within(http);
        refused.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await TypeAsync(refused)).Should().Be("unlock-key-unknown");
        (await AuditAsync(app)).Should().Equal("pc_unlock_approved", "pc_unlock_refused_key");
    }

    [Fact]
    public async Task ProofsThePcDidNotAccept_LeaveAFailureLine()
    {
        var seed = NewSeed();
        await using var app = await StartAsync(seed);
        await using var agent = await ConnectAsync(app);
        var authenticator = await PasskeyAsync(app);

        await ConfirmAsync(app, authenticator);
        var http = ApproveAsync(app);
        await AnswerCodesAsync(agent, IdOf(seed), NewCode(), NewCode());
        await AnswerProofsAsync(agent, true, false);
        using var partial = await Within(http);
        partial.StatusCode.Should().Be(HttpStatusCode.OK);
        (await DevicesApp.JsonAsync(partial)).GetProperty("opened").GetInt32().Should().Be(1);

        await ConfirmAsync(app, authenticator);
        http = ApproveAsync(app);
        await AnswerCodesAsync(agent, IdOf(seed), NewCode(), NewCode());
        await AnswerProofsAsync(agent, true);
        using var mismatched = await Within(http);
        mismatched.StatusCode.Should().Be(HttpStatusCode.BadGateway, "o resultado precisa ter uma resposta por prova");

        (await AuditAsync(app)).Should().Equal("pc_unlock_approved", "pc_unlock_failed", "pc_unlock_approved", "pc_unlock_failed");
    }

    [Fact]
    public async Task ASecondRequestForTheSamePc_IsBusy_AndDoesNotSpendAConfirmation()
    {
        var seed = NewSeed();
        await using var app = await StartAsync(seed);
        await using var agent = await ConnectAsync(app);
        var authenticator = await PasskeyAsync(app);
        await ConfirmAsync(app, authenticator);

        var first = ApproveAsync(app);
        var command = (await agent.ReceiveAsync())!.Value;
        await ConfirmAsync(app, authenticator);
        using var second = await ApproveAsync(app);
        second.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await TypeAsync(second)).Should().Be("unlock-in-progress");

        await agent.SendTextAsync(agent.Envelope("command.result.v1", FailedResult(), command.GetProperty("id").GetGuid()));
        (await Within(first)).StatusCode.Should().Be(HttpStatusCode.BadGateway);

        var third = ApproveAsync(app);
        await AnswerCodesAsync(agent, IdOf(seed), NewCode());
        await AnswerProofsAsync(agent, true);
        (await Within(third)).StatusCode.Should().Be(HttpStatusCode.OK);
        (await AuditAsync(app)).Should().Equal("pc_unlock_refused_busy", "pc_unlock_refused_codes", "pc_unlock_approved");
    }

    [Fact]
    public async Task Attempts_AreLimitedPerPcAndPerPerson_AndAudited()
    {
        await using var app = await StartAsync(NewSeed(), null, true, ("AttemptsPerMinutePerPc", "1"), ("AttemptsPerMinutePerPerson", "3"));
        var other = await app.PairAnotherAsync("Outro PC");

        HttpStatusCode[] statuses =
            [await StatusAsync(app.Agent.Id), await StatusAsync(app.Agent.Id), await StatusAsync(other.Id), await StatusAsync(other.Id)];

        statuses.Should().Equal(
            HttpStatusCode.ServiceUnavailable, HttpStatusCode.TooManyRequests, HttpStatusCode.ServiceUnavailable, HttpStatusCode.TooManyRequests);
        await using var db = app.App.Db();
        var limited = await db.PairingAudit.Where(a => a.Event == "pc_unlock_refused_limit").OrderBy(a => a.OccurredAt).ThenBy(a => a.Id)
            .Select(a => a.AgentId).ToArrayAsync(Ct);
        limited.Should().Equal(app.Agent.Id, null);

        app.App.Time.Advance(TimeSpan.FromSeconds(61));
        (await StatusAsync(app.Agent.Id)).Should().Be(HttpStatusCode.ServiceUnavailable, "a janela recomeça");

        async Task<HttpStatusCode> StatusAsync(Guid id)
        {
            using var response = await ApproveAsync(app, id);
            return response.StatusCode;
        }
    }

    [Fact]
    public async Task TheApprovalLine_IsAlreadyStored_WhenTheProofsArrive()
    {
        var seed = NewSeed();
        await using var app = await StartAsync(seed);
        await using var agent = await ConnectAsync(app);
        await ConfirmAsync(app, await PasskeyAsync(app));

        var http = ApproveAsync(app);
        await AnswerCodesAsync(agent, IdOf(seed), NewCode());
        var proofs = (await agent.ReceiveAsync())!.Value;

        // O agente ainda não respondeu: a linha só pode ter sido gravada antes de as provas saírem.
        proofs.GetProperty("type").GetString().Should().Be("pc.unlock.proofs.v1");
        (await AuditAsync(app)).Should().Equal("pc_unlock_approved");

        await agent.SendTextAsync(agent.Envelope("command.result.v1", FailedResult(), proofs.GetProperty("id").GetGuid()));
        (await Within(http)).StatusCode.Should().Be(HttpStatusCode.BadGateway);
    }

    [Fact]
    public async Task WhenTheApprovalLineCannotBeStored_NoProofLeaves()
    {
        var seed = NewSeed();
        var failure = new ApprovalLineFailure();
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions
        {
            CommandInterceptor = failure,
            ExtraSettings = new Dictionary<string, string?> { [Section + "Enabled"] = "true", [Section + "SigningKey"] = seed },
        });
        await using var agent = await ConnectAsync(app);
        await ConfirmAsync(app, await PasskeyAsync(app));

        var http = ApproveAsync(app);
        await AnswerCodesAsync(agent, IdOf(seed), NewCode());
        using var response = await Within(http);

        failure.Hits.Should().Be(1, "a gravação da aprovação foi mesmo tentada");
        response.StatusCode.Should().Be(HttpStatusCode.InternalServerError);
        await NothingWasSentAsync(app, agent);
        (await AuditAsync(app)).Should().BeEmpty();
    }

    [Fact]
    public async Task TheGeneralRateLimit_StopsTheRequest_WithoutAnAuditLine()
    {
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions
        {
            ExtraSettings = new Dictionary<string, string?>
            {
                [Section + "Enabled"] = "true",
                [Section + "SigningKey"] = NewSeed(),
                ["RateLimiting:maintenance:Permitted"] = "1",
            },
        });

        using var first = await ApproveAsync(app);
        using var second = await ApproveAsync(app);

        first.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        second.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
        (await TypeAsync(second)).Should().NotBe("unlock-rate-limited", "quem recusou foi o limite da rota, não o da aprovação");
        (await AuditAsync(app)).Should().Equal("pc_unlock_refused_offline");
    }

    [Fact]
    public async Task AnInvalidPreviousKey_IsIgnored_AndNeverLogged()
    {
        const string broken = "chave-anterior-fora-do-formato";
        var seed = NewSeed();
        await using var app = await StartAsync(seed, broken);
        await using var agent = await ConnectAsync(app);
        await ConfirmAsync(app, await PasskeyAsync(app));

        var http = ApproveAsync(app);
        await AnswerCodesAsync(agent, IdOf(seed), NewCode());
        await AnswerProofsAsync(agent, true);

        (await Within(http)).StatusCode.Should().Be(HttpStatusCode.OK, "a chave atual continua valendo");
        app.App.Logs.Lines.Should().Contain(l => l.Contains("PreviousSigningKey", StringComparison.Ordinal), "o operador precisa saber");
        app.App.Logs.Lines.Should().NotContain(l => l.Contains(broken, StringComparison.Ordinal));
    }

    [Fact]
    public async Task APresenceToken_IsRefused()
    {
        await using var app = await StartAsync(NewSeed());
        await using var agent = await ConnectAsync(app);
        await ConfirmAsync(app, await PasskeyAsync(app));
        using var issued = await app.App.SendAsync(
            HttpMethod.Post, $"/api/v1/devices/agents/{app.Agent.Slug}/presence-token", bearer: app.Agent.Token);
        var token = (await DevicesApp.JsonAsync(issued)).GetProperty("token").GetString()!;

        using var response = await ApproveAsync(app, bearer: token);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        await NothingWasSentAsync(app, agent);
        (await AuditAsync(app)).Should().BeEmpty();
    }

    [Fact]
    public async Task ADisabledOwner_IsRefused_EvenWithALiveTokenAndConfirmation()
    {
        await using var app = await StartAsync(NewSeed());
        await using var agent = await ConnectAsync(app);
        await ConfirmAsync(app, await PasskeyAsync(app));
        await DisableOwnerAsync(app);

        using var response = await Within(ApproveAsync(app));

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await response.Content.ReadAsStringAsync(Ct)).Should().NotContain("step_up_required", "a recusa é da conta, não da passkey");
        await NothingWasSentAsync(app, agent);
        (await AuditAsync(app)).Should().Equal("pc_unlock_refused_role");
    }

    /// <summary>Desativa a conta que pareou o PC e passa do cache curto das permissões; o token de acesso segue válido.</summary>
    internal static async Task DisableOwnerAsync(TransportApp app)
    {
        await using var devices = app.App.Db();
        var owner = await devices.Agents.Where(a => a.Id == app.Agent.Id).Select(a => a.PairedBy).SingleAsync(Ct);
        await using var identity = IdentityApp.CreateContext(app.App.Database.OwnerConnection);
        var changed = await identity.Users.Where(u => u.Id == owner)
            .ExecuteUpdateAsync(s => s.SetProperty(u => u.DisabledAt, app.App.Time.GetUtcNow()), Ct);
        changed.Should().Be(1);
        app.App.Time.Advance(TimeSpan.FromMinutes(1));
    }

    private static bool IsApprovalLine(DbCommand command) =>
        command.CommandText.Contains("INSERT INTO devices.pairing_audit", StringComparison.OrdinalIgnoreCase)
        && command.Parameters.Cast<DbParameter>().Any(p => p.Value is "pc_unlock_approved");

    /// <summary>O relógio anda depois da linha da aprovação, para a linha seguinte não ter o mesmo instante.</summary>
    private sealed class ClockStepAfterApprovalLine : DbCommandInterceptor
    {
        public FakeTimeProvider? Time { get; set; }

        public override ValueTask<DbDataReader> ReaderExecutedAsync(
            DbCommand command, CommandExecutedEventData eventData, DbDataReader result, CancellationToken cancellationToken = default)
        {
            Step(command);
            return ValueTask.FromResult(result);
        }

        public override ValueTask<int> NonQueryExecutedAsync(
            DbCommand command, CommandExecutedEventData eventData, int result, CancellationToken cancellationToken = default)
        {
            Step(command);
            return ValueTask.FromResult(result);
        }

        private void Step(DbCommand command)
        {
            if (IsApprovalLine(command))
            {
                Time?.Advance(TimeSpan.FromMilliseconds(1));
            }
        }
    }

    /// <summary>O banco falha só na gravação da linha da aprovação.</summary>
    private sealed class ApprovalLineFailure : DbCommandInterceptor
    {
        private int _hits;

        public int Hits => Volatile.Read(ref _hits);

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            FailOnApproval(command);
            return ValueTask.FromResult(result);
        }

        public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            FailOnApproval(command);
            return ValueTask.FromResult(result);
        }

        private void FailOnApproval(DbCommand command)
        {
            if (IsApprovalLine(command))
            {
                Interlocked.Increment(ref _hits);
                throw new InvalidOperationException("falha simulada do banco");
            }
        }
    }

    internal static async Task SetOwnerAsync(TransportApp app, Guid userId)
    {
        await using var db = app.App.Db();
        await db.Agents.Where(a => a.Id == app.Agent.Id).ExecuteUpdateAsync(s => s.SetProperty(a => a.PairedBy, userId), Ct);
    }
}
