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
}
