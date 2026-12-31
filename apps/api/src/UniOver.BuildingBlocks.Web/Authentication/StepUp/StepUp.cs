using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Authorization;

namespace UniOver.BuildingBlocks.Web;

/// <summary>
/// Exige que a sessão tenha confirmado uma ação perigosa com a passkey há pouco tempo. Quem usa escreve só
/// <c>.RequireAuthorization(StepUp.Policy("devices.pair-approve"))</c>: o módulo dono da confirmação (Identity) é quem
/// resolve a política pelo nome, então nenhum outro módulo precisa referenciá-lo.
/// </summary>
public static partial class StepUp
{
    /// <summary>Prefixo do nome da política; o provedor do Identity reconhece nomes que o têm.</summary>
    public const string PolicyPrefix = "stepup:";

    public const int MaxActionLength = 64;

    /// <summary>Tipo (sufixo de URL) do erro 403 que manda o cliente abrir o fluxo de confirmação.</summary>
    public const string RequiredProblemType = "step-up-required";

    /// <summary>Valor da extensão <c>code</c> do mesmo erro.</summary>
    public const string RequiredCode = "step_up_required";

    [GeneratedRegex(@"^[a-z0-9]+([.-][a-z0-9]+)*\z", RegexOptions.CultureInvariant, matchTimeoutMilliseconds: 200)]
    private static partial Regex ActionPattern();

    /// <summary>Minúsculas, dígitos e separadores <c>.</c> ou <c>-</c> entre eles, até 64 caracteres.</summary>
    public static bool IsValidAction(string? action) =>
        action is { Length: > 0 and <= MaxActionLength } && ActionPattern().IsMatch(action);

    /// <summary>Nome da política que exige confirmação de <paramref name="action"/>.</summary>
    /// <exception cref="ArgumentException">Ação fora do formato: melhor falhar ao mapear a rota do que gerar uma rota que nunca libera.</exception>
    public static string Policy(string action)
    {
        if (!IsValidAction(action))
        {
            throw new ArgumentException(
                "Ação de confirmação inválida: use minúsculas, dígitos e '.' ou '-', até 64 caracteres.", nameof(action));
        }

        return PolicyPrefix + action;
    }

    /// <summary>Extrai a ação de um nome de política; falso se não for uma política de confirmação.</summary>
    public static bool TryGetAction(string? policyName, out string action)
    {
        action = string.Empty;
        if (policyName is null || !policyName.StartsWith(PolicyPrefix, StringComparison.Ordinal))
        {
            return false;
        }

        var candidate = policyName[PolicyPrefix.Length..];
        if (!IsValidAction(candidate))
        {
            return false;
        }

        action = candidate;
        return true;
    }
}

/// <summary>
/// Requisito de uma confirmação válida da <see cref="Action"/> na sessão atual. O tratamento fica no Identity
/// (a autorização é avaliada no módulo que guarda as confirmações).
/// </summary>
public sealed class StepUpRequirement(string action) : IAuthorizationRequirement
{
    public string Action { get; } = action;
}

/// <summary>
/// What a confirmation is for, when the action asks for one per target: the module that checks it passes this as the resource of the
/// authorization, and only the confirmation asked for the same target is worth.
/// </summary>
public sealed record StepUpTarget(Guid Id);

/// <summary>
/// Ações que uma conta de CONVIDADO confirma com a senha de novo. A lista é fechada de propósito: a senha nunca vira um
/// atalho para as ações que pedem passkey (as do próprio convidado estão em <see cref="GuestPasskeyActions"/>). Cada ação
/// aqui só vale na rota que a exige, e a rota limita o que o convidado alcança (a própria TV e a própria família, nada além).
/// </summary>
public static class GuestStepUpActions
{
    /// <summary>Aprovar o pareamento de um computador como a própria TV (<c>POST /devices/pairing/approve-own</c>).</summary>
    public const string PairSelf = "devices.pair-self";

    /// <summary>Create an invite to the family of the account.</summary>
    public const string HouseholdInvite = "identity.household-invite";

    /// <summary>Change the family of the account, or give more to someone in it.</summary>
    public const string HouseholdManage = "identity.household-manage";

    public static IReadOnlyList<string> All { get; } = [PairSelf, HouseholdInvite, HouseholdManage];

    public static bool IsAllowed(string? action) => action is not null && All.Contains(action, StringComparer.Ordinal);
}

/// <summary>
/// Ações que uma conta de CONVIDADO confirma com a passkey dela (ADR 0042). A lista é fechada: as rotas de confirmação e a
/// política de cada ação recusam o convidado em qualquer outra, então uma ação nova nasce só do administrador.
/// </summary>
public static class GuestPasskeyActions
{
    /// <summary>Agir na tela de bloqueio do PC que a própria conta pareou.</summary>
    public const string PcUnlock = "devices.pc-unlock";

    /// <summary>Connect to the Windows sign-in screen of the PC the account itself paired (ADR 0046).</summary>
    public const string PcPrelogon = "devices.pc-prelogon";

    /// <summary>Trocar arquivos com o PC que a própria conta pareou.</summary>
    public const string PcFiles = "devices.pc-files";

    /// <summary>Remover uma passkey da própria conta.</summary>
    public const string PasskeyRemove = "identity.passkey-remove";

    /// <summary>Confirmar a entrada por QR: a conta que tem passkey precisa dela, senão perderia o QR.</summary>
    public const string QrLoginApprove = "identity.qr-login-approve";

    public static IReadOnlyList<string> All { get; } = [PcUnlock, PcPrelogon, PcFiles, PasskeyRemove, QrLoginApprove];

    public static bool IsAllowed(string? action) => action is not null && All.Contains(action, StringComparer.Ordinal);
}
