using UniOver.SharedKernel;

namespace UniOver.Modules.Devices.Domain;

/// <summary>Limites de texto da auditoria (IP e User-Agent vêm do cliente e não podem inflar a tabela).</summary>
public static class AuditText
{
    public const int IpMax = 64;
    public const int UserAgentMax = 256;

    public static string? Truncate(string? value, int max) =>
        value is null ? null : value.Length <= max ? value : value[..max];
}

/// <summary>Valores da coluna <c>event</c> de <c>pairing_audit</c>: texto estável, lido por quem consulta o banco.</summary>
public static class PairingEvents
{
    public const string Started = "pairing_started";
    public const string Approved = "approved";
    public const string Denied = "denied";
    public const string Expired = "expired";
    public const string TokenIssued = "token_issued";
    public const string AgentRevoked = "agent_revoked";
    public const string AgentRenamed = "agent_renamed";

    // Serviço de presença (ADR 0025): o agente pede o token de presença ao instalar o serviço e o tira ao desinstalar.
    public const string PresenceTokenIssued = "presence_token_issued";
    public const string PresenceTokenRevoked = "presence_token_revoked";

    // Manutenção remota (só o administrador): ver o registro do agente e pedir que atualize ou reinicie.
    public const string AgentLogsViewed = "agent_logs_viewed";
    public const string AgentUpdateRequested = "agent_update_requested";
    public const string AgentRestartRequested = "agent_restart_requested";
    public const string AgentRollbackRequested = "agent_rollback_requested";

    // Presença do computador: o monitor registra a queda (sem sinal além do limite) e a volta. Sem conta, sem IP.
    public const string AgentOffline = "agent_offline";
    public const string AgentOnline = "agent_online";

    // Controle do PC pelo app: só o que age na energia ou abre programas (movimento e teclas não entram). O nome cabe nos 40
    // caracteres da coluna.
    public const string PcLock = "pc_lock";
    public const string PcSleep = "pc_sleep";
    public const string PcShutdown = "pc_shutdown";
    public const string PcShutdownCancelled = "pc_shutdown_cancelled";
    public const string PcRestart = "pc_restart";
    public const string PcLogoff = "pc_logoff";
    public const string PcHibernate = "pc_hibernate";
    public const string PcMonitorOff = "pc_monitor_off";
    public const string PcLidChanged = "pc_lid_changed";
    public const string PcClipboardRead = "pc_clipboard_read";
    public const string PcClipboardWrite = "pc_clipboard_write";
    public const string PcAppLaunch = "pc_app_launch";
    public const string PcWake = "pc_wake";

    // Canal direto (WebRTC) do controle do PC: negociado e entregue ao app, e fechado (por quem pediu ou pelo agente). Sem SDP e sem token.
    public const string PcDirectOpened = "pc_direct_opened";
    public const string PcDirectClosed = "pc_direct_closed";

    // Tela do PC vista ao vivo (canal de escopo exclusivo da tela): abriu e fechou. A duração sai da diferença entre as duas linhas.
    // Nunca leva imagem, título de janela nem nome de monitor.
    public const string PcScreenOpened = "pc_screen_opened";
    public const string PcScreenClosed = "pc_screen_closed";

    // A PC shared by link (ADR 0050): who created, cancelled and accepted a link, and whose access changed or ended. Never the secret.
    public const string PcShareCreated = "pc_share_created";
    public const string PcShareRevoked = "pc_share_revoked";
    public const string PcShareAccepted = "pc_share_accepted";
    public const string PcMemberChanged = "pc_member_changed";
    public const string PcMemberRemoved = "pc_member_removed";
    public const string PcMemberLeft = "pc_member_left";

    /// <summary>The steps of the sharing of a PC.</summary>
    public static readonly string[] PcSharing =
        [PcShareCreated, PcShareRevoked, PcShareAccepted, PcMemberChanged, PcMemberRemoved, PcMemberLeft];

    // A tentativa das mesmas ações que o agente recusou, não conseguiu ou não respondeu a tempo (pode ter agido mesmo assim).
    // A tabela não tem coluna de resultado: o sufixo é o resultado, e a trilha unificada o lê como falha. Nunca leva texto digitado.
    public const string PcLockFailed = "pc_lock_failed";
    public const string PcSleepFailed = "pc_sleep_failed";
    public const string PcShutdownFailed = "pc_shutdown_failed";
    public const string PcShutdownCancelFailed = "pc_shutdown_cancel_failed";
    public const string PcRestartFailed = "pc_restart_failed";
    public const string PcLogoffFailed = "pc_logoff_failed";
    public const string PcHibernateFailed = "pc_hibernate_failed";
    public const string PcMonitorOffFailed = "pc_monitor_off_failed";
    public const string PcLidChangeFailed = "pc_lid_change_failed";
    public const string PcClipboardReadFailed = "pc_clipboard_read_failed";
    public const string PcClipboardWriteFailed = "pc_clipboard_write_failed";
    public const string PcAppLaunchFailed = "pc_app_launch_failed";
    public const string PcWakeFailed = "pc_wake_failed";

