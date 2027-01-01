using System.Globalization;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Persistence;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Persistence;
using UniOver.SharedKernel.Audit;

namespace UniOver.Modules.Devices.Audit;

/// <summary>
/// Os códigos de ação do pareamento como a trilha unificada os mostra. A tabela guarda palavras soltas
/// (<c>approved</c>, <c>denied</c>), que numa trilha com várias fontes seriam ambíguas; aqui cada uma leva o nome do
/// assunto. A tradução vale nos dois sentidos, porque o filtro por ação volta ao valor gravado na consulta.
/// </summary>
internal static class DevicesAuditActions
{
    private static readonly (string Stored, string Action)[] Map =
    [
        (PairingEvents.Started, "pairing_started"),
        (PairingEvents.Approved, "pairing_approved"),
        (PairingEvents.Denied, "pairing_denied"),
        (PairingEvents.Expired, "pairing_expired"),
        (PairingEvents.TokenIssued, "pairing_token_issued"),
        (PairingEvents.AgentRevoked, "agent_revoked"),
        (PairingEvents.AgentRenamed, "agent_renamed"),
        (PairingEvents.PresenceTokenIssued, "presence_token_issued"),
        (PairingEvents.PresenceTokenRevoked, "presence_token_revoked"),
        (PairingEvents.AgentLogsViewed, "agent_logs_viewed"),
        (PairingEvents.AgentUpdateRequested, "agent_update_requested"),
        (PairingEvents.AgentRestartRequested, "agent_restart_requested"),
        (PairingEvents.AgentRollbackRequested, "agent_rollback_requested"),
        (PairingEvents.AgentOffline, "agent_offline"),
        (PairingEvents.AgentOnline, "agent_online"),
        (PairingEvents.PcLock, "pc_lock"),
        (PairingEvents.PcSleep, "pc_sleep"),
        (PairingEvents.PcShutdown, "pc_shutdown"),
        (PairingEvents.PcShutdownCancelled, "pc_shutdown_cancelled"),
        (PairingEvents.PcRestart, "pc_restart"),
        (PairingEvents.PcLogoff, "pc_logoff"),
        (PairingEvents.PcHibernate, "pc_hibernate"),
        (PairingEvents.PcMonitorOff, "pc_monitor_off"),
        (PairingEvents.PcLidChanged, "pc_lid_changed"),
        (PairingEvents.PcClipboardRead, "pc_clipboard_read"),
        (PairingEvents.PcClipboardWrite, "pc_clipboard_write"),
        (PairingEvents.PcAppLaunch, "pc_app_launch"),
        (PairingEvents.PcWake, "pc_wake"),
        (PairingEvents.PcDirectOpened, "pc_direct_opened"),
        (PairingEvents.PcDirectClosed, "pc_direct_closed"),
        (PairingEvents.PcScreenOpened, "pc_screen_opened"),
        (PairingEvents.PcScreenClosed, "pc_screen_closed"),
        (PairingEvents.PcShareCreated, "pc_share_created"),
        (PairingEvents.PcShareRevoked, "pc_share_revoked"),
        (PairingEvents.PcShareAccepted, "pc_share_accepted"),
        (PairingEvents.PcMemberChanged, "pc_member_changed"),
        (PairingEvents.PcMemberRemoved, "pc_member_removed"),
        (PairingEvents.PcMemberLeft, "pc_member_left"),
        (PairingEvents.PcLockFailed, "pc_lock_failed"),
        (PairingEvents.PcSleepFailed, "pc_sleep_failed"),
        (PairingEvents.PcShutdownFailed, "pc_shutdown_failed"),
        (PairingEvents.PcShutdownCancelFailed, "pc_shutdown_cancel_failed"),
        (PairingEvents.PcRestartFailed, "pc_restart_failed"),
        (PairingEvents.PcLogoffFailed, "pc_logoff_failed"),
        (PairingEvents.PcHibernateFailed, "pc_hibernate_failed"),
        (PairingEvents.PcMonitorOffFailed, "pc_monitor_off_failed"),
        (PairingEvents.PcLidChangeFailed, "pc_lid_change_failed"),
        (PairingEvents.PcClipboardReadFailed, "pc_clipboard_read_failed"),
        (PairingEvents.PcClipboardWriteFailed, "pc_clipboard_write_failed"),
        (PairingEvents.PcAppLaunchFailed, "pc_app_launch_failed"),
        (PairingEvents.PcWakeFailed, "pc_wake_failed"),
        (PairingEvents.PcUnlockApproved, "pc_unlock_approved"),
        (PairingEvents.PcUnlockRefusedRole, "pc_unlock_refused_role"),
        (PairingEvents.PcUnlockRefusedOwner, "pc_unlock_refused_owner"),
        (PairingEvents.PcUnlockRefusedLimit, "pc_unlock_refused_limit"),
        (PairingEvents.PcUnlockRefusedOffline, "pc_unlock_refused_offline"),
        (PairingEvents.PcUnlockRefusedOutdated, "pc_unlock_refused_outdated"),
        (PairingEvents.PcUnlockRefusedBusy, "pc_unlock_refused_busy"),
        (PairingEvents.PcUnlockRefusedPasskey, "pc_unlock_refused_passkey"),
        (PairingEvents.PcUnlockRefusedCodes, "pc_unlock_refused_codes"),
        (PairingEvents.PcUnlockRefusedKey, "pc_unlock_refused_key"),
        (PairingEvents.PcUnlockFailed, "pc_unlock_failed"),
        (PairingEvents.PrelogonTokenIssued, "prelogon_token_issued"),
        (PairingEvents.PcPrelogonApproved, "pc_prelogon_approved"),
        (PairingEvents.PcPrelogonRefusedOwner, "pc_prelogon_refused_owner"),
        (PairingEvents.PcPrelogonRefusedLimit, "pc_prelogon_refused_limit"),
        (PairingEvents.PcPrelogonRefusedOffline, "pc_prelogon_refused_offline"),
        (PairingEvents.PcPrelogonRefusedBusy, "pc_prelogon_refused_busy"),
        (PairingEvents.PcPrelogonRefusedPasskey, "pc_prelogon_refused_passkey"),
        (PairingEvents.PcPrelogonFailed, "pc_prelogon_failed"),
        (PairingEvents.PcFilesSessionOpened, "pc_files_session_opened"),
        (PairingEvents.PcFilesSent, "pc_files_sent"),
        (PairingEvents.PcFilesReceived, "pc_files_received"),
        (PairingEvents.PcFilesChanged, "pc_files_changed"),
        (PairingEvents.PcFilesSessionOpenedFailed, "pc_files_session_opened_failed"),
        (PairingEvents.PcFilesSentFailed, "pc_files_sent_failed"),
        (PairingEvents.PcFilesReceivedFailed, "pc_files_received_failed"),
        (PairingEvents.PcFilesChangedFailed, "pc_files_changed_failed"),
        (PairingEvents.PcFilesSessionOpenedRefused, "pc_files_session_opened_refused"),
        (PairingEvents.PcFilesSentRefused, "pc_files_sent_refused"),
        (PairingEvents.PcFilesReceivedRefused, "pc_files_received_refused"),
        (PairingEvents.PcFilesChangedRefused, "pc_files_changed_refused"),
        (PairingEvents.PcRemoteIceIssued, "pc_remote_ice_issued"),
        (PairingEvents.PcRemoteIceRevoked, "pc_remote_ice_revoked"),
        (PairingEvents.PcRemoteIceRefused, "pc_remote_ice_refused"),
        (PairingEvents.PcRemoteIceQuotaStopped, "pc_remote_ice_quota_stopped"),
        (PairingEvents.PcRemoteIceSwitchedOff, "pc_remote_ice_switched_off"),
        (PairingEvents.PcRemoteIceFailed, "pc_remote_ice_failed"),
    ];

