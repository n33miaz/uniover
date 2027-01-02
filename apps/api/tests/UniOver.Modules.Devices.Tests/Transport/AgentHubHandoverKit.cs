using System.Diagnostics;
using System.Text;
using System.Text.Json.Nodes;
using System.Threading.Channels;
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

namespace UniOver.Modules.Devices.Tests.Transport;

/// <summary>Montagem comum dos testes da passagem: relógio, sessão roteirizada, núcleo e quadros do agente.</summary>
internal static class AgentHubHandoverKit
{
    internal const string Slug = "pc-casa";
    internal static readonly DateTimeOffset Start = new(2026, 11, 10, 12, 0, 0, TimeSpan.Zero);
    internal static readonly TimeSpan HelloWait = TimeSpan.FromSeconds(7);

    internal sealed class FixedClock(DateTimeOffset now) : IClock
    {
        public DateTimeOffset UtcNow { get; } = now;
    }

    /// <summary>Sessão roteirizada: o teste empurra quadros e vê como o núcleo a fechou.</summary>
    internal sealed class ScriptedSession(bool completeOnClose = true, bool candidate = false, bool sends = true) : IAgentSession
    {
        private readonly Channel<byte[]> _frames = Channel.CreateUnbounded<byte[]>();
        private readonly List<AgentCloseReason> _closed = [];

        public string AgentId => Slug;

        public bool IsHandoverCandidate => candidate;

        /// <summary>Os fechamentos pedidos pelo núcleo, sem o <c>Normal</c> da limpeza final da própria sessão.</summary>
        public IReadOnlyList<AgentCloseReason> Closed
        {
            get
            {
                lock (_closed)
                {
                    return [.. _closed.Where(reason => reason != AgentCloseReason.Normal)];
                }
            }
        }

        public void Push(string json) => _frames.Writer.TryWrite(Encoding.UTF8.GetBytes(json));

        public void EndOfStream() => _frames.Writer.TryComplete();

        public async ValueTask<byte[]?> ReceiveAsync(CancellationToken cancellationToken) =>
            await _frames.Reader.WaitToReadAsync(cancellationToken) ? await _frames.Reader.ReadAsync(cancellationToken) : null;

        /// <summary>O que o núcleo mandou a esta sessão (o JSON dos envelopes), na ordem.</summary>
        public List<string> Sent { get; } = [];

        public ValueTask<bool> SendAsync(ReadOnlyMemory<byte> envelope, CancellationToken cancellationToken)
        {
            if (!sends)
            {
                return ValueTask.FromResult(false);
            }

            lock (Sent)
            {
                Sent.Add(Encoding.UTF8.GetString(envelope.Span));
            }

            return ValueTask.FromResult(true);
        }

        public Task CloseAsync(AgentCloseReason reason, CancellationToken cancellationToken)
        {
            lock (_closed)
            {
                _closed.Add(reason);
            }

            if (completeOnClose)
            {
                _frames.Writer.TryComplete();
            }

            return Task.CompletedTask;
        }

        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }

    internal sealed class Rig
    {
        public Rig(bool handoverEnabled = true, IAgentPresenceListener[]? listeners = null, params IAgentMessageHandler[] handlers)
        {
            Time = new FakeTimeProvider(Start);
            Correlator = new ReplyCorrelator();
            LogReports = new InMemoryAgentLogReports(Time);
            var options = Options.Create(new DevicesTransportOptions { HandoverHelloWaitSeconds = (int)HelloWait.TotalSeconds });
            Presence = new InMemoryPresenceStore(Time, options);
            Connections = new AgentConnections(Presence, new SseBroadcaster<PresenceUpdate>(new SseStreamOptions()), listeners, Time, options);
            var services = new ServiceCollection();
            foreach (var handler in handlers)
            {
                services.AddSingleton(handler);
            }

            var scopes = services.BuildServiceProvider().GetRequiredService<IServiceScopeFactory>();
            var validator = new AgentEnvelopeValidator();
            Hub = new AgentHub(
                validator,
                new OutboundEnvelopeFactory(validator, new FixedClock(Start)),
                Connections,
                new AgentPresencePersistence(scopes, NullLogger<AgentPresencePersistence>.Instance),
                Correlator,
                LogReports,
                scopes,
                options,
                Time,
                NullLogger<AgentHub>.Instance,
                handoverEnabled);
        }

        public FakeTimeProvider Time { get; }

        public ReplyCorrelator Correlator { get; }

        public InMemoryAgentLogReports LogReports { get; }

        public InMemoryPresenceStore Presence { get; }

        public AgentConnections Connections { get; }

        public AgentHub Hub { get; }

        public Task Run(ScriptedSession session) => Hub.RunSessionAsync(session, CancellationToken.None);

        public bool Connected => Presence.Get(Slug)!.Connected;
    }

