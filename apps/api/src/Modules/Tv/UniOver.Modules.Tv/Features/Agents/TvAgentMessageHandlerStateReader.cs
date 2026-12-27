using System.Text.Json;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Domain;

namespace UniOver.Modules.Tv.Features.Agents;

/// <summary>Lê o corpo de <c>tv.state.v1</c>. Não guarda nada: quem aplica e publica o estado é o <see cref="TvAgentMessageHandler"/>.</summary>
internal static class TvAgentMessageHandlerStateReader
{
    public static TvStateSnapshot ReadSnapshot(InboundMessage message)
    {
        var body = message.Body;
        return new TvStateSnapshot(
            body.GetProperty("power").GetString()!,
            body.GetProperty("volume") is { ValueKind: JsonValueKind.Number } volume ? volume.GetInt32() : null,
            body.GetProperty("app").GetString(),
            body.GetProperty("connection").GetString()!,
            message.Timestamp,
            ReadAdbPermission(body),
            ReadAdbPermissionReason(body),
            ReadWakeHints(body),
            ReadMode(body));
    }

    /// <summary>A permissão do ADB do estado (campo opcional): ausente ou fora da lista vira "não se sabe".</summary>
    private static string? ReadAdbPermission(JsonElement body) =>
        body.TryGetProperty("adbPermission", out var value) && value.ValueKind == JsonValueKind.String
        && AdbPermissionText.IsKnown(value.GetString())
            ? value.GetString()
            : null;

    /// <summary>O motivo do estado (campo opcional, só com <c>missing</c>): fora da forma curta vira "sem motivo".</summary>
    private static string? ReadAdbPermissionReason(JsonElement body) =>
        body.TryGetProperty("adbPermissionReason", out var value) && value.ValueKind == JsonValueKind.String
        && AdbPermissionText.IsReason(value.GetString())
            ? value.GetString()
            : null;

    /// <summary>O modo da TV (campo opcional): ausente ou fora da lista vira "o agente não disse".</summary>
    private static string? ReadMode(JsonElement body) =>
        body.TryGetProperty("mode", out var value) && value.ValueKind == JsonValueKind.String
        && TvModeText.IsKnown(value.GetString())
            ? value.GetString()
            : null;

    /// <summary>Os avisos de ligar pela rede (campo opcional): só os valores conhecidos passam; nenhum vira "nada a avisar".</summary>
    private static string[]? ReadWakeHints(JsonElement body)
    {
        if (!body.TryGetProperty("wakeHints", out var value) || value.ValueKind != JsonValueKind.Array)
        {
            return null;
        }

        var hints = value.EnumerateArray()
            .Where(item => item.ValueKind == JsonValueKind.String && WakeHintText.IsKnown(item.GetString()))
            .Select(item => item.GetString()!)
            .Distinct(StringComparer.Ordinal)
            .ToArray();
        return hints.Length == 0 ? null : hints;
    }
}
