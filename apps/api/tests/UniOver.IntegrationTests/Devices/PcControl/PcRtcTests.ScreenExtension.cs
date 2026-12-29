using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Identity.Contracts;

namespace UniOver.IntegrationTests.Devices.PcControl;

public sealed partial class PcRtcTests
{
    // ---- a tela aberta segue por mais um período ----

    private static Task<HttpResponseMessage> ExtendAsync(TransportApp app, Guid screenId, Guid parentId, string? token = null) =>
        PostAsync(app, $"{screenId}/extend", new { parentSessionId = parentId }, token);

    private static async Task<JsonElement> AnswerExtendAsync(FakeAgent agent, string? refusal = null)
    {
        var command = (await agent.ReceiveAsync())!.Value;
        command.GetProperty("type").GetString().Should().Be("pc.rtc.extend.v1");
        var result = refusal is null
            ? new JsonObject { ["ok"] = true }
            : new JsonObject { ["ok"] = false, ["error"] = new JsonObject { ["code"] = refusal, ["message"] = "texto livre" } };
        await agent.SendTextAsync(agent.Envelope("command.result.v1", result, command.GetProperty("id").GetGuid()));
        return command;
    }

    [Fact]
    public async Task AnOpenScreen_IsExtendedWithoutAnOffer_AndLeavesNoNewTrail()
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenAsync(app);
        var (parent, offer) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);

        for (var period = 0; period < 3; period++)
        {
            var posting = ExtendAsync(app, screenId, parentId);
            var command = await AnswerExtendAsync(agent);
            command.GetProperty("deviceId").GetString().Should().Be(offer.GetProperty("deviceId").GetString());
            var body = command.GetProperty("body");
            body.GetProperty("sessionId").GetGuid().Should().Be(screenId);
            body.GetProperty("parentSessionId").GetGuid().Should().Be(parentId);
            body.GetProperty("maxLifetimeSeconds").GetInt32().Should().Be(90);
            using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            (await DevicesApp.JsonAsync(response)).GetProperty("expiresInSeconds").GetInt32().Should().Be(90);
        }

        (await ScreenTrailAsync(app)).Should().Be((1, 0, 0));
        await ExpectStillOpenAsync(app, agent, screenId);
    }

    [Theory]
    [InlineData("invalid_message", HttpStatusCode.Conflict)]
    [InlineData("rtc_closed", HttpStatusCode.Gone)]
    [InlineData("device_denied", HttpStatusCode.Forbidden)]
    public async Task ARefusedExtension_LeavesTheOpenScreenAsItWas(string code, HttpStatusCode status)
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);

        var posting = ExtendAsync(app, screenId, parentId);
        await AnswerExtendAsync(agent, code);
        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);

        response.StatusCode.Should().Be(status);
        await ExpectStillOpenAsync(app, agent, screenId);
    }

    [Fact]
    public async Task OnlyTheLoginThatOpenedTheScreen_ExtendsIt_AndOnlyOnItsOwnChannel()
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);
        var anotherLogin = await app.App.LoginAsync();

        using var other = await ExtendAsync(app, screenId, parentId, anotherLogin.AccessToken);
        other.StatusCode.Should().Be(HttpStatusCode.Gone);
        using var unknown = await ExtendAsync(app, Guid.CreateVersion7(), parentId);
        unknown.StatusCode.Should().Be(HttpStatusCode.Gone);
        using var elsewhere = await ExtendAsync(app, screenId, Guid.CreateVersion7());
        elsewhere.StatusCode.Should().Be(HttpStatusCode.Gone);
        using var invalid = await PostAsync(app, $"{screenId}/extend", new { });
        invalid.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        // Nenhum deles chegou ao agente: o próximo aviso é o fechamento pedido agora.
        await ExpectStillOpenAsync(app, agent, screenId);
    }

    /// <summary>O agente avisa que o canal de controle caiu; a tela dele segue aberta no PC, à espera do próximo.</summary>
    private static async Task DropControlAsync(TransportApp app, FakeAgent agent, Guid parentId)
    {
        await agent.SendTextAsync(agent.Envelope(
            "pc.rtc.closed.v1", new JsonObject { ["sessionId"] = parentId, ["reason"] = "failed" }));
        await TransportApp.WaitUntilAsync(
            async () => await CountAuditAsync(app, "pc_direct_closed") == 1, "a queda do canal de controle na trilha");
    }

    [Fact]
    public async Task AScreenWhoseChannelDropped_IsExtendedOnTheNextChannelOfTheSameLogin()
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);
        await DropControlAsync(app, agent, parentId);

        using var orphan = await ExtendAsync(app, screenId, parentId);
        orphan.StatusCode.Should().Be(HttpStatusCode.Gone, "sem canal de controle ninguém estende a tela");
        var (next, _) = await OpenAsync(app, agent);
        var nextId = next.GetProperty("sessionId").GetGuid();
        for (var period = 0; period < 2; period++)
        {
            var posting = ExtendAsync(app, screenId, nextId);
            var command = await AnswerExtendAsync(agent);
            command.GetProperty("body").GetProperty("sessionId").GetGuid().Should().Be(screenId);
            command.GetProperty("body").GetProperty("parentSessionId").GetGuid().Should().Be(nextId);
            using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);
            response.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        (await ScreenTrailAsync(app)).Should().Be((1, 0, 1), "é a mesma visualização");
        await ExpectStillOpenAsync(app, agent, screenId);
    }

    [Fact]
    public async Task AScreenTheAgentDoesNotGiveToTheNextChannel_StaysWithTheOneItHad()
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);
        await DropControlAsync(app, agent, parentId);
        var (next, _) = await OpenAsync(app, agent);

        var posting = ExtendAsync(app, screenId, next.GetProperty("sessionId").GetGuid());
        await AnswerExtendAsync(agent, "rtc_closed");
        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);

        response.StatusCode.Should().Be(HttpStatusCode.Gone);
        app.App.Services.GetRequiredService<PcRtcSessions>()
            .FindWhere(await OwnerIdAsyncFromToken(app), s => s.Id == screenId).Should().ContainSingle()
            .Which.ParentSessionId.Should().Be(parentId);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task TheChannelOfAnotherLogin_EndsTheScreenOfTheLastOne_BeforeItsTokenIsGiven(bool dropped)
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);
        if (dropped)
        {
            await DropControlAsync(app, agent, parentId);
        }

        var anotherLogin = await app.App.LoginAsync();
        var posting = PostAsync(app, "offer", new { sdp = FakeSdp }, anotherLogin.AccessToken);
        await AnswerOfferAsync(agent);
        var told = new List<Guid>();
        for (var i = 0; i < (dropped ? 1 : 2); i++)
        {
            var close = (await agent.ReceiveAsync())!.Value;
            close.GetProperty("type").GetString().Should().Be("pc.rtc.close.v1");
            told.Add(close.GetProperty("body").GetProperty("sessionId").GetGuid());
        }

        told.Should().BeEquivalentTo(dropped ? [screenId] : new[] { parentId, screenId });
        using var opened = await posting.WaitAsync(FakeAgent.Patience, Ct);
        opened.StatusCode.Should().Be(HttpStatusCode.OK);
        var nextId = (await DevicesApp.JsonAsync(opened)).GetProperty("sessionId").GetGuid();
        using var taken = await ExtendAsync(app, screenId, nextId, anotherLogin.AccessToken);
        taken.StatusCode.Should().Be(HttpStatusCode.Gone);
        (await ScreenTrailAsync(app)).Should().Be((1, 1, 1));
    }

    [Fact]
    public async Task WhenTheScreenOfTheLastLoginCannotBeClosed_TheChannelOfAnotherLoginIsNotGiven()
    {
        Guid? unreachable = null;
        await using var app = await StartLossyScreenAppAsync(
            message => message.Type == "pc.rtc.close.v1" && message.Body.GetProperty("sessionId").GetGuid() == unreachable);
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);
        await DropControlAsync(app, agent, parentId);
        var anotherLogin = await app.App.LoginAsync();

        unreachable = screenId;
        var refusing = PostAsync(app, "offer", new { sdp = FakeSdp }, anotherLogin.AccessToken);
        var offer = await AnswerOfferAsync(agent);
        using (var refused = await refusing.WaitAsync(FakeAgent.Patience, Ct))
        {
            refused.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        }

        await ExpectRevokedCloseAsync(agent, offer.GetProperty("body").GetProperty("sessionId").GetGuid());
        (await ScreenTrailAsync(app)).ScreenClosed.Should().Be(0, "o aviso não alcançou o agente");

        // A tela segue no registro: a tentativa seguinte a fecha antes de entregar o canal.
        unreachable = null;
        var posting = PostAsync(app, "offer", new { sdp = FakeSdp }, anotherLogin.AccessToken);
        await AnswerOfferAsync(agent);
        (await agent.ReceiveAsync())!.Value.GetProperty("body").GetProperty("sessionId").GetGuid().Should().Be(screenId);
        using var opened = await posting.WaitAsync(FakeAgent.Patience, Ct);
        opened.StatusCode.Should().Be(HttpStatusCode.OK);
        (await ScreenTrailAsync(app)).ScreenClosed.Should().Be(1);
    }

    [Fact]
    public async Task AfterARestart_AScreenWhoseExtensionHadNoAnswer_StillEndsBeforeTheChannelOfAnotherLogin()
    {
        await using var app = await StartLossyScreenAppAsync(message => message.Type == "pc.rtc.extend.v1");
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var ownerId = await OwnerIdAsyncFromToken(app);
        var registry = app.App.Services.GetRequiredService<PcRtcSessions>();
        var control = registry.TakeOwned(parent.GetProperty("sessionId").GetGuid(), ownerId)!;
        var restored = registry.Restore(control with { Id = Guid.CreateVersion7() }).Session!;
        var screenId = Guid.CreateVersion7();

        using var unanswered = await ExtendAsync(app, screenId, restored.Id);
        unanswered.IsSuccessStatusCode.Should().BeFalse();

        // O agente pode ter recebido o prazo novo: a tela fica no registro, com o login que a declarou.
        var anotherLogin = await app.App.LoginAsync();
        var posting = PostAsync(app, "offer", new { sdp = FakeSdp }, anotherLogin.AccessToken);
        await AnswerOfferAsync(agent);
        var told = new List<Guid>();
        for (var i = 0; i < 2; i++)
        {
            told.Add((await agent.ReceiveAsync())!.Value.GetProperty("body").GetProperty("sessionId").GetGuid());
        }

        told.Should().BeEquivalentTo([restored.Id, screenId]);
        using var opened = await posting.WaitAsync(FakeAgent.Patience, Ct);
        opened.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task LosingThePermission_EndsAScreenThatWaitsForTheNextChannel()
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);
        await DropControlAsync(app, agent, parentId);

        await using (var scope = app.App.Services.CreateAsyncScope())
        {
            var listener = scope.ServiceProvider.GetServices<IUserAccessListener>().OfType<PcRtcAccessListener>().Single();
            await listener.ChangedAsync(
                new UserAccessChange(await OwnerIdAsyncFromToken(app), UserAccessChangeKind.PermissionRemoved, Permission: "pc:screen"), Ct);
        }

        await ExpectRevokedCloseAsync(agent, screenId);
        (await ScreenTrailAsync(app)).Should().Be((1, 1, 1));
    }

    [Theory]
    [InlineData("pc:screen")]
    [InlineData("module:pc")]
    public async Task WithoutThePermission_TheScreenIsNotExtended(string permission)
    {
        var gate = new GrantGate();
        await using var app = await StartScreenAppAsync(gate);
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);

        gate.Forced[permission] = false;
        using var refused = await ExtendAsync(app, screenId, parentId);
        refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task ThePermissionLostWhileTheAgentAnswers_EndsTheScreen()
    {
        var gate = new GrantGate();
        await using var app = await StartScreenAppAsync(gate);
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);

        var posting = ExtendAsync(app, screenId, parentId);
        var command = (await agent.ReceiveAsync())!.Value;
        gate.Forced["pc:screen"] = false;
        await agent.SendTextAsync(agent.Envelope(
            "command.result.v1", new JsonObject { ["ok"] = true }, command.GetProperty("id").GetGuid()));

        using var refused = await posting.WaitAsync(FakeAgent.Patience, Ct);
        refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        await ExpectRevokedCloseAsync(agent, screenId);
        (await ScreenTrailAsync(app)).Should().Be((1, 1, 0), "a visualização terminou, e a trilha diz quando");
        await ExpectStillOpenAsync(app, agent, parentId);
    }

    [Fact]
    public async Task TheChannelThatDropsWhileTheAgentAnswers_LeavesTheScreenOpen_ForTheNextOne()
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);

        var posting = ExtendAsync(app, screenId, parentId);
        var command = (await agent.ReceiveAsync())!.Value;
        await DropControlAsync(app, agent, parentId);
        await agent.SendTextAsync(agent.Envelope(
            "command.result.v1", new JsonObject { ["ok"] = true }, command.GetProperty("id").GetGuid()));

        using (var response = await posting.WaitAsync(FakeAgent.Patience, Ct))
        {
            response.StatusCode.Should().Be(HttpStatusCode.Gone, "só o canal caiu: a permissão segue valendo");
        }

        (await ScreenTrailAsync(app)).Should().Be((1, 0, 1), "a visualização não terminou");

        // O próximo aviso ao agente é a oferta do canal seguinte (nenhum fechamento da tela), e a tela segue nele.
        var (next, _) = await OpenAsync(app, agent);
        var again = ExtendAsync(app, screenId, next.GetProperty("sessionId").GetGuid());
        await AnswerExtendAsync(agent);
        using var extended = await again.WaitAsync(FakeAgent.Patience, Ct);
        extended.StatusCode.Should().Be(HttpStatusCode.OK);
        await ExpectStillOpenAsync(app, agent, screenId);
    }

    [Fact]
    public async Task ThePermissionLostWithTheChannel_WhileTheAgentAnswers_StillEndsTheScreen()
    {
        var gate = new GrantGate();
        await using var app = await StartScreenAppAsync(gate);
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);

        var posting = ExtendAsync(app, screenId, parentId);
        var command = (await agent.ReceiveAsync())!.Value;
        await DropControlAsync(app, agent, parentId);
        gate.Forced["pc:screen"] = false;
        await agent.SendTextAsync(agent.Envelope(
            "command.result.v1", new JsonObject { ["ok"] = true }, command.GetProperty("id").GetGuid()));

        using var refused = await posting.WaitAsync(FakeAgent.Patience, Ct);
        refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        await ExpectRevokedCloseAsync(agent, screenId);
        (await ScreenTrailAsync(app)).Should().Be((1, 1, 1));
    }
}
