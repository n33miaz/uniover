using Microsoft.AspNetCore.Http;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.SharedKernel.Usage;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>Respostas de erro do controle do PC, com os <c>type</c> estáveis que a tela reconhece.</summary>
internal static class PcProblems
{
    public const string UnavailableType = "pc-unavailable";

    /// <summary>Nenhum computador tem o controle do PC ligado: a tela explica como ligar.</summary>
    public static IResult Unavailable() => Results.Problem(
        statusCode: StatusCodes.Status409Conflict,
        title: "Nenhum computador está com o controle do PC ligado.",
        type: ProblemDetailsExtensions.TypeBase + UnavailableType);

    public const string NotSharedType = "pc-not-shared";

    /// <summary>O PC é de outra conta e quem o pareou não compartilhou isto (ADR 0050), ou isto nunca se compartilha. Nada é enviado.</summary>
    public static IResult NotShared() => Results.Problem(
        statusCode: StatusCodes.Status403Forbidden,
        title: "O dono deste computador não compartilhou isto com você.",
        type: ProblemDetailsExtensions.TypeBase + NotSharedType);

    /// <summary>Falta a confirmação recente com a passkey: o app a pede e repete o pedido.</summary>
    public static IResult StepUpRequired(string action) => Results.Problem(
        statusCode: StatusCodes.Status403Forbidden,
        title: "Esta ação precisa da confirmação com a passkey.",
        type: ProblemDetailsExtensions.TypeBase + StepUp.RequiredProblemType,
        extensions: new Dictionary<string, object?> { ["code"] = StepUp.RequiredCode, ["action"] = action });

    public const string KeyUnsupportedType = "pc-key-unsupported";

    public const string CountdownGoneType = "pc-power-countdown-gone";

    /// <summary>O código do agente para o cancelamento de uma contagem que não é a que está correndo (nada foi cancelado).</summary>
    public const string CountdownGoneCode = "power_countdown_gone";

    /// <summary>
    /// O cancelamento era de uma contagem que já acabou (cancelada no PC, recusada, perdida) ou que a API não sabe estar correndo naquele
    /// agente: nada foi cancelado, e a contagem que estiver correndo segue. A tela para de oferecer o botão.
    /// </summary>
    public static IResult CountdownGone() => Results.Problem(
        statusCode: StatusCodes.Status409Conflict,
        title: "Essa contagem já terminou. Nada foi cancelado.",
        type: ProblemDetailsExtensions.TypeBase + CountdownGoneType);

    public const string PowerAfterAccessType = "pc-power-after-access";

    /// <summary>O PC foi recebido com um fim, e ele desligaria depois desse instante: nada é enviado.</summary>
    public static IResult PowerAfterAccess() => Results.Problem(
        statusCode: StatusCodes.Status409Conflict,
        title: "O seu acesso a este computador acaba antes dessa hora. Nada foi enviado.",
        type: ProblemDetailsExtensions.TypeBase + PowerAfterAccessType);

    public const string ForcedCloseType = "pc-power-forced-close";

    /// <summary>
    /// A folha não avisou do fechamento forçado, mas o agente que receberia o desligamento ou o reinício não declarou que pede sem forçar:
    /// nada é enviado, para o trabalho aberto não se perder sem aviso. Relido o estado, a folha passa a avisar.
    /// </summary>
    public static IResult ForcedCloseUnannounced() => Results.Problem(
        statusCode: StatusCodes.Status409Conflict,
        title: "Este PC pode fechar os programas sem pedir para salvar. Nada foi enviado.",
        type: ProblemDetailsExtensions.TypeBase + ForcedCloseType);

    /// <summary>
    /// O pedido precisa de uma mensagem v2 (<c>pc.key.v2</c>, <c>pc.text.v2</c> ou <c>pc.click.v2</c>: tecla nova, repetição, segurar, apagar e digitar, clique com modificador) e o agente deste PC é de antes
    /// dela: nada é enviado (o esquema fechado dele recusaria a mensagem e o toque morreria sem explicação). A tela mostra
    /// "atualize o agente do PC".
    /// </summary>
    public static IResult KeyUnsupported() => Results.Problem(
        statusCode: StatusCodes.Status409Conflict,
        title: "O agente deste PC é antigo demais para este comando. Atualize o agente do PC.",
        type: ProblemDetailsExtensions.TypeBase + KeyUnsupportedType);

