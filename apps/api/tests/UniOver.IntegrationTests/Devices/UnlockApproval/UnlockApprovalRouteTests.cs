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
}
