using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Npgsql;
using UniOver.BuildingBlocks.Messaging;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Contracts.Pairing;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.ConnectSessions;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Features.Tokens;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Ports;
using UniOver.Modules.Devices.Security;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv.Contracts;
using UniOver.SharedKernel;

namespace UniOver.Modules.Devices.Features.ApprovePairing;

/// <param name="UserCode">Já normalizado (<see cref="Domain.UserCode.Normalize"/>).</param>
/// <param name="Name">Nome final escolhido pelo dono; nulo mantém o nome que o agente pediu.</param>
/// <param name="TvName">Nome da TV criada junto; nulo usa o nome do computador.</param>
/// <param name="TvMemberIds">Quem vê a TV (vazia: só o administrador). Ignorada quando <paramref name="CreateTv"/> é <c>false</c>.</param>
/// <param name="OwnTvOnly">
/// Aprovação de um convidado para a PRÓPRIA TV: a TV nasce só com ele como membro (a lista recebida é ignorada), nunca vira
/// a padrão e o convidado tem um teto de computadores ativos. O endpoint que a liga já exige a confirmação da senha.
/// </param>
/// <param name="CreateTv">
/// <c>false</c> pareia só o computador, sem criar TV (escolha de quem aprova ou falta da permissão da TV).
/// </param>
/// <param name="ConnectSessionId">
/// A instalação da página <c>/conectar</c> de onde o computador veio; nulo quando a aprovação saiu do código, e aí só vale a
/// instalação aberta da conta na rede do computador, se houver exatamente uma.
/// </param>
internal sealed record ApprovePairingCommand(
    Guid UserId,
    string UserCode,
    string? Name,
    string? TvName,
    IReadOnlyList<Guid> TvMemberIds,
    ClientInfo Client,
    bool OwnTvOnly = false,
    bool CreateTv = true,
    Guid? ConnectSessionId = null);

/// <param name="ReplacedAgentId">O agente antigo do mesmo PC que esta aprovação revogou (ADR 0030); nulo sem substituição.</param>
internal sealed record ApprovedAgent(Guid Id, string Slug, string Name, string Platform, Guid? ReplacedAgentId = null);

internal enum ApprovalFailure
{
    None,

    /// <summary>O código não existe, venceu ou já foi decidido.</summary>
    NotFound,

    /// <summary>O convidado já tem o máximo de computadores ativos.</summary>
    GuestLimitReached,
}

internal sealed record ApprovalResult(ApprovedAgent? Agent, ApprovalFailure Failure)
{
    public static ApprovalResult NotFound { get; } = new(null, ApprovalFailure.NotFound);

    public static ApprovalResult LimitReached { get; } = new(null, ApprovalFailure.GuestLimitReached);

    public static ApprovalResult Approved(ApprovedAgent agent) => new(agent, ApprovalFailure.None);
}

