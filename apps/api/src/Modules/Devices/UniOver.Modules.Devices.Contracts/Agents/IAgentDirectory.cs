namespace UniOver.Modules.Devices.Contracts.Agents;

/// <summary>
/// Um agente pareado como os outros módulos o enxergam: só o que serve para escolher e conferir. Nada do token, do
/// hash dele, de quem pareou nem do motivo da revogação sai do Devices.
/// </summary>
/// <param name="Slug">O <c>agentId</c> do envelope: identifica o agente em todo o sistema.</param>
/// <param name="Name">O nome amigável que o dono deu ao aparelho no pareamento.</param>
/// <param name="Revoked">Revogado: o token dele não vale mais e a sessão foi encerrada.</param>
public sealed record AgentListing(string Slug, string Name, string Platform, bool Revoked);

/// <summary>The PCs an account reaches: the ones it paired and the ones another account shared with it, each oldest first.</summary>
public sealed record AccountAgents(IReadOnlyList<AgentListing> Paired, IReadOnlyList<AgentListing> Shared);

/// <summary>
/// Consulta, só leitura, aos agentes pareados (a escrita é do Devices). Existe para um módulo validar um slug que
/// alguém escolheu e oferecer a lista de agentes, sem chave estrangeira entre schemas e sem conhecer o banco do Devices.
/// A presença (conectado ou não) fica em <see cref="IAgentPresenceReader"/>.
/// </summary>
public interface IAgentDirectory
{
    /// <summary>O agente pelo slug (revogado também), ou nulo se esse slug nunca foi pareado.</summary>
    Task<AgentListing?> FindAsync(string slug, CancellationToken cancellationToken = default);

    /// <summary>Os agentes pareados que não foram revogados, do mais antigo ao mais novo.</summary>
    Task<IReadOnlyList<AgentListing>> ListActiveAsync(CancellationToken cancellationToken = default);

    /// <summary>
    /// The paired, non-revoked agents that <paramref name="userId"/> paired, oldest first. Says nothing about who paired
    /// the others: a module only learns which PCs belong to the account asking.
    /// </summary>
    Task<IReadOnlyList<AgentListing>> ListActivePairedByAsync(Guid userId, CancellationToken cancellationToken = default);

    /// <summary>
    /// The paired, non-revoked agents that another account shared with <paramref name="userId"/> with the <c>control</c> scope
    /// (ADR 0050, 0058), oldest first, read now: an access that ended is already out, and so is one received from a family that has an
    /// end. Nothing says whose they are.
    /// </summary>
    Task<IReadOnlyList<AgentListing>> ListActiveSharedWithAsync(Guid userId, CancellationToken cancellationToken = default);

    /// <summary>
    /// <see cref="ListActivePairedByAsync"/> and <see cref="ListActiveSharedWithAsync"/> in one query, by the same rules.
    /// </summary>
    Task<AccountAgents> ListActiveOfAccountAsync(Guid userId, CancellationToken cancellationToken = default);

    /// <summary>
    /// Whether <paramref name="userId"/> paired this agent, removed ones included. Only yes or no: an agent of another
    /// account and one that never existed both answer <c>false</c>, and nothing says whose it is.
    /// </summary>
    Task<bool> WasPairedByAsync(Guid userId, string slug, CancellationToken cancellationToken = default);

    /// <summary>
    /// The slugs of every agent <paramref name="userId"/> paired, removed ones included: <see cref="WasPairedByAsync"/> for
    /// all of them in one query. A slug is never reused, so it never changes account.
    /// </summary>
    Task<IReadOnlyList<string>> ListSlugsPairedByAsync(Guid userId, CancellationToken cancellationToken = default);

    /// <summary>
    /// <see cref="ListSlugsPairedByAsync(Guid, CancellationToken)"/> for several accounts, each slug under who paired it. An account that
    /// paired none is not in the answer. The directory of the Devices makes one query, whatever the number of accounts.
    /// </summary>
    async Task<IReadOnlyDictionary<Guid, IReadOnlyList<string>>> ListSlugsPairedByAsync(
        IReadOnlyCollection<Guid> userIds, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(userIds);

        var found = new Dictionary<Guid, IReadOnlyList<string>>();
        foreach (var userId in userIds.Distinct())
        {
            if (await ListSlugsPairedByAsync(userId, cancellationToken) is { Count: > 0 } slugs)
            {
                found[userId] = slugs;
            }
        }

        return found;
    }
}
