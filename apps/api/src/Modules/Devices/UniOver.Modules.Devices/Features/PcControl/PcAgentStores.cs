using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.BuildingBlocks.Messaging;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Contracts.Pairing;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Persistence;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>Um favorito que o PC deixa abrir: só o identificador e o nome (o caminho nunca sai do PC).</summary>
internal sealed record PcApp(string Id, string Label);

/// <summary>
/// Os favoritos que cada agente anunciou no <c>pc.apps.v1</c>. Em memória e da instância (nada estático): o agente
/// os manda de novo a cada conexão, então reiniciar a API não perde nada que não volte sozinho.
/// </summary>
internal sealed class PcAppsStore
{
    private readonly object _gate = new();
    private readonly Dictionary<string, IReadOnlyList<PcApp>> _apps = new(StringComparer.Ordinal);

    public void Set(string agentSlug, IReadOnlyList<PcApp> apps)
    {
        lock (_gate)
        {
            _apps[agentSlug] = apps;
        }
    }

    public IReadOnlyList<PcApp> Get(string agentSlug)
    {
        lock (_gate)
        {
            return _apps.GetValueOrDefault(agentSlug) ?? [];
        }
    }
}

/// <summary>
/// O último volume que cada agente avisou (<c>pc.volume.state.v1</c>). Em memória e da instância (nada estático): o agente o manda
/// de novo a cada conexão e a cada mudança. O nível só vale para a sessão em que chegou: ao cair ou ao começar uma conexão nova
/// (presença sem o <c>hello</c> dela ainda) o que estava guardado é descartado, porque o dono pode ter mexido no volume do PC no
/// intervalo e o nível de antes seria mentira até o agente avisar o de agora. Não depende de comparar horas (a presença só tem
/// resolução de segundos): é o evento de presença que limpa.
/// </summary>
internal sealed class PcVolumeStore : IAgentPresenceListener
{
    private readonly object _gate = new();
    private readonly Dictionary<string, PcVolumeState> _volumes = new(StringComparer.Ordinal);

    public void Set(string agentSlug, PcVolumeState state)
    {
        lock (_gate)
        {
            _volumes[agentSlug] = state;
        }
    }

    public PcVolumeState? Get(string agentSlug)
    {
        lock (_gate)
        {
            return _volumes.GetValueOrDefault(agentSlug);
        }
    }

    public void Forget(string agentSlug)
    {
        lock (_gate)
        {
            _volumes.Remove(agentSlug);
        }
    }

    /// <summary>Queda, conexão nova ou volta esperada (qualquer presença sem o <c>hello</c> da sessão): o nível guardado era de outra sessão.</summary>
    public void OnPresenceChanged(AgentPresenceInfo info)
    {
        ArgumentNullException.ThrowIfNull(info);
        if (!info.Connected || info.HelloAt is null)
        {
            Forget(info.AgentId);
        }
    }
}

/// <summary>
/// What each agent last said is playing (<c>pc.media.state.v1</c>). In memory and of this instance, like the volume: the title is the
/// person's content, never written to the database or the log. A new connection of the PC keeps it, because the reading that brought it
/// may still be waiting for its result; it goes when the PC drops.
/// </summary>
internal sealed class PcMediaStates : IAgentPresenceListener
{
    private readonly object _gate = new();
    private readonly Dictionary<string, PcNowPlaying> _states = new(StringComparer.Ordinal);

    public void Set(string agentSlug, PcNowPlaying state)
    {
        lock (_gate)
        {
            _states[agentSlug] = state;
        }
    }

    public PcNowPlaying? Get(string agentSlug)
    {
        lock (_gate)
        {
            return _states.GetValueOrDefault(agentSlug);
        }
    }

    public void OnPresenceChanged(AgentPresenceInfo info)
    {
        ArgumentNullException.ThrowIfNull(info);
        if (!info.Connected)
        {
            lock (_gate)
            {
                _states.Remove(info.AgentId);
            }
        }
    }
}

