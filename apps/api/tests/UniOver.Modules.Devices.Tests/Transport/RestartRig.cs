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

namespace UniOver.Modules.Devices.Tests.Transport;

/// <summary>Uma sessão que guarda o que o núcleo pediu e só termina de ler quando o teste manda.</summary>
internal sealed class RecordingSession(string agentId) : IAgentSession
{
    private readonly TaskCompletionSource _ended = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly List<AgentCloseReason> _closes = [];
    private readonly List<byte[]> _sent = [];

    public string AgentId { get; } = agentId;

    public string? RemoteIp { get; init; }

    /// <summary>Quando definido, o fechamento só termina depois dele: simula um agendador ocupado.</summary>
    public Task? CloseGate { get; init; }

    public IReadOnlyList<AgentCloseReason> Closes
    {
        get
        {
            lock (_closes)
            {
                return [.. _closes];
            }
        }
    }

    public IReadOnlyList<byte[]> Sent
    {
        get
        {
            lock (_sent)
            {
                return [.. _sent];
            }
        }
    }

    public async ValueTask<byte[]?> ReceiveAsync(CancellationToken cancellationToken)
    {
        await _ended.Task.WaitAsync(cancellationToken);
        return null;
    }

    public ValueTask<bool> SendAsync(ReadOnlyMemory<byte> envelope, CancellationToken cancellationToken)
    {
        lock (_sent)
        {
            _sent.Add(envelope.ToArray());
        }

        return ValueTask.FromResult(true);
    }

    public async Task CloseAsync(AgentCloseReason reason, CancellationToken cancellationToken)
    {
        if (CloseGate is not null)
        {
            await CloseGate.WaitAsync(cancellationToken);
        }

        lock (_closes)
        {
            _closes.Add(reason);
        }
    }

    /// <summary>O agente fechou do lado dele: a leitura do núcleo termina.</summary>
    public void End() => _ended.TrySetResult();

    public ValueTask DisposeAsync() => ValueTask.CompletedTask;
}

/// <summary>O núcleo do transporte como um todo, com relógio falso e sem banco (a gravação do resumo só falha e é registrada).</summary>
internal sealed class RestartRig
{
    public static readonly DateTimeOffset Start = new(2026, 11, 10, 12, 0, 0, TimeSpan.Zero);

    public RestartRig(Action<DevicesTransportOptions>? configure = null, INewerConnections? newer = null)
    {
        var settings = new DevicesTransportOptions { PresenceGraceSeconds = 150 };
        configure?.Invoke(settings);
        Options = Microsoft.Extensions.Options.Options.Create(settings);
        Time = new FakeTimeProvider(Start);
        Presence = new InMemoryPresenceStore(Time, Options);
        Events = new SseBroadcaster<PresenceUpdate>(new SseStreamOptions());
        Connections = new AgentConnections(Presence, Events, null, Time, Options, newer);
        Health = new AgentHealth(Time, Options, Connections);
        Correlator = new ReplyCorrelator(Time, Options);
        var validator = new AgentEnvelopeValidator();
        Factory = new OutboundEnvelopeFactory(validator, new TimeProviderClock(Time));
        var scopes = new ServiceCollection().BuildServiceProvider().GetRequiredService<IServiceScopeFactory>();
        Hub = new AgentHub(
            validator,
            Factory,
            Connections,
            new AgentPresencePersistence(scopes, NullLogger<AgentPresencePersistence>.Instance),
            Correlator,
            new InMemoryAgentLogReports(Time),
            scopes,
            Options,
            Time,
            NullLogger<AgentHub>.Instance,
            agentHealth: Health);
    }

    public AgentHealth Health { get; }

    public IOptions<DevicesTransportOptions> Options { get; }

    public FakeTimeProvider Time { get; }

    public InMemoryPresenceStore Presence { get; }

    public SseBroadcaster<PresenceUpdate> Events { get; }

    public AgentConnections Connections { get; }

    public ReplyCorrelator Correlator { get; }

    public OutboundEnvelopeFactory Factory { get; }

    public AgentHub Hub { get; }

    /// <summary>Sessão já registrada, com o <c>hello</c> declarando <paramref name="capabilities"/>.</summary>
    public RecordingSession Connect(string agentId, params string[] capabilities) => Connect(agentId, null, capabilities);

    public RecordingSession Connect(string agentId, Task? closeGate, params string[] capabilities)
    {
        var session = new RecordingSession(agentId) { CloseGate = closeGate };
        Connections.Attach(session, Time.GetUtcNow());
        Connections.RecordHello(session, "1.0.0", capabilities, Time.GetUtcNow());
        return session;
    }

    /// <summary>Deixa as tarefas pendentes andarem (o tempo falso não passa sozinho).</summary>
    public static async Task SettleAsync()
    {
        for (var i = 0; i < 20; i++)
        {
            await Task.Yield();
        }

        await Task.Delay(10);
    }
}
