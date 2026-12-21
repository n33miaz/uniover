using Microsoft.AspNetCore.Authorization;
using UniOver.BuildingBlocks.Web;

namespace UniOver.Modules.Devices.Security;

/// <summary>Políticas de autorização do Devices que não são de um papel só.</summary>
internal static class PairingPolicies
{
    /// <summary>
    /// A aprovação do convidado para o próprio computador: qualquer conta ativa (dono ou convidado, nunca pausada nem
    /// revogada), sem depender de concessão do dono, e a confirmação recente da senha (<see cref="GuestStepUpActions.PairSelf"/>),
    /// presa à sessão e curta como a da passkey. O que nasce do pareamento é só da conta que aprovou. A confirmação é lida
    /// pelo Identity (que guarda as confirmações); aqui só se declara o requisito.
    /// </summary>
    public const string ApproveOwn = "devices:approve-own";

    /// <summary>A mesma regra de conta ativa, sem a confirmação da senha: conectar pelo QR ou pela página logada.</summary>
    public const string ApproveOwnPermissionOnly = "devices:approve-own-permission";

    public static void Configure(AuthorizationPolicyBuilder policy)
    {
        ArgumentNullException.ThrowIfNull(policy);
        ConfigurePermissionOnly(policy);
        policy.AddRequirements(new StepUpRequirement(GuestStepUpActions.PairSelf));
    }

    public static void ConfigurePermissionOnly(AuthorizationPolicyBuilder policy)
    {
        ArgumentNullException.ThrowIfNull(policy);
        policy.RequireAccountRole(AccountRoles.Owner, AccountRoles.Guest).RequireActiveAccount();
    }
}
