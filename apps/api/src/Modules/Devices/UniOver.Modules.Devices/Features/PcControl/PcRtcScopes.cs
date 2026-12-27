using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Tv.Contracts;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>
/// O que um canal direto pode levar: o PC (ponteiro, teclado, mídia) e/ou as teclas e o texto da TV do agente. A tela e os arquivos vão
/// cada um num canal próprio, ligado ao de controle (ver <see cref="PcRtcOfferScopes.IsAttached"/>).
/// </summary>
[Flags]
internal enum PcRtcScopes
{
    None = 0,
    Pc = 1,
    Tv = 2,
    Screen = 8,
    Files = 16,
}

internal static class PcRtcScopeNames
{
    public const string Pc = "pc";
    public const string Tv = "tv";
    public const string Screen = "screen";
    public const string Files = "files";

    /// <summary>Os nomes do contrato, na ordem fixa (<c>pc</c> antes de <c>tv</c>).</summary>
    public static string[] ToWire(PcRtcScopes scopes) =>
    [
        .. scopes.HasFlag(PcRtcScopes.Pc) ? [Pc] : Array.Empty<string>(),
        .. scopes.HasFlag(PcRtcScopes.Tv) ? [Tv] : Array.Empty<string>(),
        .. scopes.HasFlag(PcRtcScopes.Screen) ? [Screen] : Array.Empty<string>(),
        .. scopes.HasFlag(PcRtcScopes.Files) ? [Files] : Array.Empty<string>(),
    ];

    /// <summary>Sem a lista, o pedido é só do PC (o app anterior ao escopo); nome desconhecido vira <see cref="PcRtcScopes.None"/>.</summary>
    public static PcRtcScopes Parse(IEnumerable<string>? names)
    {
        if (names is null)
        {
            return PcRtcScopes.Pc;
        }

        var scopes = PcRtcScopes.None;
        foreach (var name in names)
        {
            scopes |= name switch
            {
                Pc => PcRtcScopes.Pc,
                Tv => PcRtcScopes.Tv,
                Screen => PcRtcScopes.Screen,
                Files => PcRtcScopes.Files,
                _ => PcRtcScopes.None,
            };
        }

        return scopes;
    }
}

/// <summary>As decisões puras sobre o conjunto de escopos de uma oferta, já com os fatos conferidos pelo chamador.</summary>
internal static class PcRtcOfferScopes
{
    /// <summary>
    /// O canal é da tela ou dos arquivos: exclusivo, ligado a um canal de controle já aberto pelo mesmo login, sem bilhete de reconciliação
    /// e fora da conta de "um canal por PC" (o de controle segue ao lado).
    /// </summary>
    public static bool IsAttached(PcRtcScopes scopes) => scopes is PcRtcScopes.Screen or PcRtcScopes.Files;

    /// <summary>O escopo da TV só vai a quem declara <c>tv.rtc.v1</c>; sem ele a TV sai do conjunto (e do id) e segue pela nuvem.</summary>
    public static (PcRtcScopes Granted, Guid? TvId) WithoutUnsupportedTv(PcRtcScopes granted, Guid? tvId, bool targetHasTvCapability) =>
        granted.HasFlag(PcRtcScopes.Tv) && !targetHasTvCapability
            ? (granted & ~PcRtcScopes.Tv, null)
            : (granted, tvId);

    /// <summary>
    /// A aprovação do aparelho é só do controle do PC: quando a oferta também leva a TV, o PC sai do conjunto e a TV segue;
    /// sem a TV, a oferta é recusada (<c>Refused</c>) e o conjunto não muda.
    /// </summary>
    public static (PcRtcScopes Granted, bool WithPc, bool Refused) AfterDeviceRefusal(PcRtcScopes granted, bool withPc) =>
        granted.HasFlag(PcRtcScopes.Tv)
            ? (granted & ~PcRtcScopes.Pc, false, false)
            : (granted, withPc, true);

    /// <summary>O PC entra no conjunto se for o único alvo ou o mesmo agente já escolhido pela TV; a tela entra no lugar do PC.</summary>
    public static bool PcJoinsTarget(string? targetSlug, string pcSlug) =>
        targetSlug is null || string.Equals(pcSlug, targetSlug, StringComparison.Ordinal);

    public static PcRtcScopes PcGrant(bool isScreen) => isScreen ? PcRtcScopes.Screen : PcRtcScopes.Pc;

    /// <summary>Sem o escopo da TV a oferta é a de sempre (sem o campo): é a única que um agente anterior entende.</summary>
    public static string[]? OfferWireScopes(PcRtcScopes granted) =>
        granted == PcRtcScopes.Pc ? null : PcRtcScopeNames.ToWire(granted);

