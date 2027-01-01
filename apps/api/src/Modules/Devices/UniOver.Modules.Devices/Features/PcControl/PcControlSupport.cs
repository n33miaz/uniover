using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.PcSharing;

namespace UniOver.Modules.Devices.Features.PcControl;


/// <summary>
/// O computador que atende o pedido: o agente, se está conectado agora e o que ele declarou no último <c>hello</c> (a
/// presença é lida a cada pedido: a lista acompanha uma atualização do agente sem esperar nada). <c>HelloAt</c> é quando
/// chegou o <c>hello</c> da sessão de agora; nulo = as capacidades não são desta sessão (agente "esperado de volta" depois de
/// uma queda ou de a API reiniciar guarda as de antes), e nada se decide por elas.
/// <c>IsOwner</c>: the account that asks paired this PC. Not the opposite of <see cref="IsShared"/>: the PC reached by its TV may be of an account
/// that shared nothing, and then both are false.
/// </summary>
internal sealed record PcTarget(
    Guid AgentId, string Slug, bool Connected, IReadOnlyList<string> Capabilities, DateTimeOffset? HelloAt, string? Os = null, PcMouseInfo? Mouse = null,
    string Name = "", PcMemberScopes? Shared = null, PcFamilyShare? Family = null, string StartupProtector = AgentHostInfo.UnknownProtector,
    bool IsOwner = false)
{
    /// <summary>O PC foi compartilhado com quem pede (ADR 0050); falso para o próprio.</summary>
    public bool IsShared => Shared is not null;

    /// <summary>A conta que pareou o PC pode tudo nele; quem o recebeu, só o que está nos escopos.</summary>
    public bool Allows(PcMemberScopes scope) => Shared is not { } held || held.HasFlag(scope);

    /// <summary>The first instant without one of these scopes, which the person has now; null = no end.</summary>
    public DateTimeOffset? EndOf(PcMemberScopes scopes) => ((Family?.Scopes ?? PcMemberScopes.None) & scopes) == PcMemberScopes.None ? null : Family!.Until;
}

/// <summary>
/// Um agente ativo com a capacidade do controle do PC, como o resolvedor o vê neste pedido. <c>OnCallerNetwork</c>: a sessão viva dele está na
/// rede de quem pede (só o sim ou não: o endereço nunca entra aqui). <c>HoldsChannel</c>: o canal de controle aberto por este login é dele.
/// </summary>
internal sealed record PcCandidate(
    Guid AgentId,
    string Slug,
    Guid PairedBy,
    DateTimeOffset CreatedAt,
    bool Connected,
    IReadOnlyList<string> Capabilities,
    DateTimeOffset? HelloAt = null,
    string? Os = null,
    PcMouseInfo? Mouse = null,
    string Name = "",
    bool OnCallerNetwork = false,
    bool HoldsChannel = false,
    PcMemberScopes? Shared = null,
    string? OwnerName = null,
    PcFamilyShare? Family = null,
    string StartupProtector = AgentHostInfo.UnknownProtector)
{
    /// <summary>The first instant without this PC; null = no end, also when only some scopes have one.</summary>
    public DateTimeOffset? Until => Family is { } family && Shared == family.Scopes ? family.Until : null;
}

/// <summary>
/// O teto de apertos de tecla por conta num minuto, contando cada repetição de <c>repeat</c> (o limite de pedidos por minuto
/// do <c>pc-input</c> conta um por pedido, e um pedido pode apertar 50 vezes). Janela fixa, em memória e da instância (como
/// o limite de pedidos). Só quem aperta paga; soltar um modificador não entra aqui.
/// </summary>
internal sealed class PcKeyBudget(TimeProvider time)
{
    /// <summary>100 apertos por segundo: o dobro do que uma tecla segurada faz, com folga para dois aparelhos.</summary>
    public const int PressesPerMinute = 6000;

    private static readonly TimeSpan Window = TimeSpan.FromMinutes(1);
    private readonly object _gate = new();
    private readonly Dictionary<Guid, (DateTimeOffset Start, int Used)> _windows = [];
    private DateTimeOffset _nextSweep = DateTimeOffset.MinValue;

    public bool TryTake(Guid userId, int presses)
    {
        lock (_gate)
        {
            var now = time.GetUtcNow();
            SweepOccasionally(now);

            // Só a janela desta conta é olhada a cada aperto: se venceu, recomeça.
            var (start, used) = _windows.TryGetValue(userId, out var current) && now - current.Start < Window
                ? current
                : (now, 0);
            if (used + presses > PressesPerMinute)
            {
                return false;
            }

            _windows[userId] = (start, used + presses);
            return true;
        }
    }