    /// <summary>As linhas de tentativa que não deu certo (a falha do controle do PC).</summary>
    public static readonly string[] PcFailures =
        [
            PcLockFailed, PcSleepFailed, PcShutdownFailed, PcShutdownCancelFailed, PcRestartFailed, PcLogoffFailed, PcHibernateFailed,
            PcMonitorOffFailed, PcLidChangeFailed, PcClipboardReadFailed, PcClipboardWriteFailed, PcAppLaunchFailed, PcWakeFailed,
        ];

    // Aprovação para agir na tela de bloqueio (ADR 0041): uma linha por aprovação e por recusa, com o motivo no próprio código.
    // `failed` vem depois de `approved`: a prova foi assinada, mas o PC não abriu todas as conexões. Nunca leva código nem prova.
    public const string PcUnlockApproved = "pc_unlock_approved";
    public const string PcUnlockRefusedRole = "pc_unlock_refused_role";
    public const string PcUnlockRefusedOwner = "pc_unlock_refused_owner";
    public const string PcUnlockRefusedLimit = "pc_unlock_refused_limit";
    public const string PcUnlockRefusedOffline = "pc_unlock_refused_offline";
    public const string PcUnlockRefusedOutdated = "pc_unlock_refused_outdated";
    public const string PcUnlockRefusedBusy = "pc_unlock_refused_busy";
    public const string PcUnlockRefusedPasskey = "pc_unlock_refused_passkey";
    public const string PcUnlockRefusedCodes = "pc_unlock_refused_codes";
    public const string PcUnlockRefusedKey = "pc_unlock_refused_key";
    public const string PcUnlockFailed = "pc_unlock_failed";

    /// <summary>As recusas e falhas da aprovação de desbloqueio.</summary>
    public static readonly string[] PcUnlockFailures =
        [
            PcUnlockRefusedRole, PcUnlockRefusedOwner, PcUnlockRefusedLimit, PcUnlockRefusedOffline, PcUnlockRefusedOutdated,
            PcUnlockRefusedBusy, PcUnlockRefusedPasskey, PcUnlockRefusedCodes, PcUnlockRefusedKey, PcUnlockFailed,
        ];

    // Access before the first sign-in (ADR 0046): the credential of the network component, then one line for each approval and each
    // refusal of a connection. `refused_owner` is an account that did not pair the PC or has no PC access. `failed` is a connection the
    // PC did not open, or that ended before the approval; it also comes after `approved`, when the PC did not accept the proof.
    public const string PrelogonTokenIssued = "prelogon_token_issued";
    public const string PcPrelogonApproved = "pc_prelogon_approved";
    public const string PcPrelogonRefusedOwner = "pc_prelogon_refused_owner";
    public const string PcPrelogonRefusedLimit = "pc_prelogon_refused_limit";
    public const string PcPrelogonRefusedPasskey = "pc_prelogon_refused_passkey";
    public const string PcPrelogonRefusedOffline = "pc_prelogon_refused_offline";
    public const string PcPrelogonRefusedBusy = "pc_prelogon_refused_busy";
    public const string PcPrelogonFailed = "pc_prelogon_failed";

    /// <summary>The refusals and failures of the access before the first sign-in.</summary>
    public static readonly string[] PcPrelogonFailures =
        [
            PcPrelogonRefusedOwner, PcPrelogonRefusedLimit, PcPrelogonRefusedPasskey, PcPrelogonRefusedOffline, PcPrelogonRefusedBusy,
            PcPrelogonFailed,
        ];

    // Arquivos do PC: a sessão aberta com a passkey, o envio e a busca que o PC aceitou começar, e a mudança feita. `failed` é sem resposta ou
    // com erro no PC; `refused`, a recusa do PC (a regra dele ou o aparelho que o dono não permitiu). Nunca leva nome, caminho nem conteúdo.
    public const string PcFilesSessionOpened = "pc_files_session_opened";
    public const string PcFilesSent = "pc_files_sent";
    public const string PcFilesReceived = "pc_files_received";
    public const string PcFilesChanged = "pc_files_changed";
    public const string PcFilesSessionOpenedFailed = "pc_files_session_opened_failed";
    public const string PcFilesSessionOpenedRefused = "pc_files_session_opened_refused";
    public const string PcFilesSentFailed = "pc_files_sent_failed";
    public const string PcFilesSentRefused = "pc_files_sent_refused";
    public const string PcFilesReceivedFailed = "pc_files_received_failed";
    public const string PcFilesReceivedRefused = "pc_files_received_refused";
    public const string PcFilesChangedFailed = "pc_files_changed_failed";
    public const string PcFilesChangedRefused = "pc_files_changed_refused";