/// <summary>
/// The clipboard text the agent has just sent (<c>pc.clipboard.v1</c>), waiting for the request that read it. It may be a password: it is
/// bound to the agent and the <c>correlationId</c> of that request (two readings at once never swap texts), handed out ONCE
/// (<see cref="Take"/> erases it), valid for <see cref="Lifetime"/> at most, kept only in memory and never logged. It goes when the request
/// ends or the PC drops. A new connection of the PC keeps it, because the one that took the request may still be answering.
/// </summary>
internal sealed class PcClipboardInbox(TimeProvider time) : IAgentPresenceListener
{
    /// <summary>Quanto o texto espera por quem o pediu; depois disso foi esquecido.</summary>
    public static readonly TimeSpan Lifetime = TimeSpan.FromSeconds(30);

    private readonly object _gate = new();
    private readonly HashSet<(string Agent, Guid Request)> _expected = [];
    private readonly Dictionary<(string Agent, Guid Request), (string Text, DateTimeOffset At, ITimer Timer)> _texts = [];

    public IDisposable Expect(string agentSlug, Guid requestId, CancellationToken cancellationToken = default)
    {
        lock (_gate)
        {
            _expected.Add((agentSlug, requestId));
        }
        return new PendingRead(() => Cancel(agentSlug, requestId), cancellationToken);
    }

    private void Cancel(string agentSlug, Guid requestId)
    {
        lock (_gate)
        {
            var key = (agentSlug, requestId);
            _expected.Remove(key);
            Discard(key);
        }
    }

    private sealed class PendingRead(Action cancel, CancellationToken cancellationToken) : IDisposable
    {
        private readonly CancellationTokenRegistration _registration = cancellationToken.Register(cancel);

        public void Dispose()
        {
            _registration.Dispose();
            cancel();
        }
    }

    private void Discard((string Agent, Guid Request) key)
    {
        if (_texts.Remove(key, out var entry))
        {
            entry.Timer.Dispose();
        }
    }

    public void Set(string agentSlug, Guid requestId, string text)
    {
        var now = time.GetUtcNow();
        lock (_gate)
        {
            var key = (agentSlug, requestId);
            if (!_expected.Remove(key))
            {
                return;
            }

            ITimer? timer = null;
            timer = time.CreateTimer(_ =>
            {
                lock (_gate)
                {
                    if (_texts.TryGetValue(key, out var current) && ReferenceEquals(current.Timer, timer))
                    {
                        Discard(key);
                    }
                }
            }, null, Lifetime, Timeout.InfiniteTimeSpan);
            _texts[key] = (text, now, timer);
        }
    }

    /// <summary>O texto do pedido <paramref name="requestId"/>, uma única vez; nulo se não há (ou se esperou demais).</summary>
    public string? Take(string agentSlug, Guid requestId)
    {
        lock (_gate)
        {
            if (!_texts.Remove((agentSlug, requestId), out var entry))
            {
                return null;
            }

            entry.Timer.Dispose();
            return time.GetUtcNow() - entry.At >= Lifetime ? null : entry.Text;
        }
    }

    /// <summary>Quantos textos esperam agora (só para os testes conferirem que nada sobra).</summary>
    public int Count
    {
        get
        {
            lock (_gate)
            {
                return _texts.Count;
            }
        }
    }

    public void OnPresenceChanged(AgentPresenceInfo info)
    {
        ArgumentNullException.ThrowIfNull(info);
        if (!info.Connected)
        {
            lock (_gate)
            {
                _expected.RemoveWhere(key => string.Equals(key.Agent, info.AgentId, StringComparison.Ordinal));
                foreach (var key in _texts.Keys.Where(k => string.Equals(k.Agent, info.AgentId, StringComparison.Ordinal)).ToList())
                {
                    Discard(key);
                }
            }
        }
    }
}