internal sealed class ApprovePairingHandler(
    DevicesDbContext db,
    IEventBus events,
    IPairedTvRegistrar tvs,
    PairingAuditWriter audit,
    TimeProvider time,
    ISystemSettings settings,
    RevokedAgentCloser connections,
    PcTargetCache targets,
    IAgentPresenceReader? presence = null,
    IDeviceTokenCache? tokens = null,
    ConnectSessionStore? sessions = null,
    PairingSignals? signals = null)
{
    /// <summary>Motivo gravado no agente antigo quando o novo, do mesmo PC, o substitui.</summary>
    public const string ReplacedReason = "replaced";

    private const string UniqueViolation = "23505";
    private const int SlugAttempts = 5;

    /// <summary>Agente criado, ou o motivo de não ter sido (a borda responde 404 genérico quando o código não existe, venceu ou já foi decidido).</summary>
    public async Task<ApprovalResult> HandleAsync(ApprovePairingCommand command, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(command);

        for (var attempt = 1; ; attempt++)
        {
            var now = time.GetUtcNow();
            var pairing = await db.Pairings.SingleOrDefaultAsync(p => p.UserCode == command.UserCode, cancellationToken);
            if (pairing is null || !pairing.IsOpenAt(now))
            {
                return ApprovalResult.NotFound;
            }

            var name = command.Name ?? pairing.RequestedName;
            var baseSlug = name == pairing.RequestedName ? pairing.RequestedSlug : AgentSlug.Derive(name);
            var slug = await FreeSlugAsync(baseSlug, cancellationToken);

            var agent = Agent.Create(IdGenerator.NewId(), slug, name, pairing.Platform, command.UserId, now, pairing.MachineHash);
            pairing.Approve(now, command.UserId, name, agent.Id);
            db.Agents.Add(agent);
            audit.Add(PairingEvents.Approved, command.Client, agentId: agent.Id, pairingId: pairing.Id, userId: command.UserId);

            // Mesma transação do SaveChanges: o agente e o evento saem juntos ou nenhum dos dois sai.
            await events.PublishAsync(new AgentPaired(IdGenerator.NewId(), now, agent.Id, agent.Slug), cancellationToken);

            // Reinstalação no mesmo PC (ADR 0030): o antigo é revogado junto, e a trilha liga a revogação a este pareamento.
            var replaced = await ReplacedAgentAsync(command.UserId, pairing, name, now, cancellationToken);
            if (replaced is not null)
            {
                replaced.Revoke(now, command.UserId, ReplacedReason);
                audit.Add(PairingEvents.AgentRevoked, command.Client, agentId: replaced.Id, pairingId: pairing.Id, userId: command.UserId);
                await events.PublishAsync(new AgentRevoked(IdGenerator.NewId(), now, replaced.Id, replaced.Slug), cancellationToken);
                await events.PublishAsync(
                    new AgentReplaced(IdGenerator.NewId(), now, replaced.Id, replaced.Slug, agent.Id, agent.Slug, command.UserId),
                    cancellationToken);
            }

            await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
            try
            {
                if (command.OwnTvOnly && await GuestLimitReachedAsync(command.UserId, replaced is not null, cancellationToken))
                {
                    // Nada foi gravado ainda: limpar o contexto e sair desfaz a transação inteira.
                    db.ChangeTracker.Clear();
                    return ApprovalResult.LimitReached;
                }

                // Primeiro grava o lado que pode colidir no slug. Se ele falhar, o contexto da TV ainda não recebeu
                // estado algum e a tentativa seguinte continua limpa; o commit só acontece depois dos dois schemas.
                await db.SaveChangesAsync(cancellationToken);
                var session = await LinkSessionAsync(command, pairing.Id, agent.Id, cancellationToken);
                Action? afterCommit = null;
                // Na substituição a TV não nasce de novo: a do agente antigo passa ao novo pelo AgentReplaced.
                if (command.CreateTv && replaced is null)
                {
                    afterCommit = await tvs.RegisterAsync(
                        command.OwnTvOnly
                            ? new PairedTvRegistration(agent.Slug, agent.Name, command.TvName, command.UserId, [command.UserId], CanBeDefault: false)
                            : new PairedTvRegistration(agent.Slug, agent.Name, command.TvName, command.UserId, command.TvMemberIds),
                        db.Database.GetDbConnection(),
                        transaction.GetDbTransaction(),
                        cancellationToken);
                }

                await transaction.CommitAsync(cancellationToken);
                // Antes de avisar qualquer um: o próximo pedido lê do banco a lista já com o PC novo (e sem o substituído).
                targets.Clear();
                // Só agora o que o módulo TV gravou na outbox dele está visível: é a hora de acordar a entrega.
                afterCommit?.Invoke();
                signals?.Raise(pairing.Id);
                if (session is { } linked)
                {
                    signals?.Raise(linked);
                }

                if (replaced is not null)
                {
                    // Também direto, como na revogação manual: o token antigo não sobrevive aos segundos da entrega do evento.
                    tokens?.Invalidate(replaced.Id);
                    await connections.CloseAsync(replaced.Slug);
                }

                return ApprovalResult.Approved(new ApprovedAgent(agent.Id, agent.Slug, agent.Name, agent.Platform, replaced?.Id));
            }
            catch (DbUpdateConcurrencyException)
            {
                // Outra aprovação (ou recusa) do mesmo código chegou primeiro.
                db.ChangeTracker.Clear();
                return ApprovalResult.NotFound;
            }
            catch (DbUpdateException ex) when (attempt < SlugAttempts && IsUniqueViolation(ex))
            {
                // Outro agente tomou o slug entre a consulta e a gravação: recomeça escolhendo o próximo livre.
                db.ChangeTracker.Clear();
            }
        }
    }

    /// <summary>A instalação que este computador encerra. Com duas abertas na mesma rede nenhuma é escolhida: a página nunca adivinha.</summary>
    private async Task<Guid?> LinkSessionAsync(
        ApprovePairingCommand command, Guid pairingId, Guid agentId, CancellationToken cancellationToken)
    {
        if (sessions is null)
        {
            return null;
        }

        var id = command.ConnectSessionId;
        if (id is null)
        {
            var computerIp = await sessions.ComputerIpAsync(pairingId, cancellationToken);
            var nearby = await sessions.NearbyAsync(command.UserId, computerIp, cancellationToken);
            id = nearby.Count == 1 ? nearby[0] : null;
        }

        return id is { } chosen && await sessions.LinkAsync(chosen, agentId, cancellationToken) ? chosen : null;
    }

    /// <summary>
    /// O convidado já tem o teto de computadores ativos? Dentro da transação e sob um bloqueio por conta: duas aprovações
    /// simultâneas do mesmo convidado se enfileiram em vez de passarem juntas pelo limite.
    /// </summary>
    private async Task<bool> GuestLimitReachedAsync(Guid userId, bool replacing, CancellationToken cancellationToken)
    {
        var lockKey = $"uniover:pair-own:{userId:N}";
        await db.Database.ExecuteSqlInterpolatedAsync($"select pg_advisory_xact_lock(hashtextextended({lockKey}, 0))", cancellationToken);
        var active = await db.Agents.CountAsync(a => a.PairedBy == userId && a.RevokedAt == null, cancellationToken);
        // Quem substitui o próprio PC não ganha computador a mais: o antigo sai na mesma transação.
        return active - (replacing ? 1 : 0) >= await settings.MaxComputersPerGuestAsync(cancellationToken);
    }

    /// <summary>
    /// O agente antigo do mesmo PC que este pareamento substitui (ADR 0030), já rastreado para a revogação, ou nulo. Só entre os
    /// agentes ativos da conta de quem aprova; sem a presença não há como saber se ele está desligado, e então nada é trocado.
    /// Desligado é sem sessão há pelo menos a graça de reconexão: logo depois de a API subir (ou de a instância trocar), quem ainda
    /// não voltou conta como ligado.
    /// </summary>
    private async Task<Agent?> ReplacedAgentAsync(
        Guid userId, PairingRequest pairing, string name, DateTimeOffset now, CancellationToken cancellationToken)
    {
        if (presence is null || !AgentTakeover.IsValidMachineHash(pairing.MachineHash))
        {
            return null;
        }

        var own = await db.Agents.Where(a => a.PairedBy == userId && a.RevokedAt == null).ToListAsync(cancellationToken);
        var chosen = AgentTakeover.Choose(
            pairing.MachineHash,
            name,
            pairing.Platform,
            own.Select(a => new TakeoverCandidate(
                a.Id, a.Name, a.Platform, a.MachineHash, presence.OfflineSince(a.Slug) is not { } since || now - since < presence.ReconnectGrace)));
        return own.SingleOrDefault(a => a.Id == chosen);
    }

    /// <summary>O slug pedido se estiver livre; senão o primeiro sufixo livre (<c>-2</c>, <c>-3</c>...).</summary>
    private async Task<string> FreeSlugAsync(string baseSlug, CancellationToken cancellationToken)
    {
        var taken = await db.Agents.AsNoTracking()
            .Where(a => a.Slug.StartsWith(baseSlug))
            .Select(a => a.Slug)
            .ToListAsync(cancellationToken);

        var candidate = baseSlug;
        for (var n = 1; taken.Contains(candidate, StringComparer.Ordinal); n++)
        {
            candidate = AgentSlug.WithSuffix(baseSlug, n + 1);
        }

        return candidate;
    }

    private static bool IsUniqueViolation(DbUpdateException ex) =>
        ex.InnerException is PostgresException { SqlState: UniqueViolation };
}
