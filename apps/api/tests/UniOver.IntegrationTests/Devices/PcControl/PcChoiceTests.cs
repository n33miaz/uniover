using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Devices.PcControl;

/// <summary>
/// A pessoa com dois PCs diz qual atende o pedido (<c>pcId</c>): só ele recebe, nunca há reserva no outro, e o PC que não é dela (ou não
/// existe mais) responde o mesmo 404 em todas as rotas. Sem o parâmetro vale a escolha de sempre.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class PcChoiceTests(PostgresFixture postgres)
{
    private const string Control = "pc.control.v1";
    private const string Rtc = "pc.rtc.v1";
    private const string Reconcile = "pc.rtc.reconcile.v1";
    private const string HomeIp = "198.51.100.7";
    private const string WorkIp = "203.0.113.9";
    private const string FakeSdp =
        "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 AA:BB\r\n";

    private static readonly string[] Everything =
        ["transport.keepalive.v1", Control, Rtc, Reconcile, "pc.device.v1", "pc.screen.v1", "pc.power.cancel.v1"];

    private static readonly string[] ScreenScopes = ["screen"];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<T> Within<T>(Task<T> task) => await task.WaitAsync(FakeAgent.Patience, Ct);

    private static Task<FakeAgent> ConnectAsync(TransportApp app, PairedAgent pc, params string[] capabilities) =>
        ConnectFromAsync(app, pc, null, capabilities);

    private static async Task<FakeAgent> ConnectFromAsync(TransportApp app, PairedAgent pc, string? ip, params string[] capabilities)
    {
        var agent = await FakeAgent.ConnectAsync(app.Server, pc.Slug, pc.Token, forwardedFor: ip);
        await agent.SendHelloAsync("0.1.0+3f2a9c1d4e5b", capabilities);
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(pc.Slug)?.AgentVersion is not null, $"hello de {pc.Slug}");
        return agent;
    }

    private static Task<HttpResponseMessage> PostAsync(TransportApp app, string path, object? body, string query = "", string? token = null) =>
        app.App.SendAsync(HttpMethod.Post, $"/api/v1/pc/{path}{query}", body, token ?? app.Login.AccessToken);

    private static Task<HttpResponseMessage> SendFromAsync(TransportApp app, HttpMethod method, string path, object? body, string ip) =>
        app.App.SendAsync(method, $"/api/v1/pc/{path}", body, app.Login.AccessToken, forwardedFor: ip);

    private static string Naming(PairedAgent pc) => $"?pcId={pc.Id}";

    private static async Task<JsonElement> StatusAsync(TransportApp app, string query = "")
    {
        using var response = await app.App.SendAsync(HttpMethod.Get, $"/api/v1/pc/status{query}", bearer: app.Login.AccessToken);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return await DevicesApp.JsonAsync(response);
    }

    private static async Task<JsonElement> AnswerAsync(FakeAgent agent)
    {
        var command = (await Within(agent.ReceiveAsync()))!.Value;
        if (command.GetProperty("type").GetString() == "pc.rtc.offer.v1")
        {
            await agent.SendTextAsync(agent.Envelope(
                "pc.rtc.answer.v1",
                new JsonObject { ["sessionId"] = command.GetProperty("body").GetProperty("sessionId").GetGuid(), ["sdp"] = "ANSWER-SDP" },
                command.GetProperty("id").GetGuid()));
        }

        await agent.SendTextAsync(agent.Envelope("command.result.v1", new JsonObject { ["ok"] = true }, command.GetProperty("id").GetGuid()));
        return command;
    }

    /// <summary>Aperta uma tecla e confere que ela é a PRÓXIMA coisa que este PC recebe: nada chegou a ele antes.</summary>
    private static async Task ExpectNothingArrivedAsync(TransportApp app, FakeAgent agent, PairedAgent pc)
    {
        var press = PostAsync(app, "key", new { key = "TAB" }, Naming(pc));
        var next = await AnswerAsync(agent);
        using var response = await Within(press);
        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        next.GetProperty("type").GetString().Should().Be("pc.key.v1");
        next.GetProperty("body").GetProperty("key").GetString().Should().Be("TAB");
        next.GetProperty("target").GetString().Should().Be($"agent:{pc.Slug}");
    }

    private static async Task<(Guid Session, JsonElement Offer)> OpenAsync(
        TransportApp app, FakeAgent agent, PairedAgent pc, Guid? parent = null, string? token = null)
    {
        object body = parent is { } id ? new { sdp = FakeSdp, scopes = ScreenScopes, parentSessionId = id } : new { sdp = FakeSdp };
        var posting = PostAsync(app, "rtc/offer", body, Naming(pc), token);
        var offer = await AnswerAsync(agent);
        using var response = await Within(posting);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var answer = await DevicesApp.JsonAsync(response);
        answer.GetProperty("agentId").GetGuid().Should().Be(pc.Id);
        return (answer.GetProperty("sessionId").GetGuid(), offer);
    }

    private static async Task ExpectProblemAsync(HttpResponseMessage response, HttpStatusCode status, string type)
    {
        response.StatusCode.Should().Be(status);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/" + type);
    }

    /// <summary>O corpo sem o que muda a cada pedido (o rastro), para comparar uma recusa com a outra.</summary>
    private static async Task<string> BodyOfAsync(HttpResponseMessage response)
    {
        var text = await response.Content.ReadAsStringAsync(Ct);
        if (text.Length == 0)
        {
            return text;
        }

        var body = JsonNode.Parse(text)!.AsObject();
        body.Remove("traceId");
        body.Remove("instance");
        return body.ToJsonString();
    }

    [Fact]
    public async Task TheStartupProtector_IsOfThePcThatReportedIt_AndStaysWithItOff()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var older = await app.PairAnotherAsync("Segundo PC");
        await using var first = await ConnectAsync(app, app.Agent, Everything);
        await using var second = await ConnectAsync(app, older, Everything);
        await first.SendTextAsync(first.Envelope("agent.hello.v1", new JsonObject
        {
            ["agentVersion"] = "1.2.3",
            ["capabilities"] = new JsonArray(JsonValue.Create("pc.control.v1")),
            ["startupProtector"] = "pin",
        }));
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Host?.StartupProtector == "pin", "hello processado");

        (await ProtectorAsync(app, app.Agent)).Should().Be("pin");
        (await ProtectorAsync(app, older)).Should().Be("unknown", "an agent that does not send the field says nothing");

        await first.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "PC desligado");
        (await ProtectorAsync(app, app.Agent)).Should().Be("pin", "the app explains a PC that does not come back");
    }

    private static async Task<string?> ProtectorAsync(TransportApp app, PairedAgent pc)
    {
        using var response = await app.App.SendAsync(HttpMethod.Get, $"/api/v1/pc/status{Naming(pc)}", bearer: app.Login.AccessToken);
        return (await DevicesApp.JsonAsync(response)).GetProperty("startupProtector").GetString();
    }

    [Fact]
    public async Task WithTwoPcsOnline_OnlyTheNamedOneReceivesTheCommand_AndWithoutANameTheOldestDoes()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var newer = await app.PairAnotherAsync("Segundo PC");
        await using var first = await ConnectAsync(app, app.Agent, Everything);
        await using var second = await ConnectAsync(app, newer, Everything);

        foreach (var (query, agent, pc) in new[]
        {
            (Naming(newer), second, newer), (Naming(app.Agent), first, app.Agent), (string.Empty, first, app.Agent),
        })
        {
            var press = PostAsync(app, "media", new { action = "PLAY_PAUSE" }, query);
            var command = await AnswerAsync(agent);
            using var response = await Within(press);
            response.StatusCode.Should().Be(HttpStatusCode.NoContent);
            command.GetProperty("target").GetString().Should().Be($"agent:{pc.Slug}");

            using var moved = await PostAsync(app, "pointer", new { dx = 1, dy = 1 }, query);
            moved.StatusCode.Should().Be(HttpStatusCode.NoContent);
            (await Within(agent.ReceiveAsync()))!.Value.GetProperty("type").GetString().Should().Be("pc.pointer.v1");
        }

        await ExpectNothingArrivedAsync(app, first, app.Agent);
        await ExpectNothingArrivedAsync(app, second, newer);
    }

    [Fact]
    public async Task TheStatus_DescribesTheNamedPc_AndTheListCarriesTheIdOfEachOne()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var newer = await app.PairAnotherAsync("Segundo PC");
        await using var first = await ConnectAsync(app, app.Agent, Everything);
        await using var second = await ConnectAsync(app, newer, "transport.keepalive.v1", Control);

        foreach (var (query, current) in new[]
        {
            (string.Empty, app.Agent.Id), (Naming(app.Agent), app.Agent.Id), (Naming(newer), newer.Id),
        })
        {
            var status = await StatusAsync(app, query);

            status.GetProperty("agentId").GetGuid().Should().Be(current);
            status.GetProperty("capabilities").GetArrayLength().Should().Be(current == newer.Id ? 0 : 5, "as capacidades são as do PC descrito");
            status.GetProperty("pcs").EnumerateArray()
                .Select(pc => (pc.GetProperty("agentId").GetGuid(), pc.GetProperty("current").GetBoolean()))
                .Should().Equal((app.Agent.Id, current == app.Agent.Id), (newer.Id, current == newer.Id));
        }
    }

    /// <summary>
    /// A tabela vem das rotas mapeadas: uma rota nova do grupo que esqueça a conferência falha aqui (ela responderia outra coisa, ou
    /// mandaria o comando ao PC de quem pediu e ficaria esperando a resposta dele).
    /// </summary>
    [Fact]
    public async Task ThePcOfAnotherAccount_Is404OnEveryRoute_AndNothingReachesAnyAgent()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var own = await ConnectAsync(app, app.Agent, Everything);
        var (theirs, slug, guest) = await PcControlTests.GuestWithOwnPcAsync(app, "Alice");
        await using var guestAgent = theirs;
        Guid guestPc;
        await using (var db = app.App.Db())
        {
            guestPc = await db.Agents.Where(a => a.Slug == slug).Select(a => a.Id).SingleAsync(Ct);
        }

        await PcControlTests.AnnounceAppAsync(app, own);
        var (session, _) = await OpenAsync(app, own, app.Agent);
        var routes = app.App.Services.GetServices<EndpointDataSource>().SelectMany(source => source.Endpoints).OfType<RouteEndpoint>()
            .Where(route => ("/" + route.RoutePattern.RawText!.TrimStart('/')).StartsWith("/api/v1/pc/", StringComparison.Ordinal))
            // Accepting a link names no PC: the secret does (PcShareLinkTests).
            .Where(route => !route.RoutePattern.RawText!.EndsWith("/share-links/accept", StringComparison.Ordinal))
            .SelectMany(route => route.Metadata.GetMetadata<HttpMethodMetadata>()!.HttpMethods.Select(method => (method, route.RoutePattern.RawText!)))
            .Distinct()
            .ToList();
        routes.Select(route => route.Item2).Should().Contain(["/api/v1/pc/status", "/api/v1/pc/power", "/api/v1/pc/rtc/offer"]);

        var bodies = new HashSet<string>();
        foreach (var (method, pattern) in routes)
        {
            var path = pattern.Replace("{sessionId:guid}", session.ToString(), StringComparison.Ordinal)
                .Replace("{appId}", "navegador", StringComparison.Ordinal)
                .Replace("{id:guid}", guestPc.ToString(), StringComparison.Ordinal)
                .Replace("{linkId:guid}", Guid.NewGuid().ToString(), StringComparison.Ordinal)
                .Replace("{userId:guid}", guest.UserId.ToString(), StringComparison.Ordinal);
            path.Should().NotContain("{", "a rota nova precisa de um valor de verdade aqui");

            using var response = await Within(app.App.SendAsync(
                new HttpMethod(method), $"{path}?pcId={guestPc}", method == "GET" ? null : new { }, app.Login.AccessToken));

            response.StatusCode.Should().Be(HttpStatusCode.NotFound, $"{method} {pattern} precisa conferir de quem é o PC");
            bodies.Add(await BodyOfAsync(response));
        }

        bodies.Should().ContainSingle("a recusa não diz nada sobre o PC");
        await ExpectNothingArrivedAsync(app, own, app.Agent);
        var press = PostAsync(app, "key", new { key = "ENTER" }, token: guest.Login.AccessToken);
        (await AnswerAsync(guestAgent)).GetProperty("body").GetProperty("key").GetString().Should().Be("ENTER");
        using var pressed = await Within(press);
        pressed.StatusCode.Should().Be(HttpStatusCode.NoContent);
    }

    [Fact]
    public async Task AnUnknownRevokedMalformedOrRepeatedPc_GetsTheSame404_AndNothingIsSent()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var gone = await app.PairAnotherAsync("PC removido");
        await using var own = await ConnectAsync(app, app.Agent, Everything);
        await using var removed = await ConnectAsync(app, gone, Everything);
        (await StatusAsync(app, Naming(gone))).GetProperty("agentId").GetGuid().Should().Be(gone.Id);
        using (var revoke = await app.App.RevokeRawAsync(app.Login, gone.Id, "teste"))
        {
            revoke.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        var bodies = new HashSet<string>();
        foreach (var query in new[]
        {
            Naming(gone), $"?pcId={Guid.NewGuid()}", $"?pcId={Guid.Empty}", "?pcId=", "?pcId=abc", $"?pcId={app.Agent.Slug}",
            $"?pcId={app.Agent.Id}&pcId={app.Agent.Id}", $"?pcId={app.Agent.Id}&PCID={gone.Id}",
        })
        {
            using var key = await Within(PostAsync(app, "key", new { key = "ENTER" }, query));
            using var offer = await Within(PostAsync(app, "rtc/offer", new { sdp = FakeSdp }, query));

            key.StatusCode.Should().Be(HttpStatusCode.NotFound, query);
            offer.StatusCode.Should().Be(HttpStatusCode.NotFound, query);
            bodies.Add(await BodyOfAsync(key));
            bodies.Add(await BodyOfAsync(offer));
        }

        bodies.Should().ContainSingle();
        await ExpectNothingArrivedAsync(app, own, app.Agent);
    }

    [Fact]
    public async Task ANamedPcThatIsOffline_Answers503_AndTheOtherOneReceivesNothing()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var newer = await app.PairAnotherAsync("Segundo PC");
        await using var first = await ConnectAsync(app, app.Agent, Everything);
        await (await ConnectAsync(app, newer, Everything)).DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(newer.Slug)?.Connected == false, "queda registrada");
        await PcControlTests.ConfirmPcPowerAsync(app, "SHUTDOWN");

        foreach (var (path, body) in new (string, object)[]
        {
            ("key", new { key = "ENTER" }), ("pointer", new { dx = 1, dy = 1 }), ("click", new { button = "LEFT" }),
            ("power", new { action = "SHUTDOWN", confirm = true }), ("rtc/offer", new { sdp = FakeSdp }),
        })
        {
            using var response = await Within(PostAsync(app, path, body, Naming(newer)));
            response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable, path);
        }

        var status = await StatusAsync(app, Naming(newer));
        status.GetProperty("available").GetBoolean().Should().BeTrue();
        status.GetProperty("online").GetBoolean().Should().BeFalse();
        status.GetProperty("agentId").GetGuid().Should().Be(newer.Id);
        await ExpectNothingArrivedAsync(app, first, app.Agent);
    }

    [Fact]
    public async Task ANamedPcWithTheControlOff_AnswersUnavailable_AndTheOtherOneReceivesNothing()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var newer = await app.PairAnotherAsync("Segundo PC");
        await using var first = await ConnectAsync(app, app.Agent, Everything);
        await using var second = await ConnectAsync(app, newer, "transport.keepalive.v1", "tv.remote");

        using var key = await Within(PostAsync(app, "key", new { key = "ENTER" }, Naming(newer)));
        using var offer = await Within(PostAsync(app, "rtc/offer", new { sdp = FakeSdp }, Naming(newer)));

        await ExpectProblemAsync(key, HttpStatusCode.Conflict, "pc-unavailable");
        await ExpectProblemAsync(offer, HttpStatusCode.Conflict, "pc-unavailable");
        var status = await StatusAsync(app, Naming(newer));
        status.GetProperty("available").GetBoolean().Should().BeFalse();
        var other = status.GetProperty("pcs").EnumerateArray().Should().ContainSingle("o app ainda pode trocar para o que está ligado").Subject;
        other.GetProperty("agentId").GetGuid().Should().Be(app.Agent.Id);
        other.GetProperty("current").GetBoolean().Should().BeFalse();
        await ExpectNothingArrivedAsync(app, first, app.Agent);
    }

    [Fact]
    public async Task AShutdownOfTheNamedPc_AsksForTheConfirmation_AndItsCancelAndHistoryAreOfThatPc()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var newer = await app.PairAnotherAsync("Segundo PC");
        // O mais antigo não confere a contagem: um cancelamento às cegas nele é o que não pode acontecer.
        await using var first = await ConnectAsync(app, app.Agent, "transport.keepalive.v1", Control);
        await using var second = await ConnectAsync(app, newer, Everything);

        using (var unconfirmed = await Within(PostAsync(app, "power", new { action = "SHUTDOWN", confirm = true }, Naming(newer))))
        {
            await ExpectProblemAsync(unconfirmed, HttpStatusCode.Forbidden, "step-up-required");
        }

        await PcControlTests.ConfirmPcPowerAsync(app, "SHUTDOWN");
        var shutdown = PostAsync(app, "power", new { action = "SHUTDOWN", confirm = true }, Naming(newer));
        var scheduled = await AnswerAsync(second);
        using (var response = await Within(shutdown))
        {
            response.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        var countdownId = scheduled.GetProperty("id").GetGuid();
        using (var wrongPc = await Within(PostAsync(app, "power", new { action = "CANCEL_SHUTDOWN", countdownId }, Naming(app.Agent))))
        {
            await ExpectProblemAsync(wrongPc, HttpStatusCode.Conflict, "pc-power-countdown-gone");
        }

        var cancel = PostAsync(app, "power", new { action = "CANCEL_SHUTDOWN", countdownId }, Naming(newer));
        var cancelled = await AnswerAsync(second);
        using (var response = await Within(cancel))
        {
            response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        cancelled.GetProperty("body").GetProperty("countdownId").GetGuid().Should().Be(countdownId);
        await using var db = app.App.Db();
        var history = await db.PairingAudit.Where(a => a.Event.StartsWith("pc_")).Select(a => new { a.Event, a.AgentId }).ToListAsync(Ct);
        history.Select(line => line.Event).Should().BeEquivalentTo("pc_shutdown", "pc_shutdown_cancelled");
        history.Should().OnlyContain(line => line.AgentId == newer.Id);
        await ExpectNothingArrivedAsync(app, first, app.Agent);
    }

    [Fact]
    public async Task TwoPhonesOnTwoPcs_KeepTheirOwnChannels_AndTheSecondPcKeepsItsOwnWhenItReconciles()
    {
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions { PcScreen = true });
        var newer = await app.PairAnotherAsync("Segundo PC");
        await using var first = await ConnectAsync(app, app.Agent, Everything);
        await using var second = await ConnectAsync(app, newer, Everything);
        var otherPhone = (await app.App.LoginAsync()).AccessToken;

        var (control, offer) = await OpenAsync(app, second, newer);
        var (screen, _) = await OpenAsync(app, second, newer, parent: control);
        var (otherControl, _) = await OpenAsync(app, first, app.Agent, token: otherPhone);
        await OpenAsync(app, first, app.Agent, parent: otherControl, token: otherPhone);

        // O segundo PC reconecta com o canal aberto: o canal é dele, mesmo que sem nome a conta use o primeiro.
        await second.SendTextAsync(second.Envelope(Reconcile, new JsonObject
        {
            ["sessions"] = new JsonArray(new JsonObject
            {
                ["sessionId"] = control,
                ["ticket"] = offer.GetProperty("body").GetProperty("ticket").GetString(),
            }),
        }));
        var confirmed = (await Within(second.ReceiveAsync()))!.Value;
        confirmed.GetProperty("type").GetString().Should().Be("pc.rtc.reconciled.v1");
        confirmed.GetProperty("body").GetProperty("sessionIds").EnumerateArray().Select(id => id.GetGuid()).Should().Equal(control);

        // A tela de um PC não abre sobre o canal do outro, e nomear o outro PC não mexe no canal.
        using (var crossed = await Within(PostAsync(
            app, "rtc/offer", new { sdp = FakeSdp, scopes = ScreenScopes, parentSessionId = control }, Naming(app.Agent))))
        {
            await ExpectProblemAsync(crossed, HttpStatusCode.Forbidden, "pc-direct-forbidden");
        }

        foreach (var (path, body) in new (string, object?)[]
        {
            ($"rtc/{control}/candidates", new { candidate = "candidate:1 1 udp 1 192.168.0.9 5000 typ host" }),
            ($"rtc/{control}/usage", new { totalSeconds = 1 }), ($"rtc/{control}/close", null), ($"rtc/{screen}/close", null),
        })
        {
            using var wrongPc = await Within(PostAsync(app, path, body, Naming(app.Agent)));
            wrongPc.StatusCode.Should().Be(HttpStatusCode.NotFound, path);
        }

        await ExpectNothingArrivedAsync(app, first, app.Agent);
        using var closed = await Within(PostAsync(app, $"rtc/{control}/close", null, Naming(newer)));
        closed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        var told = (await Within(second.ReceiveAsync()))!.Value;
        told.GetProperty("type").GetString().Should().Be("pc.rtc.close.v1");
        told.GetProperty("body").GetProperty("sessionId").GetGuid().Should().Be(control);
        await ExpectNothingArrivedAsync(app, first, app.Agent);
    }

    /// <summary>Sem nome, o estado, a lista do cabeçalho e os comandos usam o PC da rede de quem pede; a ordem da lista não muda.</summary>
    [Fact]
    public async Task WithoutAName_ThePcOnTheNetworkOfThePhoneAnswers_InTheStatusAndInTheCommands()
    {
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions { ForwardedHeaders = true });
        var newer = await app.PairAnotherAsync("Segundo PC");
        await using var first = await ConnectFromAsync(app, app.Agent, WorkIp, Everything);
        await using var second = await ConnectFromAsync(app, newer, HomeIp, Everything);
        await second.SendTextAsync(second.Envelope("pc.apps.v1", new JsonObject
        {
            ["apps"] = new JsonArray(new JsonObject { ["id"] = "navegador", ["label"] = "Navegador" }),
            ["at"] = "2026-11-01T14:00:00Z",
        }));
        await TransportApp.WaitUntilAsync(
            async () => (await StatusAsync(app, Naming(newer))).GetProperty("apps").GetArrayLength() == 1, "favoritos do segundo PC");

        foreach (var (query, ip, agent, pc) in new[]
        {
            (string.Empty, HomeIp, second, newer), (string.Empty, WorkIp, first, app.Agent),
            (string.Empty, "192.0.2.55", first, app.Agent), (Naming(app.Agent), HomeIp, first, app.Agent),
        })
        {
            using var response = await SendFromAsync(app, HttpMethod.Get, $"status{query}", null, ip);
            var text = await response.Content.ReadAsStringAsync(Ct);
            text.Should().NotContain(HomeIp).And.NotContain(WorkIp);
            var status = await DevicesApp.JsonAsync(response);
            status.GetProperty("agentId").GetGuid().Should().Be(pc.Id);
            status.GetProperty("pcs").EnumerateArray()
                .Select(item => (item.GetProperty("agentId").GetGuid(), item.GetProperty("current").GetBoolean()))
                .Should().Equal((app.Agent.Id, pc.Id == app.Agent.Id), (newer.Id, pc.Id == newer.Id));

            var press = SendFromAsync(app, HttpMethod.Post, $"key{query}", new { key = "ENTER" }, ip);
            (await AnswerAsync(agent)).GetProperty("target").GetString().Should().Be($"agent:{pc.Slug}");
            using var pressed = await Within(press);
            pressed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        var launch = SendFromAsync(app, HttpMethod.Post, "apps/navegador/launch", null, HomeIp);
        (await AnswerAsync(second)).GetProperty("type").GetString().Should().Be("pc.app.launch.v1");
        using var launched = await Within(launch);
        launched.StatusCode.Should().Be(HttpStatusCode.NoContent);
    }

    /// <summary>O celular sai do Wi-Fi com o canal aberto: a tela abre, segue por mais um período e os comandos vão ao PC do canal.</summary>
    [Fact]
    public async Task AnOpenChannelStaysOnItsPc_WhenThePhoneMovesToTheNetworkOfTheOtherOne()
    {
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions { PcScreen = true, ForwardedHeaders = true });
        var newer = await app.PairAnotherAsync("Segundo PC");
        await using var first = await ConnectFromAsync(app, app.Agent, WorkIp, Everything);
        await using var second = await ConnectFromAsync(app, newer, HomeIp, Everything);

        async Task<JsonElement> PostToSecondAsync(string path, object body, string ip)
        {
            var posting = SendFromAsync(app, HttpMethod.Post, path, body, ip);
            await AnswerAsync(second);
            using var response = await Within(posting);
            response.StatusCode.Should().Be(HttpStatusCode.OK, path);
            return await DevicesApp.JsonAsync(response);
        }

        var control = (await PostToSecondAsync("rtc/offer", new { sdp = FakeSdp }, HomeIp)).GetProperty("sessionId").GetGuid();
        var screen = (await PostToSecondAsync(
            "rtc/offer", new { sdp = FakeSdp, scopes = ScreenScopes, parentSessionId = control }, WorkIp)).GetProperty("sessionId").GetGuid();
        await PostToSecondAsync($"rtc/{screen}/extend", new { parentSessionId = control }, WorkIp);

        await ExpectNothingArrivedAsync(app, first, app.Agent);
    }
}
