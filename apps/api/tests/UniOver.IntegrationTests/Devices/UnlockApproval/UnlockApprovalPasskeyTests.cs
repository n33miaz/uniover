using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using NSec.Cryptography;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Features.UnlockApproval;

namespace UniOver.IntegrationTests.Devices.UnlockApproval;

public sealed partial class UnlockApprovalTests
{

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
}
