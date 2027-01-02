namespace UniOver.Modules.Identity.Domain;

/// <summary>Valores da coluna <c>event</c> de <c>login_audit</c>: texto estável, lido por quem consulta o banco.</summary>
public static class AuditEvents
{
    public const string LoginSucceeded = "login_succeeded";
    public const string LoginFailed = "login_failed";
    public const string LoginLocked = "login_locked";
    public const string PasswordChanged = "password_changed";
    public const string PasswordChangeFailed = "password_change_failed";
    public const string PasswordRecoveryRequested = "password_recovery_requested";
    public const string PasswordRecovered = "password_recovered";
    public const string PasswordRecoveryFailed = "password_recovery_failed";
    public const string TotpActivated = "totp_activated";
    public const string TotpDisabled = "totp_disabled";
    public const string TotpRecoveryCodesRenewed = "totp_recovery_codes_renewed";

    /// <summary>A change of an active authenticator was refused. The detail says which proof: <c>password</c> or <c>second-factor</c>.</summary>
    public const string TotpChangeFailed = "totp_change_failed";
    public const string RefreshSucceeded = "refresh_succeeded";
    public const string RefreshReuseDetected = "refresh_reuse_detected";

    /// <summary>
    /// Um refresh já girado voltou sem desafio nem prova e a sessão continuou: a API pediu a prova do aparelho em vez de
    /// encerrar. O detalhe leva a conta e o id do token, que é por onde os pedidos são contados
    /// (<see cref="RefreshPolicy.ProofRequestLimit"/>).
    /// </summary>
    public const string RefreshProofRequested = "refresh_proof_requested";

    /// <summary>
    /// O aparelho manteve a sessão provando a chave dela. Com o cookie girado cuja resposta se perdeu, o detalhe é o tempo desde a
    /// rotação (<c>after-412s</c>); sem depender do cookie, é o motivo que encerraria a sessão (<c>no-cookie</c>,
    /// <c>unknown-token</c>, <c>successor-used</c>, <c>window</c>, <c>chained</c>).
    /// </summary>
    public const string RefreshRecovered = "refresh_recovered";
    public const string Logout = "logout";
    public const string OwnerCreated = "owner_created";
    public const string PasskeyRegistered = "passkey_registered";
    public const string PasskeyRemoved = "passkey_removed";
    public const string StepUpSucceeded = "step_up_succeeded";
    public const string StepUpFailed = "step_up_failed";
    public const string GuestInviteCreated = "guest_invite_created";
    public const string GuestInviteAccepted = "guest_invite_accepted";
    public const string GuestInviteRevoked = "guest_invite_revoked";
    public const string GuestRevoked = "guest_revoked";
    public const string GuestPaused = "guest_paused";
    public const string GuestResumed = "guest_resumed";
    public const string SessionRevoked = "session_revoked";

    /// <summary>O dono mudou as permissões de um convidado. O detalhe leva o id da conta e o que entrou e saiu (nunca nome nem e-mail).</summary>
    public const string PermissionsChanged = "permissions_changed";
    public const string SystemSettingChanged = "system_setting_changed";

    /// <summary>The household events. The detail has only ids: of the household and, before it, of the invite or of the other account.</summary>
    public const string HouseholdCreated = "household_created";
    public const string HouseholdRenamed = "household_renamed";
    public const string HouseholdDeleted = "household_deleted";
    public const string HouseholdInviteCreated = "household_invite_created";
    public const string HouseholdInviteRevoked = "household_invite_revoked";
    public const string HouseholdInviteAccepted = "household_invite_accepted";
    public const string HouseholdMemberRemoved = "household_member_removed";
    public const string HouseholdMemberLeft = "household_member_left";

    /// <summary>No longer written: older lines of the trail have it.</summary>
    public const string HouseholdOwnerTransferred = "household_owner_transferred";

    /// <summary>What the whole family uses changed. The detail is the id of the household and the modules it now has.</summary>
    public const string HouseholdSharesChanged = "household_shares_changed";

    /// <summary>What was chosen for one person changed: their id, the one of the household and what is new (<c>kind=</c>, <c>until=</c>, <c>shares=</c>).</summary>
    public const string HouseholdMemberChanged = "household_member_changed";

    /// <summary>The access of a person was extended: their id, the one of the household and <c>until=</c>.</summary>
    public const string HouseholdMemberExtended = "household_member_extended";
    public const string HouseholdMemberPaused = "household_member_paused";
    public const string HouseholdMemberResumed = "household_member_resumed";

    /// <summary>A pessoa mudou o próprio perfil (o nome). O detalhe diz só QUAL campo mudou, nunca o valor.</summary>
    public const string ProfileUpdated = "profile_updated";

    /// <summary>A pessoa renomeou uma passkey. O detalhe leva só o id da passkey, nunca o nome.</summary>
    public const string PasskeyRenamed = "passkey_renamed";

