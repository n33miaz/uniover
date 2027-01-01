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
}
