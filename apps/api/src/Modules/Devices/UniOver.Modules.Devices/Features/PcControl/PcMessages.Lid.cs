using System.Text.Json;
using System.Text.Json.Nodes;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>A mensagem da tampa do notebook, de um pedido que o <see cref="PcLidValidator"/> já aceitou.</summary>
internal static partial class PcMessages
{
    /// <summary>
    /// Lê (sem nenhum lado) ou troca o que a tampa faz. O lado que não veio nem sai: o corpo do contrato é fechado e não aceita nulo. Leva o
    /// identificador reservado do pedido: é por ele que a resposta volta só a quem perguntou.
    /// </summary>
    public static OutboundMessage Lid(string? ac = null, string? dc = null)
    {
        var body = new JsonObject();
        if (ac is not null)
        {
            body["ac"] = ac;
        }

        if (dc is not null)
        {
            body["dc"] = dc;
        }

        return Live(AgentMessageTypes.PcPowerLidV1, JsonSerializer.SerializeToElement(body)) with { RequestId = Guid.CreateVersion7() };
    }
}
