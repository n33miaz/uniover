using System.Net;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.IntegrationTests.Devices.PcControl;

public sealed partial class PcControlTests
{
    // ---- movimento do mouse e sequência das entradas ----

    [Fact]
    public async Task Pointer_IsSentToTheAgentWithoutWaitingForItsReply_AndNeverAudited()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        using var response = await PostAsync(app, "pointer", new { dx = 12, dy = -4, scrollY = 120 });
        var command = (await Within(agent.ReceiveAsync()))!.Value;

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.pointer.v1");
        command.GetProperty("target").GetString().Should().Be($"agent:{app.Agent.Slug}");
        var body = command.GetProperty("body");
        (body.GetProperty("dx").GetInt32(), body.GetProperty("dy").GetInt32(), body.GetProperty("scrollY").GetInt32())
            .Should().Be((12, -4, 120));
        body.TryGetProperty("scrollX", out _).Should().BeFalse();

        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("pc_"), Ct)).Should().Be(0);
    }

    [Fact]
    public async Task Pointer_ThatDoesNotMove_IsStillForwardedToTheAgent_AsTheKeepAliveOfAHeldButton()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        using var response = await PostAsync(app, "pointer", new { dx = 0, dy = 0 });
        var command = (await Within(agent.ReceiveAsync()))!.Value;

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.pointer.v1");
        var body = command.GetProperty("body");
        (body.GetProperty("dx").GetInt32(), body.GetProperty("dy").GetInt32()).Should().Be((0, 0));
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("pc_"), Ct)).Should().Be(0);
    }

    [Fact]
    public async Task Pointer_AcceptsTheSequenceButDoesNotForwardItToAnAgentWithoutTheDirectChannel()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        // Um agente anterior tem o esquema fechado e recusaria a mensagem com `seq`: o campo não sai da API.
        using var numbered = await PostAsync(app, "pointer", new { dx = 3, dy = 1, seq = 4821 });
        var body = (await Within(agent.ReceiveAsync()))!.Value.GetProperty("body");

        numbered.StatusCode.Should().Be(HttpStatusCode.NoContent);
        body.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo(["dx", "dy"]);
    }

    [Fact]
    public async Task EveryInput_CarriesItsSequenceToAnAgentThatDeclaresTheDirectChannel()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, "pc.rtc.v1");

        using var pointer = await PostAsync(app, "pointer", new { dx = 3, dy = 1, seq = 11 });
        pointer.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await Within(agent.ReceiveAsync()))!.Value.GetProperty("body").GetProperty("seq").GetInt32().Should().Be(11);

        const string page = "3fa9c10d7be2465a";
        var sent = new (string Path, object Body, string Type)[]
        {
            ("click", new { button = "LEFT", seq = 12, epoch = page }, "pc.click.v1"),
            ("key", new { key = "C", modifiers = Ctrl, seq = 13, epoch = page }, "pc.key.v1"),
            ("key", new { key = "BACKSPACE", repeat = 3, seq = 14, epoch = page }, "pc.key.v2"),
            ("key/release", new { key = "CTRL", seq = 15, epoch = page }, "pc.key.v2"),
            ("text", new { text = "olá", seq = 16, epoch = page }, "pc.text.v1"),
            ("media", new { action = "MUTE", seq = 17, epoch = page }, "pc.media.v1"),
        };
        var expected = 12;
        foreach (var (path, body, type) in sent)
        {
            var posting = PostAsync(app, path, body);
            var command = await AnswerAsync(agent);
            using var response = await Within(posting);

            response.StatusCode.Should().Be(HttpStatusCode.NoContent, path);
            command.GetProperty("type").GetString().Should().Be(type);
            command.GetProperty("body").GetProperty("seq").GetInt32().Should().Be(expected++, path);
            command.GetProperty("body").GetProperty("epoch").GetString().Should().Be(page, path);
        }
    }

    [Fact]
    public async Task EveryInput_WithoutASequence_GoesAsBefore_EvenToAnAgentWithTheDirectChannel()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, "pc.rtc.v1");

        var posting = PostAsync(app, "click", new { button = "LEFT" });
        var command = await AnswerAsync(agent);
        using var response = await Within(posting);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("body").EnumerateObject().Select(p => p.Name).Should().NotContain(["seq", "epoch"]);
    }

    [Fact]
    public async Task EveryInput_DoesNotForwardTheSequenceToAnAgentWithoutTheDirectChannel()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2);

        var posting = PostAsync(app, "text", new { text = "abc", seq = 9, epoch = "3fa9c10d7be2465a" });
        var command = await AnswerAsync(agent);
        using var response = await Within(posting);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("body").EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo(["text"]);
    }

    [Theory]
    [InlineData("click", "{\"button\":\"LEFT\",\"seq\":-1}")]
    [InlineData("key", "{\"key\":\"C\",\"seq\":-1}")]
    [InlineData("key/release", "{\"key\":\"CTRL\",\"seq\":-1}")]
    [InlineData("text", "{\"text\":\"a\",\"seq\":-1}")]
    [InlineData("media", "{\"action\":\"MUTE\",\"seq\":-1}")]
    [InlineData("click", "{\"button\":\"LEFT\",\"epoch\":\"ZZ-nao-e-hex\"}")]
    [InlineData("key", "{\"key\":\"C\",\"seq\":1,\"epoch\":\"3FA9C10D7BE2465A\"}")]
    [InlineData("key/release", "{\"key\":\"CTRL\",\"epoch\":\"3fa9c10d7be2465\"}")]
    [InlineData("text", "{\"text\":\"a\",\"epoch\":\"3fa9c10d7be2465a0\"}")]
    [InlineData("media", "{\"action\":\"MUTE\",\"epoch\":\"\"}")]
    public async Task AnInput_WithANegativeSequenceOrAMalformedEpoch_Returns400(string path, string json)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, "pc.rtc.v1");

        using var response = await PostAsync(app, path, JsonNode.Parse(json));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Pointer_ManyRequestsAtOnce_AllReachTheAgent()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        var responses = await Task.WhenAll(Enumerable.Range(1, 20)
            .Select(i => PostAsync(app, "pointer", new { dx = i, dy = 0, seq = i })));
        var received = new List<int>();
        for (var i = 0; i < 20; i++)
        {
            received.Add((await Within(agent.ReceiveAsync()))!.Value.GetProperty("body").GetProperty("dx").GetInt32());
        }

        responses.Should().OnlyContain(r => r.StatusCode == HttpStatusCode.NoContent);
        received.Should().BeEquivalentTo(Enumerable.Range(1, 20));
        foreach (var response in responses)
        {
            response.Dispose();
        }
    }

    [Fact]
    public async Task PointerLimit_AllowsTwoDevicesOfTheSameAccountDrivingAtFullRate()
    {
        await using var app = await TransportApp.StartAsync(postgres);

        // Dois aparelhos a ~31 pedidos por segundo cada somam ~3 700 por minuto: o teto precisa passar disso com folga.
        var policy = app.App.Services.GetRequiredService<IOptionsMonitor<RateLimitPolicyOptions>>().Get(RateLimitPolicies.PcPointer);

        policy.Permitted.Should().BeGreaterThanOrEqualTo(6000);
        policy.WindowSeconds.Should().Be(60);
        policy.Partition.Should().Be("user");
    }

    [Fact]
    public async Task Pointer_AfterTheAgentIsRevoked_IsNeverDelivered_EvenWithTheCacheWarm()
    {
        var outbox = new OutboxClaimBarrier();
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions { CommandInterceptor = outbox });
        await using var agent = await ConnectPcAsync(app);
        await app.App.WaitForOutboxAsync(expectedProcessed: 1);
        using var warm = await PostAsync(app, "pointer", new { dx = 1, dy = 1 });
        (await Within(agent.ReceiveAsync()))!.Value.GetProperty("type").GetString().Should().Be("pc.pointer.v1");
        warm.StatusCode.Should().Be(HttpStatusCode.NoContent);

        // A sessão é fechada pelo próprio pedido de revogação, antes do evento: o evento só é tratado depois que a barreira
        // solta. Com ele travado, a sessão já caiu (e o cache ainda está quente); depois de solto, o cache é esquecido.
        outbox.Arm();
        using var revoke = await app.App.RevokeRawAsync(app.Login, app.Agent.Id, "teste");
        revoke.StatusCode.Should().Be(HttpStatusCode.OK);
        await outbox.WaitForClaimAsync(Ct);

        // Com o evento ainda travado (o cache segue quente), um movimento não pode ser entregue nem dado como enviado: a
        // sessão já caiu, e é isso que o barra.
        using var whileBlocked = await PostAsync(app, "pointer", new { dx = 3, dy = 3 });
        whileBlocked.StatusCode.Should().NotBe(HttpStatusCode.NoContent);

        // Nada chegou ao agente depois da revogação: só o fechamento da sessão, sem nenhuma mensagem de movimento.
        var leftovers = new List<string>();
        while (await agent.ReceiveAsync() is { } message)
        {
            leftovers.Add(message.GetProperty("type").GetString()!);
        }

        leftovers.Should().NotContain("pc.pointer.v1");
        agent.Closed!.Description.Should().Be("revoked");

        outbox.Release();
        await app.App.WaitForOutboxAsync(expectedProcessed: 2);

        // O evento de revogação foi tratado: o invalidador esqueceu o cache, então o resolvedor lê o banco e não acha o
        // agente. Sem a invalidação a resposta seria "desconectado" (a lista guardada ainda o traria), e não "nenhum PC".
        using var after = await PostAsync(app, "pointer", new { dx = 2, dy = 2 });

        after.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(after)).GetProperty("type").GetString().Should().EndWith("/pc-unavailable");
    }

    [Theory]
    [InlineData("{\"dx\":2001,\"dy\":0}")]
    [InlineData("{\"dx\":1,\"dy\":1,\"seq\":-1}")]
    [InlineData("{\"dx\":0,\"dy\":-2001}")]
    [InlineData("{\"dx\":1}")]
    [InlineData("{\"dx\":1,\"dy\":1,\"scrollY\":1201}")]
    [InlineData("{\"dx\":1.5,\"dy\":1}")]
    public async Task Pointer_OutsideTheContractLimits_Returns400(string json)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        using var response = await PostAsync(app, "pointer", JsonNode.Parse(json));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }
}