    /// <summary>
    /// Devolve o que um pedido gastou e não chegou a sair (PC ausente, desconectado, reconectando ou agente antigo): só o
    /// que foi enviado conta. Nunca passa de zero e só mexe na janela de agora.
    /// </summary>
    public void Refund(Guid userId, int presses)
    {
        lock (_gate)
        {
            if (_windows.TryGetValue(userId, out var current) && time.GetUtcNow() - current.Start < Window)
            {
                _windows[userId] = (current.Start, Math.Max(0, current.Used - presses));
            }
        }
    }

    /// <summary>
    /// Uma varredura por minuto, no máximo, tira as contas que não apertam mais nada: o dicionário não cresce com contas
    /// que passaram uma vez, e nenhum aperto paga a varredura inteira.
    /// </summary>
    private void SweepOccasionally(DateTimeOffset now)
    {
        if (now < _nextSweep)
        {
            return;
        }

        _nextSweep = now + Window;
        foreach (var expired in _windows.Where(w => now - w.Value.Start >= Window).Select(w => w.Key).ToList())
        {
            _windows.Remove(expired);
        }
    }
}

/// <summary>
/// O que o dono do PC decidiu sobre cada aparelho que ainda não está aprovado (<c>pc.device.state.v1</c>): <c>pending</c> (a pergunta está aberta no PC)
/// ou <c>denied</c>. Em memória, por agente e aparelho, com validade curta: o agente renova o aviso (no máximo a cada 10 s) enquanto o aparelho insiste, e
/// <c>approved</c> o apaga. Existe para o movimento do mouse, que o agente descarta sem resposta, também receber o 403: sem uma mensagem por movimento.
/// </summary>
internal sealed class PcDeviceStates(TimeProvider time) : IAgentPresenceListener
{
    /// <summary>Quanto vale um aviso; o agente renova dentro disto.</summary>
    public static readonly TimeSpan Validity = TimeSpan.FromSeconds(30);

    private const int MaxEntries = 256;

    private readonly object _gate = new();
    private readonly Dictionary<(string Agent, string Device), (string State, DateTimeOffset Until)> _states = [];
    private readonly HashSet<(string Agent, string Device)> _accepted = [];

    /// <summary>What the PC answered to an offer that named this device. Accepted is a positive proof of the approval, until the PC says otherwise or its connection ends; with no room there is no proof.</summary>
    public void Answered(string agentSlug, string deviceId, bool accepted)
    {
        lock (_gate)
        {
            if (!accepted)
            {
                _accepted.Remove((agentSlug, deviceId));
            }
            else if (_accepted.Count < MaxEntries)
            {
                _accepted.Add((agentSlug, deviceId));
            }
        }
    }

    public bool IsAccepted(string agentSlug, string deviceId)
    {
        lock (_gate)
        {
            return _accepted.Contains((agentSlug, deviceId));
        }
    }

    public void Set(string agentSlug, string deviceId, string state)
    {
        lock (_gate)
        {
            if (state == "approved")
            {
                _states.Remove((agentSlug, deviceId));
                return;
            }

            _accepted.Remove((agentSlug, deviceId));
            var now = time.GetUtcNow();
            foreach (var old in _states.Where(s => s.Value.Until <= now).Select(s => s.Key).ToList())
            {
                _states.Remove(old);
            }

            if (_states.Count < MaxEntries || _states.ContainsKey((agentSlug, deviceId)))
            {
                _states[(agentSlug, deviceId)] = (state, now + Validity);
            }
        }
    }

    /// <summary>O código do agente (<c>device_pending</c> ou <c>device_denied</c>) enquanto o aviso vale; nulo se não há (aprovado, vencido ou nunca avisado).</summary>
    public string? RefusalFor(string agentSlug, string deviceId)
    {
        lock (_gate)
        {
            return _states.TryGetValue((agentSlug, deviceId), out var entry) && entry.Until > time.GetUtcNow()
                ? entry.State == "denied" ? PcProblems.DeviceDeniedCode : PcProblems.DevicePendingCode
                : null;
        }
    }

    /// <summary>Queda ou conexão nova: o agente que volta pergunta de novo, e o que valia era de outra sessão dele.</summary>
    public void OnPresenceChanged(AgentPresenceInfo info)
    {
        ArgumentNullException.ThrowIfNull(info);
        if (info.Connected && info.HelloAt is not null)
        {
            return;
        }

        lock (_gate)
        {
            _accepted.RemoveWhere(k => k.Agent == info.AgentId);
            foreach (var key in _states.Keys.Where(k => k.Agent == info.AgentId).ToList())
            {
                _states.Remove(key);
            }
        }
    }
}