    /// <summary>
    /// As repetições de teclas num minuto passaram do teto da conta: <c>repeat</c> conta cada aperto, e não um por pedido.
    /// Soltar um modificador nunca entra na conta.
    /// </summary>
    public static IResult KeyBudgetExceeded() => Results.Problem(
        statusCode: StatusCodes.Status429TooManyRequests,
        title: "Muitas teclas seguidas. Espere um instante.",
        type: ProblemDetailsExtensions.TypeBase + ProblemDetailsExtensions.RateLimited);

    public const string DeviceDeniedType = "pc-device-denied";

    public const string DevicePendingType = "pc-device-pending";

    public const string DeviceUnknownType = "pc-device-unknown";

    /// <summary>O código do agente: o comando veio sem aparelho enquanto ele ainda não sabe se a API faz a aprovação (negociação em curso).</summary>
    public const string DeviceUnknownCode = "device_unknown";

    /// <summary>O código do agente: o dono recusou, no PC, este aparelho.</summary>
    public const string DeviceDeniedCode = "device_denied";

    /// <summary>O código do agente: a pergunta ao dono ainda está aberta no PC.</summary>
    public const string DevicePendingCode = "device_pending";

    /// <summary>
    /// O aparelho não foi aprovado pelo dono no PC: 403 claro, com o tipo que diz se ainda aguarda ou se foi recusado. É um erro de
    /// permissão do aparelho, não do usuário: a conta tem a permissão do módulo.
    /// </summary>
    public static IResult DeviceRefused(string agentCode) => agentCode switch
    {
        DeviceDeniedCode => Results.Problem(
            statusCode: StatusCodes.Status403Forbidden,
            title: "O dono do PC não permitiu este aparelho.",
            type: ProblemDetailsExtensions.TypeBase + DeviceDeniedType),
        DeviceUnknownCode => Results.Problem(
            statusCode: StatusCodes.Status403Forbidden,
            title: "O PC ainda não identificou este aparelho. Tente de novo.",
            type: ProblemDetailsExtensions.TypeBase + DeviceUnknownType),
        _ => Results.Problem(
            statusCode: StatusCodes.Status403Forbidden,
            title: "Aguardando o dono permitir este aparelho na tela do PC.",
            type: ProblemDetailsExtensions.TypeBase + DevicePendingType),
    };

    public static bool IsDeviceRefusal(string? agentCode) => agentCode is DeviceDeniedCode or DevicePendingCode or DeviceUnknownCode;

    public const string DirectUnavailableType = "pc-direct-unavailable";

    /// <summary>O PC não declara o canal direto (agente anterior, ou a biblioteca não está instalada): o app segue pela nuvem.</summary>
    public static IResult DirectUnavailable() => Results.Problem(
        statusCode: StatusCodes.Status409Conflict,
        title: "Este computador não oferece o canal direto.",
        type: ProblemDetailsExtensions.TypeBase + DirectUnavailableType);

    public const string DirectBusyType = "pc-direct-busy";

    /// <summary>
    /// O canal do computador está com outra pessoa (o dono usando o PC, por exemplo) e um convidado nunca o toma: o app segue pela nuvem e
    /// tenta de novo mais tarde, sem tratar como falha da conta.
    /// </summary>
    public static IResult DirectBusy() => Results.Problem(
        statusCode: StatusCodes.Status409Conflict,
        title: "O canal direto deste computador está em uso por outra pessoa.",
        type: ProblemDetailsExtensions.TypeBase + DirectBusyType);

    public const string DirectForbiddenType = "pc-direct-forbidden";

    /// <summary>A pessoa não pode levar nada pelo canal agora (sem a permissão pedida ou sem a TV): o app fica na nuvem, que também a recusaria.</summary>
    public static IResult DirectForbidden() => Results.Problem(
        statusCode: StatusCodes.Status403Forbidden,
        title: "Você não tem acesso ao canal direto deste computador.",
        type: ProblemDetailsExtensions.TypeBase + DirectForbiddenType);

