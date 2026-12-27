namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>Uma sessão do canal direto, como a API a conhece: de quem é, de qual PC, e quando a negociação começou.</summary>
/// <param name="SessionFamily">A sessão (família do refresh) que abriu o canal: ela acabando, o canal fecha junto.</param>
/// <param name="RevokePending">A revogação não alcançou o agente (ele estava fora): refeita assim que ele volta.</param>
/// <param name="Scopes">O que o canal pode levar: o que a pessoa podia no instante da oferta (o PC e/ou a TV).</param>
/// <param name="Restored">Reconstruída depois de a API reiniciar: o PC pode ter uma tela ligada a este canal que o registro ainda não conhece.</param>
/// <param name="TvId">A TV do escopo <c>tv</c> (a trilha e a revogação da TV a usam); nula sem o escopo.</param>
internal sealed record PcRtcSession(
    Guid Id,
    Guid UserId,
    Guid AgentId,
    string AgentSlug,
    DateTimeOffset OpenedAt,
    Guid? SessionFamily = null,
    bool RevokePending = false,
    PcRtcScopes Scopes = PcRtcScopes.Pc,
    Guid? TvId = null,
    Guid? ParentSessionId = null,
    DateTimeOffset? NegotiatedUntil = null,
    bool Restored = false);

/// <summary>O que o registro fez com a sessão que o agente disse ter aberto.</summary>
internal enum PcRtcRestoreOutcome
{
    /// <summary>A API não a tinha: foi reconstruída e agora precisa ser conferida.</summary>
    Restored,

    /// <summary>A API já a tinha, íntegra: segue como está (e precisa ser conferida de novo).</summary>
    Known,

    /// <summary>Não vale: já foi fechada, está marcada para revogação ou o registro diz que é de outra pessoa.</summary>
    Closed,

    /// <summary>Outra sessão ocupa este PC agora: o agente a troca, então a dele sai.</summary>
    Replaced,
}

/// <summary>O que o registro fez com a extensão da tela que o agente confirmou.</summary>
internal enum PcRtcExtension
{
    /// <summary>A tela segue pelo período novo, ligada ao canal de controle do pedido.</summary>
    Extended,

    /// <summary>Só o canal de controle saiu do registro no meio: a tela fica como estava, à espera do seguinte.</summary>
    ChannelGone,

    /// <summary>A tela, ou o canal dela, já não vale.</summary>
    Refused,
}

internal sealed record PcRtcRestore(PcRtcRestoreOutcome Outcome, PcRtcSession? Session);