    /// <summary>A recusa do aparelho só se refaz para a TV quando a oferta tinha o PC E a TV; só a TV não passa pela aprovação do aparelho.</summary>
    public static bool RetriesAsTvOnly(PcRtcScopes granted) =>
        granted.HasFlag(PcRtcScopes.Pc) && granted.HasFlag(PcRtcScopes.Tv);

    /// <summary>Só o canal do PC/TV (nunca o da tela nem o dos arquivos), com sessão de login e agente que declara a reconciliação, leva bilhete assinado.</summary>
    public static bool IsReconcilable(bool isAttached, bool hasTickets, Guid? sessionFamily, IReadOnlyList<string> capabilities) =>
        !isAttached && hasTickets
        && sessionFamily is not null
        && capabilities.Contains(PcMessages.RtcReconcileCapability, StringComparer.Ordinal);
}

/// <summary>
/// A regra única de "a pessoa ainda pode levar isto pelo canal deste PC": a oferta a usa depois de o agente aceitar, e o reconcile a usa
/// para cada sessão que o agente diz ter aberto. Escopo a escopo: o PC é o módulo <c>module:pc</c> E um computador da própria pessoa,
/// ou compartilhado com ela e dentro dos escopos (o do
/// canal, não o que ela usaria agora: com dois PCs, o canal do segundo não cai porque o primeiro é o escolhido); a TV
/// é a que o módulo TV diz que ela pode controlar agora, e que é controlada por este mesmo agente. An access that ends before the channel
/// (<c>lives</c>) does not carry it.
/// </summary>
internal static class PcRtcRights
{
    /// <summary>O subconjunto de <paramref name="scopes"/> que ainda vale para <paramref name="userId"/> neste agente.</summary>
    public static async Task<PcRtcScopes> StillValidAsync(
        PcAgentResolver resolver,
        IAccessGrants grants,
        ITvDirectChannels? tv,
        Guid userId,
        PcRtcScopes scopes,
        Guid? tvId,
        string agentSlug,
        CancellationToken cancellationToken,
        DateTimeOffset? lives = null)
    {
        ArgumentNullException.ThrowIfNull(resolver);
        ArgumentNullException.ThrowIfNull(grants);

        var valid = PcRtcScopes.None;
        if ((scopes & (PcRtcScopes.Pc | PcRtcScopes.Screen | PcRtcScopes.Files)) != PcRtcScopes.None
            && await grants.HasAsync(userId, AccessPermissions.PcModule, cancellationToken)
            && await resolver.ReachBySlugAsync(userId, agentSlug, cancellationToken) is { } pc
            && pc.Allows(PcMemberScopes.Control)
            && !(pc.EndOf(PcMemberScopes.Control) < lives))
        {
            valid |= scopes & PcRtcScopes.Pc;
            // A tela tem permissão própria: ela nunca vem de carona com o módulo, nem junto do escopo do PC.
            if (scopes.HasFlag(PcRtcScopes.Screen)
                && !(pc.EndOf(PcMemberScopes.Screen) < lives)
                && await SeesTheScreenAsync(grants, userId, pc, cancellationToken))
            {
                valid |= PcRtcScopes.Screen;
            }

            // Os arquivos também: a permissão é própria, e o módulo do PC nunca a traz. E são só de quem pareou o PC.
            if (scopes.HasFlag(PcRtcScopes.Files) && !pc.IsShared && await grants.HasAsync(userId, AccessPermissions.PcFiles, cancellationToken))
            {
                valid |= PcRtcScopes.Files;
            }
        }

        if (scopes.HasFlag(PcRtcScopes.Tv)
            && tv is not null
            && tvId is not null
            && await tv.ResolveAsync(userId, tvId, cancellationToken) is { } target
            && target.TvId == tvId
            && string.Equals(target.AgentSlug, agentSlug, StringComparison.Ordinal))
        {
            valid |= PcRtcScopes.Tv;
        }

        return valid;
    }

    /// <summary>
    /// The screen of this PC: the scope and the permission. The one that came with a PC of the family serves that PC only, so for any other
    /// it has to be stored in the account.
    /// </summary>
    public static async Task<bool> SeesTheScreenAsync(IAccessGrants grants, Guid userId, PcTarget pc, CancellationToken cancellationToken) =>
        pc.Allows(PcMemberScopes.Screen)
        && (pc.Family?.Scopes.HasFlag(PcMemberScopes.Screen) == true
            ? await grants.HasAsync(userId, AccessPermissions.PcScreen, cancellationToken)
            : await grants.HasOwnAsync(userId, AccessPermissions.PcScreen, cancellationToken));
}