    public static IReadOnlyList<string> All { get; } = [.. Map.Select(m => m.Action)];

    /// <summary>O código da trilha para o valor gravado; um valor que o código não conhece passa como está (nunca some).</summary>
    public static string ToAction(string stored) => Map.FirstOrDefault(m => m.Stored == stored).Action ?? stored;

    /// <summary>O valor gravado para um código de ação da trilha, ou nulo se o código não é desta fonte.</summary>
    public static string? ToStored(string action) => Map.FirstOrDefault(m => m.Action == action).Stored;
}

internal static class DevicesAuditNormalizer
{
    public const string Module = "devices";

    public static AuditOutcome OutcomeOf(string storedEvent) => storedEvent switch
    {
        // Um pedido que o administrador recusou, e um que venceu sem ser aprovado, não foram um sucesso.
        PairingEvents.Denied => AuditOutcome.Denied,
        PairingEvents.Expired => AuditOutcome.Failure,

        // A tentativa do controle do PC que o agente recusou, não conseguiu ou não respondeu a tempo.
        _ when PairingEvents.AllPcFailures.Contains(storedEvent) => AuditOutcome.Failure,
        _ => AuditOutcome.Success,
    };

    /// <param name="agentName">Nome do aparelho (do cadastro de agentes), quando a linha cita um agente que existe.</param>
    public static AuditRecord Normalize(PairingAuditEntry entry, string? agentName)
    {
        ArgumentNullException.ThrowIfNull(entry);

        return new AuditRecord(
            entry.Id,
            entry.OccurredAt,
            Module,
            DevicesAuditActions.ToAction(entry.Event),
            entry.UserId,
            agentName,
            entry.SubjectUserId,
            OutcomeOf(entry.Event),

            // O id do pedido liga os passos do mesmo pareamento (começou, aprovou, entregou o token).
            entry.PairingId?.ToString("N", CultureInfo.InvariantCulture),
            entry.Ip,
            entry.UserAgent);
    }
}

