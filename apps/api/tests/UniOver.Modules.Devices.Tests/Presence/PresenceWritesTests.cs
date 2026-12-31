using System.Text;
using System.Text.Json.Nodes;
using System.Threading.Channels;
using AwesomeAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.AgentProtocol;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Adapters;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.Presence;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Ports;
using UniOver.SharedKernel;

namespace UniOver.Modules.Devices.Tests.Presence;

/// <summary>
/// O banco do plano gratuito dorme sem consulta: um agente conectado dia e noite não pode gerar escrita a cada batimento.
/// Toda escrita do resumo de presença começa abrindo um escopo (para o <c>DbContext</c>), então contar escopos é contar idas ao banco.
/// </summary>
public sealed class PresenceWritesTests
{
    private const string Slug = "pc-casa";
    private static readonly DateTimeOffset Start = new(2026, 11, 10, 12, 0, 0, TimeSpan.Zero);

    private sealed class FixedClock(DateTimeOffset now) : IClock
    {
        public DateTimeOffset UtcNow { get; } = now;
    }

    private sealed class CountingScopes(IServiceScopeFactory inner) : IServiceScopeFactory
    {
        private int _created;

        public int Created => Volatile.Read(ref _created);

        public IServiceScope CreateScope()
        {
            Interlocked.Increment(ref _created);
            return inner.CreateScope();
        }
    }

    private sealed class ScriptedSession : IAgentSession
    {
        private readonly Channel<byte[]> _frames = Channel.CreateUnbounded<byte[]>();

        public string AgentId => Slug;

        public void Push(string json) => _frames.Writer.TryWrite(Encoding.UTF8.GetBytes(json));

        public void EndOfStream() => _frames.Writer.TryComplete();

        public async ValueTask<byte[]?> ReceiveAsync(CancellationToken cancellationToken) =>
            await _frames.Reader.WaitToReadAsync(cancellationToken) ? await _frames.Reader.ReadAsync(cancellationToken) : null;

        public ValueTask<bool> SendAsync(ReadOnlyMemory<byte> envelope, CancellationToken cancellationToken) => ValueTask.FromResult(true);

        public Task CloseAsync(AgentCloseReason reason, CancellationToken cancellationToken)
        {
            _frames.Writer.TryComplete();
            return Task.CompletedTask;
        }

        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }

    private static string Envelope(string type, JsonObject body) =>
        new JsonObject
        {
            ["v"] = 1,
            ["id"] = Guid.CreateVersion7().ToString(),
            ["type"] = type,
            ["source"] = $"agent:{Slug}",
            ["target"] = "api",
            ["ts"] = "2026-11-10T12:00:00Z",
            ["correlationId"] = null,
            ["body"] = body,
        }.ToJsonString();

    private static string Hello() => Envelope("agent.hello.v1", new JsonObject
    {
        ["agentVersion"] = "2.0.0",
        ["capabilities"] = new JsonArray(JsonValue.Create("transport.keepalive.v1")),
    });

    private static string HelloWithUptime(long uptimeSeconds) => Envelope("agent.hello.v1", new JsonObject
    {
        ["agentVersion"] = "2.0.0",
        ["capabilities"] = new JsonArray(JsonValue.Create("transport.keepalive.v1")),
        ["os"] = "Windows 11 (10.0.26200)",
        ["uptimeSeconds"] = uptimeSeconds,
    });

    private static string KeepAlive(int? loopLagMs = null)
    {
        var body = new JsonObject();
        if (loopLagMs is not null)
        {
            body["loopLagMs"] = loopLagMs;
        }

        return Envelope("agent.keepalive.v1", body);
    }

    [Fact]
    public async Task HeartbeatsOfAConnectedAgent_NeverReachTheDatabase()
    {
        var time = new FakeTimeProvider(Start);
        var options = Options.Create(new DevicesTransportOptions());
        var presence = new InMemoryPresenceStore(time, options);
        var connections = new AgentConnections(presence, new SseBroadcaster<PresenceUpdate>(new SseStreamOptions()), null, time, options);
        var scopes = new CountingScopes(new ServiceCollection().BuildServiceProvider().GetRequiredService<IServiceScopeFactory>());
        var validator = new AgentEnvelopeValidator();
        var hub = new AgentHub(
            validator,
            new OutboundEnvelopeFactory(validator, new FixedClock(Start)),
            connections,
            new AgentPresencePersistence(scopes, NullLogger<AgentPresencePersistence>.Instance),
            new ReplyCorrelator(),
            new InMemoryAgentLogReports(time),
            scopes,
            options,
            time,
            NullLogger<AgentHub>.Instance);
        var session = new ScriptedSession();
        var run = hub.RunSessionAsync(session, CancellationToken.None);

        session.Push(Hello());
        await WaitUntil(() => presence.Get(Slug)?.AgentVersion == "2.0.0", "hello aceito");
        // Os quadros andam em ordem: quando o primeiro batimento é visto, o resumo do hello já foi tratado.
        time.Advance(TimeSpan.FromSeconds(1));
        session.Push(KeepAlive());
        await WaitUntil(() => presence.Get(Slug)?.LastMessageAt == Start.AddSeconds(1), "primeiro batimento");
        var afterHello = scopes.Created;
        afterHello.Should().BeGreaterThan(0, "conectar e o hello novo gravam o resumo: é o que o banco precisa saber");

        for (var minute = 1; minute <= 10; minute++)
        {
            time.Advance(TimeSpan.FromMinutes(1));
            session.Push(KeepAlive());
            var expected = Start.AddSeconds(1).AddMinutes(minute);
            await WaitUntil(() => presence.Get(Slug)?.LastMessageAt == expected, $"batimento do minuto {minute}");
        }

        scopes.Created.Should().Be(afterHello, "dez minutos de batimento: o 'visto agora' fica na memória, o banco dorme");
        presence.Get(Slug)!.LastMessageAt.Should().Be(Start.AddSeconds(1).AddMinutes(10), "a presença em memória segue viva para a tela");

        session.EndOfStream();
        await run;
        scopes.Created.Should().BeGreaterThan(afterHello, "desconectar grava o último sinal");
    }