    /// <summary>
    /// A conta tem o PC, mas os limites de uso (ADR 0051) o fecharam por agora. É só para quem pergunta a permissão por conta própria: nas
    /// rotas que a pedem na política, a recusa já sai assim, e com a hora em que reabre.
    /// </summary>
    public static IResult OutOfTime() => Results.Problem(
        statusCode: StatusCodes.Status403Forbidden,
        title: "O tempo de uso do PC acabou ou está fora do horário permitido.",
        type: ProblemDetailsExtensions.TypeBase + UsageTimeRefusal.ProblemType);

    /// <summary>
    /// <see cref="OutOfTime"/> se foi o tempo que fechou o PC para a conta: ela ainda tem a permissão, e a conferência a recusa. Nulo se o
    /// motivo é outro.
    /// </summary>
    public static async Task<IResult?> RefusedByTimeAsync(IAccessGrants grants, Guid userId, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(grants);
        return (await grants.GetAsync(userId, cancellationToken)).Contains(AccessPermissions.PcModule, StringComparer.Ordinal)
            && !await grants.HasAsync(userId, AccessPermissions.PcModule, cancellationToken)
                ? OutOfTime()
                : null;
    }

    public const string DirectExpiredType = "pc-direct-expired";

    /// <summary>A sessão do canal direto não existe mais (venceu a janela de negociação, ou nunca foi desta pessoa).</summary>
    public static IResult DirectExpired() => Results.Problem(
        statusCode: StatusCodes.Status410Gone,
        title: "A sessão do canal direto acabou.",
        type: ProblemDetailsExtensions.TypeBase + DirectExpiredType);

    public const string DirectRevokedType = "pc-direct-revoked";

    /// <summary>A pessoa perdeu o acesso (sessão encerrada, senha trocada, permissão retirada) enquanto o canal era negociado: nada dele vale.</summary>
    public static IResult DirectRevoked() => Results.Problem(
        statusCode: StatusCodes.Status409Conflict,
        title: "O acesso mudou enquanto o canal direto abria. Entre de novo.",
        type: ProblemDetailsExtensions.TypeBase + DirectRevokedType);

    public const string ReconnectingType = "agent-reconnecting";

    /// <summary>
    /// O PC aparece conectado (a presença segue verde na graça depois de uma queda) mas não há sessão viva agora: o comando não
    /// foi enviado nem será entregue depois. A tela mostra "reconectando", e não "desconectado".
    /// </summary>
    public static IResult Reconnecting() => Results.Problem(
        statusCode: StatusCodes.Status503ServiceUnavailable,
        title: "O PC está reconectando. Tente de novo em instantes.",
        type: ProblemDetailsExtensions.TypeBase + ReconnectingType);

    /// <summary>
    /// Falha de entrega do gateway como resposta HTTP. Só se chega aqui com o PC mostrado como conectado (sem isso o pedido já
    /// voltou como "desconectado"), então "sem sessão" é a queda que ainda está na graça: reconectando.
    /// </summary>
    public static IResult FromGateway(UniOver.SharedKernel.Error error)
    {
        ArgumentNullException.ThrowIfNull(error);
        return error.Code switch
        {
            AgentErrors.OfflineCode => Reconnecting(),
            AgentErrors.StalledCode => Stalled(),
            _ => RemoteCareProblems.FromGateway(error),
        };
    }

    /// <summary>
    /// O PC está conectado, mas mudo (laço parado): o comando não saiu. Mesmo tipo do "reconectando", que a tela de antes já
    /// entende sem marcar o PC como desconectado; a de agora lê <c>stalled</c> e diz "PC lento".
    /// </summary>
    public static IResult Stalled() => Results.Problem(
        statusCode: StatusCodes.Status503ServiceUnavailable,
        title: "O PC está lento e não respondeu. Tente de novo em instantes.",
        type: ProblemDetailsExtensions.TypeBase + ReconnectingType,
        extensions: new Dictionary<string, object?> { ["stalled"] = true });
}
