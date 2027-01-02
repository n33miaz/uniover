using System.Data.Common;
using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using NSec.Cryptography;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Devices.UnlockApproval;
using UniOver.IntegrationTests.Identity;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Features.UnlockApproval;
using UniOver.Modules.Identity.Persistence;
using static UniOver.IntegrationTests.Devices.PrelogonAccess.PrelogonApp;

namespace UniOver.IntegrationTests.Devices.PrelogonAccess;

/// <summary>
/// The approval and the connection setup of the access before the first sign-in (ADR 0046, part 5 of the plan). Required tests 4, 9
/// (the side of the API) and 11; also what the API does about 2, 5 and 10.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class PrelogonApprovalTests(PostgresFixture postgres)
{
    private const string StepUpAction = "devices.pc-prelogon";
    private const string OfferSdp = "v=0 offer-of-the-phone";
    private const string AnswerSdp = "v=0 answer-of-the-pc";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    internal static async Task<HttpResponseMessage> Within(Task<HttpResponseMessage> task) => await task.WaitAsync(FakeAgent.Patience, Ct);

    internal static Task<HttpResponseMessage> OpenAsync(TransportApp app, Guid? agentId = null, string? bearer = null, object? body = null) =>
        app.App.SendAsync(
            HttpMethod.Post, Url(agentId ?? app.Agent.Id, "/sessions"), body ?? new { sdp = OfferSdp }, bearer ?? app.Login.AccessToken);

    internal static Task<HttpResponseMessage> ApproveAsync(TransportApp app, Guid sessionId, Guid? agentId = null, string? bearer = null) =>
        app.App.SendAsync(
            HttpMethod.Post, Url(agentId ?? app.Agent.Id, $"/sessions/{sessionId}/approval"), bearer: bearer ?? app.Login.AccessToken);

    internal static async Task<VirtualAuthenticator> PasskeyAsync(TransportApp app)
    {
        var authenticator = new VirtualAuthenticator();
        await app.App.RegisterPasskeyAsync(app.Login, authenticator);
        return authenticator;
    }

    /// <summary>One touch of the passkey, for one connection.</summary>
    internal static Task ConfirmAsync(TransportApp app, VirtualAuthenticator authenticator, Guid sessionId, LoggedIn? login = null) =>
        app.App.ConfirmStepUpAsync(login ?? app.Login, authenticator, StepUpAction, sessionId);

    /// <summary>The PC accepts the proof of this connection.</summary>
    internal static async Task ApprovedAsync(TransportApp app, FakePrelogonService service, Guid sessionId, Guid? agentId = null)
    {
        var http = ApproveAsync(app, sessionId, agentId);
        var proof = await service.ReceiveAsync("prelogon.proof.v1");
        FakePrelogonService.SessionOf(proof).Should().Be(sessionId.ToString());
        await service.SendResultAsync(proof, true);
        using var response = await Within(http);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    /// <summary>The refusal says which connection the passkey has to confirm.</summary>
    private static async Task NeedsATouchAsync(TransportApp app, Guid sessionId, Guid? agentId = null)
    {
        using var response = await Within(ApproveAsync(app, sessionId, agentId));
        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        var problem = await DevicesApp.JsonAsync(response);
        problem.GetProperty("code").GetString().Should().Be("step_up_required");
        problem.GetProperty("action").GetString().Should().Be(StepUpAction);
        problem.GetProperty("target").GetGuid().Should().Be(sessionId);
    }

    /// <summary>A connection set up and waiting for the approval.</summary>
    internal static async Task<(Guid SessionId, JsonElement Offer, string Code)> SetUpAsync(
        TransportApp app, FakePrelogonService service, string seed, Guid? agentId = null, string? bearer = null)
    {
        var http = OpenAsync(app, agentId, bearer);
        var offer = await service.ReceiveAsync("prelogon.offer.v1");
        var code = NewCode();
        await service.AnswerAsync(offer, AnswerSdp, code, IdOf(seed));
        using var response = await Within(http);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await DevicesApp.JsonAsync(response);
        body.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo("sessionId", "sdp", "token");
        body.GetProperty("token").GetString().Should().Be(offer.GetProperty("body").GetProperty("token").GetString());
        body.GetProperty("sdp").GetString().Should().Be(AnswerSdp);
        var id = body.GetProperty("sessionId").GetGuid();
        FakePrelogonService.SessionOf(offer).Should().Be(id.ToString());
        return (id, offer, code);
    }

    /// <summary>What the PC reports when the phone of a connection leaves.</summary>
    internal static async Task PhoneLeavesAsync(TransportApp app, FakePrelogonService service)
    {
        await service.SendStateAsync("connected");
        await TransportApp.WaitUntilAsync(async () => !await AvailableAsync(app), "the phone is connected");
        await service.SendStateAsync("ready");
        await TransportApp.WaitUntilAsync(() => AvailableAsync(app), "the phone left");
    }

    internal static async Task<string> TypeAsync(HttpResponseMessage response) =>
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString()!.Split('/')[^1];

    /// <summary>The PC received nothing in between: the next message is the offer of a new connection.</summary>
    private static async Task NothingWasSentAsync(TransportApp app, FakePrelogonService service)
    {
        var http = OpenAsync(app);
        await service.SendResultAsync(await service.ReceiveAsync("prelogon.offer.v1"), false, "failed");
        (await Within(http)).StatusCode.Should().Be(HttpStatusCode.BadGateway);
    }

    [Fact]
    public async Task Approval_RelaysTheSetup_SignsTheChallengeInItsOwnDomain_AndLeavesNoSecretBehind()
    {
        var seed = NewSeed();
        await using var app = await StartAsync(postgres, seed, more: ("ProofSeconds", "90"));
        await using var service = await ReadyAsync(app);
        var authenticator = await PasskeyAsync(app);

        var (sessionId, offer, code) = await SetUpAsync(app, service, seed);
        offer.GetProperty("body").GetProperty("sdp").GetString().Should().Be(OfferSdp);
        offer.GetProperty("body").GetProperty("maxLifetimeSeconds").GetInt32().Should().BeInRange(30, 900);

        await ConfirmAsync(app, authenticator, sessionId);
        var http = ApproveAsync(app, sessionId);
        var delivered = await service.ReceiveAsync("prelogon.proof.v1");
        await service.SendResultAsync(delivered, true);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var text = await response.Content.ReadAsStringAsync(Ct);
        JsonDocument.Parse(text).RootElement.GetProperty("accepted").GetBoolean().Should().BeTrue();
        FakePrelogonService.SessionOf(delivered).Should().Be(sessionId.ToString());

        var proofText = delivered.GetProperty("body").GetProperty("proof").GetString()!;
        var proof = Convert.FromHexString(proofText);
        proof.Should().HaveCount(99);
        proof[1..33].Should().Equal(Convert.FromHexString(code));
        var lockScreen = UnlockProof.Message(app.Agent.Slug, 1, Convert.FromHexString(code), 90);
        var ownDomain = "uniover-prelogon-proof-v1\0"u8.ToArray().Concat(lockScreen[(Array.IndexOf(lockScreen, (byte)0) + 1)..]).ToArray();
        SignatureAlgorithm.Ed25519.Verify(PublicOf(seed), ownDomain, proof.AsSpan(35)).Should().BeTrue();
        SignatureAlgorithm.Ed25519.Verify(PublicOf(seed), lockScreen, proof.AsSpan(35)).Should().BeFalse("it is not worth on the lock screen");

        (await AuditAsync(app)).Should().Equal("pc_prelogon_approved");
        var token = offer.GetProperty("body").GetProperty("token").GetString()!;
        foreach (var secret in new[] { code, proofText, token, seed, OfferSdp, AnswerSdp })
        {
            text.Should().NotContain(secret);
            app.App.Logs.Lines.Should().NotContain(l => l.Contains(secret, StringComparison.OrdinalIgnoreCase));
        }
    }

    [Fact]
    public async Task TheAnswersToTheApp_HaveTheShapeOfTheSharedFile_AndTheTokenStaysOutOfTheAuditAndTheLogs()
    {
        var seed = NewSeed();
        await using var app = await StartAsync(postgres, seed);
        await using var service = await ReadyAsync(app);
        var authenticator = await PasskeyAsync(app);
        var http = PrelogonPhoneContractTests.Http();
        var (answer, challenge) = (
            PrelogonPhoneContractTests.ExampleBody("prelogon.answer.v1"), PrelogonPhoneContractTests.ExampleBody("prelogon.challenge.v1"));

        // The examples of the contract, with the connection and the key of this test.
        var opening = OpenAsync(app);
        var offer = await service.ReceiveAsync("prelogon.offer.v1");
        await service.AnswerAsync(
            offer, answer["sdp"]!.GetValue<string>(), challenge["code"]!.GetValue<string>(), IdOf(seed),
            challenge["windowsSession"]!.GetValue<uint>());
        using var opened = await Within(opening);

        opened.StatusCode.Should().Be(HttpStatusCode.OK);
        var session = JsonNode.Parse(await opened.Content.ReadAsStringAsync(Ct))!;
        var token = offer.GetProperty("body").GetProperty("token").GetString()!;
        var expected = http["session"]!.DeepClone();
        (expected["sessionId"], expected["token"]) = (FakePrelogonService.SessionOf(offer), token);
        JsonNode.DeepEquals(session, expected).Should().BeTrue($"the app reads {expected}");

        var sessionId = session["sessionId"]!.GetValue<Guid>();
        await ConfirmAsync(app, authenticator, sessionId);
        var approving = ApproveAsync(app, sessionId);
        await service.SendResultAsync(await service.ReceiveAsync("prelogon.proof.v1"), true);
        using var approved = await Within(approving);
        JsonNode.DeepEquals(JsonNode.Parse(await approved.Content.ReadAsStringAsync(Ct)), http["accepted"]).Should().BeTrue();

        await using var db = app.App.Db();
        var lines = await db.PairingAudit.AsNoTracking().ToListAsync(Ct);
        lines.Should().Contain(line => line.Event == "pc_prelogon_approved");
        JsonSerializer.Serialize(lines).Should().NotContain(token);
        app.App.Logs.Lines.Should().NotBeEmpty()
            .And.NotContain(l => l.Contains(token, StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public async Task EachConnection_NeedsItsOwnPasskeyConfirmation()
    {
        var seed = NewSeed();
        await using var app = await StartAsync(postgres, seed);
        await using var service = await ReadyAsync(app);
        var authenticator = await PasskeyAsync(app);
        var (first, _, _) = await SetUpAsync(app, service, seed);

        // The confirmation of the lock screen is another action.
        await app.App.ConfirmStepUpAsync(app.Login, authenticator, "devices.pc-unlock");
        await NeedsATouchAsync(app, first);

        await ConfirmAsync(app, authenticator, first);
        await ApprovedAsync(app, service, first);

        // The same connection does not get a second proof, and a new one needs another touch.
        using var repeated = await ApproveAsync(app, first);
        repeated.StatusCode.Should().Be(HttpStatusCode.Conflict);
        await PhoneLeavesAsync(app, service);
        var (second, _, _) = await SetUpAsync(app, service, seed);
        await NeedsATouchAsync(app, second);
        (await AuditAsync(app)).Should().BeEquivalentTo(
            "pc_prelogon_refused_passkey", "pc_prelogon_approved", "pc_prelogon_failed", "pc_prelogon_refused_passkey");
    }

    [Fact]
    public async Task AnExpiredConfirmation_IsNotWorth_AndTheConnectionStillWaitsForANewOne()
    {
        var seed = NewSeed();
        await using var app = await StartAsync(postgres, seed);
        await using var service = await ReadyAsync(app);
        var authenticator = await PasskeyAsync(app);
        var (sessionId, _, _) = await SetUpAsync(app, service, seed);
        await ConfirmAsync(app, authenticator, sessionId);
        await using (var scope = app.App.Services.CreateAsyncScope())
        {
            // Only the confirmation expires: with the clock, the connection would expire too.
            var now = app.App.Time.GetUtcNow();
            (await scope.ServiceProvider.GetRequiredService<IdentityDbContext>().StepUpConfirmations
                .Where(c => c.Target == sessionId)
                .ExecuteUpdateAsync(s => s.SetProperty(c => c.ExpiresAt, now), Ct)).Should().Be(1);
        }

        await NeedsATouchAsync(app, sessionId);

        await ConfirmAsync(app, authenticator, sessionId);
        await ApprovedAsync(app, service, sessionId);
    }

    [Fact]
    public async Task ATouchForOnePc_IsNotWorthOnAnotherPcOfTheSameAccount()
    {
        var seed = NewSeed();
        await using var app = await StartAsync(postgres, seed);
        var other = await app.PairAnotherAsync("PC Escritorio");
        await using var service = await ReadyAsync(app);
        await using var otherService = await ReadyAsync(app, agent: other);
        var authenticator = await PasskeyAsync(app);
        var (here, _, _) = await SetUpAsync(app, service, seed);
        var (there, _, _) = await SetUpAsync(app, otherService, seed, other.Id);

        await ConfirmAsync(app, authenticator, here);
        await NeedsATouchAsync(app, there, other.Id);

        // Each touch stays for its own connection, whatever the order of use.
        await ConfirmAsync(app, authenticator, there);
        await ApprovedAsync(app, otherService, there, other.Id);
        await ApprovedAsync(app, service, here);
    }

    [Fact]
    public async Task AConnection_IsApprovedOnlyByTheSignInThatOpenedIt()
    {
        var seed = NewSeed();
        await using var app = await StartAsync(postgres, seed);
        await using var service = await ReadyAsync(app);
        var authenticator = await PasskeyAsync(app);
        var laptop = await app.App.LoginAsync();
        var (sessionId, _, _) = await SetUpAsync(app, service, seed);

        await ConfirmAsync(app, authenticator, sessionId, laptop);
        using var fromLaptop = await Within(ApproveAsync(app, sessionId, bearer: laptop.AccessToken));
        fromLaptop.StatusCode.Should().Be(HttpStatusCode.Conflict);

        // The touch given in the other sign-in is not worth here, and the connection is still waiting for its own.
        await NeedsATouchAsync(app, sessionId);
        await ConfirmAsync(app, authenticator, sessionId);
        await ApprovedAsync(app, service, sessionId);
    }

    [Fact]
    public async Task OnlyTheAccountThatPairedThePc_GetsAConnectionOrAProof()
    {
        var seed = NewSeed();
        await using var app = await StartAsync(postgres, seed);
        await using var service = await ReadyAsync(app);
        var (sessionId, _, _) = await SetUpAsync(app, service, seed);
        await ConfirmAsync(app, await PasskeyAsync(app), sessionId);
        var guest = await app.App.NewGuestAsync(["module:pc", "pc:screen"]);
        await using var db = app.App.Db();
        var owner = await db.Agents.Where(a => a.Id == app.Agent.Id).Select(a => a.PairedBy).SingleAsync(Ct);

        foreach (var send in new Func<string?, Guid?, Task<HttpResponseMessage>>[]
        {
            (bearer, id) => OpenAsync(app, id, bearer),
            (bearer, id) => ApproveAsync(app, sessionId, id, bearer),
        })
        {
            await UnlockApprovalTests.SetOwnerAsync(app, owner);
            using var agentToken = await send(app.Agent.Token, null);
            using var asGuest = await send(guest.Login.AccessToken, null);

            // An administrator with the passkey confirmed, but the PC was paired by somebody else.
            await UnlockApprovalTests.SetOwnerAsync(app, guest.UserId);
            using var administrator = await send(null, null);
            using var unknown = await send(null, Guid.NewGuid());

            agentToken.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
            asGuest.StatusCode.Should().Be(HttpStatusCode.NotFound);
            administrator.StatusCode.Should().Be(HttpStatusCode.NotFound);
            (await UnlockTrustTests.ShapeAsync(administrator)).Should().Be(await UnlockTrustTests.ShapeAsync(unknown));
        }

        (await AuditAsync(app)).Should().HaveCount(6).And.AllBe("pc_prelogon_refused_owner");
        (await db.PairingAudit.Where(a => a.Event == "pc_prelogon_refused_owner").Select(a => a.AgentId).Distinct().ToListAsync(Ct))
            .Should().Equal((Guid?)null);
        await UnlockApprovalTests.SetOwnerAsync(app, owner);
        await PhoneLeavesAsync(app, service);
        await NothingWasSentAsync(app, service);
    }

    [Theory]
    [InlineData("AttemptsPerMinutePerPerson")]
    [InlineData("AttemptsPerMinutePerPc")]
    public async Task RepeatedAttempts_AreLimited_AndEachRefusalLeavesALine(string limit)
    {
        await using var app = await StartAsync(postgres, NewSeed(), more: (limit, "2"));

        for (var i = 0; i < 2; i++)
        {
            using var offline = await OpenAsync(app);
            offline.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        }

        using var open = await OpenAsync(app);
        using var approve = await ApproveAsync(app, Guid.NewGuid());
        open.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
        approve.StatusCode.Should().Be(HttpStatusCode.TooManyRequests, "the two routes share the limit");
        (await AuditAsync(app)).Should().BeEquivalentTo(
            "pc_prelogon_refused_offline", "pc_prelogon_refused_offline", "pc_prelogon_refused_limit", "pc_prelogon_refused_limit");

        app.App.Time.Advance(TimeSpan.FromMinutes(1));
        using var later = await OpenAsync(app);
        later.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
    }

    [Fact]
    public async Task ARequestWithAnyOtherField_IsRefused_AndItsTextGoesNowhere()
    {
        const string typed = "typed-text-marker";
        await using var app = await StartAsync(postgres, NewSeed());
        await using var service = await ReadyAsync(app);

        object[] bodies = [new { sdp = OfferSdp, text = typed }, new { sdp = "" }, new { sdp = new string('a', 16_385) }, new { }];
        foreach (var body in bodies)
        {
            using var response = await OpenAsync(app, body: body);
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
            (await response.Content.ReadAsStringAsync(Ct)).Should().NotContain(typed);
        }

        app.App.Logs.Lines.Should().NotContain(l => l.Contains(typed, StringComparison.Ordinal));
        await NothingWasSentAsync(app, service);
    }

    [Theory]
    [InlineData("not_ready", HttpStatusCode.Conflict, "prelogon-not-ready", "pc_prelogon_failed")]
    [InlineData("busy", HttpStatusCode.Conflict, "prelogon-busy", "pc_prelogon_refused_busy")]
    [InlineData("failed", HttpStatusCode.BadGateway, "prelogon-setup-failed", "pc_prelogon_failed")]
    [InlineData(null, HttpStatusCode.GatewayTimeout, "agent-timeout", "pc_prelogon_failed")]
    public async Task AConnectionThePcDoesNotSetUp_IsRefusedWithTheReason(string? reason, HttpStatusCode status, string type, string line)
    {
        await using var app = await StartAsync(postgres, NewSeed());
        await using var service = await ReadyAsync(app);

        var http = OpenAsync(app);
        var offer = await service.ReceiveAsync("prelogon.offer.v1");
        if (reason is null)
        {
            app.App.Time.Advance(TimeSpan.FromSeconds(16));
        }
        else
        {
            await service.SendResultAsync(offer, false, reason);
        }

        using var response = await Within(http);

        response.StatusCode.Should().Be(status);
        (await TypeAsync(response)).Should().Be(type);
        (await AuditAsync(app)).Should().Equal(line);
    }

    [Fact]
    public async Task APcThatDoesNotKnowTheKeyOfTheApi_IsRefusedBeforeTheTouch()
    {
        await using var app = await StartAsync(postgres, NewSeed());
        await using var service = await ReadyAsync(app);

        var http = OpenAsync(app);
        await service.AnswerAsync(await service.ReceiveAsync("prelogon.offer.v1"), AnswerSdp, NewCode(), "0123456789abcdef");
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await AuditAsync(app)).Should().Equal("pc_prelogon_failed");
    }

    [Fact]
    public async Task AProofThePcRefuses_IsAnsweredAsRefused_AndAudited()
    {
        var seed = NewSeed();
        await using var app = await StartAsync(postgres, seed);
        await using var service = await ReadyAsync(app);
        var (sessionId, _, _) = await SetUpAsync(app, service, seed);
        await ConfirmAsync(app, await PasskeyAsync(app), sessionId);

        var http = ApproveAsync(app, sessionId);
        await service.SendResultAsync(await service.ReceiveAsync("prelogon.proof.v1"), false, "proof");
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await DevicesApp.JsonAsync(response);
        body.GetProperty("accepted").GetBoolean().Should().BeFalse();
        body.GetProperty("reason").GetString().Should().Be("proof");
        (await AuditAsync(app)).Should().BeEquivalentTo("pc_prelogon_approved", "pc_prelogon_failed");
        await SetUpAsync(app, service, seed);
    }

    [Theory]
    [InlineData("expired")]
    [InlineData("signed_in")]
    [InlineData("reconnected")]
    [InlineData("revoked")]
    public async Task ASetupThatEnded_GetsNoProof_AndTheNextOneNeedsItsOwnTouch(string ending)
    {
        var seed = NewSeed();
        await using var app = await StartAsync(postgres, seed);
        await using var service = await ReadyAsync(app);
        var authenticator = await PasskeyAsync(app);
        var (sessionId, _, _) = await SetUpAsync(app, service, seed);
        await ConfirmAsync(app, authenticator, sessionId);
        var expected = HttpStatusCode.Conflict;
        FakePrelogonService? replacement = null;

        switch (ending)
        {
            case "expired":
                app.App.Time.Advance(TimeSpan.FromSeconds(121));
                break;
            case "signed_in":
                await service.SendStateAsync("closed", "signed_in");
                await TransportApp.WaitUntilAsync(async () => !await AvailableAsync(app), "somebody signed in");
                await service.SendStateAsync("ready");
                await TransportApp.WaitUntilAsync(() => AvailableAsync(app), "ready again");
                break;
            case "reconnected":
                replacement = await ReadyAsync(app);
                (await service.WaitForCloseAsync()).Should().Be(4409);
                break;
            default:
                (await app.App.RevokeRawAsync(app.Login, app.Agent.Id)).Dispose();
                expected = HttpStatusCode.NotFound;
                break;
        }

        using (var response = await ApproveAsync(app, sessionId))
        {
            response.StatusCode.Should().Be(expected);
        }

        if (expected == HttpStatusCode.Conflict)
        {
            var live = replacement ?? service;
            var (next, _, _) = await SetUpAsync(app, live, seed);
            await NeedsATouchAsync(app, next);
            await ConfirmAsync(app, authenticator, next);
            await ApprovedAsync(app, live, next);
        }

        if (replacement is not null)
        {
            await replacement.DisposeAsync();
        }
    }

    [Fact]
    public async Task ASecondConnection_IsBusyWhileOneWaits_AndTheFirstIsStillApproved()
    {
        var seed = NewSeed();
        await using var app = await StartAsync(postgres, seed);
        await using var service = await ReadyAsync(app);
        var (sessionId, _, _) = await SetUpAsync(app, service, seed);

        using (var second = await Within(OpenAsync(app)))
        {
            second.StatusCode.Should().Be(HttpStatusCode.Conflict);
            (await TypeAsync(second)).Should().Be("prelogon-busy");
        }

        await ConfirmAsync(app, await PasskeyAsync(app), sessionId);
        await ApprovedAsync(app, service, sessionId);
        (await AuditAsync(app)).Should().BeEquivalentTo("pc_prelogon_refused_busy", "pc_prelogon_approved");
    }

    [Fact]
    public async Task ReadyAgain_EndsTheConnectionThatWasAnswered_AndNotTheOneBeingPrepared()
    {
        var seed = NewSeed();
        await using var app = await StartAsync(postgres, seed);
        await using var service = await ReadyAsync(app);

        // The periodic report may cross with the offer.
        var http = OpenAsync(app);
        var offer = await service.ReceiveAsync("prelogon.offer.v1");
        await service.SendStateAsync("ready");
        await service.AnswerAsync(offer, AnswerSdp, NewCode(), IdOf(seed));
        using (var opened = await Within(http))
        {
            opened.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        await PhoneLeavesAsync(app, service);

        using (var late = await Within(ApproveAsync(app, Guid.Parse(FakePrelogonService.SessionOf(offer)))))
        {
            late.StatusCode.Should().Be(HttpStatusCode.Conflict);
            (await TypeAsync(late)).Should().Be("prelogon-session-gone");
        }

        await SetUpAsync(app, service, seed);
    }

    [Theory]
    [InlineData("step_up_confirmations", new[] { "pc_prelogon_failed" })]
    [InlineData("pc_prelogon_approved", new[] { "pc_prelogon_approved", "pc_prelogon_failed" })]
    public async Task AConnectionThatEndsDuringItsApproval_GetsNoProof(string heldCommand, string[] lines)
    {
        var seed = NewSeed();
        var held = new HeldCommand(heldCommand);
        await using var app = await StartAsync(postgres, seed, options: new DevicesAppOptions
        {
            CommandInterceptor = held,
            ConfigureServices = services => services.ConfigureDbContext<IdentityDbContext>(builder => builder.AddInterceptors(held)),
        });
        await using var service = await ReadyAsync(app);
        var (sessionId, _, _) = await SetUpAsync(app, service, seed);
        await ConfirmAsync(app, await PasskeyAsync(app), sessionId);

        held.Arm();
        var http = ApproveAsync(app, sessionId);
        await held.Reached.WaitAsync(FakeAgent.Patience, Ct);
        await service.SendStateAsync("closed", "signed_in");
        await TransportApp.WaitUntilAsync(async () => !await AvailableAsync(app), "somebody signed in");
        held.Release();
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await TypeAsync(response)).Should().Be("prelogon-session-gone");
        (await AuditAsync(app)).Should().BeEquivalentTo(lines);
        await service.SendStateAsync("ready");
        await TransportApp.WaitUntilAsync(() => AvailableAsync(app), "ready again");
        await NothingWasSentAsync(app, service);
    }

    [Fact]
    public async Task WithoutTheAuditLine_TheProofDoesNotLeave()
    {
        var seed = NewSeed();
        await using var app = await StartAsync(
            postgres, seed, options: new DevicesAppOptions { CommandInterceptor = new ApprovalLineFailure() });
        await using var service = await ReadyAsync(app);
        var (sessionId, _, _) = await SetUpAsync(app, service, seed);
        await ConfirmAsync(app, await PasskeyAsync(app), sessionId);

        using var response = await Within(ApproveAsync(app, sessionId));

        response.StatusCode.Should().Be(HttpStatusCode.InternalServerError);
        await NothingWasSentAsync(app, service);
    }

    /// <summary>Holds the first command, after <see cref="Arm"/>, that deletes from the table or writes the value.</summary>
    internal sealed class HeldCommand(string target) : DbCommandInterceptor
    {
        private readonly TaskCompletionSource _reached = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly TaskCompletionSource _release = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private int _armed;

        public Task Reached => _reached.Task;

        public void Arm() => Volatile.Write(ref _armed, 1);

        public void Release() => _release.TrySetResult();

        public override async ValueTask<DbDataReader> ReaderExecutedAsync(
            DbCommand command, CommandExecutedEventData eventData, DbDataReader result, CancellationToken cancellationToken = default)
        {
            await HoldAsync(command, cancellationToken);
            return result;
        }

        public override async ValueTask<int> NonQueryExecutedAsync(
            DbCommand command, CommandExecutedEventData eventData, int result, CancellationToken cancellationToken = default)
        {
            await HoldAsync(command, cancellationToken);
            return result;
        }

        private async Task HoldAsync(DbCommand command, CancellationToken cancellationToken)
        {
            var found = (command.CommandText.StartsWith("DELETE", StringComparison.Ordinal)
                    && command.CommandText.Contains(target, StringComparison.Ordinal))
                || command.Parameters.Cast<DbParameter>().Any(p => p.Value as string == target);
            if (found && Interlocked.Exchange(ref _armed, 0) == 1)
            {
                _reached.TrySetResult();
                await _release.Task.WaitAsync(FakeAgent.Patience, cancellationToken);
            }
        }
    }

    /// <summary>The database fails only on the line of the approval.</summary>
    private sealed class ApprovalLineFailure : DbCommandInterceptor
    {
        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            Fail(command);
            return ValueTask.FromResult(result);
        }

        public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            Fail(command);
            return ValueTask.FromResult(result);
        }

        private static void Fail(DbCommand command)
        {
            if (command.Parameters.Cast<DbParameter>().Any(p => p.Value is "pc_prelogon_approved"))
            {
                throw new InvalidOperationException("simulated failure of the database");
            }
        }
    }
}