    /// <summary>O administrador exportou a trilha (IP e aparelho de terceiros saem do sistema). O detalhe leva só a quantidade de linhas.</summary>
    public const string AuditExported = "audit_exported";

    /// <summary>
    /// Uma conta confirmou, no celular, a entrada de um computador pelo QR (IP e aparelho do CELULAR). O detalhe é o id do
    /// pedido, o mesmo do <see cref="QrLoginSucceeded"/> que vem depois (IP e aparelho do COMPUTADOR).
    /// </summary>
    public const string QrLoginApproved = "qr_login_approved";

    /// <summary>A conta recusou, no celular, a entrada de um computador pelo QR. O detalhe é o id do pedido.</summary>
    public const string QrLoginDenied = "qr_login_denied";

    /// <summary>O computador recebeu a sessão da conta (IP e aparelho do COMPUTADOR). O detalhe é o id do pedido.</summary>
    public const string QrLoginSucceeded = "qr_login_succeeded";

    /// <summary>The account chose to confirm every approval of a QR sign-in, or went back to the exemption of the recent session.</summary>
    public const string QrApprovalCheckEnabled = "qr_approval_check_enabled";
    public const string QrApprovalCheckDisabled = "qr_approval_check_disabled";

    /// <summary>Turning that option off was refused: the password was wrong.</summary>
    public const string QrApprovalCheckChangeFailed = "qr_approval_check_change_failed";

    /// <summary>The owner made an account an administrator of people. The detail is the id of the account.</summary>
    public const string PeopleManagerGranted = "people_manager_granted";

    /// <summary>The owner took it back. The detail is the id of the account.</summary>
    public const string PeopleManagerRemoved = "people_manager_removed";

    /// <summary>Someone changed the limits of use of a person. The detail is the id of the account and the modules that have limits.</summary>
    public const string UsageLimitsChanged = "usage_limits_changed";

    /// <summary>Someone gave a person more minutes for the day. The detail is the id of the account, the module and the minutes.</summary>
    public const string UsageExtraGiven = "usage_extra_given";

    /// <summary>A limit of use closed a module for the person, once for each day and reason. The detail is the module and the reason.</summary>
    public const string UsageTimeClosed = "usage_time_closed";

    /// <summary>Todos os eventos que esta trilha grava, na ordem em que a tela os lista.</summary>
    public static IReadOnlyList<string> All { get; } =
    [
        LoginSucceeded,
        LoginFailed,
        LoginLocked,
        PasswordChanged,
        PasswordChangeFailed,
        PasswordRecoveryRequested,
        PasswordRecovered,
        PasswordRecoveryFailed,
        TotpActivated,
        TotpDisabled,
        TotpRecoveryCodesRenewed,
        TotpChangeFailed,
        RefreshSucceeded,
        RefreshReuseDetected,
        RefreshProofRequested,
        RefreshRecovered,
        Logout,
        OwnerCreated,
        PasskeyRegistered,
        PasskeyRenamed,
        PasskeyRemoved,
        StepUpSucceeded,
        StepUpFailed,
        GuestInviteCreated,
        GuestInviteAccepted,
        GuestInviteRevoked,
        GuestRevoked,
        GuestPaused,
        GuestResumed,
        SessionRevoked,
        PermissionsChanged,
        SystemSettingChanged,
        ProfileUpdated,
        QrLoginApproved,
        QrLoginDenied,
        QrLoginSucceeded,
        QrApprovalCheckEnabled,
        QrApprovalCheckDisabled,
        QrApprovalCheckChangeFailed,
        AuditExported,
        HouseholdCreated,
        HouseholdRenamed,
        HouseholdDeleted,
        HouseholdInviteCreated,
        HouseholdInviteRevoked,
        HouseholdInviteAccepted,
        HouseholdMemberRemoved,
        HouseholdMemberLeft,
        HouseholdOwnerTransferred,
        HouseholdSharesChanged,
        HouseholdMemberChanged,
        HouseholdMemberExtended,
        HouseholdMemberPaused,
        HouseholdMemberResumed,
        PeopleManagerGranted,
        PeopleManagerRemoved,
        UsageLimitsChanged,
        UsageExtraGiven,
        UsageTimeClosed,
    ];
}

/// <summary>
/// O <c>detail</c> dos eventos em que alguém SEM LOGIN agiu sobre uma conta (senha errada, conta bloqueada, refresh
/// reutilizado ou sem a prova do aparelho). Nesses eventos o ator é nulo (quem tentou é desconhecido: o IP e o aparelho continuam gravados) e a
/// conta que sofreu a tentativa vai no começo do detalhe, no mesmo formato dos eventos do administrador sobre uma conta
/// (<c>N</c>, 32 hexadecimais), seguida do motivo quando há: <c>id</c> ou <c>id|motivo</c>. Nunca o e-mail digitado.
/// </summary>
public static class AuditAboutAccount
{
    public static string Detail(Guid accountId, string? reason = null) =>
        string.IsNullOrEmpty(reason) ? accountId.ToString("N") : $"{accountId:N}|{reason}";
}