    internal static string Envelope(string type, JsonObject body, Guid? correlationId = null) =>
        new JsonObject
        {
            ["v"] = 1,
            ["id"] = Guid.CreateVersion7().ToString(),
            ["type"] = type,
            ["source"] = $"agent:{Slug}",
            ["target"] = "api",
            ["ts"] = "2026-11-10T12:00:00Z",
            ["correlationId"] = correlationId?.ToString(),
            ["body"] = body,
        }.ToJsonString();

    internal const string HandoverCapability = "agent.handover.v1";

    internal static string Hello(bool? handover, params string[] capabilities)
    {
        var body = new JsonObject
        {
            ["agentVersion"] = "2.0.0",
            ["capabilities"] = new JsonArray([.. capabilities.Select(c => (JsonNode)JsonValue.Create(c)!)]),
        };
        if (handover is { } flag)
        {
            body["instanceId"] = Guid.CreateVersion7().ToString();
            body["handover"] = flag;
        }

        return Envelope("agent.hello.v1", body);
    }

    /// <summary>Hello que pede a passagem; <paramref name="instanceId"/> nulo = sem o campo.</summary>
    internal static string HandoverHello(string? instanceId, string? swapFrom = null)
    {
        var body = new JsonObject
        {
            ["agentVersion"] = "2.0.0",
            ["capabilities"] = new JsonArray(),
            ["handover"] = true,
        };
        if (instanceId is not null)
        {
            body["instanceId"] = instanceId;
        }

        if (swapFrom is not null)
        {
            body["swapFrom"] = swapFrom;
        }

        return Envelope("agent.hello.v1", body);
    }

    internal static string KeepAlive() => Envelope("agent.keepalive.v1", []);

    internal static async Task WaitUntil(Func<bool> condition, string what)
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

    internal static string CommandResult(Guid commandId) =>
        new JsonObject
        {
            ["v"] = 1,
            ["id"] = Guid.CreateVersion7().ToString(),
            ["type"] = "command.result.v1",
            ["source"] = $"agent:{Slug}",
            ["target"] = "api",
            ["ts"] = "2026-11-10T12:00:00Z",
            ["correlationId"] = commandId.ToString(),
            ["body"] = new JsonObject { ["ok"] = true },
        }.ToJsonString();

    /// <summary>Avança o relógio de mentira em passos curtos (o que espera pelo correlator confere a cada 50 ms) até <paramref name="done"/>.</summary>
    internal static async Task AdvanceUntil(Rig rig, Task done)
    {
        // O limite é de tempo real, não de passos: num executor de 2 núcleos, com as outras classes de teste em paralelo, 400 passos
        // de 5 ms (2 s) acabavam antes de o núcleo chegar a esperar pelo prazo, e a antiga não era fechada a tempo.
        var limit = Stopwatch.StartNew();
        while (!done.IsCompleted && limit.Elapsed < TimeSpan.FromSeconds(30))
        {
            rig.Time.Advance(TimeSpan.FromMilliseconds(50));
            await Task.Delay(5, TestContext.Current.CancellationToken);
        }
    }

    /// <summary>
    /// Conecta a antiga (já a atual) e, em seguida, abre a conexão nova (candidata ou comum); devolve as duas rodando no núcleo.
    /// A antiga declara <c>agent.handover.v1</c> no <c>hello</c> (é o que faz a API fechá-la com o 4410), salvo se <paramref name="oldKnowsHandover"/> for falso.
    /// </summary>
    internal static async Task<(ScriptedSession Old, Task OldRun, ScriptedSession New, Task NewRun)> ConnectAsync(
        Rig rig, bool candidate, bool oldCompletesOnClose = true, bool oldKnowsHandover = true, bool newSends = true)
    {
        var old = new ScriptedSession(oldCompletesOnClose);
        var oldRun = rig.Run(old);
        await WaitUntil(() => rig.Connections.IsCurrent(old), "a antiga ser a atual");
        old.Push(oldKnowsHandover ? Hello(handover: null, HandoverCapability) : Hello(handover: null));
        await WaitUntil(
            () => rig.Presence.Get(Slug)!.Capabilities.Contains(HandoverCapability) == oldKnowsHandover
                && rig.Presence.Get(Slug)!.AgentVersion == "2.0.0",
            "o hello da antiga");

        var fresh = new ScriptedSession(candidate: candidate, sends: newSends);
        var freshRun = rig.Run(fresh);
        if (candidate)
        {
            // O prazo do primeiro quadro da candidata (valor único: o do batimento da API é outro).
            await WaitUntil(() => rig.Time.CreatedTimers.Any(t => t.Due == HelloWait), "o prazo do primeiro quadro armado");
        }
        else
        {
            await WaitUntil(() => rig.Connections.IsCurrent(fresh), "a nova ser a atual");
        }

        return (old, oldRun, fresh, freshRun);
    }

    internal static async Task Finish(Task run, ScriptedSession session)
    {
        session.EndOfStream();
        await run.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
    }
}
