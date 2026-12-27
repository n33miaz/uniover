using Microsoft.AspNetCore.Http;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Security;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>O pedido para a tela aberta seguir por mais um período: o canal de controle de agora, o mesmo ou o seguinte a uma queda.</summary>
internal sealed record PcRtcExtendRequest(Guid? ParentSessionId = null);

/// <summary>Por quantos segundos, a contar do pedido, a tela vale sem outra confirmação.</summary>
internal sealed record PcRtcExtendResponse(int ExpiresInSeconds);

/// <summary>
/// A tela aberta segue por mais um período sem oferta nova: o par, o processo no PC e a imagem são os mesmos. Cada período pede as MESMAS
/// conferências da oferta (a flag, a permissão, a sessão de login, o PC, o aparelho e o canal de controle), e só depois delas o agente
/// recebe o prazo novo. Sem a confirmação a tela termina no prazo que já tinha.
/// </summary>
internal sealed partial class PcRtcHandler
{
    /// <summary>O agente só confere e troca um prazo: a resposta é imediata, e o app tenta de novo dentro do tempo que resta.</summary>
    public static readonly TimeSpan ExtendTimeout = TimeSpan.FromSeconds(5);

    /// <summary>O código com que um agente anterior a <c>pc.rtc.extend.v1</c> recusa a mensagem que não conhece.</summary>
    public const string UnknownMessageCode = "invalid_message";

    public async Task<IResult> ExtendAsync(
        Guid userId,
        Guid? sessionFamily,
        TimeSpan lifetime,
        Guid sessionId,
        Guid parentId,
        ClientInfo client,
        CancellationToken cancellationToken)
    {
        if (lifetime < MinLifetime)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        if (await AttachedBlockAsync(userId, sessionFamily, PcRtcScopes.Screen, parentId, cancellationToken) is not null
            || !await grants.HasAsync(userId, AccessPermissions.PcModule, cancellationToken))
        {
            return await PcProblems.RefusedByTimeAsync(grants, userId, cancellationToken) ?? PcProblems.DirectForbidden();
        }

        if (await resolver.ResolveAsync(userId, cancellationToken) is not { } target)
        {
            return resolver.Missing();
        }

        if (!await PcRtcRights.SeesTheScreenAsync(grants, userId, target, cancellationToken))
        {
            return PcProblems.DirectForbidden();
        }

        // What is left of the access is compared here, and the new period counts from this instant.
        var issuedAt = UtcNow();
        if (target.EndOf(NeededIn(isScreen: true)) is { } end && end - issuedAt < lifetime)
        {
            lifetime = end - issuedAt;
            if (lifetime < MinAccessLeft)
            {
                return PcProblems.DirectUnavailable();
            }
        }

        var origin = origins.Read();
        var check = PcRtcOfferChecks.Check(target, PcRtcScopes.Screen, null, isScreen: true, origin, deviceStates.RefusalFor);
        if (check.IsRefused)
        {
            return check.Problem!;
        }

        // Já no registro antes de o agente receber o prazo novo: uma revogação que chegue no meio a encontra e a fecha.
        if (sessions.ScreenToExtend(sessionId, userId, target.AgentId, target.Slug, sessionFamily, parentId, out _) is not { } session)
        {
            return PcProblems.DirectExpired();
        }

        var maxLifetime = MaxLifetimeSeconds(lifetime, isScreen: true);
        var message = PcMessages.WithOrigin(
            PcMessages.RtcExtend(sessionId, parentId, maxLifetime), target.Capabilities, origin, withOperation: false);
        var reply = await gateway.RequestAsync(target.Slug, message, ExtendTimeout, cancellationToken);
        if (reply.IsFailure)
        {
            // Sem resposta, o agente pode ter aplicado o prazo: a sessão que o app declarou fica no registro, com o login dela, para uma
            // revogação ou o canal de outro login a fechar.
            return PcProblems.FromGateway(reply.Error);
        }

        if (!reply.Value.Ok)
        {
            // O agente disse que não é a tela dele: a sessão que só o app declarou, e ninguém confirmou, não fica no registro.
            if (session.NegotiatedUntil is null)
            {
                sessions.TakeOwned(sessionId, userId);
            }

            return ExtendRefused(reply.Value.Error?.Code);
        }

        // A permissão pode ter caído enquanto o agente respondia: a mesma regra de quando ele aceita uma oferta.
        var extension = await PcRtcRights.StillValidAsync(
            resolver, grants, tv, userId, PcRtcScopes.Screen, null, target.Slug, cancellationToken,
            issuedAt + TimeSpan.FromSeconds(maxLifetime)) == PcRtcScopes.Screen
                ? sessions.FinishExtension(session.Id, userId, issuedAt + TimeSpan.FromSeconds(maxLifetime), parentId)
                : PcRtcExtension.Refused;
        if (extension == PcRtcExtension.ChannelGone)
        {
            // Só o canal de controle caiu no meio: a tela espera o próximo no PC, e o app pede de novo por ele.
            return PcProblems.DirectExpired();
        }

        if (extension == PcRtcExtension.Refused)
        {
            await CloseWithoutRequestAsync(target.Slug, sessionId);
            if (sessions.TakeOwned(sessionId, userId) is { } ended)
            {
                // Ainda no registro: a revogação não a tinha fechado, e o fim da visualização é gravado aqui.
                audit.Add(PcRtcAudit.ClosedEvent(ended), client, agentId: ended.AgentId, userId: ended.UserId);
                await db.SaveChangesAsync(cancellationToken);
            }

            return await PcProblems.RefusedByTimeAsync(grants, userId, cancellationToken) ?? PcProblems.DirectForbidden();
        }

        return TypedResults.Ok(new PcRtcExtendResponse(maxLifetime));
    }

    /// <summary>
    /// O que a recusa do agente diz ao app: ele não conhece a mensagem (409: o app renova por oferta), o aparelho não vale mais (403) ou
    /// a tela que ele tem já não é esta (410). A tela aberta segue como estava, até o prazo dela.
    /// </summary>
    internal static IResult ExtendRefused(string? code)
    {
        if (string.Equals(code, UnknownMessageCode, StringComparison.Ordinal))
        {
            return PcProblems.DirectUnavailable();
        }

        return PcProblems.IsDeviceRefusal(code) ? PcProblems.DeviceRefused(code!) : PcProblems.DirectExpired();
    }
}
