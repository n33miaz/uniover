using UniOver.BuildingBlocks.Messaging;
using UniOver.Modules.Devices.Contracts.Pairing;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PcSharing;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>
/// Um agente ativo de uma pessoa, como o banco o devolve (a presença nunca entra aqui: é lida a cada pedido). <c>Shared</c>: o que ela pode
/// num PC de outra conta, compartilhado com ela por <c>OwnerName</c>; nulo no PC que ela pareou. <c>Family</c>: the part of <c>Shared</c>
/// that came from a family, with its end; who reads the row compares it with the clock (<see cref="At"/>).
/// <c>OwnerAsked</c>: the name was looked for, even if the owner has none.
/// </summary>
internal sealed record PcAgentRow(
    Guid Id, string Slug, Guid PairedBy, DateTimeOffset CreatedAt, string Name = "", PcMemberScopes? Shared = null, string? OwnerName = null,
    PcFamilyShare? Family = null, bool OwnerAsked = false)
{
    /// <summary>The row with what is in force at this instant; null when nothing is left.</summary>
    public PcAgentRow? At(DateTimeOffset now) =>
        Family is null || Family.IsInForce(now) ? this
            : (Shared & ~Family.Scopes) is { } left and not PcMemberScopes.None ? this with { Shared = left, Family = null }
            : null;
}

/// <summary>
/// Guarda por poucos segundos a lista dos agentes ativos de cada pessoa, a única leitura de banco do caminho do movimento
/// do mouse (uns 30 pedidos por segundo). Só as linhas do banco ficam aqui: se o PC está conectado e se declarou o controle
/// continua vindo da presença, ao vivo, a cada pedido. Lista vazia nunca é guardada, e um
/// pareamento aprovado esquece tudo logo depois do commit (um PC recém-pareado aparece na hora, também para quem já tinha outro).
/// A revogação de um agente também esquece tudo (<see cref="PcAgentRevokedInvalidator"/>); mesmo sem isso, um agente revogado
/// perde a sessão e a presença, então o pedido falharia como "desconectado". Em memória e da instância.
/// </summary>
internal sealed class PcTargetCache(TimeProvider time)
{
    /// <summary>Curto de propósito: o ganho vem de muitos pedidos seguidos, não de guardar por muito tempo.</summary>
    public static readonly TimeSpan Lifetime = TimeSpan.FromSeconds(5);

    private readonly Dictionary<Guid, (IReadOnlyList<PcAgentRow> Rows, DateTimeOffset Expires, bool Partial)> _entries = [];
    private readonly object _gate = new();
    private long _changes;

    /// <summary>
    /// Muda sempre que algo é esquecido. Quem vai ler o banco o guarda antes e o entrega a <see cref="Set"/>: uma leitura começada antes de um
    /// acesso acabar não devolve à lista o PC que saiu dela.
    /// </summary>
    public long Changes
    {
        get
        {
            lock (_gate)
            {
                return _changes;
            }
        }
    }

    public bool TryGet(Guid userId, out IReadOnlyList<PcAgentRow> rows) => TryGet(userId, out rows, out _);

    /// <param name="userId">The account.</param>
    /// <param name="rows">Its list.</param>
    /// <param name="partial">The family was not asked: only a PC the account paired can be trusted to be as it is there.</param>
    public bool TryGet(Guid userId, out IReadOnlyList<PcAgentRow> rows, out bool partial)
    {
        lock (_gate)
        {
            if (_entries.TryGetValue(userId, out var entry) && entry.Expires > time.GetUtcNow())
            {
                (rows, partial) = (entry.Rows, entry.Partial);
                return true;
            }
        }

        (rows, partial) = ([], false);
        return false;
    }

    public void Set(Guid userId, IReadOnlyList<PcAgentRow> rows, long? readAt = null, bool partial = false)
    {
        if (rows.Count == 0)
        {
            return;
        }

        lock (_gate)
        {
            if (readAt is { } changes && changes != _changes)
            {
                return;
            }

            // Poda o que já venceu: o dicionário nunca passa de umas poucas contas.
            var now = time.GetUtcNow();
            foreach (var expired in _entries.Where(e => e.Value.Expires <= now).Select(e => e.Key).ToList())
            {
                _entries.Remove(expired);
            }

            _entries[userId] = (rows, now + Lifetime, partial);
        }
    }

    /// <summary>
    /// Puts <paramref name="rows"/> in the place of <paramref name="read"/>, the very list <see cref="TryGet(Guid, out IReadOnlyList{PcAgentRow})"/>
    /// or a reading gave, for the time that list still had. If it was forgotten or read again since, nothing changes.
    /// </summary>
    public void Replace(Guid userId, IReadOnlyList<PcAgentRow> read, IReadOnlyList<PcAgentRow> rows)
    {
        lock (_gate)
        {
            if (_entries.TryGetValue(userId, out var entry) && ReferenceEquals(entry.Rows, read))
            {
                _entries[userId] = entry with { Rows = rows };
            }
        }
    }

    public void Clear()
    {
        lock (_gate)
        {
            _changes++;
            _entries.Clear();
        }
    }

    /// <summary>Esquece só a lista desta conta (um PC foi compartilhado com ela, ou deixou de ser).</summary>
    public void Forget(Guid userId)
    {
        lock (_gate)
        {
            _changes++;
            _entries.Remove(userId);
        }
    }
}

/// <summary>Esquece a lista guardada quando um agente é revogado: o próximo pedido lê o banco.</summary>
internal sealed class PcAgentRevokedInvalidator(PcTargetCache cache) : IIntegrationEventHandler<AgentRevoked>
{
    public Task HandleAsync(AgentRevoked integrationEvent, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(integrationEvent);
        cache.Clear();
        return Task.CompletedTask;
    }
}
