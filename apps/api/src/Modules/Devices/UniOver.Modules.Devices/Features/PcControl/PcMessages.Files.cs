using System.Text.Json;
using System.Text.Json.Nodes;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>
/// As mensagens dos arquivos do PC, de pedidos que o <see cref="PcFilesValidator"/> já aceitou (e o gateway confere de novo contra o contrato).
/// Todas levam o identificador reservado do pedido: é por ele que a resposta com dados volta só a quem perguntou.
/// </summary>
internal static partial class PcMessages
{
    public static OutboundMessage FilesRootsQuery() => FilesRequest(AgentMessageTypes.PcFilesRootsQueryV1, []);

    public static OutboundMessage FilesListQuery(PcFilesListRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        return FilesRequest(AgentMessageTypes.PcFilesListQueryV1, new JsonObject
        {
            ["folder"] = FolderOf(request.Folder!),
            ["order"] = request.Order,
            ["cursor"] = request.Cursor,
        });
    }

    public static OutboundMessage FilesChange(PcFilesChangeRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        return FilesRequest(AgentMessageTypes.PcFilesChangeV1, new JsonObject
        {
            ["changeId"] = request.ChangeId,
            ["kind"] = request.Kind,
            ["folder"] = FolderOf(request.Folder!),
            ["names"] = request.Names is null ? null : NamesOf(request.Names),
            ["newName"] = request.NewName,
            ["to"] = request.To is null ? null : FolderOf(request.To),
            ["conflict"] = request.Conflict,
        });
    }

    public static OutboundMessage FilesPutBegin(PcFilesPutRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        return FilesRequest(AgentMessageTypes.PcFilesPutBeginV1, new JsonObject
        {
            ["transferId"] = request.TransferId,
            ["folder"] = FolderOf(request.Folder!),
            ["name"] = request.Name,
            ["size"] = request.Size,
            ["conflict"] = request.Conflict,
        });
    }

    public static OutboundMessage FilesGetBegin(PcFilesGetRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        return FilesRequest(AgentMessageTypes.PcFilesGetBeginV1, new JsonObject
        {
            ["transferId"] = request.TransferId,
            ["folder"] = FolderOf(request.Folder!),
            ["name"] = request.Name,
            ["offset"] = request.Offset,
        });
    }

    public static OutboundMessage FilesCancel(Guid targetId) =>
        FilesRequest(AgentMessageTypes.PcFilesCancelV1, new JsonObject { ["targetId"] = targetId });

    public static OutboundMessage FilesAccessQuery() => FilesRequest(AgentMessageTypes.PcFilesAccessQueryV1, []);

    public static OutboundMessage FilesAccessOff() => FilesRequest(AgentMessageTypes.PcFilesAccessOffV1, []);

    private static JsonObject FolderOf(PcFilesFolderRequest folder) => new() { ["root"] = folder.Root, ["path"] = NamesOf(folder.Path!) };

    private static JsonArray NamesOf(string?[] names) => [.. names.Select(name => (JsonNode?)name)];

    /// <summary>O corpo do contrato é fechado e não aceita nulo: o campo opcional que não veio nem sai.</summary>
    private static OutboundMessage FilesRequest(string type, JsonObject body)
    {
        foreach (var absent in body.Where(field => field.Value is null).Select(field => field.Key).ToList())
        {
            body.Remove(absent);
        }

        return Live(type, JsonSerializer.SerializeToElement(body)) with { RequestId = Guid.CreateVersion7() };
    }
}