    [Fact]
    public async Task HeartbeatInterval_AndLoopLag_StayOnlyInConnectionMemory()
    {
        var time = new FakeTimeProvider(Start);
        var options = Options.Create(new DevicesTransportOptions());
        var presence = new InMemoryPresenceStore(time, options);
        var connections = new AgentConnections(presence, new SseBroadcaster<PresenceUpdate>(new SseStreamOptions()), null, time, options);
        var scopes = new CountingScopes(new ServiceCollection().BuildServiceProvider().GetRequiredService<IServiceScopeFactory>());
        var validator = new AgentEnvelopeValidator();
        var parity = new AgentParity(time);
        var hub = new AgentHub(
            validator,
            new OutboundEnvelopeFactory(validator, new FixedClock(Start)),
            connections,
            new AgentPresencePersistence(scopes, NullLogger<AgentPresencePersistence>.Instance),
            new ReplyCorrelator(),
            new InMemoryAgentLogReports(time),
            scopes,
            options,
            time,
            NullLogger<AgentHub>.Instance,
            agentParity: parity);
        var session = new ScriptedSession();
        var run = hub.RunSessionAsync(session, CancellationToken.None);

        session.Push(Hello());
        await WaitUntil(() => presence.Get(Slug)?.AgentVersion == "2.0.0", "hello aceito");
        session.Push(KeepAlive());
        await WaitUntil(() => connections.LastKeepalive(Slug) is not null, "batimento de um agente anterior, sem o campo");
        connections.LastKeepalive(Slug)!.Should().Be(new AgentKeepaliveSample(Start, null, null));
        var createdAfterHello = scopes.Created;

        time.Advance(TimeSpan.FromSeconds(5));
        session.Push(KeepAlive(37));
        await WaitUntil(() => connections.LastKeepalive(Slug)?.LoopLagMs == 37, "atraso do laço");

        connections.LastKeepalive(Slug).Should().Be(new AgentKeepaliveSample(Start.AddSeconds(5), TimeSpan.FromSeconds(5), 37));
        scopes.Created.Should().Be(createdAfterHello, "o batimento, com ou sem o atraso do laço, nunca chega ao banco");

        // O "atraso no PC" da paridade sai do batimento guardado: com amostras bastantes, tem valor.
        foreach (var lag in new[] { 12, 9, 41, 7 })
        {
            time.Advance(TimeSpan.FromSeconds(5));
            session.Push(KeepAlive(lag));
        }

        await WaitUntil(() => parity.Of(Slug).LoopLagSamples == 5, "cinco batimentos com o atraso do laço");
        parity.Of(Slug).LoopLagP99Ms.Should().Be(41);
        session.EndOfStream();
        await run;
        connections.LastKeepalive(Slug).Should().BeNull("a sessão acabou: o que ela contou não vale para a próxima");
    }

    [Fact]
    public async Task EachHello_RefreshesTheBootTimeInMemory_FromTheApiClock()
    {
        var time = new FakeTimeProvider(Start);
        var options = Options.Create(new DevicesTransportOptions());
        var presence = new InMemoryPresenceStore(time, options);
        var connections = new AgentConnections(presence, new SseBroadcaster<PresenceUpdate>(new SseStreamOptions()), null, time, options);
        var scopes = new CountingScopes(new ServiceCollection().BuildServiceProvider().GetRequiredService<IServiceScopeFactory>());
        var validator = new AgentEnvelopeValidator();
        var hub = new AgentHub(
            validator,
            new OutboundEnvelopeFactory(validator, new FixedClock(Start)),
            connections,
            new AgentPresencePersistence(scopes, NullLogger<AgentPresencePersistence>.Instance),
            new ReplyCorrelator(),
            new InMemoryAgentLogReports(time),
            scopes,
            options,
            time,
            NullLogger<AgentHub>.Instance);
        var session = new ScriptedSession();
        var run = hub.RunSessionAsync(session, CancellationToken.None);

        session.Push(HelloWithUptime(90));
        await WaitUntil(() => presence.Get(Slug)?.Host?.BootedAt is not null, "primeiro hello com o tempo ligado");
        presence.Get(Slug)!.Host!.BootedAt.Should().Be(Start.AddSeconds(-90), "ligado desde = recebido pela API menos o tempo ligado");

        // O hello de 5 em 5 minutos: o tempo ligado andou um segundo a mais que o relógio da API (arredondamento).
        time.Advance(TimeSpan.FromMinutes(5));
        var at = time.GetUtcNow();
        session.Push(HelloWithUptime(90 + 1 + 300));
        // LastMessageAt muda antes do Host (o quadro é marcado e só depois o hello é lido): espera o valor conferido.
        await WaitUntil(() => presence.Get(Slug)?.Host?.BootedAt == Start.AddSeconds(-91), "hello periódico");

        presence.Get(Slug)!.LastMessageAt.Should().Be(at);
        presence.Get(Slug)!.Host!.Os.Should().Be("Windows 11 (10.0.26200)");

        session.EndOfStream();
        await run;
    }