/// <summary>Lê <c>pairing_audit</c> como uma fonte da trilha unificada: só leitura, com o papel da aplicação.</summary>
internal sealed class DevicesAuditSource(DevicesDbContext db) : IAuditSource
{
    public AuditSourceInfo Info { get; } = new(
        DevicesAuditNormalizer.Module, AuditRetentionPolicy.SecurityDays, DevicesAuditActions.All);

    public async Task<IReadOnlyList<AuditRecord>> ReadAsync(AuditQuery query, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(query);
        if (query.Things is { Count: 0 })
        {
            return [];
        }

        IQueryable<PairingAuditEntry> rows = db.PairingAudit.AsNoTracking();

        if (query.From is { } from)
        {
            rows = rows.Where(r => r.OccurredAt >= from);
        }

        if (query.To is { } to)
        {
            rows = rows.Where(r => r.OccurredAt < to);
        }

        if (query.Actions is { Count: > 0 } actions)
        {
            var stored = actions.Select(DevicesAuditActions.ToStored).OfType<string>().ToArray();
            rows = rows.Where(r => stored.Contains(r.Event));
        }

        if (query.Outcome is { } outcome)
        {
            var denied = PairingEvents.Denied;
            var expired = PairingEvents.Expired;
            var pcFailures = PairingEvents.AllPcFailures;
            rows = outcome switch
            {
                AuditOutcome.Denied => rows.Where(r => r.Event == denied),
                AuditOutcome.Failure => rows.Where(r => r.Event == expired || pcFailures.Contains(r.Event)),
                _ => rows.Where(r => r.Event != denied && r.Event != expired && !pcFailures.Contains(r.Event)),
            };
        }

        // A conta que agiu ou a conta sobre a qual a dona do PC agiu: os passos do agente (sem login) não têm conta e ficam de fora de um filtro por pessoa.
        if (query.PersonId is { } person)
        {
            rows = rows.Where(r => r.UserId == person || r.SubjectUserId == person);
        }

        if (query.Things is { } things)
        {
            rows = rows.Where(r => r.AgentId != null && things.Contains(r.AgentId.Value));
            if (query.PersonId is { } actor)
            {
                rows = rows.Where(r => r.UserId == actor);
            }
        }

        if (query.After is { } cursor)
        {
            var at = cursor.OccurredAt;
            var id = cursor.Id;
            rows = cursor.TieFor(DevicesAuditNormalizer.Module) switch
            {
                AuditTie.SameSource => rows.Where(r => r.OccurredAt < at || (r.OccurredAt == at && r.Id.CompareTo(id) < 0)),
                AuditTie.IncludeSameInstant => rows.Where(r => r.OccurredAt <= at),
                _ => rows.Where(r => r.OccurredAt < at),
            };
        }

        var found = await rows
            .OrderByDescending(r => r.OccurredAt)
            .ThenByDescending(r => r.Id)
            .Take(query.Limit)
            .ToListAsync(cancellationToken);

        // O nome do aparelho vem do cadastro de agentes (mesmo schema), numa consulta só para a página.
        var agentIds = found.Select(r => r.AgentId).OfType<Guid>().Distinct().ToList();
        var names = agentIds.Count == 0
            ? new Dictionary<Guid, string>()
            : await db.Agents.AsNoTracking()
                .Where(a => agentIds.Contains(a.Id))
                .Select(a => new { a.Id, a.Name })
                .ToDictionaryAsync(a => a.Id, a => a.Name, cancellationToken);

        return [.. found.Select(r => DevicesAuditNormalizer.Normalize(r, r.AgentId is { } agent ? names.GetValueOrDefault(agent) : null))];
    }
}
