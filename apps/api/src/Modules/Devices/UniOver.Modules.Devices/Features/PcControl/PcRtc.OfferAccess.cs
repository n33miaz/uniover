using Microsoft.AspNetCore.Http;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.PcControl;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Security;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>As conferências que admitem uma oferta e resolvem o PC ou a TV que receberá o canal.</summary>
internal sealed partial class PcRtcHandler
{
    private IResult RefuseOffer(OfferContext offer, string reason, IResult problem, Guid? openedId = null)
    {
        LogAttachedRefusal(offer.Requested, reason, openedId, offer.Request.ParentSessionId);
        return problem;
    }

    private void LogAttachedRefusal(PcRtcScopes requested, string reason, Guid? openedId, Guid? parentSessionId)
    {
        // Só a oferta que pede a tela ou os arquivos é anotada, e só com códigos fixos e ids curtos: nunca o SDP, o token nem o texto do agente.
        if (requested.HasFlag(PcRtcScopes.Screen))
        {
            LogScreenOfferRefused(reason, ShortId(openedId), ShortId(parentSessionId));
        }
        else if (requested.HasFlag(PcRtcScopes.Files))
        {
            LogFilesOfferRefused(reason, ShortId(openedId), ShortId(parentSessionId));
        }
    }

    /// <summary>O que recusa a oferta antes de procurar o agente; <c>null</c> se nada a recusa.</summary>
    private async Task<IResult?> RefuseBeforeTargetAsync(OfferContext offer, CancellationToken cancellationToken)
    {
        // Falta menos que o piso do token de acesso: um canal de 60 s que sobrevive ao token que o autorizou não existe. O app
        // renova o token (o 401 faz isso) e oferece de novo.
        if (offer.Lifetime < MinLifetime)
        {
            return RefuseOffer(offer, "token_expiring", RemoteCareProblems.Unauthenticated());
        }

        // A tela só abre com a flag ligada e com a permissão própria (pc:screen, além de module:pc, conferida mais abaixo), do dono ou
        // do convidado que a recebeu; o computador continua sendo só o que a própria conta pareou. Os arquivos, do mesmo jeito, com a chave
        // e a permissão deles (pc:files, só do dono).
        if (offer.AsksAttached
            && await AttachedBlockAsync(
                offer.UserId, offer.SessionFamily, offer.Requested, offer.Request.ParentSessionId, cancellationToken) is { } blocked)
        {
            return RefuseOffer(
                offer, blocked,
                await PcProblems.RefusedByTimeAsync(grants, offer.UserId, cancellationToken) ?? PcProblems.DirectForbidden());
        }

        return null;
    }

    private async Task<OfferTargetResolution> ResolveOfferTargetAsync(OfferContext offer, CancellationToken cancellationToken)
    {
        var granted = PcRtcScopes.None;
        PcTarget? target = null;
        Guid? tvId = null;
        var allowed = false;
        var at = UtcNow();

        OfferTargetResolution Refused(string reason, IResult problem) =>
            new(null, PcRtcScopes.None, null, RefuseOffer(offer, reason, problem));

        // A TV: quem decide a permissão e a filiação é o módulo TV, agora; o agente do canal é o da TV.
        if (offer.Requested.HasFlag(PcRtcScopes.Tv) && tv is not null
            && await tv.ResolveAsync(offer.UserId, offer.Request.TvId, cancellationToken) is { } tvTarget)
        {
            allowed = true;
            if (await resolver.ResolveBySlugAsync(tvTarget.AgentSlug, cancellationToken) is { } tvAgent)
            {
                // Pelo caminho da TV também se sabe se o computador foi compartilhado com quem oferece (ver OpenOfferSession).
                target = tvAgent with { Shared = (await resolver.ReachAsync(offer.UserId, tvAgent.AgentId, cancellationToken))?.Shared };
                tvId = tvTarget.TvId;
                granted |= PcRtcScopes.Tv;
            }
        }

        // O PC: a permissão do módulo e o computador da própria pessoa. Se o canal já é do agente da TV, o PC só entra se for o mesmo.
        if ((offer.Requested.HasFlag(PcRtcScopes.Pc) || offer.IsAttached)
            && await grants.HasAsync(offer.UserId, AccessPermissions.PcModule, cancellationToken))
        {
            allowed = true;
            var pc = await resolver.ResolveAsync(offer.UserId, cancellationToken);
            at = UtcNow();

            // O PC de outra conta: a tela só com o escopo dela, e os arquivos nunca.
            if (pc is not null
                && (offer.Requested.HasFlag(PcRtcScopes.Files) && pc.IsShared
                    || offer.IsScreen && !await PcRtcRights.SeesTheScreenAsync(grants, offer.UserId, pc, cancellationToken)))
            {
                return Refused("not_shared", PcProblems.DirectForbidden());
            }

            if (pc?.EndOf(NeededIn(offer.IsScreen)) - at < MinAccessLeft)
            {
                // The TV, when it comes along, goes by itself.
                if (target is null)
                {
                    return Refused("access_ending", PcProblems.DirectUnavailable());
                }
            }
            else if (pc is not null && PcRtcOfferScopes.PcJoinsTarget(target?.Slug, pc.Slug))
            {
                target = pc;
                granted |= offer.Requested == PcRtcScopes.Files ? PcRtcScopes.Files : PcRtcOfferScopes.PcGrant(offer.IsScreen);
            }
            else if (pc is null && target is null)
            {
                return Refused("pc_unavailable", resolver.Missing());
            }
        }

        if (!allowed)
        {
            return Refused(
                "pc_permission_missing",
                await PcProblems.RefusedByTimeAsync(grants, offer.UserId, cancellationToken) ?? PcProblems.DirectForbidden());
        }

        if (target is null || granted == PcRtcScopes.None)
        {
            // A TV é dela mas o computador não existe mais (ou nunca conectou): é o mesmo "fora do ar" das outras rotas.
            return Refused("pc_unavailable", RemoteCareProblems.Offline());
        }

        return new OfferTargetResolution(target, granted, tvId, null, at);
    }

    /// <summary>O que impede a tela ou os arquivos antes de olhar o PC, na ordem da conferência; <c>null</c> se nada impede.</summary>
    private async Task<string?> AttachedBlockAsync(
        Guid userId, Guid? sessionFamily, PcRtcScopes requested, Guid? parentId, CancellationToken cancellationToken)
    {
        if (!PcRtcOfferScopes.IsAttached(requested))
        {
            return "mixed_scopes";
        }

        if (sessionFamily is null)
        {
            return "login_session_missing";
        }

        if (parentId is null || parentId == Guid.Empty)
        {
            return "parent_missing";
        }

        if (requested == PcRtcScopes.Files)
        {
            if (options?.Value.PcFiles != true)
            {
                return "files_disabled";
            }

            return await grants.HasAsync(userId, AccessPermissions.PcFiles, cancellationToken) ? null : "files_permission_missing";
        }

        if (screenFlag?.Enabled != true)
        {
            return "screen_disabled";
        }

        return await grants.HasAsync(userId, AccessPermissions.PcScreen, cancellationToken) ? null : "screen_permission_missing";
    }
}