    [Fact]
    public void TheBootTime_UsesTheApiClockWithoutMilliseconds_AndIsOptional()
    {
        var receivedAt = new DateTimeOffset(2026, 12, 4, 6, 30, 15, 750, TimeSpan.Zero);
        using var withUptime = System.Text.Json.JsonDocument.Parse("""{"os":"Windows 11","uptimeSeconds":3600}""");
        using var onlyUptime = System.Text.Json.JsonDocument.Parse("""{"uptimeSeconds":0}""");
        using var withoutUptime = System.Text.Json.JsonDocument.Parse("""{"os":"Windows 11"}""");

        AgentHub.ReadHost(withUptime.RootElement, receivedAt)!.BootedAt
            .Should().Be(new DateTimeOffset(2026, 12, 4, 5, 30, 15, TimeSpan.Zero));
        AgentHub.ReadHost(onlyUptime.RootElement, receivedAt)!.BootedAt
            .Should().Be(new DateTimeOffset(2026, 12, 4, 6, 30, 15, TimeSpan.Zero), "acabou de ligar ainda é um dado");
        AgentHub.ReadHost(withoutUptime.RootElement, receivedAt)!.BootedAt.Should().BeNull("o agente anterior não manda o campo");
    }

    [Theory]
    [InlineData("""{"startupProtector":"none"}""", "none")]
    [InlineData("""{"startupProtector":"pin"}""", "pin")]
    [InlineData("""{"startupProtector":"password"}""", "password")]
    [InlineData("""{"startupProtector":"usb"}""", "usb")]
    [InlineData("""{"startupProtector":"unknown"}""", "unknown")]
    [InlineData("""{"os":"Windows 11"}""", "unknown")]
    public void TheStartupProtector_ComesFromTheHello_AndIsUnknownWhenAnOlderAgentOmitsIt(string body, string expected)
    {
        using var hello = System.Text.Json.JsonDocument.Parse(body);

        AgentHub.ReadHost(hello.RootElement, Start)!.StartupProtector.Should().Be(expected);
    }

    [Fact]
    public void ThePersistedSummary_NeverCarriesTheStartupProtector()
    {
        AgentPresencePersistence.Persistable(new AgentHostInfo("Windows 11", null, null, StartupProtector: "pin"))
            .Should().Be(new AgentHostInfo("Windows 11", null, null), "the first hello of each connection goes without it, and each change would be a write");
        AgentPresencePersistence.Persistable(new AgentHostInfo(null, null, null, StartupProtector: "pin")).Should().BeNull();
    }

    [Fact]
    public void ThePersistedSummary_NeverCarriesTheBootTime()
    {
        var bootedAt = new DateTimeOffset(2026, 12, 4, 5, 30, 15, TimeSpan.Zero);

        AgentPresencePersistence.Persistable(new AgentHostInfo("Windows 11", null, null, BootedAt: bootedAt))
            .Should().Be(new AgentHostInfo("Windows 11", null, null));
        AgentPresencePersistence.Persistable(new AgentHostInfo(null, null, null, BootedAt: bootedAt))
            .Should().BeNull("sem mais nada, é o mesmo que um hello sem computador");
        AgentPresencePersistence.Persistable(null).Should().BeNull();
    }

    [Theory]
    [InlineData("""{}""", null)]
    [InlineData("""{"loopLagMs":37}""", 37)]
    [InlineData("""{"loopLagMs":1.5}""", null)]
    [InlineData("""{"loopLagMs":99999999999}""", null)]
    [InlineData("""{"loopLagMs":"37"}""", null)]
    public void TheLoopLagIsRead_WithoutEverThrowing(string body, int? expected)
    {
        using var document = System.Text.Json.JsonDocument.Parse(body);
        AgentHub.ReadLoopLag(document.RootElement).Should().Be(expected);
    }

    private static async Task WaitUntil(Func<bool> condition, string what)
    {
        for (var i = 0; i < 500; i++)
        {
            if (condition())
            {
                return;
            }

            await Task.Delay(10, TestContext.Current.CancellationToken);
        }

        throw new TimeoutException($"Esperava: {what}.");
    }
}
