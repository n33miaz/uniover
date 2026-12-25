using Microsoft.AspNetCore.Http;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Features.RemoteCare;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>
/// O resultado das conferências do agente escolhido para uma oferta: ou a recusa (<see cref="Problem"/>, com o código fixo
/// <see cref="Reason"/> para o registro; <c>null</c> quando a recusa não é anotada), ou os escopos e o PC como ficaram.
/// </summary>
internal sealed record PcRtcOfferCheck(PcRtcScopes Granted, Guid? TvId, bool WithPc, IResult? Problem = null, string? Reason = null)
{
    public bool IsRefused => Problem is not null;
}

/// <summary>
/// As conferências do agente escolhido para a oferta, na ordem da oferta: presença, canal direto, capacidades e a aprovação do
/// aparelho. Sem I/O: o chamador entrega os fatos já lidos, e o que for recusa volta como valor.
/// </summary>
internal static class PcRtcOfferChecks
{
    public static PcRtcOfferCheck Check(
        PcTarget target,
        PcRtcScopes granted,
        Guid? tvId,
        bool isScreen,
        PcOrigin origin,
        Func<string, string, string?> deviceRefusalFor)
    {
        ArgumentNullException.ThrowIfNull(target);
        ArgumentNullException.ThrowIfNull(origin);
        ArgumentNullException.ThrowIfNull(deviceRefusalFor);

        PcRtcOfferCheck Refused(string reason, IResult problem) => new(granted, tvId, false, problem, reason);

        // A tela e os arquivos têm as mesmas exigências: a capacidade própria, o aparelho e a aprovação dele no PC.
        var isFiles = granted == PcRtcScopes.Files;
        var isAttached = isScreen || isFiles;

        if (!target.Connected)
        {
            return Refused("agent_offline", RemoteCareProblems.Offline());
        }

        if (!OffersDirect(target))
        {
            return Refused("direct_unsupported", PcProblems.DirectUnavailable());
        }

        if (isScreen && !target.Capabilities.Contains(PcMessages.ScreenRtcCapability, StringComparer.Ordinal))
        {
            return Refused("screen_unsupported", PcProblems.DirectUnavailable());
        }

        if (isFiles && !target.Capabilities.Contains(PcMessages.FilesCapability, StringComparer.Ordinal))
        {
            return Refused("files_unsupported", PcProblems.DirectUnavailable());
        }

        // O escopo da TV só vai a quem declara `tv.rtc.v1` (o esquema da oferta de um agente anterior é fechado); sem ele a TV segue pela nuvem.
        if (granted.HasFlag(PcRtcScopes.Tv))
        {
            (granted, tvId) = PcRtcOfferScopes.WithoutUnsupportedTv(
                granted, tvId, target.Capabilities.Contains(PcMessages.TvRtcCapability, StringComparer.Ordinal));
            if (granted == PcRtcScopes.None)
            {
                return new PcRtcOfferCheck(granted, tvId, false, PcProblems.DirectUnavailable());
            }
        }

        // Um aparelho que o PC já avisou estar pendente ou recusado nem chega a mexer no canal de outro aparelho. Só vale para o PC: o canal só
        // da TV não depende dessa aprovação (a TV pela nuvem também não depende).
        var withPc = granted.HasFlag(PcRtcScopes.Pc) || isAttached;
        if (isAttached && origin.DeviceId is null)
        {
            return Refused("device_id_missing", PcProblems.DirectForbidden());
        }

        if (isAttached && !target.Capabilities.Contains(PcMessages.DeviceCapability, StringComparer.Ordinal))
        {
            return Refused("device_approval_unsupported", PcProblems.DirectForbidden());
        }

        if (withPc && origin.DeviceId is not null && deviceRefusalFor(target.Slug, origin.DeviceId) is { } refusal)
        {
            // A aprovação é só do controle do PC. Quando a mesma oferta também pode levar a TV,
            // conservamos esse escopo: o app recebe a lista concedida e não entra em recuo por um
            // aparelho que o dono ainda não aprovou para o PC.
            var narrowed = PcRtcOfferScopes.AfterDeviceRefusal(granted, withPc);
            if (narrowed.Refused)
            {
                return Refused(refusal, PcProblems.DeviceRefused(refusal));
            }

            (granted, withPc) = (narrowed.Granted, narrowed.WithPc);
        }

        return new PcRtcOfferCheck(granted, tvId, withPc);
    }

    /// <summary>O PC declarou o canal direto no <c>hello</c> desta sessão (um agente "esperado de volta" não conta: guarda as de antes).</summary>
    internal static bool OffersDirect(PcTarget target) =>
        target.HelloAt is not null && target.Capabilities.Contains(PcMessages.RtcCapability, StringComparer.Ordinal);
}
