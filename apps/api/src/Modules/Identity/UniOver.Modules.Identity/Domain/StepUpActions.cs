using UniOver.BuildingBlocks.Web;

namespace UniOver.Modules.Identity.Domain;

/// <summary>
/// Ações perigosas do próprio módulo que pedem confirmação com a passkey. Cada módulo declara as suas ao usar a
/// política de confirmação; estes nomes são texto estável, gravado nas confirmações e na auditoria.
/// </summary>
public static class StepUpActions
{
    public const string PasskeyRemove = "identity.passkey-remove";

    /// <summary>Criar um convite de convidado: concede acesso a quem receber o link, então pede a passkey.</summary>
    public const string GuestInvite = "identity.guest-invite";

    /// <summary>Mudar as permissões de um convidado: concede (ou amplia) acesso, então pede a passkey.</summary>
    public const string PermissionsChange = "identity.permissions-change";

    /// <summary>Make an account an administrator of people, or take it back. Only the owner.</summary>
    public const string PeopleManagerChange = "identity.people-manager-change";
    public const string SystemSettingsChange = "identity.system-settings-change";

    /// <summary>Confirmar, no celular, a entrada de um computador pelo QR: dá uma sessão inteira a quem estiver na tela, então pede a passkey.</summary>
    public const string QrLoginApprove = "identity.qr-login-approve";

    /// <summary>Create an invite to the household: whoever has the link may join it.</summary>
    public const string HouseholdInvite = GuestStepUpActions.HouseholdInvite;

    /// <summary>Rename or delete the household, and give more to someone in it. Taking away asks for nothing.</summary>
    public const string HouseholdManage = GuestStepUpActions.HouseholdManage;

    /// <summary>Reservada para a confirmação forte da troca quando houver segundo fator cadastrado.</summary>
    public const string PasswordChange = "identity.password-change";
    public const string FactorManage = "identity.factor-manage";
    public const string PasswordRecovery = "identity.password-recovery";

    /// <summary>Do Devices (ADR 0041): agir na tela de bloqueio de um PC. Aqui só porque é de uso único.</summary>
    public const string PcUnlock = "devices.pc-unlock";

    /// <summary>From Devices (ADR 0046): connect to the Windows sign-in screen of a PC. Here only because it is single use.</summary>
    public const string PcPrelogon = "devices.pc-prelogon";

    /// <summary>The actions an administrator of people confirms too, with their own passkey.</summary>
    public static bool IsForPeopleManager(string? action) => action is GuestInvite or PermissionsChange;

    /// <summary>The actions of who holds a household, whatever the account: the administrator with the passkey, the others with the password.</summary>
    public static bool IsForHolder(string? action) => action is HouseholdInvite or HouseholdManage;

    /// <summary>Ações em que cada confirmação libera um pedido só: a política a gasta ao conferir.</summary>
    public static bool IsSingleUse(string action) => action is PcUnlock or PcPrelogon;

    /// <summary>The actions confirmed for one target only (<see cref="StepUpTarget"/>): without it nothing is asked nor accepted.</summary>
    public static bool NeedsTarget(string action) => action is PcPrelogon;

    /// <summary>O administrador confirma qualquer ação com a passkey; as outras contas, só as de <see cref="GuestPasskeyActions"/>.</summary>
    /// <param name="managesPeople">Whether the account is an administrator of people, who also confirms <see cref="IsForPeopleManager"/>.</param>
    public static bool CanConfirmWithPasskey(string? role, string? action, bool managesPeople = false) => role switch
    {
        AccountRoles.Owner => true,
        AccountRoles.Guest => GuestPasskeyActions.IsAllowed(action) || (managesPeople && IsForPeopleManager(action)),
        _ => false,
    };
}
