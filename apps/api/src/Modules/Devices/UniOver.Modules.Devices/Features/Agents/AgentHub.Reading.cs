using System.Text.Json;
using System.Text.RegularExpressions;
using UniOver.Modules.Devices.Contracts.Agents;

namespace UniOver.Modules.Devices.Features.Agents;

/// <summary>A leitura do que o agente mandou: os campos do corpo das mensagens e a espiada no quadro recusado. Sem estado nem efeito.</summary>
internal sealed partial class AgentHub
{
    /// <summary>O atraso do laço do agente no batimento (opcional; o contrato já o limitou). Nunca lança: o que não for inteiro é nulo.</summary>
    internal static int? ReadLoopLag(JsonElement body) =>
        body.ValueKind == JsonValueKind.Object
        && body.TryGetProperty("loopLagMs", out var lag)
        && lag.ValueKind == JsonValueKind.Number
        && lag.TryGetInt32(out var ms)
            ? ms
            : null;

    /// <summary>
    /// Os campos opcionais do <c>hello</c> que a tela do administrador mostra; já passaram pelo contrato (tamanho e forma).
    /// <c>uptimeSeconds</c> vira "ligado desde" pelo relógio da API (<paramref name="receivedAt"/>, sem os milissegundos).
    /// </summary>
    internal static AgentHostInfo? ReadHost(JsonElement body, DateTimeOffset receivedAt)
    {
        var os = body.TryGetProperty("os", out var osElement) ? osElement.GetString() : null;
        string? kind = null;
        string? host = null;
        if (body.TryGetProperty("tv", out var tv) && tv.ValueKind == JsonValueKind.Object)
        {
            kind = tv.GetProperty("kind").GetString();
            host = tv.GetProperty("host").GetString();
        }

        PcMouseInfo? mouse = null;
        if (body.TryGetProperty("pcMouse", out var pcMouse) && pcMouse.ValueKind == JsonValueKind.Object)
        {
            mouse = new PcMouseInfo(pcMouse.GetProperty("acceleration").GetBoolean(), pcMouse.GetProperty("speed").GetInt32());
        }

        DateTimeOffset? bootedAt = null;
        if (body.TryGetProperty("uptimeSeconds", out var uptime) && uptime.ValueKind == JsonValueKind.Number && uptime.TryGetInt64(out var seconds))
        {
            var whole = receivedAt.AddTicks(-(receivedAt.Ticks % TimeSpan.TicksPerSecond));
            bootedAt = whole.AddSeconds(-seconds);
        }

        var protector = body.TryGetProperty("startupProtector", out var method) ? method.GetString() : null;
        return os is null && kind is null && mouse is null && bootedAt is null && protector is null
            ? null : new AgentHostInfo(os, kind, host, mouse, bootedAt, protector ?? AgentHostInfo.UnknownProtector);
    }

    /// <summary>O estado da auto-atualização (<c>update</c> do <c>hello</c> ou corpo de <c>agent.update.status.v1</c>); já passou pelo contrato.</summary>
    internal static AgentUpdateInfo ReadUpdate(JsonElement body)
    {
        string? Text(string name) => body.TryGetProperty(name, out var value) ? value.GetString() : null;
        DateTimeOffset? Time(string name) => body.TryGetProperty(name, out var value) ? value.GetDateTimeOffset() : null;

        return new AgentUpdateInfo(
            body.GetProperty("outcome").GetString()!,
            Text("installedSha"),
            Time("installedAt"),
            Text("latestSha"),
            Time("checkedAt"),
            Time("nextCheckAt"),
            Text("reason"),
            Text("blockedSha"),
            Text("previousSha"),
            body.TryGetProperty("rolledBack", out var rolledBack) && rolledBack.GetBoolean());
    }

    /// <summary>
    /// Leitura tolerante só para responder e registrar: o tipo (só se tem a forma de um tipo, para não injetar texto
    /// do agente no log) e o <c>correlationId</c> (só se for um UUID bem formado).
    /// </summary>
    internal static (string? Type, Guid? CorrelationId) Peek(byte[] frame)
    {
        try
        {
            using var document = JsonDocument.Parse(frame);
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
            {
                return (null, null);
            }

            string? type = null;
            if (root.TryGetProperty("type", out var typeElement)
                && typeElement.ValueKind == JsonValueKind.String
                && typeElement.GetString() is { Length: <= 64 } candidate
                && TypePattern().IsMatch(candidate))
            {
                type = candidate;
            }

            Guid? correlation = null;
            if (root.TryGetProperty("correlationId", out var correlationElement)
                && correlationElement.ValueKind == JsonValueKind.String
                && Guid.TryParse(correlationElement.GetString(), out var parsed))
            {
                correlation = parsed;
            }

            return (type, correlation);
        }
        catch (JsonException)
        {
            return (null, null);
        }
    }

    [GeneratedRegex("^[a-z]+([.][a-z]+)+[.]v[0-9]+$", RegexOptions.CultureInvariant, matchTimeoutMilliseconds: 200)]
    private static partial Regex TypePattern();
}