    /// <summary>As recusas e falhas dos arquivos do PC.</summary>
    public static readonly string[] PcFilesFailures =
        [
            PcFilesSessionOpenedFailed, PcFilesSessionOpenedRefused, PcFilesSentFailed, PcFilesSentRefused,
            PcFilesReceivedFailed, PcFilesReceivedRefused, PcFilesChangedFailed, PcFilesChangedRefused,
        ];

    // Relay keys to reach the PC from another network (ADR 0060). `issued` is also what the limits count. Never the key nor the provider.
    public const string PcRemoteIceIssued = "pc_remote_ice_issued";
    public const string PcRemoteIceRevoked = "pc_remote_ice_revoked";
    public const string PcRemoteIceRefused = "pc_remote_ice_refused";
    public const string PcRemoteIceQuotaStopped = "pc_remote_ice_quota_stopped";
    public const string PcRemoteIceSwitchedOff = "pc_remote_ice_switched_off";
    public const string PcRemoteIceFailed = "pc_remote_ice_failed";

    /// <summary>Tudo que a trilha unificada mostra como falha entre as ações do PC.</summary>
    public static readonly string[] AllPcFailures =
        [
            .. PcFailures, .. PcUnlockFailures, .. PcPrelogonFailures, .. PcFilesFailures,
            PcRemoteIceRefused, PcRemoteIceQuotaStopped, PcRemoteIceSwitchedOff, PcRemoteIceFailed,
        ];

    /// <summary>A linha de tentativa que corresponde a uma ação do PC auditada no sucesso; nulo para o que não é dessas.</summary>
    public static string? PcFailureOf(string succeededEvent) => succeededEvent switch
    {
        PcLock => PcLockFailed,
        PcSleep => PcSleepFailed,
        PcShutdown => PcShutdownFailed,
        PcShutdownCancelled => PcShutdownCancelFailed,
        PcRestart => PcRestartFailed,
        PcLogoff => PcLogoffFailed,
        PcHibernate => PcHibernateFailed,
        PcMonitorOff => PcMonitorOffFailed,
        PcLidChanged => PcLidChangeFailed,
        PcClipboardRead => PcClipboardReadFailed,
        PcClipboardWrite => PcClipboardWriteFailed,
        PcAppLaunch => PcAppLaunchFailed,
        PcWake => PcWakeFailed,
        _ => null,
    };
}

/// <summary>
/// Uma linha da trilha de auditoria do pareamento: quem, de onde, qual aparelho, qual passo. Nunca guarda o
/// <c>deviceCode</c> nem token algum.
/// </summary>
public sealed class PairingAuditEntry
{
    // Para o EF Core materializar a linha.
    private PairingAuditEntry()
    {
    }

    public Guid Id { get; private set; }

    public string Event { get; private set; } = string.Empty;

    /// <summary>Nulo antes da aprovação (o agente ainda não existe).</summary>
    public Guid? AgentId { get; private set; }

    public Guid? PairingId { get; private set; }

    /// <summary>Nulo nos passos do agente (anônimos).</summary>
    public Guid? UserId { get; private set; }

    /// <summary>The account the step was about, when it is not the one that acted: the member the owner of a PC changed or removed.</summary>
    public Guid? SubjectUserId { get; private set; }

    public string? Ip { get; private set; }

    public string? UserAgent { get; private set; }

    public DateTimeOffset OccurredAt { get; private set; }

    public static PairingAuditEntry Create(
        string eventName,
        Guid? agentId,
        Guid? pairingId,
        Guid? userId,
        string? ip,
        string? userAgent,
        DateTimeOffset occurredAt,
        Guid? subjectUserId = null)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(eventName);

        return new PairingAuditEntry
        {
            Id = IdGenerator.NewId(),
            Event = eventName,
            AgentId = agentId,
            PairingId = pairingId,
            UserId = userId,
            SubjectUserId = subjectUserId,
            Ip = AuditText.Truncate(ip, AuditText.IpMax),
            UserAgent = AuditText.Truncate(userAgent, AuditText.UserAgentMax),
            OccurredAt = occurredAt,
        };
    }
}
