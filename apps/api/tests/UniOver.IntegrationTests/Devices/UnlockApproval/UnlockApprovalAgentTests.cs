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
        await using var app = await StartAsync(seed);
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
    }
}
